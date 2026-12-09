//go:build windows

package main

import (
	"fmt"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"

	"topmost/helper/internal/protocol"
)

// Windows specific constants (see winuser.h / dwmapi.h).
const (
	gwlStyle      = uint32(0xFFFFFFF0) // GWL_STYLE == -16
	gwlExStyle    = uint32(0xFFFFFFEC) // GWL_EXSTYLE == -20
	wsChild       = uint32(0x40000000)
	wsExTopmost   = uint32(0x00000008)
	wsExToolWnd   = uint32(0x00000080)
	swpNoSize     = uint32(0x0001)
	swpNoMove     = uint32(0x0002)
	swpNoActivate = uint32(0x0010)
	// processPathBuffer is the QueryFullProcessImageNameW buffer size in UTF-16
	// code units; 32768 is the documented maximum path length.
	processPathBuffer = 32768
	// pinVerifyWindow is how long pin/unpin waits for the topmost flag to
	// settle before reporting pin_failed.
	pinVerifyWindow = 300 * time.Millisecond
)

// HWND_TOPMOST (-1) and HWND_NOTOPMOST (-2) as unsigned pointer sized values.
var (
	hwndTopmost    = ^uintptr(0)
	hwndNotTopmost = ^uintptr(1)
)

var (
	user32 = windows.NewLazySystemDLL("user32.dll")

	procGetWindowTextLengthW = user32.NewProc("GetWindowTextLengthW")
	procGetWindowTextW       = user32.NewProc("GetWindowTextW")
	procGetWindowLongPtrW    = user32.NewProc("GetWindowLongPtrW")
	procGetWindowLongW       = user32.NewProc("GetWindowLongW")
	procGetWindowRect        = user32.NewProc("GetWindowRect")
	procIsIconic             = user32.NewProc("IsIconic")
	procSetWindowPos         = user32.NewProc("SetWindowPos")
)

// shellWindowClasses are shell / desktop compositor windows that must never be
// offered as user windows (docs/helper-protocol.md §1).
var shellWindowClasses = map[string]struct{}{
	"Shell_TrayWnd":                       {},
	"Shell_SecondaryTrayWnd":              {},
	"Progman":                             {},
	"WorkerW":                             {},
	"NotifyIconOverflowWindow":            {},
	"TopLevelWindowForOverflowXamlIsland": {},
	"Windows.UI.Core.CoreWindow":          {},
}

type windowsBackend struct {
	filter windowFilter
}

func newBackend(opts backendOptions) Backend {
	return &windowsBackend{filter: newWindowFilter(opts.ExcludePIDs, opts.ExcludeTitles)}
}

func (b *windowsBackend) State() backendState {
	return backendState{
		Platform:  "windows",
		NativePin: true,
		X11:       false,
		Session:   protocol.SessionUnknown,
	}
}

func (b *windowsBackend) Close() {}

func (b *windowsBackend) List() ([]protocol.Window, error) {
	hwnds, err := enumerateTopLevelWindows()
	if err != nil {
		return nil, newHelperError(protocol.CodeInternal, fmt.Sprintf("EnumWindows failed: %v", err))
	}
	windows := make([]protocol.Window, 0, len(hwnds))
	for _, hwnd := range hwnds {
		if win, ok := b.describeWindow(hwnd); ok {
			windows = append(windows, win)
		}
	}
	return windows, nil
}

