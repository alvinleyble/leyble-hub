package com.leyble.hub;

/**
 * The page a WebView of the PartnerKonnect screen is loading or showing: the address it
 * was asked for, and whether that load failed. Plain Java (no Android), so its rules are
 * unit-tested on the JVM (PageLoadTest).
 *
 * A certificate error counts as the page failing only when it is for that address, never
 * for an image or script in the page; and the error page Android draws for a failed load
 * is not a page of the site.
 */
final class PageLoad {

    private volatile String url;
    private volatile boolean failed;

    /** The page itself was asked for (a load, a redirect): a new page is on its way. */
    void requested(String pageUrl) {
        url = withoutRef(pageUrl);
        failed = false;
    }

    void failed() { failed = true; }

    boolean hasFailed() { return failed; }

    /** Is this address the page itself, rather than an image, script or frame in it? */
    boolean isPage(String address) {
        return address != null && url != null && withoutRef(address).equals(url);
    }

    private static String withoutRef(String address) {
        if (address == null) return null;
        int hash = address.indexOf('#');
        return hash < 0 ? address : address.substring(0, hash);
    }
}
