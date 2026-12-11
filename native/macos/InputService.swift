import CoreFoundation
import Foundation

/// One decoded NDJSON request of the input service.
struct InputRequest {
    let id: JSONValue?
    let cmd: String
    let params: [String: Any]?
}

enum InputRequestParseResult {
    case success(InputRequest)
    case failure(id: JSONValue?, code: String, message: String)
}

/// Parses request lines. Mirrors the Go helper conventions: one JSON object per
/// line, `id` echoed verbatim, malformed requests still produce an error
/// response (with `id: null` when it cannot be recovered).
enum InputRequestParser {
    static func parse(line: String) -> InputRequestParseResult {
        guard let data = line.data(using: .utf8) else {
            return .failure(id: nil, code: InputServiceError.invalidParams, message: "request is not valid UTF-8")
        }
        let rawObject: Any
        do {
            rawObject = try JSONSerialization.jsonObject(with: data, options: [])
        } catch {
            return .failure(
                id: nil,
                code: InputServiceError.invalidParams,
                message: "invalid JSON request: \(error.localizedDescription)"
            )
        }
        guard let object = rawObject as? [String: Any] else {
            return .failure(id: nil, code: InputServiceError.invalidParams, message: "request must be a JSON object")
        }

        let hasID = object.keys.contains("id")
        let id = hasID ? jsonValue(from: object["id"] ?? NSNull()) : nil
        guard hasID else {
            return .failure(id: nil, code: InputServiceError.invalidParams, message: "request is missing \"id\"")
        }
        guard object.keys.contains("cmd") else {
            return .failure(id: id, code: InputServiceError.invalidParams, message: "request is missing \"cmd\"")
        }
        guard let command = object["cmd"] as? String else {
            return .failure(id: id, code: InputServiceError.invalidParams, message: "request \"cmd\" must be a string")
        }
        let cmd = command.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cmd.isEmpty else {
            return .failure(id: id, code: InputServiceError.invalidParams, message: "request \"cmd\" must not be empty")
        }
        let params = object["params"] as? [String: Any]
        return .success(InputRequest(id: id, cmd: cmd, params: params))
    }

    /// Converts a Foundation JSON value to our ordered JSON tree so request ids
    /// are echoed with their original type (number/string/null/...).
    static func jsonValue(from raw: Any) -> JSONValue? {
        switch raw {
        case is NSNull:
            return .null
        case let string as String:
            return .string(string)
        case let number as NSNumber:
            if CFGetTypeID(number) == CFBooleanGetTypeID() {
                return .bool(number.boolValue)
            }
            let double = number.doubleValue
            if double.isFinite, double == double.rounded(), abs(double) <= 9_007_199_254_740_992 {
                return .int(Int(double))
            }
            return .number(double)
        case let array as [Any]:
            return .array(array.compactMap { jsonValue(from: $0) })
        case let dictionary as [String: Any]:
            let keys = dictionary.keys.sorted()
            return .object(keys.map { ($0, jsonValue(from: dictionary[$0] ?? NSNull()) ?? .null) })
        default:
            return nil
        }
    }
}

/// One NDJSON response line.
struct InputResponse {
    let id: JSONValue?
    let result: JSONValue?
    let error: (code: String, message: String)?

    static func success(id: JSONValue?, result: JSONValue) -> InputResponse {
        InputResponse(id: id, result: result, error: nil)
    }

    static func failure(id: JSONValue?, code: String, message: String) -> InputResponse {
        InputResponse(id: id, result: nil, error: (code, message))
    }

    var line: String {
        let idValue = id ?? .null
        if let error {
            return JSONValue.object([
                ("id", idValue),
                ("ok", .bool(false)),
                ("error", .object([
                    ("code", .string(error.code)),
                    ("message", .string(error.message)),
                ])),
            ]).encoded
        }
        return JSONValue.object([
            ("id", idValue),
            ("ok", .bool(true)),
            ("result", result ?? .object([])),
        ]).encoded
    }
}

/// Persistent NDJSON input-injection service (`topmost-mac input`).
///
/// Electron spawns this process once and forwards overlay mouse/keyboard input
/// as one JSON request per line on stdin. Requests are handled strictly serially
/// on the main thread: each line is parsed, executed and answered before the next
/// one is read, every response is written immediately (unbuffered stdout), and
/// there is no cross-thread mutable state, so ordering and thread safety are
/// trivial. All potentially blocking work (TCC prompt, AX round-trips) is
/// bounded; event posting itself is a fast synchronous `CGEvent.postToPid` call.
enum InputService {
    static func run() -> Int32 {
        debugLog("service started (version \(TopMostCLI.version))")
        while true {
            guard let rawLine = readLine(strippingNewline: true) else {
                debugLog("stdin closed; exiting")
                return 0
            }
            let line = rawLine.trimmingCharacters(in: .whitespacesAndNewlines)
            if line.isEmpty {
                continue
            }
            if handle(line: line) {
                return 0
            }
        }
    }

