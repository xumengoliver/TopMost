import Foundation

/// Window bounds in global screen coordinates (points, origin = top-left of the
/// main display), taken verbatim from `kCGWindowBounds`.
struct WindowRect {
    let x: Double
    let y: Double
    let width: Double
    let height: Double

    var jsonValue: JSONValue {
        .object([
            ("x", .number(x)),
            ("y", .number(y)),
            ("width", .number(width)),
            ("height", .number(height)),
        ])
    }
}

/// One entry of the `list` command, matching `docs/helper-protocol.md` §2.
struct WindowInfo {
    /// `kCGWindowNumber` rendered as a decimal string (opaque id for Electron).
    let id: UInt32
    let title: String
    let app: String
    let process: String
    let bundleId: String
    let pid: pid_t
    let rect: WindowRect

    var jsonValue: JSONValue {
        .object([
            ("id", .string(String(id))),
            ("title", .string(title)),
            ("app", .string(app)),
            ("process", .string(process)),
            ("bundleId", .string(bundleId)),
            ("pid", .int(Int(pid))),
            ("rect", rect.jsonValue),
            // macOS has no public API to make another process's window topmost,
            // so pinning is implemented as an Electron overlay (architecture.md).
            ("pinned", .bool(false)),
            ("pinMode", .string("overlay")),
        ])
    }
}
