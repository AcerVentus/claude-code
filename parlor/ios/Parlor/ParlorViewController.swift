import UIKit
import WebKit

/// Parlor for iPhone and iPad: a window onto a Parlor server.
///
/// The first launch asks for the server's link and remembers it. The page from
/// that server does the calling; this class gives it the camera and
/// microphone, keeps the screen on during calls, and keeps the page inside the
/// one server its user chose.
///
/// What it cannot do: ring while it is closed. That needs Apple's push
/// service, which is only open to paid developer accounts. The same site added
/// to the Home Screen from Safari can ring through web notifications instead.
final class ParlorViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandler {

    private static let serverKey = "serverUrl"
    private static let bridgeName = "parlorShell"

    private var webView: WKWebView!
    /// How many times in a row the server could not be reached.
    private var failures = 0

    /// The server's origin, such as https://calls.example.com, or nil before setup.
    private var serverURL: String? {
        get { UserDefaults.standard.string(forKey: Self.serverKey) }
        set { UserDefaults.standard.set(newValue, forKey: Self.serverKey) }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(red: 0.07, green: 0.08, blue: 0.07, alpha: 1)
                : UIColor(red: 0.96, green: 0.95, blue: 0.92, alpha: 1)
        }

        let configuration = WKWebViewConfiguration()
        // Video plays in the page, not in a full-screen player, and the
        // ringtone and the other person's audio play without a tap first.
        configuration.allowsInlineMediaPlayback = true
        configuration.mediaTypesRequiringUserActionForPlayback = []
        configuration.applicationNameForUserAgent = "ParlorIOS/1.2.1"

        // What the page may ask the app to do. The same three calls the desktop
        // and Android apps offer; each is checked again on this side.
        let bridge = """
        window.parlorShell = {
          connect: function (url) {
            window.webkit.messageHandlers.parlorShell.postMessage({ type: 'connect', url: String(url) });
          },
          changeServer: function () {
            window.webkit.messageHandlers.parlorShell.postMessage({ type: 'changeServer' });
          },
          callState: function (state) {
            window.webkit.messageHandlers.parlorShell.postMessage({ type: 'callState', state: String(state) });
          }
        };
        """
        configuration.userContentController.addUserScript(
            WKUserScript(source: bridge, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        )
        configuration.userContentController.add(self, name: Self.bridgeName)

        webView = WKWebView(frame: view.bounds, configuration: configuration)
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isOpaque = false
        webView.backgroundColor = .clear
        // The page lays itself out around the notch and the home indicator.
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        view.addSubview(webView)

        #if DEBUG
        // Lets a test start the app already pointed at a server (see scripts/simulator-test.js).
        if let preset = ProcessInfo.processInfo.environment["PARLOR_SERVER"], let origin = Self.normalize(preset) {
            serverURL = origin
        }
        #endif

        if serverURL == nil {
            showConnect(error: nil, retry: 0)
        } else {
            openServer(path: "/")
        }
    }

    // MARK: - Where the app may go

    /// Accepts what people actually paste: with or without https://, with a path.
    /// Only https servers are accepted (cameras and microphones need a secure
    /// page), plus http://localhost, which browsers also treat as secure.
    static func normalize(_ input: String) -> String? {
        var text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { return nil }
        if text.range(of: "^[a-zA-Z][a-zA-Z0-9+.-]*://", options: .regularExpression) == nil {
            text = "https://" + text
        }
        guard let parts = URLComponents(string: text),
              let scheme = parts.scheme?.lowercased(),
              let host = parts.host?.lowercased(),
              !host.isEmpty
        else { return nil }
        let local = host == "localhost" || host == "127.0.0.1"
        guard scheme == "https" || (scheme == "http" && local) else { return nil }
        var origin = "\(scheme)://\(host)"
        if let port = parts.port, port != (scheme == "https" ? 443 : 80) {
            origin += ":\(port)"
        }
        return origin
    }

    /// A pasted call link (…/j/<token>) should open that call page, and a link
    /// that carries an invite code (…/#invite=CODE) should keep it.
    static func landingPath(_ input: String) -> String {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        if let call = text.range(of: "/j/[A-Za-z0-9_-]{16,64}(?=$|[?#])", options: .regularExpression) {
            return String(text[call])
        }
        if let invite = text.range(of: "#invite=[A-Za-z0-9_-]{1,100}$", options: .regularExpression) {
            return "/" + String(text[invite])
        }
        return "/"
    }

    private func isServer(_ url: URL) -> Bool {
        guard let server = serverURL else { return false }
        return Self.normalize(url.absoluteString) == server
    }

    /// The app's own "enter your server link" page, and no other file.
    private func isConnectPage(_ url: URL) -> Bool {
        guard url.isFileURL, let file = Bundle.main.url(forResource: "connect", withExtension: "html") else {
            return false
        }
        return url.resolvingSymlinksInPath().path == file.resolvingSymlinksInPath().path
    }

    private func openServer(path: String) {
        guard let server = serverURL, let url = URL(string: server + path) else {
            showConnect(error: nil, retry: 0)
            return
        }
        webView.load(URLRequest(url: url))
    }

