# 主界面 UI 契约（给渲染层实现者）

渲染层是纯原生 HTML/CSS/JS（无 bundler、无框架、无外部 CDN / 字体），由 Electron
`loadFile('src/renderer/index.html')` 加载。

## 可用 API

`window.topmost`（preload 暴露，见 `src/preload/main.js`）。所有 `invoke` 调用返回：

```js
{ ok: true, data: <payload> }   // 或
{ ok: false, error: { message, code } }
```

只读/写方法：

```js
await topmost.bootstrap()            // -> {app, capabilities, settings, rules, snapshot, permissions, launchAtLogin}
await topmost.windows.refresh()      // -> snapshot
await topmost.windows.pin(id)        // -> snapshot
await topmost.windows.unpin(id)      // -> snapshot
await topmost.windows.pinAll()       // -> snapshot
await topmost.windows.unpinAll()     // -> snapshot
await topmost.windows.pinForeground()// -> {window, snapshot}（置顶当前最前面的窗口）
await topmost.rules.list()           // -> Rule[]
await topmost.rules.add(input)       // -> Rule
await topmost.rules.update(id, patch)// -> Rule
await topmost.rules.remove(id)       // -> true
await topmost.rules.setEnabled(id, enabled)
await topmost.rules.reorder(ids)     // -> Rule[]
await topmost.settings.get() / update(patch)   // -> Settings
await topmost.permissions.get()                // -> Permissions
await topmost.permissions.requestScreen()      // -> Permissions（可能返回 error）
await topmost.permissions.openScreenSettings()
await topmost.permissions.openAccessibilitySettings()
await topmost.permissions.requestAccessibility()   // 请求 macOS 辅助功能/事件投递权限
await topmost.launchAtLogin.get() / set(enabled)
await topmost.quit()
await topmost.openConfigDir()
await topmost.openExternal(url)      // 仅 http/https
await topmost.resetData()
await topmost.window.minimize() / toggleMaximize() / close() / state()
```

事件订阅（返回取消订阅函数）：

```js
topmost.onSnapshot(cb)     // WindowSnapshot
topmost.onRules(cb)        // Rule[]
topmost.onSettings(cb)     // Settings
topmost.onPermissions(cb)  // Permissions
topmost.onToast(cb)        // {type:'info'|'error'|'success', message, title?}
topmost.onWindowState(cb)  // {maximized, fullScreen}
```

## 数据结构

```ts
type WindowInfo = {
  id: string; key: string; title: string; app: string;
  process: string; path: string; bundleId: string; pid: number;
  rect: {x:number;y:number;width:number;height:number};
  pinned: boolean; pinMode: 'native' | 'overlay'; platform: string;
  /** 真实窗口/应用图标（data:image/png;base64）或 null；null 时使用字母头像 */
  icon?: string | null;
};

type WindowSnapshot = {
  platform: string;
  windows: WindowInfo[];
  stats: { total: number; pinned: number; autoPinned: number; rules: number };
  capabilities: {
    nativePin: boolean; overlay: boolean; screenPermissionRequired?: boolean;
    session?: string; notes: string[];
  };
  lastUpdatedAt: string | null;       // UTC ISO
  error: {code: string; message: string} | null;
};

type Rule = {
  id: string; enabled: boolean; name: string; note: string;
  match: {app: string; title: string; path: string; bundleId: string};
  createdAt: string;                  // UTC ISO
};

type Settings = {
  pollIntervalMs: number;             // 1000..10000
  closeToTray: boolean;
  launchAtLogin: boolean;
  theme: 'system' | 'light' | 'dark';
  notifyOnAutoPin: boolean;
};

type Permissions = {
  screenRecording: 'granted'|'denied'|'not-determined'|'restricted'|'unknown';
  accessibility: boolean | null;      // 兼容字段：等价于 eventPosting
  eventPosting: boolean | null;       // 是否可向其他进程注入鼠标/键盘事件
  windowControl: boolean | null;      // 是否可 raise 目标窗口
  platform: string;
  overlay: boolean;
  nativePin: boolean;
  interaction: boolean;               // 该平台是否支持悬浮窗内操作转发
};

type Bootstrap = {
  app: {name, version, electron, chrome, node, platform, arch, isPackaged, configPath, resourcesPath};
  capabilities: WindowSnapshot['capabilities'];
  settings: Settings; rules: Rule[];
  snapshot: WindowSnapshot;
  permissions: Permissions;
  launchAtLogin: {enabled: boolean; supported: boolean};
};
```

