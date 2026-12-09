import Foundation

// Top-level entry point. All real work lives in CLI.swift so this file stays a
// one-liner; `main.swift` is the only file where top-level code is allowed when
// compiling multiple Swift files with `swiftc`.
exit(TopMostCLI.run(arguments: CommandLine.arguments))
