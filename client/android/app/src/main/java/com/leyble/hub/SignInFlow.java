package com.leyble.hub;

/**
 * The PartnerKonnect sign-in, as a small state machine with no Android in it, so its
 * safeguards are unit-tested on the JVM (SignInFlowTest):
 *
 *   - a saved login is filled only on exactly the sign-in page, on the allowed address,
 *     loaded after the tap (never a page that was already loading before it);
 *   - one tap is one Submit, never more;
 *   - after that Submit, any page PartnerKonnect serves that is not signed in means the
 *     saved login did not work: it is deleted and never submitted again by itself;
 *   - a connection that failed is not PartnerKonnect turning the login down: the saved
 *     login is kept, and nothing is submitted again until the next tap;
 *   - a login typed by the person is offered for saving only once it worked, and only
 *     on a phone with a secure screen lock.
 *
 * The flow never holds a login itself. PartnerKonnectPlugin keeps the values in memory
 * and does what each {@link Action} says.
 */
public final class SignInFlow {

    public enum State {
        /** The person types on PartnerKonnect's own page (or is already signed in). */
        TYPING,
        /** A saved login was unlocked and the sign-in page asked for; nothing has started loading since. */
        ARMED,
        /** The tap's page started loading: if it is the sign-in page, it gets the login, once. */
        LOADING,
        /** The saved login was filled and Submit pressed once: waiting for the answer. */
        SUBMITTED,
    }

    public enum Action {
        NONE,
        /** Fill the saved login into the sign-in page and press its Submit, once. */
        FILL_AND_SUBMIT,
        /** The saved login worked: open the statement. */
        SAVED_LOGIN_WORKED,
        /** The sign-in page came back after Submit; wait a moment for a redirect before judging. */
        WAIT_THEN_JUDGE,
        /** The saved login did not work: delete it, show the sign-in page for typing. */
        SAVED_LOGIN_FAILED,
        /** PartnerKonnect could not be reached during a tap: keep the saved login, say so. */
        SAVED_LOGIN_UNREACHED,
        /** A tap's page was not the sign-in page: the saved login is not used this time. */
        DISARMED,
        /** A typed login worked: ask to save it. */
        OFFER_SAVE,
        /** A typed login worked, but the phone has no secure screen lock: say so, keep nothing. */
        NEED_SCREEN_LOCK,
        /** A typed login did not work: forget what was typed. */
        TYPED_FAILED,
    }

    private final PortalSite site;
    private State state = State.TYPING;
    private boolean typedSubmitted;
    private boolean judging;
    private int submits;

    public SignInFlow(PortalSite site) {
        this.site = site;
    }

    public State state() { return state; }

    /** Submits pressed by the app since this flow began (for tests). */
    public int submits() { return submits; }

    /** A tap on "Sign in to PartnerKonnect", after the fingerprint or screen lock. */
    public void arm() {
        state = State.ARMED;
        typedSubmitted = false;
        judging = false;
    }

    /** "Type a different login", closing the screen, or anything that cancels a tap. */
    public void disarm() {
        state = State.TYPING;
        typedSubmitted = false;
        judging = false;
    }

    /**
     * The sign-in page was submitted (a POST to it left the page). Only a submit the
     * person made counts as typed; the app's own fill is not.
     */
    public void onLoginPosted() {
        if (state == State.TYPING) typedSubmitted = true;
    }

    public boolean typedSubmitted() { return typedSubmitted; }

    /** A page started loading in the screen. */
    public void onPageStarted() {
        if (state == State.ARMED) state = State.LOADING;
    }

    /** A page finished loading in the screen. */
    public Action onPageFinished(String url, boolean deviceSecure) {
        PortalSite.Kind kind = site.kindOf(url);
        judging = false;
        switch (state) {
            case ARMED:
                return Action.NONE;
            case LOADING:
                if (site.isExactLoginPage(url)) {
                    state = State.SUBMITTED;
                    submits++;
                    return Action.FILL_AND_SUBMIT;
                }
                // Never fill anywhere else: the tap is spent.
                state = State.TYPING;
                return Action.DISARMED;
            case SUBMITTED:
                if (PortalSite.isSignedIn(kind)) {
                    state = State.TYPING;
                    return Action.SAVED_LOGIN_WORKED;
                }
                if (kind == PortalSite.Kind.LOGIN) return waitThenJudge();
                state = State.TYPING;
                return Action.SAVED_LOGIN_FAILED;
            case TYPING:
            default:
                if (!typedSubmitted) return Action.NONE;
                if (PortalSite.isSignedIn(kind)) {
                    typedSubmitted = false;
                    return deviceSecure ? Action.OFFER_SAVE : Action.NEED_SCREEN_LOCK;
                }
                if (kind == PortalSite.Kind.LOGIN) return waitThenJudge();
                typedSubmitted = false;
                return Action.TYPED_FAILED;
        }
    }

    private Action waitThenJudge() {
        judging = true;
        return Action.WAIT_THEN_JUDGE;
    }

    /**
     * A navigation to an allowed address started in the screen (a redirect after the
     * sign-in page came back): the sign-in page did not stay, so there is nothing to judge
     * until the next page finishes.
     */
    public void onNavigationStarted() {
        judging = false;
    }

    /**
     * The screen's page failed to load (no connection, a certificate error, a server
     * error with no page). During a tap that is no answer at all: the tap is spent and the
     * saved login is kept.
     */
    public Action onLoadError() {
        if (state == State.TYPING) return Action.NONE;
        state = State.TYPING;
        judging = false;
        return Action.SAVED_LOGIN_UNREACHED;
    }

    /**
     * The sign-in page stayed after a Submit with no further navigation: the answer is
     * no. Called once the wait after {@link Action#WAIT_THEN_JUDGE} is over.
     */
    public Action judgeLoginPageStayed() {
        if (!judging) return Action.NONE;
        judging = false;
        if (state == State.SUBMITTED) {
            state = State.TYPING;
            return Action.SAVED_LOGIN_FAILED;
        }
        if (state == State.TYPING && typedSubmitted) {
            typedSubmitted = false;
            return Action.TYPED_FAILED;
        }
        return Action.NONE;
    }
}
