#!/usr/bin/env bash
# Runs the Linux Go helper against a real X11 session (Xvfb + openbox + xterm).
# Intended to be executed inside a Debian/Ubuntu container; see run-linux-docker.sh.
set -euo pipefail

export DISPLAY=:99
export HELPER="${HELPER:-/opt/topmost/topmost-helper}"

cleanup() {
  kill "${XVFB_PID:-}" "${OPENBOX_PID:-}" "${XTERM_PID:-}" 2>/dev/null || true
  wait 2>/dev/null || true
}
trap cleanup EXIT

Xvfb :99 -screen 0 1440x900x24 -nolisten tcp >/tmp/xvfb.log 2>&1 &
XVFB_PID=$!
sleep 1

openbox >/tmp/openbox.log 2>&1 &
OPENBOX_PID=$!
sleep 1

xterm -title "TopMostTestWindow" -geometry 90x28+120+90 >/tmp/xterm.log 2>&1 &
XTERM_PID=$!
sleep 2

echo "== X11 session test =="
python3 /opt/tests/linux-helper-test.py

echo "== Wayland session test =="
python3 /opt/tests/linux-helper-test.py --wayland
