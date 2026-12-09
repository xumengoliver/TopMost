import AppKit
import CoreGraphics
import Foundation

enum WindowEnumeratorError: Error {
    case windowListUnavailable
}

/// Enumerates on-screen windows with `CGWindowListCopyWindowInfo` and applies the
/// protocol §2 filters:
///
/// - `kCGWindowLayer == 0` (normal top-level windows), alpha > 0.01, width and
///   height >= 40, non-empty title;
/// - skip `--exclude-pid` / `TOPMOST_APP_PID` owners (the Electron app itself);
/// - skip macOS system UI (Dock / Notification Center / Window Server /
///   Control Center / Stage Manager ...).
///
/// The input list is already ordered front-to-back (top z-order first), so the
/// protocol's ordering requirement is satisfied by preserving that order.
///
/// Title caveat: without Screen Recording permission macOS omits
/// `kCGWindowName`. The protocol asks for a strict non-empty-title filter *and*
/// says windows must still be returned with `"title":""` when titles are
/// unavailable. Both are honoured by gating the title filter on
/// `CGPreflightScreenCaptureAccess()`:
/// - permission granted  -> keep only windows with a non-empty title;
/// - permission missing  -> keep title-less windows and report `"title":""`.
struct WindowEnumerator {
    let excludedPIDs: Set<pid_t>

    private let applications = ApplicationResolver()

    func list() throws -> [WindowInfo] {
        guard let rawWindows = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]] else {
            throw WindowEnumeratorError.windowListUnavailable
        }
        let titlesAvailable = Permissions.screenRecordingGranted()
        var windows: [WindowInfo] = []
        windows.reserveCapacity(rawWindows.count)
        for rawWindow in rawWindows {
            if let window = windowInfo(from: rawWindow, titlesAvailable: titlesAvailable) {
                windows.append(window)
            }
        }
        return windows
    }

    private func windowInfo(from raw: [String: Any], titlesAvailable: Bool) -> WindowInfo? {
        guard let number = raw[kCGWindowNumber as String] as? NSNumber else { return nil }
        guard let pidNumber = raw[kCGWindowOwnerPID as String] as? NSNumber else { return nil }
        let ownerPID = pidNumber.int32Value
        guard ownerPID > 0, !excludedPIDs.contains(ownerPID) else { return nil }
        guard let layer = (raw[kCGWindowLayer as String] as? NSNumber)?.intValue, layer == 0 else { return nil }
        guard let alpha = (raw[kCGWindowAlpha as String] as? NSNumber)?.doubleValue, alpha > 0.01 else { return nil }
        guard let rect = Self.rect(from: raw[kCGWindowBounds as String]),
              rect.width >= 40, rect.height >= 40 else { return nil }

        let ownerName = (raw[kCGWindowOwnerName as String] as? String) ?? ""
        let appInfo = applications.info(for: ownerPID)
        let bundleId = appInfo?.bundleIdentifier ?? ""
        guard !Self.isSystemUI(bundleId: bundleId, ownerName: ownerName) else { return nil }

        // Titles can legitimately contain only whitespace; treat those as empty.
        let title = ((raw[kCGWindowName as String] as? String) ?? "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        if title.isEmpty && titlesAvailable { return nil }

        let app = Self.nonEmpty(appInfo?.localizedName) ?? Self.nonEmpty(ownerName) ?? "Unknown"
        let process = Self.nonEmpty(appInfo?.executableName) ?? Self.nonEmpty(ownerName) ?? ""

        return WindowInfo(
            id: number.uint32Value,
            title: title,
            app: app,
            process: process,
            bundleId: bundleId,
            pid: ownerPID,
            rect: rect
        )
    }

    /// `kCGWindowBounds` is a CFDictionary with X/Y/Width/Height numbers.
    private static func rect(from value: Any?) -> WindowRect? {
        guard let dictionary = value as? [String: Any] else { return nil }
        guard let x = (dictionary["X"] as? NSNumber)?.doubleValue,
              let y = (dictionary["Y"] as? NSNumber)?.doubleValue,
              let width = (dictionary["Width"] as? NSNumber)?.doubleValue,
              let height = (dictionary["Height"] as? NSNumber)?.doubleValue,
              x.isFinite, y.isFinite, width.isFinite, height.isFinite else {
            return nil
        }
        return WindowRect(x: x, y: y, width: width, height: height)
    }

    private static func nonEmpty(_ value: String?) -> String? {
        guard let value, !value.isEmpty else { return nil }
        return value
    }

    // MARK: - System UI exclusion

    /// Bundle-id prefixes of macOS UI agents that can own layer-0 windows on
    /// some macOS versions (Dock/Stage Manager/Control Center widgets etc.).
    private static let systemUIBundleIDPrefixes: [String] = [
        "com.apple.dock",
        "com.apple.notificationcenterui",
        "com.apple.WindowManager",
        "com.apple.controlcenter",
        "com.apple.systemuiserver",
        "com.apple.WindowServer",
        "com.apple.loginwindow",
        "com.apple.SecurityAgent",
        "com.apple.ScreenSaver",
        "com.apple.screencaptureui",
        "com.apple.CoreServicesUIAgent",
        "com.apple.UserNotificationCenter",
        "com.apple.wallpaper",
    ]

    /// Fallback by window-owner process name, for system processes without a
    /// bundle identifier (`kCGWindowOwnerName` is localized, so both English and
    /// Simplified Chinese names are covered).
    private static let systemUIProcessNames: Set<String> = [
        "Window Server",
        "WindowServer",
        "Dock",
        "程序坞",
        "Notification Center",
        "通知中心",
        "Control Center",
        "控制中心",
        "SystemUIServer",
        "WindowManager",
        "窗口管理器",
        "Wallpaper",
        "loginwindow",
        "登录窗口",
    ]

    private static func isSystemUI(bundleId: String, ownerName: String) -> Bool {
        if !bundleId.isEmpty,
           systemUIBundleIDPrefixes.contains(where: { bundleId.hasPrefix($0) }) {
            return true
        }
        return systemUIProcessNames.contains(ownerName)
    }
}