// describeWindow converts one HWND to a protocol window, applying the platform
// specific filters from docs/helper-protocol.md §1.
func (b *windowsBackend) describeWindow(hwnd uintptr) (protocol.Window, bool) {
	if hwnd == 0 {
		return protocol.Window{}, false
	}
	if getWindowLong(hwnd, gwlStyle)&wsChild != 0 {
		return protocol.Window{}, false
	}
	exStyle := getWindowLong(hwnd, gwlExStyle)
	if exStyle&wsExToolWnd != 0 {
		return protocol.Window{}, false
	}
	if !windows.IsWindowVisible(windows.HWND(hwnd)) {
		return protocol.Window{}, false
	}
	if isIconic(hwnd) {
		return protocol.Window{}, false
	}
	if class := windowClassName(hwnd); isShellWindow(class) {
		return protocol.Window{}, false
	}
	if isCloaked(hwnd) {
		return protocol.Window{}, false
	}
	title := windowTitle(hwnd)
	if title == "" {
		return protocol.Window{}, false
	}
	rect, ok := windowRect(hwnd)
	if !ok {
		return protocol.Window{}, false
	}

	var pid uint32
	if _, err := windows.GetWindowThreadProcessId(windows.HWND(hwnd), &pid); err != nil {
		pid = 0
	}
	path := processImagePath(pid)
	base := ""
	if path != "" {
		base = filepath.Base(path)
		if base == "." {
			base = ""
		}
	}

	win := protocol.Window{
		ID:      strconv.FormatUint(uint64(hwnd), 10),
		Title:   title,
		App:     exeDisplayName(base),
		Process: base,
		Path:    path,
		PID:     int(pid),
		Rect:    rect,
		Pinned:  exStyle&wsExTopmost != 0,
		PinMode: protocol.PinModeNative,
	}
	if !b.filter.accept(&win) {
		return protocol.Window{}, false
	}
	return win, true
}

