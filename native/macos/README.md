# macOS Swift helper（`topmost-mac`）

`native/macos/` 下的 Swift 一次性 CLI，供 Electron 主进程在 macOS 上枚举窗口、读取应用
图标和查询 TCC 权限。协议见 [`docs/helper-protocol.md`](../../docs/helper-protocol.md) 第 2 节，
整体设计见 [`docs/architecture.md`](../../docs/architecture.md)。

- 只使用系统框架（AppKit / CoreGraphics / ApplicationServices），无第三方依赖、无 SwiftPM。
- 产物：`native/bin/macos/topmost-mac`，universal binary（arm64 + x86_64），
  `minOS 12.0`，ad-hoc 签名。`native/bin/` 已被 `.gitignore` 忽略。
- macOS 没有公开 API 可以把**别的进程**的窗口置顶，所以本 helper 只做「枚举 + 图标 +
  权限 + 输入注入」；置顶由 Electron 侧的镜像悬浮窗实现。因此 `list` 输出里的 `pinned`
  恒为 `false`，`pinMode` 恒为 `"overlay"`。

## 构建

```bash
native/macos/build.sh
# 或从任意目录：
bash /path/to/TopMost/native/macos/build.sh
```

- 依赖 Xcode Command Line Tools（`xcrun` 能找到 `swiftc` / `lipo` / `codesign`）。
- 分别以 `-target arm64-apple-macos12.0`、`-target x86_64-apple-macos12.0`、`-O`
  编译，再 `lipo -create` 合并、`codesign --force --sign -` 做 ad-hoc 签名。
- 幂等：可反复执行；只有全部编译成功、签名并校验双架构后才原子替换输出文件，
  失败不会留下半成品。
- 构建脚本会校验产物确实包含 arm64 与 x86_64 两个 slice，否则报错退出。

验证：

```bash
file native/bin/macos/topmost-mac
# native/bin/macos/topmost-mac: Mach-O universal binary with 2 architectures ...
lipo -archs native/bin/macos/topmost-mac        # x86_64 arm64
codesign -dv native/bin/macos/topmost-mac       # Signature=adhoc
```

### 本机工具链注意事项（macOS 27 CLT，仅 arm64）

部分新版 Command Line Tools（本机 macOS 27 的 CLT 即如此）里
`libswiftCompatibility56.a` / `libswiftCompatibilityPacks.a` 只带 `arm64,arm64e`
切片，而 x86_64 且 deployment target < macOS 13 时链接器会强制加载这两个静态库，
导致 x86_64 slice 链接失败（`Undefined symbols: __swift_FORCE_LOAD_$_swiftCompatibility56`）。

`build.sh` 检测到这一特定错误时，会自动用
`-disable-autolinking-runtime-compatibility` 重试该 slice：仍然保持
`-target x86_64-apple-macos12.0` 与 `minOS 12.0`，只是不再 force-load 这两个
向后兼容静态库。该 helper 不使用 Swift 并发/需要 back-deploy shim 的运行时特性
（已验证：同一份源码的 arm64 构建在加/不加该 flag 时 `nm -u` 的未定义符号集合完全一致），
因此 x86_64 slice 不依赖这些 shim。使用完整 Xcode（其兼容库是 universal 的）时
会走正常链接路径，不触发该 fallback。

## 用法

```bash
topmost-mac list [--exclude-pid=<pid> ...]
topmost-mac icon --pid=<pid> [--size=64]
topmost-mac input                    # 长驻 NDJSON 输入注入服务（见下）
topmost-mac permissions
topmost-mac request-screen-capture
topmost-mac request-accessibility
topmost-mac version
topmost-mac selftest                 # 内部诊断（keymap / 事件创建 / raise 匹配）
```

所有一次性命令向 stdout 输出**恰好一行** JSON，诊断信息只写 stderr；成功退出码 0，
失败退出码 1，失败格式为 `{"ok":false,"error":{"code":"...","message":"..."}}`
（错误码沿用 Go helper 的词汇：`unknown_command` / `invalid_params` / `icon_unavailable` /
`internal`）。`input` 是长驻服务，协议见下一节。

### `list`

基于 `CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID)`，保持输入顺序
（即前到后的 z-order）。每个窗口：

```json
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
```

- `id`：`kCGWindowNumber`（CGWindowID）的十进制字符串；Electron 用
  `window:<CGWindowID>:<n>` 与 `desktopCapturer` 的 source id 关联。
