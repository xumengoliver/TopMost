//go:build linux || darwin

package main

import (
	"testing"

	"github.com/jezek/xgb"
	"github.com/jezek/xgb/xproto"

	"topmost/helper/internal/protocol"
)

func TestDetectLinuxSession(t *testing.T) {
	cases := []struct {
		name           string
		display        string
		waylandDisplay string
		sessionType    string
		want           string
	}{
		{name: "x11 display", display: ":0", want: protocol.SessionX11},
		{name: "wayland display", display: "", waylandDisplay: "wayland-0", want: protocol.SessionWayland},
		{name: "wayland session type", display: "", sessionType: "wayland", want: protocol.SessionWayland},
		{name: "wayland session type mixed case", display: "  ", sessionType: "Wayland", want: protocol.SessionWayland},
		{name: "no graphical session", display: "", want: protocol.SessionUnknown},
		{name: "x11 wins over wayland env", display: ":1", waylandDisplay: "wayland-0", sessionType: "wayland", want: protocol.SessionX11},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			t.Setenv("DISPLAY", tc.display)
			t.Setenv("WAYLAND_DISPLAY", tc.waylandDisplay)
			t.Setenv("XDG_SESSION_TYPE", tc.sessionType)
			if got := detectLinuxSession(tc.display); got != tc.want {
				t.Fatalf("detectLinuxSession(%q) = %q, want %q", tc.display, got, tc.want)
			}
		})
	}
}

func TestParseLinuxWindowID(t *testing.T) {
	valid := map[string]xproto.Window{
		"0x3a00007": 0x3a00007,
		"0X3A00007": 0x3a00007,
		"42":        42,
		" 0x10 ":    0x10,
	}
	for id, want := range valid {
		got, err := parseLinuxWindowID(id)
		if err != nil {
			t.Fatalf("parseLinuxWindowID(%q) error = %v", id, err)
		}
		if got != want {
			t.Fatalf("parseLinuxWindowID(%q) = %d, want %d", id, got, want)
		}
	}
	for _, id := range []string{"", " ", "0", "0x0", "nope", "0x1g", "0x100000000"} {
		if _, err := parseLinuxWindowID(id); err == nil {
			t.Fatalf("parseLinuxWindowID(%q) = nil error, want error", id)
		}
	}
}

func TestOrderByStacking(t *testing.T) {
	cases := []struct {
		name       string
		clientList []xproto.Window
		stacking   []xproto.Window
		want       []xproto.Window
	}{
		{
			name:       "reverse bottom to top stacking",
			clientList: []xproto.Window{1, 2, 3},
			stacking:   []xproto.Window{1, 2, 3},
			want:       []xproto.Window{3, 2, 1},
		},
		{
			name:       "no stacking property keeps client order",
			clientList: []xproto.Window{1, 2, 3},
			stacking:   nil,
			want:       []xproto.Window{1, 2, 3},
		},
		{
			name:       "non client windows ignored",
			clientList: []xproto.Window{10, 20},
			stacking:   []xproto.Window{99, 20, 98, 10},
			want:       []xproto.Window{10, 20},
		},
		{
			name:       "missing windows appended in client order",
			clientList: []xproto.Window{1, 2, 3, 4},
			stacking:   []xproto.Window{2, 1},
			want:       []xproto.Window{1, 2, 3, 4},
		},
		{
			name:       "duplicates ignored",
			clientList: []xproto.Window{1, 2},
			stacking:   []xproto.Window{1, 2, 1},
			want:       []xproto.Window{1, 2},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := orderByStacking(tc.clientList, tc.stacking)
			if len(got) != len(tc.want) {
				t.Fatalf("orderByStacking() = %v, want %v", got, tc.want)
			}
			for index := range got {
				if got[index] != tc.want[index] {
					t.Fatalf("orderByStacking() = %v, want %v", got, tc.want)
				}
			}
		})
	}
}

func TestPropertyValueDecoding(t *testing.T) {
	value := make([]byte, 12)
	xgb.Put32(value[0:], 10)
	xgb.Put32(value[4:], 20)
	xgb.Put32(value[8:], 30)

	windows := windowsFromPropertyValue(value)
	if len(windows) != 3 || windows[0] != 10 || windows[1] != 20 || windows[2] != 30 {
		t.Fatalf("windowsFromPropertyValue() = %v", windows)
	}
	atoms := atomsFromPropertyValue(value)
	if len(atoms) != 3 || atoms[0] != 10 || atoms[2] != 30 {
		t.Fatalf("atomsFromPropertyValue() = %v", atoms)
	}
	if got := windowsFromPropertyValue([]byte{1, 2}); len(got) != 0 {
		t.Fatalf("partial value must not decode: %v", got)
	}
}

func TestDecodeText(t *testing.T) {
	cases := []struct {
		name  string
		value []byte
		want  string
	}{
		{name: "utf8", value: []byte("微信"), want: "微信"},
		{name: "latin1", value: []byte{0x63, 0x61, 0x66, 0xe9}, want: "café"},
		{name: "nul terminated", value: []byte("Hello\x00"), want: "Hello"},
		{name: "empty", value: nil, want: ""},
		{name: "nul only", value: []byte{0}, want: ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := decodeText(tc.value); got != tc.want {
				t.Fatalf("decodeText(%v) = %q, want %q", tc.value, got, tc.want)
			}
		})
	}
}

func TestDecodeWMClass(t *testing.T) {
	if got := decodeWMClass([]byte("wechat\x00WeChat\x00")); got != "WeChat" {
		t.Fatalf("decodeWMClass() = %q, want %q", got, "WeChat")
	}
	if got := decodeWMClass([]byte("only-instance\x00")); got != "only-instance" {
		t.Fatalf("decodeWMClass() = %q, want %q", got, "only-instance")
	}
	if got := decodeWMClass(nil); got != "" {
		t.Fatalf("decodeWMClass(nil) = %q, want empty", got)
	}
}

func TestWindowTypeIncluded(t *testing.T) {
	atoms := &ewmhAtoms{
		typeNormal:  1,
		typeDialog:  2,
		typeUtility: 3,
		typeDock:    4,
		typeDesktop: 5,
		typeSplash:  6,
		typeTooltip: 7,
	}
	cases := []struct {
		name  string
		types []xproto.Atom
		want  bool
	}{
		{name: "no type property", types: nil, want: true},
		{name: "normal", types: []xproto.Atom{1}, want: true},
		{name: "dialog", types: []xproto.Atom{2}, want: true},
		{name: "utility", types: []xproto.Atom{3}, want: true},
		{name: "dock", types: []xproto.Atom{4}, want: false},
		{name: "desktop", types: []xproto.Atom{5}, want: false},
		{name: "splash", types: []xproto.Atom{6}, want: false},
		{name: "tooltip", types: []xproto.Atom{7}, want: false},
		{name: "dock wins over normal", types: []xproto.Atom{1, 4}, want: false},
		{name: "unknown type only", types: []xproto.Atom{42}, want: false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := windowTypeIncluded(tc.types, atoms); got != tc.want {
				t.Fatalf("windowTypeIncluded(%v) = %v, want %v", tc.types, got, tc.want)
			}
		})
	}
}
