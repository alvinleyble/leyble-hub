import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import NavIcon from '../../../components/layout/NavIcon';
import Button from '../../../components/ui/Button';
import { useToast } from '../../../components/ui/Toast';
import { useAuth } from '../../../context/AuthContext';
import { READER_SPECS, parseOffsetting, parseStatement } from '../../../utils/partnerKonnect.js';
import {
  buildReading, deviceKey, saveReading, sendPendingReadings,
} from '../../../offline/partnerKonnectReadings.js';
import { readerScript } from './pageReader.js';
import {
  closePortal, discardTypedLogin, onPortal, openPortal, openStatement, portalAvailable, readOffsettingPage,
  readStatementPage, saveTypedLogin, setPortalBounds, setPortalVisible, signInWithSaved, typeDifferentLogin,
} from './portal.js';
import { afterReading, createVisit, planReading, readingLine } from './visit.js';
import PartnerKonnectReadingView from './PartnerKonnectReadingView.jsx';
import PartnerKonnectCheckBar from './PartnerKonnectCheckBar.jsx';
import PartnerKonnectCheckList from './PartnerKonnectCheckList.jsx';
import { loadPartnerKonnectCheck } from '../../../offline/partnerKonnectCheck.js';

// The PartnerKonnect screen, from Incoming Supplies: Coca-Cola's live PartnerKonnect site
// in the middle (the native PartnerKonnectPlugin lays it over the space left here), and
// at the bottom the one-tap sign-in button, or — once the statement is read and saved —
// the PartnerKonnect check's bar: what PartnerKonnect asks against what the app works
// out it should ask, opening into the full list (GET /partnerkonnect/check).
//
// The app reads the statement by itself whenever it shows, and the Offsetting Summary
// once a visit; it saves each reading to Leyble Hub's server (or keeps it on the phone
// until it can). It never presses, ticks or changes anything on PartnerKonnect except
// signing in. The owners select rows there and pay at the bank; the app does not touch
// that.

const STATEMENT_SCRIPT = readerScript({ statement: READER_SPECS.statement });
const OFFSETTING_SCRIPT = readerScript({ offsetting: READER_SPECS.offsetting });

const LOAD_ERRORS = {
  tls: 'PartnerKonnect could not be opened safely.',
  network: 'PartnerKonnect could not be opened. Check the internet connection.',
  http: 'PartnerKonnect is not answering right now.',
  crashed: 'PartnerKonnect stopped. Close this screen and open it again.',
};

const OFFSETTING_FAILURES = {
  'signed-out': 'PartnerKonnect asked to sign in again',
  timeout: 'PartnerKonnect took too long',
  network: 'PartnerKonnect could not be reached',
  tls: 'PartnerKonnect could not be opened safely',
};

const SIGNED_IN_KINDS = new Set(['portal_home', 'statement', 'offsetting', 'signed_in']);

function useSlotBounds(slotRef, active) {
  const last = useRef('');
  const push = useCallback(() => {
    const el = slotRef.current;
    if (!el || !active) return;
    const r = el.getBoundingClientRect();
    const rect = { x: r.left, y: r.top, width: r.width, height: r.height };
    const key = JSON.stringify(rect);
    if (key === last.current) return;
    last.current = key;
    setPortalBounds(rect).catch(() => {});
  }, [slotRef, active]);
  useLayoutEffect(() => {
    if (!active) return undefined;
    push();
    window.addEventListener('resize', push);
    let ro = null;
    if (typeof ResizeObserver !== 'undefined' && slotRef.current) {
      ro = new ResizeObserver(push);
      ro.observe(slotRef.current);
    }
    return () => {
      window.removeEventListener('resize', push);
      ro?.disconnect();
    };
  }, [active, push, slotRef]);
  return push;
}

