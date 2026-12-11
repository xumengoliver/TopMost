# TopMost · 窗口置顶助手

<img src="build/icon.png" width="96" alt="TopMost 应用图标" align="right" />

把**任意程序窗口**一键置顶，并支持按应用 / 窗口标题配置**自动置顶规则**——应用启动、窗口出现时自动生效。跨平台支持 **Windows / Linux / macOS**。

![TopMost 主界面](docs/screenshots/main.png)

## 为什么需要它

很多工作/娱乐工具（聊天、参考文档、视频、监控面板、游戏辅助窗口）本身没有"总在最前"选项。
TopMost 不修改任何目标程序，只从系统层面把窗口提到最前：

| 平台 | 置顶方式 | 说明 |
| --- | --- | --- |
| **Windows 10/11** | 原生 `WS_EX_TOPMOST` | 真正的系统级置顶，窗口可正常交互 |
| **Linux（X11）** | EWMH `_NET_WM_STATE_ABOVE` | 真正的系统级置顶，支持 GNOME / KDE / Xfce 等 X11 会话 |
| **macOS 12+** | 实时镜像悬浮窗 | macOS 不允许第三方修改其他进程窗口的层级，因此把目标窗口画面实时镜像到本应用的置顶悬浮窗 |

> macOS 的镜像悬浮窗会跟随目标窗口移动/缩放，悬浮窗支持调整不透明度。目标窗口本身仍可正常使用；
> 这是 TopIt / PinTop / PinWindow 等 macOS 同类工具的通用实现方式。当目标窗口被最小化或关闭时，悬浮窗会自动关闭。

## 功能

- **一键置顶 / 取消置顶**：列出当前所有可见窗口，搜索、过滤、点击即置顶。
- **真实应用图标**：Windows/Linux 提取窗口/程序图标，macOS 读取 App 图标；取不到时自动回退字母头像。
- **统一品牌 Logo**：应用图标、窗口图标、程序内品牌标识与安装包图标使用官方 logo；macOS 菜单栏改用单色图钉模板（自动适配深浅色），Windows/Linux 托盘使用同源橙色图钉，避免小尺寸下变成白色方块。
- **置顶窗口视觉一致**：macOS 悬浮窗的标题、应用图标与原始窗口保持一致。
- **全局快捷键**：`⌘⌥P`（Windows/Linux 为 `Ctrl+Alt+P`）直接置顶当前最前面的窗口——可以先把窗口操作/设置好，再一键置顶。
- **macOS 悬浮窗可操作**：授权辅助功能后，点击悬浮窗工具栏的「操作」进入操作模式——悬浮窗变为鼠标穿透，原窗口被激活并置于其下，鼠标、键盘、滚轮和输入法直接作用于原程序；按 `⌘⌥O`（Windows/Linux `Ctrl+Alt+O`）退出操作模式。
- **先操作、再置顶**：先把窗口设置/播放/登录好，再按 `⌘⌥P` / `Ctrl+Alt+P` 直接置顶当前最前面的窗口；不需要提前置顶。
- **原窗口一致性**：macOS 悬浮窗显示原窗口的真实图标和完整标题，工具栏不再用 TopMost 品牌替换窗口身份。
- **拖动即移动原窗口**：macOS 拖动置顶悬浮窗时，通过辅助功能把原窗口同步移动到相同位置/尺寸，不会再出现「两个窗口」或被跟随逻辑拉回；关闭「跟随中」才作为独立自由镜像使用。
- **自动置顶规则**：按「应用名 / 窗口标题 / 可执行路径 / Bundle ID」组合匹配；窗口一出现就自动置顶。
- **启动即恢复**：规则持久化在本地，TopMost 启动后自动扫描并把命中的窗口置顶。
- **多窗口支持**：同一应用的不同窗口可独立置顶；每条规则按顺序匹配。
- **托盘常驻**：关闭主窗口后继续在托盘运行，自动置顶逻辑不中断。
- **主题 / 轮询间隔 / 开机自启 / 自动置顶通知**可配置。
- **隐私优先**：无账号、无网络请求、无遥测，配置仅保存在本机。

## 截图