func (b *windowsBackend) Pin(id string, pinned bool) error {
	hwnd, err := parseWindowsWindowID(id)
	if err != nil {
		return newHelperError(protocol.CodeInvalidParams, err.Error())
	}
	if !isWindow(hwnd) {
		return newHelperError(protocol.CodeWindowNotFound, fmt.Sprintf("window %s does not exist", id))
	}

	insertAfter := hwndTopmost
	if !pinned {
		insertAfter = hwndNotTopmost
	}
	ok, _, callErr := procSetWindowPos.Call(
		hwnd,
		insertAfter,
		0, 0, 0, 0,
		uintptr(swpNoMove|swpNoSize|swpNoActivate),
	)
	if ok == 0 {
		if !isWindow(hwnd) {
			return newHelperError(protocol.CodeWindowNotFound, fmt.Sprintf("window %s disappeared", id))
		}
		return newHelperError(protocol.CodePinFailed, fmt.Sprintf("SetWindowPos failed for window %s: %v", id, callErr))
	}

	// SetWindowPos is synchronous, but verify the resulting WS_EX_TOPMOST flag
	// with a short grace period so a slow window procedure cannot race us.
	deadline := time.Now().Add(pinVerifyWindow)
	for {
		if !isWindow(hwnd) {
			return newHelperError(protocol.CodeWindowNotFound, fmt.Sprintf("window %s disappeared", id))
		}
		topmost := getWindowLong(hwnd, gwlExStyle)&wsExTopmost != 0
		if topmost == pinned {
			return nil
		}
		if time.Now().After(deadline) {
			return newHelperError(protocol.CodePinFailed,
				fmt.Sprintf("window %s did not reach topmost=%v", id, pinned))
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// enumerate windows in EnumWindows order, which is the top-to-bottom z-order.
var (
	enumMu       sync.Mutex
	enumHandles  []uintptr
	enumProc     uintptr
	enumProcOnce sync.Once
)

func enumerateTopLevelWindows() ([]uintptr, error) {
	enumMu.Lock()
	defer enumMu.Unlock()
	enumHandles = enumHandles[:0]

	enumProcOnce.Do(func() {
		enumProc = syscall.NewCallback(func(hwnd uintptr, _ uintptr) uintptr {
			enumHandles = append(enumHandles, hwnd)
			return 1
		})
	})
	if err := windows.EnumWindows(enumProc, nil); err != nil {
		return nil, err
	}
	out := make([]uintptr, len(enumHandles))
	copy(out, enumHandles)
	return out, nil
}

// getWindowLong reads GWL_STYLE / GWL_EXSTYLE. GetWindowLongPtrW is only
// exported on 64-bit Windows, so fall back to GetWindowLongW there.
func getWindowLong(hwnd uintptr, index uint32) uint32 {
	if err := procGetWindowLongPtrW.Find(); err == nil {
		value, _, _ := procGetWindowLongPtrW.Call(hwnd, uintptr(index))
		return uint32(value)
	}
	value, _, _ := procGetWindowLongW.Call(hwnd, uintptr(index))
	return uint32(value)
}

func windowTitle(hwnd uintptr) string {
	length, _, _ := procGetWindowTextLengthW.Call(hwnd)
	if length == 0 {
		return ""
	}
	buf := make([]uint16, int(length)+1)
	copied, _, _ := procGetWindowTextW.Call(hwnd, uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
	if copied == 0 {
		return ""
	}
	if int(copied) > len(buf) {
		copied = uintptr(len(buf))
	}
	return windows.UTF16ToString(buf[:int(copied)])
}

func windowClassName(hwnd uintptr) string {
	buf := make([]uint16, 256)
	copied, err := windows.GetClassName(windows.HWND(hwnd), &buf[0], int32(len(buf)))
	if err != nil || copied <= 0 {
		return ""
	}
	return windows.UTF16ToString(buf[:int(copied)])
}

func isShellWindow(class string) bool {
	_, ok := shellWindowClasses[class]
	return ok
}

func windowRect(hwnd uintptr) (protocol.Rect, bool) {
	var rect windows.Rect
	ok, _, _ := procGetWindowRect.Call(hwnd, uintptr(unsafe.Pointer(&rect)))
	if ok == 0 {
		return protocol.Rect{}, false
	}
	return protocol.Rect{
		X:      int(rect.Left),
		Y:      int(rect.Top),
		Width:  int(rect.Right - rect.Left),
		Height: int(rect.Bottom - rect.Top),
	}, true
}

// isCloaked reports DWM cloaked windows (UWP suspended apps, virtual desktop
// windows that are not on the current desktop, ...).
func isCloaked(hwnd uintptr) bool {
	var cloaked uint32
	err := windows.DwmGetWindowAttribute(
		windows.HWND(hwnd),
		windows.DWMWA_CLOAKED,
		unsafe.Pointer(&cloaked),
		uint32(unsafe.Sizeof(cloaked)),
	)
	return err == nil && cloaked != 0
}

func isWindow(hwnd uintptr) bool {
	return windows.IsWindow(windows.HWND(hwnd))
}

func isIconic(hwnd uintptr) bool {
	ok, _, _ := procIsIconic.Call(hwnd)
	return ok != 0
}

// processImagePath resolves the full executable path of pid; "" when the
// process cannot be queried (protected or already exited).
func processImagePath(pid uint32) string {
	if pid == 0 {
		return ""
	}
	handle, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return ""
	}
	defer windows.CloseHandle(handle)

	buf := make([]uint16, processPathBuffer)
	size := uint32(len(buf))
	if err := windows.QueryFullProcessImageName(handle, 0, &buf[0], &size); err != nil {
		return ""
	}
	return windows.UTF16ToString(buf[:size])
}

// exeDisplayName strips a trailing ".exe" (case-insensitive) from an executable
// file name; it is used as the display name of the application.
func exeDisplayName(base string) string {
	if len(base) > 4 && strings.EqualFold(base[len(base)-4:], ".exe") {
		return base[:len(base)-4]
	}
	return base
}

func parseWindowsWindowID(id string) (uintptr, error) {
	value, err := strconv.ParseUint(strings.TrimSpace(id), 10, 64)
	if err != nil || value == 0 {
		return 0, fmt.Errorf("invalid window id %q", id)
	}
	return uintptr(value), nil
}
