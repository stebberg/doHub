import Foundation
import Security

/// The foapps sign-in, shared by the app and its extensions.
///
/// Signing in happens in the app's web view on foapps.com, which sets the `fo_session` cookie for the whole
/// domain. The app copies that cookie's value into the shared keychain, so the extensions (and native calls)
/// can call this hub's API as the same person. The same file is used in every foapps iPhone app; the hub's
/// address and the keychain group come from Info.plist (FoappsHubURL, FoappsKeychainGroup).
final class Session: @unchecked Sendable {
    static let shared = Session()
    static let cookieName = "fo_session"
    static let hub: URL = {
        let s = Bundle.main.object(forInfoDictionaryKey: "FoappsHubURL") as? String ?? ""
        return URL(string: s) ?? URL(string: "https://foapps.com")!
    }()

    private let group = Bundle.main.object(forInfoDictionaryKey: "FoappsKeychainGroup") as? String
    private let lock = NSLock()
    /// Unsigned builds (the simulator) can't use the shared group: then the app's own keychain is used.
    private var useGroup = true
    private var cached: String??

    // MARK: keychain

    private func query(_ account: String) -> [String: Any] {
        var q: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: "com.foapps.session",
            kSecAttrAccount as String: account,
        ]
        if useGroup, let group, !group.hasPrefix("$(") { q[kSecAttrAccessGroup as String] = group }
        return q
    }

    private func read(_ account: String) -> String? {
        var q = query(account)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        let status = SecItemCopyMatching(q as CFDictionary, &out)
        if status == errSecMissingEntitlement && useGroup { useGroup = false; return read(account) }
        guard status == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    private func write(_ account: String, _ value: String?) {
        SecItemDelete(query(account) as CFDictionary)
        guard let value else { return }
        var q = query(account)
        q[kSecValueData as String] = Data(value.utf8)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        if SecItemAdd(q as CFDictionary, nil) == errSecMissingEntitlement && useGroup {
            useGroup = false
            write(account, value)
        }
    }

    /// The `fo_session` value, or nil when signed out.
    var token: String? {
        lock.lock(); defer { lock.unlock() }
        if let cached { return cached }
        let t = read("session")
        cached = .some(t)
        return t
    }

    /// Posted (on the caller's thread) when the person signed in or out; userInfo["old"] is the previous token.
    static let changed = Notification.Name("FoappsSessionChanged")

    /// From the web view's cookies (nil = signed out). Only writes when it changed.
    func setToken(_ value: String?) {
        lock.lock()
        let now = cached ?? read("session")
        guard now != value else { cached = .some(value); lock.unlock(); return }
        write("session", value)
        cached = .some(value)
        lock.unlock()
        NotificationCenter.default.post(name: Session.changed, object: nil, userInfo: now.map { ["old": $0] })
    }

    // MARK: API

    enum Failure: LocalizedError {
        case signedOut, noAccess, offline, server(String)
        var errorDescription: String? {
            switch self {
            case .signedOut: return "Open the app and sign in first."
            case .noAccess: return "Your foapps account may not use this app."
            case .offline: return "Couldn't reach the server. Check the connection and try again."
            case .server(let s): return s
            }
        }
    }

    /// Calls the hub's API (path below /api/) as the signed-in person, with a JSON body if given.
    func call(_ path: String, method: String = "GET", json: Any? = nil, timeout: TimeInterval = 30) async throws -> Data {
        guard let token else { throw Failure.signedOut }
        var req = URLRequest(url: Session.hub.appendingPathComponent("api").appendingPathComponent(path), timeoutInterval: timeout)
        req.httpMethod = method
        req.setValue("\(Session.cookieName)=\(token)", forHTTPHeaderField: "Cookie")
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        req.httpShouldHandleCookies = false
        if let json {
            req.httpBody = try JSONSerialization.data(withJSONObject: json)
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let data: Data, resp: URLResponse
        do { (data, resp) = try await URLSession.shared.data(for: req) } catch { throw Failure.offline }
        let status = (resp as? HTTPURLResponse)?.statusCode ?? 0
        if status == 401 { throw Failure.signedOut }
        if status == 403 { throw Failure.noAccess }
        guard (200..<300).contains(status) else {
            let code = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String
            throw Failure.server(code.map { "The server said: \($0.replacingOccurrences(of: "_", with: " "))" } ?? "The server answered \(status).")
        }
        return data
    }

    func call<T: Decodable>(_ type: T.Type, _ path: String, method: String = "GET", json: Any? = nil, timeout: TimeInterval = 30) async throws -> T {
        try JSONDecoder().decode(T.self, from: await call(path, method: method, json: json, timeout: timeout))
    }
}
