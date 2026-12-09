//go:build linux

package main

import (
	"fmt"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jezek/xgb"
	"github.com/jezek/xgb/xproto"

	"topmost/helper/internal/protocol"
)

const (
	// x11PinVerifyWindow is how long pin/unpin waits for the window manager to
	// reflect _NET_WM_STATE_ABOVE before reporting pin_failed.
	x11PinVerifyWindow = 300 * time.Millisecond
	// maxPropertyUnits bounds a single property read (in 32-bit units).
	maxPropertyUnits = 1 << 20
)

type linuxBackend struct {
	filter  windowFilter
	session string
	display string

	mu         sync.Mutex
	conn       *xgb.Conn
	root       xproto.Window
	atoms      ewmhAtoms
	atomsReady bool
}

func newBackend(opts backendOptions) Backend {
	b := &linuxBackend{
		filter:  newWindowFilter(opts.ExcludePIDs, opts.ExcludeTitles),
		display: strings.TrimSpace(os.Getenv("DISPLAY")),
	}
	b.session = detectLinuxSession(b.display)
	if b.session == protocol.SessionX11 {
		// Best effort: ping must still answer when X11 is unusable.
		b.mu.Lock()
		_ = b.connectLocked()
		b.mu.Unlock()
	}
	return b
}

func (b *linuxBackend) State() backendState {
	b.mu.Lock()
	defer b.mu.Unlock()
	state := backendState{Platform: "linux", Session: b.session}
	switch {
	case b.conn != nil:
		state.X11 = true
		state.NativePin = b.atomsReady
	case b.session == protocol.SessionX11:
		// X11 is expected but the connection is currently unavailable.
		state.X11 = false
		state.NativePin = false
	}
	return state
}

func (b *linuxBackend) Close() {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.dropConnLocked()
}

func (b *linuxBackend) List() ([]protocol.Window, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if err := b.connectLocked(); err != nil {
		return nil, err
	}

	clientList, err := getWindowList(b.conn, b.root, b.atoms.netClientList)
	if err != nil {
		b.dropConnLocked()
		return nil, newHelperError(protocol.CodeX11Unavailable,
			fmt.Sprintf("cannot read _NET_CLIENT_LIST: %v", err))
	}
	// _NET_CLIENT_LIST is in initial mapping order; stacking order gives the
	// real z-order. The _NET_CLIENT_LIST_STACKING property is optional.
	stacking, _ := getWindowList(b.conn, b.root, b.atoms.netClientListStacking)

	windows := make([]protocol.Window, 0, len(clientList))
	for _, win := range orderByStacking(clientList, stacking) {
		if result, ok := b.describeWindowLocked(win); ok {
			windows = append(windows, result)
		}
	}
	return windows, nil
}

// describeWindowLocked converts one EWMH client window to a protocol window.
func (b *linuxBackend) describeWindowLocked(win xproto.Window) (protocol.Window, bool) {
	attrs, err := xproto.GetWindowAttributes(b.conn, win).Reply()
	if err != nil || attrs == nil || attrs.MapState != xproto.MapStateViewable {
		return protocol.Window{}, false
	}

	title := decodeWindowTitle(b.windowProperty(win, b.atoms.netWMName, xproto.AtomAny))
	if title == "" {
		title = decodeWindowTitle(b.windowProperty(win, b.atoms.wmName, xproto.AtomAny))
	}
	if title == "" {
		return protocol.Window{}, false
	}
	if !b.windowTypeIncludedLocked(win) {
		return protocol.Window{}, false
	}
	rect, ok := b.windowRectLocked(win)
	if !ok {
		return protocol.Window{}, false
	}

	pid := b.windowPIDLocked(win)
	process, path := linuxProcessInfo(pid)
	app := b.windowClassLocked(win)
	if app == "" {
		app = process
	}

	result := protocol.Window{
		ID:      fmt.Sprintf("0x%x", uint32(win)),
		Title:   title,
		App:     app,
		Process: process,
		Path:    path,
		PID:     pid,
		Rect:    rect,
		Pinned:  b.windowPinnedLocked(win),
		PinMode: protocol.PinModeNative,
	}
	if !b.filter.accept(&result) {
		return protocol.Window{}, false
	}
	return result, true
}

