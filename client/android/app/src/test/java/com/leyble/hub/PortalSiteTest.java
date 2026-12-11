package com.leyble.hub;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** Which addresses the PartnerKonnect screen may show, and what each page is. */
public class PortalSiteTest {

    private final PortalSite real = PortalSite.real();

    @Test
    public void allowsOnlyHttpsOnTheRealHostAndItsTwoPorts() {
        assertTrue(real.isAllowed("https://partnerkonnect.ccbp.com.ph:1007/login.aspx"));
        assertTrue(real.isAllowed("https://partnerkonnect.ccbp.com.ph/arssc_new/meps_ar_payment.aspx"));
        assertTrue(real.isAllowed("https://partnerkonnect.ccbp.com.ph:443/arssc_new/x.aspx"));
        assertTrue(real.isAllowed("https://PARTNERKONNECT.ccbp.com.ph/arssc_new/"));

        assertFalse("http", real.isAllowed("http://partnerkonnect.ccbp.com.ph:1007/login.aspx"));
        assertFalse("http on 80", real.isAllowed("http://partnerkonnect.ccbp.com.ph/arssc_new/"));
        assertFalse("other port", real.isAllowed("https://partnerkonnect.ccbp.com.ph:8443/arssc_new/"));
        assertFalse("other host", real.isAllowed("https://ccbp.com.ph/"));
        assertFalse("look-alike", real.isAllowed("https://partnerkonnect.ccbp.com.ph.example.com/login.aspx"));
        assertFalse("user info", real.isAllowed("https://partnerkonnect.ccbp.com.ph@example.com/login.aspx"));
        assertFalse("file", real.isAllowed("file:///android_asset/index.html"));
        assertFalse("javascript", real.isAllowed("javascript:alert(1)"));
        assertFalse("null", real.isAllowed(null));
        assertFalse("garbage", real.isAllowed("not a url"));
    }

    @Test
    public void theSignInPageIsExactlyLoginAspxOnPort1007() {
        assertTrue(real.isExactLoginPage("https://partnerkonnect.ccbp.com.ph:1007/login.aspx"));
        assertTrue(real.isExactLoginPage("https://partnerkonnect.ccbp.com.ph:1007/Login.aspx?ReturnUrl=%2f"));
        assertFalse("port 443", real.isExactLoginPage("https://partnerkonnect.ccbp.com.ph/login.aspx"));
        assertFalse("http", real.isExactLoginPage("http://partnerkonnect.ccbp.com.ph:1007/login.aspx"));
        assertFalse("other page", real.isExactLoginPage("https://partnerkonnect.ccbp.com.ph:1007/default.aspx"));
        assertFalse("deeper", real.isExactLoginPage("https://partnerkonnect.ccbp.com.ph:1007/x/login.aspx"));
        assertFalse("other host", real.isExactLoginPage("https://example.com:1007/login.aspx"));
    }

    @Test
    public void tellsThePagesApart() {
        assertEquals(PortalSite.Kind.LOGIN, real.kindOf("https://partnerkonnect.ccbp.com.ph:1007/login.aspx"));
        assertEquals(PortalSite.Kind.STATEMENT,
            real.kindOf("https://partnerkonnect.ccbp.com.ph/arssc_new/meps_ar_payment.aspx"));
        assertEquals(PortalSite.Kind.OFFSETTING,
            real.kindOf("https://partnerkonnect.ccbp.com.ph/arssc_new/meps_ar_offsetting_summ.aspx"));
        assertEquals(PortalSite.Kind.SESSION_EXPIRED,
            real.kindOf("https://partnerkonnect.ccbp.com.ph/arssc_new/SessionExpired.aspx"));
        assertEquals(PortalSite.Kind.SIGNED_IN, real.kindOf("https://partnerkonnect.ccbp.com.ph/arssc_new/home.aspx"));
        assertEquals(PortalSite.Kind.OTHER,
            real.kindOf("https://partnerkonnect.ccbp.com.ph/arssc_new/ChangePassword.aspx"));
        assertEquals(PortalSite.Kind.OTHER, real.kindOf("https://partnerkonnect.ccbp.com.ph/elsewhere/page.aspx"));
        assertEquals(PortalSite.Kind.NOT_ALLOWED, real.kindOf("https://example.com/arssc_new/meps_ar_payment.aspx"));
        assertEquals("https://partnerkonnect.ccbp.com.ph:1007/login.aspx", real.loginUrl());
        assertEquals("https://partnerkonnect.ccbp.com.ph/arssc_new/meps_ar_payment.aspx", real.statementUrl());
        assertEquals("https://partnerkonnect.ccbp.com.ph/arssc_new/meps_ar_offsetting_summ.aspx", real.offsettingUrl());
    }