## 页面 / 交互要求

1. **整体布局**：自定义深色（可切浅色）设计；顶部可拖拽标题栏（`-webkit-app-region: drag`，
   按钮/输入框 `no-drag`）；左侧 sidebar（Logo「TopMost」、导航：窗口 / 自动置顶 / 设置、
   底部状态：「运行中 · 已置顶 N 个窗口」）；右侧内容区；底部可省略。
2. **窗口页**
   - 顶部：搜索框（按标题/应用过滤）、刷新按钮（带 loading）、「全部取消置顶」次要按钮。
   - 已置顶窗口可在列表顶部用「已置顶」分组或 filter chip 区分；推荐过滤 chips：全部 / 已置顶 / 未置顶。
   - 列表行：应用圆形头像（取 app 名首字符 + 由名称 hash 出的渐变色）、窗口标题（主）、应用名 ·
     尺寸（次），右侧按钮：「置顶」/「取消置顶」（主操作），以及「⏱ 启动时自动置顶」次级按钮
     （打开规则创建弹窗，预填 app，title 留空/可选当前标题）。
   - 置顶按钮操作期间行内 loading 状态；成功后用返回 snapshot 立即更新，并 toast。
   - 空状态、加载骨架、错误 banner（snapshot.error）。
   - macOS 提示卡：说明「macOS 以实时镜像悬浮窗实现置顶」，并提供屏幕录制权限状态、
     按钮「请求屏幕录制权限」「打开系统设置」（权限未授权时高亮显示）。
   - Linux Wayland / helper 缺失时也显示 capabilities.notes。
3. **自动置顶（规则）页**
   - 说明文案：命中条件的窗口在出现时（包括应用启动时）自动置顶。
   - 「新建规则」按钮 → 弹窗：名称（可选）、匹配条件（应用名 / 窗口标题 / 可执行路径 /
     Bundle ID，至少一项）、备注、启用开关。应用名输入可展示当前窗口的应用建议（datalist）。
   - 规则卡片：启用开关（立即生效）、名称/条件描述、备注、编辑、删除（二次确认）、上移/下移。
   - 规则优先级按列表顺序，第一个命中的规则生效。
4. **设置页**
   - 轮询间隔（滑块或 select：1s/2s/3s/5s/10s）
   - 关闭窗口时最小化到托盘（toggle）
   - 开机自启（toggle，`launchAtLogin.supported === false` 时禁用并给出说明）
   - 主题：跟随系统 / 浅色 / 深色（立即生效，通过 `<html data-theme="light|dark">`，system 用 prefers-color-scheme）
   - 自动置顶时通知（toggle）
   - macOS 权限状态（屏幕录制 / 辅助功能）与操作按钮
   - 数据：打开配置目录、重置所有规则和设置（二次确认）
   - 关于：版本、平台/架构、Electron 版本、开源许可（MIT）
5. **Toast**：右下/顶部浮动，成功/失败/信息三色，自动消失；错误信息直接展示后端 error.message。
6. **平台窗口按钮**：macOS 使用系统红绿灯（不要自己画），Windows 使用 `titleBarOverlay`
   原生按钮（右侧留出 ~140px 空白），Linux 使用系统边框。不要渲染自定义最小化/关闭按钮。
7. **主题**：深色为主，参考配色：背景 #0a0d14 / 面板 #11151f / 卡片 #151b28 /
   边框 rgba(255,255,255,.08) / 主色 #6d8dff / 成功 #3ddc97 / 危险 #ff6b6b；
   浅色主题对应白底。圆角 12–16px，细腻阴影，必要时玻璃拟态。字体用系统字体
   `-apple-system, "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif`。
8. **可访问性**：按钮有 title/aria-label，焦点可见，表单 label 关联。
9. **无外部网络资源**，CSP 允许 inline style 但脚本建议外链本地文件（`app.js`）。
   不要用 `innerHTML` 插入未转义的用户数据（窗口标题/应用名可能含 HTML）。
10. 最小窗口 900×620 下布局不能溢出；列表滚动在内容区内。

## 交付

- `src/renderer/index.html`（含 CSP meta，引 `styles.css`、`app.js`）
- `src/renderer/styles.css`
- `src/renderer/app.js`（`'use strict'`，IIFE 或 module 均可；用 `node --check` 验证语法）

不要修改 `src/renderer/overlay.*`、`src/preload/**`、`src/main/**` 或其它目录。
