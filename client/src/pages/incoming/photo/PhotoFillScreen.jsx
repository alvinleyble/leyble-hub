import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import NavIcon from '../../../components/layout/NavIcon';
import Button from '../../../components/ui/Button';
import FormField from '../../../components/ui/FormField';
import Spinner from '../../../components/ui/Spinner';
import { api } from '../../../api/client';
import { useToast } from '../../../components/ui/Toast';
import { checkIsOnline } from '../../../offline/status.js';
import { getCachedProducts } from '../../../offline/catalogue.js';
import { loadArticleMatches, matchFor } from '../../../offline/articleMatches.js';
import {
  heldTruckloadDetail, logManifestLocalFirst, logSivIntoTruckload, papersFor, queuedPapers,
} from '../../../offline/truckloads.js';
import { keepPhotos, loadSession, removeSession, saveSession } from '../../../offline/paperPhotos.js';
import { drainOutbox } from '../../../offline/outbox.js';
import { dayOf } from '../../../utils/priceHistory.js';
import { paperNumberKey } from '../../../utils/sivTotals.js';
import { describeCheckRow } from '../../../utils/truckloadCheck.js';
import { applyMatches } from '../DeliveryFormModal.jsx';
import ArticleMatchModal from '../ArticleMatchModal';
import { loadEmptySizes } from '../../../offline/emptySizes.js';
import { MoveDialog, fmtDay } from '../TruckloadDialogs.jsx';
import { plural, statusLabel, truckloadNumber } from '../truckloadStatus.js';
import {
  addPhotos, applyAnswers, confirmSession, finished, matchQuestions, newSession, pagesToDiscard,
  readWaiting, removePage, resumeSession, reviewState,
} from './photoSession.js';
import { isSmallPhoto, pickPhotos, photoSrc, readerAvailable, removePhoto, screenTurn, takePhoto } from './textReader.js';
import { ManifestReviewCard, SivReviewCard } from './ReviewPaperCard.jsx';
import PhotoViewer from './PhotoViewer.jsx';

// A truckload's papers by photo: take or choose photos of every page, in any order;
// each is read on the device; then ONE review screen lists the load manifest and each
// SIV as read, with every value editable and every doubt marked; ONE Confirm enters
// them all. Nothing is entered and no stock moves until Confirm. The logic is in
// photoSession.js; this file is the screen.

const SECTION = 'px-4 sm:px-6 py-5 border-b border-slate-300 bg-white';
const SECTION_TITLE = 'text-sm font-bold text-slate-600 uppercase tracking-widest';
const INPUT = `w-full h-12 px-3 border border-slate-300 rounded-lg text-base text-slate-900 bg-white
               focus:outline-none focus:ring-2 focus:ring-blue-600`;

const REFUSAL = {
  'not-paper': 'This is not an SIV or a load manifest. Take it again, straight on, with the whole page in the photo.',
  failed: 'This photo could not be read. Take it again.',
};

function pageCaption(page, view) {
  if (page.state === 'waiting') return { text: 'Waiting to be read', tone: 'text-slate-700' };
  if (page.state === 'reading') return { text: 'Reading…', tone: 'text-blue-800 font-semibold' };
  if (page.state === 'refused' || page.state === 'failed') return { text: REFUSAL[page.refusal] || REFUSAL.failed, tone: 'text-red-800 font-semibold' };
  const paper = view.find((v) => v.paper.pageIds.includes(page.id))?.paper;
  const counter = (paper?.pages || []).find((p) => p.id === page.id);
  const pg = counter?.of > 1 ? ` · page ${counter.n ?? '?'} of ${counter.of}` : '';
  if (!paper) return { text: 'Photographed twice — counted once', tone: 'text-slate-700' };
  if (paper.kind === 'manifest') return { text: `Load manifest${pg}`, tone: 'text-slate-800' };
  return { text: `SIV ${paper.form.delivery_no || '(Delivery No not read)'}${pg}`, tone: 'text-slate-800' };
}

/**
 * @param {string}   [sessionId]   an unfinished session to resume
 * @param {object}   [target]      the truckload, when opened inside one
 * @param {object[]} truckloads    the Incoming list (merged with waiting papers)
 * @param {object}   queued        this device's waiting papers ({ sivs, manifests })
 * @param {Function} findDuplicate (exceptId) → (deliveryNoKey) → SIV already holding it
 */
