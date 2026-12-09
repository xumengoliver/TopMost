import CoreGraphics

/// US physical-layout mapping from the DOM `KeyboardEvent.code` value to the
/// macOS virtual key code (`kVK_*` from HIToolbox), used by the input service's
/// `key` command.
///
/// Only the physical US layout is modelled: text correctness on other layouts
/// comes from the input service additionally setting `kCGEventUnicodeString`
/// (the DOM `key` value) for plain single characters.
enum KeyCodeMap {
    /// DOM code -> macOS virtual key code.
    static let virtualKeyCodes: [String: CGKeyCode] = [
        // Letters (physical positions on the US layout).
        "KeyA": 0x00, "KeyS": 0x01, "KeyD": 0x02, "KeyF": 0x03,
        "KeyH": 0x04, "KeyG": 0x05, "KeyZ": 0x06, "KeyX": 0x07,
        "KeyC": 0x08, "KeyV": 0x09, "KeyB": 0x0B, "KeyQ": 0x0C,
        "KeyW": 0x0D, "KeyE": 0x0E, "KeyR": 0x0F, "KeyY": 0x10,
        "KeyT": 0x11, "KeyO": 0x1F, "KeyU": 0x20, "KeyI": 0x22,
        "KeyP": 0x23, "KeyL": 0x25, "KeyJ": 0x26, "KeyK": 0x28,
        "KeyN": 0x2D, "KeyM": 0x2E,

        // Digits.
        "Digit1": 0x12, "Digit2": 0x13, "Digit3": 0x14, "Digit4": 0x15,
        "Digit6": 0x16, "Digit5": 0x17, "Digit9": 0x19, "Digit7": 0x1A,
        "Digit8": 0x1C, "Digit0": 0x1D,

        // Punctuation.
        "Equal": 0x18, "Minus": 0x1B, "BracketRight": 0x1E, "BracketLeft": 0x21,
        "Quote": 0x27, "Semicolon": 0x29, "Backslash": 0x2A, "Comma": 0x2B,
        "Slash": 0x2C, "Period": 0x2F, "Backquote": 0x32,

        // Whitespace / editing / navigation.
        "Enter": 0x24, "NumpadEnter": 0x4C, "Escape": 0x35, "Tab": 0x30,
        "Space": 0x31, "Backspace": 0x33, "Delete": 0x75, "Insert": 0x72,
        "ArrowLeft": 0x7B, "ArrowRight": 0x7C, "ArrowDown": 0x7D, "ArrowUp": 0x7E,
        "Home": 0x73, "End": 0x77, "PageUp": 0x74, "PageDown": 0x79,

        // Function keys.
        "F1": 0x7A, "F2": 0x78, "F3": 0x63, "F4": 0x76,
        "F5": 0x60, "F6": 0x61, "F7": 0x62, "F8": 0x64,
        "F9": 0x65, "F10": 0x6D, "F11": 0x67, "F12": 0x6F,

        // Modifier keys (the protocol allows ignoring them, but mapping them is
        // harmless and lets Electron forward standalone modifier presses).
        "ShiftLeft": 0x38, "ShiftRight": 0x3C,
        "ControlLeft": 0x3B, "ControlRight": 0x3E,
        "AltLeft": 0x3A, "AltRight": 0x3D,
        "MetaLeft": 0x37, "MetaRight": 0x36,
        "CapsLock": 0x39,

        // Numeric keypad (complete the physical table for completeness).
        "Numpad0": 0x52, "Numpad1": 0x53, "Numpad2": 0x54, "Numpad3": 0x55,
        "Numpad4": 0x56, "Numpad5": 0x57, "Numpad6": 0x58, "Numpad7": 0x59,
        "Numpad8": 0x5B, "Numpad9": 0x5C,
        "NumpadDecimal": 0x41, "NumpadAdd": 0x45, "NumpadSubtract": 0x4E,
        "NumpadMultiply": 0x43, "NumpadDivide": 0x4B, "NumpadEqual": 0x51,
    ]

    /// DOM codes the protocol promises to support (letters, digits, punctuation,
    /// Enter/Escape/Tab/Space/Backspace/Delete, arrows, Home/End/PageUp/PageDown
    /// and F1-F12). `selftest` verifies this list is fully covered.
    static let requiredDOMCodes: [String] = {
        var codes: [String] = []
        for offset in 0..<26 {
            let scalar = UnicodeScalar(UInt8(65 + offset))
            codes.append("Key" + String(Character(scalar)))
        }
        for digit in 0..<10 {
            codes.append("Digit\(digit)")
        }
        codes += [
            "Minus", "Equal", "BracketLeft", "BracketRight", "Backslash",
            "Semicolon", "Quote", "Comma", "Period", "Slash", "Backquote",
            "Enter", "Escape", "Tab", "Space", "Backspace", "Delete",
            "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
            "Home", "End", "PageUp", "PageDown",
        ]
        codes += (1...12).map { "F\($0)" }
        return codes
    }()

    /// Representative mappings used by `selftest` to catch table typos.
    static let spotCheckSamples: [(domCode: String, keyCode: CGKeyCode)] = [
        ("KeyA", 0x00), ("KeyZ", 0x06), ("KeyM", 0x2E),
        ("Digit1", 0x12), ("Digit0", 0x1D),
        ("Semicolon", 0x29), ("Slash", 0x2C),
        ("Enter", 0x24), ("Space", 0x31),
        ("Escape", 0x35), ("Tab", 0x30), ("Backspace", 0x33),
        ("Delete", 0x75), ("ArrowUp", 0x7E), ("ArrowLeft", 0x7B),
        ("Home", 0x73), ("End", 0x77), ("PageUp", 0x74), ("PageDown", 0x79),
        ("F1", 0x7A), ("F12", 0x6F),
    ]

    static func virtualKeyCode(for domCode: String) -> CGKeyCode? {
        virtualKeyCodes[domCode]
    }
}