- `rect`：直接取 `kCGWindowBounds` 的 X/Y/Width/Height，屏幕坐标点、原点为主屏左上角。
- `app` / `process` / `bundleId`：用 `NSWorkspace.runningApplications` 按 pid 映射
  `localizedName` / `executableURL.lastPathComponent` / `bundleIdentifier`；
  查不到时回退到窗口 owner 名称。
- 过滤规则：`layer == 0`、`alpha > 0.01`、宽高 ≥ 40、标题非空；
  排除 `--exclude-pid` 与环境变量 `TOPMOST_APP_PID`（Electron 传自己的 pid，可重复指定）；
  排除系统 UI（Dock、通知中心、Window Server、Control Center、Stage Manager 等，
  按 bundleId 前缀 + 进程名兜底）。
- **无屏幕录制权限时** macOS 会隐藏 `kCGWindowName`：此时不启用「标题非空」过滤，
  窗口照常返回，`title` 为 `""`（Electron 侧用 `窗口 #<id>` 兜底），不报错。

### `icon`

返回某个运行中进程的**真实 macOS 应用图标**（PNG base64，方形、透明背景）：

```bash
topmost-mac icon --pid=<pid> [--size=64]
```

```json
{"ok":true,"png":"iVBORw0KGgo...","size":64}
```

- `--pid`：必填，正整数，通常来自 `list` 输出里的 `windows[].pid`。
- `--size`：可选，默认 `64`，clamp 到 `[16, 128]`；输出 JSON 里的 `size` 是实际渲染尺寸。
- 图标来源：`NSRunningApplication(processIdentifier:)`，优先
  `NSWorkspace.shared.icon(forFile: bundleURL.path)`，回退 `executableURL.path`；
  图标等比缩放、居中绘制到透明方形画布，再用 `NSBitmapImageRep` 编码 PNG。
- 失败（进程不存在 / 没有 bundle 与可执行文件 / 取不到图标）：
  `{"ok":false,"error":{"code":"icon_unavailable","message":"..."}}`，exit 1。
- 渲染是确定性的（同一 pid + size 多次调用 base64 完全一致），单次调用约 20–40ms；
  Electron 可直接把 `png` 拼成 `data:image/png;base64,<png>` 作为 `img.src`。
- 读取 app 图标**不需要**屏幕录制/辅助功能权限（图标来自 app bundle 文件）。

### `input`（长驻输入注入服务）

置顶的悬浮窗只是镜像，用户对它的点击、滚动、键盘输入必须转发给被置顶的原始窗口。
Electron 主进程只 spawn **一次**本服务，通过 stdin/stdout NDJSON 持续通信：

```bash
topmost-mac input
```

- **生命周期**：无参数启动，长驻；收到 `quit` 或 stdin EOF 后退出（退出码 0）。
- **协议**：stdin 每行一个 JSON 请求，stdout 每行一个 JSON 响应，stderr 只写日志。
  请求：`{"id":1,"cmd":"...","params":{...}}`；响应与 Go helper 一致：
  - 成功：`{"id":1,"ok":true,"result":{...}}`
  - 失败：`{"id":1,"ok":false,"error":{"code":"...","message":"..."}}`
- `id` 原样回显（数字/字符串/null 均可）；非法 JSON、缺 `id`、缺 `cmd` 也会回一行
  error（id 不可得时为 `null`）；空行忽略；请求严格**串行**处理、逐条立即 flush。
- 需要 **辅助功能（Accessibility / 事件投递）** 权限：无权限时 `mouse`、`key`、`raise`、
  `set-frame` 返回 `accessibility_required`（不崩溃、不静默假成功）。`ping`、`permissions`、
  `activate` 不需要权限。
- 坐标：全局屏幕坐标点（左上原点），与 `list` 的 `rect` 同一空间；支持浮点。
- 权限结果在注入器内缓存 500ms（`CGPreflightPostEventAccess` 每次约 3.5–5ms，
  `AXIsProcessTrusted` 约 1–10ms），保证单事件延迟 < 5ms；`ping`/`permissions`
  始终返回实时值，`request-accessibility` 会清空缓存。

