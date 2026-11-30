import Foundation

// MARK: - Catalog（GET /api/v1/catalog）

public struct Catalog: Codable, Equatable, Sendable {
    public let models: [PhoneModel]
    public let questions: [Question]
    public let disclaimer: String
    public let version: String?

    /// 依系列分組，維持後台設定的排序
    public var modelsBySeries: [(series: String, models: [PhoneModel])] {
        var order: [String] = []
        var groups: [String: [PhoneModel]] = [:]
        for m in models {
            if groups[m.series] == nil { order.append(m.series) }
            groups[m.series, default: []].append(m)
        }
        return order.map { ($0, groups[$0]!) }
    }

    public func searchModels(_ text: String) -> [PhoneModel] {
        let q = text.trimmingCharacters(in: .whitespaces).lowercased()
        guard !q.isEmpty else { return models }
        let tokens = q.split(separator: " ").map(String.init)
        return models.filter { m in
            let name = m.name.lowercased()
            return tokens.allSatisfy { name.contains($0) }
        }
    }
}

public struct PhoneModel: Codable, Equatable, Hashable, Identifiable, Sendable {
    public let id: Int
    public let name: String
    public let series: String
    public let releaseYear: Int
    public let variants: [Variant]

    /// 該機型最高收購價（列表顯示「最高 NT$xx,xxx」）
    public var maxPrice: Int { variants.map(\.maxPrice).max() ?? 0 }
}

public struct Variant: Codable, Equatable, Hashable, Identifiable, Sendable {
    public let id: Int
    public let storageGb: Int
    public let maxPrice: Int

    public var storageLabel: String { Formatters.storage(storageGb) }
}

public struct Question: Codable, Equatable, Hashable, Identifiable, Sendable {
    public let key: String
    public let title: String
    public let help: String?
    public let options: [QuestionOption]
    public var id: String { key }
}

public struct QuestionOption: Codable, Equatable, Hashable, Identifiable, Sendable {
    public let id: Int
    public let label: String
}

// MARK: - Quote（POST /api/v1/quotes）

public struct QuoteRequest: Codable, Equatable, Sendable {
    public let variantId: Int
    public let answers: [String: Int]
    public let platform: String

    public init(variantId: Int, answers: [String: Int], platform: String = "ios") {
        self.variantId = variantId
        self.answers = answers
        self.platform = platform
    }
}

public struct Quote: Codable, Equatable, Identifiable, Sendable {
    public let id: String
    public let modelName: String
    public let storageGb: Int
    public let accepted: Bool
    public let reasons: [String]
    public let priceLow: Int
    public let priceHigh: Int
    public let answers: [AnswerSummary]
    public let disclaimer: String
    public let createdAt: String?

    public var priceRangeText: String {
        priceLow == priceHigh ? Formatters.price(priceHigh) : "\(Formatters.price(priceLow)) ~ \(Formatters.price(priceHigh))"
    }
    public var title: String { "\(modelName) \(Formatters.storage(storageGb))" }
}

public struct AnswerSummary: Codable, Equatable, Hashable, Sendable {
    public let question: String
    public let title: String
    public let label: String
    public let deducted: Bool
}

// MARK: - Lead（POST /api/v1/leads）

public struct LeadRequest: Codable, Equatable, Sendable {
    public let quoteId: String
    public let name: String
    public let phone: String
    public let contactTime: String?
    public let note: String?

    public init(quoteId: String, name: String, phone: String, contactTime: String? = nil, note: String? = nil) {
        self.quoteId = quoteId
        self.name = name
        self.phone = phone
        self.contactTime = contactTime
        self.note = note
    }
}

public struct LeadResponse: Codable, Equatable, Sendable {
    public let id: Int
    public let message: String
}

// MARK: - Errors

struct APIErrorEnvelope: Decodable {
    struct Body: Decodable {
        let code: String
        let message: String
        let fields: [String: String]?
    }
    let error: Body
}
