import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import NavIcon from '../../../../components/layout/NavIcon';
import Button from '../../../../components/ui/Button';
import Spinner from '../../../../components/ui/Spinner';
import { api } from '../../../../api/client';
import { useToast } from '../../../../components/ui/Toast';
import { loadArticleMatches, loadArticleSuggestions } from '../../../../offline/articleMatches.js';
import { logSivIntoTruckload } from '../../../../offline/truckloads.js';
import { loadEmptySizes } from '../../../../offline/emptySizes.js';
import { loadEmptiesDeposits } from '../../../../offline/emptiesDeposits.js';
import { articleKey } from '../../../../utils/sivTotals.js';
import { applyMatches } from '../../DeliveryFormModal.jsx';
import ArticleMatchModal from '../../ArticleMatchModal';
import { applyEmptiesDeposits } from '../../sivForm.js';
import { TruckloadDayDialog } from '../../TruckloadDialogs.jsx';
import { plural } from '../../truckloadStatus.js';
import {
  answerDay, applyAnswers, canFinish, confirmSession, confirmWaitsOn, enteredWhere, finished, keptPageIds, matchQuestions,
  pagesToDiscard, paperKeptUntil, reviewState, setTally,
} from '../photoSession.js';
import { chooseValue } from '../reviewMarks.js';
import { SivReviewCard } from '../ReviewPaperCard.jsx';
import PhotoViewer from '../PhotoViewer.jsx';
import { arOnDevice, enteredMatchingAr, placeByStanding, takeMatchingReturns } from '../arStanding.js';
import { DayMark, DiscardWords, ResultView, finishWords, leftOutWhy, matchedWords } from '../PhotoFillScreen.jsx';
import {
  askAgain, closeWebSet, dropWebSession, fetchWebPhoto, joinWebPages, keepWebSession, maySayKind, readWaitingWeb, removeWebPage, sayKind,
  stillHeldWeb,
} from './webSets.js';
import { missingPageWants, stillMissing, withJoinedPages } from '../pageJoin.js';
import WebPhotoPane from './WebPhotoPane.jsx';

// A "To enter" set on the website (ADR 0027 piece 3): each paper with its photo beside
// its form. The form is filled from the server's reading alone (webSets.js), and the
// review is the tablet's own — the same cards, the same printed-sum checks, the same
// Confirm (photoSession.js) — less everything that needs a second reading or a photo
// taken here: nothing is shown as agreed between two readers, no paper leaves the set
// without a person's say, and no photo can be added. A page the server gave no reading
// for opens as an empty form to type. Nothing is kept in the browser: every save goes to
// the server at once, and one that does not get there says so.

// A missing page not found yet in the other sets is asked about again this often, so many times.
const JOIN_AGAIN_MS = 30_000;
const JOIN_TRIES = 6;

const SECTION = 'px-4 sm:px-6 py-5 border-b border-slate-300 bg-white';
const SECTION_TITLE = 'text-sm font-bold text-slate-600 uppercase tracking-widest';

// Why a page has no reading: said only where the tablet says why its second reading
// stopped (ReviewPaperCard.jsx SECOND_STOPPED_TEXT), and when the server was not reached.
// With the reader off the form is simply empty.
export const NOT_READ_TEXT = {
  limit: 'Not read: this month\'s limit for the reader is reached.',
  key_refused: 'Not read: the reader refused the key.',
  unusable: 'Not read: the reader could not read this photo.',
  unreachable: 'Not read yet.',
  no_connection: 'No connection.',
  no_answer: 'No answer from the server.',
};
// Asking again can change nothing while the reader is off or the photo is gone.
const NO_RETRY = new Set(['off', 'removed']);

export const SET_NOT_CLOSED = 'Entered. The set did not close: tap Finish.';

/** A missing page cannot be photographed here: the mark says only what is true on the website. */
function webMarks(marks) {
  return marks.map((m) => (m.id === 'pages:missing' ? { ...m, text: m.text.replace(/ Add a photo of (it|them), or enter this SIV without (it|them)\./, '') } : m));
}

/** The view as the website shows it: nothing matches the AR "on two readings". */
function webView(v) {
  const ar = v.ar?.kind === 'matchesOnly' && v.ar.why === 'second' ? { ...v.ar, why: 'one' } : v.ar;
  return { ...v, marks: webMarks(v.marks), ar };
}