| cmd | params | 成功 result | 说明 |
| --- | --- | --- | --- |
| `ping` | – | `{"platform":"darwin","version":"1.0.0","accessibility":bool}` | |
| `permissions` | – | `{"accessibility":bool,"eventPosting":bool}` | `accessibility`=`AXIsProcessTrusted()`；`eventPosting`=`CGPreflightPostEventAccess()` |
| `request-accessibility` | – | `{"granted":bool,"accessibility":bool,"eventPosting":bool}` | `CGRequestPostEventAccess()` 触发系统授权提示；之后用户需到系统设置手动开启 |
| `mouse` | `pid,type,clickCount?,x?,y?,deltaX?,deltaY?` | `{"pid":..,"type":".."}` | 见下；`scroll` 不需要 x/y，其余类型必填 x/y |
| `key` | `pid,code,key?,down,shift?,control?,alt?,meta?,repeat?` | `{"pid":..,"code":"..","down":..}` | 见下 |
| `activate` | `pid` | `{"pid":..,"activated":bool}` | `NSRunningApplication.activate(options:[.activateIgnoringOtherApps])`，无需权限 |
| `raise` | `pid,x,y,width,height` | `{"pid":..,"frame":{...}}` | Accessibility API，见下 |
| `set-frame` | `pid,match{x,y,width,height},frame{x,y,width,height}` | `{"pid":..,"frame":{...}}` | Accessibility API，拖动悬浮窗时移动原窗口，见下 |
| `quit` | – | `{}` | 响应后进程退出码 0；stdin EOF 同样退出 0 |

#### `mouse`

`type`：`move` | `down` | `up` | `rightDown` | `rightUp` | `middleDown` | `middleUp` | `scroll`。

- `x`/`y`：全局屏幕坐标（浮点），应指向目标窗口内的位置；除 `scroll` 外必填。
  `scroll` 可选，Electron 转发滚轮时只传 delta（见下）。
- `clickCount`：可选，默认 1；按下/抬起写入 `kCGMouseEventClickState`。
- **按压状态由服务内部跟踪**：`down`/`rightDown`/`middleDown` 会维护该 pid 的按键栈，
  按住期间收到的 `move` 自动投递 `leftMouseDragged` / `rightMouseDragged` /
  `otherMouseDragged`，因此 Electron 只需转发 pointerdown/pointermove/pointerup，
  目标的拖拽（拖动窗口、框选文本等）即可正常工作；`up`/`rightUp`/`middleUp` 弹出对应按键。
- `scroll`：`deltaX`/`deltaY` 采用 **DOM `WheelEvent` 语义**（正值 = 向下/向右滚动），
  helper 内部取反后用 `kCGScrollEventUnitPixel` 写入 CGEvent（CGEvent 正值 = 向上/向左），
  因此 Electron 可以直接转发 `event.deltaY/deltaX`；小数 delta 取整为 0 时按方向保留 1px。
  滚轮的 location 优先用请求里的 x/y，其次用该 pid 最近一次指针位置，再缺省为 CGEvent
  默认的当前指针位置（保证滚轮落在镜像对应的窗口区域内）。
- 实现：`CGEvent(mouseEventSource:mouseType:mouseCursorPosition:mouseButton:)` 创建，
  `CGEvent.postToPid(pid)` 投递（Swift 中 `CGEventPostToPid` 的替代 API，行为相同）。

#### `key`

- `code`：DOM `KeyboardEvent.code`（按 US 物理布局映射到 macOS virtual keycode），覆盖
  字母、数字、标点、Enter/Escape/Tab/Space/Backspace/Delete/Insert、方向键、
  Home/End/PageUp/PageDown、F1–F12、修饰键与数字键盘（共 100 条映射）。
  未知 code → `unsupported_key`（在权限检查之前返回，便于调试）。
- `key`：可选，DOM `KeyboardEvent.key`；无 command/control 的单字符会写入
  `kCGEventUnicodeString`，保证目标窗口拿到正确文本（非 US 布局也适用）。
- `down`：必填 bool；`shift`/`control`/`alt`/`meta` 可选（映射为 CGEventFlags）；
  `repeat` 可选（`kCGKeyboardEventAutorepeat`）。
- 实现：`CGEvent(keyboardEventSource:virtualKey:keyDown:)` + `CGEvent.postToPid(pid)`。

#### `raise`

Electron 在转发鼠标前调用 `activate` + `raise`，确保输入命中镜像对应的那个窗口：

- 用 `AXUIElementCreateApplication(pid)` + `kAXWindowsAttribute` 枚举目标 app 的窗口，
  读取每个窗口的 `kAXPositionAttribute`/`kAXSizeAttribute`，选择与请求
  `x/y/width/height`（即悬浮窗 bounds ≈ 原窗口 bounds）**最接近**的窗口（L1 距离）。
