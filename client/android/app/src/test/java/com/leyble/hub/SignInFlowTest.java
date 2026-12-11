package com.leyble.hub;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** The sign-in safeguards: where a saved login is filled, how often, and what a no means. */
public class SignInFlowTest {

    private static final String LOGIN = "https://partnerkonnect.ccbp.com.ph:1007/login.aspx";
    private static final String HOME = "https://partnerkonnect.ccbp.com.ph/arssc_new/home.aspx";
    private static final String STATEMENT = "https://partnerkonnect.ccbp.com.ph/arssc_new/meps_ar_payment.aspx";
    private static final String EXPIRED = "https://partnerkonnect.ccbp.com.ph/arssc_new/SessionExpired.aspx";
    private static final String CHANGE_PASSWORD = "https://partnerkonnect.ccbp.com.ph/arssc_new/ChangePassword.aspx";

    private final SignInFlow flow = new SignInFlow(PortalSite.real());

    @Test
    public void fillsOnlyOnTheSignInPageOnTheAllowedAddress() {
        String[] notTheSignInPage = {
            HOME, STATEMENT, EXPIRED, CHANGE_PASSWORD,
            "https://partnerkonnect.ccbp.com.ph/login.aspx",            // port 443
            "http://partnerkonnect.ccbp.com.ph:1007/login.aspx",        // not https
            "https://partnerkonnect.example.com:1007/login.aspx",       // another host
            "https://partnerkonnect.ccbp.com.ph:1007/other/login.aspx", // another page
            null,
        };
        for (String url : notTheSignInPage) {
            SignInFlow f = new SignInFlow(PortalSite.real());
            f.arm();
            f.onPageStarted();
            assertEquals(String.valueOf(url), SignInFlow.Action.DISARMED, f.onPageFinished(url, true));
            assertEquals(0, f.submits());
            assertEquals(SignInFlow.State.TYPING, f.state());
            // And the tap is spent: the sign-in page loading afterwards gets nothing.
            assertEquals(SignInFlow.Action.NONE, f.onPageFinished(LOGIN, true));
            assertEquals(0, f.submits());
        }
    }

    @Test
    public void aPageAlreadyLoadingBeforeTheTapIsNeverFilled() {
        flow.arm();
        // What was on its way when the fingerprint was shown finishes now: not the tap's page.
        assertEquals(SignInFlow.Action.NONE, flow.onPageFinished(LOGIN, true));
        assertEquals(SignInFlow.Action.NONE, flow.onPageFinished(HOME, true));
        assertEquals(0, flow.submits());
        assertEquals(SignInFlow.State.ARMED, flow.state());
        // The sign-in page the tap asked for: filled, once.
        flow.onPageStarted();
        assertEquals(SignInFlow.Action.FILL_AND_SUBMIT, flow.onPageFinished(LOGIN, true));
        assertEquals(1, flow.submits());
    }

    @Test
    public void oneTapIsOneSubmit() {
        flow.arm();
        flow.onPageStarted();
        assertEquals(SignInFlow.Action.FILL_AND_SUBMIT, flow.onPageFinished(LOGIN, true));
        assertEquals(1, flow.submits());
        // The sign-in page again (a no, or the same page re-drawn) is never filled again.
        assertEquals(SignInFlow.Action.WAIT_THEN_JUDGE, flow.onPageFinished(LOGIN, true));
        assertEquals(SignInFlow.Action.WAIT_THEN_JUDGE, flow.onPageFinished(LOGIN, true));
        assertEquals(1, flow.submits());
        assertEquals(SignInFlow.Action.SAVED_LOGIN_WORKED, flow.onPageFinished(HOME, true));
        assertEquals(SignInFlow.Action.NONE, flow.onPageFinished(LOGIN, true));
        assertEquals(1, flow.submits());
        // A second tap is a second submit, and only one.
        flow.arm();
        flow.onPageStarted();
        assertEquals(SignInFlow.Action.FILL_AND_SUBMIT, flow.onPageFinished(LOGIN, true));
        assertEquals(SignInFlow.Action.SAVED_LOGIN_WORKED, flow.onPageFinished(STATEMENT, true));
        assertEquals(2, flow.submits());
    }

