import Foundation

/// 估價流程狀態機（純值型別，不依賴 UI，可單元測試）
/// 流程：選機型 → 選容量 → 逐題回答 → 確認 → 送出
public struct QuoteFlow: Equatable, Sendable {
    public enum Step: Equatable, Hashable, Sendable {
        case model
        case storage
        case question(Int)
        case review
    }

    public let catalog: Catalog
    public private(set) var step: Step = .model
    public private(set) var model: PhoneModel?
    public private(set) var variant: Variant?
    public private(set) var answers: [String: Int] = [:]

    public init(catalog: Catalog) { self.catalog = catalog }

    public var questions: [Question] { catalog.questions }

    public var currentQuestion: Question? {
        if case .question(let i) = step, questions.indices.contains(i) { return questions[i] }
        return nil
    }

    /// 0...1 進度，供進度條使用
    public var progress: Double {
        let total = Double(questions.count + 2)
        switch step {
        case .model: return 0
        case .storage: return 1 / total
        case .question(let i): return Double(i + 2) / total
        case .review: return 1
        }
    }

    public var isComplete: Bool {
        variant != nil && questions.allSatisfy { answers[$0.key] != nil }
    }

    public mutating func selectModel(_ m: PhoneModel) {
        if model?.id != m.id { variant = nil }
        model = m
        // 只有一種容量時直接跳過容量選擇
        if m.variants.count == 1 {
            variant = m.variants[0]
            step = questions.isEmpty ? .review : .question(0)
        } else {
            step = .storage
        }
    }

    public mutating func selectVariant(_ v: Variant) {
        precondition(model?.variants.contains(v) == true, "容量不屬於目前機型")
        variant = v
        step = questions.isEmpty ? .review : .question(0)
    }

    /// 回答目前題目，自動前進到下一題（或確認頁）
    public mutating func answer(_ option: QuestionOption) {
        guard case .question(let i) = step, let q = currentQuestion, q.options.contains(option) else { return }
        answers[q.key] = option.id
        step = i + 1 < questions.count ? .question(i + 1) : .review
    }

    public func selectedOption(for q: Question) -> QuestionOption? {
        guard let id = answers[q.key] else { return nil }
        return q.options.first { $0.id == id }
    }

    /// 從確認頁跳回修改某題
    public mutating func edit(questionKey: String) {
        if let i = questions.firstIndex(where: { $0.key == questionKey }) { step = .question(i) }
    }

    public mutating func back() {
        switch step {
        case .model: break
        case .storage: step = .model
        case .question(0): step = (model?.variants.count ?? 0) > 1 ? .storage : .model
        case .question(let i): step = .question(i - 1)
        case .review: step = questions.isEmpty ? .storage : .question(questions.count - 1)
        }
    }

    public mutating func reset() { self = QuoteFlow(catalog: catalog) }

    public func makeRequest() -> QuoteRequest? {
        guard isComplete, let v = variant else { return nil }
        return QuoteRequest(variantId: v.id, answers: answers)
    }
}
