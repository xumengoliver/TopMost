import AppKit
import CoreGraphics
import Foundation

/// Errors surfaced to the CLI as the protocol `icon_unavailable` error code.
enum AppIconProviderError: Error, LocalizedError {
    case processNotFound(pid_t)
    case noApplicationPath(pid_t)
    case iconUnavailable(paths: [String])
    case encodingFailed

    var errorDescription: String? {
        switch self {
        case .processNotFound(let pid):
            return "process \(pid) is not running or has no NSRunningApplication"
        case .noApplicationPath(let pid):
            return "process \(pid) exposes neither a bundle nor an executable URL"
        case .iconUnavailable(let paths):
            return "no application icon available for path(s): \(paths.joined(separator: ", "))"
        case .encodingFailed:
            return "failed to encode the app icon as PNG"
        }
    }
}

/// A rendered app icon: PNG bytes already base64-encoded for the JSON payload.
struct AppIcon {
    let pngBase64: String
    let size: Int
}

/// Renders the real macOS application icon of a running process as a
/// transparent, square, aspect-fit PNG (protocol §2 `icon`).
///
/// The helper is a one-shot process: everything here is local per invocation and
/// there is no shared mutable state or cache, so the command is thread-safe for
/// the single-threaded CLI caller.
enum AppIconProvider {
    static let defaultSize = 64
    static let minimumSize = 16
    static let maximumSize = 128

    /// Clamps a requested size into the protocol range `[16, 128]`.
    static func clampedSize(_ requestedSize: Int) -> Int {
        min(max(requestedSize, minimumSize), maximumSize)
    }

    /// Returns the base64 PNG for the app owning `pid`. Throws
    /// `AppIconProviderError` when the process does not exist or has no icon.
    static func icon(forPID pid: pid_t, requestedSize: Int = defaultSize) throws -> AppIcon {
        let size = clampedSize(requestedSize)
        guard let application = NSRunningApplication(processIdentifier: pid) else {
            throw AppIconProviderError.processNotFound(pid)
        }

        // Prefer the .app bundle icon; fall back to the executable's file icon
        // (apps without a bundle, helper processes, ...). This mirrors the
        // protocol's icon(forFile: bundleURL.path) -> icon(forFile: executableURL.path)
        // preference order.
        var searchPaths: [String] = []
        if let bundleURL = application.bundleURL {
            searchPaths.append(bundleURL.path)
        }
        if let executableURL = application.executableURL {
            searchPaths.append(executableURL.path)
        }
        guard !searchPaths.isEmpty else {
            throw AppIconProviderError.noApplicationPath(pid)
        }

        let workspace = NSWorkspace.shared
        for path in searchPaths {
            let image = workspace.icon(forFile: path)
            guard !image.representations.isEmpty,
                  image.size.width > 0, image.size.height > 0 else {
                continue
            }
            guard let png = pngData(from: image, size: size) else {
                throw AppIconProviderError.encodingFailed
            }
            return AppIcon(pngBase64: png.base64EncodedString(), size: size)
        }
        throw AppIconProviderError.iconUnavailable(paths: searchPaths)
    }

    // MARK: - PNG rendering

    /// Draws `image` aspect-fit and centered on a transparent square canvas of
    /// `size` x `size` pixels, then encodes the bitmap as PNG.
    static func pngData(from image: NSImage, size: Int) -> Data? {
        guard size > 0 else { return nil }
        guard let bitmap = NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: size,
            pixelsHigh: size,
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .calibratedRGB,
            bytesPerRow: 0,
            bitsPerPixel: 0
        ) else { return nil }
        bitmap.size = NSSize(width: size, height: size)

        guard let context = NSGraphicsContext(bitmapImageRep: bitmap) else { return nil }
        NSGraphicsContext.saveGraphicsState()
        defer { NSGraphicsContext.restoreGraphicsState() }
        NSGraphicsContext.current = context
        context.imageInterpolation = .high

        // Clear to fully transparent black with the copy blend mode so the PNG
        // carries a real alpha channel (the icon may not cover the whole canvas).
        let canvas = CGRect(x: 0, y: 0, width: CGFloat(size), height: CGFloat(size))
        let cgContext = context.cgContext
        cgContext.setBlendMode(.copy)
        cgContext.setFillColor(CGColor(gray: 0, alpha: 0))
        cgContext.fill(canvas)
        cgContext.setBlendMode(.normal)

        let sourceSize = image.size
        guard sourceSize.width > 0, sourceSize.height > 0 else { return nil }
        let scale = min(CGFloat(size) / sourceSize.width, CGFloat(size) / sourceSize.height)
        let drawWidth = sourceSize.width * scale
        let drawHeight = sourceSize.height * scale
        let drawRect = NSRect(
            x: (CGFloat(size) - drawWidth) / 2.0,
            y: (CGFloat(size) - drawHeight) / 2.0,
            width: drawWidth,
            height: drawHeight
        )
        image.draw(
            in: drawRect,
            from: .zero,
            operation: .sourceOver,
            fraction: 1.0,
            respectFlipped: false,
            hints: nil
        )
        context.flushGraphics()

        return bitmap.representation(using: .png, properties: [:])
    }
}
