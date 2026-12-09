package main

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"strings"
	"testing"

	"topmost/helper/internal/protocol"
)

// fakeBackend records the calls made by the server and returns canned results.
type fakeBackend struct {
	state    backendState
	windows  []protocol.Window
	listErr  error
	pinErr   error
	pinCalls []pinCall
	closed   bool
}

type pinCall struct {
	id     string
	pinned bool
}

func (f *fakeBackend) State() backendState { return f.state }

func (f *fakeBackend) List() ([]protocol.Window, error) { return f.windows, f.listErr }

func (f *fakeBackend) Pin(id string, pinned bool) error {
	f.pinCalls = append(f.pinCalls, pinCall{id: id, pinned: pinned})
	return f.pinErr
}

func (f *fakeBackend) Close() { f.closed = true }

// rawResponse is the decoded form of one response line.
type rawResponse struct {
	ID     json.RawMessage `json:"id"`
	OK     bool            `json:"ok"`
	Result json.RawMessage `json:"result"`
	Error  *protocol.Error `json:"error"`
}

// runServer feeds input to a server and returns the parsed response lines and
// the raw stdout bytes.
func runServer(t *testing.T, backend *fakeBackend, input string) ([]rawResponse, []byte) {
	t.Helper()
	var buf bytes.Buffer
	srv := newServer(backend, bufio.NewWriter(&buf), newLogger(io.Discard, false))
	if err := srv.serve(strings.NewReader(input)); err != nil {
		t.Fatalf("serve() error = %v", err)
	}
	raw := buf.Bytes()

	var responses []rawResponse
	for _, line := range bytes.Split(raw, []byte("\n")) {
		if len(line) == 0 {
			continue
		}
		var resp rawResponse
		if err := json.Unmarshal(line, &resp); err != nil {
			t.Fatalf("response line %q is not valid JSON: %v", line, err)
		}
		if resp.OK && resp.Error != nil {
			t.Fatalf("success response carries an error: %s", line)
		}
		if !resp.OK && resp.Error == nil {
			t.Fatalf("failure response is missing an error: %s", line)
		}
		responses = append(responses, resp)
	}
	return responses, raw
}

func decodeResult[T any](t *testing.T, resp rawResponse) T {
	t.Helper()
	var result T
	if err := json.Unmarshal(resp.Result, &result); err != nil {
		t.Fatalf("result is not valid JSON: %v (%s)", err, resp.Result)
	}
	return result
}

func TestServeList(t *testing.T) {
	backend := &fakeBackend{
		state: backendState{Platform: "windows", NativePin: true, Session: protocol.SessionUnknown},
		windows: []protocol.Window{{
			ID: "132456", Title: "微信", App: "WeChat", Process: "WeChat.exe",
			Path: `C:\Program Files\Tencent\WeChat\WeChat.exe`, PID: 12345,
			Rect:   protocol.Rect{X: 100, Y: 80, Width: 900, Height: 700},
			Pinned: false, PinMode: protocol.PinModeNative,
		}},
	}
	responses, raw := runServer(t, backend, "{\"id\":1,\"cmd\":\"list\"}\n")
	if len(responses) != 1 {
		t.Fatalf("got %d responses, want 1", len(responses))
	}
	resp := responses[0]
	if !resp.OK || string(resp.ID) != "1" {
		t.Fatalf("unexpected response: %s", resp.Result)
	}
	list := decodeResult[protocol.ListResult](t, resp)
	if len(list.Windows) != 1 || list.Windows[0].ID != "132456" || list.Windows[0].Title != "微信" {
		t.Fatalf("unexpected windows: %+v", list.Windows)
	}
	if !bytes.HasSuffix(raw, []byte("\n")) {
		t.Fatalf("response must be newline terminated: %q", raw)
	}
}

func TestServeEmptyListIsArray(t *testing.T) {
	backend := &fakeBackend{windows: nil}
	responses, raw := runServer(t, backend, "{\"id\":1,\"cmd\":\"list\"}\n")
	if len(responses) != 1 || !responses[0].OK {
		t.Fatalf("unexpected responses: %+v", responses)
	}
	if !bytes.Contains(raw, []byte(`{"windows":[]}`)) {
		t.Fatalf("empty window list must serialize as []: %s", raw)
	}
}

func TestServePing(t *testing.T) {
	backend := &fakeBackend{state: backendState{Platform: "linux", NativePin: true, X11: true, Session: protocol.SessionX11}}
	responses, _ := runServer(t, backend, "{\"id\":\"p1\",\"cmd\":\"ping\"}\n")
	if len(responses) != 1 || !responses[0].OK {
		t.Fatalf("unexpected responses: %+v", responses)
	}
	ping := decodeResult[protocol.PingResult](t, responses[0])
	if ping.Platform != "linux" || ping.Version != protocol.Version {
		t.Fatalf("unexpected ping: %+v", ping)
	}
	if !ping.Capabilities.NativePin || !ping.Capabilities.X11 || ping.Capabilities.Session != protocol.SessionX11 {
		t.Fatalf("unexpected capabilities: %+v", ping.Capabilities)
	}
	if ping.Capabilities.Overlay {
		t.Fatalf("overlay must always be false for the Go helper")
	}
}

