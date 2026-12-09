// Package protocol implements the NDJSON request/response contract shared by
// the TopMost native helpers. It mirrors docs/helper-protocol.md section 1.
//
// The wire format is one JSON object per line in both directions:
//
//	{"id": 1, "cmd": "list"}
//	{"id": 1, "ok": true, "result": {"windows": []}}
//
// Requests that cannot be parsed must still produce an error response (with a
// null id when the id is unavailable), so ParseRequest returns a best-effort
// *Request together with the parse error.
package protocol

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
)

// Wire version reported by ping. Keep in sync with the released helper build.
const Version = "1.0.0"

// PinModeNative is the only pin mode the Go helper supports.
const PinModeNative = "native"

// Icon edge length bounds. The requested size is optional (default 64) and is
// clamped into [MinIconSize, MaxIconSize].
const (
	DefaultIconSize = 64
	MinIconSize     = 16
	MaxIconSize     = 128
)

// NormalizeIconSize clamps a requested icon edge length into the supported
// size range; zero means "not specified" and yields DefaultIconSize.
func NormalizeIconSize(size int) int {
	switch {
	case size == 0:
		return DefaultIconSize
	case size < MinIconSize:
		return MinIconSize
	case size > MaxIconSize:
		return MaxIconSize
	default:
		return size
	}
}

// Session identifiers reported in ping capabilities. Windows has no notion of
// a session and reports SessionUnknown.
const (
	SessionX11     = "x11"
	SessionWayland = "wayland"
	SessionUnknown = "unknown"
)

// Error codes from docs/helper-protocol.md section 1.
const (
	CodeUnknownCommand     = "unknown_command"
	CodeInvalidParams      = "invalid_params"
	CodeWindowNotFound     = "window_not_found"
	CodePinFailed          = "pin_failed"
	CodeX11Unavailable     = "x11_unavailable"
	CodeWaylandUnsupported = "wayland_unsupported"
	CodeUnsupportedWM      = "unsupported_wm"
	CodeIconUnavailable    = "icon_unavailable"
	CodeInternal           = "internal"
)

// Rect is a window rectangle in screen coordinates. For Windows the origin is
// the virtual desktop's top-left corner, for X11 the root window's origin.
type Rect struct {
	X      int `json:"x"`
	Y      int `json:"y"`
	Width  int `json:"width"`
	Height int `json:"height"`
}

// Window is one entry of the list result.
type Window struct {
	// ID is opaque and must be passed back verbatim to pin/unpin.
	// Windows: decimal HWND, e.g. "132456". Linux: 32-bit X11 window id as
	// hex, e.g. "0x3a00007".
	ID string `json:"id"`
	// Title is the trimmed window title. Windows without a title are never
	// returned.
	Title string `json:"title"`
	// App is the display name of the application (exe name without .exe on
	// Windows, WM_CLASS class on Linux).
	App string `json:"app"`
	// Process is the executable name (with .exe on Windows, /proc/<pid>/comm
	// on Linux; empty when unknown).
	Process string `json:"process"`
	// Path is the full executable path when it can be resolved, else "".
	Path string `json:"path"`
	// PID is the process id owning the window.
	PID int `json:"pid"`
	// Rect is the window rectangle in screen coordinates.
	Rect Rect `json:"rect"`
	// Pinned reports whether the window is currently always-on-top.
	Pinned bool `json:"pinned"`
	// PinMode is always "native" for the Go helper.
	PinMode string `json:"pinMode"`
}

// Capabilities is the ping capabilities object.
type Capabilities struct {
	NativePin bool   `json:"nativePin"`
	Overlay   bool   `json:"overlay"`
	X11       bool   `json:"x11"`
	Session   string `json:"session"`
}

// PingResult is the result of the ping command.
type PingResult struct {
	Platform     string       `json:"platform"`
	Version      string       `json:"version"`
	Capabilities Capabilities `json:"capabilities"`
}

// ListResult is the result of the list command.
type ListResult struct {
	Windows []Window `json:"windows"`
}

// PinResult is the result of the pin and unpin commands.
type PinResult struct {
	ID     string `json:"id"`
	Pinned bool   `json:"pinned"`
}

// Error is the error object of a failed response.
type Error struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

// Response is a single NDJSON response line. A success response has OK true and
// a Result, a failure response has OK false and an Error. ID is echoed verbatim
// (it may be a number, a string or null).
type Response struct {
	ID     json.RawMessage `json:"id"`
	OK     bool            `json:"ok"`
	Result any             `json:"result,omitempty"`
	Error  *Error          `json:"error,omitempty"`
}

