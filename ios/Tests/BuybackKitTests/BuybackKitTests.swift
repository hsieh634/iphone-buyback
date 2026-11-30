import XCTest
@testable import BuybackKit
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

func fixture(_ name: String) throws -> Data {
    let url = try XCTUnwrap(Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "Fixtures"))
    return try Data(contentsOf: url)
}

func loadCatalog() throws -> Catalog {
    try APIClient.decoder.decode(Catalog.self, from: fixture("catalog"))
}

// MARK: - 解碼（與後端真實回應的契約）

final class DecodingTests: XCTestCase {
    func testCatalogDecodes() throws {
        let c = try loadCatalog()
        XCTAssertGreaterThan(c.models.count, 20)
        XCTAssertEqual(c.questions.count, 8)
        XCTAssertEqual(c.questions.first?.key, "power")
        XCTAssertNotNil(c.version)
        let pm = try XCTUnwrap(c.models.first { $0.name == "iPhone 17 Pro Max" })
        XCTAssertEqual(pm.releaseYear, 2025)
        XCTAssertEqual(pm.variants.map(\.storageLabel), ["256GB", "512GB", "1TB", "2TB"])
        XCTAssertEqual(pm.maxPrice, 52000)
    }

    func testGroupingAndSearch() throws {
        let c = try loadCatalog()
        let groups = c.modelsBySeries
        XCTAssertEqual(groups.first?.series, "iPhone 17")
        XCTAssertEqual(groups.map(\.models.count).reduce(0, +), c.models.count)
        XCTAssertEqual(c.searchModels("15 pro").map(\.name), ["iPhone 15 Pro Max", "iPhone 15 Pro"])
        XCTAssertEqual(c.searchModels("  ").count, c.models.count)
        XCTAssertTrue(c.searchModels("galaxy").isEmpty)
    }

    func testQuoteDecodes() throws {
        let q = try APIClient.decoder.decode(Quote.self, from: fixture("quote"))
        XCTAssertTrue(q.accepted)
        XCTAssertEqual(q.title, "iPhone 13 128GB")
        XCTAssertEqual(q.priceRangeText, "NT$5,900 ~ NT$6,300")
        XCTAssertEqual(q.answers.filter(\.deducted).map(\.question), ["screen"])
    }

