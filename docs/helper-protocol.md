# Native helper protocol (v1)

Two native helpers share the same JSON contracts where possible:

- `native/helper` — Go, Windows & Linux, long-running JSONL over stdin/stdout.
- `native/macos` — Swift, macOS, one-shot CLI (`topmost-mac list|permissions|...`), prints one JSON document.

Electron 只把原生 helper 当作实现细节，外部不暴露端口。

## 1. Go helper (Windows / Linux)

### 启动

```
topmost-helper
```

- 从 `stdin` 读 NDJSON（每行一个请求对象），向 `stdout` 写 NDJSON（每行一个响应对象）。
- `stderr` 只用于日志，禁止向 stdout 写非 JSON 内容。
- 必须 `bufio.Scanner` 大 buffer（窗口标题可能很长，上限至少 1MB）。
- 收到 `quit` 或 stdin EOF 后正常退出。
- 程序必须隐藏控制台窗口（Windows 构建参数 `-H=windowsgui`，或 spawn 时 `windowsHide: true`）。

### 请求 / 响应

请求：

```json
{"id": 1, "cmd": "list"}
{"id": 2, "cmd": "pin", "params": {"id": "12345"}}
{"id": 3, "cmd": "unpin", "params": {"id": "12345"}}
{"id": 4, "cmd": "ping"}
{"id": 5, "cmd": "quit"}
```

响应成功：

```json
{"id": 1, "ok": true, "result": {"windows": [...]}}
{"id": 2, "ok": true, "result": {"id": "12345", "pinned": true}}
```

响应失败：

```json
{"id": 2, "ok": false, "error": {"code": "window_not_found", "message": "..."}}
```

约束：

- `id` 原样回显；请求解析失败（无 id / 非法 JSON）时也必须回一行错误（`id` 可为 null）。
- 单行请求处理必须串行、快速（list 目标 < 100ms）。
- 未知命令 → `code: "unknown_command"`。

### `ping`

```json
{
  "platform": "windows" | "linux",
  "version": "1.0.0",
  "capabilities": {
    "nativePin": true,
    "overlay": false,
    "x11": true,
    "session": "x11" | "wayland" | "unknown"
  }
}
```

Linux 无 X11（纯 Wayland 会话）时仍要能启动并响应 `ping`（`nativePin:false`,
`session:"wayland"`），`list` 返回 `wayland_unsupported` 错误，供界面展示。

### `list`

`result.windows` 为数组，按 z-order **从上到下**排序（最前面的窗口在前）。

```json
{
  "id": "0x3a00007",
  "title": "微信",
  "app": "WeChat",
  "process": "WeChat.exe",
  "path": "C:\\Program Files\\Tencent\\WeChat\\WeChat.exe",
  "pid": 12345,
  "rect": {"x": 100, "y": 80, "width": 900, "height": 700},
  "pinned": false,
  "pinMode": "native"
}
```

字段规则：

- `id`：不透明字符串；Windows 用十进制窗口句柄（如 `"132456"`），Linux 用 32 位窗口 id 的
  十六进制（如 `"0x3a00007"`）。必须能原样传给 `pin`/`unpin`。
- `title`：窗口标题，去首尾空白；空标题窗口不要返回。
- `app`：用于展示的应用名。Windows：exe 文件名去 `.exe`；Linux：`WM_CLASS` 的 class（首字母大写化不强制）。
- `process`：进程可执行名。Windows 带 `.exe`；Linux 读 `/proc/<pid>/comm`（失败留空）。
- `path`：可执行文件完整路径（Windows `QueryFullProcessImageNameW`；Linux `/proc/<pid>/exe`），失败留空。
- `pid`：窗口所属进程 pid。
- `rect`：屏幕坐标，原点为虚拟桌面左上角（Windows）或 X11 root 左上角（Linux）。
- `pinned`：Windows 用 `WS_EX_TOPMOST`；Linux 用 `_NET_WM_STATE_ABOVE`。
- `pinMode`：固定 `"native"`。

过滤规则（两个平台都适用）：

- 只要顶层、可见、未最小化的窗口；
- 排除宽或高 < 40px 的窗口、无标题窗口；
- 排除本 helper 所属应用自己的窗口（见 §4 `--exclude-pid`）；
- Windows：排除 `WS_CHILD`、`WS_EX_TOOLWINDOW`、DWM cloaked 窗口（`DWMWA_CLOAKED != 0`）、
  `Shell_TrayWnd` / `Progman` / `WorkerW` 等 shell 窗口；
- Linux：只取 `_NET_CLIENT_LIST` 中 map_state=IsViewable 的窗口，排除
  `_NET_WM_WINDOW_TYPE_DOCK/DESKTOP/SPLASH/TOOLTIP`，包含 NORMAL/DIALOG/UTILITY；
- 无窗口时返回空数组而不是错误。

### `pin` / `unpin`

参数 `{"id": "<opaque>"}`。成功返回 `{"id":"...","pinned":true|false}`。

