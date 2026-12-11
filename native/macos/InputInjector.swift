import AppKit
import ApplicationServices
import CoreGraphics
import Darwin
import Foundation

/// Protocol error payload for the input service. Every failure carries one of
/// the documented error codes so Electron can react (show a permission guide,
/// ignore an unsupported key, ...) instead of crashing.
struct InputServiceError: Error {
    // Error codes (documented in native/macos/README.md § input).
    static let invalidParams = "invalid_params"
    static let unknownCommand = "unknown_command"
    static let accessibilityRequired = "accessibility_required"
    static let unsupportedKey = "unsupported_key"
    static let processNotFound = "process_not_found"
    static let windowNotFound = "window_not_found"
    static let internalError = "internal"

    let code: String
    let message: String

    init(_ code: String, _ message: String) {
        self.code = code
        self.message = message
    }

    static func invalid(_ message: String) -> InputServiceError {
        InputServiceError(invalidParams, message)
    }

    static func accessibilityRequired(_ context: String) -> InputServiceError {
        InputServiceError(
            accessibilityRequired,
            "\(context) requires Accessibility permission; enable it for TopMost in System Settings > Privacy & Security > Accessibility"
        )
    }
}

/// Mouse commands accepted by the input service.
enum MouseInputType: String, CaseIterable {
    case move
    case down
    case up
    case rightDown
    case rightUp
    case middleDown
    case middleUp
    case scroll

    var isButtonEvent: Bool {
        switch self {
        case .down, .up, .rightDown, .rightUp, .middleDown, .middleUp:
            return true
        case .move, .scroll:
            return false
        }
    }
}

/// Creates and posts synthetic mouse/keyboard events to a target pid.
///
/// All functions run on the input service's single main thread; the only mutable
/// state is the small `raise` result cache (accessed only from that thread), so
/// the whole injector is effectively single-threaded.
enum InputInjector {
    // MARK: - Permissions

    /// TCC preflight calls are surprisingly expensive (~4.7ms for
    /// `CGPreflightPostEventAccess`, ~1.2ms for `AXIsProcessTrusted`), so the
    /// injector caches the results briefly. That keeps the per-event latency
    /// budget (< 5ms) while still noticing a permission granted/revoked in
    /// System Settings within half a second. `permissions`/`ping` always report
    /// fresh values; `request-accessibility` clears this cache.
    private static var cachedEventPostingAccess: (granted: Bool, at: UInt64)?
    private static var cachedAccessibilityTrust: (trusted: Bool, at: UInt64)?
    private static let permissionCacheTTLNanoseconds: UInt64 = 500_000_000

    static func eventPostingGranted() -> Bool {
        let now = DispatchTime.now().uptimeNanoseconds
        if let cached = cachedEventPostingAccess, now - cached.at < permissionCacheTTLNanoseconds {
            return cached.granted
        }
        let granted = Permissions.postEventAccessGranted()
        cachedEventPostingAccess = (granted, now)
        return granted
    }

    static func accessibilityGranted() -> Bool {
        let now = DispatchTime.now().uptimeNanoseconds
        if let cached = cachedAccessibilityTrust, now - cached.at < permissionCacheTTLNanoseconds {
            return cached.trusted
        }
        let trusted = Permissions.accessibilityTrusted()
        cachedAccessibilityTrust = (trusted, now)
        return trusted
    }

    /// Invalidates the cached TCC state so the next injected event re-queries.
    static func invalidatePermissionCache() {
        cachedEventPostingAccess = nil
        cachedAccessibilityTrust = nil
    }

    /// Event posting (mouse/key) needs the Accessibility/event-posting TCC grant.
    static func requireEventPostingAccess() throws {
        guard eventPostingGranted() else {
            throw InputServiceError.accessibilityRequired("posting mouse/keyboard events")
        }
    }

    /// The `raise` command uses the Accessibility API and needs AX trust.
    static func requireAccessibilityAPI() throws {
        guard accessibilityGranted() else {
            throw InputServiceError.accessibilityRequired("the raise command (Accessibility API)")
        }
    }

    // MARK: - Process liveness

    static func isProcessRunning(_ pid: pid_t) -> Bool {
        guard pid > 0 else { return false }
        if kill(pid, 0) == 0 { return true }
        // EPERM means the process exists but belongs to someone else.
        return errno == EPERM
    }

