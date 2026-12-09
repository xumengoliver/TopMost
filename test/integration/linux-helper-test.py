#!/usr/bin/env python3
"""End-to-end protocol test for the Linux Go helper inside an X11 session."""

import json
import os
import subprocess
import sys
import time

HELPER = os.environ.get("HELPER", "/opt/topmost/topmost-helper")
failures = []


def check(name, condition, detail=""):
    if condition:
        print(f"PASS {name}")
    else:
        print(f"FAIL {name} {detail}")
        failures.append(name)


class Client:
    def __init__(self):
        self.proc = subprocess.Popen(
            [HELPER, "--exclude-pid=1", "--log-level=error"],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            bufsize=1,
        )
        self.next_id = 1

    def call(self, cmd, **params):
        request = {"id": self.next_id, "cmd": cmd}
        if params:
            request["params"] = params
        self.next_id += 1
        self.proc.stdin.write(json.dumps(request) + "\n")
        self.proc.stdin.flush()
        line = self.proc.stdout.readline()
        if not line:
            stderr = self.proc.stderr.read()
            raise RuntimeError(f"helper exited without response, stderr={stderr!r}")
        return json.loads(line)

    def close(self):
        try:
            self.proc.stdin.write(json.dumps({"id": self.next_id, "cmd": "quit"}) + "\n")
            self.proc.stdin.flush()
        except Exception:
            pass
        try:
            self.proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            self.proc.kill()


def x11_session_tests():
    client = Client()
    try:
        ping = client.call("ping")
        check("ping ok", ping.get("ok") is True, ping)
        check("ping platform", ping.get("result", {}).get("platform") == "linux", ping)
        caps = ping.get("result", {}).get("capabilities", {})
        check("ping nativePin", caps.get("nativePin") is True, caps)
        check("ping session x11", caps.get("session") == "x11", caps)

        listing = client.call("list")
        check("list ok", listing.get("ok") is True, listing)
        windows = listing.get("result", {}).get("windows", [])
        check("list non-empty", len(windows) > 0, windows)
        for window in windows:
            for key in ("id", "title", "app", "process", "pid", "rect", "pinned", "pinMode"):
                if key not in window:
                    check(f"window field {key}", False, window)
                    return
        target = next((w for w in windows if "topmost" in w["title"].lower() or "xterm" in w["app"].lower()), windows[0])
        check("target has title", bool(target["title"]), target)
        check("target not pinned", target["pinned"] is False, target)

        pinned = client.call("pin", id=target["id"])
        check("pin ok", pinned.get("ok") is True, pinned)
        time.sleep(0.35)
        relisted = client.call("list").get("result", {}).get("windows", [])
        current = next((w for w in relisted if w["id"] == target["id"]), None)
        check("pin reflected in list", current is not None and current["pinned"] is True, current)

        xprop = subprocess.run(
            ["xprop", "-id", target["id"], "_NET_WM_STATE"],
            capture_output=True,
            text=True,
            env=os.environ,
        )
        check("EWMH above set", "_NET_WM_STATE_ABOVE" in xprop.stdout, xprop.stdout.strip())

        unpinned = client.call("unpin", id=target["id"])
        check("unpin ok", unpinned.get("ok") is True, unpinned)
        time.sleep(0.35)
        relisted = client.call("list").get("result", {}).get("windows", [])
        current = next((w for w in relisted if w["id"] == target["id"]), None)
        check("unpin reflected in list", current is not None and current["pinned"] is False, current)
        xprop = subprocess.run(
            ["xprop", "-id", target["id"], "_NET_WM_STATE"],
            capture_output=True,
            text=True,
            env=os.environ,
        )
        check("EWMH above cleared", "_NET_WM_STATE_ABOVE" not in xprop.stdout, xprop.stdout.strip())

        bogus = client.call("pin", id="0xdeadbeef")
        check("bogus pin error", bogus.get("ok") is False, bogus)
        check("bogus pin code", bogus.get("error", {}).get("code") == "window_not_found", bogus)

        unknown = client.call("does-not-exist")
        check("unknown command code", unknown.get("error", {}).get("code") == "unknown_command", unknown)
    finally:
        client.close()


def wayland_session_tests():
    env = dict(os.environ)
    env.pop("DISPLAY", None)
    env["WAYLAND_DISPLAY"] = "wayland-0"
    proc = subprocess.run(
        [HELPER, "--log-level=error"],
        input='{"id":1,"cmd":"ping"}\n{"id":2,"cmd":"list"}\n{"id":3,"cmd":"quit"}\n',
        capture_output=True,
        text=True,
        env=env,
        timeout=15,
    )
    lines = [json.loads(line) for line in proc.stdout.splitlines() if line.strip()]
    check("wayland ping ok", lines and lines[0].get("ok") is True, lines)
    if lines:
        caps = lines[0].get("result", {}).get("capabilities", {})
        check("wayland session detected", caps.get("session") == "wayland", caps)
        check("wayland nativePin false", caps.get("nativePin") is False, caps)
    check("wayland list rejected", len(lines) > 1 and lines[1].get("ok") is False, lines)
    if len(lines) > 1:
        check(
            "wayland error code",
            lines[1].get("error", {}).get("code") == "wayland_unsupported",
            lines[1],
        )


if __name__ == "__main__":
    if sys.argv[1:] and sys.argv[1] == "--wayland":
        wayland_session_tests()
    else:
        x11_session_tests()
    if failures:
        print(f"\n{len(failures)} FAILURES: {failures}")
        sys.exit(1)
    print("\nALL LINUX HELPER TESTS PASSED")
