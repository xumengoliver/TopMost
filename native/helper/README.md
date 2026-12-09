# TopMost Go native helper (Windows / Linux)

Long-running native window helper used by the TopMost Electron app on Windows and
Linux. It is a single, statically linked Go binary that speaks newline-delimited
JSON (NDJSON) over stdin/stdout; `stderr` is reserved for logs. The wire contract
is specified in [`docs/helper-protocol.md`](../../docs/helper-protocol.md) §1.

```
Electron main  ──stdin/stdout NDJSON──►  topmost-helper (Windows / Linux)
```

The helper never opens a port and never changes focus, position or size of the
windows it pins.

## Layout

| Path | Purpose |
| --- | --- |
| `main.go` | entry point, flag parsing (`--exclude-pid`, `--exclude-title`, `--log-level`), stderr logger |
| `server.go` | NDJSON request loop, dispatch, error mapping |
| `backend.go` | `Backend` interface, backend options, protocol-aware error type |
| `filter.go` | platform independent list filters (title, min size, excluded pids/titles) |
| `backend_windows.go` | Win32 implementation (`EnumWindows`, `SetWindowPos`, DWM) |
| `icon_windows.go` | Win32 icon extraction (`WM_GETICON`, `GCLP_HICON`, `SHGetFileInfoW`, GDI → PNG) |
| `backend_linux.go` | X11/EWMH implementation (`jezek/xgb`, pure Go) |
| `icon.go` | platform independent icon canvas: contain-fit scaling, transparent padding, PNG encoding |
| `x11_helpers.go` | pure EWMH decoding/ordering helpers (`_NET_WM_ICON` parsing etc., unit tested on any OS) |
| `backend_other.go` | build-only stub for darwin/other OSes used by tests only |
| `internal/protocol` | request/response types, parsing and NDJSON encoding |
| `build.sh` | build entry point used by `scripts/build-native.cjs` |
| `README.md` | this file |

## Dependencies

Pure Go, no cgo (`CGO_ENABLED=0`), so every target can be cross compiled from any
host:

