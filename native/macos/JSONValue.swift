import Foundation

/// A minimal ordered JSON tree.
///
/// Foundation's `JSONSerialization` gives no key-order guarantee and can emit
/// multiple lines. The helper protocol (`docs/helper-protocol.md` §2) requires a
/// single-line JSON document with a stable field order, so the helper encodes
/// JSON itself. Values are limited to what the protocol needs; every string is
/// escaped defensively (window titles can contain anything).
enum JSONValue {
    case object([(String, JSONValue)])
    case array([JSONValue])
    case string(String)
    case int(Int)
    case number(Double)
    case bool(Bool)
    case null

    var encoded: String {
        switch self {
        case .object(let fields):
            let body = fields
                .map { Self.encodeString($0.0) + ":" + $0.1.encoded }
                .joined(separator: ",")
            return "{" + body + "}"
        case .array(let items):
            return "[" + items.map(\.encoded).joined(separator: ",") + "]"
        case .string(let value):
            return Self.encodeString(value)
        case .int(let value):
            return String(value)
        case .number(let value):
            return Self.encodeNumber(value)
        case .bool(let value):
            return value ? "true" : "false"
        case .null:
            return "null"
        }
    }

    /// Encodes integral doubles (window bounds usually are) as integers so the
    /// JSON matches the protocol examples: `"x":52` instead of `"x":52.0`.
    private static func encodeNumber(_ value: Double) -> String {
        guard value.isFinite else { return "0" }
        if value == value.rounded(), abs(value) < 9_007_199_254_740_992 {
            return String(Int64(value))
        }
        return String(value)
    }

    private static func encodeString(_ string: String) -> String {
        var result = "\""
        result.reserveCapacity(string.utf8.count + 2)
        for scalar in string.unicodeScalars {
            switch scalar.value {
            case 0x22:
                result += "\\\""
            case 0x5C:
                result += "\\\\"
            case 0x08:
                result += "\\b"
            case 0x0C:
                result += "\\f"
            case 0x0A:
                result += "\\n"
            case 0x0D:
                result += "\\r"
            case 0x09:
                result += "\\t"
            case 0x2028:
                result += "\\u2028"
            case 0x2029:
                result += "\\u2029"
            case 0x00...0x1F:
                result += String(format: "\\u%04x", scalar.value)
            default:
                result.unicodeScalars.append(scalar)
            }
        }
        result += "\""
        return result
    }
}
