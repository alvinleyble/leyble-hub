import React, { useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useRefreshListener } from '../../offline/refresh';
import { api } from '../../api/client';
import { useToast } from '../../components/ui/Toast';
import Page, { SECTION_GAP } from '../../components/ui/Page';
import PageHeader from '../../components/ui/PageHeader';
import SearchFilterBar, { FilterField, FILTER_INPUT } from '../../components/ui/SearchFilterBar';
import Spinner from '../../components/ui/Spinner';
import Button from '../../components/ui/Button';
import NavIcon from '../../components/layout/NavIcon';
import OfflineBanner from '../../components/ui/OfflineBanner';
import { loadWithCache, TRUCKLOADS_CACHE } from '../../offline/backOfficeCache.js';
import { forgetDeletedTruckloads, mergeTruckloads, queuedPapers } from '../../offline/truckloads.js';
import { loadSivList, mergeSivRows } from '../../offline/sivList.js';
import { subscribeOutbox } from '../../offline/outbox.js';
import { laterTime, queuedSivReports, refusedSivReports } from '../../offline/sivReports.js';
import { loadArticleMatches, loadArticleSuggestions } from '../../offline/articleMatches.js';
import { makeFindDuplicate } from './findDuplicate.js';
import TruckloadPanel from './TruckloadPanel.jsx';
import DeliveryFormModal from './DeliveryFormModal.jsx';
import PhotoFillScreen from './photo/PhotoFillScreen.jsx';
import PhotoTakeScreen from './photo/PhotoTakeScreen.jsx';
import PartnerKonnectScreen from './partnerkonnect/PartnerKonnectScreen.jsx';
import SivSheet, {
  SheetPager, dayOf, filterLines, isArchivedLine, isVoidedLine, paginateSheet, sheetLines,
} from './SivSheet.jsx';
import {
  ALL_SIVS, CHECK_OUTCOMES, PAYMENT_STATES, outcomeLabel, paymentLabel,
} from './partnerkonnect/checkWords.js';
import { subscribePhotoSessions } from '../../offline/paperPhotos.js';
import { expireOldPhotos } from '../../offline/photoExpiry.js';
import { loadToEnter, runPhotoSets, subscribePhotoSets } from '../../offline/photoSets.js';
import { useSignedInUser } from '../../context/AuthContext.jsx';
import { loadPartnerKonnectCheck } from '../../offline/partnerKonnectCheck.js';
import { fmtDay } from './TruckloadDialogs.jsx';
import { WEBSITE } from '../../config/website';
import useLatestRead from '../../utils/useLatestRead';

// Incoming Supplies opens on the sheet: one line per SIV, arranged as the AR's Payment
// page is (SivSheet.jsx). A line opens its SIV's truckload. There is no step to start a
// truckload: an SIV goes to the live truckload with its Load No, or starts one.
//
// An archived SIV — sixty days after its truck came (utils/sivArchive.js) — is off the
// sheet and listed through the filter. Only the screen leaves it out: the AR check, its
// "no papers yet" line, Returns and stock all still count it. A voided truckload's grey
// line is left out the same way, until "Show voided" is on.
//
// The truckload list (migration 054) is still read, not shown: entering papers, the
// duplicate Delivery No check and opening a line all need it.

