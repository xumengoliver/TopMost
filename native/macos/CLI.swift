import Foundation

/// Command-line entry point / dispatch for `topmost-mac`.
///
/// Contract (`docs/helper-protocol.md` §2):
/// - exactly one JSON document on stdout per invocation;
/// - exit code 0 on success, 1 on failure;
/// - failures are `{"ok":false,"error":{"code":"...","message":"..."}}`;
/// - diagnostics only on stderr.
enum TopMostCLI {
    static let helperName = "topmost-mac"
    static let version = "1.0.0"

    private static let usage = """
    usage: topmost-mac <command> [options]
      list [--exclude-pid=<pid> ...]   list on-screen windows (front-to-back z-order)
      permissions                      report accessibility / screen-recording permission
      request-screen-capture           trigger the screen-recording authorization prompt
      request-accessibility            trigger the accessibility authorization prompt
      version                          print the helper version
    """

    static func run(arguments: [String]) -> Int32 {
        let args = Array(arguments.dropFirst())
        do {
            guard let command = args.first else {
                throw HelperError.invalidParams("missing command\n" + usage)
            }
            let rest = Array(args.dropFirst())
            switch command {
            case "list":
                let excludedPIDs = try parseExcludedPIDs(rest)
                return try runList(excludedPIDs: excludedPIDs)
            case "permissions":
                try requireNoArguments(rest)
                HelperOutput.success([
                    ("accessibility", .bool(Permissions.accessibilityTrusted())),
                    ("screenRecording", .bool(Permissions.screenRecordingGranted())),
                    ("platform", .string("darwin")),
                    ("version", .string(version)),
                ])
                return 0
            case "request-screen-capture":
                try requireNoArguments(rest)
                let granted = Permissions.requestScreenCapture()
                HelperOutput.success([
                    ("granted", .bool(granted)),
                    ("screenRecording", .bool(Permissions.screenRecordingGranted())),
                    ("platform", .string("darwin")),
                    ("version", .string(version)),
                ])
                return 0
            case "request-accessibility":
                try requireNoArguments(rest)
                let granted = Permissions.requestAccessibility()
                HelperOutput.success([
                    ("granted", .bool(granted)),
                    ("accessibility", .bool(Permissions.accessibilityTrusted())),
                    ("platform", .string("darwin")),
                    ("version", .string(version)),
                ])
                return 0
            case "version":
                try requireNoArguments(rest)
                HelperOutput.success([
                    ("version", .string(version)),
                    ("platform", .string("darwin")),
                ])
                return 0
            default:
                throw HelperError.unknownCommand("unknown command '\(command)'\n" + usage)
            }
        } catch let error as HelperError {
            HelperOutput.failure(code: error.code, message: error.message)
            return 1
        } catch {
            HelperOutput.failure(code: "internal", message: "unexpected error: \(error)")
            return 1
        }
    }

    // MARK: - Commands

    private static func runList(excludedPIDs: [pid_t]) throws -> Int32 {
        let windows = try WindowEnumerator(excludedPIDs: Set(excludedPIDs)).list()
        HelperOutput.success([("windows", .array(windows.map(\.jsonValue)))])
        return 0
    }

    // MARK: - Argument parsing

    private static func requireNoArguments(_ arguments: [String]) throws {
        guard arguments.isEmpty else {
            throw HelperError.invalidParams("unexpected argument '\(arguments[0])'\n" + usage)
        }
    }

    /// Parses repeated `--exclude-pid=<pid>` / `--exclude-pid <pid>` options and
    /// merges in the `TOPMOST_APP_PID` environment variable that Electron sets.
    /// Invalid pids are a parameter error; an invalid `TOPMOST_APP_PID` is only
    /// warned about (it is not user input and must not break the list call).
    private static func parseExcludedPIDs(_ arguments: [String]) throws -> [pid_t] {
        var candidates: [pid_t] = []
        var index = 0
        while index < arguments.count {
            let argument = arguments[index]
            if argument.hasPrefix("--exclude-pid=") {
                let rawValue = String(argument.dropFirst("--exclude-pid=".count))
                candidates.append(try parsePID(rawValue, source: "--exclude-pid"))
            } else if argument == "--exclude-pid" {
                guard index + 1 < arguments.count else {
                    throw HelperError.invalidParams("--exclude-pid requires a value\n" + usage)
                }
                candidates.append(try parsePID(arguments[index + 1], source: "--exclude-pid"))
                index += 1
            } else {
                throw HelperError.invalidParams("unknown option '\(argument)'\n" + usage)
            }
            index += 1
        }

        if let rawValue = ProcessInfo.processInfo.environment["TOPMOST_APP_PID"], !rawValue.isEmpty {
            if let pid = pid_t(rawValue), pid > 0 {
                candidates.append(pid)
            } else {
                HelperOutput.warn("ignoring invalid TOPMOST_APP_PID='\(rawValue)'")
            }
        }

        var seen = Set<pid_t>()
        var unique: [pid_t] = []
        for pid in candidates where !seen.contains(pid) {
            seen.insert(pid)
            unique.append(pid)
        }
        return unique
    }

    private static func parsePID(_ rawValue: String, source: String) throws -> pid_t {
        guard let pid = pid_t(rawValue), pid > 0 else {
            throw HelperError.invalidParams("\(source) requires a positive integer, got '\(rawValue)'")
        }
        return pid
    }
}
