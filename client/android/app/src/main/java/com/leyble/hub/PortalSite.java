package com.leyble.hub;

import java.net.URI;
import java.net.URISyntaxException;
import java.util.Locale;

/**
 * Where PartnerKonnect is, and which of its addresses the app's PartnerKonnect screen
 * may show. Plain Java (no Android), so its rules are unit-tested on the JVM
 * (PortalSiteTest).
 *
 * The real site signs in on https://partnerkonnect.ccbp.com.ph:1007/login.aspx (which
 * redirects to /login), lands a sign-in on its portal home there (/Default), and keeps
 * the statement's pages on https://partnerkonnect.ccbp.com.ph/arssc_new/ (port 443),
 * entered through the portal home's link to /arssc_new/Default.aspx. Only
 * https, that host, and ports 1007 and 443 are allowed; anything else opens in the
 * phone's browser, never in the screen.
 *
 * A made-up copy for testing ({@link #forTest}) exists only in a debug build that was
 * built with PK_TEST_LOGIN_ORIGIN / PK_TEST_APP_ORIGIN set (see build.gradle): a release
 * build's BuildConfig carries empty strings, so it only ever knows the real address.
 */
public final class PortalSite {

    public enum Kind { LOGIN, SESSION_EXPIRED, PORTAL_HOME, STATEMENT, OFFSETTING, SIGNED_IN, OTHER, NOT_ALLOWED }

    public static final String REAL_LOGIN_ORIGIN = "https://partnerkonnect.ccbp.com.ph:1007";
    public static final String REAL_APP_ORIGIN = "https://partnerkonnect.ccbp.com.ph";

    private static final String LOGIN_PATH = "/login.aspx";
    // The real site answers /login.aspx with a redirect to /login (its friendly address),
    // and that is where the sign-in page is shown and posted back to.
    private static final String LOGIN_PATH_FRIENDLY = "/login";
    private static final String APP_PATH = "/arssc_new/";
    private static final String STATEMENT_PAGE = "meps_ar_payment.aspx";
    private static final String OFFSETTING_PAGE = "meps_ar_offsetting_summ.aspx";
    private static final String SESSION_EXPIRED_PAGE = "sessionexpired.aspx";
    private static final String SESSION_EXPIRED_FRIENDLY = "sessionexpired";
    // A sign-in that works lands on the portal's home on the sign-in origin (/Default).
    // The statement's part of the site (/arssc_new/) opens only through that home's
    // "View Invoices & Make Payments" link, to /arssc_new/Default.aspx with the session's
    // own query: loading the statement's address straight from the home is answered
    // with SessionExpired.aspx.
    private static final String PORTAL_HOME_PATH = "/default";
    private static final String PORTAL_HOME_PATH_ASPX = "/default.aspx";
    private static final String APP_ENTRY_PAGE = "default.aspx";

    private final Origin login;
    private final Origin app;

    private PortalSite(Origin login, Origin app) {
        this.login = login;
        this.app = app;
    }

    public static PortalSite real() {
        return new PortalSite(Origin.parse(REAL_LOGIN_ORIGIN), Origin.parse(REAL_APP_ORIGIN));
    }

    /** A made-up site for a debug build's tests, e.g. http://10.0.2.2:18007 and :18443. */
    public static PortalSite forTest(String loginOrigin, String appOrigin) {
        Origin l = Origin.parse(loginOrigin);
        Origin a = Origin.parse(appOrigin);
        if (l == null || a == null || !l.host.equals(a.host)) {
            throw new IllegalArgumentException("test site origins must share one host");
        }
        return new PortalSite(l, a);
    }

    /**
     * The site this build uses: the made-up one when a debug build was given one, the
     * real one otherwise. A release build always passes empty strings.
     */
    public static PortalSite choose(boolean debuggable, String testLogin, String testApp) {
        if (debuggable && testLogin != null && !testLogin.isEmpty() && testApp != null && !testApp.isEmpty()) {
            return forTest(testLogin, testApp);
        }
        return real();
    }

    public boolean isTest() {
        return !login.toString().equals(REAL_LOGIN_ORIGIN);
    }

    public String loginUrl() { return login + LOGIN_PATH; }
    public String statementUrl() { return app + APP_PATH + STATEMENT_PAGE; }
    public String offsettingUrl() { return app + APP_PATH + OFFSETTING_PAGE; }
    public String loginOrigin() { return login.toString(); }
    public String[] origins() { return new String[] { login.toString(), app.toString() }; }

