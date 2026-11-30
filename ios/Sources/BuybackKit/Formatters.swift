import Foundation

public enum Formatters {
    /// 12345 → "NT$12,345"（不依賴 Locale，避免各裝置地區設定造成差異）
    public static func price(_ value: Int) -> String {
        let digits = String(abs(value))
        var out = ""
        for (i, ch) in digits.reversed().enumerated() {
            if i > 0 && i % 3 == 0 { out.append(",") }
            out.append(ch)
        }
        return (value < 0 ? "-" : "") + "NT$" + String(out.reversed())
    }

    /// 1024 → "1TB"、2048 → "2TB"、256 → "256GB"
    public static func storage(_ gb: Int) -> String {
        gb >= 1024 && gb % 1024 == 0 ? "\(gb / 1024)TB" : "\(gb)GB"
    }
}

public enum Validators {
    /// 台灣手機 09xxxxxxxx 或市話 0x-xxxxxxx(x)，允許空白與連字號
    public static func normalizedPhone(_ raw: String) -> String? {
        let cleaned = raw.filter { !$0.isWhitespace && $0 != "-" }
        guard cleaned.allSatisfy(\.isNumber), cleaned.first == "0" else { return nil }
        let chars = Array(cleaned)
        if chars.count == 10, chars[1] == "9" { return cleaned }
        if (9...10).contains(chars.count), ("2"..."8").contains(chars[1]) { return cleaned }
        return nil
    }

    public static func isValidName(_ name: String) -> Bool {
        let t = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return !t.isEmpty && t.count <= 50
    }
}
