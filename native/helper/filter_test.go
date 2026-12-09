package main

import (
	"testing"

	"topmost/helper/internal/protocol"
)

func window(id, title string, pid int, width, height int) protocol.Window {
	return protocol.Window{
		ID:    id,
		Title: title,
		PID:   pid,
		Rect:  protocol.Rect{X: 0, Y: 0, Width: width, Height: height},
	}
}

func TestWindowFilterTitle(t *testing.T) {
	f := newWindowFilter(nil, nil)

	win := window("1", "  WeChat  ", 100, 800, 600)
	if !f.accept(&win) {
		t.Fatal("window with a title should be accepted")
	}
	if win.Title != "WeChat" {
		t.Fatalf("title = %q, want trimmed %q", win.Title, "WeChat")
	}
	if win.PinMode != protocol.PinModeNative {
		t.Fatalf("pinMode = %q, want %q", win.PinMode, protocol.PinModeNative)
	}

	for _, title := range []string{"", "   ", "\t\n"} {
		win := window("1", title, 100, 800, 600)
		if f.accept(&win) {
			t.Fatalf("window with title %q must be rejected", title)
		}
	}
}

func TestWindowFilterMinSize(t *testing.T) {
	f := newWindowFilter(nil, nil)
	cases := []struct {
		width, height int
		want          bool
	}{
		{800, 600, true},
		{40, 40, true},
		{39, 600, false},
		{800, 39, false},
		{0, 0, false},
	}
	for _, tc := range cases {
		win := window("1", "win", 1, tc.width, tc.height)
		if got := f.accept(&win); got != tc.want {
			t.Fatalf("accept(%dx%d) = %v, want %v", tc.width, tc.height, got, tc.want)
		}
	}
}

func TestWindowFilterExcludePID(t *testing.T) {
	f := newWindowFilter([]int{1234, 0, -5}, nil)
	if f.accept(windowPtr(window("1", "own", 1234, 800, 600))) {
		t.Fatal("window of an excluded pid must be rejected")
	}
	if !f.accept(windowPtr(window("2", "other", 42, 800, 600))) {
		t.Fatal("window of another pid must be accepted")
	}
	// pid 0 and negative pids in the option list are ignored.
	if !f.accept(windowPtr(window("3", "zero", 0, 800, 600))) {
		t.Fatal("window with pid 0 must be accepted when only invalid pids are excluded")
	}
}

func TestWindowFilterExcludeTitle(t *testing.T) {
	f := newWindowFilter(nil, []string{"TopMost", "  Status  ", ""})
	if f.accept(windowPtr(window("1", "TopMost 设置", 1, 800, 600))) {
		t.Fatal("window with excluded title substring must be rejected")
	}
	if f.accept(windowPtr(window("2", "status monitor", 1, 800, 600))) {
		t.Fatal("excluded title match must be case-insensitive")
	}
	if !f.accept(windowPtr(window("3", "WeChat", 1, 800, 600))) {
		t.Fatal("unrelated window must be accepted")
	}
}

func windowPtr(w protocol.Window) *protocol.Window { return &w }
