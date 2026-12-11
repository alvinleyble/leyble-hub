package com.leyble.hub;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** Which address is the page itself, and whether its load failed. */
public class PageLoadTest {

    private static final String LOGIN = "https://partnerkonnect.ccbp.com.ph:1007/login.aspx";
    private static final String HOME = "https://partnerkonnect.ccbp.com.ph/arssc_new/home.aspx";

    private final PageLoad page = new PageLoad();

    @Test
    public void aCertificateErrorOnAnImageOrScriptIsNotThePage() {
        page.requested(LOGIN);
        assertFalse(page.isPage("https://partnerkonnect.ccbp.com.ph:1007/images/logo.gif"));
        assertFalse(page.isPage("https://partnerkonnect.ccbp.com.ph/arssc_new/scripts/menu.js"));
        assertFalse(page.isPage("https://cdn.example.com/jquery.js"));
        assertFalse(page.isPage(null));
        assertTrue(page.isPage(LOGIN));
        assertTrue("the same page, at a place in it", page.isPage(LOGIN + "#top"));
    }

    @Test
    public void afterARedirectThePageIsWhereItWent() {
        page.requested(LOGIN);
        page.requested(HOME);
        assertFalse(page.isPage(LOGIN));
        assertTrue(page.isPage(HOME));
    }

    @Test
    public void beforeAnyPageWasAskedForNothingIsThePage() {
        assertFalse(page.isPage(LOGIN));
        assertFalse(page.hasFailed());
    }

    @Test
    public void aFailedLoadStaysFailedUntilTheNextPageIsAskedFor() {
        page.requested(LOGIN);
        page.failed();
        assertTrue(page.hasFailed());
        page.requested(LOGIN);
        assertFalse(page.hasFailed());
    }
}
