package com.leyble.hub;

import android.annotation.SuppressLint;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.Uri;
import android.net.http.SslError;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.ConsoleMessage;
import android.webkit.CookieManager;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.SslErrorHandler;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import androidx.annotation.NonNull;
import androidx.biometric.BiometricManager;
import androidx.biometric.BiometricPrompt;
import androidx.core.content.ContextCompat;
import androidx.fragment.app.FragmentActivity;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import org.json.JSONException;
import org.json.JSONObject;
import org.json.JSONTokener;

import javax.crypto.Cipher;

/**
 * PartnerKonnect inside the app: Coca-Cola's live portal in a WebView laid over the
 * PartnerKonnect screen (pages/incoming/partnerkonnect/PartnerKonnectScreen.jsx draws the
 * header and the sign-in button around it and tells this plugin where the space is).
 *
 * What the app does on PartnerKonnect, and nothing more:
 *   - opens its pages by loading their addresses (the sign-in page, the statement, and
 *     the Offsetting Summary in a hidden second WebView);
 *   - signs in with a saved login: fills USER ID and PASSWORD on exactly the sign-in page
 *     and presses its Submit, once per tap (SignInFlow);
 *   - reads: the page reader (pageReader.js) and the sign-in page's two boxes, through
 *     evaluateJavascript. There is no JavaScript bridge the page could call.
 * Nothing is ever clicked, ticked, typed, changed or dispatched otherwise. The person can
 * use PartnerKonnect freely in the screen.
 *
 * The screen shows only https://partnerkonnect.ccbp.com.ph on ports 1007 and 443
 * (PortalSite); anything else opens in the phone's browser. A certificate error is never
 * bypassed. The WebView keeps no passwords or form data and Android's autofill is off for
 * it, so the login saved here (LoginVault, encrypted by the Android Keystore behind the
 * fingerprint or screen lock) is the only copy. Closing the screen, or signing out of
 * Leyble Hub, signs out of PartnerKonnect: its cookies, storage and cache are cleared.
 *
 * Nothing about the login is ever logged, sent to the JavaScript side, or sent anywhere:
 * this class has no logging at all, and the page's own console is swallowed.
 */
@CapacitorPlugin(name = "PartnerKonnect")
public class PartnerKonnectPlugin extends Plugin {

    private static final long JUDGE_AFTER_MS = 1500;
    private static final long CAPTURE_EVERY_MS = 250;
    private static final long READ_TIMEOUT_MS = 30000;
    private static final int MAX_ANSWER_CHARS = 2_000_000;

    // Reads the sign-in page's USER ID and PASSWORD boxes: the password box, and the
    // text box before it in the same form. Only reads `.value`.
    private static final String CAPTURE_SCRIPT =
        "(function(){var p=document.querySelector('input[type=password]');if(!p)return null;"
        + "var ins=(p.form||document).querySelectorAll('input'),u=null;"
        + "for(var i=0;i<ins.length;i++){if(ins[i]===p)break;var t=String(ins[i].type||'text').toLowerCase();"
        + "if(t==='text'||t==='email'||t==='tel')u=ins[i];}"
        + "return JSON.stringify({u:u?String(u.value):'',p:String(p.value)});})()";

    // The address of the portal home's way into the statement's part of the site (its
    // "View Invoices & Make Payments" link): read only, never clicked. The native side
    // loads it only if it is exactly /arssc_new/Default.aspx on the allowed address.
    private static final String ENTRY_SCRIPT =
        "(function(){var a=document.querySelectorAll('a[href]'),f=null;"
        + "for(var i=0;i<a.length;i++){var h=String(a[i].href||'');var q=h.indexOf('?');"
        + "var b=(q<0?h:h.slice(0,q)).toLowerCase();"
        + "if(b.slice(-'/arssc_new/default.aspx'.length)==='/arssc_new/default.aspx'){if(f!==null&&f!==h)return null;f=h;}}"
        + "return f;})()";

    private final Handler ui = new Handler(Looper.getMainLooper());

    private PortalSite site;
    private LoginVault vault;
    private SignInFlow flow;

