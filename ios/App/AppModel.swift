import Foundation
import SwiftUI
import BuybackKit

@MainActor
final class AppModel: ObservableObject {
    enum LoadState: Equatable { case idle, loading, loaded, failed(String) }

    @Published private(set) var loadState: LoadState = .idle
    @Published var flow: QuoteFlow?
    @Published private(set) var quote: Quote?
    @Published private(set) var submitting = false
    @Published var errorMessage: String?
    @Published private(set) var history: [QuoteHistory.Entry] = []

    let api: APIClient
    private let historyStore = QuoteHistory()

    init(api: APIClient = APIClient(baseURL: AppConfig.apiBaseURL)) {
        self.api = api
        self.history = historyStore.all()
    }

    func loadCatalog() async {
        guard loadState != .loading else { return }
        loadState = .loading
        do {
            let catalog = try await api.fetchCatalog()
            flow = QuoteFlow(catalog: catalog)
            loadState = .loaded
        } catch {
            loadState = .failed(error.localizedDescription)
        }
    }

    func submitQuote() async {
        guard let req = flow?.makeRequest(), !submitting else { return }
        submitting = true
        defer { submitting = false }
        do {
            let q = try await api.createQuote(req)
            quote = q
            history = historyStore.add(q)
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func submitLead(name: String, phone: String, contactTime: String, note: String) async throws -> String {
        guard let quote else { throw APIError.network("no quote") }
        let res = try await api.createLead(LeadRequest(
            quoteId: quote.id, name: name.trimmingCharacters(in: .whitespaces), phone: phone,
            contactTime: contactTime.isEmpty ? nil : contactTime, note: note.isEmpty ? nil : note))
        return res.message
    }

    func openHistory(_ entry: QuoteHistory.Entry) async {
        do { quote = try await api.fetchQuote(id: entry.id) } catch { errorMessage = error.localizedDescription }
    }

    func startOver() {
        quote = nil
        flow?.reset()
    }

    func clearHistory() {
        historyStore.clear()
        history = []
    }
}

enum AppConfig {
    /// 於 Info.plist 設定 API_BASE_URL（Debug 指向本機、Release 指向正式站）
    static var apiBaseURL: URL {
        let raw = Bundle.main.object(forInfoDictionaryKey: "API_BASE_URL") as? String ?? "http://localhost:3000"
        return URL(string: raw) ?? URL(string: "http://localhost:3000")!
    }
}
