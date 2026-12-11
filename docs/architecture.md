# TopMost 架构设计

跨平台窗口置顶工具：Electron 界面 + 原生 helper 进程。

## 产品行为概览

| 平台 | 置顶实现 | 交互 | 依赖 |
| --- | --- | --- | --- |
| Windows 10/11 | 真置顶：`SetWindowPos(HWND_TOPMOST)` | 原窗口完全可交互 | 无 |
| Linux X11 | 真置顶：EWMH `_NET_WM_STATE_ABOVE` | 原窗口完全可交互 | X11 + EWMH 窗口管理器 |
| Linux Wayland | 不支持（原生协议不允许普通应用强制他人窗口置顶），界面给出明确提示 | - | - |
| macOS 12+ | **镜像悬浮**：ScreenCaptureKit（由 Electron `desktopCapturer` 提供）抓取目标窗口画面，渲染到一个本应用的无边框、始终置顶窗口，并跟随目标窗口位置/尺寸 | 第一版为展示型悬浮窗；目标窗口本身仍可正常使用 | 屏幕录制权限 |

> macOS 没有公开 API 可以修改其他进程窗口的 z-order。`CGSSetWindowLevel` / `SLSOrderWindow`
> 对别的进程窗口会被 WindowServer 静默忽略（已在本机 macOS 27 实测验证），
> 因此采用业界同类工具（Topit / PinTop / PinWindow）的镜像方案。
> Windows / Linux 上是真正的原生置顶。

## 进程模型

```
┌──────────────────────────────────────────────────────────┐
│ Electron main                                             │
│  ├─ WindowStore (config.json, 原子写)                     │
│  ├─ WindowService (轮询 + 广播 + 自动置顶协调)            │
│  ├─ RuleEngine (纯函数, 可单测)                           │
│  ├─ Adapter (平台适配)                                    │
│  │   ├─ win32/linux: HelperClient ──► Go helper (JSONL)   │
│  │   └─ darwin: SwiftHelper + OverlayManager              │
│  └─ Tray / IPC / AutoLaunch                               │
└───────────────┬──────────────────────────────────────────┘
                │ contextBridge (preload)
      ┌─────────▼──────────┐        ┌──────────────────────┐
      │ 主窗口 renderer     │        │ 悬浮窗 renderer (mac) │
      │ 窗口列表/规则/设置   │        │ video + 悬浮窗工具条   │
      └────────────────────┘        └──────────────────────┘
```

- 主窗口关闭默认隐藏到托盘，置顶逻辑继续工作；托盘菜单可退出。
- 轮询间隔默认 2000ms（设置中 1000–10000ms）。
- Windows / Linux：每次轮询得到 `pinned` 真实状态；规则命中的新窗口自动置顶。
- macOS：悬浮窗自身就是置顶窗口；目标窗口关闭/消失时自动关闭悬浮窗。

## 目录结构

```
src/main/
  index.js            应用生命周期、单实例、托盘、开机自启
  ipc.js              IPC 路由（所有 handler 集中注册）
  store.js            JSON 配置存储
  rules.js            规则匹配纯函数
  window-service.js   轮询、自动置顶协调、状态广播
  native/helper-client.js  Go helper 的 JSONL 客户端（win/linux）
  native/swift.js     调用 Swift helper（macOS，一次一进程）
  adapters/index.js   适配器工厂
  adapters/win32.js   Go helper 适配器
  adapters/linux.js   Go helper 适配器
  adapters/darwin.js  Swift 列表 + OverlayManager
  overlay-manager.js  macOS 悬浮窗管理
  permissions.js      macOS 权限检测/唤起
src/preload/
  main.js             contextBridge: window.topmost
  overlay.js          contextBridge: window.overlayApi
src/renderer/
  index.html main.js styles.css      主界面（原生 JS，无打包步骤）
  overlay.html overlay.js overlay.css 悬浮窗
native/helper/        Go helper：Windows + Linux（纯 Go，可交叉编译）
native/macos/         Swift helper：窗口枚举 + 权限查询（macOS）
scripts/build-native.cjs 构建当前平台 / 指定平台原生 helper
```

