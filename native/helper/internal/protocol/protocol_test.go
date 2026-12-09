package protocol

import (
	"encoding/json"
	"testing"
)

func TestParseRequest(t *testing.T) {
	tests := []struct {
		name    string
		line    string
		wantID  string // raw JSON of the id
		wantCmd string
		wantErr bool
	}{
		{name: "numeric id list", line: `{"id": 1, "cmd": "list"}`, wantID: `1`, wantCmd: "list"},
		{name: "string id pin", line: `{"id": "abc", "cmd": "pin", "params": {"id": "12345"}}`, wantID: `"abc"`, wantCmd: "pin"},
		{name: "null id", line: `{"id": null, "cmd": "ping"}`, wantID: `null`, wantCmd: "ping"},
		{name: "whitespace around cmd", line: `{"id": 2, "cmd": " quit "}`, wantID: `2`, wantCmd: "quit"},
		{name: "unknown cmd is parsed", line: `{"id": 3, "cmd": "frobnicate"}`, wantID: `3`, wantCmd: "frobnicate"},
		{name: "missing id", line: `{"cmd": "list"}`, wantErr: true},
		{name: "missing cmd", line: `{"id": 4}`, wantID: `4`, wantErr: true},
		{name: "empty cmd", line: `{"id": 5, "cmd": ""}`, wantID: `5`, wantErr: true},
		{name: "non-string cmd", line: `{"id": 6, "cmd": 42}`, wantErr: true},
		{name: "malformed json", line: `{"id":7,"cmd":`, wantErr: true},
		{name: "json array", line: `[1,2,3]`, wantErr: true},
		{name: "empty line", line: `   `, wantErr: true},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			req, err := ParseRequest([]byte(tt.line))
			if tt.wantErr {
				if err == nil {
					t.Fatalf("ParseRequest(%q) = nil error, want error", tt.line)
				}
				if req != nil && tt.wantID != "" && string(req.ID) != tt.wantID {
					t.Fatalf("partial request id = %q, want %q", req.ID, tt.wantID)
				}
				return
			}
			if err != nil {
				t.Fatalf("ParseRequest(%q) error = %v", tt.line, err)
			}
			if got := string(req.ID); got != tt.wantID {
				t.Fatalf("id = %q, want %q", got, tt.wantID)
			}
			if req.Cmd != tt.wantCmd {
				t.Fatalf("cmd = %q, want %q", req.Cmd, tt.wantCmd)
			}
		})
	}
}

func TestParsePinParams(t *testing.T) {
	tests := []struct {
		name    string
		raw     string
		wantID  string
		wantErr bool
	}{
		{name: "valid", raw: `{"id":"12345"}`, wantID: "12345"},
		{name: "trimmed", raw: `{"id":" 0x3a00007 "}`, wantID: "0x3a00007"},
		{name: "missing params", raw: ``, wantErr: true},
		{name: "null params", raw: `null`, wantErr: true},
		{name: "missing id", raw: `{}`, wantErr: true},
		{name: "empty id", raw: `{"id":""}`, wantErr: true},
		{name: "numeric id", raw: `{"id":12345}`, wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			params, err := ParsePinParams(json.RawMessage(tt.raw))
			if tt.wantErr {
				if err == nil {
					t.Fatalf("ParsePinParams(%q) = %+v, nil error; want error", tt.raw, params)
				}
				return
			}
			if err != nil {
				t.Fatalf("ParsePinParams(%q) error = %v", tt.raw, err)
			}
			if params.ID != tt.wantID {
				t.Fatalf("id = %q, want %q", params.ID, tt.wantID)
			}
		})
	}
}

func TestMarshalResponse(t *testing.T) {
	tests := []struct {
		name string
		resp Response
		want string
	}{
		{
			name: "success with result",
			resp: Success(json.RawMessage(`7`), ListResult{Windows: []Window{}}),
			want: `{"id":7,"ok":true,"result":{"windows":[]}}`,
		},
		{
			name: "string id echoed",
			resp: Success(json.RawMessage(`"req-1"`), struct{}{}),
			want: `{"id":"req-1","ok":true,"result":{}}`,
		},
		{
			name: "null id failure",
			resp: Failure(nil, CodeInvalidParams, "bad request"),
			want: `{"id":null,"ok":false,"error":{"code":"invalid_params","message":"bad request"}}`,
		},
		{
			name: "pin result",
			resp: Success(json.RawMessage(`2`), PinResult{ID: "12345", Pinned: true}),
			want: `{"id":2,"ok":true,"result":{"id":"12345","pinned":true}}`,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := MarshalResponse(tt.resp)
			if err != nil {
				t.Fatalf("MarshalResponse() error = %v", err)
			}
			if string(got) != tt.want {
				t.Fatalf("MarshalResponse() = %s, want %s", got, tt.want)
			}
		})
	}
}