    static func requireProcess(_ pid: pid_t) throws {
        guard isProcessRunning(pid) else {
            throw InputServiceError(InputServiceError.processNotFound, "process \(pid) is not running")
        }
    }

    // MARK: - Pointer / mouse / scroll

    /// Last known pointer position per target pid, used as the scroll location
    /// fallback: Electron's scroll forwarding sends deltas only, while the
    /// event location decides which window inside the app receives the wheel.
    private static var lastPointerPositionByPID: [pid_t: CGPoint] = [:]

    /// Currently pressed mouse buttons per target pid (most recent last). The
    /// protocol says press state is tracked by the service, so a `move` while a
    /// button is held is posted as the matching dragged event.
    private static var pressedButtonsByPID: [pid_t: [CGMouseButton]] = [:]

    /// Button that is currently held for the pid, if any.
    static func draggedButton(for pid: pid_t) -> CGMouseButton? {
        pressedButtonsByPID[pid]?.last
    }

    /// Forgets tracked pointer/button state for a pid.
    static func resetPointerState(for pid: pid_t) {
        lastPointerPositionByPID.removeValue(forKey: pid)
        pressedButtonsByPID.removeValue(forKey: pid)
    }

    private static func rememberPointer(_ point: CGPoint, for pid: pid_t) {
        lastPointerPositionByPID[pid] = point
    }

    private static func updateButtonState(for type: MouseInputType, pid: pid_t) {
        switch type {
        case .down:
            var buttons = (pressedButtonsByPID[pid] ?? []).filter { $0 != .left }
            buttons.append(.left)
            pressedButtonsByPID[pid] = buttons
        case .rightDown:
            var buttons = (pressedButtonsByPID[pid] ?? []).filter { $0 != .right }
            buttons.append(.right)
            pressedButtonsByPID[pid] = buttons
        case .middleDown:
            var buttons = (pressedButtonsByPID[pid] ?? []).filter { $0 != .center }
            buttons.append(.center)
            pressedButtonsByPID[pid] = buttons
        case .up:
            releaseButton(.left, pid: pid)
        case .rightUp:
            releaseButton(.right, pid: pid)
        case .middleUp:
            releaseButton(.center, pid: pid)
        case .move, .scroll:
            break
        }
    }

    private static func releaseButton(_ button: CGMouseButton, pid: pid_t) {
        guard var buttons = pressedButtonsByPID[pid] else { return }
        buttons.removeAll { $0 == button }
        if buttons.isEmpty {
            pressedButtonsByPID.removeValue(forKey: pid)
        } else {
            pressedButtonsByPID[pid] = buttons
        }
    }

    /// Posts one non-scroll mouse event to `pid`.
    ///
    /// `x`/`y` are global screen coordinates in points with the origin at the
    /// top-left corner of the main display (same space as `kCGWindowBounds`).
    /// While a button is held, `move` is promoted to the matching drag event
    /// (`leftMouseDragged` / `rightMouseDragged` / `otherMouseDragged`).
    static func postMouse(pid: pid_t, type: MouseInputType, x: Double, y: Double, clickCount: Int) throws {
        try requireEventPostingAccess()
        try requireProcess(pid)

        let point = CGPoint(x: x, y: y)
        let dragButton = type == .move ? draggedButton(for: pid) : nil
        let event = try makeMouseEvent(type: type, point: point, clickCount: clickCount, dragButton: dragButton)
        event.postToPid(pid)

        rememberPointer(point, for: pid)
        updateButtonState(for: type, pid: pid)
    }

    /// Posts one pixel-unit scroll event. The location defaults to the last known
    /// pointer position for the pid and then to CGEvent's default (current
    /// pointer), because Electron forwards the deltas only.
    static func postScroll(pid: pid_t, deltaX: Double, deltaY: Double, location: (x: Double, y: Double)?) throws {
        try requireEventPostingAccess()
        try requireProcess(pid)

        let point: CGPoint?
        if let location {
            point = CGPoint(x: location.x, y: location.y)
        } else {
            point = lastPointerPositionByPID[pid]
        }
        let event = try makeScrollEvent(location: point, deltaX: deltaX, deltaY: deltaY)
        event.postToPid(pid)
        if let point {
            rememberPointer(point, for: pid)
        }
    }