## 配置 schema（`userData/config.json`）

```jsonc
{
  "version": 1,
  "rules": [
    {
      "id": "<uuidv7>",           // 新建一律 UUIDv7（可排序）
      "enabled": true,
      "name": "微信主窗口",
      "match": {
        "app": "WeChat",           // 应用/进程名，包含匹配，忽略大小写
        "title": "微信",           // 窗口标题包含匹配，可空
        "path": "",                // 可执行文件路径包含匹配，可空（win/linux）
        "bundleId": ""             // macOS bundle id，可空
      },
      "note": "",
      "createdAt": "2026-01-01T00:00:00.000Z"   // UTC ISO
    }
  ],
  "settings": {
    "pollIntervalMs": 2000,
    "closeToTray": true,
    "launchAtLogin": false,
    "theme": "system",            // system | light | dark
    "notifyOnAutoPin": false
  }
}
```

- 时间一律存 UTC ISO 字符串，渲染层本地化显示。
- 配置写入使用临时文件 + rename 原子替换。
- 手动置顶是会话级；需要“下次启动自动置顶”请创建规则（避免窗口句柄/标题漂移导致的错误恢复）。

## 自动置顶协调逻辑（`window-service.js`）

每轮轮询：

1. `adapter.listWindows()` 得到窗口列表（含 `pinned`）。
2. 对每条启用规则 × 每个窗口：若匹配且 `!pinned` → `adapter.pin(win)`。
3. 取消不再匹配的“自动置顶”窗口（规则被删除/禁用/修改后触发立即 reconcile）。
4. 广播 `windows-updated` 给渲染层。

规则匹配纯函数 `matchRule(rule, win)`：

- 所有非空条件为 AND；
- 字符串匹配采用 `toLocaleLowerCase().includes()`；
- `app` 匹配 `win.app` 或 `win.process`（去扩展名）。

## 平台适配器接口

```js
adapter = {
  platform: 'win32' | 'linux' | 'darwin',
  capabilities: { nativePin: boolean, overlay: boolean, notes: string[] },
  async init(),
  async listWindows(): Promise<WindowInfo[]>,
  async pin(windowInfo): Promise<void>,
  async unpin(windowInfo): Promise<void>,
  async dispose()
}
```

`WindowInfo`:

```jsonc
{
  "id": "12345",            // 平台不透明字符串
  "title": "微信",
  "app": "WeChat",          // 展示名
  "process": "WeChat",      // 进程名（无扩展名）
  "path": "",               // 可执行路径（可空）
  "bundleId": "",           // macOS 可空
  "pid": 123,
  "rect": { "x": 0, "y": 0, "width": 800, "height": 600 },
  "pinned": false,
  "pinMode": "native",      // native | overlay
  "icon": "data:image/png;base64,..."  // 真实窗口/应用图标；拿不到时为 null，UI 回退字母头像
}
```

## macOS 悬浮窗细节

- 主进程通过 Swift helper `list` 枚举窗口（CGWindowID、标题、app、bundleId、rect），
  与 Electron `desktopCapturer.getSources({types:['window']})` 的 source id 通过
  `window:<CGWindowID>:<n>` 关联。
- 悬浮窗 BrowserWindow 参数：`frame:false`, `transparent:false`, `alwaysOnTop:true`,
  `skipTaskbar:true`, `resizable:true`, `minimizable:false`, `fullscreenable:false`,
  `backgroundColor:'#000000'`, `roundedCorners:true`。
- `win.setAlwaysOnTop(true, 'screen-saver')`、`setVisibleOnAllWorkspaces(true, {visibleOnFullScreen:true})`。
- 悬浮窗标题与图标和原窗口保持一致：BrowserWindow 标题使用目标窗口标题，工具条显示目标 App 的真实图标
  与完整窗口标题（`overlay-manager` 通过 Swift helper 的 `icon` 命令取图标）。
