import Foundation

/// 本機估價紀錄（不需登入；只存最近 20 筆摘要）
// UserDefaults 本身為執行緒安全（Apple 文件），故標記 @unchecked Sendable
public struct QuoteHistory: @unchecked Sendable {
    public struct Entry: Codable, Equatable, Identifiable, Sendable {
        public let id: String
        public let title: String
        public let priceText: String
        public let accepted: Bool
        public let date: Date
    }

    public static let maxEntries = 20
    private let defaults: UserDefaults
    private let key: String

    public init(defaults: UserDefaults = .standard, key: String = "quote_history_v1") {
        self.defaults = defaults
        self.key = key
    }

    public func all() -> [Entry] {
        guard let data = defaults.data(forKey: key) else { return [] }
        return (try? JSONDecoder().decode([Entry].self, from: data)) ?? []
    }

    @discardableResult
    public func add(_ quote: Quote, date: Date = Date()) -> [Entry] {
        let entry = Entry(id: quote.id, title: quote.title, priceText: quote.accepted ? quote.priceRangeText : "無法收購", accepted: quote.accepted, date: date)
        var list = all().filter { $0.id != quote.id }
        list.insert(entry, at: 0)
        list = Array(list.prefix(Self.maxEntries))
        if let data = try? JSONEncoder().encode(list) { defaults.set(data, forKey: key) }
        return list
    }

    public func clear() { defaults.removeObject(forKey: key) }
}
