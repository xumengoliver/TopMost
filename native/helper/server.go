package main

import (
	"bufio"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"time"

	"topmost/helper/internal/protocol"
)

// server owns the NDJSON request loop. Requests are handled strictly serially
// and every accepted request produces exactly one response line on stdout.
type server struct {
	backend Backend
	out     *bufio.Writer
	log     *logger
}

func newServer(backend Backend, out *bufio.Writer, log *logger) *server {
	return &server{backend: backend, out: out, log: log}
}

// serve reads NDJSON requests from r until EOF or a quit request. Blank lines
// are ignored. A scanner error (e.g. an oversized line) is reported as an
// invalid_params response before the loop stops.
func (s *server) serve(r io.Reader) error {
	scanner := bufio.NewScanner(r)
	scanner.Buffer(make([]byte, 64*1024), maxLineBytes)

	for scanner.Scan() {
		line := bytes.TrimSpace(scanner.Bytes())
		if len(line) == 0 {
			continue
		}
		quit, err := s.handle(line)
		if err != nil {
			return err
		}
		if quit {
			return nil
		}
	}
	if err := scanner.Err(); err != nil {
		s.log.Errorf("stdin read error: %v", err)
		return s.emit(protocol.Failure(nil, protocol.CodeInvalidParams,
			fmt.Sprintf("cannot read request line: %v", err)))
	}
	return nil
}

// handle parses and dispatches a single request line, writes its response and
// reports whether the loop must stop (quit command).
func (s *server) handle(line []byte) (quit bool, err error) {
	start := time.Now()

	req, parseErr := protocol.ParseRequest(line)
	var id json.RawMessage
	if req != nil {
		id = req.ID
	}
	if parseErr != nil {
		s.log.Debugf("invalid request: %v", parseErr)
		return false, s.emit(protocol.Failure(id, protocol.CodeInvalidParams, parseErr.Error()))
	}

	resp, quit := s.dispatch(req)
	if resp.OK {
		s.log.Debugf("id=%s cmd=%s -> ok in %s", string(req.ID), req.Cmd, time.Since(start))
	} else {
		s.log.Errorf("id=%s cmd=%s -> %s: %s", string(req.ID), req.Cmd, resp.Error.Code, resp.Error.Message)
	}
	if emitErr := s.emit(resp); emitErr != nil {
		return false, emitErr
	}
	return quit, nil
}

// dispatch maps a decoded request to its response.
func (s *server) dispatch(req *protocol.Request) (resp protocol.Response, quit bool) {
	switch req.Cmd {
	case "ping":
		state := s.backend.State()
		return protocol.Success(req.ID, protocol.PingResult{
			Platform: state.Platform,
			Version:  protocol.Version,
			Capabilities: protocol.Capabilities{
				NativePin: state.NativePin,
				Overlay:   false,
				X11:       state.X11,
				Session:   state.Session,
			},
		}), false

	case "list":
		windows, err := s.backend.List()
		if err != nil {
			return s.failure(req.ID, err), false
		}
		if windows == nil {
			windows = []protocol.Window{}
		}
		return protocol.Success(req.ID, protocol.ListResult{Windows: windows}), false

	case "pin", "unpin":
		params, err := protocol.ParsePinParams(req.Params)
		if err != nil {
			return protocol.Failure(req.ID, protocol.CodeInvalidParams, err.Error()), false
		}
		pinned := req.Cmd == "pin"
		if err := s.backend.Pin(params.ID, pinned); err != nil {
			return s.failure(req.ID, err), false
		}
		return protocol.Success(req.ID, protocol.PinResult{ID: params.ID, Pinned: pinned}), false

	case "icon":
		params, err := protocol.ParseIconParams(req.Params)
		if err != nil {
			return protocol.Failure(req.ID, protocol.CodeInvalidParams, err.Error()), false
		}
		png, err := s.backend.Icon(params.ID, params.Size)
		if err != nil {
			return s.failure(req.ID, err), false
		}
		if len(png) == 0 {
			return protocol.Failure(req.ID, protocol.CodeIconUnavailable,
				fmt.Sprintf("no icon available for window %s", params.ID)), false
		}
		return protocol.Success(req.ID, protocol.IconResult{
			ID:   params.ID,
			PNG:  base64.StdEncoding.EncodeToString(png),
			Size: params.Size,
		}), false

	case "quit":
		return protocol.Success(req.ID, struct{}{}), true

	default:
		return protocol.Failure(req.ID, protocol.CodeUnknownCommand,
			fmt.Sprintf("unknown command %q", req.Cmd)), false
	}
}

// failure converts a backend error to an error response, defaulting to the
// internal code for errors that do not carry a protocol code.
func (s *server) failure(id json.RawMessage, err error) protocol.Response {
	var helperErr *helperError
	if errors.As(err, &helperErr) && helperErr.Code != "" {
		return protocol.Failure(id, helperErr.Code, helperErr.Message)
	}
	return protocol.Failure(id, protocol.CodeInternal, err.Error())
}

// emit writes one compact JSON line and flushes it immediately.
func (s *server) emit(resp protocol.Response) error {
	data, err := protocol.MarshalResponse(resp)
	if err != nil {
		return fmt.Errorf("marshal response: %w", err)
	}
	if _, err := s.out.Write(data); err != nil {
		return fmt.Errorf("write response: %w", err)
	}
	if err := s.out.WriteByte('\n'); err != nil {
		return fmt.Errorf("write response: %w", err)
	}
	if err := s.out.Flush(); err != nil {
		return fmt.Errorf("flush response: %w", err)
	}
	return nil
}
