package app.parlor.calls;

import android.Manifest;
import android.app.Activity;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.media.AudioAttributes;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/**
 * Parlor for Android: a window onto a Parlor server.
 *
 * The first launch asks for the server's link and remembers it. The page from
 * that server does the calling; this class gives it the camera and microphone,
 * keeps the screen on during calls, and rings with a notification when a call
 * arrives while the app is in the background.
 */
public class MainActivity extends Activity {

    static final String ACTION_CHANGE_SERVER = "app.parlor.calls.CHANGE_SERVER";

    private static final String PREFS = "parlor";
    private static final String KEY_SERVER = "serverUrl";
    private static final String KEY_ASKED_NOTIFY = "askedNotify";
    private static final String CONNECT_PAGE = "file:///android_asset/connect.html";
    private static final String CHANNEL_CALLS = "calls";
    private static final int NOTIFY_CALL = 2;
    private static final int REQUEST_MEDIA = 10;
    private static final int REQUEST_NOTIFY = 11;

    private WebView web;
    /** The server's origin, such as https://calls.example.com, or null before setup. */
    private String serverUrl;
    private boolean resumed;
    private PermissionRequest pendingRequest;
    private long firstPageLoss;
    private int pageLosses;
    private boolean inCall;
    /** How many times in a row the server could not be reached. */
    private int failures;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        serverUrl = prefs().getString(KEY_SERVER, null);
        createCallChannel();

        // Debug builds can be inspected and driven from a computer (see scripts/emulator-test.js).
        if ((getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            WebView.setWebContentsDebuggingEnabled(true);
        }

        web = createWebView();
        setContentView(web);

        boolean changeServer = savedInstanceState == null && ACTION_CHANGE_SERVER.equals(getIntent().getAction());
        setIntent(new Intent(this, MainActivity.class)); // act on the shortcut once, not on every restart
        if (serverUrl == null || changeServer) {
            showConnect(null);
        } else {
            openServer();
        }
    }

    private WebView createWebView() {
        WebView view = new WebView(this);
        view.setBackgroundColor(getColor(R.color.window));

        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        // Lets the ringtone and the other person's audio play without a tap first.
        settings.setMediaPlaybackRequiresUserGesture(false);
        // The page has no business reading files or other apps' content.
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        CookieManager.getInstance().setAcceptCookie(true);
        // Keep the page's process as important as the app itself, also while
        // Parlor is in the background waiting for a call.
        view.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);