    /// Handles one request line; returns true when the service must quit.
    private static func handle(line: String) -> Bool {
        switch InputRequestParser.parse(line: line) {
        case .failure(let id, let code, let message):
            emit(.failure(id: id, code: code, message: message))
            return false
        case .success(let request):
            let (response, shouldQuit) = dispatch(request)
            emit(response)
            return shouldQuit
        }
    }

    private static func emit(_ response: InputResponse) {
        FileHandle.standardOutput.write(Data((response.line + "\n").utf8))
    }

    // MARK: - Dispatch

    private static func dispatch(_ request: InputRequest) -> (InputResponse, Bool) {
        switch request.cmd {
        case "ping":
            return (perform(request) { pingResult() }, false)
        case "permissions":
            return (perform(request) { permissionsResult() }, false)
        case "request-accessibility":
            return (perform(request) { requestAccessibilityResult() }, false)
        case "mouse":
            return (perform(request) { try mouseResult(request) }, false)
        case "key":
            return (perform(request) { try keyResult(request) }, false)
        case "activate":
            return (perform(request) { try activateResult(request) }, false)
        case "raise":
            return (perform(request) { try raiseResult(request) }, false)
        case "set-frame":
            return (perform(request) { try setFrameResult(request) }, false)
        case "quit":
            return (InputResponse.success(id: request.id, result: .object([])), true)
        default:
            return (
                .failure(
                    id: request.id,
                    code: InputServiceError.unknownCommand,
                    message: "unknown command '\(request.cmd)'"
                ),
                false
            )
        }
    }

    private static func perform(_ request: InputRequest, _ body: () throws -> JSONValue) -> InputResponse {
        do {
            return .success(id: request.id, result: try body())
        } catch let error as InputServiceError {
            return .failure(id: request.id, code: error.code, message: error.message)
        } catch {
            return .failure(id: request.id, code: InputServiceError.internalError, message: "unexpected error: \(error)")
        }
    }

    // MARK: - Commands

    private static func pingResult() -> JSONValue {
        .object([
            ("platform", .string("darwin")),
            ("version", .string(TopMostCLI.version)),
            ("accessibility", .bool(Permissions.accessibilityTrusted())),
        ])
    }

    private static func permissionsResult() -> JSONValue {
        .object([
            ("accessibility", .bool(Permissions.accessibilityTrusted())),
            ("eventPosting", .bool(Permissions.postEventAccessGranted())),
        ])
    }

    private static func requestAccessibilityResult() -> JSONValue {
        let granted = Permissions.requestPostEventAccess()
        // The TCC state may have changed through the prompt: drop the injector's
        // cached permission state so event injection uses the fresh result.
        InputInjector.invalidatePermissionCache()
        return .object([
            ("granted", .bool(granted)),
            ("accessibility", .bool(Permissions.accessibilityTrusted())),
            ("eventPosting", .bool(Permissions.postEventAccessGranted())),
        ])
    }

    private static func mouseResult(_ request: InputRequest) throws -> JSONValue {
        let params = try requireParams(request)
        let pid = try requiredPID(params)
        let typeName = try requiredString(params, key: "type")
        guard let type = MouseInputType(rawValue: typeName) else {
            throw InputServiceError.invalid(
                "unknown mouse type '\(typeName)' (expected one of: \(MouseInputType.allCases.map(\.rawValue).joined(separator: ", ")))"
            )
        }

        if type == .scroll {
            // Electron forwards wheel deltas without repeating x/y; the injector
            // falls back to the last pointer position (then to CGEvent's default
            // = current pointer). x/y are still accepted when a caller has them.
            let x = try optionalNumber(params, key: "x")
            let y = try optionalNumber(params, key: "y")
            let location: (x: Double, y: Double)?
            if x == nil && y == nil {
                location = nil
            } else if let x, let y {
                location = (x, y)
            } else {
                throw InputServiceError.invalid("params.x and params.y must be provided together")
            }
            let deltaX = try optionalNumber(params, key: "deltaX") ?? 0
            let deltaY = try optionalNumber(params, key: "deltaY") ?? 0
            try InputInjector.postScroll(pid: pid, deltaX: deltaX, deltaY: deltaY, location: location)
            return .object([
                ("pid", .int(Int(pid))),
                ("type", .string(type.rawValue)),
                ("deltaX", .number(deltaX)),
                ("deltaY", .number(deltaY)),
            ])
        }

        let x = try requiredNumber(params, key: "x")
        let y = try requiredNumber(params, key: "y")
        let clickCount = try optionalInteger(params, key: "clickCount") ?? 1
        guard clickCount >= 1, clickCount <= 10 else {
            throw InputServiceError.invalid("params.clickCount must be between 1 and 10")
        }
        try InputInjector.postMouse(pid: pid, type: type, x: x, y: y, clickCount: clickCount)
        return .object([
            ("pid", .int(Int(pid))),
            ("type", .string(type.rawValue)),
        ])
    }