func (b *linuxBackend) Pin(id string, pinned bool) error {
	win, err := parseLinuxWindowID(id)
	if err != nil {
		return newHelperError(protocol.CodeInvalidParams, err.Error())
	}

	b.mu.Lock()
	defer b.mu.Unlock()
	if err := b.connectLocked(); err != nil {
		return err
	}
	if !b.windowExistsLocked(win) {
		return newHelperError(protocol.CodeWindowNotFound, fmt.Sprintf("window %s does not exist", id))
	}

	action := uint32(0)
	if pinned {
		action = 1
	}
	event := xproto.ClientMessageEvent{
		Format: 32,
		Window: win,
		Type:   b.atoms.netWMState,
		Data: xproto.ClientMessageDataUnionData32New([]uint32{
			action,
			uint32(b.atoms.netWMStateAbove),
			0, // second property, unused for _NET_WM_STATE_ABOVE
			1, // source indication: normal application
			0, // unused
		}),
	}
	eventMask := uint32(xproto.EventMaskSubstructureRedirect | xproto.EventMaskSubstructureNotify)
	if err := xproto.SendEventChecked(b.conn, false, b.root, eventMask, string(event.Bytes())).Check(); err != nil {
		if !b.windowExistsLocked(win) {
			return newHelperError(protocol.CodeWindowNotFound, fmt.Sprintf("window %s disappeared", id))
		}
		return newHelperError(protocol.CodePinFailed,
			fmt.Sprintf("cannot send _NET_WM_STATE for window %s: %v", id, err))
	}
	b.conn.Sync()

	deadline := time.Now().Add(x11PinVerifyWindow)
	for {
		pinnedState, err := b.windowPinnedLockedErr(win)
		if err != nil {
			if !b.windowExistsLocked(win) {
				return newHelperError(protocol.CodeWindowNotFound, fmt.Sprintf("window %s disappeared", id))
			}
			return newHelperError(protocol.CodePinFailed,
				fmt.Sprintf("cannot verify _NET_WM_STATE for window %s: %v", id, err))
		}
		if pinnedState == pinned {
			return nil
		}
		if time.Now().After(deadline) {
			return newHelperError(protocol.CodePinFailed,
				fmt.Sprintf("window %s did not reach _NET_WM_STATE_ABOVE=%v", id, pinned))
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func (b *linuxBackend) Icon(id string, size int) ([]byte, error) {
	win, err := parseLinuxWindowID(id)
	if err != nil {
		return nil, newHelperError(protocol.CodeInvalidParams, err.Error())
	}
	size = protocol.NormalizeIconSize(size)

	b.mu.Lock()
	defer b.mu.Unlock()
	if err := b.connectLocked(); err != nil {
		return nil, err
	}
	if !b.windowExistsLocked(win) {
		return nil, newHelperError(protocol.CodeWindowNotFound, fmt.Sprintf("window %s does not exist", id))
	}

	value, _, format, err := getProperty(b.conn, win, b.atoms.netWMIcon, xproto.AtomCardinal)
	if err != nil {
		if !b.windowExistsLocked(win) {
			return nil, newHelperError(protocol.CodeWindowNotFound, fmt.Sprintf("window %s disappeared", id))
		}
		return nil, newHelperError(protocol.CodeIconUnavailable,
			fmt.Sprintf("cannot read _NET_WM_ICON for window %s: %v", id, err))
	}
	if format != 32 || len(value) == 0 {
		return nil, newHelperError(protocol.CodeIconUnavailable,
			fmt.Sprintf("window %s has no _NET_WM_ICON", id))
	}
	frames := parseNetWMIcon(value)
	frame, ok := selectIconFrame(frames, size)
	if !ok {
		return nil, newHelperError(protocol.CodeIconUnavailable,
			fmt.Sprintf("window %s has no decodable _NET_WM_ICON frame", id))
	}
	png, err := composeIconPNG(argbToNRGBA(frame), size)
	if err != nil {
		return nil, newHelperError(protocol.CodeIconUnavailable,
			fmt.Sprintf("cannot encode icon for window %s: %v", id, err))
	}
	return png, nil
}

// connectLocked establishes the X11 connection and verifies EWMH support. It is
// a no-op when already connected.
func (b *linuxBackend) connectLocked() error {
	if b.conn != nil {
		return nil
	}
	switch b.session {
	case protocol.SessionWayland:
		return newHelperError(protocol.CodeWaylandUnsupported,
			"Wayland session: native window pinning requires X11")
	case protocol.SessionX11:
		// continue below
	default:
		return newHelperError(protocol.CodeX11Unavailable,
			"no X11 display found (DISPLAY is not set)")
	}

	conn, err := xgb.NewConn()
	if err != nil {
		return newHelperError(protocol.CodeX11Unavailable,
			fmt.Sprintf("cannot connect to X11 display %q: %v", b.display, err))
	}
	setup := xproto.Setup(conn)
	screen := setup.DefaultScreen(conn)
	if screen == nil {
		conn.Close()
		return newHelperError(protocol.CodeX11Unavailable, "X11 connection has no default screen")
	}

	var atoms ewmhAtoms
	if err := internEWMHAtoms(conn, &atoms); err != nil {
		conn.Close()
		return newHelperError(protocol.CodeInternal, fmt.Sprintf("cannot resolve EWMH atoms: %v", err))
	}
	if err := checkEWMHSupport(conn, screen.Root, &atoms); err != nil {
		conn.Close()
		return err
	}

	b.conn = conn
	b.root = screen.Root
	b.atoms = atoms
	b.atomsReady = true
	return nil
}

func (b *linuxBackend) dropConnLocked() {
	if b.conn != nil {
		b.conn.Close()
		b.conn = nil
	}
	b.atomsReady = false
}

// windowProperty reads a window property; it returns nil when absent.
func (b *linuxBackend) windowProperty(win xproto.Window, property, propType xproto.Atom) []byte {
	value, _, _, err := getProperty(b.conn, win, property, propType)
	if err != nil {
		return nil
	}
	return value
}

func (b *linuxBackend) windowTypeIncludedLocked(win xproto.Window) bool {
	types, err := getAtomList(b.conn, win, b.atoms.netWMWindowType)
	if err != nil {
		return false
	}
	return windowTypeIncluded(types, &b.atoms)
}

func (b *linuxBackend) windowPIDLocked(win xproto.Window) int {
	value, _, format, err := getProperty(b.conn, win, b.atoms.netWMPid, xproto.AtomAny)
	if err != nil || format != 32 || len(value) < 4 {
		return 0
	}
	return int(xgb.Get32(value))
}

func (b *linuxBackend) windowClassLocked(win xproto.Window) string {
	value, _, format, err := getProperty(b.conn, win, b.atoms.wmClass, xproto.AtomAny)
	if err != nil || format != 8 || len(value) == 0 {
		return ""
	}
	return decodeWMClass(value)
}

func (b *linuxBackend) windowPinnedLocked(win xproto.Window) bool {
	pinned, err := b.windowPinnedLockedErr(win)
	return err == nil && pinned
}

func (b *linuxBackend) windowPinnedLockedErr(win xproto.Window) (bool, error) {
	states, err := getAtomList(b.conn, win, b.atoms.netWMState)
	if err != nil {
		return false, err
	}
	return containsAtom(states, b.atoms.netWMStateAbove), nil
}

func (b *linuxBackend) windowRectLocked(win xproto.Window) (protocol.Rect, bool) {
	geometry, err := xproto.GetGeometry(b.conn, xproto.Drawable(win)).Reply()
	if err != nil || geometry == nil {
		return protocol.Rect{}, false
	}
	x, y := int(geometry.X), int(geometry.Y)
	// Absolute coordinates (root origin) via TranslateCoordinates.
	if translated, err := xproto.TranslateCoordinates(b.conn, win, b.root, 0, 0).Reply(); err == nil && translated != nil {
		x, y = int(translated.DstX), int(translated.DstY)
	}
	return protocol.Rect{
		X:      x,
		Y:      y,
		Width:  int(geometry.Width),
		Height: int(geometry.Height),
	}, true
}

func (b *linuxBackend) windowExistsLocked(win xproto.Window) bool {
	if win == 0 {
		return false
	}
	attrs, err := xproto.GetWindowAttributes(b.conn, win).Reply()
	return err == nil && attrs != nil
}

// internEWMHAtoms resolves every atom the helper needs.
func internEWMHAtoms(conn *xgb.Conn, atoms *ewmhAtoms) error {
	specs := []struct {
		target *xproto.Atom
		name   string
	}{
		{&atoms.utf8String, "UTF8_STRING"},
		{&atoms.wmName, "WM_NAME"},
		{&atoms.wmClass, "WM_CLASS"},
		{&atoms.netSupported, "_NET_SUPPORTED"},
		{&atoms.netSupportingWMCheck, "_NET_SUPPORTING_WM_CHECK"},
		{&atoms.netClientList, "_NET_CLIENT_LIST"},
		{&atoms.netClientListStacking, "_NET_CLIENT_LIST_STACKING"},
		{&atoms.netWMName, "_NET_WM_NAME"},
		{&atoms.netWMPid, "_NET_WM_PID"},
		{&atoms.netWMState, "_NET_WM_STATE"},
		{&atoms.netWMStateAbove, "_NET_WM_STATE_ABOVE"},
		{&atoms.netWMIcon, "_NET_WM_ICON"},
		{&atoms.netWMWindowType, "_NET_WM_WINDOW_TYPE"},
		{&atoms.typeNormal, "_NET_WM_WINDOW_TYPE_NORMAL"},
		{&atoms.typeDialog, "_NET_WM_WINDOW_TYPE_DIALOG"},
		{&atoms.typeUtility, "_NET_WM_WINDOW_TYPE_UTILITY"},
		{&atoms.typeDock, "_NET_WM_WINDOW_TYPE_DOCK"},
		{&atoms.typeDesktop, "_NET_WM_WINDOW_TYPE_DESKTOP"},
		{&atoms.typeSplash, "_NET_WM_WINDOW_TYPE_SPLASH"},
		{&atoms.typeTooltip, "_NET_WM_WINDOW_TYPE_TOOLTIP"},
	}
	for _, spec := range specs {
		atom, err := internAtom(conn, spec.name)
		if err != nil {
			return fmt.Errorf("intern %s: %w", spec.name, err)
		}
		*spec.target = atom
	}
	return nil
}

func internAtom(conn *xgb.Conn, name string) (xproto.Atom, error) {
	reply, err := xproto.InternAtom(conn, false, uint16(len(name)), name).Reply()
	if err != nil {
		return 0, err
	}
	if reply == nil {
		return 0, fmt.Errorf("empty InternAtom reply for %q", name)
	}
	return reply.Atom, nil
}

// checkEWMHSupport reports unsupported_wm when the window manager does not
// expose the EWMH properties this helper depends on.
func checkEWMHSupport(conn *xgb.Conn, root xproto.Window, atoms *ewmhAtoms) error {
	reply, err := xproto.GetProperty(conn, false, root, atoms.netSupportingWMCheck, xproto.AtomWindow, 0, 1).Reply()
	if err != nil {
		return newHelperError(protocol.CodeUnsupportedWM,
			fmt.Sprintf("cannot read _NET_SUPPORTING_WM_CHECK: %v", err))
	}
	if reply == nil || reply.Format != 32 || len(reply.Value) < 4 {
		return newHelperError(protocol.CodeUnsupportedWM,
			"window manager does not support EWMH (_NET_SUPPORTING_WM_CHECK is missing)")
	}
	supportingWindow := xproto.Window(xgb.Get32(reply.Value))
	if supportingWindow == 0 {
		return newHelperError(protocol.CodeUnsupportedWM, "window manager reports no EWMH check window")
	}
	own, err := xproto.GetProperty(conn, false, supportingWindow, atoms.netSupportingWMCheck, xproto.AtomWindow, 0, 1).Reply()
	if err != nil || own == nil || own.Format != 32 || len(own.Value) < 4 {
		return newHelperError(protocol.CodeUnsupportedWM,
			"window manager EWMH check window does not expose _NET_SUPPORTING_WM_CHECK")
	}

	supported, err := getAtomList(conn, root, atoms.netSupported)
	if err != nil {
		return newHelperError(protocol.CodeUnsupportedWM,
			fmt.Sprintf("cannot read _NET_SUPPORTED: %v", err))
	}
	if len(supported) == 0 {
		return newHelperError(protocol.CodeUnsupportedWM, "window manager does not expose _NET_SUPPORTED")
	}
	required := []struct {
		name string
		atom xproto.Atom
	}{
		{"_NET_CLIENT_LIST", atoms.netClientList},
		{"_NET_WM_STATE", atoms.netWMState},
		{"_NET_WM_STATE_ABOVE", atoms.netWMStateAbove},
	}
	for _, requirement := range required {
		if !containsAtom(supported, requirement.atom) {
			return newHelperError(protocol.CodeUnsupportedWM,
				fmt.Sprintf("window manager does not support %s", requirement.name))
		}
	}
	return nil
}

// getProperty reads a full property value, looping over the X11 reply size
// limit when needed. A missing property yields format 0 and a nil value.
func getProperty(conn *xgb.Conn, win xproto.Window, property, propType xproto.Atom) ([]byte, xproto.Atom, byte, error) {
	var (
		value      []byte
		actualType xproto.Atom
		format     byte
		offset     uint32
	)
	for {
		reply, err := xproto.GetProperty(conn, false, win, property, propType, offset, maxPropertyUnits).Reply()
		if err != nil {
			return nil, 0, 0, err
		}
		if reply == nil || reply.Format == 0 {
			return nil, 0, 0, nil
		}
		actualType = reply.Type
		format = reply.Format
		value = append(value, reply.Value...)
		if reply.BytesAfter == 0 || len(reply.Value) == 0 {
			return value, actualType, format, nil
		}
		if len(value) >= maxPropertyUnits*4 {
			return value, actualType, format, fmt.Errorf("property value exceeds %d bytes", maxPropertyUnits*4)
		}
		// LongOffset is expressed in 32-bit units.
		offset += uint32((len(reply.Value) + 3) / 4)
	}
}

func getWindowList(conn *xgb.Conn, win xproto.Window, property xproto.Atom) ([]xproto.Window, error) {
	value, _, format, err := getProperty(conn, win, property, xproto.AtomWindow)
	if err != nil {
		return nil, err
	}
	if format != 32 {
		return nil, nil
	}
	return windowsFromPropertyValue(value), nil
}

func getAtomList(conn *xgb.Conn, win xproto.Window, property xproto.Atom) ([]xproto.Atom, error) {
	value, _, format, err := getProperty(conn, win, property, xproto.AtomAny)
	if err != nil {
		return nil, err
	}
	if format != 32 {
		return nil, nil
	}
	return atomsFromPropertyValue(value), nil
}

// linuxProcessInfo resolves the process executable name (comm) and path (exe)
// from /proc. Both are best effort and empty on failure.
func linuxProcessInfo(pid int) (name, path string) {
	if pid <= 0 {
		return "", ""
	}
	procDir := "/proc/" + strconv.Itoa(pid)
	if data, err := os.ReadFile(procDir + "/comm"); err == nil {
		name = strings.TrimSpace(string(data))
	}
	if link, err := os.Readlink(procDir + "/exe"); err == nil {
		path = strings.TrimSuffix(link, " (deleted)")
	}
	return name, path
}