export default function PhotoFillScreen({ sessionId = null, target = null, truckloads = [], queued = { sivs: [], manifests: [] },
  findDuplicate, onClose, onChanged, start = null }) {
  const { addToast } = useToast();
  const [session, setSessionState] = useState(null);
  const ref = useRef(null);
  const saveTimer = useRef(null);
  const readingRun = useRef(false);
  const [products, setProducts] = useState([]);
  const [matches, setMatches] = useState(new Map());
  const [detail, setDetail] = useState(null);
  const [question, setQuestion] = useState(null);
  const [moveFor, setMoveFor] = useState(null);
  const [viewer, setViewer] = useState(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [discarding, setDiscarding] = useState(false);
  const [adding, setAdding] = useState(false);
  // The remembered sizes of empties that go back (migration 055), shared by every SIV here.
  const [sizes, setSizes] = useState(new Map());

  // ── The session: held in a ref so the reading loop always works on the latest ──
  const persist = useCallback((s, { now = false } = {}) => {
    clearTimeout(saveTimer.current);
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
    (async () => {
      const held = sessionId ? await loadSession(sessionId) : null;
      const s = held ? resumeSession(held) : newSession(target);
      if (!alive) return;
      ref.current = s;
      setSessionState(s);
    })();
    return () => { alive = false; };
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
    loadEmptySizes().then(setSizes).catch(() => {});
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
      });
    } finally {
      readingRun.current = false;
    }
  }, [update]);
  useEffect(() => {
    if (session?.pages.some((p) => p.state === 'waiting') && readerAvailable()) runReading();
  }, [session, runReading]);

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

  // ── Where the papers go, and what is already on that truckload ──
  const prelim = useMemo(() => (session ? reviewState(session, { truckloads }) : null), [session, truckloads]);
  const targetId = prelim?.target.kind === 'existing' ? prelim.target.id : null;
  useEffect(() => {
    if (!targetId) { setDetail(null); return; }
    let alive = true;
    api.get(`/incoming/truckloads/${targetId}`)
      .catch(async () => (await heldTruckloadDetail(targetId))?.value || null)
      .then((d) => { if (alive) setDetail(d); });
    return () => { alive = false; };
  }, [targetId]);
  const existing = useMemo(() => {
    if (!prelim) return null;
    const row = prelim.row;
    if (!row && !detail) return null;
    const waiting = papersFor(row ? { ...row, client_keys: detail?.client_keys || row.client_keys } : null, queued);
    return {
      manifest: detail?.manifest || waiting.manifests[0] || null,
      sivs: [...(detail?.sivs || []), ...waiting.sivs],
    };
  }, [prelim, detail, queued]);
  const dupFinder = useMemo(() => (findDuplicate ? findDuplicate(null) : null), [findDuplicate]);
  const state = useMemo(() => (session ? reviewState(session, { truckloads, existing, findDuplicate: dupFinder }) : null),
    [session, truckloads, existing, dupFinder]);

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
  // The truckload by its number, or — before it has one — by the day the truck came.
  const numbered = state.target.kind === 'existing'
    ? (state.row || { shipment_no: existing?.manifest?.shipment_no, sivs: existing?.sivs })
    : state.row;
  const hasNumber = Boolean(numbered && (numbered.shipment_no || numbered.number_key
    || (numbered.sivs || []).some((x) => x.load_no)));
  const truckName = hasNumber
    ? truckloadNumber(numbered)
    : (state.target.kind === 'new' ? 'A new truckload' : `The truckload of ${fmtDay(state.row?.received_at || session.day)}`);

  // ── Photos in ──
  const addFrom = async (source) => {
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
      await update((s) => addPhotos(s, photos, source), { now: true });
    } catch (err) {
      addToast(err?.message || 'No photo was added.', 'error');
    } finally {
      setAdding(false);
    }
  };

  const dropPage = async (pageId) => {
    const next = await removePage(ref.current, pageId);
    await update(() => next, { now: true });
  };

  const onPaper = (id) => (fn) => update((s) => ({
    ...s,
    papers: s.papers.map((p) => {
      if (p.id !== id) return p;
      const next = fn(p);
      return next.kind === 'siv' ? { ...next, form: { ...next.form, lines: applyMatches(next.form.lines, matches) } } : next;
    }),
  }));
  const onAccept = (id) => (markId, on) => update((s) => ({
    ...s,
    papers: s.papers.map((p) => (p.id === id ? { ...p, accepted: { ...p.accepted, [markId]: on } } : p)),
  }));
  const setTarget = (id, t) => update((s) => ({ ...s, papers: s.papers.map((p) => (p.id === id ? { ...p, target: t } : p)) }));

  // ── The match question ──
  const askMatches = (thenConfirm) => {
    const qs = matchQuestions(state);
    if (!qs.length) return false;
    setQuestion({ mode: thenConfirm ? 'confirm' : 'answer', questions: qs });
    return true;
  };
  const onAnswer = async (answers) => {
    const mode = question.mode;
    const change = question.change;
    setQuestion(null);
    if (change) {
      await update((s) => ({
        ...s,
        papers: s.papers.map((p) => (p.kind !== 'siv' ? p : {
          ...p,
          form: { ...p.form, lines: p.form.lines.map((l) => (paperNumberKey(l.article_no) === change
            ? { ...l, product_id: String(answers[change]), match_source: 'changed', _matchKey: change } : l)) },
        })),
      }));
      return;
    }
    const next = await update((s) => applyAnswers(s, answers), { now: true });
    if (mode === 'confirm') doConfirm(next);
  };
  const changeMatch = (line) => {
    const key = paperNumberKey(line.article_no);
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

  const complete = async (here, { acceptGaps }) => {
    if (!checkIsOnline()) return { complete: false, reason: 'offline' };
    await settleSync();
    let id = here.id;
    const rows = await api.get('/incoming/truckloads').catch(() => null);
    if (!rows) return { complete: false, reason: 'offline' };
    if (!id) id = rows.find((r) => (r.client_keys || []).includes(here.client_key))?.id;
    if (!id) return { complete: false, reason: 'waiting' };
    const row = rows.find((r) => String(r.id) === String(id));
    const waiting = papersFor(row || { id, client_keys: [here.client_key].filter(Boolean) }, await queuedPapers());
    if (waiting.sivs.length || waiting.manifests.length) return { complete: false, reason: 'waiting' };
    try {
      await api.post(`/incoming/truckloads/${id}/confirm`, { accept_gaps: acceptGaps });
      return { complete: true, id };
    } catch (err) {
      return { complete: false, reason: err?.data?.code === 'check_gaps' ? 'gaps-changed' : (err?.message || 'not-confirmed') };
    }
  };

  const doConfirm = async (s = ref.current) => {
    const st = reviewState(s, { truckloads, existing, findDuplicate: dupFinder });
    if (!st.canConfirm) return;
    setBusy(true);
    try {
      const profileKey = await api.getActiveProfile();
      const out = await confirmSession(s, st, {
        profileKey,
        logManifest: logManifestLocalFirst,
        logSiv: logSivIntoTruckload,
        save: (next) => update(() => next, { now: true }),
        keepPhotos,
        complete,
      });
      const after = reviewState(out.session, { truckloads, existing, findDuplicate: null });
      const done = finished(out.session, after) && !out.refused.length;
      if (done) {
        for (const pg of pagesToDiscard(out.session)) await removePhoto(pg.photo?.path);
        ref.current = { ...out.session, _done: true };
        await removeSession(out.session.id);
      }
      if (!out.complete) await settleSync();
      setResult({
        ...out, done, waiting: (await papersWaiting()) > 0, gaps: st.gaps, wantedComplete: st.check.allAgree || s.acceptGaps,
        gapsAccepted: !st.check.allAgree && Boolean(s.acceptGaps),
      });
      await onChanged?.();
    } catch (err) {
      addToast(err?.message || 'That did not save.', 'error');
    } finally {
      setBusy(false);
    }
  };
  const onConfirmClick = () => { if (!askMatches(true)) doConfirm(); };

  // Safe while a photo is still being read: the session is emptied and marked done
  // first, so the reading loop finds its page gone and stops, and nothing saves it again.
  const discardAll = async () => {
    const { id, pages: all } = ref.current;
    clearTimeout(saveTimer.current);
    ref.current = { ...ref.current, pages: [], _done: true };
    for (const pg of all) await removePhoto(pg.photo?.path);
    await removeSession(id);
    onClose();
  };

  const photosOf = (paper) => {
    const items = paper.pageIds.map((id) => pages.find((p) => p.id === id)).filter(Boolean).map((p, i) => ({
      photo: p.photo, label: `${paper.kind === 'siv' ? `SIV ${paper.form.delivery_no || ''}` : 'Load manifest'} · photo ${i + 1}`,
    }));
    setViewer({ items, start: 0 });
  };

  const smallPhotoOf = (paper) => paper.pageIds.some((id) => isSmallPhoto(pages.find((p) => p.id === id)?.photo));

  const actionsFor = (v) => {
    const p = v.paper;
    const loadMark = v.marks.find((m) => m.type === 'load-no');
    const moved = p.target && p.target !== 'this' && p.target !== 'skip';
    return (
      <>
        {moved && (
          <span className="self-center text-base text-slate-800" data-testid="review-moved-to">
            Goes into: <span className="font-semibold">{p.target.label}</span>
          </span>
        )}
        {(loadMark || moved) && (moved
          ? <Button size="sm" variant="secondary" onClick={() => setTarget(p.id, 'this')}>Keep it on this truckload</Button>
          : <Button size="sm" variant="secondary" onClick={() => setMoveFor(p)} data-testid="review-move">Move to another truckload</Button>)}
        {p.target === 'skip'
          ? <Button size="sm" variant="secondary" onClick={() => setTarget(p.id, 'this')}>Put it back</Button>
          : !v.leftOut && <Button size="sm" variant="ghost" onClick={() => setTarget(p.id, 'skip')} data-testid="review-leave-out">Leave it out</Button>}
      </>
    );
  };

  // A paper left out of Confirm shows only why it is left out; its other marks wait
  // until it is put back.
  const card = (shown) => { const v = shown.leftOut ? { ...shown, marks: shown.marks.filter((m) => m.type === 'duplicate') } : shown; return (v.paper.kind === 'siv' ? (
    <SivReviewCard key={v.paper.id} view={v} onPaper={onPaper(v.paper.id)} onAccept={onAccept(v.paper.id)}
                   productById={productById} onAnswer={() => askMatches(false)} onChangeMatch={changeMatch}
                   onPhotos={() => photosOf(v.paper)} actions={actionsFor(v)} smallPhoto={smallPhotoOf(v.paper)}
                   sizes={sizes} onSizes={setSizes} truckDay={dayOf(state.row?.received_at) || session?.day} />
  ) : (
    <ManifestReviewCard key={v.paper.id} view={v} onPaper={onPaper(v.paper.id)} onAccept={onAccept(v.paper.id)}
                        productNameFor={(a) => { const m = matchFor(matches, a); return m?.product_name ? `${m.sku ? `${m.sku} · ` : ''}${m.product_name}` : null; }}
                        onPhotos={() => photosOf(v.paper)} actions={actionsFor(v)} smallPhoto={smallPhotoOf(v.paper)} />
  )); };

  const isApart = (v) => v.marks.some((m) => m.type === 'load-no' && !m.accepted) || (v.paper.target && v.paper.target !== 'this' && v.paper.target !== 'skip');
  const here = view.filter((v) => !v.leftOut && !isApart(v));
  const apart = view.filter((v) => !v.leftOut && isApart(v));
  const out = view.filter((v) => v.leftOut);
  const questionsLeft = matchQuestions(state).length;

  return (
    <div className="fixed inset-0 z-50 bg-slate-100 flex flex-col" role="dialog" aria-modal="true" aria-labelledby="photofill-title"
         data-testid="photofill-screen">
      {/* Header */}
      <div className="flex items-start justify-between gap-3 px-4 sm:px-6 py-3 border-b border-slate-400 bg-white shrink-0">
        <div className="min-w-0">
          <h2 id="photofill-title" className="text-xl font-bold text-slate-900">Papers by photo</h2>
          <p className="text-base text-slate-700 break-words" data-testid="photofill-target">
            {state.joined && !result ? `Joins ${truckName}, already on the list` : truckName}{hasNumber || state.target.kind === 'new' ? ` · came ${fmtDay(session.day)}` : ''}
          </p>
        </div>
        <button onClick={onClose} aria-label="Close" data-testid="photofill-close"
                className="w-12 h-12 shrink-0 flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-700
                           hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600">
          <NavIcon name="close" className="w-6 h-6" />
        </button>
      </div>

      {result ? (
        <ResultView result={result} truckName={truckName} onClose={onClose} onBack={() => setResult(null)} />
      ) : (
        <>
          <div className="flex-1 overflow-y-auto">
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
              {!readerAvailable() && (
                <p className="mb-3 text-base text-amber-900" role="status">Photos are read in the app on a device.</p>
              )}
              {!pages.length ? (
                <p className="text-base text-slate-700">
                  Photograph every page of this truck's papers — the load manifest and each SIV — in any order.
                  Hold the device close so the page fills the photo.
                </p>
              ) : (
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
                      <p className="mt-2 text-sm text-blue-950">Each photo takes a few seconds. You can keep taking photos meanwhile.</p>
                    </div>
                  )}
                  <ul className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                    {pages.map((pg, i) => {
                      const cap = pageCaption(pg, view);
                      return (
                        <li key={pg.id} className={`rounded-lg border-2 overflow-hidden bg-white ${pg.state === 'refused' || pg.state === 'failed' ? 'border-red-400' : 'border-slate-300'}`}
                            data-testid="photofill-page" data-state={pg.state} data-refusal={pg.refusal || ''}>
                          <button type="button" onClick={() => setViewer({ items: [{ photo: pg.photo, label: `Photo ${i + 1}` }], start: 0 })}
                                  className="block w-full h-32 bg-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600"
                                  aria-label={`Open photo ${i + 1}`}>
                            <img src={photoSrc(pg.photo, { thumb: true })} alt="" className="w-full h-full object-contain"
                                 style={{ transform: `rotate(${screenTurn(pg.photo, { thumb: true })}deg)` }} />
                          </button>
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
                  {session.repeats.length > 0 && (
                    <ul className="mt-3 space-y-1" data-testid="photofill-repeats">
                      {session.repeats.map((r) => (
                        <li key={r.pageId} className="text-base text-slate-800">
                          {r.kind === 'siv' ? `SIV ${r.number || ''}` : 'The load manifest'}{r.n ? `, page ${r.n},` : ''} was photographed twice. It is counted once.
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </section>

            {hasPapers && toRead.length === 0 && (
              <>
                {/* ── The truckload ── */}
                <section className={SECTION} data-testid="photofill-truckload">
                  <p className={`${SECTION_TITLE} mb-3`}>Truckload</p>
                  {state.target.kind === 'new' ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                      <p className="text-base text-slate-800">These papers start a new truckload.</p>
                      <FormField label="Day the truck came" required>
                        <input type="date" value={session.day} className={INPUT} data-testid="photofill-day"
                               onChange={(e) => update((s) => ({ ...s, day: e.target.value || s.day }))} />
                      </FormField>
                    </div>
                  ) : (
                    <p className="text-base text-slate-800">
                      {state.joined ? 'These papers have the number of a truckload already on the list, so they are added to it: ' : 'Adding to '}
                      <span className="font-semibold">{hasNumber ? truckName : truckName.replace(/^The /, 'the ')}</span>
                      {state.row?.status ? ` (${statusLabel(state.row.status)})` : ''}.
                    </p>
                  )}
                  <PapersCheck state={state} session={session} update={update} />
                </section>

                <section className="px-4 sm:px-6 py-5 space-y-4" data-testid="photofill-papers">
                  {here.map(card)}
                </section>

                {apart.length > 0 && (
                  <section className="px-4 sm:px-6 pb-5 space-y-4" data-testid="photofill-apart">
                    <p className={SECTION_TITLE}>Load No differs — another truck?</p>
                    <p className="text-base text-slate-700">
                      Keep each on this truckload, or move it to the truckload it came on.
                    </p>
                    {apart.map(card)}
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
            {pages.length > 0 && (
              <section className={`px-4 sm:px-6 pb-8${hasPapers && toRead.length === 0 ? '' : ' pt-5'}`} data-testid="photofill-discard">
                {!discarding ? (
                  <Button variant="ghost" onClick={() => setDiscarding(true)} className="text-red-700" data-testid="photofill-discard-open">Throw these photos away</Button>
                ) : (
                  <div className="p-4 bg-red-50 rounded-lg border border-red-200">
                    <p className="text-base font-semibold text-red-900 mb-1">Throw away every photo and what was read?</p>
                    <p className="text-sm text-red-800 mb-3">Nothing has been entered from them. This can't be undone.</p>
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
              <p className="text-base text-slate-800 min-w-0" data-testid="photofill-summary">
                {toRead.length > 0
                  ? 'Reading the photos…'
                  : state.unresolved > 0
                    ? <span className="text-amber-900 font-semibold">{plural(state.unresolved, 'thing')} to check before Confirm</span>
                    : state.toEnter.length === 0
                      ? 'Nothing left to enter.'
                      : <>
                          {plural(state.toEnter.filter((v) => v.paper.kind === 'siv').length, 'SIV')}
                          {state.toEnter.some((v) => v.paper.kind === 'manifest') ? ' and the load manifest' : ''} ready
                          {questionsLeft > 0 ? ` · ${plural(questionsLeft, 'product question')} first` : ''}
                        </>}
              </p>
              <Button size="lg" onClick={onConfirmClick} disabled={!state.canConfirm} loading={busy} data-testid="photofill-confirm">
                Confirm
              </Button>
            </div>
          )}
        </>
      )}

      {question && (
        <ArticleMatchModal
          questions={question.questions} products={products}
          title={question.mode === 'change' ? 'Change which product this is' : undefined}
          confirmLabel={question.mode === 'confirm' ? 'Remember and confirm' : (question.mode === 'change' ? 'Use this product' : 'Remember')}
          onAnswer={onAnswer} onClose={() => setQuestion(null)}
        />
      )}
      {moveFor && (
        <MoveDialog
          what={moveFor.kind === 'siv' ? `SIV ${moveFor.form.delivery_no || ''}`.trim() : 'the load manifest'}
          truckloads={truckloads} currentId={state.target.kind === 'existing' ? state.target.id : null}
          forManifest={moveFor.kind === 'manifest'}
          onClose={() => setMoveFor(null)}
          onMove={(where) => {
            const t = where.new_truckload
              ? { new: true, label: 'A new truckload' }
              : { truckload_id: where.truckload_id, label: truckloadNumber(truckloads.find((x) => String(x.id) === String(where.truckload_id)) || {}) };
            setTarget(moveFor.id, t);
            setMoveFor(null);
          }}
        />
      )}
      {viewer && <PhotoViewer items={viewer.items} start={viewer.start} onClose={() => setViewer(null)} />}
    </div>
  );
}

function PapersCheck({ state, session, update }) {
  const { check, gaps } = state;
  return (
    <div className="mt-4" data-testid="photofill-check">
      <p className="text-base font-semibold text-slate-900 mb-2">Are all the papers in?</p>
      {!check.hasManifest ? (
        <p className="text-base text-slate-700">No load manifest among these papers or on the truckload, so the SIVs cannot be compared with it.</p>
      ) : check.rows.length === 0 ? (
        <p className="text-base text-slate-700">The load manifest has no product rows yet.</p>
      ) : (
        <>
          {check.allAgree && (
            <p className="mb-2 text-base font-semibold text-green-800 flex items-center gap-2" data-testid="photofill-check-agree">
              <NavIcon name="check" className="w-5 h-5" /> The load manifest and the SIVs agree.
            </p>
          )}
          <ul className="divide-y divide-slate-200 border border-slate-300 rounded-lg">
            {check.rows.map((row) => (
              <li key={row.article_key} className="flex items-start gap-3 px-3 py-2" data-testid="photofill-check-row" data-state={row.state}>
                <NavIcon name={row.state === 'agree' ? 'check' : 'warning'} className={`w-5 h-5 mt-0.5 shrink-0 ${row.state === 'agree' ? 'text-green-700' : 'text-amber-700'}`} />
                <div className="min-w-0">
                  <p className="text-base text-slate-900 break-words">{row.article_no}{row.description ? ` · ${row.description}` : ''}</p>
                  <p className={`text-base ${row.state === 'agree' ? 'text-slate-700' : 'text-amber-900 font-semibold'}`}>{describeCheckRow(row)}</p>
                </div>
              </li>
            ))}
          </ul>
          {check.extra.map((e) => (
            <p key={e.article_key} className="mt-2 text-base text-amber-900">{e.article_no}: on an SIV, not on the load manifest ({plural(e.sivs, 'case')})</p>
          ))}
        </>
      )}
      {gaps.length > 0 ? (
        <label className="mt-3 flex items-start gap-3 min-h-[48px] p-3 rounded-lg border border-slate-300 cursor-pointer" data-testid="photofill-accept-gaps">
          <input type="checkbox" className="mt-1 w-6 h-6 shrink-0" checked={Boolean(session.acceptGaps)}
                 onChange={(e) => update((s) => ({ ...s, acceptGaps: e.target.checked }))} />
          <span className="text-base text-slate-800">
            This is how the truck really came: mark the truckload {statusLabel('complete')} anyway.
            <span className="block text-sm text-slate-600">If you leave this off, everything is still entered and the truckload stays {statusLabel('incomplete')}.</span>
          </span>
        </label>
      ) : check.allAgree ? (
        <p className="mt-2 text-sm text-slate-600">Confirm marks the truckload {statusLabel('complete')}.</p>
      ) : null}
    </div>
  );
}

function ResultView({ result, truckName, onClose, onBack }) {
  const sivs = result.entered.filter((p) => p.kind === 'siv').length;
  const manifest = result.entered.some((p) => p.kind === 'manifest');
  const { waiting } = result;
  const todo = [];
  if (result.refused.length) {
    for (const r of result.refused) {
      todo.push(`${r.paper.kind === 'siv' ? `SIV ${r.paper.form.delivery_no}` : 'The load manifest'} was not saved: ${r.reason}`);
    }
  }
  if (!result.complete && result.wantedComplete && !result.refused.length) {
    if (result.reason === 'offline' || result.reason === 'waiting') {
      todo.push(`Marking the truckload ${statusLabel('complete')} needs a connection. When the papers have synced, open ${truckName} and tap “Confirm all papers are in”.`);
    } else if (result.reason === 'gaps-changed') {
      todo.push('The papers changed on another device. Open the truckload, look again, and confirm it there.');
    } else if (result.reason) {
      todo.push(`The truckload was not marked ${statusLabel('complete')}. Open it and tap “Confirm all papers are in”.`);
    }
  }
  return (
    <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-6" data-testid="photofill-result">
      <div className="max-w-xl mx-auto bg-white rounded-xl border border-slate-300 p-5 space-y-4">
        <p className="text-xl font-bold text-slate-900 flex items-center gap-2">
          <NavIcon name={result.refused.length ? 'warning' : 'check'} className="w-6 h-6" />
          {result.entered.length
            ? `Entered: ${plural(sivs, 'SIV')}${manifest ? ' and the load manifest' : ''}.`
            : 'Nothing was entered.'}
        </p>
        {sivs > 0 && (
          <p className="text-base text-slate-800">
            {waiting ? 'Saved on this device. They will sync, and stock will go up on every device, when connected.' : 'Stock is up.'}
          </p>
        )}
        {result.complete && (
          <p className="text-base font-semibold text-green-800" data-testid="photofill-result-complete">
            {result.gapsAccepted
              ? `The truckload is ${statusLabel('complete')}, as the truck really came: the papers do not all agree, and you accepted that.`
              : `The truckload is ${statusLabel('complete')}: all its papers are in.`}
          </p>
        )}
        {!result.complete && !result.wantedComplete && result.entered.length > 0 && (
          <p className="text-base text-slate-800">The truckload stays {statusLabel('incomplete')}: the papers do not all agree yet.</p>
        )}
        {todo.length > 0 && (
          <div>
            <p className="text-base font-semibold text-slate-900">Left to do</p>
            <ul className="mt-1 space-y-1 list-disc pl-5">
              {todo.map((t) => <li key={t} className="text-base text-slate-800">{t}</li>)}
            </ul>
          </div>
        )}
        <p className="text-sm text-slate-600">The photos are kept on this device with their papers.</p>
        <div className="flex flex-wrap gap-2 justify-end">
          {!result.done && <Button variant="secondary" onClick={onBack}>Back to the papers</Button>}
          <Button onClick={onClose} data-testid="photofill-done">Done</Button>
        </div>
      </div>
    </div>
  );
}