func TestServeUnknownCommand(t *testing.T) {
	backend := &fakeBackend{}
	responses, _ := runServer(t, backend, "{\"id\":3,\"cmd\":\"frobnicate\"}\n")
	if len(responses) != 1 || responses[0].OK {
		t.Fatalf("unexpected responses: %+v", responses)
	}
	if responses[0].Error.Code != protocol.CodeUnknownCommand {
		t.Fatalf("error code = %q, want %q", responses[0].Error.Code, protocol.CodeUnknownCommand)
	}
}

func TestServeMalformedJSON(t *testing.T) {
	cases := []string{
		"{\"id\":1,\"cmd\":\n",
		"not json at all\n",
		"[]\n",
	}
	for _, input := range cases {
		backend := &fakeBackend{}
		responses, _ := runServer(t, backend, input)
		if len(responses) != 1 || responses[0].OK {
			t.Fatalf("input %q: unexpected responses %+v", input, responses)
		}
		if responses[0].Error.Code != protocol.CodeInvalidParams {
			t.Fatalf("input %q: error code = %q, want invalid_params", input, responses[0].Error.Code)
		}
		if string(responses[0].ID) != "null" {
			t.Fatalf("input %q: id = %s, want null", input, responses[0].ID)
		}
	}
}

func TestServeMissingID(t *testing.T) {
	backend := &fakeBackend{}
	responses, _ := runServer(t, backend, "{\"cmd\":\"list\"}\n")
	if len(responses) != 1 || responses[0].OK || responses[0].Error.Code != protocol.CodeInvalidParams {
		t.Fatalf("unexpected responses: %+v", responses)
	}
	if string(responses[0].ID) != "null" {
		t.Fatalf("id = %s, want null", responses[0].ID)
	}
}

func TestServeIDIsEchoedVerbatim(t *testing.T) {
	backend := &fakeBackend{}
	responses, _ := runServer(t, backend,
		"{\"id\":7,\"cmd\":\"ping\"}\n"+
			"{\"id\":\"req-2\",\"cmd\":\"ping\"}\n"+
			"{\"id\":null,\"cmd\":\"ping\"}\n")
	if len(responses) != 3 {
		t.Fatalf("got %d responses, want 3", len(responses))
	}
	want := []string{"7", `"req-2"`, "null"}
	for i, wantID := range want {
		if got := string(responses[i].ID); got != wantID {
			t.Fatalf("response %d id = %s, want %s", i, got, wantID)
		}
	}
}

func TestServePinUnpin(t *testing.T) {
	backend := &fakeBackend{}
	responses, _ := runServer(t, backend,
		"{\"id\":1,\"cmd\":\"pin\",\"params\":{\"id\":\"12345\"}}\n"+
			"{\"id\":2,\"cmd\":\"unpin\",\"params\":{\"id\":\"12345\"}}\n")
	if len(responses) != 2 {
		t.Fatalf("got %d responses, want 2", len(responses))
	}
	first := decodeResult[protocol.PinResult](t, responses[0])
	if !first.Pinned || first.ID != "12345" {
		t.Fatalf("unexpected pin result: %+v", first)
	}
	second := decodeResult[protocol.PinResult](t, responses[1])
	if second.Pinned || second.ID != "12345" {
		t.Fatalf("unexpected unpin result: %+v", second)
	}
	if len(backend.pinCalls) != 2 {
		t.Fatalf("backend Pin calls = %d, want 2", len(backend.pinCalls))
	}
	if !backend.pinCalls[0].pinned || backend.pinCalls[1].pinned {
		t.Fatalf("unexpected backend calls: %+v", backend.pinCalls)
	}
}

func TestServePinParamErrors(t *testing.T) {
	cases := []string{
		"{\"id\":1,\"cmd\":\"pin\"}\n",
		"{\"id\":2,\"cmd\":\"pin\",\"params\":{}}\n",
		"{\"id\":3,\"cmd\":\"pin\",\"params\":{\"id\":\"\"}}\n",
		"{\"id\":4,\"cmd\":\"pin\",\"params\":{\"id\":123}}\n",
		"{\"id\":5,\"cmd\":\"unpin\",\"params\":null}\n",
	}
	for _, input := range cases {
		backend := &fakeBackend{}
		responses, _ := runServer(t, backend, input)
		if len(responses) != 1 || responses[0].OK {
			t.Fatalf("input %q: unexpected responses %+v", input, responses)
		}
		if responses[0].Error.Code != protocol.CodeInvalidParams {
			t.Fatalf("input %q: error code = %q, want invalid_params", input, responses[0].Error.Code)
		}
		if len(backend.pinCalls) != 0 {
			t.Fatalf("input %q: backend must not be called on invalid params", input)
		}
	}
}