| 窗口列表 | 自动置顶规则 | macOS 悬浮窗 |
| --- | --- | --- |
| ![](docs/screenshots/main.png) | ![](docs/screenshots/rules.png) | ![](docs/screenshots/overlay.png) |

## 下载与安装

从 [Releases](../../releases) 下载对应平台的安装包：

- **macOS 12+**：`TopMost-1.3.2-arm64.dmg`（Apple Silicon）或 `TopMost-1.3.2-x64.dmg`（Intel）；
  也可以用对应的 `-mac.zip` 绿色包。
  - 未签名版本首次打开：右键 → 打开；或在终端执行
    `xattr -dr com.apple.quarantine "/Applications/TopMost.app"`。
  - 首次置顶窗口时，按引导在 **系统设置 → 隐私与安全性 → 屏幕录制** 中勾选 TopMost，并重启应用。
  - 如需在悬浮窗中直接操作原窗口，再授予 **辅助功能** 权限（系统设置 → 隐私与安全性 → 辅助功能，
    勾选 `TopMost`（部分构建中显示为 `topmost-mac`））；未授权时悬浮窗为只读镜像。
- **Windows 10/11 x64**：`TopMost-1.3.2-x64-nsis.exe` 安装版，或 `TopMost-1.3.2-x64-portable.exe`
  绿色版；也可以解压 `TopMost-1.3.2-x64-windows-portable.zip` 直接运行 `TopMost.exe`。
- **Linux x64**：`TopMost-1.3.2-x64.AppImage`（推荐）或 `.deb`；也可以解压
  `TopMost-1.3.2-x64-linux-portable.zip` 运行 `topmost`。
  - Wayland 会话下系统不允许第三方应用强制置顶其他窗口，请切换到 X11 会话（登录界面选择
    "Ubuntu on Xorg" / "Plasma (X11)"）后使用。

> 当前提供的构建默认未签名、未公证。生产分发请配置 Apple Developer / Windows 代码签名证书。
> 安装包由 GitHub Actions 在各自原生系统上构建；本地 macOS 环境可交叉生成 macOS / Windows / Linux 的绿色包。

## 使用

1. 启动 TopMost，在「窗口」页找到目标窗口，点击 **置顶**。
2. 想让某个应用每次启动都自动置顶：
   - 在窗口行点击 **启动时自动置顶**，或到「自动置顶」页新建规则；
   - 填写应用名（如 `WeChat`）和/或窗口标题关键字（如 `产品群`），保存并启用。
3. 关闭主窗口后 TopMost 最小化到托盘；托盘菜单可查看已置顶数量、全部取消置顶、退出。
4. 需要「先操作、后置顶」时：正常操作目标窗口，设置好后按 `⌘⌥P` / `Ctrl+Alt+P`，
   TopMost 会直接置顶当前最前面的窗口，也可点击工具栏「置顶当前」。
5. 需要操作已置顶的 macOS 悬浮窗时：点击悬浮窗工具条上的「操作」；进入操作模式后直接点击/输入，
   原窗口会接收到原生事件。按 `⌘⌥O` 或托盘菜单「退出操作模式」返回普通镜像。
6. macOS 首次使用请授予屏幕录制权限；如需操作置顶窗口，再授予辅助功能权限。
7. 跟随模式下直接拖动置顶悬浮窗（标题栏/边缘）会**同步移动和缩放原窗口**，不会出现两个窗口或回弹；
   关闭工具条的「跟随中」后悬浮窗才变为独立自由镜像。辅助功能未授权时拖动会自动切换为自由镜像并提示。

## 从源码构建

### 环境要求

- Node.js ≥ 20、npm ≥ 10
- Go ≥ 1.22（构建 Windows/Linux 原生组件）
- macOS 构建还需要 Xcode Command Line Tools（`xcode-select --install`）
- Windows/Linux 构建建议在对应系统或 CI 上执行（见 `.github/workflows/build.yml`）

### 开发

```bash
npm install
npm run dev        # 构建当前平台原生组件 + 启动 Electron
npm test           # 规则引擎 / 配置 / 自动置顶协调单元测试
```

开发模式下如需指定调试端口：