// `now` is the clock the 60 days are counted on (utils/sivArchive.js), and the 14 days a
// photo is kept (utils/photoDays.js, offline/photoExpiry.js); a test passes one.
export default function IncomingPage({ now: nowProp, website = WEBSITE } = {}) {
  const { addToast } = useToast();
  const navigate = useNavigate();
  const user = useSignedInUser();

  const [truckloads, setTruckloads] = useState([]);
  const [sivRows, setSivRows]       = useState([]);
  const [loading, setLoading]       = useState(true);
  const [opened, setOpened]         = useState(null);
  const [typing, setTyping]         = useState(false);

  const [query, setQuery]       = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate]     = useState('');
  // The archived SIVs, sixty days after their truck came, are listed only through this
  // filter (and then only they are).
  const [archived, setArchived] = useState(false);
  // A voided truckload's line, only with "Show voided".
  const [showVoided, setShowVoided] = useState(false);
  // Paying, as the AR shows it: '' (all SIVs), or still to pay, previously ticked, paid.
  const [payment, setPayment] = useState('');
  // The check's outcome: '' (all SIVs), or Differs, Matches, Not in AR…
  const [outcome, setOutcome] = useState('');
  // The page of the list: 1 holds everything not paid yet; the paid SIVs follow.
  const [page, setPage] = useState(1);

  const [fromCache, setFromCache] = useState(false);
  // The website only: the one line a failed read left (no copy is kept), shown where
  // the sheet would be.
  const [loadError, setLoadError] = useState('');
  const [cachedAt, setCachedAt]   = useState(null);
  const [queued, setQueued]       = useState({ sivs: [], manifests: [] });
  // Report taps not yet on the server: this device's outbox, and the ones just made here
  // (Map: SIV id → time). The server's `reported_at` takes over once they sync.
  const [reportsWaiting, setReportsWaiting] = useState(() => new Map());
  const [reportsJustMade, setReportsJustMade] = useState(() => new Map());
  // Papers by photo, inside a truckload: the screen open ({ target }).
  const [photoFill, setPhotoFill] = useState(null);
  // "+ New SIV" → Camera or Gallery: the photo screen open ('camera' | 'pick'). Its
  // photos go to "To enter" (offline/photoSets.js), which counts what waits there.
  const [photoTake, setPhotoTake] = useState(null);
  const [toEnter, setToEnter]     = useState(null);
  // Counts the times the photo screen closed, so a truckload open under it reads its
  // papers again and shows the ones just added.
  const [photosClosed, setPhotosClosed] = useState(0);
  // The AR itself, inside the app: sign in, and its statement is read and kept.
  // The Dashboard's AR tab opens it straight from its "Read AR now" link.
  const location = useLocation();
  // The live AR opens only in the Android app (ADR 0027 #8): the website never offers it.
  const [partnerKonnect, setPartnerKonnect] = useState(Boolean(location.state?.openAr) && !website);
  useEffect(() => {
    // Once opened, forget the ask, so going back to Incoming later does not reopen it.
    if (location.state?.openAr) navigate(location.pathname, { replace: true, state: null });
  }, [location, navigate]);
  const [arCheck, setArCheck] = useState(null);
  const startRead        = useLatestRead();
  const startToEnterRead = useLatestRead();

  // ADR 0015 §9 — both lists read offline from the copy held last. The find box and
  // the filters work on the sheet's lines here, online or not.
  const load = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    const isLatest = startRead();
    let truckloadsError = null;
    const [held, sivs, ar] = await Promise.all([
      loadWithCache(TRUCKLOADS_CACHE, () => api.get('/incoming/truckloads'), { dateField: 'received_at', website })
        .then(async (out) => {
          // The whole list, live: what was deleted for good since leaves the truckloads
          // this device holds opened, too.
          if (!out.fromCache) await forgetDeletedTruckloads(out.data);
          return out;
        })
        .catch((err) => { truckloadsError = err; return null; }),
      loadSivList({ website }),
      // An older server, or nothing held offline: no line, nothing else changes.
      loadPartnerKonnectCheck({ website }).catch(() => null),
    ]);
    const fromHeld = Boolean(held?.fromCache || sivs.fromCache);
    if (website && (fromHeld || truckloadsError) && !isLatest()) return;
    setArCheck(ar?.data || null);
    if (held) setTruckloads(Array.isArray(held.data) ? held.data : []);
    else if (!website) addToast('Offline and this device has no deliveries saved yet — connect once to set it up.', 'error');
    const failed = website ? (sivs.error || truckloadsError) : null;
    setLoadError(failed ? failed.message || 'Failed to load the SIVs.' : '');
    setSivRows(sivs.rows);
    setFromCache(fromHeld);
    setCachedAt(sivs.cachedAt || held?.cachedAt || null);
    if (website ? isLatest() : !silent) setLoading(false);
  }, [addToast, website, startRead]);

  useEffect(() => { load(); }, [load]);
  // Hold the remembered article matches while the line is up, so an SIV entered here
  // later without a connection still knows its products (they are otherwise first read
  // when a form opens, which may be offline). The suggested pairs ride along the same way.
  useEffect(() => {
    loadArticleMatches().catch(() => {});
    loadArticleSuggestions().catch(() => {});
  }, []);

  // Papers entered blind live in the outbox until they drain. Merge them in, or the
  // truck someone deliberately entered during the outage is invisible on exactly the
  // screen they entered it on.
  const loadQueued = useCallback(async () => {
    const [papers, reports, refused] = await Promise.all([queuedPapers(), queuedSivReports(), refusedSivReports()]);
    setQueued(papers);
    setReportsWaiting(reports);
    // A tap made on this screen whose report the server refused (its SIV no longer live)
    // is not Reported: it waits in Needs attention instead.
    setReportsJustMade((m) => {
      const drop = [...m.keys()].filter((id) => refused.has(id) && !reports.has(id));
      if (!drop.length) return m;
      const next = new Map(m);
      for (const id of drop) next.delete(id);
      return next;
    });
  }, []);
  useEffect(() => {
    loadQueued();
    return subscribeOutbox(() => { loadQueued(); });
  }, [loadQueued]);

  // A photo is kept 14 days after it was added, here as on the server (ADR 0023) — or
  // for years, when the server keeps them in R2 (ADR 0026): the ones past it go first,
  // then "To enter" is counted. Every unfinished set of this device is in it.
  const expirePhotos = useCallback(
    () => expireOldPhotos({ now: nowProp || new Date() }).catch(() => {}),
    [nowProp],
  );
  const countToEnter = useCallback(() => {
    const isLatest = startToEnterRead();
    return loadToEnter().then((out) => {
      if (website && out.error && !isLatest()) return;
      setToEnter(website && out.error ? null : out.sets.length);
    }).catch(() => {});
  }, [website, startToEnterRead]);
  useEffect(() => {
    expirePhotos().then(countToEnter);
    runPhotoSets().catch(() => {});
    const offSets = subscribePhotoSets(countToEnter);
    const offSessions = subscribePhotoSessions(countToEnter);
    return () => { offSets(); offSessions(); };
  }, [expirePhotos, countToEnter]);

  useRefreshListener(() => Promise.all([load({ silent: true }), loadQueued(), expirePhotos().then(countToEnter)]));

  // A paper entered blind leaves the outbox when it syncs, taking its waiting line with
  // it; the server's copy has to replace it then, not on the next manual refresh — or
  // the SIV just entered vanishes from the sheet. Same for coming back online.
  useEffect(() => {
    const refresh = () => { load({ silent: true }); loadQueued(); countToEnter(); };
    if (typeof window === 'undefined') return undefined;
    window.addEventListener('online', refresh);
    window.addEventListener('leyble:drain-complete', refresh);
    return () => {
      window.removeEventListener('online', refresh);
      window.removeEventListener('leyble:drain-complete', refresh);
    };
  }, [load, loadQueued, countToEnter]);

  const all = useMemo(() => mergeTruckloads(truckloads, queued), [truckloads, queued]);

  // The truckload an SIV belongs to, as far as this device can see.
  const truckFor = useCallback((s) => all.find((t) => (s.truckload_id && String(t.id) === String(s.truckload_id))
    || (s.truckload_key && (t.client_key === s.truckload_key || (t.client_keys || []).includes(s.truckload_key)))) || null,
  [all]);

  // "Reported <day>": the latest of the server's and this device's own.
  const reportedFor = useCallback((id, serverAt = null) => laterTime(
    laterTime(serverAt ?? sivRows.find((r) => String(r.id) === String(id))?.reported_at ?? null,
      reportsWaiting.get(String(id)) || null),
    reportsJustMade.get(String(id)) || null,
  ), [sivRows, reportsWaiting, reportsJustMade]);
  const sivRowsReported = useMemo(() => sivRows.map((r) => {
    const at = reportedFor(r.id, r.reported_at ?? null);
    return at === (r.reported_at ?? null) ? r : { ...r, reported_at: at };
  }), [sivRows, reportedFor]);

  const lines = useMemo(() => {
    const rows = mergeSivRows(sivRowsReported, queued.sivs, (s) => dayOf(truckFor(s)?.received_at));
    return sheetLines(rows, all);
  }, [sivRowsReported, queued, all, truckFor]);
  // Read again with the list, so a screen left open past midnight counts the new day at
  // its next refresh.
  const now = useMemo(() => nowProp || new Date(), [nowProp, lines]);
  const archivedCount = useMemo(() => lines.filter((l) => isArchivedLine(l, now)).length, [lines, now]);
  const voidedCount = useMemo(() => lines.filter(isVoidedLine).length, [lines]);
  const shown = useMemo(() => filterLines(lines, {
    query, fromDate, toDate, archived, voided: showVoided, payment, outcome, now,
  }), [lines, query, fromDate, toDate, archived, showVoided, payment, outcome, now]);
  // Back to page 1 whenever the find box or a filter changes.
  useEffect(() => { setPage(1); }, [query, fromDate, toDate, archived, showVoided, payment, outcome]);
  const paged = useMemo(() => paginateSheet(shown, page), [shown, page]);
  const hasFilters = Boolean(query.trim() || fromDate || toDate || payment || outcome);
  // The SIVs' payment states by id, for the SIV opened from a line.
  const paymentById = useMemo(() => new Map(sivRows.filter((r) => r.pk_check?.payment?.state)
    .map((r) => [String(r.id), r.pk_check.payment.state])), [sivRows]);
  // The SIVs' rows by id, for the AR check of the SIV opened from a line (Report).
  const sivRowById = useMemo(() => new Map(sivRows.map((r) => [String(r.id), r])), [sivRows]);

  const openLine = (l) => {
    if (l.truckload) { setOpened(l.truckload); return; }
    const r = l.row;
    const t = truckFor(r) || (r.truckload_id ? { id: r.truckload_id } : null);
    if (t) setOpened(t);
  };

  // The live SIV already holding a Delivery No, as far as this device can see. The
  // server is the final word.
  const findDuplicate = useMemo(() => makeFindDuplicate(all), [all]);

  const activeFilters = [
    archived && { key: 'archived', label: 'Archived', onRemove: () => setArchived(false) },
    showVoided && { key: 'voided', label: 'Showing voided', onRemove: () => setShowVoided(false) },
    outcome && { key: 'outcome', label: outcomeLabel(outcome), onRemove: () => setOutcome('') },
    payment && { key: 'payment', label: paymentLabel(payment), onRemove: () => setPayment('') },
    fromDate && { key: 'from', label: `From ${fmtDay(fromDate)}`, onRemove: () => setFromDate('') },
    toDate && { key: 'to', label: `To ${fmtDay(toDate)}`, onRemove: () => setToDate('') },
  ].filter(Boolean);

  const reloadAll = async () => { await Promise.all([load({ silent: true }), loadQueued()]); };

  return (
    <Page>
      {/* One main button, "+ New SIV": Camera and Gallery open the photo screen straight
          into taking a photo or choosing photos — they go to "To enter", read nowhere
          yet; Type opens the typing form. */}
      {/* ADR 0027 — the website takes and adds no photos: Type alone. */}
      <PageHeader title="Incoming Supplies">
        <NewSivButton
          onCamera={website ? undefined : () => setPhotoTake('camera')}
          onGallery={website ? undefined : () => setPhotoTake('pick')}
          onType={() => setTyping(true)}
        />
      </PageHeader>

      {/* "To enter": the photo sets waiting on every device; the AR, inside the app; and
          the list of Coca-Cola articles: latest MSRP per article, and the pairs. */}
      <div className={`${SECTION_GAP} flex flex-col gap-3 sm:flex-row sm:flex-wrap`}>
        <Button variant={toEnter ? 'primary' : 'secondary'} className="w-full sm:w-auto" onClick={() => navigate('/incoming/to-enter')}
                data-testid="incoming-to-enter">
          To enter{toEnter == null || loadError ? '' : ` (${toEnter})`}
        </Button>
        {!website && (
          <Button variant="secondary" className="w-full sm:w-auto" onClick={() => setPartnerKonnect(true)} data-testid="partnerkonnect-open">
            Check AR
          </Button>
        )}
        <Button variant="secondary" className="w-full sm:w-auto" onClick={() => navigate('/incoming/articles')} data-testid="incoming-articles">
          Coca-Cola articles and prices
        </Button>
      </div>
      {!loadError && <ArNotEnteredLine check={arCheck} />}

      {fromCache && !loadError && <OfflineBanner cachedAt={cachedAt} />}

      <SearchFilterBar
        className={SECTION_GAP}
        value={query}
        onChange={setQuery}
        placeholder="Delivery / Load No"
        ariaLabel="Find an SIV by its Delivery No, with or without the leading zero, or its Load No"
        testId="siv-list-search"
        active={activeFilters}
        panel={(
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="sm:col-span-2">
              <FilterField label="SIVs">
                <select value={archived ? 'archived' : ''} onChange={(e) => setArchived(e.target.value === 'archived')}
                        className={FILTER_INPUT} data-testid="siv-list-archived-filter">
                  <option value="">Last 60 days</option>
                  <option value="archived">Archived{loadError ? '' : ` (${archivedCount})`}</option>
                </select>
              </FilterField>
            </div>
            <div className="sm:col-span-2">
              <FilterField label="Check">
                <select value={outcome} onChange={(e) => setOutcome(e.target.value)}
                        className={FILTER_INPUT} data-testid="siv-list-check-filter">
                  <option value="">{ALL_SIVS}</option>
                  {CHECK_OUTCOMES.map((o) => <option key={o} value={o}>{outcomeLabel(o)}</option>)}
                </select>
              </FilterField>
            </div>
            <div className="sm:col-span-2">
              <FilterField label="Paying, as the AR shows it">
                <select value={payment} onChange={(e) => setPayment(e.target.value)}
                        className={FILTER_INPUT} data-testid="siv-list-payment-filter">
                  <option value="">{ALL_SIVS}</option>
                  {PAYMENT_STATES.map((st) => <option key={st} value={st}>{paymentLabel(st)}</option>)}
                </select>
              </FilterField>
            </div>
            <label className="sm:col-span-2 flex items-center gap-3 min-h-[48px] cursor-pointer select-none">
              <input type="checkbox" checked={showVoided} onChange={(e) => setShowVoided(e.target.checked)}
                     className="w-6 h-6 accent-blue-700" data-testid="siv-list-voided-filter" />
              <span className="text-base text-slate-800 font-medium">Show voided{loadError ? '' : ` (${voidedCount})`}</span>
            </label>
            <FilterField label="From">
              <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)}
                     className={FILTER_INPUT} aria-label="From date" />
            </FilterField>
            <FilterField label="To">
              <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)}
                     className={FILTER_INPUT} aria-label="To date" />
            </FilterField>
          </div>
        )}
      />

      {loading ? (
        <div className="flex items-center justify-center h-64"><Spinner size="lg" /></div>
      ) : loadError ? (
        <p role="alert" data-testid="siv-list-load-error" className="text-center text-slate-700 text-base py-20">{loadError}</p>
      ) : shown.length === 0 ? (
        <p className="text-center text-slate-600 text-base py-20" data-testid="siv-list-empty">
          {hasFilters ? 'No SIV matches your search.'
            : archived ? 'No archived SIVs.'
              : archivedCount ? 'No SIVs in the last 60 days.' : 'No SIVs entered yet.'}
        </p>
      ) : (
        <>
          {paged.nothingUnpaid && (
            <p className="mb-3 text-base text-slate-800" data-testid="siv-list-nothing-unpaid">
              Nothing here is still to pay or previously ticked. The paid SIVs are on the next pages.
            </p>
          )}
          {paged.lines.length > 0 && <SivSheet lines={paged.lines} totals={paged.totals} onOpen={openLine} />}
          <SheetPager page={paged.page} pageCount={paged.pageCount} onPage={setPage} />
        </>
      )}

      {typing && (
        <DeliveryFormModal
          truckloads={all}
          findDuplicate={findDuplicate(null)}
          onClose={() => setTyping(false)}
          onSaved={() => { setTyping(false); reloadAll(); }}
        />
      )}

      {partnerKonnect && (
        <PartnerKonnectScreen
          // A reading made there changes every line's Result: read the sheet again.
          onClose={() => { setPartnerKonnect(false); load({ silent: true }); }}
          onOpenSiv={(bill) => setOpened(all.find((t) => String(t.id) === String(bill.truckload_id)) || { id: bill.truckload_id })}
          covered={Boolean(opened)}
        />
      )}

      {/* Over the AR screen when an SIV is opened from its check: there it is for
          correcting figures by hand, so papers by photo are not offered. */}
      {opened && (
        <div className={partnerKonnect ? 'relative z-[60]' : undefined}>
          <TruckloadPanel
            target={opened}
            truckloads={all}
            queued={queued}
            findDuplicate={findDuplicate}
            onClose={() => { setOpened(null); reloadAll(); }}
            onChanged={reloadAll}
            onPhotos={partnerKonnect || website ? undefined : (target) => setPhotoFill({ target })}
            reloadKey={photosClosed}
            paymentFor={(id) => paymentById.get(String(id)) || null}
            sivRowFor={(id) => sivRowById.get(String(id)) || null}
            reportedFor={(id) => reportedFor(id)}
            onReported={(id, at) => setReportsJustMade((m) => new Map(m).set(String(id), at))}
            website={website}
          />
        </div>
      )}

      {/* After the truckload: opened from inside one, papers by photo lies on top of it
          (both are z-50, so the later one is the one a tap reaches). */}
      {photoFill && (
        <PhotoFillScreen
          key={photoFill.sessionId || 'new'}
          sessionId={photoFill.sessionId || null}
          target={photoFill.target || null}
          truckloads={all}
          findDuplicate={findDuplicate}
          arCheck={arCheck}
          onClose={() => { setPhotoFill(null); setPhotosClosed((n) => n + 1); reloadAll(); countToEnter(); }}
          onChanged={reloadAll}
        />
      )}

      {photoTake && (
        <PhotoTakeScreen
          start={photoTake}
          byName={user?.full_name || null}
          onClose={() => { setPhotoTake(null); countToEnter(); }}
        />
      )}
    </Page>
  );
}

