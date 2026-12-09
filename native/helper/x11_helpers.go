//go:build linux || darwin

// Pure Go X11 / EWMH helpers shared by the Linux backend.
//
// They live outside backend_linux.go (which carries a "linux" build tag) so
// that their behaviour can be unit tested on any development machine. They only
// manipulate protocol values and never talk to an X server, with one exception:
// detectLinuxSession reads the process environment.
package main

import (
	"bytes"
	"fmt"
	"os"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/jezek/xgb"
	"github.com/jezek/xgb/xproto"

	"topmost/helper/internal/protocol"
)

// ewmhAtoms are the X11 atoms used by the helper.
type ewmhAtoms struct {
	utf8String            xproto.Atom
	wmName                xproto.Atom
	wmClass               xproto.Atom
	netSupported          xproto.Atom
	netSupportingWMCheck  xproto.Atom
	netClientList         xproto.Atom
	netClientListStacking xproto.Atom
	netWMName             xproto.Atom
	netWMPid              xproto.Atom
	netWMState            xproto.Atom
	netWMStateAbove       xproto.Atom
	netWMWindowType       xproto.Atom
	typeNormal            xproto.Atom
	typeDialog            xproto.Atom
	typeUtility           xproto.Atom
	typeDock              xproto.Atom
	typeDesktop           xproto.Atom
	typeSplash            xproto.Atom
	typeTooltip           xproto.Atom
}

// detectLinuxSession classifies the graphical session from the environment.
// A pure Wayland session has no DISPLAY, which is the case the protocol calls
// out explicitly (ping keeps working, list answers wayland_unsupported).
func detectLinuxSession(display string) string {
	if strings.TrimSpace(display) != "" {
		return protocol.SessionX11
	}
	if strings.TrimSpace(os.Getenv("WAYLAND_DISPLAY")) != "" {
		return protocol.SessionWayland
	}
	if strings.EqualFold(strings.TrimSpace(os.Getenv("XDG_SESSION_TYPE")), "wayland") {
		return protocol.SessionWayland
	}
	return protocol.SessionUnknown
}

// parseLinuxWindowID parses the opaque window id returned by list. Base 0 keeps
// the hexadecimal form ("0x3a00007") working while still accepting decimals.
func parseLinuxWindowID(id string) (xproto.Window, error) {
	value, err := strconv.ParseUint(strings.TrimSpace(id), 0, 32)
	if err != nil || value == 0 {
		return 0, fmt.Errorf("invalid window id %q", id)
	}
	return xproto.Window(value), nil
}

// orderByStacking reorders the EWMH client list (mapping order) into top-to-
// bottom z-order using _NET_CLIENT_LIST_STACKING, which the spec defines as
// bottom-to-top. Windows missing from the stacking property are appended in
// client list order.
func orderByStacking(clientList, stacking []xproto.Window) []xproto.Window {
	if len(stacking) == 0 {
		return clientList
	}
	inClientList := make(map[xproto.Window]struct{}, len(clientList))
	for _, win := range clientList {
		inClientList[win] = struct{}{}
	}
	ordered := make([]xproto.Window, 0, len(clientList))
	seen := make(map[xproto.Window]struct{}, len(clientList))
	for index := len(stacking) - 1; index >= 0; index-- {
		win := stacking[index]
		if _, ok := inClientList[win]; !ok {
			continue
		}
		if _, ok := seen[win]; ok {
			continue
		}
		seen[win] = struct{}{}
		ordered = append(ordered, win)
	}
	for _, win := range clientList {
		if _, ok := seen[win]; ok {
			continue
		}
		seen[win] = struct{}{}
		ordered = append(ordered, win)
	}
	return ordered
}

// windowsFromPropertyValue decodes a format-32 WINDOW property value.
func windowsFromPropertyValue(value []byte) []xproto.Window {
	windows := make([]xproto.Window, 0, len(value)/4)
	for index := 0; index+4 <= len(value); index += 4 {
		windows = append(windows, xproto.Window(xgb.Get32(value[index:])))
	}
	return windows
}

// atomsFromPropertyValue decodes a format-32 ATOM property value.
func atomsFromPropertyValue(value []byte) []xproto.Atom {
	atoms := make([]xproto.Atom, 0, len(value)/4)
	for index := 0; index+4 <= len(value); index += 4 {
		atoms = append(atoms, xproto.Atom(xgb.Get32(value[index:])))
	}
	return atoms
}

func containsAtom(atoms []xproto.Atom, target xproto.Atom) bool {
	for _, atom := range atoms {
		if atom == target {
			return true
		}
	}
	return false
}

// decodeWMClass extracts the class member of WM_CLASS ("instance\0class\0").
func decodeWMClass(value []byte) string {
	parts := bytes.Split(bytes.TrimRight(value, "\x00"), []byte{0})
	if len(parts) >= 2 && len(parts[1]) > 0 {
		return decodeText(parts[1])
	}
	if len(parts) > 0 {
		return decodeText(parts[0])
	}
	return ""
}

// decodeWindowTitle turns a raw title property into a JSON safe string.
func decodeWindowTitle(value []byte) string {
	return decodeText(bytes.TrimRight(value, "\x00"))
}

// decodeText decodes an X11 text property. _NET_WM_NAME is UTF-8, WM_NAME /
// WM_CLASS are ISO-8859-1; prefer UTF-8 when the bytes already are valid UTF-8.
func decodeText(value []byte) string {
	value = bytes.TrimRight(value, "\x00")
	if len(value) == 0 {
		return ""
	}
	if utf8.Valid(value) {
		return string(value)
	}
	var builder strings.Builder
	builder.Grow(len(value))
	for _, b := range value {
		if b < 0x80 {
			builder.WriteByte(b)
		} else {
			builder.WriteRune(rune(b))
		}
	}
	return builder.String()
}

// windowTypeIncluded implements the _NET_WM_WINDOW_TYPE filter: DOCK / DESKTOP /
// SPLASH / TOOLTIP are excluded; NORMAL / DIALOG / UTILITY are kept. Windows
// without a type property are treated as normal windows.
func windowTypeIncluded(types []xproto.Atom, atoms *ewmhAtoms) bool {
	if len(types) == 0 {
		return true
	}
	included := false
	for _, windowType := range types {
		switch windowType {
		case atoms.typeDock, atoms.typeDesktop, atoms.typeSplash, atoms.typeTooltip:
			return false
		case atoms.typeNormal, atoms.typeDialog, atoms.typeUtility:
			included = true
		}
	}
	return included
}