    private FrameLayout container;
    private WebView portal;
    private WebView reader;
    private PluginCall readerCall;
    private Runnable readerTimeout;
    private String readerScript;

    private String userId;
    private boolean shown = true;
    // On the way to the statement through the portal home's link: the next signed-in
    // page of /arssc_new/ goes on to the statement.
    private boolean toStatement;
    private double[] bounds;

    // In memory only, and only as long as needed.
    private String seenUser, seenPass;     // the sign-in page's boxes, while it shows
    private String typedUser, typedPass;   // a typed login that was submitted, until Save / Not now / close
    private String fillUser, fillPass;     // the saved login, unlocked for one tap

    private Runnable judge;
    private final Runnable capture = new Runnable() {
        @Override public void run() {
            captureTyped();
            if (portal != null) ui.postDelayed(this, CAPTURE_EVERY_MS);
        }
    };

    @Override
    public void load() {
        boolean debuggable = (getContext().getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        site = PortalSite.choose(debuggable, BuildConfig.PK_TEST_LOGIN_ORIGIN, BuildConfig.PK_TEST_APP_ORIGIN);
        vault = new LoginVault(getContext());
        flow = new SignInFlow(site);
    }

    // ── Plugin methods ───────────────────────────────────────────────────────

    /** { saved, secure }: a saved login for this user on this phone; a secure screen lock. */
    @PluginMethod
    public void status(PluginCall call) {
        String user = call.getString("userId");
        JSObject out = new JSObject();
        out.put("saved", user != null && vault.has(user));
        out.put("secure", vault.isDeviceSecure());
        out.put("testSite", site.isTest());
        call.resolve(out);
    }

    /** Open the screen's WebView at the given place (CSS pixels), on the sign-in page. */
    @PluginMethod
    public void open(PluginCall call) {
        final String user = call.getString("userId");
        final double[] b = readBounds(call);
        ui.post(() -> {
            teardown();
            userId = user;
            bounds = b;
            shown = true;
            flow = new SignInFlow(site);
            buildPortal();
            portal.loadUrl(site.loginUrl());
            ui.postDelayed(capture, CAPTURE_EVERY_MS);
            JSObject out = new JSObject();
            out.put("saved", user != null && vault.has(user));
            out.put("secure", vault.isDeviceSecure());
            call.resolve(out);
        });
    }

    @PluginMethod
    public void setBounds(PluginCall call) {
        final double[] b = readBounds(call);
        ui.post(() -> {
            bounds = b;
            place();
            call.resolve();
        });
    }

    @PluginMethod
    public void setVisible(PluginCall call) {
        final boolean v = Boolean.TRUE.equals(call.getBoolean("visible", true));
        ui.post(() -> {
            shown = v;
            if (container != null) container.setVisibility(v ? View.VISIBLE : View.INVISIBLE);
            call.resolve();
        });
    }

    /**
     * One tap: the fingerprint or screen lock, then the sign-in page loads and the saved
     * login is filled and submitted once (SignInFlow decides where).
     * → { started } | { cancelled } | { noLogin } | { unusable } | { failed }
     */
    @PluginMethod
    public void signInWithSaved(PluginCall call) {
        ui.post(() -> {
            if (portal == null) { call.reject("The PartnerKonnect screen is not open.", "not-open"); return; }
            if (userId == null || !vault.has(userId)) { resolveFlag(call, "noLogin"); return; }
            final String user = userId;
            Cipher cipher = null;
            if (LoginVault.bindsToPrompt()) {
                try {
                    cipher = vault.decryptCipher(user);
                } catch (LoginVault.Unusable e) {
                    vault.forget(user);
                    resolveFlag(call, "unusable");
                    return;
                } catch (Exception e) {
                    resolveFlag(call, "failed");
                    return;
                }
            }
            authenticate("Sign in to PartnerKonnect", cipher, new AuthResult() {
                @Override public void ok(Cipher unlocked) {
                    try {
                        Cipher c = unlocked != null ? unlocked : vault.decryptCipher(user);
                        String[] login = vault.open(user, c);
                        if (portal == null || !user.equals(userId)) { resolveFlag(call, "cancelled"); return; }
                        fillUser = login[0];
                        fillPass = login[1];
                        flow.arm();
                        cancelJudge();
                        portal.stopLoading();
                        portal.loadUrl(site.loginUrl());
                        resolveFlag(call, "started");
                    } catch (LoginVault.Unusable e) {
                        vault.forget(user);
                        resolveFlag(call, "unusable");
                    } catch (Exception e) {
                        resolveFlag(call, "failed");
                    }
                }
                @Override public void cancelled() { resolveFlag(call, "cancelled"); }
            });
        });
    }

    /** Leave the saved login unused this time: the sign-in page, for typing. */
    @PluginMethod
    public void typeDifferentLogin(PluginCall call) {
        ui.post(() -> {
            flow.disarm();
            wipeFill();
            wipeTyped();
            cancelJudge();
            if (portal != null) portal.loadUrl(site.loginUrl());
            call.resolve();
        });
    }

    /**
     * "Save this login for one-tap sign-in on this phone?" → Save: the fingerprint or
     * screen lock, then the typed login is encrypted and kept.
     * → { saved } | { cancelled } | { nothing } | { needScreenLock } | { failed }
     */
    @PluginMethod
    public void saveTypedLogin(PluginCall call) {
        ui.post(() -> {
            if (typedUser == null || typedPass == null || userId == null) { resolveFlag(call, "nothing"); return; }
            if (!vault.isDeviceSecure()) { wipeTyped(); resolveFlag(call, "needScreenLock"); return; }
            final String user = userId;
            Cipher cipher = null;
            if (LoginVault.bindsToPrompt()) {
                try {
                    cipher = vault.encryptCipher(user);
                } catch (Exception e) {
                    resolveFlag(call, "failed");
                    return;
                }
            }
            authenticate("Save the PartnerKonnect login", cipher, new AuthResult() {
                @Override public void ok(Cipher unlocked) {
                    try {
                        if (typedUser == null || typedPass == null) { resolveFlag(call, "nothing"); return; }
                        Cipher c = unlocked != null ? unlocked : vault.encryptCipher(user);
                        vault.store(user, c, typedUser, typedPass);
                        wipeTyped();
                        resolveFlag(call, "saved");
                    } catch (Exception e) {
                        resolveFlag(call, "failed");
                    }
                }
                @Override public void cancelled() { resolveFlag(call, "cancelled"); }
            });
        });
    }

    /** "Not now": the typed login leaves memory. */
    @PluginMethod
    public void discardTypedLogin(PluginCall call) {
        ui.post(() -> {
            wipeTyped();
            call.resolve();
        });
    }

    /** Settings' "Forget the saved PartnerKonnect login". */
    @PluginMethod
    public void forgetLogin(PluginCall call) {
        String user = call.getString("userId");
        if (user != null) vault.forget(user);
        call.resolve();
    }

    /** Open the statement by its address (the Payment page). */
    @PluginMethod
    public void openStatement(PluginCall call) {
        ui.post(() -> {
            goToStatement();
            call.resolve();
        });
    }

    /** Run the page reader in the open statement. → { json } */
    @PluginMethod
    public void readStatement(PluginCall call) {
        final String script = call.getString("script");
        ui.post(() -> {
            if (portal == null || script == null) { call.reject("Not open.", "not-open"); return; }
            if (site.kindOf(portal.getUrl()) != PortalSite.Kind.STATEMENT) {
                call.reject("The statement is not showing.", "not-statement");
                return;
            }
            portal.evaluateJavascript(script, value -> {
                // The page may have moved on while the reader ran: only an answer from the
                // statement, on the allowed address, is taken.
                if (portal == null || site.kindOf(portal.getUrl()) != PortalSite.Kind.STATEMENT) {
                    call.reject("The statement is not showing.", "not-statement");
                    return;
                }
                resolveAnswer(call, value);
            });
        });
    }

    /**
     * Open the Offsetting Summary by its address in a hidden second WebView with the same
     * sign-in, run the page reader on its list as shown, and close it. → { json }
     */
    @PluginMethod
    public void readOffsetting(PluginCall call) {
        final String script = call.getString("script");
        ui.post(() -> {
            if (portal == null || script == null) { call.reject("Not open.", "not-open"); return; }
            if (reader != null) { call.reject("Already reading.", "busy"); return; }
            readerCall = call;
            readerScript = script;
            reader = new WebView(getContext());
            configure(reader);
            reader.setWebViewClient(new ReaderClient());
            reader.setWebChromeClient(new QuietChrome());
            reader.setVisibility(View.INVISIBLE);
            container.addView(reader, 0, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            readerTimeout = () -> finishReader(null, "timeout");
            ui.postDelayed(readerTimeout, READ_TIMEOUT_MS);
            reader.loadUrl(site.offsettingUrl());
        });
    }

    /** Close the screen: sign out of PartnerKonnect in the app and forget what was typed. */
    @PluginMethod
    public void close(PluginCall call) {
        ui.post(() -> {
            teardown();
            call.resolve();
        });
    }

    /** Signing out of Leyble Hub: the same, whether or not the screen is open. */
    @PluginMethod
    public void signOut(PluginCall call) {
        ui.post(() -> {
            teardown();
            call.resolve();
        });
    }

    @Override
    protected void handleOnDestroy() {
        teardown();
    }

    // ── The screen's WebView ─────────────────────────────────────────────────

    private void buildPortal() {
        WebView host = getBridge().getWebView();
        ViewGroup parent = (ViewGroup) host.getParent();
        container = new FrameLayout(getContext());
        container.setBackgroundColor(Color.WHITE);
        portal = new WebView(getContext());
        configure(portal);
        portal.setWebViewClient(new PortalClient());
        portal.setWebChromeClient(new QuietChrome());
        container.addView(portal, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        parent.addView(container, new ViewGroup.MarginLayoutParams(1, 1));
        container.setElevation(8f);
        place();
    }

    /** Put the WebView where the screen left space for it (CSS pixels → device pixels). */
    private void place() {
        if (container == null || bounds == null) return;
        WebView host = getBridge().getWebView();
        float d = host.getResources().getDisplayMetrics().density;
        ViewGroup.LayoutParams lp = container.getLayoutParams();
        if (!(lp instanceof ViewGroup.MarginLayoutParams)) return;
        ViewGroup.MarginLayoutParams m = (ViewGroup.MarginLayoutParams) lp;
        // A margin counts from inside the parent's padding (the system-bar inset on an
        // edge-to-edge layout), while getLeft/getTop count from its edge.
        ViewGroup parent = (ViewGroup) container.getParent();
        int padLeft = parent == null ? 0 : parent.getPaddingLeft();
        int padTop = parent == null ? 0 : parent.getPaddingTop();
        m.leftMargin = host.getLeft() - padLeft + (int) Math.round(bounds[0] * d);
        m.topMargin = host.getTop() - padTop + (int) Math.round(bounds[1] * d);
        m.width = Math.max(1, (int) Math.round(bounds[2] * d));
        m.height = Math.max(1, (int) Math.round(bounds[3] * d));
        container.setLayoutParams(m);
        container.setVisibility(shown ? View.VISIBLE : View.INVISIBLE);
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void configure(WebView w) {
        boolean debuggable = (getContext().getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        if (!debuggable) WebView.setWebContentsDebuggingEnabled(false);
        WebSettings s = w.getSettings();
        s.setJavaScriptEnabled(true); // the site's own buttons post back through JavaScript
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        //noinspection deprecation
        s.setAllowFileAccessFromFileURLs(false);
        //noinspection deprecation
        s.setAllowUniversalAccessFromFileURLs(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        //noinspection deprecation
        s.setSaveFormData(false);
        s.setGeolocationEnabled(false);
        s.setSupportMultipleWindows(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        s.setBuiltInZoomControls(true);
        s.setDisplayZoomControls(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            w.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        }
        w.setDownloadListener((url, ua, cd, mime, len) -> { /* nothing is downloaded */ });
        CookieManager.getInstance().setAcceptThirdPartyCookies(w, false);
    }

    /** A WebView's client that follows which page it is loading (PageLoad). */
    private abstract static class PageClient extends WebViewClient {
        final PageLoad pageLoad = new PageLoad();

        /** A request; when it is for the page itself, a new page is on its way. */
        void notePage(WebResourceRequest request) {
            if (request.isForMainFrame()) pageLoad.requested(request.getUrl().toString());
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            notePage(request);
            return null;
        }
    }

    private final class PortalClient extends PageClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            String url = request.getUrl().toString();
            if (site.isAllowed(url)) {
                notePage(request);
                if (request.isForMainFrame()) flow.onNavigationStarted();
                return false;
            }
            if (request.isForMainFrame()) openInBrowser(request.getUrl());
            return true;
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            notePage(request);
            // The sign-in page being submitted: read what the person typed before it goes.
            if (request.isForMainFrame() && "POST".equalsIgnoreCase(request.getMethod())
                    && site.isExactLoginPage(request.getUrl().toString())) {
                ui.post(PartnerKonnectPlugin.this::onLoginPosted);
            }
            return null;
        }

        @Override
        public void onPageStarted(WebView view, String url, Bitmap favicon) {
            cancelJudge();
            flow.onPageStarted();
            // A sign-in page loading again while the person had typed into it: a submit.
            if (site.isExactLoginPage(url) && seenUser != null && seenPass != null) onLoginPosted();
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (view != portal || url == null || !site.isAllowed(url) || pageLoad.hasFailed()) return;
            PortalSite.Kind kind = site.kindOf(url);
            if (kind != PortalSite.Kind.LOGIN) { seenUser = null; seenPass = null; }
            JSObject page = new JSObject();
            page.put("kind", kind.name().toLowerCase());
            notifyListeners("page", page);
            if (toStatement) {
                toStatement = false;
                // Through the portal home's link and into /arssc_new/: now the statement.
                if (kind == PortalSite.Kind.SIGNED_IN || kind == PortalSite.Kind.OFFSETTING) {
                    portal.loadUrl(site.statementUrl());
                }
            }
            act(flow.onPageFinished(url, vault.isDeviceSecure()), kind);
        }

        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            // Never bypassed.
            handler.cancel();
            if (pageLoad.isPage(error.getUrl())) loadFailed("tls");
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) loadFailed("network");
        }

        @Override
        public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
            if (request.isForMainFrame() && response.getStatusCode() >= 500) loadFailed("http");
        }

        /** The page did not load: during a tap, the tap ends; otherwise, say so. */
        private void loadFailed(String kind) {
            pageLoad.failed();
            SignInFlow.Action action = flow.onLoadError();
            if (action == SignInFlow.Action.NONE) loadError(kind);
            else act(action, null);
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            // PartnerKonnect's page crashing must not take the app with it.
            if (view == portal) {
                teardown();
                loadError("crashed");
            } else if (view == reader) {
                finishReader(null, "crashed");
            }
            return true;
        }
    }

    private final class ReaderClient extends PageClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (!site.isAllowed(request.getUrl().toString())) return true;
            notePage(request);
            return false;
        }

        @Override
        public void onPageFinished(WebView view, String url) {
            if (view != reader || readerScript == null) return;
            PortalSite.Kind kind = site.kindOf(url);
            if (kind == PortalSite.Kind.OFFSETTING) {
                view.evaluateJavascript(readerScript, value -> {
                    if (reader == null || site.kindOf(reader.getUrl()) != PortalSite.Kind.OFFSETTING) {
                        finishReader(null, "moved");
                    } else {
                        finishReader(value, null);
                    }
                });
            } else if (kind == PortalSite.Kind.LOGIN || kind == PortalSite.Kind.SESSION_EXPIRED) {
                finishReader(null, "signed-out");
            } else if (kind == PortalSite.Kind.NOT_ALLOWED) {
                finishReader(null, "not-allowed");
            }
        }

        @Override
        public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            handler.cancel();
            if (pageLoad.isPage(error.getUrl())) finishReader(null, "tls");
        }