func TestServeBackendErrorMapping(t *testing.T) {
	cases := []struct {
		name string
		err  error
		code string
	}{
		{"window not found", newHelperError(protocol.CodeWindowNotFound, "gone"), protocol.CodeWindowNotFound},
		{"pin failed", newHelperError(protocol.CodePinFailed, "denied"), protocol.CodePinFailed},
		{"wayland", newHelperError(protocol.CodeWaylandUnsupported, "no x11"), protocol.CodeWaylandUnsupported},
		{"x11 unavailable", newHelperError(protocol.CodeX11Unavailable, "no display"), protocol.CodeX11Unavailable},
		{"unsupported wm", newHelperError(protocol.CodeUnsupportedWM, "no ewmh"), protocol.CodeUnsupportedWM},
		{"plain error becomes internal", errors.New("boom"), protocol.CodeInternal},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			backend := &fakeBackend{pinErr: tc.err}
			responses, _ := runServer(t, backend, "{\"id\":1,\"cmd\":\"pin\",\"params\":{\"id\":\"42\"}}\n")
			if len(responses) != 1 || responses[0].OK {
				t.Fatalf("unexpected responses: %+v", responses)
			}
			if responses[0].Error.Code != tc.code {
				t.Fatalf("error code = %q, want %q", responses[0].Error.Code, tc.code)
			}
		})
	}
}

func TestServeListBackendError(t *testing.T) {
	backend := &fakeBackend{listErr: newHelperError(protocol.CodeWaylandUnsupported, "wayland session")}
	responses, _ := runServer(t, backend, "{\"id\":1,\"cmd\":\"list\"}\n")
	if len(responses) != 1 || responses[0].Error == nil || responses[0].Error.Code != protocol.CodeWaylandUnsupported {
		t.Fatalf("unexpected responses: %+v", responses)
	}
}

func TestServeQuitStopsLoop(t *testing.T) {
	backend := &fakeBackend{}
	responses, _ := runServer(t, backend,
		"{\"id\":1,\"cmd\":\"quit\"}\n"+
			"{\"id\":2,\"cmd\":\"ping\"}\n")
	if len(responses) != 1 {
		t.Fatalf("got %d responses, want 1 (quit stops the loop)", len(responses))
	}
	if !responses[0].OK {
		t.Fatalf("quit response must be ok: %+v", responses[0])
	}
}

func TestServeBlankLinesIgnored(t *testing.T) {
	backend := &fakeBackend{}
	responses, _ := runServer(t, backend, "\n   \n{\"id\":1,\"cmd\":\"ping\"}\n\n")
	if len(responses) != 1 || !responses[0].OK {
		t.Fatalf("unexpected responses: %+v", responses)
	}
}

func TestServeEOFWithoutQuit(t *testing.T) {
	backend := &fakeBackend{}
	responses, _ := runServer(t, backend, "{\"id\":1,\"cmd\":\"ping\"}")
	if len(responses) != 1 {
		t.Fatalf("got %d responses, want 1", len(responses))
	}
}

func TestServeOversizedLine(t *testing.T) {
	backend := &fakeBackend{}
	responses, _ := runServer(t, backend, strings.Repeat("x", maxLineBytes+1)+"\n")
	if len(responses) != 1 || responses[0].OK {
		t.Fatalf("unexpected responses: %+v", responses)
	}
	if responses[0].Error.Code != protocol.CodeInvalidParams {
		t.Fatalf("error code = %q, want invalid_params", responses[0].Error.Code)
	}
}

// TestServeOutputIsOnlyNDJSON makes sure stdout stays a clean NDJSON stream even
// for a mixed batch of requests.
func TestServeOutputIsOnlyNDJSON(t *testing.T) {
	backend := &fakeBackend{windows: []protocol.Window{}}
	input := strings.Join([]string{
		`{"id":1,"cmd":"ping"}`,
		`{"id":2,"cmd":"list"}`,
		`{"id":3,"cmd":"bogus"}`,
		`{"id":4,"cmd":"pin","params":{"id":"x"}}`,
		`not json`,
		`{"id":6,"cmd":"quit"}`,
	}, "\n") + "\n"
	responses, raw := runServer(t, backend, input)
	if len(responses) != 6 {
		t.Fatalf("got %d responses, want 6: %s", len(responses), raw)
	}
	for i, resp := range responses {
		if string(resp.ID) == "" {
			t.Fatalf("response %d has no id member", i)
		}
	}
	// Every raw line must be a self-contained JSON object.
	for _, line := range bytes.Split(bytes.TrimSuffix(raw, []byte("\n")), []byte("\n")) {
		var obj map[string]json.RawMessage
		if err := json.Unmarshal(line, &obj); err != nil {
			t.Fatalf("stdout line is not a JSON object: %q (%v)", line, err)
		}
		if _, ok := obj["ok"]; !ok {
			t.Fatalf("stdout line is missing ok: %q", line)
		}
	}
}

func TestServerStopsOnQuit(t *testing.T) {
	backend := &fakeBackend{}
	var buf bytes.Buffer
	srv := newServer(backend, bufio.NewWriter(&buf), newLogger(io.Discard, false))
	if err := srv.serve(strings.NewReader("{\"id\":1,\"cmd\":\"quit\"}\n")); err != nil {
		t.Fatalf("serve() error = %v", err)
	}
	if backend.closed {
		t.Fatal("server must not close the backend; main owns its lifecycle")
	}
}
