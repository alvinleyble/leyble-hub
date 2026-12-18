import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import NavIcon from '../../../components/layout/NavIcon';
import Button from '../../../components/ui/Button';
import Spinner from '../../../components/ui/Spinner';
import { api } from '../../../api/client';
import { useToast } from '../../../components/ui/Toast';
import { checkIsOnline } from '../../../offline/status.js';
import { getCachedProducts } from '../../../offline/catalogue.js';
import { loadArticleMatches, loadArticleSuggestions } from '../../../offline/articleMatches.js';
import { logSivIntoTruckload, queuedPapers } from '../../../offline/truckloads.js';
import { keepPhotos, loadSession, removeSession, saveSession } from '../../../offline/paperPhotos.js';
import { drainOutbox } from '../../../offline/outbox.js';
import { articleKey } from '../../../utils/sivTotals.js';
import { applyMatches } from '../DeliveryFormModal.jsx';
import ArticleMatchModal from '../ArticleMatchModal';
import { loadEmptySizes } from '../../../offline/emptySizes.js';
import { loadEmptiesDeposits } from '../../../offline/emptiesDeposits.js';
import { applyEmptiesDeposits } from '../sivForm.js';
import { TruckloadDayDialog, fmtDay } from '../TruckloadDialogs.jsx';
import { plural, truckloadNumber } from '../truckloadStatus.js';
import {
  addPhotos, answerDay, applyAnswers, canFinish, confirmSession, confirmWaitsOn, enteredWhere, finished, goOnWithoutSecond, matchQuestions,
  newSession, pagesToDiscard, setTally, wentOnWithout,
  paperKeptUntil, readWaiting, rebuild, removePage, resumeSession, reviewState,
} from './photoSession.js';
import { chooseValue } from './reviewMarks.js';
import {
  discardServerPhotos, forgetSecondReadings, loadSeconds, retrySecondReadings, runSecondReadings, subscribeSecondReadings,
} from '../../../offline/secondReadings.js';
import {
  closeSessionSet, dropEnteredPapers, dropLostSession, joinMissingPages, photosKeptForYears, runPhotoSets, sessionOffScreen,
  sessionOnScreen, stillHeld,
} from '../../../offline/photoSets.js';
import { missingPageWants, stillMissing, withJoinedPages } from './pageJoin.js';
import { cleanDuplicates, enteredRemovedWords } from './enteredDuplicates.js';
import { isSmallPhoto, pickPhotos, photoSrc, readerAvailable, screenTurn, takePhoto } from './textReader.js';
import { SivReviewCard } from './ReviewPaperCard.jsx';
import PhotoViewer from './PhotoViewer.jsx';
import { RemovedPhotos } from './PaperPhotos.jsx';
import PhotoCheck from './PhotoCheck.jsx';
import { chosenCheck } from './photoCheck.js';
import { arOnDevice, enteredMatchingAr, placeByStanding, takeMatchingReturns } from './arStanding.js';
import { AgreedGroup } from './ArStandingLine.jsx';
import { expireOldPhotos, holdOpenSession } from '../../../offline/photoExpiry.js';
import { manilaDay } from '../../../utils/sivArchive.js';
import { countsStock } from '../../../utils/stockStart.js';

// Papers by photo: a set of photos — opened from "To enter" (offline/photoSets.js), or
// taken here inside a truckload — every page in any order, one truck's or a whole dump
// of them; each is read on the device; then ONE review screen lists each SIV
// as read, every doubt marked. The day each truck came is never asked (its SIVs' printed
// date minus one); only a truck nobody could date is marked, alone. Confirm enters every
// clean SIV, each into the truckload of its Load No; the rest stay here for the same
// Confirm once they are clean. A load manifest page is set aside in one line. Nothing is
// entered and no stock moves until Confirm. The logic is in photoSession.js; this file
// is the screen.

// A missing page not found yet in the other sets is asked about again this often, so many
// times, while those sets are read ahead.
const JOIN_AGAIN_MS = 30_000;
const JOIN_TRIES = 6;

const SECTION = 'px-4 sm:px-6 py-5 border-b border-slate-300 bg-white';
const SECTION_TITLE = 'text-sm font-bold text-slate-600 uppercase tracking-widest';

const REFUSAL = {
  'not-paper': 'This is not an SIV or a load manifest. Take it again, straight on, with the whole page in the photo.',
  failed: 'This photo could not be read. Take it again.',
};

function pageCaption(page, view, setAside = []) {
  if (page.state === 'waiting') return { text: 'Waiting to be read', tone: 'text-slate-700' };
  if (page.state === 'reading') return { text: 'Reading…', tone: 'text-blue-800 font-semibold' };
  if (page.state === 'refused' || page.state === 'failed') return { text: REFUSAL[page.refusal] || REFUSAL.failed, tone: 'text-red-800 font-semibold' };
  if (setAside.some((m) => m.pageIds.includes(page.id))) return { text: 'Load manifest — set aside', tone: 'text-slate-700' };
  const paper = view.find((v) => v.paper.pageIds.includes(page.id))?.paper;
  const counter = (paper?.pages || []).find((p) => p.id === page.id);
  const pg = counter?.of > 1 ? ` · page ${counter.n ?? '?'} of ${counter.of}` : '';
  if (!paper) return { text: 'Photographed twice — counted once', tone: 'text-slate-700' };
  return { text: `SIV ${paper.form.delivery_no || '(Delivery No not read)'}${pg}`, tone: 'text-slate-800' };
}

/**
 * @param {string}   [sessionId]   an unfinished session to resume
 * @param {object}   [target]      the truckload, when opened inside one
 * @param {object[]} truckloads    the Incoming list (merged with waiting papers)
 * @param {Function} findDuplicate (exceptId) → (deliveryNoKey) → SIV already holding it
 * @param {object}   [arCheck]     the AR as this device last read it (GET /partnerkonnect/check):
 *                                 a Delivery No read one digit off a bill on it is put right or asked
 * @param {string}   [start]       'camera' or 'pick': opened from "+ New SIV", go straight
 *                                 into taking a photo or choosing photos, once
 */
