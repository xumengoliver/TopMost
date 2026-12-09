//go:build !windows && !linux

package main

import (
	"fmt"
	"runtime"

	"topmost/helper/internal/protocol"
)

// stubBackend exists so the helper packages build and their platform
// independent tests run on development machines that are neither Windows nor
// Linux (e.g. macOS). It is never shipped: native/helper/build.sh refuses to
// build for darwin and the Electron app uses the Swift helper on macOS.
type stubBackend struct {
	filter windowFilter
}

func newBackend(opts backendOptions) Backend {
	return &stubBackend{filter: newWindowFilter(opts.ExcludePIDs, opts.ExcludeTitles)}
}

func (b *stubBackend) State() backendState {
	return backendState{Platform: runtime.GOOS, NativePin: false, X11: false, Session: protocol.SessionUnknown}
}

func (b *stubBackend) List() ([]protocol.Window, error) {
	return nil, newHelperError(protocol.CodeInternal,
		fmt.Sprintf("native window helper is not implemented on %s", runtime.GOOS))
}

func (b *stubBackend) Pin(id string, pinned bool) error {
	return newHelperError(protocol.CodeInternal,
		fmt.Sprintf("native window helper is not implemented on %s", runtime.GOOS))
}

func (b *stubBackend) Icon(id string, size int) ([]byte, error) {
	return nil, newHelperError(protocol.CodeInternal,
		fmt.Sprintf("native window helper is not implemented on %s", runtime.GOOS))
}

func (b *stubBackend) Close() {}
