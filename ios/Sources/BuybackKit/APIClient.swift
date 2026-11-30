import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public enum APIError: Error, Equatable, LocalizedError {
    case network(String)
    case server(status: Int, code: String, message: String, fields: [String: String])
    case decoding(String)

    public var errorDescription: String? {
        switch self {
        case .network: return "無法連線，請確認網路後再試一次"
        case .server(_, _, let message, _): return message
        case .decoding: return "資料格式錯誤，請更新 App 後再試"
        }
    }

    public var fieldErrors: [String: String] {
        if case .server(_, _, _, let fields) = self { return fields }
        return [:]
    }
}

/// 抽象傳輸層：正式環境用 URLSession，測試注入假資料
public protocol HTTPTransport: Sendable {
    func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse)
}

public struct URLSessionTransport: HTTPTransport {
    let session: URLSession
    public init(session: URLSession = .shared) { self.session = session }

    public func send(_ request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        try await withCheckedThrowingContinuation { cont in
            session.dataTask(with: request) { data, response, error in
                if let error { return cont.resume(throwing: APIError.network(error.localizedDescription)) }
                guard let http = response as? HTTPURLResponse else { return cont.resume(throwing: APIError.network("no response")) }
                cont.resume(returning: (data ?? Data(), http))
            }.resume()
        }
    }
}

public final class APIClient: Sendable {
    public let baseURL: URL
    let transport: HTTPTransport

    public init(baseURL: URL, transport: HTTPTransport = URLSessionTransport()) {
        self.baseURL = baseURL
        self.transport = transport
    }

    static let decoder: JSONDecoder = {
        let d = JSONDecoder()
        d.keyDecodingStrategy = .convertFromSnakeCase
        return d
    }()
    static let encoder: JSONEncoder = {
        let e = JSONEncoder()
        e.keyEncodingStrategy = .convertToSnakeCase
        e.outputFormatting = [.sortedKeys]
        return e
    }()

    public func fetchCatalog() async throws -> Catalog {
        try await request("GET", "api/v1/catalog")
    }

    public func createQuote(_ body: QuoteRequest) async throws -> Quote {
        try await request("POST", "api/v1/quotes", body: body)
    }

    public func fetchQuote(id: String) async throws -> Quote {
        try await request("GET", "api/v1/quotes/\(id)")
    }

    public func createLead(_ body: LeadRequest) async throws -> LeadResponse {
        try await request("POST", "api/v1/leads", body: body)
    }

    func makeRequest(_ method: String, _ path: String, body: (some Encodable)?) throws -> URLRequest {
        var req = URLRequest(url: baseURL.appendingPathComponent(path))
        req.httpMethod = method
        req.timeoutInterval = 15
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try Self.encoder.encode(body)
        }
        return req
    }

    private func request<T: Decodable>(_ method: String, _ path: String) async throws -> T {
        try await request(method, path, body: Optional<String>.none)
    }

    private func request<T: Decodable>(_ method: String, _ path: String, body: (some Encodable)?) async throws -> T {
        let req = try makeRequest(method, path, body: body)
        let (data, http): (Data, HTTPURLResponse)
        do {
            (data, http) = try await transport.send(req)
        } catch let e as APIError {
            throw e
        } catch {
            throw APIError.network(error.localizedDescription)
        }
        guard (200..<300).contains(http.statusCode) else {
            if let env = try? Self.decoder.decode(APIErrorEnvelope.self, from: data) {
                throw APIError.server(status: http.statusCode, code: env.error.code, message: env.error.message, fields: env.error.fields ?? [:])
            }
            throw APIError.server(status: http.statusCode, code: "HTTP_\(http.statusCode)", message: "伺服器暫時無法回應（\(http.statusCode)）", fields: [:])
        }
        do {
            return try Self.decoder.decode(T.self, from: data)
        } catch {
            throw APIError.decoding(String(describing: error))
        }
    }
}