    /// Creates the CGEvent for a mouse command (no posting, no permission
    /// needed). Used by `postMouse` and by `selftest`.
    static func makeMouseEvent(
        type: MouseInputType,
        point: CGPoint,
        clickCount: Int,
        dragButton: CGMouseButton? = nil
    ) throws -> CGEvent {
        guard type != .scroll else {
            throw InputServiceError(InputServiceError.internalError, "makeMouseEvent does not build scroll events")
        }
        guard let mouseType = resolvedMouseType(for: type, dragButton: dragButton) else {
            throw InputServiceError(InputServiceError.internalError, "unhandled mouse type '\(type.rawValue)'")
        }
        let button = dragButton ?? mouseButton(for: type)
        guard let event = CGEvent(
            mouseEventSource: nil,
            mouseType: mouseType,
            mouseCursorPosition: point,
            mouseButton: button
        ) else {
            throw InputServiceError(InputServiceError.internalError, "could not create mouse event")
        }
        if type.isButtonEvent || dragButton != nil {
            event.setIntegerValueField(.mouseEventClickState, value: Int64(clickCount))
        }
        return event
    }

    /// Creates the CGEvent for a scroll command (no posting).
    static func makeScrollEvent(location: CGPoint?, deltaX: Double, deltaY: Double) throws -> CGEvent {
        guard let event = CGEvent(
            scrollWheelEvent2Source: nil,
            units: .pixel,
            wheelCount: 2,
            wheel1: cgScrollDelta(domDelta: deltaY),
            wheel2: cgScrollDelta(domDelta: deltaX),
            wheel3: 0
        ) else {
            throw InputServiceError(InputServiceError.internalError, "could not create scroll wheel event")
        }
        if let location {
            event.location = location
        }
        return event
    }

    /// Resolves the actual CGEvent type for a mouse command. `move` becomes the
    /// drag event of the currently pressed button (protocol: the service tracks
    /// press state so Electron only forwards move/down/up).
    static func resolvedMouseType(for type: MouseInputType, dragButton: CGMouseButton?) -> CGEventType? {
        guard type == .move else {
            return cgMouseType(for: type)
        }
        guard let dragButton else {
            return .mouseMoved
        }
        if dragButton == .left { return .leftMouseDragged }
        if dragButton == .right { return .rightMouseDragged }
        if dragButton == .center { return .otherMouseDragged }
        return .mouseMoved
    }

    static func cgMouseType(for type: MouseInputType) -> CGEventType? {
        switch type {
        case .move: return .mouseMoved
        case .down: return .leftMouseDown
        case .up: return .leftMouseUp
        case .rightDown: return .rightMouseDown
        case .rightUp: return .rightMouseUp
        case .middleDown: return .otherMouseDown
        case .middleUp: return .otherMouseUp
        case .scroll: return nil
        }
    }

    static func mouseButton(for type: MouseInputType) -> CGMouseButton {
        switch type {
        case .rightDown, .rightUp: return .right
        case .middleDown, .middleUp: return .center
        default: return .left
        }
    }

    /// Converts a DOM `WheelEvent` delta (positive = scroll down/right) into a
    /// CGEvent pixel wheel delta (positive = scroll up/left). Fractional deltas
    /// that round to zero keep their direction so slow trackpad scrolling still
    /// produces movement.
    static func cgScrollDelta(domDelta: Double) -> Int32 {
        guard domDelta.isFinite else { return 0 }
        let cgDelta = -domDelta
        let rounded = cgDelta.rounded()
        if rounded == 0 && cgDelta != 0 {
            return cgDelta > 0 ? 1 : -1
        }
        let clamped = min(max(rounded, -1_000_000), 1_000_000)
        return Int32(clamped)
    }

    // MARK: - Keyboard