    func testRequestEncodesSnakeCase() throws {
        let data = try APIClient.encoder.encode(QuoteRequest(variantId: 7, answers: ["power": 1]))
        XCTAssertEqual(String(decoding: data, as: UTF8.self), #"{"answers":{"power":1},"platform":"ios","variant_id":7}"#)
        let lead = try APIClient.encoder.encode(LeadRequest(quoteId: "q", name: "A", phone: "0912345678", contactTime: "晚上"))
        let s = String(decoding: lead, as: UTF8.self)
        XCTAssertTrue(s.contains(#""quote_id":"q""#) && s.contains(#""contact_time""#))
    }
}

// MARK: - 格式化 / 驗證

final class FormatterTests: XCTestCase {
    func testPrice() {
        XCTAssertEqual(Formatters.price(0), "NT$0")
        XCTAssertEqual(Formatters.price(300), "NT$300")
        XCTAssertEqual(Formatters.price(7600), "NT$7,600")
        XCTAssertEqual(Formatters.price(1234567), "NT$1,234,567")
        XCTAssertEqual(Formatters.price(-500), "-NT$500")
    }

    func testStorage() {
        XCTAssertEqual(Formatters.storage(64), "64GB")
        XCTAssertEqual(Formatters.storage(1024), "1TB")
        XCTAssertEqual(Formatters.storage(2048), "2TB")
    }

    func testPhone() {
        XCTAssertEqual(Validators.normalizedPhone("0912-345-678"), "0912345678")
        XCTAssertEqual(Validators.normalizedPhone("0912 345 678"), "0912345678")
        XCTAssertEqual(Validators.normalizedPhone("02-2345-6789"), "0223456789")
        XCTAssertNil(Validators.normalizedPhone("12345"))
        XCTAssertNil(Validators.normalizedPhone("0912abc678"))
        XCTAssertNil(Validators.normalizedPhone("091234567"))
        XCTAssertTrue(Validators.isValidName("王小明"))
        XCTAssertFalse(Validators.isValidName("   "))
    }
}

// MARK: - 估價流程狀態機

final class QuoteFlowTests: XCTestCase {
    func testHappyPath() throws {
        let c = try loadCatalog()
        var f = QuoteFlow(catalog: c)
        XCTAssertEqual(f.step, .model)
        XCTAssertEqual(f.progress, 0)
        XCTAssertNil(f.makeRequest())

        let m = try XCTUnwrap(c.models.first { $0.name == "iPhone 15 Pro" })
        f.selectModel(m)
        XCTAssertEqual(f.step, .storage)
        f.selectVariant(m.variants[1])
        XCTAssertEqual(f.step, .question(0))
        XCTAssertEqual(f.currentQuestion?.key, "power")

        for q in c.questions { f.answer(q.options[0]) }
        XCTAssertEqual(f.step, .review)
        XCTAssertEqual(f.progress, 1)
        XCTAssertTrue(f.isComplete)
        let req = try XCTUnwrap(f.makeRequest())
        XCTAssertEqual(req.variantId, m.variants[1].id)
        XCTAssertEqual(req.answers.count, c.questions.count)
    }

    func testBackNavigationAndEdit() throws {
        let c = try loadCatalog()
        var f = QuoteFlow(catalog: c)
        let m = c.models[0]
        f.selectModel(m)
        f.selectVariant(m.variants[0])
        f.answer(c.questions[0].options[0])
        XCTAssertEqual(f.step, .question(1))
        f.back(); XCTAssertEqual(f.step, .question(0))
        f.back(); XCTAssertEqual(f.step, .storage)
        f.back(); XCTAssertEqual(f.step, .model)
        f.back(); XCTAssertEqual(f.step, .model)

        // 答案保留：回到第一題、再前進
        f.selectModel(m)
        XCTAssertEqual(f.step, .storage)
        XCTAssertNotNil(f.variant, "同機型重選不清空容量")
        f.selectVariant(m.variants[0])
        for q in c.questions { f.answer(q.options[0]) }
        let screen = c.questions.first { $0.key == "screen" }!
        f.edit(questionKey: "screen")
        XCTAssertEqual(f.currentQuestion?.key, "screen")
        f.answer(screen.options[3])
        XCTAssertEqual(f.selectedOption(for: screen), screen.options[3])
        f.back(); f.back()
        XCTAssertEqual(f.step, .question(1))
        f.reset()
        XCTAssertEqual(f.step, .model)
        XCTAssertTrue(f.answers.isEmpty)
    }

    func testChangingModelClearsVariant() throws {
        let c = try loadCatalog()
        var f = QuoteFlow(catalog: c)
        f.selectModel(c.models[0]); f.selectVariant(c.models[0].variants[0])
        f.back(); f.back()
        f.selectModel(c.models[1])
        XCTAssertNil(f.variant)
        XCTAssertFalse(f.isComplete)
    }

    func testSingleVariantSkipsStorage() {
        let one = PhoneModel(id: 1, name: "X", series: "S", releaseYear: 2024, variants: [Variant(id: 9, storageGb: 128, maxPrice: 1000)])
        let q = Question(key: "k", title: "t", help: nil, options: [QuestionOption(id: 1, label: "a")])
        var f = QuoteFlow(catalog: Catalog(models: [one], questions: [q], disclaimer: "", version: nil))
        f.selectModel(one)
        XCTAssertEqual(f.step, .question(0))
        XCTAssertEqual(f.variant?.id, 9)
        f.back()
        XCTAssertEqual(f.step, .model)
    }

    func testIgnoresOptionFromOtherQuestion() throws {
        let c = try loadCatalog()
        var f = QuoteFlow(catalog: c)
        f.selectModel(c.models[0]); f.selectVariant(c.models[0].variants[0])
        f.answer(c.questions[3].options[0]) // 非目前題目的選項
        XCTAssertEqual(f.step, .question(0))
        XCTAssertTrue(f.answers.isEmpty)
    }
}

// MARK: - API Client（假傳輸層）

struct MockTransport: HTTPTransport {
    let handler: @Sendable (URLRequest) throws -> (Int, Data)
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        let (status, data) = try handler(request)
        return (data, HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!)
    }
}

final class APIClientTests: XCTestCase {
    let base = URL(string: "https://api.example.com")!

    func testFetchCatalogBuildsRequest() async throws {
        let data = try fixture("catalog")
        let client = APIClient(baseURL: base, transport: MockTransport { req in
            XCTAssertEqual(req.url?.absoluteString, "https://api.example.com/api/v1/catalog")
            XCTAssertEqual(req.httpMethod, "GET")
            return (200, data)
        })
        let c = try await client.fetchCatalog()
        XCTAssertEqual(c.questions.count, 8)
    }

    func testCreateQuoteSendsJSON() async throws {
        let data = try fixture("quote")
        let client = APIClient(baseURL: base, transport: MockTransport { req in
            XCTAssertEqual(req.httpMethod, "POST")
            XCTAssertEqual(req.value(forHTTPHeaderField: "Content-Type"), "application/json")
            let body = try JSONSerialization.jsonObject(with: req.httpBody ?? Data()) as? [String: Any]
            XCTAssertEqual(body?["variant_id"] as? Int, 3)
            return (201, data)
        })
        let q = try await client.createQuote(QuoteRequest(variantId: 3, answers: ["power": 1]))
        XCTAssertEqual(q.modelName, "iPhone 13")
    }

    func testValidationErrorMapsFields() async throws {
        let data = try fixture("lead-error")
        let client = APIClient(baseURL: base, transport: MockTransport { _ in (422, data) })
        do {
            _ = try await client.createLead(LeadRequest(quoteId: "x", name: "", phone: "1"))
            XCTFail("應拋出錯誤")
        } catch let e as APIError {
            XCTAssertEqual(e.errorDescription, "請填寫姓名")
            XCTAssertEqual(e.fieldErrors["phone"], "電話格式不正確")
        }
    }

    func testNonJSONErrorAndNetworkError() async throws {
        let c1 = APIClient(baseURL: base, transport: MockTransport { _ in (502, Data("<html>".utf8)) })
        do { _ = try await c1.fetchCatalog(); XCTFail() } catch let e as APIError {
            if case .server(let status, let code, _, _) = e { XCTAssertEqual(status, 502); XCTAssertEqual(code, "HTTP_502") } else { XCTFail("\(e)") }
        }
        struct Boom: Error {}
        let c2 = APIClient(baseURL: base, transport: MockTransport { _ in throw Boom() })
        do { _ = try await c2.fetchCatalog(); XCTFail() } catch let e as APIError {
            XCTAssertEqual(e.errorDescription, "無法連線，請確認網路後再試一次")
        }
        let c3 = APIClient(baseURL: base, transport: MockTransport { _ in (200, Data("{}".utf8)) })
        do { _ = try await c3.fetchCatalog(); XCTFail() } catch let e as APIError {
            if case .decoding = e {} else { XCTFail("\(e)") }
        }
    }
}

// MARK: - 本機紀錄

final class HistoryTests: XCTestCase {
    func testAddDedupAndCap() throws {
        let suite = "test-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        let h = QuoteHistory(defaults: defaults)
        let q = try APIClient.decoder.decode(Quote.self, from: fixture("quote"))
        h.add(q)
        h.add(q)
        XCTAssertEqual(h.all().count, 1)
        XCTAssertEqual(h.all()[0].priceText, "NT$5,900 ~ NT$6,300")
        for i in 0..<30 {
            let qi = Quote(id: "id\(i)", modelName: "M", storageGb: 64, accepted: false, reasons: ["x"], priceLow: 0, priceHigh: 0, answers: [], disclaimer: "", createdAt: nil)
            h.add(qi)
        }
        XCTAssertEqual(h.all().count, QuoteHistory.maxEntries)
        XCTAssertEqual(h.all()[0].id, "id29")
        XCTAssertEqual(h.all()[0].priceText, "無法收購")
        h.clear()
        XCTAssertTrue(h.all().isEmpty)
        defaults.removePersistentDomain(forName: suite)
    }
}

// MARK: - 契約測試：對真實後端（設定 BUYBACK_API_URL 時才執行）

final class LiveContractTests: XCTestCase {
    func testFullFlowAgainstRealBackend() async throws {
        guard let raw = ProcessInfo.processInfo.environment["BUYBACK_API_URL"], let url = URL(string: raw) else {
            throw XCTSkip("未設定 BUYBACK_API_URL")
        }
        let api = APIClient(baseURL: url)
        let catalog = try await api.fetchCatalog()
        var flow = QuoteFlow(catalog: catalog)
        let model = try XCTUnwrap(catalog.models.first { $0.name == "iPhone 14 Pro" })
        flow.selectModel(model)
        let v = try XCTUnwrap(model.variants.first { $0.storageGb == 256 })
        flow.selectVariant(v)
        for q in catalog.questions { flow.answer(q.options[0]) }

        let quote = try await api.createQuote(try XCTUnwrap(flow.makeRequest()))
        XCTAssertTrue(quote.accepted)
        XCTAssertEqual(quote.priceHigh, v.maxPrice, "完美機估價 = 收購上限")
        XCTAssertEqual(quote.title, "iPhone 14 Pro 256GB")

        let again = try await api.fetchQuote(id: quote.id)
        XCTAssertEqual(again.priceHigh, quote.priceHigh)
        XCTAssertNotNil(again.createdAt)

        let lead = try await api.createLead(LeadRequest(quoteId: quote.id, name: "iOS 測試", phone: "0912-000-111", contactTime: "平日"))
        XCTAssertGreaterThan(lead.id, 0)

        do {
            _ = try await api.createLead(LeadRequest(quoteId: quote.id, name: "", phone: "abc"))
            XCTFail("應驗證失敗")
        } catch let e as APIError {
            XCTAssertNotNil(e.fieldErrors["phone"])
        }

        // iCloud 未登出 → 不收購
        flow.edit(questionKey: "icloud")
        flow.answer(catalog.questions.first { $0.key == "icloud" }!.options[1])
        let rejected = try await api.createQuote(try XCTUnwrap(flow.makeRequest()))
        XCTAssertFalse(rejected.accepted)
        XCTAssertFalse(rejected.reasons.isEmpty)
    }
}