    private static func keyResult(_ request: InputRequest) throws -> JSONValue {
        let params = try requireParams(request)
        let pid = try requiredPID(params)
        let code = try requiredString(params, key: "code")
        guard !code.isEmpty else {
            throw InputServiceError.invalid("params.code must not be empty")
        }
        // Validate the mapping before the permission gate so an unsupported DOM
        // code is reported as such even when Accessibility has not been granted.
        guard KeyCodeMap.virtualKeyCode(for: code) != nil else {
            throw InputServiceError(InputServiceError.unsupportedKey, "unsupported KeyboardEvent.code '\(code)'")
        }
        let key = try optionalString(params, key: "key")
        let down = try requiredBool(params, key: "down")
        let shift = try optionalBool(params, key: "shift")
        let control = try optionalBool(params, key: "control")
        let alt = try optionalBool(params, key: "alt")
        let meta = try optionalBool(params, key: "meta")
        let isRepeat = try optionalBool(params, key: "repeat")
        try InputInjector.postKey(
            pid: pid,
            code: code,
            key: key,
            down: down,
            shift: shift,
            control: control,
            alt: alt,
            meta: meta,
            isRepeat: isRepeat
        )
        return .object([
            ("pid", .int(Int(pid))),
            ("code", .string(code)),
            ("down", .bool(down)),
        ])
    }

    private static func activateResult(_ request: InputRequest) throws -> JSONValue {
        let params = try requireParams(request)
        let pid = try requiredPID(params)
        let activated = try InputInjector.activate(pid: pid)
        return .object([
            ("pid", .int(Int(pid))),
            ("activated", .bool(activated)),
        ])
    }

    private static func raiseResult(_ request: InputRequest) throws -> JSONValue {
        let params = try requireParams(request)
        let pid = try requiredPID(params)
        let x = try requiredNumber(params, key: "x")
        let y = try requiredNumber(params, key: "y")
        let width = try requiredNumber(params, key: "width")
        let height = try requiredNumber(params, key: "height")
        guard width > 0, height > 0 else {
            throw InputServiceError.invalid("params.width and params.height must be positive")
        }
        let target = CGRect(x: x, y: y, width: width, height: height)
        let frame = try InputInjector.raiseWindow(pid: pid, target: target)
        return .object([
            ("pid", .int(Int(pid))),
            ("frame", rectJSON(frame)),
        ])
    }

    /// Drag support: `match` is the target window's current frame (used to find
    /// the right AX window via the same nearest-frame logic as `raise`), `frame`
    /// is the new desired geometry (usually only x/y change). Returns the frame
    /// read back from AX after applying, which can be clamped by the window
    /// manager.
    private static func setFrameResult(_ request: InputRequest) throws -> JSONValue {
        let params = try requireParams(request)
        let pid = try requiredPID(params)
        let match = try requiredRect(params, key: "match")
        let frame = try requiredRect(params, key: "frame")
        guard match.width > 0, match.height > 0 else {
            throw InputServiceError.invalid("params.match.width and params.match.height must be positive")
        }
        guard frame.width > 0, frame.height > 0 else {
            throw InputServiceError.invalid("params.frame.width and params.frame.height must be positive")
        }
        let actualFrame = try InputInjector.setWindowFrame(pid: pid, match: match, target: frame)
        return .object([
            ("pid", .int(Int(pid))),
            ("frame", rectJSON(actualFrame)),
        ])
    }

    private static func rectJSON(_ rect: CGRect) -> JSONValue {
        .object([
            ("x", .number(rect.origin.x)),
            ("y", .number(rect.origin.y)),
            ("width", .number(rect.size.width)),
            ("height", .number(rect.size.height)),
        ])
    }

    // MARK: - Param helpers

    private static func requireParams(_ request: InputRequest) throws -> [String: Any] {
        guard let params = request.params else {
            throw InputServiceError.invalid("request is missing \"params\"")
        }
        return params
    }