- 默认悬浮窗 bounds = 目标窗口 bounds，且随轮询同步（跟随模式）。
- 跟随模式下用户拖动/缩放悬浮窗时，通过 Swift input 服务的 `set-frame`（Accessibility API）把**原窗口**
  同步移动到相同 frame，避免原窗口和镜像同时出现在桌面上，也不会回弹；如果辅助功能权限缺失，
  自动降级为「自由移动」模式并提示授权。
- 关闭「跟随中」后悬浮窗才作为独立自由镜像移动（原窗口保持原位）。
- 缩放/尺寸变化时保持目标宽高比；视频用 `object-fit: contain`。
- 目标窗口关闭 → 关闭悬浮窗；本应用退出 → 关闭全部悬浮窗。
- 屏幕录制权限：`systemPreferences.getMediaAccessStatus('screen')`；未授权时 UI 给出引导按钮。
- 权限引导 URL：`x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture`。

## macOS 悬浮窗交互

- 悬浮窗初始化时向 Swift helper 查询辅助功能/事件投递权限；未授权时显示「只读」提示，可一键请求授权。
- **操作模式（鼠标穿透）**：用户点击悬浮窗工具条「操作」后，悬浮窗 `setIgnoreMouseEvents(true)`
  变为鼠标穿透，同时通过 `topmost-mac input` 激活目标 app 并用 Accessibility API raise 对应窗口；
  目标窗口位于悬浮窗下方、其他普通窗口之上，因此 macOS 会把真实的鼠标/滚轮/键盘/输入法事件直接投递给
  原程序（无需合成事件，输入法、快捷键、拖拽都完整可用）。
- 退出：全局快捷键 `CommandOrControl+Alt+O` 或托盘菜单「退出操作模式」，悬浮窗恢复可交互镜像。
- 另保留 `before-input-event` 键盘转发与 `CGEventPostToPid` 注入能力，作为工具/兼容路径；
  macOS 上跨进程鼠标坐标注入在窗口被遮挡时不可靠，因此默认走原生穿透方案。
- 快捷键：主进程注册全局 `CommandOrControl+Alt+P`，直接置顶当前前台窗口；托盘菜单提供同一入口。
- 该能力依赖 macOS「辅助功能」权限，未授权时不影响镜像展示与置顶。

## 品牌 Logo

- 唯一源文件：`build/logo-source.png`（用户提供的官方 logo，随仓库提交）。
- `scripts/make-icons.py` 从该文件生成：
  - `build/icon.png` / `icon.icns` / `icon.ico` / `icon.iconset`（应用、Dock、安装包、Windows exe）
  - `build/tray.png`、`build/tray@2x.png`（Windows/Linux 托盘：橙色图钉）
  - `build/trayTemplate*.png`（macOS 菜单栏：单色图钉模板），图形源为 `build/pin-glyph.png`
  - `src/renderer/assets/logo.png`、`logo-mark.png`（程序内品牌标识）
- Electron 主进程通过 `process.resourcesPath` 读取打包后的 `icon.png` / `tray*.png`，用于窗口图标、
  macOS Dock 图标、托盘和关于面板；渲染层通过 `assets/logo-mark.png` 显示侧栏/关于/fatal screen 品牌位。
- 重新生成：`python3 scripts/make-icons.py`（需要 Pillow）。

## 安全 / 隐私

- 所有数据仅保存在本机 `userData/config.json`。
- 无网络请求、无遥测。
- macOS 屏幕录制只用于把用户选择的窗口画面复制到本应用悬浮窗。
- 原生 helper 通过 stdin/stdout pipe 通信，不监听端口。

## 构建

- `npm run dev`：构建本平台 helper 后启动 Electron。
- `npm run dist:mac|dist:win|dist:linux`：electron-builder 打包。
- Go helper 支持从任一平台交叉编译：`GOOS=windows/linux GOARCH=amd64 go build`。
- Swift helper 仅 macOS 构建：universal binary（arm64 + x86_64）。
- 所有平台的产物构建流程见 `.github/workflows/build.yml`。