- [`golang.org/x/sys`](https://pkg.go.dev/golang.org/x/sys/windows) — Win32 syscalls.
- [`github.com/jezek/xgb`](https://github.com/jezek/xgb) — X11 protocol client.

## Build

```sh
# current platform (no-op with exit 0 on macOS: the Swift helper is used there)
./build.sh

# explicit target; prints the produced executable path on stdout
./build.sh windows amd64 native/bin/windows-amd64
./build.sh windows arm64 native/bin/windows-arm64
./build.sh linux   amd64 native/bin/linux-amd64
./build.sh linux   arm64 native/bin/linux-arm64
```

`build.sh <goos> <goarch> <output-dir>` writes
`<output-dir>/topmost-helper` (or `topmost-helper.exe` on Windows), prints the
absolute executable path on the last stdout line and sends diagnostics to
stderr. Windows binaries are built with `-H=windowsgui` so no console window is
created when Electron spawns them.

Raw cross compile commands:

```sh
CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -trimpath \
  -ldflags "-s -w -H=windowsgui" -o topmost-helper.exe .
CGO_ENABLED=0 GOOS=linux   GOARCH=amd64 go build -trimpath \
  -ldflags "-s -w" -o topmost-helper .
```

The Go toolchain is located through `$GO`, `PATH`, `/opt/homebrew/bin/go`,
`/opt/homebrew/opt/go/bin/go` or `/usr/local/go/bin/go` (in this order).

## Run / debug

```sh
printf '%s\n' '{"id":1,"cmd":"ping"}' '{"id":2,"cmd":"list"}' '{"id":3,"cmd":"quit"}' \
  | ./topmost-helper
```

```
topmost-helper [--exclude-pid=<pid>]... [--exclude-title=<text>]... [--log-level=error|debug]
```

- `--exclude-pid` (repeatable) — hide windows of the given process.
- `--exclude-title` (repeatable) — hide windows whose title contains the text
  (case-insensitive, debugging aid).
- `TOPMOST_APP_PID` environment variable — added to the exclude list.
- The helper's own pid is always excluded.
- `--log-level=debug` logs request/response metadata to stderr.

## Implementation notes

### Protocol

- One request per stdin line, one response per stdout line, strictly serial.
  Blank lines are ignored. `quit` answers `{"id":...,"ok":true,"result":{}}` and
  exits 0. stdin EOF also exits 0.
- The stdin scanner accepts lines up to 4 MiB (the protocol requires at least
  1 MiB) so long window titles do not fail parsing.
- stdout only ever contains protocol JSON; every log line goes to stderr.
- Malformed input always gets an error response: bad JSON, missing `id` and
  missing `cmd` are reported as `invalid_params` with `"id": null` when the id is
  unknown. The request `id` is echoed byte for byte (number, string, null).
- Errors use the documented codes: `unknown_command`, `invalid_params`,
  `window_not_found`, `pin_failed`, `x11_unavailable`, `wayland_unsupported`,
  `unsupported_wm`, `icon_unavailable`, `internal`.
- `ping` reports `version = 1.0.0`, `capabilities.overlay = false` and:
  - Windows: `platform: "windows"`, `nativePin: true`, `x11: false`,
    `session: "unknown"` (the session field is X11/Wayland specific).
  - Linux/X11: `platform: "linux"`, `nativePin: true`, `x11: true`,
    `session: "x11"`.
  - Pure Wayland (no `DISPLAY`): `nativePin: false`, `x11: false`,
    `session: "wayland"`; `list`/`pin` answer `wayland_unsupported`.
- `list` returns `[]` (never `null`) when there is no window. The list result
  deliberately carries no icon data; Electron calls `icon` once per new window.
- `icon` (`{"cmd":"icon","params":{"id":"<windowId>","size":64}}`) returns
  `{"id":"<windowId>","png":"<base64 PNG>","size":64}`. `size` is optional
  (default 64) and clamped into `[16, 128]`; the PNG is square, RGBA, and the
  icon is aspect-fit centered with transparent padding. `png` is bare base64
  (no `data:` prefix). Errors: `invalid_params` (bad/missing id or size),
  `window_not_found`, `icon_unavailable` (window exists but has no usable icon).

### Windows

- Enumerates top-level windows with `EnumWindows` (z-order order, topmost first).
- Filters `WS_CHILD`, `WS_EX_TOOLWINDOW`, invisible and minimized windows,
  windows with an empty title, windows smaller than 40 px, DWM cloaked windows
  (`DWMWA_CLOAKED != 0`) and shell windows (`Shell_TrayWnd`,
  `Shell_SecondaryTrayWnd`, `Progman`, `WorkerW`, `NotifyIconOverflowWindow`,
  `TopLevelWindowForOverflowXamlIsland`, `Windows.UI.Core.CoreWindow`).
- `id` is the decimal `HWND`; `title` is the trimmed `GetWindowTextW` value;
  `pid` comes from `GetWindowThreadProcessId`; `path` from
  `QueryFullProcessImageNameW`; `app` is the exe file name without `.exe`
  (case-insensitive); `pinned` is `WS_EX_TOPMOST`.
- `pin`/`unpin` call
  `SetWindowPos(HWND_TOPMOST|HWND_NOTOPMOST, SWP_NOMOVE|SWP_NOSIZE|SWP_NOACTIVATE)`
  and verify `WS_EX_TOPMOST` afterwards (retried for up to 300 ms). The window is
  never activated, moved or resized. `pin_failed` when the flag does not settle;
  `window_not_found` when the handle is gone.
- `icon` tries `WM_GETICON(ICON_BIG)`, then `WM_GETICON(ICON_SMALL2/SMALL)`
  (`SendMessageTimeoutW`, 100 ms timeout so hung apps cannot block the helper),
  then the class icon (`GetClassLongPtrW(GCLP_HICON / GCLP_HICONSM)`), and
  finally the executable icon (`SHGetFileInfoW(SHGFI_ICON|SHGFI_LARGEICON)`).
  The HICON is converted to 32bpp top-down BGRA with
  `GetIconInfo`→`GetObject`→`GetDIBits` (fallback `DrawIconEx` for monochrome
  icons); icons without alpha are treated as opaque. GDI objects are released
  (`DeleteObject`/`DeleteDC`, `DestroyIcon` only for shell-owned handles).

### Linux (X11)

- EWMH only, no cgo. Atoms: `_NET_CLIENT_LIST`, `_NET_CLIENT_LIST_STACKING`,
  `_NET_WM_NAME` (fallback `WM_NAME`), `WM_CLASS`, `_NET_WM_PID`,
  `_NET_WM_STATE`, `_NET_WM_WINDOW_TYPE`, `_NET_WM_STATE_ABOVE`.
- Only `_NET_CLIENT_LIST` entries with `map_state == IsViewable` are returned.
  `_NET_CLIENT_LIST_STACKING` is bottom-to-top in EWMH, so it is used to return
  the list in real top-to-bottom z-order; windows missing from it keep the
  client-list order. A WM that does not expose the required EWMH properties is
  reported as `unsupported_wm`; a broken/absent X connection as
  `x11_unavailable`.
- Excludes `_NET_WM_WINDOW_TYPE_DOCK/DESKTOP/SPLASH/TOOLTIP`; keeps
  `NORMAL`/`DIALOG`/`UTILITY` and windows without a type property.
- `id` is the 32-bit X11 window id in hex (`0x3a00007`); `rect` is absolute
  (root origin) geometry via `TranslateCoordinates`; `app` is the `WM_CLASS`
  class (falls back to the process name when missing); `process` is
  `/proc/<pid>/comm`; `path` is `/proc/<pid>/exe` (best effort); `pinned` is
  `_NET_WM_STATE_ABOVE`.
- `pin`/`unpin` send an EWMH `_NET_WM_STATE` ClientMessage to the root window
  (`action` 1/0, `data[1] = _NET_WM_STATE_ABOVE`, source indication 1) and poll
  `_NET_WM_STATE` for up to 300 ms to verify the result (`pin_failed` on
  timeout, `window_not_found` if the window disappears).
- `icon` reads `_NET_WM_ICON` (a sequence of `[width, height, ARGB uint32...]`
  frames). Frame selection prefers frames whose larger edge is in `[64, 128]`
  (closest to the requested size, larger frame wins ties); if no frame is in
  that range the largest available frame is used. ARGB is decoded from the X11
  32-bit property values (little-endian cards) with alpha; frames whose alpha
  channel is zero everywhere are treated as opaque. Missing/undecodable
  property → `icon_unavailable`. Note: some window managers (e.g. Openbox)
  inject a generic fallback `_NET_WM_ICON`; the helper returns whatever the
  property contains, as the protocol defines the property as the icon source.
- A pure Wayland session (no `DISPLAY`) still answers `ping`; `list`/`pin`
  return `wayland_unsupported` so the UI can show an explanation; `icon`
  answers `wayland_unsupported` as well.

### macOS

macOS has no Go helper: `native/macos` (Swift) provides the overlay based
implementation. `backend_other.go` exists only so `go vet` / `go test` work on
macOS development machines; `build.sh` never builds a darwin binary.

## Testing

```sh
gofmt -l .                                  # must be empty
go vet ./...                                # darwin stub
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go vet ./...
GOOS=linux   GOARCH=amd64 CGO_ENABLED=0 go vet ./...
go test ./...
```

Tests cover the JSON protocol (parsing, id echo, error codes, NDJSON framing,
`icon` params/size clamping), the request loop with a fake backend, the shared
window filters, icon canvas composition (contain-fit, transparent padding,
alpha), and the pure X11 helpers (session detection, z-order ordering, property
decoding, `_NET_WM_ICON` frame parsing/selection, window type filtering).
`icon` runtime validation on Linux needs X11 (or Docker + Xvfb); the Windows
icon path is compile/vet verified and follows the Win32 API chain above.