- Windows：`SetWindowPos(HWND_TOPMOST / HWND_NOTOPMOST, SWP_NOMOVE|SWP_NOSIZE|SWP_NOACTIVATE)`，
  操作后校验 `WS_EX_TOPMOST`；失败返回 `pin_failed`。
- Linux：向 root 发送 EWMH `_NET_WM_STATE` ClientMessage，action=1/0，
  data[1]=`_NET_WM_STATE_ABOVE`，source indication=1（普通应用）；flush 后校验
  `_NET_WM_STATE`（最多重试 ~300ms）。窗口不存在或已销毁 → `window_not_found`。
- 不改变窗口焦点、不移动/缩放窗口（Windows 的 `SWP_NOACTIVATE` 必须带）。

### `icon`

为指定窗口生成 **方形 RGBA PNG 图标**（base64，不含 `data:` 前缀），供界面展示真实应用/窗口图标。
`list` 不附带图标数据，Electron 只在首次见到新窗口时调用一次并按窗口缓存。

```json
{"id": 6, "cmd": "icon", "params": {"id": "0x3a00007", "size": 64}}
```

成功：

```json
{"id": 6, "ok": true, "result": {"id": "0x3a00007", "png": "iVBORw0KGgo...", "size": 64}}
```

- `size` 可选，默认 64，clamp 到 `[16, 128]`；返回的 PNG 宽高均为 `size`，图标内容等比缩放居中，空白透明。
- Windows 图标来源优先级：`WM_GETICON(ICON_BIG)` → 窗口类图标 `GCLP_HICON` → 可执行文件图标
  （`SHGetFileInfoW`，`SHGFI_ICON | SHGFI_LARGEICON`）。取到 HICON 后用 GDI 转 32bpp
  DIB（正确处理 alpha），再缩放/编码 PNG。
- Linux 图标来源：窗口 `_NET_WM_ICON` 属性（ARGB uint32 数组）。选最大且尽量接近请求尺寸的
  一帧，转 RGBA 后缩放；缺失或不可解码 → `icon_unavailable`。
- 窗口不存在 → `window_not_found`；无图标 → `icon_unavailable`（不是致命错误）。
- 实现禁止阻塞超过 ~200ms；异常不得写入 stdout 非 JSON 内容。

### 错误码

`unknown_command`, `invalid_params`, `window_not_found`, `pin_failed`,
`x11_unavailable`, `wayland_unsupported`, `unsupported_wm`, `icon_unavailable`, `internal`。

### 启动参数

```
--exclude-pid=<pid>      # 可重复；不返回这些进程的窗口（Electron 传自己的 pid）
--exclude-title=<text>   # 可选，调试用
--log-level=error|debug  # 日志写 stderr
```

Electron 传给 helper 的环境变量：`TOPMOST_APP_PID`（本应用 pid），helper 也应把它加入排除列表。

## 2. Swift helper (macOS)

单次执行 CLI，stdout 输出一个 JSON 对象，进程退出码 0（成功）/1（失败）。

```
topmost-mac list [--exclude-pid=<pid>]
topmost-mac icon --pid=<pid> [--size=64]
topmost-mac permissions
topmost-mac request-screen-capture      # 触发系统屏幕录制授权弹窗
topmost-mac request-accessibility       # 触发辅助功能授权提示
topmost-mac version
```

### `list`

```json
{
  "ok": true,
  "windows": [
    {
      "id": "19810",
      "title": "未命名",
      "app": "文本编辑",
      "process": "TextEdit",
      "bundleId": "com.apple.TextEdit",
      "pid": 33972,
      "rect": {"x": 52, "y": 112, "width": 603, "height": 505},
      "pinned": false,
      "pinMode": "overlay"
    }
  ]
}
```

- 使用 `CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID)`；
- 只保留 `kCGWindowLayer == 0`、alpha > 0.01、宽高 ≥ 40、标题非空的窗口；
- 用 `NSWorkspace.runningApplications` 映射 pid → `localizedName` / `bundleIdentifier` /
  `executableURL.lastPathComponent`；
- 排除 `--exclude-pid` / 环境变量 `TOPMOST_APP_PID` 指定的进程；
- 排除 bundleId 以 `com.apple.dock`、`com.apple.notificationcenterui`、`com.apple.WindowManager`
  等系统 UI；
- 按 z-order 从上到下（输入的 CGWindowList 顺序即从上到下）。
- 没有屏幕录制权限时标题可能为空：仍要返回窗口，`title` 置为 `""`（Electron 会用
  `窗口 #<id>` 兜底），不要因为无权限而报错。
- 退出码 0，`{"ok":true,"windows":[...]}`。

### `permissions`

```json
{
  "ok": true,
  "accessibility": false,
  "screenRecording": true,
  "platform": "darwin",
  "version": "1.0.0"
}
```

- `accessibility`: `AXIsProcessTrusted()`
- `screenRecording`: `CGPreflightScreenCaptureAccess()`

### `icon`

输出指定进程的 macOS 应用图标（PNG base64，方形）：

