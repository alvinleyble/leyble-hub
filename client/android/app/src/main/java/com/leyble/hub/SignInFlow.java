package com.leyble.hub;

/**
 * The PartnerKonnect sign-in, as a small state machine with no Android in it, so its
 * safeguards are unit-tested on the JVM (SignInFlowTest):
 *
 *   - a saved login is filled only on exactly the sign-in page, on the allowed address;
 *   - one tap is one Submit, never more;
 *   - after that Submit, anything but a signed-in page means the saved login did not
 *     work: it is deleted and never submitted again by itself;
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
        /** A saved login was unlocked: the next sign-in page to load gets it, once. */
        ARMED,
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
    }

    /** "Type a different login", closing the screen, or anything that cancels a tap. */
    public void disarm() {
        state = State.TYPING;
        typedSubmitted = false;
    }

    /**
     * The sign-in page was submitted (a POST to it left the page). Only a submit the
     * person made counts as typed; the app's own fill is not.
     */
    public void onLoginPosted() {
        if (state == State.TYPING) typedSubmitted = true;
    }

    public boolean typedSubmitted() { return typedSubmitted; }

    /** A page finished loading in the screen. */
    public Action onPageFinished(String url, boolean deviceSecure) {
        PortalSite.Kind kind = site.kindOf(url);
        switch (state) {
            case ARMED:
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
                if (kind == PortalSite.Kind.LOGIN) return Action.WAIT_THEN_JUDGE;
                state = State.TYPING;
                return Action.SAVED_LOGIN_FAILED;
            case TYPING:
            default:
                if (!typedSubmitted) return Action.NONE;
                if (PortalSite.isSignedIn(kind)) {
                    typedSubmitted = false;
                    return deviceSecure ? Action.OFFER_SAVE : Action.NEED_SCREEN_LOCK;
                }
                if (kind == PortalSite.Kind.LOGIN) return Action.WAIT_THEN_JUDGE;
                typedSubmitted = false;
                return Action.TYPED_FAILED;
        }
    }

    /**
     * The sign-in page stayed after a Submit with no further navigation: the answer is
     * no. Called once the wait after {@link Action#WAIT_THEN_JUDGE} is over.
     */
    public Action judgeLoginPageStayed() {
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