```bash
TOPMOST_DEBUG_PORT=9333 npm run dev
```

### 打包

```bash
npm run dist:mac     # .dmg + .zip（universal helper）
npm run dist:win     # NSIS 安装包 + 便携版
npm run dist:linux   # AppImage + deb
```

electron-builder 会从镜像下载 Electron 二进制；如网络受限，可自行设置
`ELECTRON_MIRROR` / `ELECTRON_BUILDER_BINARIES_MIRROR` 环境变量（`scripts/package.cjs` 默认使用 npmmirror）。

> Windows / Linux 的交叉构建依赖 electron-builder 工具链，不保证在 macOS 上直接生成所有安装包；
> 推荐使用仓库内的 GitHub Actions 工作流构建三平台产物。

## 项目结构

```
src/main/                 Electron 主进程
  adapters/               平台适配器（win32/linux → Go helper；darwin → Swift + 悬浮窗）
  native/                 helper 进程客户端 / 路径解析
  window-service.js       轮询、规则协调、自动置顶
  overlay-manager.js      macOS 镜像悬浮窗
  rules.js                规则匹配纯函数
  store.js                原子化 JSON 配置存储
src/preload/              contextBridge 安全 API
src/renderer/             主界面 + 悬浮窗页面（原生 HTML/CSS/JS）
native/helper/            Go helper（Windows/Linux，纯 Go，可交叉编译）
native/macos/             Swift helper（窗口枚举/权限查询，universal binary）
docs/                     架构、协议、UI 契约
test/                     node:test 单元测试
```

详见 [docs/architecture.md](docs/architecture.md) 与 [docs/helper-protocol.md](docs/helper-protocol.md)。

## 权限与隐私

- 所有窗口信息只在本机内存中处理，配置写入 Electron `userData` 目录下的 `config.json`。
- 应用不发起任何网络请求，不包含遥测/统计 SDK。
- macOS 屏幕录制权限仅用于把用户主动选择的窗口画面渲染到本应用悬浮窗。

## 验证状态

| 平台 | 构建 | 运行时验证 |
| --- | --- | --- |
| macOS arm64 | ✅ DMG / ZIP（本机打包） | ✅ 窗口枚举、镜像悬浮、规则自动置顶、权限引导、托盘；已在打包后的 App 上实测。辅助功能事件注入（键盘输入）已实测；跟随模式拖动/缩放同步原窗口已实测（Accessibility set-frame）；悬浮窗「操作模式」的鼠标穿透需授权后实机确认 |
| macOS x64 | ✅ DMG / ZIP（交叉打包，Swift helper universal） | ⏳ 未在 Intel 实机测试 |
| Linux x64 | ✅ 绿色包（交叉打包） | ✅ Go helper 通过 Xvfb + Openbox + 真实 X11 窗口的 E2E（置顶层级、解除、z-order 等 19 项断言）；Wayland 降级路径已测 |
| Windows x64 | ✅ 绿色包 / 安装包（CI 构建） | ⚠️ Helper 已交叉编译 + 单测；尚未在 Windows 实机运行（GUI/置顶逻辑基于标准 Win32 API） |

原生组件测试：

```bash
npm test                                  # JS 规则引擎 / 配置 / 自动置顶协调
(cd native/helper && go test ./...)       # Go helper 协议 + 平台无关逻辑
test/integration/run-linux-docker.sh      # Linux X11 E2E（需要 Docker）
```

## 已知限制

- **macOS**：置顶为镜像悬浮窗（系统限制），不是真正改变目标窗口层级；悬浮窗交互需要辅助功能授权，
  未授权时只读。操作模式是「鼠标穿透 + 激活原窗口」，悬浮窗不再接收鼠标事件，需用 `⌘⌥O`/托盘退出；
  DRM/受保护内容可能无法捕获。
- **Linux Wayland**：协议层面不支持第三方强制置顶，请使用 X11 会话。XWayland 应用可能部分可用。
- 窗口以管理员权限运行时（Windows UIPI），普通权限的 TopMost 无法向其发送置顶操作；
  请以相同权限运行 TopMost。
- 未签名构建会在 macOS / Windows 上触发系统警告。

## License

[MIT](LICENSE)