```json
{"ok": true, "png": "iVBORw0KGgo...", "size": 64}
```

- 输入：`--pid=<pid>`（必填，正整数），`--size=<n>`（可选，默认 64，clamp 到 `[16,128]`）。
- 用 `NSRunningApplication(processIdentifier:)` 找到 app，优先
  `NSWorkspace.shared.icon(forFile: bundleURL.path)`，否则
  `NSWorkspace.shared.icon(forFile: executableURL.path)`；图标等比缩放到透明方形画布，编码 PNG。
- 取不到图标（进程不存在/无 bundle/无图标）→ `{"ok":false,"error":{"code":"icon_unavailable",...}}`，exit 1。

### `input`（常驻输入注入服务）

```
topmost-mac input
```

stdin 读 NDJSON 请求，stdout 写 NDJSON 响应（与 Go helper 相同的 envelope 格式），
Electron 主进程在 macOS 上只 spawn 一次，用于把镜像悬浮窗上的操作转发给目标窗口。

```json
{"id":1,"cmd":"ping"}
{"id":2,"cmd":"permissions"}
{"id":3,"cmd":"request-accessibility"}
{"id":4,"cmd":"mouse","params":{"pid":123,"x":100.5,"y":220.0,"type":"down","clickCount":1}}
{"id":5,"cmd":"key","params":{"pid":123,"code":"KeyA","key":"a","down":true,"shift":false,"control":false,"alt":false,"meta":false}}
{"id":6,"cmd":"raise","params":{"pid":123,"x":100,"y":80,"width":800,"height":600}}
{"id":7,"cmd":"set-frame","params":{"pid":123,"match":{"x":100,"y":80,"width":800,"height":600},"frame":{"x":220,"y":180,"width":800,"height":600}}}
{"id":8,"cmd":"quit"}
```

命令：

- `ping` → `{"platform":"darwin","version":"1.0.0","accessibility":bool}`
- `permissions` → `{"accessibility":bool,"eventPosting":bool}`（`CGPreflightPostEventAccess`）
- `request-accessibility` → 触发系统授权请求，返回请求后的权限状态
- `mouse`：`type` 为 `move/down/up/rightDown/rightUp/middleDown/middleUp/scroll`；
  `x/y` 为全局屏幕坐标（CGWindow 坐标系），`scroll` 使用 `deltaX/deltaY`（像素单位）；
  按压状态由服务内部跟踪，`move` 时自动投递 drag 事件。通过 `CGEventPostToPid` 投递。
- `key`：DOM `KeyboardEvent.code` 映射到 macOS virtual keycode；带 `shift/control/alt/meta` flags；
  无 command/control 的单字符同时设置 Unicode string。未知 key 返回 `unsupported_key`。
- `raise`：用 Accessibility API 找到 pid 下 frame 匹配的窗口并 raise/focus，保证鼠标事件落到镜像对应的窗口。
- `set-frame`：用 Accessibility API 找到 pid 下与 `match` frame 最接近的窗口，设置 `kAXPositionAttribute` /
  `kAXSizeAttribute` 到 `frame`；返回窗口管理器约束后的实际 `frame`。Electron 在跟随模式下拖动悬浮窗时
  用它同步移动原窗口，避免镜像与原窗口分离。
- `quit`：退出。

权限：`mouse` / `key` / `raise` / `set-frame` 需要 macOS **辅助功能 / 事件投递** 权限；未授权时返回错误码
`accessibility_required`，绝不崩溃或静默假成功。`permissions`/`request-accessibility` 不需要预先授权。

> 产品默认交互路径是「操作模式」：Electron 将悬浮窗设为鼠标穿透，调用 `activate` + `raise` 让原窗口
> 处于悬浮窗下方，由 macOS 原生投递鼠标/键盘/输入法事件，而不是依赖跨进程 `mouse` 注入。

### 构建

- Swift 源码放在 `native/macos/`，不引入第三方依赖，只用 AppKit / CoreGraphics / ApplicationServices。
- `native/macos/build.sh` 输出 universal binary 到 `native/bin/macos/topmost-mac`
  （arm64 + x86_64，`lipo -create`），并对产物 `codesign --force --sign -`（ad-hoc）。
- 必须能在 macOS 13+ 编译（使用 `-target arm64-apple-macos12.0` / `-target x86_64-apple-macos12.0`）。
- `native/bin/` 已在 .gitignore；构建脚本需幂等。

## 3. Electron 侧调用约定

- Go helper 路径：开发 `native/bin/<platform>-<arch>/topmost-helper[.exe]`；
  打包后 `process.resourcesPath/native/topmost-helper[.exe]`（electron-builder extraResources）。
- Swift helper 路径：开发 `native/bin/macos/topmost-mac`；打包后
  `process.resourcesPath/native/macos/topmost-mac`。
- Go helper 每 30s 无响应视为卡死，kill 并重启；单次调用超时 5s。
- 启动 helper 时不弹控制台窗口。