    /// Posts one keyboard event to `pid`.
    ///
    /// `code` is the DOM `KeyboardEvent.code` (US physical layout); the `key`
    /// character is attached as `kCGEventUnicodeString` for plain single
    /// characters (no command/control) so text input is correct on every layout.
    static func postKey(
        pid: pid_t,
        code: String,
        key: String?,
        down: Bool,
        shift: Bool,
        control: Bool,
        alt: Bool,
        meta: Bool,
        isRepeat: Bool
    ) throws {
        try requireEventPostingAccess()
        try requireProcess(pid)
        guard let virtualKey = KeyCodeMap.virtualKeyCode(for: code) else {
            throw InputServiceError(InputServiceError.unsupportedKey, "unsupported KeyboardEvent.code '\(code)'")
        }
        let event = try makeKeyboardEvent(
            virtualKey: virtualKey,
            key: key,
            down: down,
            shift: shift,
            control: control,
            alt: alt,
            meta: meta,
            isRepeat: isRepeat
        )
        event.postToPid(pid)
    }

    /// Creates a keyboard CGEvent (no posting). Used by `postKey` and `selftest`.
    static func makeKeyboardEvent(
        virtualKey: CGKeyCode,
        key: String?,
        down: Bool,
        shift: Bool,
        control: Bool,
        alt: Bool,
        meta: Bool,
        isRepeat: Bool
    ) throws -> CGEvent {
        guard let event = CGEvent(keyboardEventSource: nil, virtualKey: virtualKey, keyDown: down) else {
            throw InputServiceError(InputServiceError.internalError, "could not create keyboard event")
        }
        var flags: CGEventFlags = []
        if shift { flags.insert(.maskShift) }
        if control { flags.insert(.maskControl) }
        if alt { flags.insert(.maskAlternate) }
        if meta { flags.insert(.maskCommand) }
        event.flags = flags
        event.setIntegerValueField(.keyboardEventAutorepeat, value: isRepeat ? 1 : 0)

        // `kCGEventUnicodeString` makes text produce the character Electron saw
        // in the overlay, independent of the target's keyboard layout. Skip it
        // for command/control shortcuts where the physical key code is the
        // actual input.
        if down, !meta, !control, let key, key.count == 1 {
            let units = Array(key.utf16)
            units.withUnsafeBufferPointer { buffer in
                event.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: buffer.baseAddress)
            }
        }
        return event
    }

    // MARK: - Activate

    /// Brings the application owning `pid` to the foreground. No Accessibility
    /// permission is required for `NSRunningApplication.activate`.
    @discardableResult
    static func activate(pid: pid_t) throws -> Bool {
        guard isProcessRunning(pid) else {
            throw InputServiceError(InputServiceError.processNotFound, "process \(pid) is not running")
        }
        guard let application = NSRunningApplication(processIdentifier: pid) else {
            throw InputServiceError(
                InputServiceError.processNotFound,
                "process \(pid) is not a running application with an NSRunningApplication"
            )
        }
        return application.activate(options: [.activateIgnoringOtherApps])
    }

    // MARK: - Raise / set-frame (Accessibility API)

    /// Successful `raise` results are cached briefly: Electron calls
    /// activate+raise around mouse input, and repeated identical raises must not
    /// cost an AX round-trip per event. The cache is only touched from the
    /// service's single thread.
    private static var lastRaise: (pid: pid_t, frame: CGRect, at: UInt64)?
    private static let raiseCacheTTLNanoseconds: UInt64 = 250 * 1_000_000

    /// Overlay drags send a `set-frame` request per move. The AX window matched
    /// for the first request is reused while the `match` frame stays the same, so
    /// a drag doesn't rescan `kAXWindowsAttribute` on every event. Same
    /// single-threaded access rules as the raise cache.
    private static var lastSetFrameMatch: (pid: pid_t, match: CGRect, window: AXUIElement, at: UInt64)?
    private static let setFrameMatchCacheTTLNanoseconds: UInt64 = 750 * 1_000_000
    private static let setFrameMatchTolerance: CGFloat = 3

    /// Finds the AX window of `pid` whose frame is closest to `target`,
    /// raises it and tries to make it the app's main/focused window.
    /// Returns the matched window frame.
    @discardableResult
    static func raiseWindow(pid: pid_t, target: CGRect) throws -> CGRect {
        try requireAccessibilityAPI()
        try requireProcess(pid)

        let now = DispatchTime.now().uptimeNanoseconds
        if let cached = lastRaise,
           cached.pid == pid,
           now - cached.at < raiseCacheTTLNanoseconds,
           rectClose(cached.frame, target, tolerance: 1) {
            return cached.frame
        }

        let matched = try matchWindow(pid: pid, target: target)
        let window = matched.window
        let frame = matched.frame
        AXUIElementPerformAction(window, kAXRaiseAction as CFString)
        // Within the target app: main + focused window. Most apps accept at
        // least one of these; failures are not fatal (raise already happened).
        AXUIElementSetAttributeValue(window, kAXMainAttribute as CFString, kCFBooleanTrue)
        AXUIElementSetAttributeValue(window, kAXFocusedAttribute as CFString, kCFBooleanTrue)
        AXUIElementSetAttributeValue(matched.application, kAXFocusedWindowAttribute as CFString, window)

        lastRaise = (pid, frame, now)
        lastSetFrameMatch = (pid, frame, window, now)
        return frame
    }

    /// Moves (and optionally resizes) the AX window of `pid` closest to `match`
    /// to `target`. Used by `set-frame` so dragging the mirror overlay moves the
    /// real window with it. Returns the frame read back from AX after the change
    /// (the window manager may constrain the requested geometry).
    @discardableResult
    static func setWindowFrame(pid: pid_t, match: CGRect, target: CGRect) throws -> CGRect {
        try requireAccessibilityAPI()
        try requireProcess(pid)

        let now = DispatchTime.now().uptimeNanoseconds
        let window: AXUIElement
        let currentFrame: CGRect
        if let cached = lastSetFrameMatch,
           cached.pid == pid,
           now - cached.at < setFrameMatchCacheTTLNanoseconds,
           rectClose(cached.match, match, tolerance: setFrameMatchTolerance),
           let cachedFrame = axFrame(of: cached.window) {
            window = cached.window
            currentFrame = cachedFrame
        } else {
            lastSetFrameMatch = nil
            let matched = try matchWindow(pid: pid, target: match)
            window = matched.window
            currentFrame = matched.frame
        }

        // A drag event can be a no-op (pointer stationary / duplicate move).
        if rectClose(currentFrame, target, tolerance: 0.5) {
            lastSetFrameMatch = (pid, match, window, now)
            return currentFrame
        }

        // Position first: overlay drags only change x/y.
        var origin = target.origin
        guard let positionValue = AXValueCreate(.cgPoint, &origin) else {
            throw InputServiceError(InputServiceError.internalError, "could not create AXValue for the target position")
        }
        let positionError = AXUIElementSetAttributeValue(window, kAXPositionAttribute as CFString, positionValue)
        guard positionError == .success else {
            lastSetFrameMatch = nil
            throw axSetError(positionError, operation: "set the window position")
        }

        // Size only when it actually changes; fixed-size windows reject resizes.
        if abs(target.width - currentFrame.width) > 0.5 || abs(target.height - currentFrame.height) > 0.5 {
            var size = target.size
            guard let sizeValue = AXValueCreate(.cgSize, &size) else {
                throw InputServiceError(InputServiceError.internalError, "could not create AXValue for the target size")
            }
            let sizeError = AXUIElementSetAttributeValue(window, kAXSizeAttribute as CFString, sizeValue)
            guard sizeError == .success else {
                lastSetFrameMatch = nil
                throw axSetError(sizeError, operation: "resize the window")
            }
        }

        // Report what actually happened (window managers can clamp geometry).
        let actualFrame = axFrame(of: window) ?? target
        // The cached raise was for the old geometry and is stale now.
        lastRaise = nil
        lastSetFrameMatch = (pid, match, window, now)
        return actualFrame
    }

    /// Shared AX window lookup used by `raise` and `set-frame`: enumerate the
    /// app's windows and pick the one nearest to `target` (L1 distance).
    private static func matchWindow(
        pid: pid_t,
        target: CGRect
    ) throws -> (application: AXUIElement, window: AXUIElement, frame: CGRect) {
        let application = AXUIElementCreateApplication(pid)
        // Never let a hung target app block the input service: each AX call times
        // out after 0.5s and the window scan stops after ~1.5s (Electron's
        // raiseWindow timeout is 2.5s).
        AXUIElementSetMessagingTimeout(application, 0.5)

        var windowsRef: CFTypeRef?
        let copyResult = AXUIElementCopyAttributeValue(application, kAXWindowsAttribute as CFString, &windowsRef)
        guard copyResult == .success else {
            if copyResult == .apiDisabled {
                throw InputServiceError.accessibilityRequired("the Accessibility API")
            }
            throw InputServiceError(
                InputServiceError.windowNotFound,
                "cannot read AX windows for pid \(pid) (AXError \(copyResult.rawValue))"
            )
        }
        guard let windows = windowsRef as? [AXUIElement], !windows.isEmpty else {
            throw InputServiceError(InputServiceError.windowNotFound, "application pid \(pid) has no accessible windows")
        }

        let scanDeadline = DispatchTime.now().uptimeNanoseconds + 1_500_000_000
        var elements: [AXUIElement] = []
        var frames: [CGRect] = []
        for window in windows {
            if DispatchTime.now().uptimeNanoseconds > scanDeadline { break }
            if let frame = axFrame(of: window) {
                elements.append(window)
                frames.append(frame)
            }
        }
        guard !frames.isEmpty, let bestIndex = closestFrameIndex(target: target, frames: frames) else {
            throw InputServiceError(
                InputServiceError.windowNotFound,
                "application pid \(pid) has no window with a readable AX frame"
            )
        }
        return (application, elements[bestIndex], frames[bestIndex])
    }

    /// Maps AXError from a set-attribute call to a protocol error.
    private static func axSetError(_ error: AXError, operation: String) -> InputServiceError {
        if error == .apiDisabled {
            return InputServiceError.accessibilityRequired("window control (Accessibility API)")
        }
        if error == .invalidUIElement {
            return InputServiceError(
                InputServiceError.windowNotFound,
                "AX window disappeared while trying to \(operation) (AXError \(error.rawValue))"
            )
        }
        return InputServiceError(
            InputServiceError.internalError,
            "failed to \(operation) (AXError \(error.rawValue))"
        )
    }

    /// True when all frame components are within `tolerance` points.
    static func rectClose(_ a: CGRect, _ b: CGRect, tolerance: CGFloat) -> Bool {
        abs(a.origin.x - b.origin.x) <= tolerance
            && abs(a.origin.y - b.origin.y) <= tolerance
            && abs(a.width - b.width) <= tolerance
            && abs(a.height - b.height) <= tolerance
    }

    /// Index of the frame closest to `target` (L1 distance of origin + size).
    static func closestFrameIndex(target: CGRect, frames: [CGRect]) -> Int? {
        guard !frames.isEmpty else { return nil }
        var bestIndex = 0
        var bestDistance = Double.greatestFiniteMagnitude
        for (index, frame) in frames.enumerated() {
            let distance = frameDistance(frame, target)
            if distance < bestDistance {
                bestDistance = distance
                bestIndex = index
            }
        }
        return bestIndex
    }

    static func frameDistance(_ frame: CGRect, _ target: CGRect) -> Double {
        abs(frame.origin.x - target.origin.x)
            + abs(frame.origin.y - target.origin.y)
            + abs(frame.width - target.width)
            + abs(frame.height - target.height)
    }

    private static func axFrame(of window: AXUIElement) -> CGRect? {
        guard let positionValue = copyAXValue(window, kAXPositionAttribute as CFString, expectedType: .cgPoint),
              let sizeValue = copyAXValue(window, kAXSizeAttribute as CFString, expectedType: .cgSize) else {
            return nil
        }
        var origin = CGPoint.zero
        var size = CGSize.zero
        guard AXValueGetValue(positionValue, .cgPoint, &origin),
              AXValueGetValue(sizeValue, .cgSize, &size) else {
            return nil
        }
        return CGRect(origin: origin, size: size)
    }

    private static func copyAXValue(_ element: AXUIElement, _ attribute: CFString, expectedType: AXValueType) -> AXValue? {
        var valueRef: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, attribute, &valueRef) == .success,
              let valueRef,
              CFGetTypeID(valueRef) == AXValueGetTypeID() else {
            return nil
        }
        let value = unsafeBitCast(valueRef, to: AXValue.self)
        guard AXValueGetType(value) == expectedType else { return nil }
        return value
    }
}
