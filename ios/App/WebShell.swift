import SwiftUI
import WebKit
import SafariServices
import QuickLook

/// The hub's web app in a web view. The same file is used in every foapps iPhone app.
///
/// - Pages on foapps.com and its subdomains open here (signing in on foapps.com included); other sites open
///   in a Safari sheet, and mailto:/tel: links in their apps.
/// - The `fo_session` cookie is copied to the shared keychain (Session), so the extensions are signed in too.
/// - Files the page downloads (or links below /api/) are shown with Quick Look, with its share button.
/// - alert/confirm/prompt from the page are shown as iOS alerts.
struct WebShell: UIViewControllerRepresentable {
    let controller: WebController
    func makeUIViewController(context: Context) -> WebController { controller }
    func updateUIViewController(_ controller: WebController, context: Context) {}
}

@MainActor
final class WebController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate,
                           WKHTTPCookieStoreObserver, QLPreviewControllerDataSource {
    let home: URL
    private let appTag: String
    private var webView: WKWebView!
    private var pending: URL?
    private var downloads: [ObjectIdentifier: URL] = [:]
    private var previewURL: URL?
    private let offline = UIStackView()
    private let offlineLabel = UILabel()

    private let setUp: ((WKWebViewConfiguration) -> Void)?

    /// `appTag` goes in the user agent ("foappsApp/<tag>"), so the page can tell it runs in the app.
    /// `setUp` adds what only this app offers the page (e.g. message handlers) before the web view is made.
    init(home: URL, appTag: String, setUp: ((WKWebViewConfiguration) -> Void)? = nil) {
        self.home = home
        self.appTag = appTag
        self.setUp = setUp
        super.init(nibName: nil, bundle: nil)
    }
    required init?(coder: NSCoder) { fatalError("not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.applicationNameForUserAgent = "Mobile/15E148 foappsApp/\(appTag)"
        config.allowsInlineMediaPlayback = true
        setUp?(config)
        webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = true
        webView.isOpaque = false
        webView.backgroundColor = .systemBackground
        #if DEBUG
        webView.isInspectable = true
        #endif
        view.backgroundColor = .systemBackground
        webView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(webView)
        NSLayoutConstraint.activate([
            webView.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            webView.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
        buildOfflineView()
        config.websiteDataStore.httpCookieStore.add(self)
        copySessionCookie()
        webView.load(URLRequest(url: pending ?? home))
        pending = nil
    }

    /// Opens a page of the hub (from a notification or the share extension). When the web app is already open
    /// on that host, it moves there itself (no reload, so nothing typed is lost).
    func open(_ url: URL) {
        guard isViewLoaded, webView != nil else { pending = url; return }
        if let current = webView.url, current.host == url.host, !webView.isLoading {
            var path = url.path
            if let q = url.query { path += "?" + q }
            let js = "history.pushState({}, '', \(Self.jsString(path))); dispatchEvent(new PopStateEvent('popstate'));"
            webView.evaluateJavaScript(js) { [weak self] _, error in if error != nil { self?.webView.load(URLRequest(url: url)) } }
        } else {
            webView.load(URLRequest(url: url))
        }
    }

    private static func jsString(_ s: String) -> String {
        let data = (try? JSONSerialization.data(withJSONObject: [s])) ?? Data("[\"/\"]".utf8)
        return String(String(data: data, encoding: .utf8)!.dropFirst().dropLast())
    }

    /// Runs a bit of script in the page (e.g. to open a draft without reloading).
    func run(_ script: String) {
        guard isViewLoaded, webView != nil else { return }
        webView.evaluateJavaScript(script, completionHandler: nil)
    }

    // MARK: sign-in cookie

    nonisolated func cookiesDidChange(in cookieStore: WKHTTPCookieStore) {
        Task { @MainActor in self.copySessionCookie() }
    }

    private func copySessionCookie() {
        WKWebsiteDataStore.default().httpCookieStore.getAllCookies { cookies in
            let c = cookies.first { $0.name == Session.cookieName && $0.domain.hasSuffix("foapps.com") }
            let live = c.flatMap { cookie in (cookie.expiresDate.map { $0 > Date() } ?? true) ? cookie.value : nil }
            Session.shared.setToken(live)
        }
    }

    // MARK: where links open

    static func isOurs(_ url: URL) -> Bool {
        guard let h = url.host?.lowercased() else { return false }
        return h == "foapps.com" || h.hasSuffix(".foapps.com")
    }
    private static func isApi(_ url: URL) -> Bool { isOurs(url) && url.path.hasPrefix("/api/") }

    private func openOutside(_ url: URL) {
        let scheme = url.scheme?.lowercased()
        if scheme == "http" || scheme == "https" {
            let safari = SFSafariViewController(url: url)
            present(safari, animated: true)
        } else {
            UIApplication.shared.open(url)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let url = action.request.url else { return .cancel }
        if action.shouldPerformDownload { return .download }
        let scheme = url.scheme?.lowercased() ?? ""
        if ["about", "blob", "data", "javascript"].contains(scheme) { return .allow }
        guard scheme == "http" || scheme == "https" else { openOutside(url); return .cancel }
        let mainFrame = action.targetFrame?.isMainFrame ?? true
        if !mainFrame {
            // Frames inside the page (a mail's body): load, but a tapped link to another site opens outside.
            if action.navigationType == .linkActivated && !Self.isOurs(url) { openOutside(url); return .cancel }
            return .allow
        }
        if Self.isApi(url) { return .download } // files, not pages: don't replace the app with them
        if Self.isOurs(url) { return .allow }
        openOutside(url)
        return .cancel
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        if let http = response.response as? HTTPURLResponse,
           let cd = http.value(forHTTPHeaderField: "Content-Disposition"), cd.lowercased().hasPrefix("attachment") {
            return .download
        }
        return response.canShowMIMEType ? .allow : .download
    }

    /// target=_blank and window.open: files are downloaded, the hub's pages open here, other sites outside.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        guard let url = action.request.url else { return nil }
        if Self.isApi(url) {
            webView.startDownload(using: action.request) { [weak self] d in d.delegate = self }
        } else if Self.isOurs(url) {
            webView.load(action.request)
        } else if url.scheme == "blob" || url.scheme == "data" {
            webView.startDownload(using: action.request) { [weak self] d in d.delegate = self }
        } else {
            openOutside(url)
        }
        return nil
    }

    // MARK: loading and offline

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) { offline.isHidden = true }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        copySessionCookie()
        matchPageBackground()
    }

    /// The strips above and below the page (status bar, home indicator) take the page's background colour.
    private func matchPageBackground() {
        let js = "(() => { const c = getComputedStyle(document.body).backgroundColor; return c === 'rgba(0, 0, 0, 0)' ? getComputedStyle(document.documentElement).backgroundColor : c })()"
        webView.evaluateJavaScript(js) { [weak self] value, _ in
            guard let self, let s = value as? String, let color = Self.color(css: s) else { return }
            self.view.backgroundColor = color
            self.webView.backgroundColor = color
        }
    }

    /// "rgb(247, 247, 247)" / "rgba(…, 1)" → a colour; transparent → nil.
    private static func color(css: String) -> UIColor? {
        let parts = css.components(separatedBy: CharacterSet(charactersIn: "0123456789.").inverted)
            .filter { !$0.isEmpty }.compactMap(Double.init)
        guard parts.count >= 3 else { return nil }
        if parts.count >= 4, parts[3] == 0 { return nil }
        return UIColor(red: parts[0] / 255, green: parts[1] / 255, blue: parts[2] / 255, alpha: 1)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        showOfflineIfNeeded(error)
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        showOfflineIfNeeded(error)
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    private func showOfflineIfNeeded(_ error: Error) {
        let e = error as NSError
        guard e.domain == NSURLErrorDomain, e.code != NSURLErrorCancelled else { return } // downloads end loads too
        guard webView.url == nil || webView.backForwardList.currentItem == nil || e.code == NSURLErrorNotConnectedToInternet
                || e.code == NSURLErrorCannotFindHost || e.code == NSURLErrorTimedOut || e.code == NSURLErrorNetworkConnectionLost
        else { return }
        offlineLabel.text = "Couldn't reach \(home.host ?? "the server").\n\(e.localizedDescription)"
        offline.isHidden = false
    }

    private func buildOfflineView() {
        offlineLabel.numberOfLines = 0
        offlineLabel.textAlignment = .center
        offlineLabel.textColor = .secondaryLabel
        let retry = UIButton(configuration: .borderedProminent())
        retry.setTitle("Try again", for: .normal)
        retry.addAction(UIAction { [weak self] _ in
            guard let self else { return }
            self.offline.isHidden = true
            if self.webView.url == nil { self.webView.load(URLRequest(url: self.home)) } else { self.webView.reload() }
        }, for: .touchUpInside)
        offline.axis = .vertical
        offline.spacing = 16
        offline.alignment = .center
        offline.addArrangedSubview(offlineLabel)
        offline.addArrangedSubview(retry)
        offline.isHidden = true
        offline.backgroundColor = .systemBackground
        offline.translatesAutoresizingMaskIntoConstraints = false
        offline.isLayoutMarginsRelativeArrangement = true
        offline.layoutMargins = UIEdgeInsets(top: 0, left: 32, bottom: 0, right: 32)
        view.addSubview(offline)
        NSLayoutConstraint.activate([
            offline.topAnchor.constraint(equalTo: view.topAnchor),
            offline.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            offline.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            offline.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
        offline.distribution = .equalCentering
        let top = UIView(), bottom = UIView()
        offline.insertArrangedSubview(top, at: 0)
        offline.addArrangedSubview(bottom)
    }

    // MARK: downloads

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String) async -> URL? {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("Downloads", isDirectory: true)
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let name = suggestedFilename.replacingOccurrences(of: "/", with: "-")
        let url = dir.appendingPathComponent(name.isEmpty ? "file" : name)
        downloads[ObjectIdentifier(download)] = url
        return url
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let url = downloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
        previewURL = url
        let ql = QLPreviewController()
        ql.dataSource = self
        present(ql, animated: true)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        downloads.removeValue(forKey: ObjectIdentifier(download))
        alert("The file couldn't be downloaded.", error.localizedDescription)
    }

    nonisolated func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
    nonisolated func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
        MainActor.assumeIsolated { (previewURL ?? URL(fileURLWithPath: "/dev/null")) as NSURL }
    }

    // MARK: alert, confirm, prompt

    private func alert(_ title: String, _ message: String?) {
        let a = UIAlertController(title: title, message: message, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "OK", style: .default))
        topmost.present(a, animated: true)
    }

    private var topmost: UIViewController {
        var c: UIViewController = self
        while let p = c.presentedViewController { c = p }
        return c
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async {
        await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
            let a = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            a.addAction(UIAlertAction(title: "OK", style: .default) { _ in done.resume() })
            topmost.present(a, animated: true)
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo) async -> Bool {
        await withCheckedContinuation { (done: CheckedContinuation<Bool, Never>) in
            let a = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            a.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in done.resume(returning: false) })
            a.addAction(UIAlertAction(title: "OK", style: .default) { _ in done.resume(returning: true) })
            topmost.present(a, animated: true)
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
                 initiatedByFrame frame: WKFrameInfo) async -> String? {
        await withCheckedContinuation { (done: CheckedContinuation<String?, Never>) in
            let a = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
            a.addTextField { $0.text = defaultText }
            a.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in done.resume(returning: nil) })
            a.addAction(UIAlertAction(title: "OK", style: .default) { [weak a] _ in done.resume(returning: a?.textFields?.first?.text ?? "") })
            topmost.present(a, animated: true)
        }
    }
}