    @Test
    public void aTurnedDownLoginIsFailedAndNeverSubmittedAgain() {
        flow.arm();
        flow.onPageStarted();
        flow.onPageFinished(LOGIN, true);
        // The sign-in page came back and stayed: that is a no.
        assertEquals(SignInFlow.Action.WAIT_THEN_JUDGE, flow.onPageFinished(LOGIN, true));
        assertEquals(SignInFlow.Action.SAVED_LOGIN_FAILED, flow.judgeLoginPageStayed());
        assertEquals(SignInFlow.State.TYPING, flow.state());
        for (int i = 0; i < 3; i++) assertEquals(SignInFlow.Action.NONE, flow.onPageFinished(LOGIN, true));
        assertEquals(SignInFlow.Action.NONE, flow.judgeLoginPageStayed());
        assertEquals(1, flow.submits());
    }

    @Test
    public void anythingButASignedInPageAfterSubmitIsANo() {
        for (String url : new String[] { CHANGE_PASSWORD, EXPIRED, "https://example.com/error" }) {
            SignInFlow f = new SignInFlow(PortalSite.real());
            f.arm();
            f.onPageStarted();
            f.onPageFinished(LOGIN, true);
            assertEquals(url, SignInFlow.Action.SAVED_LOGIN_FAILED, f.onPageFinished(url, true));
            assertEquals(SignInFlow.Action.NONE, f.onPageFinished(LOGIN, true));
            assertEquals(1, f.submits());
        }
    }

    @Test
    public void aConnectionThatFailedAfterSubmitIsNotANo() {
        flow.arm();
        flow.onPageStarted();
        assertEquals(SignInFlow.Action.FILL_AND_SUBMIT, flow.onPageFinished(LOGIN, true));
        assertEquals(SignInFlow.Action.SAVED_LOGIN_UNREACHED, flow.onLoadError());
        assertEquals(SignInFlow.State.TYPING, flow.state());
        // The error page is drawn at the sign-in page's address: neither judged nor filled.
        assertEquals(SignInFlow.Action.NONE, flow.onPageFinished(LOGIN, true));
        assertEquals(SignInFlow.Action.NONE, flow.judgeLoginPageStayed());
        assertEquals(1, flow.submits());

        // The same once the sign-in page had come back and a redirect was on its way.
        SignInFlow f = new SignInFlow(PortalSite.real());
        f.arm();
        f.onPageStarted();
        f.onPageFinished(LOGIN, true);
        assertEquals(SignInFlow.Action.WAIT_THEN_JUDGE, f.onPageFinished(LOGIN, true));
        f.onNavigationStarted();
        assertEquals(SignInFlow.Action.SAVED_LOGIN_UNREACHED, f.onLoadError());
        assertEquals(SignInFlow.Action.NONE, f.judgeLoginPageStayed());
        assertEquals(1, f.submits());
    }

    @Test
    public void aSignInPageThatDidNotLoadIsNeverFilled() {
        flow.arm();
        assertEquals(SignInFlow.Action.SAVED_LOGIN_UNREACHED, flow.onLoadError());
        assertEquals(SignInFlow.Action.NONE, flow.onPageFinished(LOGIN, true));
        assertEquals(0, flow.submits());
        // With no tap under way, a page that did not load is not a sign-in matter.
        assertEquals(SignInFlow.Action.NONE, flow.onLoadError());
    }

    @Test
    public void aRedirectStillLoadingWhenTheWaitIsOverIsNotJudged() {
        flow.arm();
        flow.onPageStarted();
        flow.onPageFinished(LOGIN, true);
        assertEquals(SignInFlow.Action.WAIT_THEN_JUDGE, flow.onPageFinished(LOGIN, true));
        flow.onNavigationStarted(); // the page's script sends it on, on a slow connection
        assertEquals(SignInFlow.Action.NONE, flow.judgeLoginPageStayed());
        assertEquals(SignInFlow.State.SUBMITTED, flow.state());
        assertEquals(SignInFlow.Action.SAVED_LOGIN_WORKED, flow.onPageFinished(HOME, true));
        assertEquals(1, flow.submits());

        // A redirect that lands on the sign-in page again is still a no once it stays.
        SignInFlow f = new SignInFlow(PortalSite.real());
        f.arm();
        f.onPageStarted();
        f.onPageFinished(LOGIN, true);
        f.onPageFinished(LOGIN, true);
        f.onNavigationStarted();
        assertEquals(SignInFlow.Action.WAIT_THEN_JUDGE, f.onPageFinished(LOGIN, true));
        assertEquals(SignInFlow.Action.SAVED_LOGIN_FAILED, f.judgeLoginPageStayed());

        // A typed login sent on by a slow redirect is still offered for saving.
        SignInFlow t = new SignInFlow(PortalSite.real());
        t.onLoginPosted();
        assertEquals(SignInFlow.Action.WAIT_THEN_JUDGE, t.onPageFinished(LOGIN, true));
        t.onNavigationStarted();
        assertEquals(SignInFlow.Action.NONE, t.judgeLoginPageStayed());
        assertEquals(SignInFlow.Action.OFFER_SAVE, t.onPageFinished(HOME, true));
    }

