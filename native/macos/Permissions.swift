import ApplicationServices
import CoreGraphics

/// macOS TCC permission checks and prompts.
///
/// The macOS product is an overlay mirror (architecture.md):
/// - Screen Recording is required to read window titles and to capture the
///   target window for the overlay.
/// - Accessibility / event-posting is required by the persistent `input`
///   service to inject mouse/keyboard events into the target app and by its
///   `raise` command (Accessibility API). Without it those commands return
///   `accessibility_required` instead of failing silently.
/// - Accessibility was not needed for the read-only one-shot commands.
enum Permissions {
    static func accessibilityTrusted() -> Bool {
        AXIsProcessTrusted()
    }

    static func screenRecordingGranted() -> Bool {
        CGPreflightScreenCaptureAccess()
    }

    /// Whether this process may post synthetic events to other applications
    /// (the Accessibility TCC service, queried without prompting).
    static func postEventAccessGranted() -> Bool {
        CGPreflightPostEventAccess()
    }

    /// Triggers the system screen-recording authorization prompt. The system
    /// only shows it once per TCC identity; afterwards the user must grant the
    /// permission in System Settings.
    @discardableResult
    static func requestScreenCapture() -> Bool {
        CGRequestScreenCaptureAccess()
    }

    /// Triggers the system accessibility prompt (which offers to open System
    /// Settings). Also used as the fallback prompt for event posting.
    @discardableResult
    static func requestAccessibility() -> Bool {
        let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        return AXIsProcessTrustedWithOptions(options)
    }

    /// Triggers the event-posting (Accessibility) authorization prompt and
    /// returns whether posting events is allowed afterwards.
    @discardableResult
    static func requestPostEventAccess() -> Bool {
        CGRequestPostEventAccess()
    }
}