        @Override
        public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) finishReader(null, "network");
        }

        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            finishReader(null, "crashed");
            return true;
        }
    }

    /** The page's console never reaches the phone's log. */
    private static final class QuietChrome extends WebChromeClient {
        @Override
        public boolean onConsoleMessage(ConsoleMessage consoleMessage) {
            return true;
        }
    }

    // ── Signing in ───────────────────────────────────────────────────────────

    private void act(SignInFlow.Action action, PortalSite.Kind kind) {
        switch (action) {
            case FILL_AND_SUBMIT:
                fillAndSubmit();
                break;
            case SAVED_LOGIN_WORKED:
                wipeFill();
                signInEvent("saved-worked", null);
                if (kind != PortalSite.Kind.STATEMENT) goToStatement();
                break;
            case WAIT_THEN_JUDGE:
                cancelJudge();
                judge = () -> {
                    judge = null;
                    act(flow.judgeLoginPageStayed(), PortalSite.Kind.LOGIN);
                };
                ui.postDelayed(judge, JUDGE_AFTER_MS);
                break;
            case SAVED_LOGIN_FAILED:
                // Turned down: stop, forget it, and let the person type. Never retried.
                wipeFill();
                if (userId != null) vault.forget(userId);
                signInEvent("saved-failed", null);
                if (kind != PortalSite.Kind.LOGIN && portal != null) portal.loadUrl(site.loginUrl());
                break;
            case SAVED_LOGIN_UNREACHED:
                cancelJudge();
                wipeFill();
                signInEvent("saved-unreached", null);
                break;
            case DISARMED:
                wipeFill();
                signInEvent("not-used", null);
                break;
            case OFFER_SAVE: {
                JSObject extra = new JSObject();
                extra.put("replacing", userId != null && vault.has(userId));
                signInEvent("typed-worked", extra);
                break;
            }
            case NEED_SCREEN_LOCK:
                wipeTyped();
                signInEvent("typed-worked-no-lock", null);
                break;
            case TYPED_FAILED:
                wipeTyped();
                signInEvent("typed-failed", null);
                break;
            case NONE:
            default:
                break;
        }
    }

    private void fillAndSubmit() {
        String user = fillUser;
        String pass = fillPass;
        wipeFill();
        if (portal == null || user == null || pass == null || !site.isExactLoginPage(portal.getUrl())) {
            flow.disarm();
            signInEvent("not-used", null);
            return;
        }
        // Checked again inside the page: exactly the sign-in page on the allowed origin.
        String script = "(function(o,u,p){var lp=location.pathname.toLowerCase();"
            + "if(location.origin!==o||(lp!=='/login.aspx'&&lp!=='/login'))return 'wrong-page';"
            + "var pw=document.querySelector('input[type=password]');if(!pw)return 'no-form';"
            + "var f=pw.form||document,ins=f.querySelectorAll('input'),uf=null,b=null;"
            + "for(var i=0;i<ins.length;i++){if(ins[i]===pw)break;var t=String(ins[i].type||'text').toLowerCase();"
            + "if(t==='text'||t==='email'||t==='tel')uf=ins[i];}"
            // The real sign-in page's Submit is an image button (input type=image).
            + "var bs=f.querySelectorAll('input[type=submit],input[type=image],button[type=submit],button:not([type])');"
            + "for(var j=0;j<bs.length;j++){var v=String(bs[j].value||bs[j].textContent||'').trim().toLowerCase();if(v==='submit'){b=bs[j];break;}}"
            + "if(!b&&bs.length===1)b=bs[0];if(!uf||!b)return 'no-form';"
            + "uf.value=u;pw.value=p;b.click();return 'submitted';})("
            + JSONObject.quote(site.loginOrigin()) + "," + JSONObject.quote(user) + "," + JSONObject.quote(pass) + ")";
        portal.evaluateJavascript(script, result -> {
            if (!"\"submitted\"".equals(result)) {
                // Nothing was submitted, so nothing was turned down: keep the saved login.
                flow.disarm();
                signInEvent("not-used", null);
            }
        });
    }

    /**
     * Open the statement. From the portal home (where a sign-in lands) the statement's
     * part of the site opens only through the home's own link, so its address is read off
     * the page and loaded, and the statement after it; anywhere else, the statement's
     * address straight away.
     */
    private void goToStatement() {
        if (portal == null) return;
        PortalSite.Kind kind = site.kindOf(portal.getUrl());
        if (kind == PortalSite.Kind.STATEMENT) return;
        if (kind != PortalSite.Kind.PORTAL_HOME) {
            toStatement = false;
            portal.loadUrl(site.statementUrl());
            return;
        }
        portal.evaluateJavascript(ENTRY_SCRIPT, value -> {
            if (portal == null || site.kindOf(portal.getUrl()) != PortalSite.Kind.PORTAL_HOME) return;
            String href = decodeString(value);
            if (href != null && site.isAppEntry(href)) {
                toStatement = true;
                portal.loadUrl(href);
            } else {
                toStatement = false;
                portal.loadUrl(site.statementUrl());
            }
        });
    }

    private static String decodeString(String value) {
        try {
            Object o = value == null ? null : new JSONTokener(value).nextValue();
            return o instanceof String && ((String) o).length() <= 2000 ? (String) o : null;
        } catch (JSONException e) {
            return null;
        }
    }

    /** The sign-in page was submitted: what the person typed is kept until it is judged. */
    private void onLoginPosted() {
        if (flow.state() != SignInFlow.State.TYPING) return;
        if (seenUser != null && seenPass != null) {
            typedUser = seenUser;
            typedPass = seenPass;
            flow.onLoginPosted();
        }
        captureTyped();
    }

    /** Read the sign-in page's two boxes (only while the person is typing there). */
    private void captureTyped() {
        if (portal == null || flow.state() != SignInFlow.State.TYPING) return;
        if (!site.isExactLoginPage(portal.getUrl())) return;
        portal.evaluateJavascript(CAPTURE_SCRIPT, value -> {
            String[] up = decodeLogin(value);
            if (up == null) return;
            seenUser = up[0];
            seenPass = up[1];
            if (flow.typedSubmitted()) {
                typedUser = up[0];
                typedPass = up[1];
            }
        });
    }

    private static String[] decodeLogin(String value) {
        try {
            Object o = new JSONTokener(value).nextValue();
            if (!(o instanceof String)) return null;
            JSONObject j = new JSONObject((String) o);
            String u = j.optString("u", "");
            String p = j.optString("p", "");
            if (u.isEmpty() || p.isEmpty() || u.length() > 200 || p.length() > 200) return null;
            return new String[] { u, p };
        } catch (JSONException e) {
            return null;
        }
    }

    private interface AuthResult {
        void ok(Cipher unlocked);
        void cancelled();
    }

    private void authenticate(String title, Cipher cipher, AuthResult result) {
        FragmentActivity activity = (FragmentActivity) getActivity();
        BiometricPrompt prompt = new BiometricPrompt(activity, ContextCompat.getMainExecutor(getContext()),
            new BiometricPrompt.AuthenticationCallback() {
                @Override
                public void onAuthenticationSucceeded(@NonNull BiometricPrompt.AuthenticationResult r) {
                    BiometricPrompt.CryptoObject co = r.getCryptoObject();
                    result.ok(co != null ? co.getCipher() : null);
                }

                @Override
                public void onAuthenticationError(int code, @NonNull CharSequence message) {
                    result.cancelled();
                }
            });
        int allowed = LoginVault.bindsToPrompt()
            ? BiometricManager.Authenticators.BIOMETRIC_STRONG | BiometricManager.Authenticators.DEVICE_CREDENTIAL
            : BiometricManager.Authenticators.BIOMETRIC_WEAK | BiometricManager.Authenticators.DEVICE_CREDENTIAL;
        BiometricPrompt.PromptInfo info = new BiometricPrompt.PromptInfo.Builder()
            .setTitle(title)
            .setSubtitle("Uses your fingerprint or screen lock")
            .setAllowedAuthenticators(allowed)
            .build();
        if (cipher != null) prompt.authenticate(info, new BiometricPrompt.CryptoObject(cipher));
        else prompt.authenticate(info);
    }

    // ── Helpers ──────────────────────────────────────────────────────────────

    private void finishReader(String value, String error) {
        PluginCall call = readerCall;
        readerCall = null;
        readerScript = null;
        if (readerTimeout != null) ui.removeCallbacks(readerTimeout);
        readerTimeout = null;
        if (reader != null) {
            WebView r = reader;
            reader = null;
            ui.post(() -> destroyWebView(r));
        }
        if (call == null) return;
        if (error != null) call.reject("The Offsetting Summary could not be read.", error);
        else resolveAnswer(call, value);
    }

    private void resolveAnswer(PluginCall call, String value) {
        try {
            Object o = value == null ? null : new JSONTokener(value).nextValue();
            if (!(o instanceof String)) { call.reject("The page gave no answer.", "no-answer"); return; }
            String json = (String) o;
            if (json.length() > MAX_ANSWER_CHARS) { call.reject("The page's answer is too large.", "too-large"); return; }
            JSObject out = new JSObject();
            out.put("json", json);
            call.resolve(out);
        } catch (JSONException e) {
            call.reject("The page's answer could not be read.", "bad-answer");
        }
    }

    private void signInEvent(String result, JSObject extra) {
        JSObject o = extra != null ? extra : new JSObject();
        o.put("result", result);
        notifyListeners("signIn", o);
    }

    private void loadError(String kind) {
        JSObject o = new JSObject();
        o.put("kind", kind);
        notifyListeners("loadError", o);
    }

    private void openInBrowser(Uri uri) {
        String scheme = uri.getScheme();
        if (!"https".equalsIgnoreCase(scheme) && !"http".equalsIgnoreCase(scheme)) return;
        try {
            Intent i = new Intent(Intent.ACTION_VIEW, uri);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        } catch (ActivityNotFoundException ignored) {
            // No browser: the address is simply not opened.
        }
    }

    private void cancelJudge() {
        if (judge != null) ui.removeCallbacks(judge);
        judge = null;
    }

    private void wipeFill() { fillUser = null; fillPass = null; }
    private void wipeTyped() { typedUser = null; typedPass = null; }

    private void resolveFlag(PluginCall call, String flag) {
        JSObject out = new JSObject();
        out.put(flag, true);
        call.resolve(out);
    }

    private static double[] readBounds(PluginCall call) {
        return new double[] {
            call.getDouble("x", 0d), call.getDouble("y", 0d),
            call.getDouble("width", 1d), call.getDouble("height", 1d),
        };
    }

    private static void destroyWebView(WebView w) {
        w.stopLoading();
        w.clearHistory();
        w.clearFormData();
        w.clearCache(true);
        ViewGroup p = (ViewGroup) w.getParent();
        if (p != null) p.removeView(w);
        w.destroy();
    }

    /**
     * Close everything and sign out of PartnerKonnect in the app: no WebView, no cookies,
     * no site storage, nothing typed or unlocked left in memory.
     *
     * The cookie store is the app's one shared store, so all of it is cleared. Leyble
     * Hub itself keeps no cookie it needs on the phone: the Android app signs in to its
     * own server with a token in Authorization: Bearer (api/client.js), never a cookie.
     */
    private void teardown() {
        ui.removeCallbacks(capture);
        toStatement = false;
        cancelJudge();
        wipeFill();
        wipeTyped();
        seenUser = null;
        seenPass = null;
        if (flow != null) flow.disarm();
        finishReader(null, "closed");
        if (portal != null) {
            WebView p = portal;
            portal = null;
            destroyWebView(p);
        }
        if (container != null) {
            ViewGroup parent = (ViewGroup) container.getParent();
            if (parent != null) parent.removeView(container);
            container = null;
        }
        CookieManager cookies = CookieManager.getInstance();
        cookies.removeSessionCookies(null);
        cookies.removeAllCookies(null);
        cookies.flush();
        for (String origin : site.origins()) WebStorage.getInstance().deleteOrigin(origin);
    }
}
