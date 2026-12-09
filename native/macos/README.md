# macOS Swift helper（`topmost-mac`）

`native/macos/` 下的 Swift 一次性 CLI，供 Electron 主进程在 macOS 上枚举窗口、读取应用
图标和查询 TCC 权限。协议见 [`docs/helper-protocol.md`](../../docs/helper-protocol.md) 第 2 节，
整体设计见 [`docs/architecture.md`](../../docs/architecture.md)。

- 只使用系统框架（AppKit / CoreGraphics / ApplicationServices），无第三方依赖、无 SwiftPM。
- 产物：`native/bin/macos/topmost-mac`，universal binary（arm64 + x86_64），
  `minOS 12.0`，ad-hoc 签名。`native/bin/` 已被 `.gitignore` 忽略。
- macOS 没有公开 API 可以把**别的进程**的窗口置顶，所以本 helper 只做「枚举 + 图标 + 权限」；
  置顶由 Electron 侧的镜像悬浮窗实现。因此输出里的 `pinned` 恒为 `false`，
  `pinMode` 恒为 `"overlay"`。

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
topmost-mac permissions
topmost-mac request-screen-capture
topmost-mac request-accessibility
topmost-mac version
```

所有命令向 stdout 输出**恰好一行** JSON，诊断信息只写 stderr；成功退出码 0，失败退出码 1，
失败格式为 `{"ok":false,"error":{"code":"...","message":"..."}}`
（错误码沿用 Go helper 的词汇：`unknown_command` / `invalid_params` / `icon_unavailable` / `internal`）。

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
| 辅助功能（Accessibility） | 否 | 当前镜像悬浮方案不需要；仅为诊断/将来尝试原生置顶而暴露 |

- 生产环境授权对象是 **TopMost 应用本身**（Electron 主进程），不是单独给 helper 授权：
  由 Electron 启动时，TCC 会把子进程归属到父应用；在「系统设置 → 隐私与安全性 →
  屏幕录制」中勾选 TopMost 即可。
- 直接在终端里手动运行 `topmost-mac` 时，TCC 归属的是终端/宿主进程——所以终端已有
  屏幕录制权限时，helper 手动运行也能读到标题。
- 本 helper 是 ad-hoc 签名（无 Developer ID），且每次 rebuild 的 cdhash 都会变化，
  所以开发期间系统可能反复要求重新授权；正式打包由 electron-builder 对 app 签名后，
  授权状态才稳定。
- 不要试图用本 helper 修改 TCC 数据库或绕过权限：`request-*` 只是触发系统标准提示。