    private static func numberValue(_ params: [String: Any], key: String) throws -> NSNumber? {
        guard let raw = params[key] else { return nil }
        if let number = raw as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() {
            return number
        }
        throw InputServiceError.invalid("params.\(key) must be a number")
    }

    private static func requiredNumber(_ params: [String: Any], key: String) throws -> Double {
        guard let number = try numberValue(params, key: key) else {
            throw InputServiceError.invalid("request is missing \"params.\(key)\"")
        }
        let value = number.doubleValue
        guard value.isFinite else {
            throw InputServiceError.invalid("params.\(key) must be a finite number")
        }
        return value
    }

    private static func optionalNumber(_ params: [String: Any], key: String) throws -> Double? {
        guard let number = try numberValue(params, key: key) else { return nil }
        let value = number.doubleValue
        guard value.isFinite else {
            throw InputServiceError.invalid("params.\(key) must be a finite number")
        }
        return value
    }

    private static func requiredInteger(_ params: [String: Any], key: String) throws -> Int {
        let value = try requiredNumber(params, key: key)
        guard value == value.rounded(), abs(value) <= 9_007_199_254_740_992 else {
            throw InputServiceError.invalid("params.\(key) must be an integer")
        }
        return Int(value)
    }

    private static func optionalInteger(_ params: [String: Any], key: String) throws -> Int? {
        guard let value = try optionalNumber(params, key: key) else { return nil }
        guard value == value.rounded(), abs(value) <= 9_007_199_254_740_992 else {
            throw InputServiceError.invalid("params.\(key) must be an integer")
        }
        return Int(value)
    }

    private static func requiredPID(_ params: [String: Any]) throws -> pid_t {
        let value = try requiredInteger(params, key: "pid")
        guard value > 0, value <= Int(Int32.max) else {
            throw InputServiceError.invalid("params.pid must be a positive integer")
        }
        return pid_t(value)
    }

    private static func requiredString(_ params: [String: Any], key: String) throws -> String {
        guard let raw = params[key] else {
            throw InputServiceError.invalid("request is missing \"params.\(key)\"")
        }
        guard let string = raw as? String else {
            throw InputServiceError.invalid("params.\(key) must be a string")
        }
        return string
    }

    /// Parses a nested `{x,y,width,height}` object (`set-frame` match/frame).
    private static func requiredRect(_ params: [String: Any], key: String) throws -> CGRect {
        guard let raw = params[key] else {
            throw InputServiceError.invalid("request is missing \"params.\(key)\"")
        }
        guard let dictionary = raw as? [String: Any] else {
            throw InputServiceError.invalid("params.\(key) must be an object with x/y/width/height")
        }
        func field(_ name: String) throws -> Double {
            guard let rawValue = dictionary[name] else {
                throw InputServiceError.invalid("request is missing \"params.\(key).\(name)\"")
            }
            guard let number = rawValue as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else {
                throw InputServiceError.invalid("params.\(key).\(name) must be a number")
            }
            let value = number.doubleValue
            guard value.isFinite else {
                throw InputServiceError.invalid("params.\(key).\(name) must be a finite number")
            }
            return value
        }
        let x = try field("x")
        let y = try field("y")
        let width = try field("width")
        let height = try field("height")
        return CGRect(x: x, y: y, width: width, height: height)
    }

    private static func optionalString(_ params: [String: Any], key: String) throws -> String? {
        guard let raw = params[key] else { return nil }
        guard let string = raw as? String else {
            throw InputServiceError.invalid("params.\(key) must be a string")
        }
        return string.isEmpty ? nil : string
    }

    private static func requiredBool(_ params: [String: Any], key: String) throws -> Bool {
        guard let raw = params[key] else {
            throw InputServiceError.invalid("request is missing \"params.\(key)\"")
        }
        guard let number = raw as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else {
            throw InputServiceError.invalid("params.\(key) must be a boolean")
        }
        return number.boolValue
    }

    private static func optionalBool(_ params: [String: Any], key: String) throws -> Bool {
        guard let raw = params[key] else { return false }
        guard let number = raw as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else {
            throw InputServiceError.invalid("params.\(key) must be a boolean")
        }
        return number.boolValue
    }

    // MARK: - Logging

    private static var debugEnabled: Bool {
        ProcessInfo.processInfo.environment["TOPMOST_INPUT_DEBUG"] == "1"
    }

    /// Logs to stderr only (stdout is reserved for protocol responses).
    private static func debugLog(_ message: String) {
        guard debugEnabled else { return }
        FileHandle.standardError.write(Data(("[topmost-mac input] " + message + "\n").utf8))
    }
}