- 对该窗口执行 `kAXRaiseAction`，并尝试设置 `kAXMainAttribute`、`kAXFocusedAttribute`
  以及 app 的 `kAXFocusedWindowAttribute`（设置失败不算错误，raise 已生效）。
- 成功返回匹配到的 `frame`；无 Accessibility 权限 → `accessibility_required`；
  目标 app 没有可读窗口/取不到 frame → `window_not_found`。
- 相同 pid + frame（±1pt）的结果缓存 250ms，避免每个鼠标事件都做 AX 往返；
  AX messaging timeout 为 0.5s，窗口扫描总预算约 1.5s，目标 app 卡死时也能在
  Electron 的 2.5s `raiseWindow` 超时内返回结果或 `window_not_found`。

#### `set-frame`

用户拖动镜像悬浮窗时，Electron 调用本命令把**原窗口**一起移动/缩放，避免桌面上出现两个
窗口、悬浮窗也不会被跟随逻辑拉回：

```json
{"id":11,"cmd":"set-frame","params":{
  "pid":123,
  "match":{"x":152,"y":73,"width":673,"height":439},
  "frame":{"x":252,"y":173,"width":673,"height":439}
}}
```

- `match`：原窗口**当前** frame，用于复用 `raise` 的窗口匹配逻辑（`kAXWindowsAttribute`
  遍历 + L1 距离选最接近窗口）。
- `frame`：希望设置到的新位置/尺寸；拖动时通常只改 x/y，尺寸保持不变（也支持缩放）。
- 行为：`AXValueCreate(.cgPoint)` 设置 `kAXPositionAttribute`；仅当尺寸确实变化时才用
  `.cgSize` 设置 `kAXSizeAttribute`（避免固定尺寸窗口无谓失败）。设置后重新读取
  `kAXPositionAttribute`/`kAXSizeAttribute` 得到**实际** frame（窗口管理器可能约束几何），
  返回 `{"pid":..,"frame":{x,y,width,height}}`。
- 相同 pid + `match`（±3pt，750ms 内）会复用上次匹配到的 AX 窗口，拖动过程不会反复扫描
  `kAXWindowsAttribute`；实测连续拖动约 **0.3ms/次**。请求与当前 frame 完全一致时直接返回
  （no-op）。
- 移动后旧的 `raise` 缓存失效（下一次 raise 会用新 frame 重新匹配）。
- 无 Accessibility 权限 → `accessibility_required`；找不到窗口 → `window_not_found`；
  AX 拒绝设置（如固定尺寸窗口 resize、全屏窗口移动）→ `internal`（message 带 AXError）。
- 成功返回的 frame 可能因窗口管理器/最小尺寸约束与请求略有差异，Electron 应以返回的
  `frame` 为准更新悬浮窗位置。

#### 错误码

| code | 含义 |
| --- | --- |
| `invalid_params` | JSON/参数缺失或类型错误（含未知 mouse type、set-frame 的 match/frame 非法） |
| `unknown_command` | 未知 `cmd` |
| `accessibility_required` | 需要辅助功能/事件投递权限（`mouse`/`key`/`raise`/`set-frame`） |
| `unsupported_key` | 未知 DOM `KeyboardEvent.code` |
| `process_not_found` | pid 不存在或不是运行中的 app（`mouse`/`key`/`activate`/`raise`/`set-frame`） |
| `window_not_found` | `raise`/`set-frame` 找不到目标 app 的可读窗口 |
| `internal` | 事件创建失败、AX 设置窗口属性失败（如固定尺寸窗口 resize）等内部错误 |

#### 性能 / 线程模型

- 长驻进程只 spawn 一次；请求串行处理，无跨线程共享可变状态（仅两个 500ms TCC 缓存、
  一个 250ms raise 结果缓存、一个 750ms set-frame 窗口缓存与指针/按键跟踪表，
  均只在服务主线程访问）。
- 事件路径 ≈ 缓存权限查询（~0.01µs）+ 进程存活检查（~1µs）+ CGEvent 创建 + 同步
  `CGEvent.postToPid`，远低于 5ms 目标；无权限时立即返回 `accessibility_required`
  （首次 TCC 查询 ~3.5ms 只发生一次）。
- `activate` 约 1ms；`raise` 缓存命中时几乎为零成本，未命中 1–10ms（含 AX 往返）；
  `set-frame` 拖动时约 0.3ms/次（窗口匹配缓存命中，仅 AX set + 读回），首次匹配约数 ms。