    @Test
    public void aTestSiteExistsOnlyInADebugBuildThatWasGivenOne() {
        assertFalse(PortalSite.choose(false, "http://10.0.2.2:18007", "http://10.0.2.2:18443").isTest());
        assertFalse(PortalSite.choose(true, "", "").isTest());
        assertFalse(PortalSite.choose(true, null, null).isTest());
        PortalSite test = PortalSite.choose(true, "http://10.0.2.2:18007", "http://10.0.2.2:18443");
        assertTrue(test.isTest());
        assertTrue(test.isExactLoginPage("http://10.0.2.2:18007/login.aspx"));
        assertFalse("the test site knows only itself",
            test.isAllowed("https://partnerkonnect.ccbp.com.ph:1007/login.aspx"));
        assertFalse(test.isAllowed("http://10.0.2.2:3000/api/v1/orders"));
    }

    @Test
    public void theRealSignInPageIsAlsoAtItsFriendlyAddress() {
        assertTrue(real.isExactLoginPage("https://partnerkonnect.ccbp.com.ph:1007/login"));
        assertTrue(real.isExactLoginPage("https://partnerkonnect.ccbp.com.ph:1007/Login?ReturnUrl=%2f"));
        assertFalse("port 443", real.isExactLoginPage("https://partnerkonnect.ccbp.com.ph/login"));
        assertFalse("deeper", real.isExactLoginPage("https://partnerkonnect.ccbp.com.ph:1007/x/login"));
        assertFalse("longer", real.isExactLoginPage("https://partnerkonnect.ccbp.com.ph:1007/loginx"));
        assertEquals(PortalSite.Kind.LOGIN, real.kindOf("https://partnerkonnect.ccbp.com.ph:1007/login"));
        assertEquals(PortalSite.Kind.SESSION_EXPIRED,
            real.kindOf("https://partnerkonnect.ccbp.com.ph/arssc_new/SessionExpired"));
    }

    @Test
    public void thePortalHomeIsSignedInAndItsLinkIsTheWayIntoTheStatement() {
        assertEquals(PortalSite.Kind.PORTAL_HOME, real.kindOf("https://partnerkonnect.ccbp.com.ph:1007/Default"));
        assertEquals(PortalSite.Kind.PORTAL_HOME, real.kindOf("https://partnerkonnect.ccbp.com.ph:1007/Default.aspx"));
        assertTrue(PortalSite.isSignedIn(PortalSite.Kind.PORTAL_HOME));
        assertEquals("the home's other pages are not", PortalSite.Kind.OTHER,
            real.kindOf("https://partnerkonnect.ccbp.com.ph:1007/cp.aspx"));
        assertEquals(PortalSite.Kind.OTHER, real.kindOf("https://partnerkonnect.ccbp.com.ph:1007/EditProfile.aspx"));
        assertEquals("only on the sign-in origin", PortalSite.Kind.OTHER,
            real.kindOf("https://partnerkonnect.ccbp.com.ph/Default"));

        assertTrue(real.isAppEntry("https://partnerkonnect.ccbp.com.ph/arssc_new/Default.aspx?t=a&m=b&s=c"));
        assertFalse("port 1007", real.isAppEntry("https://partnerkonnect.ccbp.com.ph:1007/arssc_new/Default.aspx?t=a"));
        assertFalse("http", real.isAppEntry("http://partnerkonnect.ccbp.com.ph/arssc_new/Default.aspx?t=a"));
        assertFalse("other page", real.isAppEntry("https://partnerkonnect.ccbp.com.ph/arssc_new/meps_ar_payment.aspx"));
        assertFalse("other host", real.isAppEntry("https://example.com/arssc_new/Default.aspx?t=a"));
        assertFalse(real.isAppEntry(null));
    }
}
