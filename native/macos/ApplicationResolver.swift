import AppKit

/// App metadata used to describe a window owner.
struct RunningApplicationInfo {
    let localizedName: String
    let bundleIdentifier: String
    let executableName: String
}

/// Maps window-owner pids to display names / bundle ids / executable names via
/// `NSWorkspace.runningApplications` (protocol §2).
///
/// The snapshot is taken once per invocation: `list` is a one-shot CLI, so a
/// stale-by-milliseconds map is irrelevant and this keeps enumeration cheap.
struct ApplicationResolver {
    private let applicationsByPID: [pid_t: RunningApplicationInfo]

    init() {
        var map: [pid_t: RunningApplicationInfo] = [:]
        for application in NSWorkspace.shared.runningApplications {
            let pid = application.processIdentifier
            guard pid > 0 else { continue }
            map[pid] = RunningApplicationInfo(
                localizedName: application.localizedName ?? "",
                bundleIdentifier: application.bundleIdentifier ?? "",
                executableName: application.executableURL?.lastPathComponent ?? ""
            )
        }
        applicationsByPID = map
    }

    func info(for pid: pid_t) -> RunningApplicationInfo? {
        applicationsByPID[pid]
    }
}