    /// retry > 0 makes the page try the saved server again by itself.
    private func showConnect(error: String?, retry: Int) {
        guard let file = Bundle.main.url(forResource: "connect", withExtension: "html"),
              var parts = URLComponents(url: file, resolvingAgainstBaseURL: false)
        else { return }
        var items: [URLQueryItem] = []
        if let server = serverURL { items.append(URLQueryItem(name: "url", value: server)) }
        if let error = error { items.append(URLQueryItem(name: "error", value: error)) }
        if retry > 0 { items.append(URLQueryItem(name: "retry", value: String(retry))) }
        if !items.isEmpty { parts.queryItems = items }
        guard let page = parts.url else { return }
        webView.loadFileURL(page, allowingReadAccessTo: file.deletingLastPathComponent())
    }

    private func unreachable(_ url: URL?) {
        if let url = url, isConnectPage(url) { return }
        let host = url?.host ?? "the server"
        // Try again by itself, waiting longer each time: 5, 10, 20, 40, 60 seconds.
        failures += 1
        let retry = min(60, 5 << min(failures - 1, 4))
        DispatchQueue.main.async {
            self.showConnect(
                error: "Can't reach \(host). Check the link, or ask the host whether the server is running.",
                retry: retry
            )
        }
    }

    // MARK: - WKNavigationDelegate

    /// The app only ever shows the server or its own connect page. Anything
    /// else opens in Safari.
    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.cancel)
            return
        }
        let mainFrame = navigationAction.targetFrame?.isMainFrame ?? true
        if !mainFrame || isServer(url) || isConnectPage(url) || url.scheme == "about" || url.scheme == "blob" {
            decisionHandler(.allow)
            return
        }
        if url.scheme == "https" || url.scheme == "http" {
            UIApplication.shared.open(url)
        }
        decisionHandler(.cancel)
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationResponse: WKNavigationResponse,
        decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
    ) {
        // A tunnel whose server is switched off answers with a 5xx page.
        if navigationResponse.isForMainFrame,
           let response = navigationResponse.response as? HTTPURLResponse,
           response.statusCode >= 500,
           let url = response.url,
           isServer(url) {
            decisionHandler(.cancel)
            unreachable(url)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if let url = webView.url, isServer(url) { failures = 0 } // the server answered
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        loadFailed(error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        loadFailed(error)
    }

    private func loadFailed(_ error: Error) {
        let failure = error as NSError
        // Loads we cancelled ourselves (by starting another one) are not failures.
        if failure.code == NSURLErrorCancelled { return }
        if failure.domain == "WebKitErrorDomain" && failure.code == 102 { return }
        unreachable(failure.userInfo[NSURLErrorFailingURLErrorKey] as? URL)
    }

    /// iOS may end the page's process to free memory. Start a fresh page.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        UIApplication.shared.isIdleTimerDisabled = false
        if serverURL == nil {
            showConnect(error: nil, retry: 0)
        } else {
            openServer(path: "/")
        }
    }

    // MARK: - WKUIDelegate

    /// The chosen server may use the camera and microphone. iOS itself still
    /// asks the person once, the first time.
    func webView(
        _ webView: WKWebView,
        requestMediaCapturePermissionFor origin: WKSecurityOrigin,
        initiatedByFrame frame: WKFrameInfo,
        type: WKMediaCaptureType,
        decisionHandler: @escaping (WKPermissionDecision) -> Void
    ) {
        var asking = "\(origin.protocol)://\(origin.host)"
        if origin.port != 0 { asking += ":\(origin.port)" }
        decisionHandler(Self.normalize(asking) == serverURL ? .grant : .deny)
    }

    /// The page's "are you sure?" questions. Without these, they would silently answer no.
    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (Bool) -> Void
    ) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        present(alert, animated: true)
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping () -> Void
    ) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        present(alert, animated: true)
    }

    /// Links that ask for a new window open in Safari.
    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = navigationAction.request.url, url.scheme == "https" || url.scheme == "http" {
            UIApplication.shared.open(url)
        }
        return nil
    }

    // MARK: - WKScriptMessageHandler

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == Self.bridgeName,
              message.frameInfo.isMainFrame,
              let body = message.body as? [String: Any],
              let type = body["type"] as? String,
              let page = webView.url
        else { return }

        switch type {
        case "connect":
            // Only the app's own connect page may choose the server.
            guard isConnectPage(page), let input = body["url"] as? String else { return }
            guard let origin = Self.normalize(input) else {
                showConnect(error: "That doesn't look like a Parlor link. It should start with https://", retry: 0)
                return
            }
            serverURL = origin
            openServer(path: Self.landingPath(input))

        case "changeServer":
            if isServer(page) || isConnectPage(page) { showConnect(error: nil, retry: 0) }

        case "callState":
            guard isServer(page) else { return }
            // Keep the screen on while a call is ringing or under way.
            let state = body["state"] as? String ?? "idle"
            UIApplication.shared.isIdleTimerDisabled = state != "idle"

        default:
            break
        }
    }
}