    /** May the screen show this address? Only the site's two origins, nothing else. */
    public boolean isAllowed(String url) {
        Origin o = Origin.parse(url);
        return o != null && (o.equals(login) || o.equals(app));
    }

    /** Exactly the sign-in page, on the sign-in origin: the only page a login is filled on. */
    public boolean isExactLoginPage(String url) {
        Parsed p = Parsed.of(url);
        return p != null && p.origin.equals(login) && isLoginPath(p.path);
    }

    private static boolean isLoginPath(String path) {
        return LOGIN_PATH.equals(path) || LOGIN_PATH_FRIENDLY.equals(path);
    }

    /** The portal home's way into the statement's part of the site: /arssc_new/Default.aspx. */
    public boolean isAppEntry(String url) {
        Parsed p = Parsed.of(url);
        return p != null && p.origin.equals(app) && (APP_PATH + APP_ENTRY_PAGE).equals(p.path);
    }

    public Kind kindOf(String url) {
        Parsed p = Parsed.of(url);
        if (p == null || !(p.origin.equals(login) || p.origin.equals(app))) return Kind.NOT_ALLOWED;
        if (p.origin.equals(login) && isLoginPath(p.path)) return Kind.LOGIN;
        String last = p.path.substring(p.path.lastIndexOf('/') + 1);
        if (SESSION_EXPIRED_PAGE.equals(last) || SESSION_EXPIRED_FRIENDLY.equals(last)) return Kind.SESSION_EXPIRED;
        if (p.origin.equals(login) && (PORTAL_HOME_PATH.equals(p.path) || PORTAL_HOME_PATH_ASPX.equals(p.path))) {
            return Kind.PORTAL_HOME;
        }
        if (!p.origin.equals(app) || !p.path.startsWith(APP_PATH)) return Kind.OTHER;
        if (isLoginPath("/" + last)) return Kind.LOGIN;
        if (STATEMENT_PAGE.equals(last)) return Kind.STATEMENT;
        if (OFFSETTING_PAGE.equals(last)) return Kind.OFFSETTING;
        // A page asking for a new password is not a signed-in page: a saved login that
        // lands there did not simply work.
        if (last.contains("password") || last.contains("pwd")) return Kind.OTHER;
        return Kind.SIGNED_IN;
    }

    /** A signed-in page of the site: the portal home, the statement, the Offsetting Summary or another. */
    public static boolean isSignedIn(Kind k) {
        return k == Kind.PORTAL_HOME || k == Kind.STATEMENT || k == Kind.OFFSETTING || k == Kind.SIGNED_IN;
    }

    // ── Address parsing ──────────────────────────────────────────────────────

    private static final class Origin {
        final String scheme;
        final String host;
        final int port;

        Origin(String scheme, String host, int port) {
            this.scheme = scheme;
            this.host = host;
            this.port = port;
        }

        static Origin parse(String url) {
            Parsed p = Parsed.of(url);
            return p == null ? null : p.origin;
        }

        @Override public boolean equals(Object o) {
            if (!(o instanceof Origin)) return false;
            Origin x = (Origin) o;
            return scheme.equals(x.scheme) && host.equals(x.host) && port == x.port;
        }

        @Override public int hashCode() { return (scheme + host).hashCode() * 31 + port; }

        @Override public String toString() {
            boolean defaultPort = ("https".equals(scheme) && port == 443) || ("http".equals(scheme) && port == 80);
            return scheme + "://" + host + (defaultPort ? "" : ":" + port);
        }
    }

    private static final class Parsed {
        final Origin origin;
        final String path; // lower-cased

        Parsed(Origin origin, String path) {
            this.origin = origin;
            this.path = path;
        }

        static Parsed of(String url) {
            if (url == null) return null;
            URI u;
            try {
                u = new URI(url.trim());
            } catch (URISyntaxException e) {
                return null;
            }
            String scheme = u.getScheme() == null ? null : u.getScheme().toLowerCase(Locale.ROOT);
            if (!"https".equals(scheme) && !"http".equals(scheme)) return null;
            // No user info: "https://partnerkonnect.ccbp.com.ph@elsewhere/" is elsewhere.
            if (u.getRawUserInfo() != null) return null;
            String host = u.getHost() == null ? null : u.getHost().toLowerCase(Locale.ROOT);
            if (host == null || host.isEmpty()) return null;
            int port = u.getPort();
            if (port == -1) port = "https".equals(scheme) ? 443 : 80;
            String path = u.getPath() == null || u.getPath().isEmpty() ? "/" : u.getPath().toLowerCase(Locale.ROOT);
            return new Parsed(new Origin(scheme, host, port), path);
        }
    }
}
