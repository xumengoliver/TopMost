import ApplicationServices
import CoreGraphics
import Foundation

/// `topmost-mac selftest` diagnostics: validates the DOM-code key map, event
/// creation (no posting, so it runs without Accessibility permission) and the
/// raise frame matcher. Internal command — not part of the Electron protocol.
enum InputSelftest {
    static func run() -> Int32 {
        var checks: [(name: String, ok: Bool)] = []

        // 1. DOM code -> macOS virtual key code coverage.
        let missing = KeyCodeMap.requiredDOMCodes.filter { KeyCodeMap.virtualKeyCode(for: $0) == nil }
        checks.append(("keymap covers all required DOM codes", missing.isEmpty))

        var spotChecks: [JSONValue] = []
        var spotChecksOK = true
        for sample in KeyCodeMap.spotCheckSamples {
            let actual = KeyCodeMap.virtualKeyCode(for: sample.domCode)
            let ok = actual == sample.keyCode
            spotChecksOK = spotChecksOK && ok
            spotChecks.append(.object([
                ("code", .string(sample.domCode)),
                ("expected", .int(Int(sample.keyCode))),
                ("actual", actual.map { JSONValue.int(Int($0)) } ?? .null),
                ("ok", .bool(ok)),
            ]))
        }
        checks.append(("keymap spot checks", spotChecksOK))

        // 2. Mouse event creation for every non-scroll type (+ scroll).
        let point = CGPoint(x: 123.5, y: 456.25)
        var mouseChecks: [JSONValue] = []
        var mouseOK = true
        for type in MouseInputType.allCases where type != .scroll {
            do {
                let event = try InputInjector.makeMouseEvent(type: type, point: point, clickCount: 2)
                var ok = event.location == point
                if let expectedType = InputInjector.cgMouseType(for: type) {
                    ok = ok && event.type == expectedType
                }
                if type.isButtonEvent {
                    ok = ok && event.getIntegerValueField(.mouseEventClickState) == 2
                }
                mouseOK = mouseOK && ok
                mouseChecks.append(.object([("type", .string(type.rawValue)), ("ok", .bool(ok))]))
            } catch {
                mouseOK = false
                mouseChecks.append(.object([
                    ("type", .string(type.rawValue)),
                    ("ok", .bool(false)),
                    ("error", .string("\(error)")),
                ]))
            }
        }
        do {
            let scroll = try InputInjector.makeScrollEvent(location: point, deltaX: 2, deltaY: -120)
            let typeOK = scroll.type == .scrollWheel
            let locationOK = scroll.location == point
            // Pixel-unit scroll events store their delta in the "point delta"
            // fields (the line-based axis1 field is scaled by 10).
            let deltaYOK = scroll.getIntegerValueField(.scrollWheelEventPointDeltaAxis1) == 120
            let deltaXOK = scroll.getIntegerValueField(.scrollWheelEventPointDeltaAxis2) == -2
            let ok = typeOK && locationOK && deltaYOK && deltaXOK
            mouseOK = mouseOK && ok
            mouseChecks.append(.object([
                ("type", .string("scroll")),
                ("typeOK", .bool(typeOK)),
                ("locationOK", .bool(locationOK)),
                ("deltaYOK", .bool(deltaYOK)),
                ("deltaXOK", .bool(deltaXOK)),
                ("ok", .bool(ok)),
            ]))
        } catch {
            mouseOK = false
            mouseChecks.append(.object([
                ("type", .string("scroll")),
                ("ok", .bool(false)),
                ("error", .string("\(error)")),
            ]))
        }
        checks.append(("mouse event creation for all types", mouseOK))

        // 2b. Drag promotion: `move` while a button is held must become the
        //     matching dragged event (press state is tracked by the service).
        var dragOK = true
        var dragChecks: [JSONValue] = []
        for (button, expectedType) in [
            (CGMouseButton.left, CGEventType.leftMouseDragged),
            (CGMouseButton.right, CGEventType.rightMouseDragged),
            (CGMouseButton.center, CGEventType.otherMouseDragged),
        ] {
            do {
                let event = try InputInjector.makeMouseEvent(
                    type: .move, point: point, clickCount: 1, dragButton: button
                )
                let ok = event.type == expectedType
                dragOK = dragOK && ok
                dragChecks.append(.object([
                    ("button", .int(Int(button.rawValue))),
                    ("type", .int(Int(event.type.rawValue))),
                    ("expected", .int(Int(expectedType.rawValue))),
                    ("ok", .bool(ok)),
                ]))
            } catch {
                dragOK = false
                dragChecks.append(.object([
                    ("button", .int(Int(button.rawValue))),
                    ("ok", .bool(false)),
                    ("error", .string("\(error)")),
                ]))
            }
        }
        dragOK = dragOK && InputInjector.resolvedMouseType(for: .move, dragButton: nil) == .mouseMoved
        checks.append(("move promoted to drag event while button held", dragOK))

        let scrollConversionOK = InputInjector.cgScrollDelta(domDelta: -120) == 120
            && InputInjector.cgScrollDelta(domDelta: 120) == -120
            && InputInjector.cgScrollDelta(domDelta: 0) == 0
            && InputInjector.cgScrollDelta(domDelta: 0.25) == -1
        checks.append(("DOM wheel delta -> CG wheel delta conversion", scrollConversionOK))

        // 3. Keyboard event creation incl. flags and kCGEventUnicodeString.
        var keyChecks: [JSONValue] = []
        var keyOK = true
        do {
            let event = try InputInjector.makeKeyboardEvent(
                virtualKey: 0x00, key: "A", down: true,
                shift: true, control: false, alt: false, meta: false, isRepeat: false
            )
            let keyCodeOK = event.getIntegerValueField(.keyboardEventKeycode) == 0x00
            let typeOK = event.type == .keyDown
            let flagsOK = event.flags.contains(.maskShift)
            let unicodeOK = readUnicodeString(from: event) == "A"
            let ok = keyCodeOK && typeOK && flagsOK && unicodeOK
            keyOK = keyOK && ok
            keyChecks.append(.object([
                ("case", .string("shift+A")),
                ("keyCode", .bool(keyCodeOK)),
                ("type", .bool(typeOK)),
                ("flags", .bool(flagsOK)),
                ("unicode", .bool(unicodeOK)),
                ("ok", .bool(ok)),
            ]))
        } catch {
            keyOK = false
            keyChecks.append(.object([("case", .string("shift+A")), ("ok", .bool(false)), ("error", .string("\(error)"))]))
        }
        do {
            let event = try InputInjector.makeKeyboardEvent(
                virtualKey: 0x00, key: "a", down: true,
                shift: false, control: false, alt: false, meta: true, isRepeat: true
            )
            // Command shortcuts keep the physical key code; no explicit unicode
            // payload is attached (CGEvent may still synthesize one from the
            // key code, so only the code/flags/repeat are asserted).
            let keyCodeOK = event.getIntegerValueField(.keyboardEventKeycode) == 0x00
            let flagsOK = event.flags.contains(.maskCommand)
            let repeatOK = event.getIntegerValueField(.keyboardEventAutorepeat) == 1
            let ok = keyCodeOK && flagsOK && repeatOK
            keyOK = keyOK && ok
            keyChecks.append(.object([
                ("case", .string("command+a repeat")),
                ("keyCode", .bool(keyCodeOK)),
                ("flags", .bool(flagsOK)),
                ("repeat", .bool(repeatOK)),
                ("ok", .bool(ok)),
            ]))
        } catch {
            keyOK = false
            keyChecks.append(.object([("case", .string("command+a repeat")), ("ok", .bool(false)), ("error", .string("\(error)"))]))
        }
        checks.append(("keyboard event creation (flags/unicode/repeat)", keyOK))

        // 4. Raise frame matcher (pure scoring, no AX calls).
        let frames = [
            CGRect(x: 0, y: 0, width: 800, height: 600),
            CGRect(x: 900, y: 100, width: 400, height: 300),
            CGRect(x: 0, y: 0, width: 100, height: 100),
        ]
        let raiseCases: [(CGRect, Int)] = [
            (CGRect(x: 905, y: 105, width: 395, height: 295), 1),
            (CGRect(x: 5, y: 5, width: 795, height: 595), 0),
            (CGRect(x: 3, y: 2, width: 99, height: 101), 2),
        ]
        var raiseOK = true
        var raiseCheckEntries: [JSONValue] = []
        for (target, expectedIndex) in raiseCases {
            let actualIndex = InputInjector.closestFrameIndex(target: target, frames: frames)
            let ok = actualIndex == expectedIndex
            raiseOK = raiseOK && ok
            raiseCheckEntries.append(.object([
                ("target", rectJSON(target)),
                ("expected", .int(expectedIndex)),
                ("actual", actualIndex.map { JSONValue.int($0) } ?? .null),
                ("ok", .bool(ok)),
            ]))
        }
        checks.append(("raise frame matcher", raiseOK))

        // 4b. AX conversions used by `set-frame` (position/size AXValue) and the
        //     proximity matcher used by the set-frame window cache.
        var pointValue = CGPoint(x: 152.5, y: 73.25)
        var pointAXOK = false
        if let axPoint = AXValueCreate(.cgPoint, &pointValue) {
            var readPoint = CGPoint.zero
            pointAXOK = AXValueGetType(axPoint) == .cgPoint
                && AXValueGetValue(axPoint, .cgPoint, &readPoint)
                && readPoint == pointValue
        }
        var sizeValue = CGSize(width: 673, height: 439)
        var sizeAXOK = false
        if let axSize = AXValueCreate(.cgSize, &sizeValue) {
            var readSize = CGSize.zero
            sizeAXOK = AXValueGetType(axSize) == .cgSize
                && AXValueGetValue(axSize, .cgSize, &readSize)
                && readSize == sizeValue
        }
        checks.append(("AX position/size value conversion (set-frame)", pointAXOK && sizeAXOK))

        let rectCloseOK = InputInjector.rectClose(
            CGRect(x: 10, y: 20, width: 300, height: 200),
            CGRect(x: 11.5, y: 18, width: 301, height: 199),
            tolerance: 3
        ) && !InputInjector.rectClose(
            CGRect(x: 10, y: 20, width: 300, height: 200),
            CGRect(x: 20, y: 20, width: 300, height: 200),
            tolerance: 3
        )
        checks.append(("frame proximity matcher (set-frame cache)", rectCloseOK))

        // 5. Latency / permission cache: TCC preflight calls cost several
        //    milliseconds, so the injector caches them; the per-event path must
        //    stay well under the 5ms budget.
        let mouseBenchmark = benchmark(iterations: 1000) {
            _ = try? InputInjector.makeMouseEvent(type: .move, point: point, clickCount: 1)
        }
        let keyBenchmark = benchmark(iterations: 1000) {
            _ = try? InputInjector.makeKeyboardEvent(
                virtualKey: 0x00, key: "a", down: true,
                shift: false, control: false, alt: false, meta: false, isRepeat: false
            )
        }
        _ = InputInjector.eventPostingGranted() // warm the cache with one TCC query
        let cachedPermissionBenchmark = benchmark(iterations: 1000) {
            _ = InputInjector.eventPostingGranted()
        }
        // Raw (uncached) TCC query costs — informational only.
        let preflightStart = DispatchTime.now().uptimeNanoseconds
        let freshPostEventAccess = Permissions.postEventAccessGranted()
        let preflightMicroseconds = Double(DispatchTime.now().uptimeNanoseconds - preflightStart) / 1000.0
        let axStart = DispatchTime.now().uptimeNanoseconds
        let freshAccessibility = Permissions.accessibilityTrusted()
        let axTrustMicroseconds = Double(DispatchTime.now().uptimeNanoseconds - axStart) / 1000.0
        checks.append(("event creation stays well under 5ms", mouseBenchmark < 5000 && keyBenchmark < 5000))
        checks.append(("cached permission lookup stays under 5ms", cachedPermissionBenchmark < 5000))

        let ok = checks.allSatisfy { $0.ok }
        let checkEntries = checks.map { entry in
            JSONValue.object([("name", .string(entry.name)), ("ok", .bool(entry.ok))])
        }
        let payload = JSONValue.object([
            ("ok", .bool(ok)),
            ("platform", .string("darwin")),
            ("version", .string(TopMostCLI.version)),
            ("permissions", .object([
                ("accessibility", .bool(freshAccessibility)),
                ("eventPosting", .bool(freshPostEventAccess)),
                ("screenRecording", .bool(Permissions.screenRecordingGranted())),
            ])),
            ("keymap", .object([
                ("count", .int(KeyCodeMap.virtualKeyCodes.count)),
                ("requiredCount", .int(KeyCodeMap.requiredDOMCodes.count)),
                ("requiredMissing", .array(missing.map { .string($0) })),
                ("samples", .array(spotChecks)),
            ])),
            ("mouse", .object([
                ("types", .array(mouseChecks)),
                ("drag", .array(dragChecks)),
            ])),
            ("key", .object([("checks", .array(keyChecks))])),
            ("raise", .object([("frames", .int(frames.count)), ("cases", .array(raiseCheckEntries))])),
            ("setFrame", .object([
                ("positionValue", .bool(pointAXOK)),
                ("sizeValue", .bool(sizeAXOK)),
                ("proximityMatcher", .bool(rectCloseOK)),
            ])),
            ("benchmarkMicroseconds", .object([
                ("mouseEventCreate", .number(mouseBenchmark)),
                ("keyEventCreate", .number(keyBenchmark)),
                ("cachedPermissionLookup", .number(cachedPermissionBenchmark)),
                ("uncachedPostEventPreflight", .number(preflightMicroseconds)),
                ("uncachedAXTrust", .number(axTrustMicroseconds)),
            ])),
            ("checks", .array(checkEntries)),
        ])
        HelperOutput.emit(payload)
        return ok ? 0 : 1
    }

    private static func readUnicodeString(from event: CGEvent) -> String {
        var length = 0
        var buffer = [UniChar](repeating: 0, count: 16)
        event.keyboardGetUnicodeString(
            maxStringLength: buffer.count,
            actualStringLength: &length,
            unicodeString: &buffer
        )
        guard length > 0 else { return "" }
        return String(utf16CodeUnits: buffer, count: min(length, buffer.count))
    }

    private static func rectJSON(_ rect: CGRect) -> JSONValue {
        .object([
            ("x", .number(rect.origin.x)),
            ("y", .number(rect.origin.y)),
            ("width", .number(rect.size.width)),
            ("height", .number(rect.size.height)),
        ])
    }

    private static func benchmark(iterations: Int, _ body: () -> Void) -> Double {
        let start = DispatchTime.now().uptimeNanoseconds
        for _ in 0..<iterations {
            body()
        }
        let elapsed = DispatchTime.now().uptimeNanoseconds - start
        return Double(elapsed) / Double(iterations) / 1_000.0
    }
}