// TestMarshalResponseNoNewlineAndNoHTMLEscape guards the NDJSON framing: one
// response must be exactly one line, and characters such as <, > and & must not
// be escaped (they are legal JSON and the renderer expects the literal title).
func TestMarshalResponseNoNewlineAndNoHTMLEscape(t *testing.T) {
	got, err := MarshalResponse(Success(nil, PingResult{
		Platform: "linux",
		Version:  Version,
		Capabilities: Capabilities{
			NativePin: true,
			X11:       true,
			Session:   SessionX11,
		},
	}))
	if err != nil {
		t.Fatalf("MarshalResponse() error = %v", err)
	}
	if len(got) == 0 || got[len(got)-1] == '\n' {
		t.Fatalf("response must not end with a newline: %q", got)
	}
	if got := string(got); containsAny(got, "\n", "\u003c", "\u0026") {
		t.Fatalf("response contains newline or HTML escapes: %s", got)
	}

	got, err = MarshalResponse(Success(json.RawMessage(`1`), ListResult{Windows: []Window{{
		ID:      "0x1",
		Title:   `a <b> & c`,
		App:     "App",
		Process: "app",
		PID:     1,
		Rect:    Rect{X: -10, Y: 20, Width: 640, Height: 480},
		Pinned:  false,
		PinMode: PinModeNative,
	}}}))
	if err != nil {
		t.Fatalf("MarshalResponse() error = %v", err)
	}
	if s := string(got); !contains(s, `"title":"a <b> & c"`) {
		t.Fatalf("title not emitted literally: %s", s)
	}
}

func contains(s, sub string) bool {
	for i := 0; i+len(sub) <= len(s); i++ {
		if s[i:i+len(sub)] == sub {
			return true
		}
	}
	return false
}

func containsAny(s string, subs ...string) bool {
	for _, sub := range subs {
		if contains(s, sub) {
			return true
		}
	}
	return false
}

func TestParseIconParams(t *testing.T) {
	tests := []struct {
		name     string
		raw      string
		wantID   string
		wantSize int
		wantErr  bool
	}{
		{name: "valid size", raw: `{"id":"0x3a00007","size":64}`, wantID: "0x3a00007", wantSize: 64},
		{name: "default size", raw: `{"id":"12345"}`, wantID: "12345", wantSize: DefaultIconSize},
		{name: "size zero treated as default", raw: `{"id":"12345","size":0}`, wantID: "12345", wantSize: DefaultIconSize},
		{name: "clamp low", raw: `{"id":"12345","size":8}`, wantID: "12345", wantSize: MinIconSize},
		{name: "clamp negative", raw: `{"id":"12345","size":-10}`, wantID: "12345", wantSize: MinIconSize},
		{name: "clamp high", raw: `{"id":"12345","size":4096}`, wantID: "12345", wantSize: MaxIconSize},
		{name: "size in range", raw: `{"id":"12345","size":96}`, wantID: "12345", wantSize: 96},
		{name: "trimmed id", raw: `{"id":" 0x10 ","size":64}`, wantID: "0x10", wantSize: 64},
		{name: "missing params", raw: ``, wantErr: true},
		{name: "null params", raw: `null`, wantErr: true},
		{name: "missing id", raw: `{"size":64}`, wantErr: true},
		{name: "empty id", raw: `{"id":"","size":64}`, wantErr: true},
		{name: "numeric id", raw: `{"id":12345,"size":64}`, wantErr: true},
		{name: "string size", raw: `{"id":"12345","size":"64"}`, wantErr: true},
		{name: "fractional size", raw: `{"id":"12345","size":64.5}`, wantErr: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			params, err := ParseIconParams(json.RawMessage(tt.raw))
			if tt.wantErr {
				if err == nil {
					t.Fatalf("ParseIconParams(%q) = %+v, nil error; want error", tt.raw, params)
				}
				return
			}
			if err != nil {
				t.Fatalf("ParseIconParams(%q) error = %v", tt.raw, err)
			}
			if params.ID != tt.wantID || params.Size != tt.wantSize {
				t.Fatalf("params = %+v, want id=%q size=%d", params, tt.wantID, tt.wantSize)
			}
		})
	}
}

func TestNormalizeIconSize(t *testing.T) {
	cases := map[int]int{
		0:    DefaultIconSize,
		16:   MinIconSize,
		64:   64,
		128:  MaxIconSize,
		8:    MinIconSize,
		-1:   MinIconSize,
		1000: MaxIconSize,
	}
	for input, want := range cases {
		if got := NormalizeIconSize(input); got != want {
			t.Fatalf("NormalizeIconSize(%d) = %d, want %d", input, got, want)
		}
	}
}

func TestMarshalIconResult(t *testing.T) {
	got, err := MarshalResponse(Success(json.RawMessage(`6`), IconResult{
		ID:   "0x3a00007",
		PNG:  "iVBORw0KGgo=",
		Size: 64,
	}))
	if err != nil {
		t.Fatalf("MarshalResponse() error = %v", err)
	}
	want := `{"id":6,"ok":true,"result":{"id":"0x3a00007","png":"iVBORw0KGgo=","size":64}}`
	if string(got) != want {
		t.Fatalf("response = %s, want %s", got, want)
	}
}