    @Test
    public void aTypedLoginIsOfferedForSavingOnlyOnceItWorked() {
        assertEquals(SignInFlow.Action.NONE, flow.onPageFinished(LOGIN, true));
        flow.onLoginPosted();
        assertTrue(flow.typedSubmitted());
        assertEquals(SignInFlow.Action.WAIT_THEN_JUDGE, flow.onPageFinished(LOGIN, true));
        assertEquals(SignInFlow.Action.TYPED_FAILED, flow.judgeLoginPageStayed());
        assertFalse(flow.typedSubmitted());

        flow.onLoginPosted();
        assertEquals(SignInFlow.Action.OFFER_SAVE, flow.onPageFinished(HOME, true));
        assertEquals("asked once", SignInFlow.Action.NONE, flow.onPageFinished(STATEMENT, true));
        assertEquals(0, flow.submits());
    }

    @Test
    public void noScreenLockMeansNoOfferToSave() {
        flow.onLoginPosted();
        assertEquals(SignInFlow.Action.NEED_SCREEN_LOCK, flow.onPageFinished(HOME, false));
        assertFalse(flow.typedSubmitted());
    }

    @Test
    public void theAppsOwnFillIsNotTakenForTyping() {
        flow.arm();
        flow.onPageStarted();
        flow.onPageFinished(LOGIN, true);
        flow.onLoginPosted(); // the app's own Submit leaving the page
        assertFalse(flow.typedSubmitted());
        assertEquals(SignInFlow.Action.SAVED_LOGIN_WORKED, flow.onPageFinished(HOME, true));
        assertEquals(SignInFlow.Action.NONE, flow.onPageFinished(STATEMENT, true));
    }

    @Test
    public void typingADifferentLoginLeavesTheSavedOneUnused() {
        flow.arm();
        flow.disarm();
        assertEquals(SignInFlow.Action.NONE, flow.onPageFinished(LOGIN, true));
        assertEquals(0, flow.submits());
    }

    // The real site, as it answers: login.aspx redirects to /login, and a sign-in that
    // works lands on the portal home on the sign-in origin (/Default), not in /arssc_new/.
    private static final String REAL_LOGIN = "https://partnerkonnect.ccbp.com.ph:1007/login";
    private static final String PORTAL_HOME = "https://partnerkonnect.ccbp.com.ph:1007/Default";
    private static final String PORTAL_CHANGE_PASSWORD = "https://partnerkonnect.ccbp.com.ph:1007/cp.aspx";

    @Test
    public void theRealSignInPageAtItsFriendlyAddressGetsTheSavedLoginOnce() {
        flow.arm();
        flow.onPageStarted();
        assertEquals(SignInFlow.Action.FILL_AND_SUBMIT, flow.onPageFinished(REAL_LOGIN, true));
        assertEquals(SignInFlow.Action.WAIT_THEN_JUDGE, flow.onPageFinished(REAL_LOGIN, true));
        assertEquals(1, flow.submits());
        assertEquals(SignInFlow.Action.SAVED_LOGIN_FAILED, flow.judgeLoginPageStayed());
        assertEquals(SignInFlow.Action.NONE, flow.onPageFinished(REAL_LOGIN, true));
        assertEquals(1, flow.submits());
    }

    @Test
    public void landingOnThePortalHomeIsASignInThatWorked() {
        flow.arm();
        flow.onPageStarted();
        assertEquals(SignInFlow.Action.FILL_AND_SUBMIT, flow.onPageFinished(REAL_LOGIN, true));
        assertEquals(SignInFlow.Action.SAVED_LOGIN_WORKED, flow.onPageFinished(PORTAL_HOME, true));

        SignInFlow typed = new SignInFlow(PortalSite.real());
        typed.onLoginPosted();
        assertEquals(SignInFlow.Action.OFFER_SAVE, typed.onPageFinished(PORTAL_HOME, true));
    }

    @Test
    public void thePortalsChangePasswordPageIsNotASignInThatWorked() {
        flow.arm();
        flow.onPageStarted();
        assertEquals(SignInFlow.Action.FILL_AND_SUBMIT, flow.onPageFinished(REAL_LOGIN, true));
        assertEquals(SignInFlow.Action.SAVED_LOGIN_FAILED, flow.onPageFinished(PORTAL_CHANGE_PASSWORD, true));
    }
}
