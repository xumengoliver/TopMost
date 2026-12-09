package main

import (
	"strings"

	"topmost/helper/internal/protocol"
)

// minWindowSize is the smallest accepted window edge in pixels; smaller windows
// are treated as tooltips/menus and filtered out (docs/helper-protocol.md §1).
const minWindowSize = 40

// windowFilter holds the platform-independent list filters: minimum size,
// title presence, excluded process ids and excluded title substrings.
type windowFilter struct {
	excludePIDs   map[int]struct{}
	excludeTitles []string
}

func newWindowFilter(pids []int, titles []string) windowFilter {
	f := windowFilter{excludePIDs: make(map[int]struct{}, len(pids))}
	for _, pid := range pids {
		if pid > 0 {
			f.excludePIDs[pid] = struct{}{}
		}
	}
	for _, title := range titles {
		title = strings.ToLower(strings.TrimSpace(title))
		if title != "" {
			f.excludeTitles = append(f.excludeTitles, title)
		}
	}
	return f
}

// excludedPID reports whether windows of the given process must be hidden
// (--exclude-pid, TOPMOST_APP_PID and the helper's own pid).
func (f windowFilter) excludedPID(pid int) bool {
	_, ok := f.excludePIDs[pid]
	return ok
}

// accept normalizes the window title, enforces the shared list filters and
// reports whether the window should be returned. Platform backends are expected
// to call it only for windows that already passed the platform-specific checks.
func (f windowFilter) accept(win *protocol.Window) bool {
	win.Title = strings.TrimSpace(win.Title)
	if win.Title == "" {
		return false
	}
	if win.Rect.Width < minWindowSize || win.Rect.Height < minWindowSize {
		return false
	}
	if f.excludedPID(win.PID) {
		return false
	}
	if len(f.excludeTitles) > 0 {
		title := strings.ToLower(win.Title)
		for _, needle := range f.excludeTitles {
			if strings.Contains(title, needle) {
				return false
			}
		}
	}
	if win.PinMode == "" {
		win.PinMode = protocol.PinModeNative
	}
	return true
}