/**
 * One quiet line once there is an AR reading: how many of its bills still open to pay
 * have no SIV in the app — the AR check's own "not in Hub" count, never worked out a
 * second way — and the day of the reading it rests on. None before a reading, none at 0.
 */
export function ArNotEnteredLine({ check }) {
  const n = check?.counts?.not_entered || 0;
  const readAt = check?.statement?.read_at;
  if (!readAt || n <= 0) return null;
  return (
    <p className={`${SECTION_GAP} text-base text-slate-700`} data-testid="incoming-ar-not-entered">
      {n === 1 ? '1 bill' : `${n} bills`} on the AR not in Hub · reading of {fmtDay(readAt)}
    </p>
  );
}

const NEW_SIV_CHOICES = [
  { key: 'camera', label: 'Camera', icon: 'camera', testId: 'new-siv-camera' },
  { key: 'gallery', label: 'Gallery', icon: 'photo', testId: 'new-siv-gallery' },
  { key: 'type', label: 'Type', icon: 'edit', testId: 'new-siv-type' },
];

/**
 * "+ New SIV": the page's one main button, opening a menu of three — Camera, Gallery,
 * Type. It sits at the far right of the header, so the menu hangs from its right edge
 * and grows leftwards, never off the screen. A choice with no handler is not listed (the
 * website has Type alone).
 */
export function NewSivButton({ onCamera, onGallery, onType }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => { if (!wrapRef.current?.contains(e.target)) setOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);
  const run = { camera: onCamera, gallery: onGallery, type: onType };
  return (
    <div ref={wrapRef} className="relative">
      <Button onClick={() => setOpen((v) => !v)} aria-haspopup="menu" aria-expanded={open}
              className="whitespace-nowrap" data-testid="new-siv">
        + New SIV
      </Button>
      {open && (
        <div role="menu" aria-label="New SIV" data-testid="new-siv-menu"
             className="absolute right-0 top-full z-30 mt-1 w-48 rounded-xl border border-slate-200 bg-white py-1 shadow-lg">
          {NEW_SIV_CHOICES.filter((c) => run[c.key]).map((c) => (
            <button key={c.key} type="button" role="menuitem" data-testid={c.testId}
                    onClick={() => { setOpen(false); run[c.key]?.(); }}
                    className="flex w-full items-center gap-3 px-4 min-h-[48px] text-left text-base text-slate-800
                               hover:bg-blue-50 focus-visible:outline-none focus-visible:bg-blue-50">
              <NavIcon name={c.icon} className="w-5 h-5 shrink-0 text-slate-600" />
              {c.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
