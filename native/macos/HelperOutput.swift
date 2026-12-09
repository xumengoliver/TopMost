import Foundation

/// Error codes mirror the Go helper's error vocabulary
/// (`unknown_command`, `invalid_params`, `internal`, ...).
enum HelperError: Error {
    case unknownCommand(String)
    case invalidParams(String)
    case internalError(String)

    var code: String {
        switch self {
        case .unknownCommand:
            return "unknown_command"
        case .invalidParams:
            return "invalid_params"
        case .internalError:
            return "internal"
        }
    }

    var message: String {
        switch self {
        case .unknownCommand(let message), .invalidParams(let message), .internalError(let message):
            return message
        }
    }
}

/// All helper output goes through this type so the contract is enforced in one
/// place: exactly one JSON document per invocation on stdout, diagnostics on
/// stderr only.
enum HelperOutput {
    /// Writes one single-line JSON document plus a trailing newline to stdout.
    static func emit(_ value: JSONValue) {
        let line = value.encoded + "\n"
        FileHandle.standardOutput.write(Data(line.utf8))
    }

    /// `{"ok":true, ...fields}` — `ok` is always the first key.
    static func success(_ fields: [(String, JSONValue)]) {
        var all: [(String, JSONValue)] = [("ok", .bool(true))]
        all.append(contentsOf: fields)
        emit(.object(all))
    }

    /// `{"ok":false,"error":{"code":"...","message":"..."}}`
    static func failure(code: String, message: String) {
        emit(.object([
            ("ok", .bool(false)),
            ("error", .object([
                ("code", .string(code)),
                ("message", .string(message)),
            ])),
        ]))
    }

    /// Diagnostics must never pollute stdout.
    static func warn(_ message: String) {
        FileHandle.standardError.write(Data(("[topmost-mac] " + message + "\n").utf8))
    }
}