function SmallLink({ children, ...props }) {
  return (
    <button
      type="button"
      className="min-h-[48px] px-2 text-base font-semibold text-blue-700 underline underline-offset-2 rounded-lg
                 hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
      {...props}
    >
      {children}
    </button>
  );
}

/**
 * @param {Function} onClose
 * @param {Function} [onOpenSiv]  (bill) open that SIV, from the check's full list
 * @param {boolean}  [covered]    something of the app's is open over this screen (an SIV
 *                                opened from the check), so the site stays hidden; when
 *                                it closes, the check is worked out again
 */
export default function PartnerKonnectScreen({ onClose, onOpenSiv, covered = false }) {
  const { user } = useAuth();
  const { addToast } = useToast();
  const available = portalAvailable();
  const slotRef = useRef(null);

  const [opened, setOpened] = useState(false);
  const [saved, setSaved] = useState(false);
  const [pageKind, setPageKind] = useState(null);
  const [signingIn, setSigningIn] = useState(false);
  const [typingOther, setTypingOther] = useState(false);
  const [prompt, setPrompt] = useState(null); // 'save' | 'no-lock'
  const [replacing, setReplacing] = useState(false);
  const [savingLogin, setSavingLogin] = useState(false);
  const [notice, setNotice] = useState(null); // 'saved-failed' | 'saved-unreached' | 'unusable'
  const [loadError, setLoadError] = useState(null);
  const [reading, setReading] = useState(null);
  const [view, setView] = useState(null); // { kind: 'lines', reading } | { kind: 'check' }
  // The PartnerKonnect check: { data, fromCache, cachedAt }, or null before any is held.
  const [check, setCheck] = useState(null);

  const wasCoveredRef = useRef(covered);
  const visitRef = useRef(createVisit());
  const busyRef = useRef(false);
  const againRef = useRef(false);
  const lastOkRef = useRef(null);
  const offsettingRef = useRef(null);

  const signedIn = SIGNED_IN_KINDS.has(pageKind);

  // The check, fresh from the server or else the copy this phone held last.
  const refreshCheck = useCallback(async () => {
    try {
      setCheck(await loadPartnerKonnectCheck());
    } catch {
      // No connection and nothing held: the bar stays the plain reading line.
    }
  }, []);

  useSlotBounds(slotRef, available && opened);

  // Hide the site while the reading view, the check's list or an SIV covers it.
  useEffect(() => {
    if (available && opened) setPortalVisible(!view && !covered).catch(() => {});
  }, [available, opened, view, covered]);

  // An SIV opened from the check may have been corrected: once it closes, the check is
  // worked out again from the server. PartnerKonnect itself is not read again.
  useEffect(() => {
    if (wasCoveredRef.current && !covered) refreshCheck();
    wasCoveredRef.current = covered;
  }, [covered, refreshCheck]);

  const readNow = useCallback(async () => {
    if (busyRef.current) { againRef.current = true; return; }
    busyRef.current = true;
    try {
      do {
        againRef.current = false;
        let page;
        try {
          page = await readStatementPage(STATEMENT_SCRIPT);
        } catch (err) {
          if (err?.code === 'not-statement' || err?.code === 'not-open') break;
          page = { error: err?.code || 'no answer' };
        }
        const statement = parseStatement(page);
        const plan = planReading(visitRef.current, statement);
        if (!plan.save) {
          // Nothing new to keep; the line goes on showing the last reading.
          setReading(statement.ok ? lastOkRef.current : (r) => r);
          continue;
        }
        if (!lastOkRef.current) setReading({ status: 'reading' });
        let offsetting = null;
        if (plan.readOffsetting) {
          try {
            offsetting = parseOffsetting(await readOffsettingPage(OFFSETTING_SCRIPT));
          } catch (err) {
            offsetting = {
              outcome: 'failed', records: [], total_records: null,
              failure_reason: OFFSETTING_FAILURES[err?.code] || 'The Offsetting Summary could not be read',
            };
          }
          offsettingRef.current = offsetting;
        }
        const readAt = new Date();
        const body = buildReading({ statement, offsetting, readAt, deviceKey: await deviceKey() });
        visitRef.current = afterReading(visitRef.current, statement, { offsettingRead: Boolean(offsetting) });
        const shown = statement.ok
          ? { status: 'read', readAt, statement, offsetting: offsettingRef.current, documentCount: statement.documentCount }
          : { status: 'failed', readAt, reason: statement.reason, offsetting: offsettingRef.current };
        if (statement.ok) lastOkRef.current = shown;
        setReading(shown);
        const out = await saveReading(body);
        const sync = out.sent ? 'sent' : out.kept ? 'kept' : 'refused';
        if (statement.ok && sync !== 'refused') await refreshCheck();
        if (statement.ok) lastOkRef.current = { ...shown, sync };
        setReading((r) => (r && r.readAt === readAt ? { ...r, sync } : r));
      } while (againRef.current);
    } finally {
      busyRef.current = false;
    }
  }, [refreshCheck]);

  // Open the site on the sign-in page; close it (signing out) when the screen goes.
  // The saved login is per Leyble Hub user, so nothing opens until the user is known.
  const userId = user?.id ?? null;
  useEffect(() => {
    if (!available || userId === null) return undefined;
    let alive = true;
    const r = slotRef.current?.getBoundingClientRect();
    const rect = r ? { x: r.left, y: r.top, width: r.width, height: r.height } : { x: 0, y: 0, width: 1, height: 1 };
    const offs = [
      onPortal('page', ({ kind } = {}) => {
        setPageKind(kind);
        setLoadError(null);
        if (kind === 'statement') readNow();
      }),
      onPortal('signIn', (e = {}) => {
        switch (e.result) {
          case 'saved-worked':
            setSigningIn(false);
            setNotice(null);
            break;
          case 'saved-failed':
            setSigningIn(false);
            setSaved(false);
            setTypingOther(false);
            setNotice('saved-failed');
            break;
          case 'saved-unreached':
            setSigningIn(false);
            setNotice('saved-unreached');
            break;
          case 'not-used':
            setSigningIn(false);
            break;
          case 'typed-worked':
            setReplacing(Boolean(e.replacing));
            setPrompt('save');
            break;
          case 'typed-worked-no-lock':
            setPrompt('no-lock');
            break;
          default:
            break;
        }
      }),
      onPortal('loadError', ({ kind } = {}) => {
        setSigningIn(false);
        setLoadError(kind || 'network');
      }),
    ];
    openPortal(userId, rect)
      .then((s) => {
        if (!alive) return;
        setSaved(Boolean(s?.saved));
        setOpened(true);
      })
      .catch(() => { if (alive) setLoadError('network'); });
    sendPendingReadings().catch(() => {});
    return () => {
      alive = false;
      offs.forEach((off) => off());
      closePortal().catch(() => {});
    };
  }, [available, userId, readNow]);

  const tapSignIn = async () => {
    setSigningIn(true);
    setNotice(null);
    setLoadError(null);
    try {
      const r = await signInWithSaved();
      if (r?.started) return; // the 'signIn' event says how it went
      setSigningIn(false);
      if (r?.unusable || r?.noLogin) {
        setSaved(false);
        setNotice('unusable');
      } else if (r?.failed) {
        addToast("The saved login couldn't be unlocked.", 'error');
      }
    } catch {
      setSigningIn(false);
    }
  };

  const tapTypeOther = () => {
    setTypingOther(true);
    setNotice(null);
    typeDifferentLogin().catch(() => {});
  };

  const tapSave = async () => {
    setSavingLogin(true);
    try {
      const r = await saveTypedLogin();
      if (r?.saved) {
        setPrompt(null);
        setSaved(true);
        setTypingOther(false);
        addToast('Saved. Next time, sign in with one tap.', 'success');
      } else if (r?.needScreenLock) {
        setPrompt('no-lock');
      } else if (!r?.cancelled) {
        setPrompt(null);
        if (r?.failed) addToast("The login couldn't be saved.", 'error');
      }
    } catch {
      addToast("The login couldn't be saved.", 'error');
    } finally {
      setSavingLogin(false);
    }
  };

  const tapNotNow = () => {
    setPrompt(null);
    discardTypedLogin().catch(() => {});
  };

  const tapRetry = () => {
    setLoadError(null);
    typeDifferentLogin().catch(() => {});
  };

  // ── The bottom of the screen ───────────────────────────────────────────────

  let bottom;
  if (!available) {
    bottom = null;
  } else if (loadError) {
    bottom = (
      <div className="flex flex-wrap items-center justify-between gap-3" data-testid="pk-load-error">
        <p className="text-base font-semibold text-red-800">{LOAD_ERRORS[loadError] || LOAD_ERRORS.network}</p>
        <Button variant="secondary" onClick={tapRetry} data-testid="pk-retry">Try again</Button>
      </div>
    );
  } else if (prompt === 'save') {
    bottom = (
      <div data-testid="pk-save-question">
        <p className="text-base font-semibold text-slate-900">Save this login for one-tap sign-in on this phone?</p>
        {replacing && <p className="text-sm text-slate-700">It replaces the login saved before.</p>}
        <div className="mt-2 flex gap-3">
          <Button onClick={tapSave} loading={savingLogin} className="flex-1 sm:flex-none" data-testid="pk-save">Save</Button>
          <Button variant="secondary" onClick={tapNotNow} disabled={savingLogin} className="flex-1 sm:flex-none" data-testid="pk-not-now">
            Not now
          </Button>
        </div>
      </div>
    );
  } else if (prompt === 'no-lock') {
    bottom = (
      <div className="flex flex-wrap items-center justify-between gap-3" data-testid="pk-no-lock">
        <p className="text-base text-slate-900">Set a screen lock on this phone to use one-tap sign-in.</p>
        <Button variant="secondary" onClick={() => setPrompt(null)} data-testid="pk-no-lock-ok">OK</Button>
      </div>
    );
  } else if (signedIn && reading?.status === 'read' && check && (reading.sync === 'sent' || reading.sync === 'kept')) {
    bottom = (
      <PartnerKonnectCheckBar
        check={check.data}
        fromCache={check.fromCache}
        cachedAt={check.cachedAt}
        waiting={reading.sync === 'kept'}
        readingLine={readingLine(reading)}
        onOpen={() => setView({ kind: 'check' })}
      />
    );
  } else if (signedIn && reading) {
    const label = reading.status === 'reading'
      ? 'Reading the statement…'
      : reading.status === 'failed'
        ? "Couldn't read the statement"
        : readingLine(reading);
    bottom = (
      <div>
        <button
          type="button"
          onClick={() => reading.status !== 'reading' && setView({ kind: 'lines', reading })}
          className={`w-full min-h-[48px] rounded-lg px-4 py-2 text-left text-base font-semibold flex items-center justify-between gap-3
                      focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600
                      ${reading.status === 'failed'
            ? 'bg-amber-50 text-amber-950 border border-amber-300'
            : 'bg-emerald-50 text-emerald-950 border border-emerald-300'}`}
          data-testid="pk-reading-line"
        >
          <span className="min-w-0">{label}</span>
          {reading.status !== 'reading' && <NavIcon name="chevronRight" className="h-5 w-5 shrink-0" />}
        </button>
        {reading.sync === 'kept' && (
          <p className="mt-1 text-sm text-amber-900" data-testid="pk-reading-kept">
            Kept on this phone. It will be sent the next time this screen opens.
          </p>
        )}
      </div>
    );
  } else if (signedIn) {
    bottom = (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-base text-slate-900">Signed in to PartnerKonnect.</p>
        <Button variant="secondary" onClick={() => openStatement().catch(() => {})} data-testid="pk-open-statement">
          Open the statement
        </Button>
      </div>
    );
  } else {
    bottom = (
      <div className="space-y-2">
        {notice === 'saved-failed' && (
          <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-base text-amber-950" data-testid="pk-saved-failed">
            The saved login did not work and was forgotten. Type the login on the PartnerKonnect page above.
          </p>
        )}
        {notice === 'saved-unreached' && (
          <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-base text-amber-950" data-testid="pk-saved-unreached">
            Couldn't reach PartnerKonnect. Your saved login is kept; tap Sign in to try again.
          </p>
        )}
        {notice === 'unusable' && (
          <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-base text-amber-950" data-testid="pk-saved-unusable">
            The saved login can no longer be unlocked on this phone. Type the login on the PartnerKonnect page above.
          </p>
        )}
        {saved && !typingOther ? (
          <div className="flex flex-col items-center" data-testid="pk-one-tap">
            <Button onClick={tapSignIn} loading={signingIn} size="lg" className="w-full sm:w-auto sm:min-w-[320px]"
                    data-testid="pk-sign-in">
              {!signingIn && <NavIcon name="fingerprint" className="h-6 w-6" />}
              {signingIn ? 'Signing in…' : 'Sign in to PartnerKonnect'}
            </Button>
            <p className="mt-1 text-sm text-slate-600">Uses your fingerprint or screen lock</p>
            <SmallLink onClick={tapTypeOther} data-testid="pk-type-different">Type a different login</SmallLink>
          </div>
        ) : !notice && (
          <p className="text-base text-slate-800" data-testid="pk-type-hint">
            Type your PartnerKonnect login on the page above.
            {!saved && ' Once it works, you can save it for one-tap sign-in.'}
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 bg-white flex flex-col" role="dialog" aria-modal="true"
         aria-labelledby="pk-title" data-testid="pk-screen">
      <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-2 border-b border-slate-400 bg-white shrink-0">
        <h2 id="pk-title" className="text-xl font-bold text-slate-900 min-w-0">PartnerKonnect</h2>
        <button
          onClick={onClose} aria-label="Close PartnerKonnect"
          className="w-12 h-12 shrink-0 flex items-center justify-center rounded-lg text-slate-600 hover:text-slate-800
                     hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          data-testid="pk-close"
        >
          <NavIcon name="close" className="w-6 h-6" />
        </button>
      </div>

      <div className="relative flex-1 min-h-0">
        {/* The site is laid over this space by the native screen. */}
        <div ref={slotRef} className="absolute inset-0 flex items-center justify-center bg-slate-100 p-6" data-testid="pk-site-slot">
          <p className="text-base text-slate-700 text-center">
            {available ? 'Opening PartnerKonnect…' : 'PartnerKonnect opens here only in the Leyble Hub Android app.'}
          </p>
        </div>
        {view?.kind === 'check' && check && (
          <PartnerKonnectCheckList
            check={check.data}
            fromCache={check.fromCache}
            cachedAt={check.cachedAt}
            waiting={reading?.sync === 'kept'}
            onBack={() => setView(null)}
            onShowLines={reading ? () => setView({ kind: 'lines', reading, from: 'check' }) : undefined}
            onOpenSiv={onOpenSiv}
          />
        )}
        {view?.kind === 'lines' && (
          <PartnerKonnectReadingView
            reading={view.reading}
            onBack={() => setView(view.from === 'check' ? { kind: 'check' } : null)}
          />
        )}
      </div>

      {/* The check's list repeats the bar at its head, so the bar steps aside for it. */}
      {bottom && view?.kind !== 'check' && (
        <div className="shrink-0 border-t border-slate-300 bg-white px-4 sm:px-6 py-3" data-testid="pk-bottom">
          {bottom}
        </div>
      )}
    </div>
  );
}