function pageCaption(page, view, setAside) {
  if (page.state !== 'read') return { text: 'Reading…', tone: 'text-blue-800 font-semibold' };
  if (setAside.some((m) => m.pageIds.includes(page.id))) return { text: 'Load manifest — set aside', tone: 'text-slate-700' };
  const paper = view.find((v) => v.paper.pageIds.includes(page.id))?.paper;
  if (!paper) return { text: 'Photographed twice — counted once', tone: 'text-slate-700' };
  const counter = (paper.pages || []).find((p) => p.id === page.id);
  const pg = counter?.of > 1 ? ` · page ${counter.n ?? '?'} of ${counter.of}` : '';
  return { text: `SIV ${paper.form.delivery_no || '—'}${pg}`, tone: 'text-slate-800' };
}

/**
 * @param {object}   session       the set as opened (webSets.js openWebSet)
 * @param {object[]} truckloads    the Incoming list
 * @param {Function} findDuplicate (exceptId) → (deliveryNoKey) → SIV already holding it
 * @param {object}   [arCheck]     the AR as last read (GET /partnerkonnect/check)
 * @param {boolean}  [keptForYears] the server keeps photos for years: no "Photo kept until"
 */
export default function WebSetScreen({ session: opened, truckloads = [], findDuplicate, arCheck = null, keptForYears = false,
  onClose, onChanged }) {
  const { addToast } = useToast();
  const [session, setSessionState] = useState(opened);
  const ref = useRef(opened);
  const readingRun = useRef(false);
  const [products, setProducts] = useState([]);
  // The line our products' read, or the remembered matches', left when it failed: the
  // product question says it in place of asking (ADR 0027: no copy is kept to show).
  const [listError, setListError] = useState('');
  const [matches, setMatches] = useState(new Map());
  const [suggestions, setSuggestions] = useState(new Map());
  const [question, setQuestion] = useState(null);
  const [askDay, setAskDay] = useState(null);
  const [lastTap, setLastTap] = useState(null);
  const [viewer, setViewer] = useState(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [discarding, setDiscarding] = useState(false);
  const [sizes, setSizes] = useState(new Map());
  const [deposits, setDeposits] = useState(new Map());
  const [loadedLists, setLoadedLists] = useState(0);
  // The photos, shown from the server: page id → { url } | { failed }. Object URLs held
  // by this screen only, let go when it closes.
  const [shown, setShown] = useState(() => new Map());
  const urls = useRef(new Map());

  // Every change goes through here: the session is changed before anything waits, so the
  // reading loop's workers never take the same page.
  const update = useCallback(async (fn) => {
    ref.current = fn(ref.current);
    setSessionState(ref.current);
    keepWebSession(ref.current);
    return ref.current;
  }, []);

  useEffect(() => {
    const failed = (err) => setListError((shown) => shown || err?.message || 'Failed to load products.');
    api.get('/products').then((p) => setProducts(p.filter((x) => x.is_active))).catch(failed);
    loadArticleMatches({ website: true }).then(setMatches).catch(failed);
    loadArticleSuggestions({ website: true }).then(setSuggestions).catch(() => {});
    loadEmptySizes().then((m) => { setSizes(m); setLoadedLists((n) => n + 1); }).catch(() => {});
    loadEmptiesDeposits().then((m) => { setDeposits(m); setLoadedLists((n) => n + 1); }).catch(() => {});
  }, []);
  const productById = useMemo(() => new Map(products.map((p) => [String(p.id), p])), [products]);

  // Each page asks the server for its reading, once, now that the set is open.
  const runReading = useCallback(async () => {
    if (readingRun.current) return;
    readingRun.current = true;
    try { await readWaitingWeb({ get: () => ref.current, update }); } finally { readingRun.current = false; }
  }, [update]);
  const waitingSig = session.pages.filter((p) => p.state === 'waiting').map((p) => p.id).join(',');
  useEffect(() => { if (waitingSig) runReading(); }, [waitingSig, runReading]);

  // Each photo, from the server, once.
  const showPhoto = useCallback(async (page) => {
    if (urls.current.has(page.id)) return;
    urls.current.set(page.id, null);
    try {
      const url = URL.createObjectURL(await fetchWebPhoto(page.photo_id));
      urls.current.set(page.id, url);
      setShown((m) => new Map(m).set(page.id, { url }));
    } catch {
      urls.current.delete(page.id);
      setShown((m) => new Map(m).set(page.id, { failed: true }));
    }
  }, []);
  const pageIds = session.pages.map((p) => p.id).join(',');
  useEffect(() => { for (const pg of ref.current.pages) showPhoto(pg); }, [pageIds, showPhoto]);
  useEffect(() => () => {
    for (const u of urls.current.values()) if (u) URL.revokeObjectURL(u);
    urls.current.clear();
  }, []);

  // Remembered matches and deposits go onto the papers as they are read (as on the tablet).
  const paperIds = session.papers.map((p) => `${p.id}:${p.kind === 'siv'
    ? p.form.lines.filter((l) => l.article_no && !l.product_id).map((l) => l.article_no).join(',') : ''}`).join('|');
  useEffect(() => {
    if (!matches.size) return;
    let changed = false;
    const papers = ref.current.papers.map((p) => {
      if (p.kind !== 'siv' || p.entered) return p;
      const lines = applyMatches(p.form.lines, matches);
      if (lines.some((l, i) => l.product_id !== p.form.lines[i].product_id)) { changed = true; return { ...p, form: { ...p.form, lines } }; }
      return p;
    });
    if (changed) update((s) => ({ ...s, papers }));
  }, [paperIds, matches, update]);
  const emptiesIds = session.papers.map((p) => `${p.id}:${p.kind === 'siv'
    ? (p.form.empties || []).filter((e) => e.code && !String(e.deposit_per_case ?? '').trim()).map((e) => e.code).join(',') : ''}`).join('|');
  useEffect(() => {
    if (!deposits.size) return;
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
  const stateOf = useCallback((s, { dup = dupFinder } = {}) => reviewState(s, { truckloads, findDuplicate: dup, arCheck }),
    [truckloads, dupFinder, arCheck]);
  const state = useMemo(() => stateOf(session), [session, stateOf]);

  // Returns read from the paper that make an SIV match what the AR asks, clean or not,
  // are used by the app, once per paper (arStanding.js): this rests on the AR, not on two
  // readings, so it is here too.
  useEffect(() => {
    if (session._done || !arOnDevice(arCheck)) return;
    if (takeMatchingReturns(session, state, { sizes, arCheck }) === session) return;
    update((s) => takeMatchingReturns(s, stateOf(s), { sizes, arCheck }));
  }, [session, state, sizes, arCheck, stateOf, update]);

  // A page of an SIV here that waits in another set in "To enter" (one SIV photographed
  // in two goes) comes into this set by itself, as on the tablet (pageJoin.js). A page
  // still missing after the answer (the other set's photos still arriving) is asked
  // about again a little later, a few times. Confirm, Finish and throwing the set away
  // wait for a join under way (joinRun).
  const joinAsked = useRef(new Set());
  const joinTries = useRef(new Map());
  const joinRun = useRef(null);
  const [joinTick, setJoinTick] = useState(0);
  const joinTimers = useRef([]);
  useEffect(() => () => joinTimers.current.forEach(clearTimeout), []);
  useEffect(() => {
    if (session._done || state.stillReading || joinRun.current) return;
    const wants = missingPageWants(session).filter((w) => !joinAsked.current.has(w.key));
    if (!wants.length) return;
    wants.forEach((w) => { joinAsked.current.add(w.key); joinTries.current.set(w.key, (joinTries.current.get(w.key) || 0) + 1); });
    const run = (async () => {
      const out = await joinWebPages(session, wants);
      if (out?.joined.length && !ref.current._done) {
        await update((s) => withJoinedPages(s, out.joined));
        onChanged?.();
      }
      if (ref.current._done) return;
      const again = stillMissing(wants, ref.current).filter((w) => (joinTries.current.get(w.key) || 0) < JOIN_TRIES);
      if (!again.length) return;
      joinTimers.current.push(setTimeout(() => {
        again.forEach((w) => joinAsked.current.delete(w.key));
        setJoinTick((n) => n + 1);
      }, JOIN_AGAIN_MS));
    })().catch(() => {});
    joinRun.current = run;
    run.finally(() => { if (joinRun.current === run) joinRun.current = null; setJoinTick((n) => n + 1); });
  }, [session, state, update, joinTick]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Wait for a join under way; true when it brought a page in (the session changed under the tap). */
  const joinSettled = async (s) => {
    if (!joinRun.current) return false;
    await joinRun.current;
    return ref.current.pages.length !== s.pages.length;
  };

  // Each card held in its place while a person works on it (as on the tablet).
  const pagesSig = session.pages.map((p) => `${p.id}:${p.state}`).join(',');
  const enteredSig = session.papers.filter((p) => p.entered).map((p) => p.id).join(',');
  const arSig = arOnDevice(arCheck) ? `${arCheck.statement.reading_id ?? ''}:${arCheck.statement.read_at ?? ''}` : '';
  const sortAgain = useMemo(() => ({}), [pagesSig, enteredSig, arSig, loadedLists]); // eslint-disable-line react-hooks/exhaustive-deps
  const placed = useRef({ when: null, held: null, holding: false });
  const holdPlaces = () => { placed.current.holding = true; };

  const pages = session.pages;
  const toRead = pages.filter((p) => p.state !== 'read');
  const view = state.view.map(webView);
  const hasPapers = view.length > 0;
  const setAside = state.setAside;
  const kept = keptPageIds(session);
  const dayOfPaper = (p) => state.dests.get(state.destOf.get(p.id))?.day || null;
  const photoOf = (pg) => ({ url: shown.get(pg.id)?.url || null, turn: Number(pg.photo?.turn) || 0 });
  const pageOf = (id) => pages.find((p) => p.id === id);

  const turnPhoto = (pageId) => update((s) => ({
    ...s,
    pages: s.pages.map((p) => (p.id === pageId ? { ...p, photo: { ...p.photo, turn: ((Number(p.photo?.turn) || 0) + 90) % 360 } } : p)),
  }));
  const retryPhoto = (pageId) => {
    setShown((m) => { const next = new Map(m); next.delete(pageId); return next; });
    const pg = pageOf(pageId);
    if (pg) showPhoto(pg);
  };

  const dropPage = async (pageId) => {
    try {
      const next = await removeWebPage(ref.current, pageId);
      await update(() => next);
      await onChanged?.();
    } catch (err) {
      addToast(err?.message || 'That did not work. Try again.', 'error');
    }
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
    return update((s) => ({ ...s, papers: s.papers.map((p) => (p.id === id ? { ...p, accepted: { ...p.accepted, [markId]: on } } : p)) }));
  };
  const setTarget = (id, t) => { holdPlaces(); return update((s) => ({ ...s, papers: s.papers.map((p) => (p.id === id ? { ...p, target: t } : p)) })); };
  const chooseDay = (d, day) => { holdPlaces(); return update((s) => answerDay(s, d.key, day)); };

  // ── The match question ──
  const askMatches = (thenConfirm, only = null) => {
    const qs = matchQuestions(state, only);
    if (!qs.length) return false;
    setQuestion({ mode: thenConfirm ? 'confirm' : 'answer', questions: qs });
    return true;
  };
  const onAnswer = async (answers) => {
    holdPlaces();
    const { mode, change } = question;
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
    const next = await update((s) => applyAnswers(s, answers));
    if (mode === 'confirm') doConfirm(next);
  };
  const changeMatch = (line) => {
    const key = articleKey(line.article_no);
    setQuestion({ mode: 'change', change: key, questions: [{ key, article_no: line.article_no, description: line.description, product_id: line.product_id }] });
  };

  // ── Confirm ──
  const closeSet = async (s, how = 'entered') => {
    await closeWebSet(s, how);
    ref.current = { ...s, _done: true };
  };

  const doConfirm = async (s = ref.current) => {
    if (await joinSettled(s)) return; // a page joined: it is read before anything is entered
    const st = stateOf(s);
    if (!st.canConfirm) return;
    setBusy(true);
    try {
      // One device holds a set: one taken over, or entered elsewhere, is never confirmed here too.
      const hold = await stillHeldWeb(s);
      if (!hold.ok) {
        ref.current = { ...s, _done: true };
        dropWebSession(s);
        addToast(hold.lost
          ? `${hold.lost.by_name || 'Another device'} took these photos over. Nothing was entered here.`
          : 'These photos were already entered or thrown away.', 'error');
        onClose();
        return;
      }
      const profileKey = await api.getActiveProfile();
      const out = await confirmSession(s, st, {
        profileKey,
        // Sent at once, with no device reference, and never kept (offline/deliveries.js).
        logSiv: (payload, target, opts) => logSivIntoTruckload(payload, target, { ...opts, website: true }),
        save: (next) => update(() => next),
        // Nothing is kept in the browser: the server links each photo to its SIV.
        keepPhotos: async () => {},
        // The server's id of a page's photo: every page of a set has one.
        photoIdOf: (pageId) => ref.current.pages.find((p) => p.id === pageId)?.photo_id || null,
      });
      await onChanged?.();
      const after = stateOf(out.session, { dup: null });
      const done = finished(out.session, after) && !out.refused.length;
      const ids = new Set(out.entered.map((p) => p.id));
      const matchedAr = arOnDevice(arCheck) ? enteredMatchingAr(out.session.papers.filter((p) => ids.has(p.id))) : null;
      if (!done) {
        setLastTap({ entered: out.entered.length, refused: out.refused.length, matchedAr });
        return;
      }
      try {
        await closeSet(out.session);
      } catch {
        // Its SIVs are in; only the close did not get there. Finish sends it again.
        setLastTap({ entered: out.entered.length, refused: 0, matchedAr });
        addToast(SET_NOT_CLOSED, 'error');
        return;
      }
      const all = enteredWhere(out.session);
      setResult({ ...out, ...all, done, waiting: false, matchedAr: arOnDevice(arCheck) ? enteredMatchingAr(all.entered) : null });
      await onChanged?.();
    } catch (err) {
      addToast(err?.message || 'That did not save.', 'error');
    } finally {
      setBusy(false);
    }
  };
  const onConfirmClick = () => { if (!askMatches(true)) doConfirm(); };

  const discardAll = async () => {
    try {
      await joinSettled(ref.current);
      await closeSet(ref.current, 'thrown');
      await onChanged?.();
      onClose();
    } catch (err) {
      addToast(err?.message || 'That did not work. Try again.', 'error');
    }
  };

  const doFinish = async () => {
    await joinSettled(ref.current);
    const s = ref.current;
    const st = stateOf(s);
    if (!canFinish(s, st)) return;
    setBusy(true);
    try {
      const left = st.view.filter((v) => v.leftOut && !v.paper.entered).map((v) => ({ paper: v.paper, why: leftOutWhy(v) }));
      const thrown = pagesToDiscard(s).length;
      await closeSet(s);
      const all = enteredWhere(s);
      setResult({
        ...all, refused: [], done: true, finished: true, leftOut: left, thrown, waiting: false,
        matchedAr: arOnDevice(arCheck) ? enteredMatchingAr(all.entered) : null,
      });
      await onChanged?.();
    } catch (err) {
      addToast(err?.message || 'That did not save.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const viewerItems = (paper) => paper.pageIds.map(pageOf).filter(Boolean).map((p, i) => ({
    photo: photoOf(p), label: `SIV ${paper.form.delivery_no || ''} · photo ${i + 1}`,
  }));
  const paneItems = (paper) => paper.pageIds.map(pageOf).filter(Boolean).map((p, i) => ({
    id: p.id, ...photoOf(p), failed: Boolean(shown.get(p.id)?.failed), label: `SIV ${paper.form.delivery_no || ''} · photo ${i + 1}`,
  }));

  // A person can say which paper a page is where no reader named it (webSets.js maySayKind).
  const say = (ids, kind) => { holdPlaces(); return update((s) => sayKind(s, ids, kind)); };

  const actionsFor = (v) => (
    <>
      {v.paper.target === 'skip'
        ? <Button size="sm" variant="secondary" onClick={() => setTarget(v.paper.id, 'this')}>Put it back</Button>
        : !v.leftOut && <Button size="sm" variant="ghost" onClick={() => setTarget(v.paper.id, 'skip')} data-testid="review-leave-out">Leave it out</Button>}
      {!v.paper.entered && maySayKind(session, v.paper.pageIds, 'manifest') && (
        <Button size="sm" variant="ghost" onClick={() => say(v.paper.pageIds, 'manifest')} data-testid="webset-say-manifest">It is a load manifest</Button>
      )}
    </>
  );

  const notRead = (paper) => {
    const whys = paper.pageIds.map((id) => pageOf(id)?.noReading).filter(Boolean);
    if (!whys.length || paper.entered) return null;
    const why = whys.find((w) => NOT_READ_TEXT[w]) || whys[0];
    return { why, text: NOT_READ_TEXT[why] || null, retry: whys.some((w) => !NO_RETRY.has(w)) };
  };

  // A paper left out shows only why it is left out; its other marks wait until it is put back.
  const card = (shownView) => {
    const v = shownView.leftOut
      ? { ...shownView, marks: shownView.marks.filter((m) => m.type === 'duplicate' || m.type === 'skipped' || m.type === 'apart') } : shownView;
    const nr = notRead(v.paper);
    return (
      <div key={v.paper.id} className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start" data-testid="webset-paper"
           data-delivery-no={v.paper.form.delivery_no || ''}>
        <WebPhotoPane items={paneItems(v.paper)} onTurn={turnPhoto} onRetry={retryPhoto}
                      onFull={(i) => setViewer({ items: viewerItems(v.paper), start: i })}
                      className="h-[70vh] lg:h-[calc(100vh-11rem)] lg:sticky lg:top-4" />
        <div className="min-w-0 space-y-3">
          {nr && (nr.text || nr.retry) && (
            <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-lg border border-amber-500 bg-amber-50"
                 role="status" data-testid="webset-not-read" data-why={nr.why}>
              {nr.text && (
                <p className="flex items-start gap-2 text-base font-semibold text-amber-950">
                  <NavIcon name="warning" className="w-5 h-5 mt-0.5 shrink-0" />
                  <span>{nr.text}</span>
                </p>
              )}
              {nr.retry && (
                <Button size="sm" variant="secondary" onClick={() => update((s) => askAgain(s, v.paper.pageIds))} data-testid="webset-read-again">
                  Try again
                </Button>
              )}
            </div>
          )}
          <SivReviewCard view={v} onPaper={onPaper(v.paper.id)} onAccept={onAccept(v.paper.id)}
                         productById={productById} onAnswer={() => askMatches(false, v)} onChangeMatch={changeMatch}
                         onPhotos={() => setViewer({ items: viewerItems(v.paper), start: 0 })} actions={actionsFor(v)}
                         keptUntil={v.paper.entered || keptForYears ? null : paperKeptUntil(session, v.paper)}
                         sizes={sizes} onSizes={(next) => { holdPlaces(); setSizes(next); }} deposits={deposits}
                         truckDay={dayOfPaper(v.paper)} arCheck={arCheck}
                         onChoose={(fieldId, value) => onPaper(v.paper.id)((p) => chooseValue(p, fieldId, value))} />
        </div>
      </div>
    );
  };

  const toEnterHere = view.filter((v) => !v.leftOut && !v.paper.entered);
  if (placed.current.when !== sortAgain) placed.current = { when: sortAgain, held: null, holding: false };
  const byPlace = arOnDevice(arCheck) ? placeByStanding(toEnterHere, placed.current.holding ? placed.current.held : null) : null;
  if (byPlace) placed.current.held = byPlace.held;
  // Nothing agrees with the AR on one reading, so there is no closed group: one list.
  const waitingHere = byPlace ? [...byPlace.waiting, ...byPlace.agreed] : toEnterHere;
  const enteredHere = view.filter((v) => !v.leftOut && v.paper.entered);
  const out = view.filter((v) => v.leftOut);
  const questionsLeft = matchQuestions(state).length;
  const finishable = canFinish(session, state);
  const waitsOn = state.toEnter.length ? confirmWaitsOn(state) : [];
  const tally = setTally(session, state);
  const allRead = toRead.length === 0;

  return (
    <div className="fixed inset-0 z-50 bg-slate-100 flex flex-col" role="dialog" aria-modal="true" aria-labelledby="webset-title"
         data-testid="webset-screen">
      <div className="flex items-start justify-between gap-3 px-4 sm:px-6 py-3 border-b border-slate-400 bg-white shrink-0">
        <h2 id="webset-title" className="text-xl font-bold text-slate-900">Papers by photo</h2>
        <button onClick={onClose} aria-label="Close" data-testid="webset-close"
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
            <section className={SECTION} data-testid="webset-photos">
              <p className={`${SECTION_TITLE} mb-3`}>Photos ({pages.length})</p>
              {!allRead && (
                <div className="mb-4 p-3 rounded-lg border border-blue-300 bg-blue-50" role="status" data-testid="webset-progress">
                  <p className="text-base font-semibold text-blue-950">
                    Reading photo {Math.min(pages.length, pages.length - toRead.length + 1)} of {pages.length}…
                  </p>
                  <div className="mt-2 h-3 rounded-full bg-blue-100 overflow-hidden" aria-hidden="true">
                    <div className="h-full bg-blue-700 transition-all"
                         style={{ width: `${Math.round(((pages.length - toRead.length) / Math.max(1, pages.length)) * 100)}%` }} />
                  </div>
                </div>
              )}
              <ul className="flex flex-wrap gap-3">
                {pages.map((pg, i) => {
                  const cap = pageCaption(pg, view, setAside);
                  const photo = photoOf(pg);
                  const aside = pg.state === 'read' && setAside.some((m) => m.pageIds.includes(pg.id));
                  return (
                    <li key={pg.id} className="flex items-stretch w-full sm:w-72 rounded-lg border-2 border-slate-300 overflow-hidden bg-white"
                        data-testid="webset-page" data-state={pg.state} data-kind={pg.kind || ''}>
                      <button type="button" disabled={!photo.url}
                              onClick={() => setViewer({ items: [{ photo, label: `Photo ${i + 1}` }], start: 0 })}
                              className="flex items-center justify-center w-20 min-h-[5rem] shrink-0 bg-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600"
                              aria-label={`Open photo ${i + 1}`}>
                        {photo.url
                          ? <img src={photo.url} alt="" className="max-w-full max-h-20 object-contain" style={{ transform: `rotate(${photo.turn}deg)` }} />
                          : <NavIcon name="photo" className="w-6 h-6 text-slate-500" />}
                      </button>
                      <div className="flex-1 min-w-0 p-2 flex items-start justify-between gap-1">
                        <div className="min-w-0">
                          <p className={`text-base break-words ${cap.tone}`} data-testid="webset-page-caption">
                            {pg.state !== 'read' && <Spinner size="sm" />} {cap.text}
                          </p>
                          {aside && maySayKind(session, [pg.id], 'siv') && (
                            <Button size="sm" variant="ghost" className="-ml-3 text-blue-800 underline" onClick={() => say([pg.id], 'siv')}
                                    data-testid="webset-say-siv">
                              It is an SIV
                            </Button>
                          )}
                        </div>
                        {pg.state === 'read' && !kept.has(pg.id) && (
                          <button type="button" onClick={() => dropPage(pg.id)} aria-label={`Remove photo ${i + 1}`}
                                  className="w-12 h-12 shrink-0 flex items-center justify-center rounded-lg text-slate-500 hover:text-red-700 hover:bg-red-50
                                             focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                                  data-testid="webset-page-remove">
                            <NavIcon name="close" className="w-5 h-5" />
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>

            {hasPapers && allRead && (
              <>
                {lastTap && (
                  <div className="mx-4 sm:mx-6 mt-5 p-4 rounded-xl border border-green-300 bg-green-50" role="status" data-testid="webset-entered-some">
                    <p className="text-base font-semibold text-green-950">
                      {lastTap.entered ? `Entered: ${plural(lastTap.entered, 'SIV')}.` : 'Nothing was entered.'}
                      {lastTap.entered > 0 && lastTap.matchedAr !== null ? ` ${matchedWords(lastTap.matchedAr, lastTap.entered)}` : ''}
                      {' '}{plural(state.toEnter.length, 'SIV')} still to enter.
                    </p>
                  </div>
                )}

                {state.dayMarks.length > 0 && (
                  <section className="px-4 sm:px-6 pt-5 space-y-3">
                    {state.dayMarks.map((d) => (
                      <DayMark key={d.key} dest={d} onChoose={(day) => chooseDay(d, day)} onOther={() => setAskDay(d)} />
                    ))}
                  </section>
                )}

                <section className="px-4 sm:px-6 py-5 space-y-8" data-testid="webset-papers">
                  {setAside.length > 0 && (
                    <p className="text-base text-slate-800" data-testid="webset-set-aside">Load manifest set aside — not entered.</p>
                  )}
                  {waitingHere.map(card)}
                </section>

                {enteredHere.length > 0 && (
                  <section className="px-4 sm:px-6 pb-5 space-y-8" data-testid="webset-entered">
                    <p className={SECTION_TITLE}>Entered</p>
                    {enteredHere.map(card)}
                  </section>
                )}

                {out.length > 0 && (
                  <section className="px-4 sm:px-6 pb-5 space-y-8" data-testid="webset-left-out">
                    <p className={SECTION_TITLE}>Left out — not entered</p>
                    {out.map(card)}
                  </section>
                )}
              </>
            )}

            {!hasPapers && allRead && setAside.length > 0 && (
              <p className="px-4 sm:px-6 pt-5 text-base text-slate-800" data-testid="webset-set-aside">Load manifest set aside — not entered.</p>
            )}

            {pages.length > 0 && allRead && (
              <section className={`px-4 sm:px-6 pb-8${hasPapers ? '' : ' pt-5'}`} data-testid="webset-discard">
                {!discarding ? (
                  <Button variant="ghost" onClick={() => setDiscarding(true)} className="text-red-700" data-testid="webset-discard-open">Throw these photos away</Button>
                ) : (
                  <div className="p-4 bg-red-50 rounded-lg border border-red-200">
                    <DiscardWords tally={tally} />
                    <div className="flex flex-wrap gap-2">
                      <Button variant="secondary" onClick={() => setDiscarding(false)}>Keep them</Button>
                      <Button variant="danger" onClick={discardAll} data-testid="webset-discard-yes">Yes, throw them away</Button>
                    </div>
                  </div>
                )}
              </section>
            )}
          </div>

          {hasPapers && (
            <div className="shrink-0 border-t border-slate-400 bg-white px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <p className="text-base text-slate-800 min-w-0" data-testid="webset-summary">
                  {!allRead
                    ? 'Reading the photos…'
                    : state.toEnter.length === 0
                      ? <span><b>Nothing left to enter.</b>{' '}{finishWords(tally)}</span>
                      : state.clean.length > 0
                        ? (
                          <span data-testid="webset-summary-clean">
                            <b>{plural(state.clean.length, 'SIV')} clean</b>
                            {state.remain > 0 ? ` · ${state.remain} not yet` : ''}
                            {questionsLeft > 0 ? ` · ${plural(questionsLeft, 'product question')} first` : ''}
                          </span>
                        )
                        : state.unresolved > 0
                          ? <span className="text-amber-900 font-semibold">{plural(state.unresolved, 'thing')} to check before Confirm</span>
                          : <span className="font-semibold">Waiting for the date on the SIV.</span>}
                </p>
                {allRead && !state.canConfirm && waitsOn.length > 0 && (
                  <ul className="mt-1 space-y-0.5" data-testid="webset-waits-on">
                    {waitsOn.slice(0, 3).map((w) => <li key={w} className="text-base text-slate-800 break-words">{w}</li>)}
                    {waitsOn.length > 3 && <li className="text-base text-slate-800">…and {plural(waitsOn.length - 3, 'more SIV')}.</li>}
                  </ul>
                )}
              </div>
              {finishable ? (
                <Button size="lg" onClick={doFinish} loading={busy} data-testid="webset-finish">Finish</Button>
              ) : (
                <Button size="lg" onClick={onConfirmClick} disabled={!allRead || !state.canConfirm} loading={busy} data-testid="webset-confirm">
                  Confirm
                </Button>
              )}
            </div>
          )}
        </>
      )}

      {question && (
        <ArticleMatchModal
          questions={question.questions} products={products} suggestions={suggestions} listError={listError}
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