// Request is one decoded NDJSON request line.
type Request struct {
	// ID is the raw request id so that it can be echoed byte for byte.
	ID json.RawMessage
	// Cmd is the requested command.
	Cmd string
	// Params is the raw params object (nil when absent).
	Params json.RawMessage
}

// PinParams is the params object of the pin and unpin commands.
type PinParams struct {
	ID string `json:"id"`
}

// IconParams is the params object of the icon command.
type IconParams struct {
	// ID is the opaque window id returned by list.
	ID string
	// Size is the target square edge length in pixels, already clamped into
	// [MinIconSize, MaxIconSize].
	Size int
}

// IconResult is the result of the icon command: the window icon encoded as a
// square PNG (no data: prefix) plus the size actually rendered.
type IconResult struct {
	ID   string `json:"id"`
	PNG  string `json:"png"`
	Size int    `json:"size"`
}

var (
	// ErrMissingID is returned for requests without an "id" member.
	ErrMissingID = errors.New(`request is missing "id"`)
	// ErrMissingCmd is returned for requests without a "cmd" member.
	ErrMissingCmd = errors.New(`request is missing "cmd"`)
)

// ParseRequest parses one NDJSON request line. On error it returns the partially
// decoded request (when available) so the caller can echo the id, plus the
// parse error to be reported as invalid_params.
func ParseRequest(line []byte) (*Request, error) {
	if len(bytes.TrimSpace(line)) == 0 {
		return nil, errors.New("empty request")
	}

	var raw struct {
		ID     json.RawMessage `json:"id"`
		Cmd    *string         `json:"cmd"`
		Params json.RawMessage `json:"params"`
	}
	if err := json.Unmarshal(line, &raw); err != nil {
		return nil, fmt.Errorf("invalid JSON request: %w", err)
	}

	req := &Request{ID: raw.ID, Params: raw.Params}
	if len(raw.ID) == 0 {
		return req, ErrMissingID
	}
	if raw.Cmd == nil {
		return req, ErrMissingCmd
	}
	req.Cmd = strings.TrimSpace(*raw.Cmd)
	if req.Cmd == "" {
		return req, ErrMissingCmd
	}
	return req, nil
}

// ParsePinParams decodes and validates the params of a pin/unpin request.
func ParsePinParams(raw json.RawMessage) (PinParams, error) {
	var params PinParams
	if len(bytes.TrimSpace(raw)) == 0 {
		return params, errors.New(`request is missing "params"`)
	}
	if err := json.Unmarshal(raw, &params); err != nil {
		return params, fmt.Errorf("invalid params: %w", err)
	}
	params.ID = strings.TrimSpace(params.ID)
	if params.ID == "" {
		return params, errors.New(`params is missing "id"`)
	}
	return params, nil
}

// ParseIconParams decodes and validates the params of an icon request. The size
// is optional (default 64) and clamped into [MinIconSize, MaxIconSize].
func ParseIconParams(raw json.RawMessage) (IconParams, error) {
	var wire struct {
		ID   string `json:"id"`
		Size *int   `json:"size"`
	}
	if len(bytes.TrimSpace(raw)) == 0 {
		return IconParams{}, errors.New(`request is missing "params"`)
	}
	if err := json.Unmarshal(raw, &wire); err != nil {
		return IconParams{}, fmt.Errorf("invalid params: %w", err)
	}
	id := strings.TrimSpace(wire.ID)
	if id == "" {
		return IconParams{}, errors.New(`params is missing "id"`)
	}
	size := DefaultIconSize
	if wire.Size != nil {
		size = NormalizeIconSize(*wire.Size)
	}
	return IconParams{ID: id, Size: size}, nil
}

// Success builds a success response.
func Success(id json.RawMessage, result any) Response {
	return Response{ID: id, OK: true, Result: result}
}

// Failure builds an error response.
func Failure(id json.RawMessage, code, message string) Response {
	return Response{ID: id, OK: false, Error: &Error{Code: code, Message: message}}
}

// MarshalResponse encodes a response as a single compact JSON line without the
// trailing newline. HTML escaping is disabled so window titles are sent as-is.
func MarshalResponse(resp Response) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(resp); err != nil {
		return nil, err
	}
	return bytes.TrimSuffix(buf.Bytes(), []byte("\n")), nil
}
