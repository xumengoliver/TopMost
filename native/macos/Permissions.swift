import ApplicationServices
import CoreGraphics

/// macOS TCC permission checks and prompts.
///
/// The macOS implementation is an overlay mirror (architecture.md), so screen
/// recording is what actually matters: without it `CGWindowListCopyWindowInfo`
/// still lists windows but hides their titles, and `desktopCapturer` cannot
/// capture frames. Accessibility is not required by the current design; it is
/// reported anyway for diagnostics and future native pinning attempts.
enum Permissions {
    static func accessibilityTrusted() -> Bool {
        AXIsProcessTrusted()
    }

    static func screenRecordingGranted() -> Bool {
        CGPreflightScreenCaptureAccess()
    }

    /// Triggers the system screen-recording authorization prompt. The system
    /// only shows it once per TCC identity; afterwards the user must grant the
    /// permission in System Settings.
    @discardableResult
    static func requestScreenCapture() -> Bool {
        CGRequestScreenCaptureAccess()
    }

    /// Triggers the accessibility prompt (which offers to open System Settings).
    @discardableResult
    static func requestAccessibility() -> Bool {
        let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        return AXIsProcessTrustedWithOptions(options)
    }
}
