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
	"image"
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
	netWMIcon             xproto.Atom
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

// netWMIconMaxDimension guards against corrupt _NET_WM_ICON properties that
// would otherwise allocate absurd amounts of memory.
const netWMIconMaxDimension = 4096

// iconFrame is one frame of the _NET_WM_ICON property: a width×height ARGB
// pixel array (each uint32 is 0xAARRGGBB).
type iconFrame struct {
	width  int
	height int
	pixels []uint32
}

// parseNetWMIcon decodes an X11 _NET_WM_ICON property value. The property is a
// sequence of frames, each laid out as [width, height, width*height ARGB
// uint32 cards]. Malformed or truncated trailing data is ignored.
func parseNetWMIcon(value []byte) []iconFrame {
	if len(value) < 8 {
		return nil
	}
	cards := len(value) / 4
	card := func(index int) uint32 { return xgb.Get32(value[index*4:]) }

	frames := make([]iconFrame, 0, 1)
	offset := 0
	for offset+2 <= cards {
		width := int(card(offset))
		height := int(card(offset + 1))
		if width <= 0 || height <= 0 || width > netWMIconMaxDimension || height > netWMIconMaxDimension {
			break
		}
		count := width * height
		if offset+2+count > cards {
			break
		}
		pixels := make([]uint32, count)
		for index := 0; index < count; index++ {
			pixels[index] = card(offset + 2 + index)
		}
		frames = append(frames, iconFrame{width: width, height: height, pixels: pixels})
		offset += 2 + count
	}
	return frames
}

// Icon frames whose larger edge is in this range are preferred: they are large
// enough to look good at any requested size but small enough to avoid huge
// properties. Frames outside the range are only used when nothing else exists.
const (
	preferredIconFrameMin = 64
	preferredIconFrameMax = 128
)

// selectIconFrame picks the best frame for the requested icon size:
//  1. if any frame has a larger edge in [64, 128], the one closest to the
//     requested size is used (larger frames win ties),
//  2. otherwise the largest available frame is used.
func selectIconFrame(frames []iconFrame, target int) (iconFrame, bool) {
	if len(frames) == 0 {
		return iconFrame{}, false
	}
	candidates := make([]iconFrame, 0, len(frames))
	for _, frame := range frames {
		size := iconFrameSize(frame)
		if size >= preferredIconFrameMin && size <= preferredIconFrameMax {
			candidates = append(candidates, frame)
		}
	}
	if len(candidates) == 0 {
		best := frames[0]
		for _, frame := range frames[1:] {
			if frame.width*frame.height > best.width*best.height {
				best = frame
			}
		}
		return best, true
	}
	best := candidates[0]
	bestDistance := iconFrameDistance(best, target)
	for _, frame := range candidates[1:] {
		distance := iconFrameDistance(frame, target)
		if distance < bestDistance ||
			(distance == bestDistance && frame.width*frame.height > best.width*best.height) {
			best, bestDistance = frame, distance
		}
	}
	return best, true
}

// iconFrameSize returns the larger edge of a frame in pixels.
func iconFrameSize(frame iconFrame) int {
	if frame.height > frame.width {
		return frame.height
	}
	return frame.width
}

func iconFrameDistance(frame iconFrame, target int) int {
	distance := iconFrameSize(frame) - target
	if distance < 0 {
		distance = -distance
	}
	return distance
}

// argbToNRGBA converts one ARGB icon frame into an NRGBA image. Frames whose
// alpha channel is zero everywhere (legacy applications that never set alpha)
// are treated as fully opaque.
func argbToNRGBA(frame iconFrame) *image.NRGBA {
	img := image.NewNRGBA(image.Rect(0, 0, frame.width, frame.height))
	anyAlpha := false
	for index, pixel := range frame.pixels {
		alpha := uint8(pixel >> 24)
		if alpha != 0 {
			anyAlpha = true
		}
		img.Pix[index*4+0] = uint8(pixel >> 16)
		img.Pix[index*4+1] = uint8(pixel >> 8)
		img.Pix[index*4+2] = uint8(pixel)
		img.Pix[index*4+3] = alpha
	}
	if !anyAlpha {
		for index := 3; index < len(img.Pix); index += 4 {
			img.Pix[index] = 0xff
		}
	}
	return img
}
