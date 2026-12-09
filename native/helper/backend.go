package main

import "topmost/helper/internal/protocol"

// backendState is the capability snapshot reported by ping.
type backendState struct {
	Platform  string
	NativePin bool
	X11       bool
	Session   string
}

// backendOptions carries the command line / environment based filters.
type backendOptions struct {
	// ExcludePIDs hides windows owned by these processes.
	ExcludePIDs []int
	// ExcludeTitles hides windows whose title contains one of these strings
	// (case-insensitive, debug aid).
	ExcludeTitles []string
}

// Backend is the platform specific window manager. One backend instance is
// created at startup and used serially by the request loop.
type Backend interface {
	// State reports platform and pinning capability for ping.
	State() backendState
	// List returns the visible top-level windows ordered from top to bottom in
	// z-order. It returns an empty (non-nil) slice when there is no window.
	List() ([]protocol.Window, error)
	// Pin pins (pinned == true) or unpins a window identified by the opaque id
	// previously returned from List. It must not move, resize or focus the
	// window.
	Pin(id string, pinned bool) error
	// Icon renders the icon of a window identified by the opaque id as a square
	// PNG with an edge length of size pixels (size is already normalized to
	// [MinIconSize, MaxIconSize]). It returns an icon_unavailable helperError
	// when the window has no usable icon.
	Icon(id string, size int) ([]byte, error)
	// Close releases platform resources.
	Close()
}

// helperError is a Backend error that carries one of the protocol error codes.
type helperError struct {
	Code    string
	Message string
}

func (e *helperError) Error() string { return e.Message }

func newHelperError(code, message string) *helperError {
	return &helperError{Code: code, Message: message}
}