        view.addJavascriptInterface(new Shell(), "parlorShell");
        view.setWebViewClient(new Client());
        view.setWebChromeClient(new Chrome());
        return view;
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        boolean changeServer = ACTION_CHANGE_SERVER.equals(intent.getAction());
        setIntent(new Intent(this, MainActivity.class));
        if (changeServer) showConnect(null);
    }

    @Override
    protected void onStart() {
        super.onStart();
        if (serverUrl != null) startKeepAlive();
    }

    @Override
    protected void onResume() {
        super.onResume();
        resumed = true;
        cancelCallNotification();
    }

    @Override
    protected void onPause() {
        resumed = false;
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        stopService(new Intent(this, KeepAliveService.class));
        cancelCallNotification();
        web.destroy();
        super.onDestroy();
    }

    /** Back sends Parlor to the background instead of closing it, so calls can still ring. */
    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        moveTaskToBack(true);
    }

    // ------------------------------------------------------------ navigation

    private SharedPreferences prefs() {
        return getSharedPreferences(PREFS, MODE_PRIVATE);
    }

    private void openServer() {
        openServer("/");
    }

    private void openServer(String path) {
        web.loadUrl(serverUrl + path);
        startKeepAlive();
        askForNotifications();
    }

    private void showConnect(String error) {
        showConnect(error, 0);
    }

    /** retrySeconds > 0 makes the page try the saved server again by itself. */
    private void showConnect(String error, int retrySeconds) {
        Uri.Builder page = Uri.parse(CONNECT_PAGE).buildUpon();
        if (serverUrl != null) page.appendQueryParameter("url", serverUrl);
        if (error != null) page.appendQueryParameter("error", error);
        if (retrySeconds > 0) page.appendQueryParameter("retry", String.valueOf(retrySeconds));
        web.loadUrl(page.build().toString());
    }

    /** Accepts what people actually paste: with or without https://, with a path. */
    static String normalize(String input) {
        String text = input == null ? "" : input.trim();
        if (text.isEmpty()) return null;
        if (!text.matches("(?i)^[a-z][a-z0-9+.-]*://.*")) text = "https://" + text;
        return originOf(Uri.parse(text));
    }

    /**
     * A pasted call link (…/j/&lt;token&gt;) should open that call page, and a link that
     * carries an invite code (…/#invite=CODE) should keep it, not just the server.
     */
    static String callLinkPath(String input) {
        String text = input == null ? "" : input.trim();
        java.util.regex.Matcher call = java.util.regex.Pattern
                .compile("/j/[\\w-]{16,64}(?=$|[?#])").matcher(text);
        if (call.find()) return call.group();
        java.util.regex.Matcher invite = java.util.regex.Pattern
                .compile("#invite=([\\w-]{1,100})$").matcher(text);
        return invite.find() ? "/#invite=" + invite.group(1) : "/";
    }

    /**
     * Only https servers are accepted: cameras and microphones need a secure page.
     * The one exception is http://localhost, which browsers also treat as secure;
     * it is what scripts/emulator-test.js uses to reach a server on the computer.
     */
    static String originOf(Uri uri) {
        if (uri == null || uri.getScheme() == null) return null;
        String scheme = uri.getScheme().toLowerCase(Locale.ROOT);
        String host = uri.getHost();
        if (host == null || host.isEmpty()) return null;
        host = host.toLowerCase(Locale.ROOT);
        boolean local = host.equals("localhost") || host.equals("127.0.0.1");
        if (!scheme.equals("https") && !(scheme.equals("http") && local)) return null;
        int port = uri.getPort();
        boolean defaultPort = port <= 0 || port == (scheme.equals("https") ? 443 : 80);
        return scheme + "://" + host + (defaultPort ? "" : ":" + port);
    }

    private boolean isServer(Uri uri) {
        return serverUrl != null && serverUrl.equals(originOf(uri));
    }

    private static boolean isConnectPage(Uri uri) {
        return uri != null && "file".equals(uri.getScheme()) && "/android_asset/connect.html".equals(uri.getPath());
    }

    private void openInBrowser(Uri uri) {
        String scheme = uri.getScheme();
        if (!"https".equals(scheme) && !"http".equals(scheme)) return;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, uri));
        } catch (ActivityNotFoundException ignored) {
            // No browser installed; nothing useful to do.
        }
    }

    private class Client extends WebViewClient {
        /** The app only ever shows the server or the connect page. */
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (isServer(uri) || isConnectPage(uri)) return false;
            openInBrowser(uri);
            return true;
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) unreachable(request.getUrl());
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            // A tunnel whose server is switched off answers with a 5xx page.
            if (request.isForMainFrame() && response.getStatusCode() >= 500) unreachable(request.getUrl());
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            CookieManager.getInstance().flush();
        }

        /** Catches what shouldOverrideUrlLoading does not see (a form post, a redirect). */
        @Override
        public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
            Uri uri = Uri.parse(url);
            String scheme = uri.getScheme();
            boolean page = "http".equals(scheme) || "https".equals(scheme) || "file".equals(scheme);
            if (!page || isServer(uri) || isConnectPage(uri)) return;
            view.stopLoading();
            web.post(() -> {
                if (serverUrl == null) showConnect(null);
                else web.loadUrl(serverUrl + "/");
            });
        }

        @Override
        public void onPageCommitVisible(WebView view, String url) {
            if (isServer(Uri.parse(url))) failures = 0; // the server answered
        }

        /**
         * The page runs in its own process, which Android may end to free memory
         * (or which may crash). Unless the app handles that, Android closes the
         * whole app; instead, start a fresh page and carry on.
         */
        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            if (view != web) return true;
            long now = SystemClock.elapsedRealtime();
            if (now - firstPageLoss > 60_000) {
                firstPageLoss = now;
                pageLosses = 0;
            }
            pageLosses += 1;
            pendingRequest = null;
            onCallState("idle", "", false);
            web = createWebView();
            setContentView(web);
            view.destroy();
            if (pageLosses > 3) {
                finish(); // it keeps dying; do not loop forever
            } else if (serverUrl == null) {
                showConnect(null);
            } else {
                web.loadUrl(serverUrl + "/");
            }
            return true;
        }

        private void unreachable(Uri uri) {
            if (isConnectPage(uri)) return;
            final String host = uri.getHost() == null ? "the server" : uri.getHost();
            // Try again by itself, waiting longer each time: 5, 10, 20, 40, 60 seconds.
            failures += 1;
            final int retry = Math.min(60, 5 << Math.min(failures - 1, 4));
            // Posted, so the failed load finishes before the next one starts.
            web.post(() -> showConnect(getString(R.string.error_unreachable, host), retry));
        }
    }

    // ------------------------------------------------- camera and microphone

    private class Chrome extends WebChromeClient {
        @Override
        public void onPermissionRequest(final PermissionRequest request) {
            runOnUiThread(() -> handlePermissionRequest(request));
        }

        @Override
        public void onPermissionRequestCanceled(PermissionRequest request) {
            if (pendingRequest == request) pendingRequest = null;
        }
    }

    private boolean has(String permission) {
        return checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    private void handlePermissionRequest(PermissionRequest request) {
        if (!isServer(request.getOrigin())) {
            request.deny();
            return;
        }
        List<String> missing = new ArrayList<>();
        for (String resource : request.getResources()) {
            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource) && !has(Manifest.permission.CAMERA)) {
                missing.add(Manifest.permission.CAMERA);
            } else if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource) && !has(Manifest.permission.RECORD_AUDIO)) {
                missing.add(Manifest.permission.RECORD_AUDIO);
            }
        }
        if (missing.isEmpty()) {
            grantWhatIsAllowed(request);
            return;
        }
        if (pendingRequest != null) pendingRequest.deny();
        pendingRequest = request;
        requestPermissions(missing.toArray(new String[0]), REQUEST_MEDIA);
    }

    /** Gives the page exactly the devices Android has granted this app, and no others. */
    private void grantWhatIsAllowed(PermissionRequest request) {
        List<String> allowed = new ArrayList<>();
        for (String resource : request.getResources()) {
            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource) && has(Manifest.permission.CAMERA)) {
                allowed.add(resource);
            } else if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource) && has(Manifest.permission.RECORD_AUDIO)) {
                allowed.add(resource);
            }
        }
        if (allowed.isEmpty()) {
            request.deny();
        } else {
            request.grant(allowed.toArray(new String[0]));
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQUEST_MEDIA && pendingRequest != null) {
            PermissionRequest request = pendingRequest;
            pendingRequest = null;
            grantWhatIsAllowed(request);
            // The call can now keep the newly granted microphone or camera in the background.
            if (inCall) startKeepAlive();
        }
    }

    // ----------------------------------------------------- bridge to the page

    /** What the page may ask the app to do. Every call hops to the main thread. */
    private class Shell {
        @JavascriptInterface
        public void connect(final String input) {
            runOnUiThread(() -> {
                // Only the app's own connect page may choose the server.
                String current = web.getUrl();
                if (current == null || !isConnectPage(Uri.parse(current))) return;
                String url = normalize(input);
                if (url == null) {
                    showConnect(getString(R.string.error_bad_link));
                    return;
                }
                serverUrl = url;
                prefs().edit().putString(KEY_SERVER, url).apply();
                openServer(callLinkPath(input));
            });
        }

        @JavascriptInterface
        public void changeServer() {
            runOnUiThread(() -> {
                if (onOwnPages()) showConnect(null);
            });
        }

        @JavascriptInterface
        public void callState(final String state, final String name, final boolean video) {
            runOnUiThread(() -> {
                if (onOwnPages()) onCallState(state, name, video);
            });
        }
    }

    /** True while the page showing is the chosen server or the app's own connect page. */
    private boolean onOwnPages() {
        String current = web.getUrl();
        if (current == null) return false;
        Uri uri = Uri.parse(current);
        return isServer(uri) || isConnectPage(uri);
    }

    // ----------------------------------------------------------------- calls

    private void onCallState(String state, String name, boolean video) {
        boolean ringingOrTalking = !"idle".equals(state);
        boolean talking = "active".equals(state);
        if (talking != inCall) {
            inCall = talking;
            if (serverUrl != null) startKeepAlive();
        }
        if (ringingOrTalking) {
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        } else {
            getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        }
        // Let a call (and only a call) show over the lock screen.
        if (Build.VERSION.SDK_INT >= 27) {
            setShowWhenLocked(ringingOrTalking);
            setTurnScreenOn(ringingOrTalking);
        }
        if ("incoming".equals(state)) {
            if (!resumed) postCallNotification(name == null || name.isEmpty() ? "Someone" : name, video);
        } else {
            cancelCallNotification();
        }
    }

    private NotificationManager notifications() {
        return (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
    }

    private void createCallChannel() {
        NotificationChannel channel = new NotificationChannel(
                CHANNEL_CALLS, getString(R.string.channel_calls), NotificationManager.IMPORTANCE_HIGH);
        channel.setSound(
                RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
                new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                        .build());
        channel.enableVibration(true);
        channel.setVibrationPattern(new long[] {0, 400, 250, 400});
        channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
        notifications().createNotificationChannel(channel);
    }

    private void postCallNotification(String name, boolean video) {
        Intent open = new Intent(this, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
        PendingIntent pending = PendingIntent.getActivity(
                this, 0, open, PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification notification = new Notification.Builder(this, CHANNEL_CALLS)
                .setSmallIcon(R.drawable.ic_notification)
                .setColor(getColor(R.color.brand))
                .setContentTitle(getString(R.string.calling, name))
                .setContentText(getString(video ? R.string.incoming_video : R.string.incoming_voice))
                .setCategory(Notification.CATEGORY_CALL)
                .setOngoing(true)
                .setAutoCancel(true)
                .setContentIntent(pending)
                .setFullScreenIntent(pending, true)
                .build();
        notification.flags |= Notification.FLAG_INSISTENT; // keep ringing until answered or missed
        try {
            notifications().notify(NOTIFY_CALL, notification);
        } catch (SecurityException ignored) {
            // Notifications are turned off for Parlor; the call still shows when the app is opened.
        }
    }

    private void cancelCallNotification() {
        notifications().cancel(NOTIFY_CALL);
    }

    private void startKeepAlive() {
        try {
            startService(new Intent(this, KeepAliveService.class)
                    .putExtra(KeepAliveService.EXTRA_IN_CALL, inCall));
        } catch (RuntimeException ignored) {
            // Android refused (for example, the app is not in the foreground). Calls
            // will still ring while Parlor is on screen.
        }
    }

    private void askForNotifications() {
        if (Build.VERSION.SDK_INT < 33 || has(Manifest.permission.POST_NOTIFICATIONS)) return;
        if (prefs().getBoolean(KEY_ASKED_NOTIFY, false)) return;
        prefs().edit().putBoolean(KEY_ASKED_NOTIFY, true).apply();
        requestPermissions(new String[] {Manifest.permission.POST_NOTIFICATIONS}, REQUEST_NOTIFY);
    }
}