- 调试：`TOPMOST_INPUT_DEBUG=1` 时把启动/退出日志写 stderr；默认 stderr 完全静默，
  stdout 永远只有协议 JSON。

#### 示例

```text
$ topmost-mac input
{"id":1,"cmd":"ping"}
{"id":1,"ok":true,"result":{"platform":"darwin","version":"1.0.0","accessibility":false}}
{"id":2,"cmd":"permissions"}
{"id":2,"ok":true,"result":{"accessibility":false,"eventPosting":false}}
{"id":3,"cmd":"mouse","params":{"pid":97989,"x":100.5,"y":200,"type":"down","clickCount":1}}
{"id":3,"ok":false,"error":{"code":"accessibility_required","message":"posting mouse/keyboard events requires Accessibility permission; ..."}}
{"id":4,"cmd":"set-frame","params":{"pid":123,"match":{"x":152,"y":73,"width":673,"height":439},"frame":{"x":252,"y":173,"width":673,"height":439}}}
{"id":4,"ok":true,"result":{"pid":123,"frame":{"x":252,"y":173,"width":673,"height":439}}}
{"id":5,"cmd":"quit"}
{"id":5,"ok":true,"result":{}}
```

### `selftest`（内部诊断）

`topmost-mac selftest` 输出一行 JSON 诊断（`ok` 为总体结果，全部通过 exit 0），用于在
**无 Accessibility 权限**的环境里验证：DOM code → virtual keycode 映射（73 个必需键位
全覆盖 + 21 个抽查值）、8 种鼠标事件 + 滚轮 CGEvent 创建、按住按键时 `move` → drag 事件
升级、键盘事件 flags/unicode/repeat、raise 窗口匹配算法、`set-frame` 使用的
AX position/size `AXValue` 转换与 frame 邻近度匹配，以及事件创建/权限缓存耗时基准。
该命令不属于 Electron 协议。

### `permissions`

```json
{"ok":true,"accessibility":false,"screenRecording":true,"platform":"darwin","version":"1.0.0"}
```

- `accessibility`：`AXIsProcessTrusted()`。
- `screenRecording`：`CGPreflightScreenCaptureAccess()`。

### `request-screen-capture` / `request-accessibility`

分别调用 `CGRequestScreenCaptureAccess()` / `AXIsProcessTrustedWithOptions(prompt: true)`
触发系统授权提示，输出形如
`{"ok":true,"granted":<bool>,"screenRecording":<bool>,"platform":"darwin","version":"1.0.0"}`
（`request-accessibility` 对应字段为 `accessibility`）。系统只会弹一次提示；之后
`granted` 仍为 `false` 是正常的，需要用户到「系统设置 → 隐私与安全性」中手动开启。

### `version`

```json
{"ok":true,"version":"1.0.0","platform":"darwin"}
```

## 权限说明

| 权限 | 是否必需 | 用途 |
| --- | --- | --- |
| 屏幕录制（Screen Recording） | 是 | 读取窗口标题（否则 `title` 为空）以及 Electron `desktopCapturer` 抓取目标窗口画面 |
| 辅助功能（Accessibility） | 仅悬浮窗输入时需要 | `input` 服务的 `mouse`/`key` 事件注入与 `raise`（Accessibility API）；未授权时输入转发返回 `accessibility_required`，悬浮窗仍可查看但不能操作原窗口 |

- 生产环境授权对象是 **TopMost 应用本身**（Electron 主进程），不是单独给 helper 授权：
  由 Electron 启动时，TCC 会把子进程归属到父应用；在「系统设置 → 隐私与安全性 →
  屏幕录制 / 辅助功能」中勾选 TopMost 即可。`input` 服务长驻进程每 500ms 会重新查询
  权限（缓存刷新），用户在系统设置里授权后无需重启 helper 即可开始注入事件。
- 直接在终端里手动运行 `topmost-mac` 时，TCC 归属的是终端/宿主进程——所以终端已有
  屏幕录制/辅助功能权限时，helper 手动运行也能正常读标题、注入事件。
- 本 helper 是 ad-hoc 签名（无 Developer ID），且每次 rebuild 的 cdhash 都会变化，
  所以开发期间系统可能反复要求重新授权；正式打包由 electron-builder 对 app 签名后，
  授权状态才稳定。
- 不要试图用本 helper 修改 TCC 数据库或绕过权限：`request-*` / `input` 的
  `request-accessibility` 只是触发系统标准提示。