export default function PhotoFillScreen({ sessionId = null, target = null, truckloads = [],
  findDuplicate, arCheck = null, start = null, onClose, onChanged }) {
  const { addToast } = useToast();
  const [session, setSessionState] = useState(null);
  const ref = useRef(null);
  const saveTimer = useRef(null);
  const readingRun = useRef(false);
  const [products, setProducts] = useState([]);
  const [matches, setMatches] = useState(new Map());
  // The owner's suggested pairs (migration 069): offered first in the question, never applied.
  const [suggestions, setSuggestions] = useState(new Map());
  const [question, setQuestion] = useState(null);
  const [askDay, setAskDay] = useState(null); // a truck marked for its day
  // What the last Confirm entered while papers remain: { entered, waiting }.
  const [lastTap, setLastTap] = useState(null);
  const [viewer, setViewer] = useState(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [discarding, setDiscarding] = useState(false);
  const [adding, setAdding] = useState(false);
  // The remembered sizes of empties that go back (migration 055), shared by every SIV here.
  const [sizes, setSizes] = useState(new Map());
  // The remembered deposit of each code in the printed EMPTIES block (migration 066).
  const [deposits, setDeposits] = useState(new Map());
  // How many of those two lists have loaded: the cards are sorted again as each comes in.
  const [loadedLists, setLoadedLists] = useState(0);
  // The second readings of the pages: { records, serverOff } (offline/secondReadings.js).
  const [seconds, setSeconds] = useState(null);
  const secondsRef = useRef(null);
  // The server keeps photos for years (R2, ADR 0026): no "Photo kept until" on a card.
  const [keptForYears, setKeptForYears] = useState(false);
  useEffect(() => { photosKeptForYears().then(setKeptForYears).catch(() => {}); }, []);

  // ── The session: held in a ref so the reading loop always works on the latest ──
  // Every session this screen has had open: its set stays open while the screen is.
  const onScreen = useRef(new Set());
  useEffect(() => () => sessionOffScreen([...onScreen.current]), []);
  const persist = useCallback((s, { now = false } = {}) => {
    clearTimeout(saveTimer.current);
    if (s?.id && !onScreen.current.has(s.id)) { onScreen.current.add(s.id); sessionOnScreen(s.id); }
    // A session thrown away or entered is never saved again.
    if (!s || s._done) return Promise.resolve(s);
    // Nothing is kept for a session with no photo: leaving it costs nothing, and one kept
    // earlier whose last photo was just removed leaves the Incoming list.
    if (!s.pages.length) return removeSession(s.id).then(() => s);
    if (now) return saveSession(s);
    saveTimer.current = setTimeout(() => {
      if (ref.current?.pages?.length && !ref.current._done) saveSession(ref.current).catch(() => {});
    }, 300);
    return Promise.resolve(s);
  }, []);
  const update = useCallback(async (fn, opts) => {
    ref.current = fn(ref.current);
    setSessionState(ref.current);
    await persist(ref.current, opts);
    return ref.current;
  }, [persist]);

  useEffect(() => {
    let alive = true;
    let release = () => {};
    (async () => {
      // A photo past its fourteen days goes first, its waiting paper with it (ADR 0023).
      if (sessionId) await expireOldPhotos().catch(() => {});
      const held = sessionId ? await loadSession(sessionId) : null;
      const s = held ? resumeSession(held) : newSession(target);
      if (!alive) return;
      ref.current = s;
      setSessionState(s);
      // From here the screen holds the set: Incoming's own pass leaves it alone.
      release = holdOpenSession(s.id);
    })();
    return () => { alive = false; release(); };
  }, [sessionId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Flush a pending save when the screen goes away.
  useEffect(() => () => {
    clearTimeout(saveTimer.current);
    if (ref.current?.pages?.length && !ref.current._done) saveSession(ref.current).catch(() => {});
  }, []);

  // Products for the match question, and the remembered matches.
  useEffect(() => {
    api.get('/products').then((p) => p.filter((x) => x.is_active)).catch(() => getCachedProducts())
      .then(setProducts).catch(() => {});
    loadArticleMatches().then(setMatches).catch(() => {});
    loadArticleSuggestions().then(setSuggestions).catch(() => {});
    loadEmptySizes().then((m) => { setSizes(m); setLoadedLists((n) => n + 1); }).catch(() => {});
    loadEmptiesDeposits().then((m) => { setDeposits(m); setLoadedLists((n) => n + 1); }).catch(() => {});
  }, []);
  const productById = useMemo(() => new Map(products.map((p) => [String(p.id), p])), [products]);

  // Read whatever is waiting, one page at a time.
  const runReading = useCallback(async () => {
    if (readingRun.current) return;
    readingRun.current = true;
    try {
      await readWaiting({
        get: () => ref.current,
        update: (fn) => update(fn, { now: true }),
      }, { seconds: () => secondsRef.current });
    } finally {
      readingRun.current = false;
    }
  }, [update]);
  useEffect(() => {
    if (session?.pages.some((p) => p.state === 'waiting') && readerAvailable()) runReading();
  }, [session, runReading]);

  // Every read page also goes to the server, in the background (offline/secondReadings.js):
  // its photo is kept there and an SIV page comes back read a second time. The papers are
  // rebuilt as each answer lands.
  useEffect(() => {
    let alive = true;
    const reload = () => loadSeconds().then((sec) => { if (alive) setSeconds(sec); }).catch(() => {});
    reload();
    const off = subscribeSecondReadings(reload);
    return () => { alive = false; off(); };
  }, []);
  const loaded = Boolean(session);
  // The remembered article matches ride with the second readings: of two real-looking
  // article numbers the readers differ on, a known one fills the box (secondRead.js).
  const secondsKnown = useMemo(() => (seconds ? { ...seconds, known: matches } : null), [seconds, matches]);
  useEffect(() => {
    secondsRef.current = secondsKnown;
    if (secondsKnown && loaded && ref.current && !ref.current._done) update((s) => rebuild(s, secondsKnown));
  }, [secondsKnown, loaded, update]);
  const readPages = (session?.pages || []).filter((p) => p.state === 'read').map((p) => p.id).join(',');
  useEffect(() => { if (readPages) runSecondReadings().catch(() => {}); }, [readPages]);
  // Opening the screen asks again for the pages whose second reading stopped, once —
  // never one the person chose to go on without (they tap Try again for that).
  const retriedOnOpen = useRef(false);
  useEffect(() => {
    if (retriedOnOpen.current || !session || !seconds) return;
    retriedOnOpen.current = true;
    const without = wentOnWithout(session);
    const stopped = session.pages.filter((p) => seconds.records.get(p.id)?.state === 'stopped' && !without.has(p.id)).map((p) => p.id);
    if (stopped.length) retrySecondReadings(stopped).catch(() => {});
  }, [session, seconds]);

  // Remembered matches go onto the papers as they are read — including the lines a
  // later page adds to an SIV already on screen, so this keys on the unmatched lines.
  const paperIds = (session?.papers || []).map((p) => `${p.id}:${p.kind === 'siv'
    ? p.form.lines.filter((l) => l.article_no && !l.product_id).map((l) => l.article_no).join(',') : ''}`).join('|');
  useEffect(() => {
    if (!ref.current || !matches.size) return;
    let changed = false;
    const papers = ref.current.papers.map((p) => {
      if (p.kind !== 'siv' || p.entered) return p;
      const lines = applyMatches(p.form.lines, matches);
      if (lines.some((l, i) => l.product_id !== p.form.lines[i].product_id)) { changed = true; return { ...p, form: { ...p.form, lines } }; }
      return p;
    });
    if (changed) update((s) => ({ ...s, papers }));
  }, [paperIds, matches, update]);

  // A remembered deposit goes onto each EMPTIES row whose deposit the paper did not give.
  const emptiesIds = (session?.papers || []).map((p) => `${p.id}:${p.kind === 'siv'
    ? (p.form.empties || []).filter((e) => e.code && !String(e.deposit_per_case ?? '').trim()).map((e) => e.code).join(',') : ''}`).join('|');
  useEffect(() => {
    if (!ref.current || !deposits.size) return;
    let changed = false;
    const papers = ref.current.papers.map((p) => {
      if (p.kind !== 'siv' || p.entered) return p;
      const empties = applyEmptiesDeposits(p.form.empties, deposits);
      if (empties.some((e, i) => e !== p.form.empties[i])) { changed = true; return { ...p, form: { ...p.form, empties } }; }
      return p;
    });
    if (changed) update((s) => ({ ...s, papers }));
  }, [emptiesIds, deposits, update]);

  const dupFinder = useMemo(() => (findDuplicate ? findDuplicate(null) : null), [findDuplicate]);
  const state = useMemo(() => (session ? reviewState(session, { truckloads, findDuplicate: dupFinder, arCheck }) : null),
    [session, truckloads, dupFinder, arCheck]);

  // Returns read from the paper that make an SIV match what the AR asks, clean or not,
  // are used by the app, without the tap (arStanding.js) — once per paper: a person's
  // removal or change of them stands.
  useEffect(() => {
    if (!session || !state || session._done || !arOnDevice(arCheck)) return;
    if (takeMatchingReturns(session, state, { sizes, arCheck }) === session) return;
    update((s) => takeMatchingReturns(s, reviewState(s, { truckloads, findDuplicate: dupFinder, arCheck }), { sizes, arCheck }));
  }, [session, state, sizes, arCheck, truckloads, dupFinder, update]);

  // A set from "To enter", once read: a paper that is an SIV already entered, nothing in
  // doubt, is taken out of the set without asking (enteredDuplicates.js; the server checks
  // it again). Usually done before the set was opened (offline/readAhead.js); this is the
  // same for a set read here. Each paper is asked about once; without a connection it
  // simply stays, as before. A set left with nothing is closed by the server.
  const dropAsked = useRef(new Set());
  useEffect(() => {
    if (!session || !state || session._done || !session.set?.id || state.stillReading || !seconds) return;
    if (!checkIsOnline()) return;
    const found = cleanDuplicates(session, state, { findDuplicate: dupFinder, records: seconds.records })
      .filter((f) => !dropAsked.current.has(f.paper.id));
    if (!found.length) return;
    found.forEach((f) => dropAsked.current.add(f.paper.id));
    (async () => {
      const out = await dropEnteredPapers(session.set, found);
      // Not asked: a photo of this set is still on its way up from this device. Asked
      // again once the screen changes with every photo in.
      if (out?.sending) found.forEach((f) => dropAsked.current.delete(f.paper.id));
      if (!out?.removed.length || !ref.current || ref.current._done) return;
      const gone = new Set(out.removed);
      const pageIds = ref.current.pages.filter((pg) => gone.has(pg.photo_id)).map((pg) => pg.id);
      let next = ref.current;
      for (const id of pageIds) next = await removePage(next, id, secondsRef.current);
      await forgetSecondReadings(pageIds).catch(() => {});
      next = { ...next, enteredRemoved: (next.enteredRemoved || 0) + out.count };
      // Only with no page left here: a page the server never had (added just now) is
      // never deleted because the set closed without it.
      if (!next.pages.length) {
        // Nothing left to enter: the set is closed, and leaves "To enter".
        clearTimeout(saveTimer.current);
        ref.current = { ...next, _done: true };
        await dropLostSession(next);
        addToast(`${enteredRemovedWords(out.count)} Nothing is left to enter.`, 'success');
        onClose();
        return;
      }
      holdPlaces();
      await update(() => next, { now: true });
    })().catch(() => {});
  }, [session, state, seconds, dupFinder]); // eslint-disable-line react-hooks/exhaustive-deps

  // A page of an SIV here that waits in another set in "To enter" (one SIV photographed
  // in two goes) comes into this set by itself (pageJoin.js; the server moves it). A page
  // still missing after the answer — the other set not read yet, or its photos still
  // arriving — is asked about again a little later, a few times. Confirm, Finish and
  // throwing the set away wait for a join under way (joinRun): the server may already
  // have moved the page into this set.
  const joinAsked = useRef(new Set()); // want keys asked and not to be asked again yet
  const joinTries = useRef(new Map()); // want key → times asked
  const joinRun = useRef(null);
  const [joinTick, setJoinTick] = useState(0);
  const joinTimers = useRef([]);
  useEffect(() => () => joinTimers.current.forEach(clearTimeout), []);
  useEffect(() => {
    if (!session || !state || session._done || !session.set?.id || state.stillReading || joinRun.current) return;
    if (!checkIsOnline()) return;
    const wants = missingPageWants(session).filter((w) => !joinAsked.current.has(w.key));
    if (!wants.length) return;
    wants.forEach((w) => { joinAsked.current.add(w.key); joinTries.current.set(w.key, (joinTries.current.get(w.key) || 0) + 1); });
    const run = (async () => {
      const out = await joinMissingPages(session, wants);
      if (out?.joined.length && ref.current && !ref.current._done) {
        await update((s) => withJoinedPages(s, out.joined), { now: true });
        onChanged?.();
      }
      if (!ref.current || ref.current._done) return;
      const again = stillMissing(wants, ref.current).filter((w) => (joinTries.current.get(w.key) || 0) < JOIN_TRIES);
      if (!again.length) return;
      joinTimers.current.push(setTimeout(() => {
        again.forEach((w) => joinAsked.current.delete(w.key));
        setJoinTick((n) => n + 1);
      }, JOIN_AGAIN_MS));
    })().catch(() => {});
    joinRun.current = run;
    run.finally(() => { if (joinRun.current === run) joinRun.current = null; setJoinTick((n) => n + 1); });
  }, [session, state, joinTick]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Wait for a join under way; true when it brought a page in (the session changed under the tap). */
  const joinSettled = async (s) => {
    if (!joinRun.current) return false;
    await joinRun.current;
    return (ref.current?.pages?.length || 0) !== (s?.pages?.length || 0);
  };

  // Where each card sits, sorted by its standing against the AR (placeByStanding). The
  // list sorts itself until a person changes something on the screen — a size chosen,
  // Returns used, a value typed, a mark accepted, a card left out — and from then each
  // card is held in its place until something comes in: a photo read or removed, a
  // second reading, a Confirm, a newer reading of the AR, the remembered matches, sizes
  // or deposits loading. A size chosen that made an SIV match the AR used to send its
  // card into the closed "Match the AR" group, and the screen showed another SIV.
  const pagesSig = (session?.pages || []).map((p) => `${p.id}:${p.state}`).join(',');
  const enteredSig = (session?.papers || []).filter((p) => p.entered).map((p) => p.id).join(',');
  const arSig = arOnDevice(arCheck) ? `${arCheck.statement.reading_id ?? ''}:${arCheck.statement.read_at ?? ''}` : '';
  const sortAgain = useMemo(() => ({}), [pagesSig, enteredSig, secondsKnown, arSig, loadedLists]); // eslint-disable-line react-hooks/exhaustive-deps
  const placed = useRef({ when: null, held: null, holding: false });
  // "+ New SIV" → Camera or Gallery: the camera or the chooser opens as soon as the
  // screen holds its set, once.
  const startWith = useRef(start);
  const addFromRef = useRef(null);
  useEffect(() => {
    if (!session || !startWith.current) return;
    const source = startWith.current;
    startWith.current = null;
    addFromRef.current?.(source);
  }, [session]);
  // A person's change: every card stays where it is now.
  const holdPlaces = () => { placed.current.holding = true; };

  if (!session || !state) {
    return (
      <div className="fixed inset-0 z-50 bg-white flex items-center justify-center"><Spinner size="lg" /></div>
    );
  }

  const pages = session.pages;
  const readingNow = pages.find((p) => p.state === 'reading');
  const toRead = pages.filter((p) => p.state === 'waiting' || p.state === 'reading');
  const readingIndex = readingNow ? pages.indexOf(readingNow) + 1 : 0;
  const view = state.view;
  const hasPapers = view.length > 0;
  const setAside = state.setAside;
  // Opened inside a truckload: named by its number and day. From the list each truck has
  // its own day, shown on its SIVs.
  const targetRow = session.target
    ? truckloads.find((t) => (session.target.kind === 'existing' ? !t._local && String(t.id) === String(session.target.id)
      : t._local && t.client_key === session.target.client_key)) || null
    : null;
  const heading = session.target
    ? `${truckloadNumber(targetRow || {})} · came ${fmtDay(targetRow?.received_at || session.target.received_at)}`
    : null;
  const dayOfPaper = (p) => state.dests.get(state.destOf.get(p.id))?.day || null;

  // ── Photos in ──
  // `replacing`: a photo the summary said to choose again. It goes only once a new one
  // is in hand, so backing out of the picker keeps it.
  const addFrom = async (source, { replacing = null } = {}) => {
    if (!readerAvailable()) {
      addToast('Photos are read in the app on a device.', 'error');
      return;
    }
    setAdding(source);
    try {
      const photos = source === 'camera'
        ? await takePhoto().then((r) => (r?.cancelled || !r?.photo ? [] : [r.photo]))
        : await pickPhotos();
      if (!photos.length) return;
      if (replacing) await dropPage(replacing);
      await update((s) => addPhotos(s, photos, source), { now: true });
      // The new photos join this set in "To enter" too.
      runPhotoSets().catch(() => {});
    } catch (err) {
      addToast(err?.message || 'No photo was added.', 'error');
    } finally {
      setAdding(false);
    }
  };

  addFromRef.current = addFrom;

  const dropPage = async (pageId) => {
    const pagesBefore = ref.current?.pages || [];
    const next = await removePage(ref.current, pageId, secondsRef.current);
    await update(() => next, { now: true });
    discardServerPhotos([pageId], next.pages.map((p) => p.id), pagesBefore).catch(() => {});
    runPhotoSets().catch(() => {});
  };

  // Every change a person makes on a card goes through these: none moves a card.
  const onPaper = (id) => (fn) => {
    holdPlaces();
    return update((s) => ({
      ...s,
      papers: s.papers.map((p) => {
        if (p.id !== id) return p;
        const next = fn(p);
        return next.kind === 'siv' ? { ...next, form: { ...next.form, lines: applyMatches(next.form.lines, matches) } } : next;
      }),
    }));
  };
  const onAccept = (id) => (markId, on) => {
    holdPlaces();
    return update((s) => ({
      ...s,
      papers: s.papers.map((p) => (p.id === id ? { ...p, accepted: { ...p.accepted, [markId]: on } } : p)),
    }));
  };
  const setTarget = (id, t) => { holdPlaces(); return update((s) => ({ ...s, papers: s.papers.map((p) => (p.id === id ? { ...p, target: t } : p)) })); };
  const chooseDay = (d, day) => { holdPlaces(); return update((s) => answerDay(s, d.key, day), { now: true }); };

  // ── The match question ──
  const askMatches = (thenConfirm, only = null) => {
    const qs = matchQuestions(state, only);
    if (!qs.length) return false;
    setQuestion({ mode: thenConfirm ? 'confirm' : 'answer', questions: qs });
    return true;
  };
  const onAnswer = async (answers) => {
    holdPlaces();
    const mode = question.mode;
    const change = question.change;
    setQuestion(null);
    if (change) {
      await update((s) => ({
        ...s,
        papers: s.papers.map((p) => (p.kind !== 'siv' ? p : {
          ...p,
          form: { ...p.form, lines: p.form.lines.map((l) => (articleKey(l.article_no) === change
            ? { ...l, product_id: String(answers[change]), match_source: 'changed', _matchKey: change } : l)) },
        })),
      }));
      return;
    }
    const next = await update((s) => applyAnswers(s, answers), { now: true });
    if (mode === 'confirm') doConfirm(next);
  };
  const changeMatch = (line) => {
    const key = articleKey(line.article_no);
    setQuestion({ mode: 'change', change: key, questions: [{ key, article_no: line.article_no, description: line.description, product_id: line.product_id }] });
  };

  // ── Confirm ──
  const papersWaiting = async () => { const q = await queuedPapers(); return q.sivs.length + q.manifests.length; };
  // Let what Confirm just entered finish syncing: a drain already under way when it was
  // queued picks it up on its own follow-up pass, a moment later.
  const settleSync = async () => {
    for (let i = 0; i < 5 && checkIsOnline(); i += 1) {
      await drainOutbox().catch(() => null);
      if (!(await papersWaiting())) return;
      await new Promise((r) => setTimeout(r, 400));
    }
  };

  const doConfirm = async (s = ref.current) => {
    if (await joinSettled(s)) return; // a page joined: it is read before anything is entered
    const st = reviewState(s, { truckloads, findDuplicate: dupFinder, arCheck });
    if (!st.canConfirm) return;
    setBusy(true);
    try {
      // One device holds a set (offline/photoSets.js): one taken over by another device,
      // or entered there already, is never confirmed here too.
      const hold = await stillHeld(s);
      if (!hold.ok) {
        clearTimeout(saveTimer.current);
        ref.current = { ...s, _done: true };
        await dropLostSession(s);
        addToast(hold.lost
          ? `${hold.lost.by_name || 'Another device'} took these photos over. Nothing was entered here.`
          : 'These photos were already entered or thrown away.', 'error');
        onClose();
        return;
      }
      const profileKey = await api.getActiveProfile();
      const out = await confirmSession(s, st, {
        profileKey,
        logSiv: logSivIntoTruckload,
        save: (next) => update(() => next, { now: true }),
        keepPhotos,
        photoIdOf: (pageId) => secondsRef.current?.records.get(pageId)?.photo_id || null,
      });
      const after = reviewState(out.session, { truckloads, findDuplicate: null, arCheck });
      const done = finished(out.session, after) && !out.refused.length;
      if (!done) {
        // Papers remain: the screen stays on them, saying what this tap entered.
        await settleSync();
        const ids = new Set(out.entered.map((p) => p.id));
        setLastTap({
          entered: out.entered.length, refused: out.refused.length, waiting: (await papersWaiting()) > 0,
          matchedAr: arOnDevice(arCheck) ? enteredMatchingAr(out.session.papers.filter((p) => ids.has(p.id))) : null,
        });
        await onChanged?.();
        return;
      }
      // Nothing remains: the set is done.
      await closeSet(out.session);
      await settleSync();
      // Every SIV of the set, whichever Confirm entered it.
      const all = enteredWhere(out.session);
      setResult({
        ...out, ...all, done, waiting: (await papersWaiting()) > 0,
        matchedAr: arOnDevice(arCheck) ? enteredMatchingAr(all.entered) : null,
      });
      await onChanged?.();
    } catch (err) {
      addToast(err?.message || 'That did not save.', 'error');
    } finally {
      setBusy(false);
    }
  };
  const onConfirmClick = () => { if (!askMatches(true)) doConfirm(); };

  // Closing a set — after its last Confirm, by Finish, or by "Throw these photos away":
  // the SIVs it entered stay, with the photos kept with them (and with a kept load
  // manifest); every other photo goes, here and on the server (which keeps any photo
  // linked to an SIV whatever it is asked). Safe while a photo is still being read: the
  // session is marked done first, so the reading loop finds its page gone and stops, and
  // nothing saves it again.
  // The set leaves "To enter" with it (closeSessionSet), on the server once it is reached.
  const closeSet = async (s, how = 'entered') => {
    clearTimeout(saveTimer.current);
    const droppedIds = pagesToDiscard(s).map((pg) => pg.id);
    ref.current = { ...s, pages: s.pages.filter((pg) => !droppedIds.includes(pg.id)), _done: true };
    await closeSessionSet(s, how);
  };

  const discardAll = async () => {
    await joinSettled(ref.current);
    await closeSet(ref.current, 'thrown');
    onClose();
  };

  // Nothing left to enter: Finish closes the set, saying what it entered and what was
  // left out and why.
  const doFinish = async () => {
    await joinSettled(ref.current);
    const s = ref.current;
    const st = reviewState(s, { truckloads, findDuplicate: dupFinder });
    if (!canFinish(s, st)) return;
    setBusy(true);
    try {
      const left = st.view.filter((v) => v.leftOut && !v.paper.entered).map((v) => ({
        paper: v.paper, why: leftOutWhy(v),
      }));
      const thrown = pagesToDiscard(s).length;
      await closeSet(s);
      const all = enteredWhere(s);
      setResult({
        ...all, refused: [], done: true, finished: true, leftOut: left, thrown,
        waiting: (await papersWaiting()) > 0,
        matchedAr: arOnDevice(arCheck) ? enteredMatchingAr(all.entered) : null,
      });
      await onChanged?.();
    } catch (err) {
      addToast(err?.message || 'That did not save.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const photosOf = (paper) => {
    const items = paper.pageIds.map((id) => pages.find((p) => p.id === id)).filter((p) => p && !p.removed_at).map((p, i) => ({
      photo: p.photo, label: `SIV ${paper.form.delivery_no || ''} · photo ${i + 1}`,
    }));
    if (items.length) setViewer({ items, start: 0 });
  };

  const smallPhotoOf = (paper) => paper.pageIds.some((id) => isSmallPhoto(pages.find((p) => p.id === id)?.photo));

  const actionsFor = (v) => (v.paper.target === 'skip'
    ? <Button size="sm" variant="secondary" onClick={() => setTarget(v.paper.id, 'this')}>Put it back</Button>
    : !v.leftOut && <Button size="sm" variant="ghost" onClick={() => setTarget(v.paper.id, 'skip')} data-testid="review-leave-out">Leave it out</Button>);

  // A paper left out of Confirm shows only why it is left out; its other marks wait
  // until it is put back.
  const card = (shown) => {
    const v = shown.leftOut ? { ...shown, marks: shown.marks.filter((m) => m.type === 'duplicate' || m.type === 'skipped' || m.type === 'apart') } : shown;
    return (
      <SivReviewCard key={v.paper.id} view={v} onPaper={onPaper(v.paper.id)} onAccept={onAccept(v.paper.id)}
                     productById={productById} onAnswer={() => askMatches(false, v)} onChangeMatch={changeMatch}
                     onPhotos={() => photosOf(v.paper)} actions={actionsFor(v)} smallPhoto={smallPhotoOf(v.paper)}
                     keptUntil={v.paper.entered || keptForYears ? null : paperKeptUntil(session, v.paper)}
                     photosRemoved={v.paper.pageIds.every((id) => pages.find((p) => p.id === id)?.removed_at)}
                     sizes={sizes} onSizes={(next) => { holdPlaces(); setSizes(next); }} deposits={deposits} truckDay={dayOfPaper(v.paper)} arCheck={arCheck}
                     onChoose={(fieldId, value) => onPaper(v.paper.id)((p) => chooseValue(p, fieldId, value))}
                     onRetry={() => retrySecondReadings(v.paper.pageIds).catch(() => {})}
                     onGoOn={() => { holdPlaces(); update((s) => rebuild(goOnWithoutSecond(s, v.paper.pageIds, secondsRef.current?.records), secondsRef.current)); }} />
    );
  };

  // The papers still to enter first; the ones a Confirm entered under them. With the AR
  // on the device: something to check first, then those that differ from the AR, then
  // those not on it yet; the ones that agree gathered under their own heading — each card
  // held in that place while a person works (holdPlaces above).
  const toEnterHere = view.filter((v) => !v.leftOut && !v.paper.entered);
  if (placed.current.when !== sortAgain) placed.current = { when: sortAgain, held: null, holding: false };
  const byPlace = arOnDevice(arCheck)
    ? placeByStanding(toEnterHere, placed.current.holding ? placed.current.held : null) : null;
  if (byPlace) placed.current.held = byPlace.held;
  const agreed = byPlace ? byPlace.agreed : [];
  const waitingHere = byPlace ? byPlace.waiting : toEnterHere;
  const enteredHere = view.filter((v) => !v.leftOut && v.paper.entered);
  const out = view.filter((v) => v.leftOut);
  const questionsLeft = matchQuestions(state).length;
  const finishable = canFinish(session, state);
  const waitsOn = state.toEnter.length ? confirmWaitsOn(state) : [];
  const tally = setTally(session, state);
  // What was picked, once the tablet has read every photo (the second reader is not
  // waited for): what to do now, while the papers are at hand.
  const checkItems = pages.length > 0 && toRead.length === 0 ? chosenCheck(session, state) : null;
  const viewPage = (pageId) => {
    const i = pages.findIndex((p) => p.id === pageId);
    if (i >= 0 && !pages[i].removed_at) setViewer({ items: [{ photo: pages[i].photo, label: `Photo ${i + 1}` }], start: 0 });
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-100 flex flex-col" role="dialog" aria-modal="true" aria-labelledby="photofill-title"
         data-testid="photofill-screen">
      {/* Header */}
      <div className="flex items-start justify-between gap-3 px-4 sm:px-6 py-3 border-b border-slate-400 bg-white shrink-0">
        <div className="min-w-0">
          <h2 id="photofill-title" className="text-xl font-bold text-slate-900">Papers by photo</h2>
          {heading && <p className="text-base text-slate-700 break-words" data-testid="photofill-target">{heading}</p>}
        </div>
        <button onClick={onClose} aria-label="Close" data-testid="photofill-close"
                className="w-12 h-12 shrink-0 flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-700
                           hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600">
          <NavIcon name="close" className="w-6 h-6" />
        </button>
      </div>

      {result ? (
        <ResultView result={result} onClose={onClose} onBack={() => setResult(null)} />
      ) : (
        <>
          <div className="flex-1 overflow-y-auto">
            {checkItems && (
              <PhotoCheck items={checkItems} pages={pages} adding={adding}
                          onAdd={() => addFrom('pick')}
                          onAgain={(pageId, source) => addFrom(source === 'camera' ? 'camera' : 'pick', { replacing: pageId })}
                          onLeaveOut={dropPage} onView={viewPage} />
            )}
            {session.enteredRemoved > 0 && (
              <p className="px-4 sm:px-6 pt-3 text-sm text-slate-700" data-testid="photofill-entered-removed">
                {enteredRemovedWords(session.enteredRemoved)}
              </p>
            )}
            {/* ── Photos ── */}
            <section className={SECTION} data-testid="photofill-photos">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
                <p className={SECTION_TITLE}>Photos ({pages.length})</p>
                <div className="flex flex-wrap gap-2">
                  <Button variant={pages.length ? 'secondary' : 'primary'} onClick={() => addFrom('camera')} loading={adding === 'camera'} disabled={Boolean(adding)} data-testid="photofill-take">
                    <NavIcon name="camera" className="w-5 h-5" /> Take a photo
                  </Button>
                  <Button variant="secondary" onClick={() => addFrom('pick')} loading={adding === 'pick'} disabled={Boolean(adding)} data-testid="photofill-pick">
                    <NavIcon name="photo" className="w-5 h-5" /> Choose photos
                  </Button>
                </div>
              </div>
              {pages.length > 0 && (
                <>
                  {toRead.length > 0 && (
                    <div className="mb-4 p-3 rounded-lg border border-blue-300 bg-blue-50" role="status" data-testid="photofill-progress">
                      <p className="text-base font-semibold text-blue-950">
                        Reading photo {readingIndex || pages.length - toRead.length + 1} of {pages.length}…
                      </p>
                      <div className="mt-2 h-3 rounded-full bg-blue-100 overflow-hidden" aria-hidden="true">
                        <div className="h-full bg-blue-700 transition-all"
                             style={{ width: `${Math.round(((pages.length - toRead.length) / Math.max(1, pages.length)) * 100)}%` }} />
                      </div>
                    </div>
                  )}
                  <ul className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                    {pages.map((pg, i) => {
                      const cap = pageCaption(pg, view, setAside);
                      return (
                        <li key={pg.id} className={`rounded-lg border-2 overflow-hidden bg-white ${pg.state === 'refused' || pg.state === 'failed' ? 'border-red-400' : 'border-slate-300'}`}
                            data-testid="photofill-page" data-state={pg.state} data-refusal={pg.refusal || ''}>
                          {pg.removed_at ? (
                            // Kept with its entered paper, and past its fourteen days: the file is gone.
                            <div className="w-full h-32 bg-slate-100 p-2 flex items-center" data-testid="photofill-page-removed">
                              <RemovedPhotos days={[manilaDay(pg.removed_at)]} />
                            </div>
                          ) : (
                            <button type="button" onClick={() => setViewer({ items: [{ photo: pg.photo, label: `Photo ${i + 1}` }], start: 0 })}
                                    className="block w-full h-32 bg-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600"
                                    aria-label={`Open photo ${i + 1}`}>
                              <img src={photoSrc(pg.photo, { thumb: true })} alt="" className="w-full h-full object-contain"
                                   style={{ transform: `rotate(${screenTurn(pg.photo, { thumb: true })}deg)` }} />
                            </button>
                          )}
                          <div className="p-2 flex items-start justify-between gap-1">
                            <p className={`text-base min-w-0 break-words ${cap.tone}`} data-testid="photofill-page-caption">
                              {pg.state === 'reading' && <Spinner size="sm" />} {cap.text}
                            </p>
                            {pg.state !== 'reading' && (
                              <button type="button" onClick={() => dropPage(pg.id)} aria-label={`Remove photo ${i + 1}`}
                                      className="w-12 h-12 shrink-0 flex items-center justify-center rounded-lg text-slate-500 hover:text-red-700 hover:bg-red-50
                                                 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                                      data-testid="photofill-page-remove">
                                <NavIcon name="close" className="w-5 h-5" />
                              </button>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </section>

            {hasPapers && toRead.length === 0 && (
              <>
                {lastTap && (
                  <div className="mx-4 sm:mx-6 mt-5 p-4 rounded-xl border border-green-300 bg-green-50" role="status"
                       data-testid="photofill-entered-some">
                    <p className="text-base font-semibold text-green-950">
                      {lastTap.entered ? `Entered: ${plural(lastTap.entered, 'SIV')}.` : 'Nothing was entered.'}
                      {lastTap.entered > 0 && lastTap.matchedAr !== null ? ` ${matchedWords(lastTap.matchedAr, lastTap.entered)}` : ''}
                      {' '}{plural(state.toEnter.length, 'SIV')} still to enter.
                    </p>
                    {lastTap.entered > 0 && lastTap.waiting && (
                      <p className="text-base text-green-950">Saved on this device. They will sync when connected.</p>
                    )}
                  </div>
                )}

                {state.dayMarks.length > 0 && (
                  <section className="px-4 sm:px-6 pt-5 space-y-3">
                    {state.dayMarks.map((d) => (
                      <DayMark key={d.key} dest={d} onChoose={(day) => chooseDay(d, day)} onOther={() => setAskDay(d)} />
                    ))}
                  </section>
                )}

                <section className="px-4 sm:px-6 py-5 space-y-4" data-testid="photofill-papers">
                  {setAside.length > 0 && (
                    <p className="text-base text-slate-800" data-testid="photofill-set-aside">Load manifest set aside — not entered.</p>
                  )}
                  {waitingHere.map(card)}
                </section>

                <AgreedGroup views={agreed} dayOf={dayOfPaper} renderCard={card} />

                {enteredHere.length > 0 && (
                  <section className="px-4 sm:px-6 pb-5 space-y-4" data-testid="photofill-entered">
                    <p className={SECTION_TITLE}>Entered</p>
                    {enteredHere.map(card)}
                  </section>
                )}

                {out.length > 0 && (
                  <section className="px-4 sm:px-6 pb-5 space-y-4" data-testid="photofill-left-out">
                    <p className={SECTION_TITLE}>Left out — not entered</p>
                    {out.map(card)}
                  </section>
                )}

              </>
            )}

            {/* Offered for any set holding a photo, read into a paper or not. */}
            {!hasPapers && toRead.length === 0 && setAside.length > 0 && (
              <p className="px-4 sm:px-6 pt-5 text-base text-slate-800" data-testid="photofill-set-aside">Load manifest set aside — not entered.</p>
            )}

            {pages.length > 0 && (
              <section className={`px-4 sm:px-6 pb-8${hasPapers && toRead.length === 0 ? '' : ' pt-5'}`} data-testid="photofill-discard">
                {!discarding ? (
                  <Button variant="ghost" onClick={() => setDiscarding(true)} className="text-red-700" data-testid="photofill-discard-open">Throw these photos away</Button>
                ) : (
                  <div className="p-4 bg-red-50 rounded-lg border border-red-200">
                    <DiscardWords tally={tally} />
                    <div className="flex flex-wrap gap-2">
                      <Button variant="secondary" onClick={() => setDiscarding(false)}>Keep them</Button>
                      <Button variant="danger" onClick={discardAll} data-testid="photofill-discard-yes">Yes, throw them away</Button>
                    </div>
                  </div>
                )}
              </section>
            )}
          </div>

          {/* ── Confirm ── */}
          {hasPapers && (
            <div className="shrink-0 border-t border-slate-400 bg-white px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
              <p className="text-base text-slate-800 min-w-0" data-testid="photofill-summary">
                {toRead.length > 0
                  ? 'Reading the photos…'
                  : state.toEnter.length === 0
                    ? <span data-testid="photofill-summary-nothing">
                        <b>Nothing left to enter.</b>
                        {' '}{finishWords(tally)}
                      </span>
                    : state.clean.length > 0
                      ? <span data-testid="photofill-summary-clean">
                          <b>{plural(state.clean.length, 'SIV')} clean</b>
                          {state.remain > 0 ? ` · ${state.remain} not yet` : ''}
                          {questionsLeft > 0 ? ` · ${plural(questionsLeft, 'product question')} first` : ''}
                        </span>
                    : state.unresolved > 0
                      ? <span className="text-amber-900 font-semibold">
                          {plural(state.unresolved, 'thing')} to check before Confirm
                          {state.waitingSecond.length > 0
                            ? (state.waitingSecond.every((v) => v.paper.second?.state === 'stopped')
                              ? ` · ${state.waitingSecond.length === 1 ? 'a second reading' : 'second readings'} stopped`
                              : ' · waiting for the second reading')
                            : ''}
                        </span>
                    : state.waitingSecond.length > 0
                      ? <span className="font-semibold" data-testid="photofill-summary-waiting">
                          {state.waitingSecond.every((v) => v.paper.second?.state === 'stopped')
                            ? `The second reading of ${plural(state.waitingSecond.length, 'SIV')} stopped.`
                            : `Waiting for the second reading of ${plural(state.waitingSecond.length, 'SIV')}.`}
                        </span>
                      : <span className="font-semibold">Waiting for the date on the SIV.</span>}
              </p>
              {/* Confirm cannot enter anything yet: what it waits on, SIV by SIV. */}
              {toRead.length === 0 && !state.canConfirm && waitsOn.length > 0 && (
                <ul className="mt-1 space-y-0.5" data-testid="photofill-waits-on">
                  {waitsOn.slice(0, 3).map((w) => <li key={w} className="text-base text-slate-800 break-words">{w}</li>)}
                  {waitsOn.length > 3 && <li className="text-base text-slate-800">…and {plural(waitsOn.length - 3, 'more SIV')}.</li>}
                </ul>
              )}
              </div>
              {finishable ? (
                <Button size="lg" onClick={doFinish} loading={busy} data-testid="photofill-finish">Finish</Button>
              ) : (
                <Button size="lg" onClick={onConfirmClick} disabled={!state.canConfirm} loading={busy} data-testid="photofill-confirm">
                  Confirm
                </Button>
              )}
            </div>
          )}
        </>
      )}

      {question && (
        <ArticleMatchModal
          questions={question.questions} products={products} suggestions={suggestions}
          title={question.mode === 'change' ? 'Change which product this is' : undefined}
          confirmLabel={question.mode === 'confirm' ? 'Remember and confirm' : (question.mode === 'change' ? 'Use this product' : 'Remember')}
          onAnswer={onAnswer} onClose={() => setQuestion(null)}
        />
      )}
      {askDay && (
        <TruckloadDayDialog
          title="Day the truck came" confirmLabel="Use this day"
          initial={askDay.dayMark?.choices?.[0] || null}
          onClose={() => setAskDay(null)}
          onSave={(day) => { chooseDay(askDay, day); setAskDay(null); }}
        />
      )}
      {viewer && <PhotoViewer items={viewer.items} start={viewer.start} onClose={() => setViewer(null)} />}
    </div>
  );
}

/**
 * A truck whose day waits on the person, alone: no SIV of it has a date either reader
 * read, or its SIVs carry different dates. Every other truck of the set went through
 * unasked. Tapping a day sets that truck's day; nothing changes without a tap.
 */
export function DayMark({ dest: d, onChoose, onOther }) {
  const truck = d.number ? `Load No ${d.number}` : 'An SIV with no Load No';
  const { reason, printed, choices } = d.dayMark;
  return (
    <div className="p-4 rounded-xl border-2 border-amber-400 bg-amber-50" role="group" aria-label="Day the truck came"
         data-testid="photofill-day-mark" data-reason={reason} data-load-no={d.number || ''}>
      <p className="text-base font-semibold text-amber-950">
        {reason === 'disagree'
          ? `${truck}: its SIVs are dated ${printed.map(fmtDay).join(' and ')}. When did the truck come?`
          : `${truck}: the date on the SIV could not be read. When did the truck come?`}
      </p>
      <div className="mt-3 flex flex-wrap gap-2">
        {choices.map((day) => (
          <Button key={day} variant="secondary" onClick={() => onChoose(day)} data-testid="photofill-day-choice">{fmtDay(day)}</Button>
        ))}
        <Button variant={choices.length ? 'ghost' : 'secondary'} className={choices.length ? 'text-blue-800 underline' : ''}
                onClick={onOther} data-testid="photofill-day-pick">
          {choices.length ? 'Another day' : 'Pick the day'}
        </Button>
      </div>
    </div>
  );
}

const whereWords = (w) => (w.kind === 'new'
  ? `a new truckload${w.number ? `, Load No ${w.number}` : ''}, came ${fmtDay(w.day)}`
  : `the truckload of Load No ${w.number || '—'}, came ${fmtDay(w.day)}`);

export function ResultView({ result, onClose, onBack }) {
  const sivs = result.entered.length;
  const { waiting } = result;
  const movesStock = result.entered.some((p) => countsStock(p.entered?.dest?.day));
  const todo = [];
  for (const r of result.refused) todo.push(`SIV ${r.paper.form.delivery_no} was not saved: ${r.reason}`);
  return (
    <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-6" data-testid="photofill-result">
      <div className="max-w-xl mx-auto bg-white rounded-xl border border-slate-300 p-5 space-y-4">
        <p className="text-xl font-bold text-slate-900 flex items-center gap-2">
          <NavIcon name={result.refused.length ? 'warning' : 'check'} className="w-6 h-6" />
          {result.finished
            ? 'This set is finished.'
            : (sivs ? `Entered: ${plural(sivs, 'SIV')}.` : 'Nothing was entered.')}
        </p>
        {sivs > 0 && result.matchedAr !== null && result.matchedAr !== undefined && (
          <p className="text-base text-slate-800" data-testid="photofill-result-matched-ar">{matchedWords(result.matchedAr, sivs)}</p>
        )}
        {result.finished && (
          <p className="text-base text-slate-800" data-testid="photofill-result-finished">
            {sivs ? `It entered ${plural(sivs, 'SIV')}, which ${sivs === 1 ? 'stays' : 'stay'} entered.` : 'It entered no SIV.'}
            {result.thrown ? ` ${plural(result.thrown, 'photo')} kept with no SIV ${result.thrown === 1 ? 'was' : 'were'} thrown away.` : ''}
          </p>
        )}
        {result.where?.length > 0 && (
          <ul className="space-y-2" data-testid="photofill-result-where">
            {result.where.map((w) => (
              <li key={`${w.kind}:${w.number}:${w.sivs.join(',')}`} className="text-base text-slate-800" data-testid="photofill-result-truckload">
                <span className="font-semibold">SIV {w.sivs.join(', ')}</span> → {whereWords(w)}
              </li>
            ))}
          </ul>
        )}
        {result.leftOut?.length > 0 && (
          <div data-testid="photofill-result-left-out">
            <p className="text-base font-semibold text-slate-900">Left out — not entered</p>
            <ul className="mt-1 space-y-1 list-disc pl-5">
              {result.leftOut.map((l) => (
                <li key={l.paper.id} className="text-base text-slate-800 break-words">{l.why}</li>
              ))}
            </ul>
          </div>
        )}
        {sivs > 0 && !result.finished && (
          <p className="text-base text-slate-800">
            {waiting
              ? (movesStock ? 'Saved on this device. They will sync, and stock will go up on every device, when connected.' : 'Saved on this device. They will sync when connected.')
              : (movesStock ? 'Stock is up.' : 'Stock not changed.')}
          </p>
        )}
        {todo.length > 0 && (
          <div>
            <p className="text-base font-semibold text-slate-900">Left to do</p>
            <ul className="mt-1 space-y-1 list-disc pl-5">
              {todo.map((t) => <li key={t} className="text-base text-slate-800">{t}</li>)}
            </ul>
          </div>
        )}
        <div className="flex flex-wrap gap-2 justify-end">
          {!result.done && <Button variant="secondary" onClick={onBack}>Back to the papers</Button>}
          <Button onClick={onClose} data-testid="photofill-done">Done</Button>
        </div>
      </div>
    </div>
  );
}

/** How many of the SIVs entered went in matching the AR. */
export function matchedWords(matched, entered) {
  if (!matched) return entered === 1 ? 'It did not go in matching the AR.' : 'None went in matching the AR.';
  if (matched === entered) return entered === 1 ? 'It went in matching the AR.' : `All ${entered} went in matching the AR.`;
  return `${matched} of them went in matching the AR.`;
}

/** Why a paper was left out, in the words its card uses. */
export function leftOutWhy(v) {
  const m = v.marks.find((x) => x.type === 'duplicate') || v.marks.find((x) => x.type === 'skipped');
  const n = String(v.paper.form?.delivery_no || '').trim();
  return `${n ? `SIV ${n}` : 'An SIV with no Delivery No'}: ${m?.done || 'left out. Not entered.'}`;
}

/** What Finish keeps and throws away, in one sentence for the bar. */
export function finishWords({ entered, leftOut, discard }) {
  const parts = [];
  if (entered.length) parts.push(`the ${plural(entered.length, 'SIV')} it entered ${entered.length === 1 ? 'stays' : 'stay'}`);
  if (discard.length) parts.push(`${plural(discard.length, 'photo')} kept with no SIV ${discard.length === 1 ? 'is' : 'are'} thrown away`);
  const what = parts.length ? `: ${parts.join(', and ')}.` : '.';
  return `${leftOut.length ? `${plural(leftOut.length, 'SIV')} left out. ` : ''}Finish closes this set${what}`;
}

// The first few Delivery Nos, then how many more: a long set is not a wall of numbers.
function numbersShort(papers, shown = 4) {
  const nos = papers.map((p) => p.form.delivery_no || '—');
  return nos.length <= shown + 1 ? nos.join(', ') : `${nos.slice(0, shown).join(', ')} and ${nos.length - shown} more`;
}

/** "Throw these photos away": what is true of this set — what it entered stays. */
export function DiscardWords({ tally }) {
  const { entered, discard, waiting, leftOut } = tally;
  const notEntered = waiting.length + leftOut.length;
  return (
    <>
      <p className="text-base font-semibold text-red-900 mb-1" data-testid="photofill-discard-question">
        {entered.length ? `Throw away the ${plural(discard.length, 'photo')} not kept with an entered SIV?` : 'Throw away every photo and what was read?'}
      </p>
      <p className="text-base text-red-900 mb-3" data-testid="photofill-discard-words">
        {entered.length
          ? `This set already entered ${plural(entered.length, 'SIV')} (${numbersShort(entered)}). ${entered.length === 1 ? 'It stays' : 'They stay'} entered, with ${entered.length === 1 ? 'its' : 'their'} photos. `
          : 'Nothing has been entered from them. '}
        {notEntered ? `${plural(notEntered, 'SIV')} not entered ${notEntered === 1 ? 'goes' : 'go'} with the photos. ` : ''}
        This can't be undone.
      </p>
    </>
  );
}
