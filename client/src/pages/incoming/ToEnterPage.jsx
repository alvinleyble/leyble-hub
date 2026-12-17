import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../../api/client';
import { useToast } from '../../components/ui/Toast';
import { useRefreshListener } from '../../offline/refresh';
import Page, { SECTION_GAP } from '../../components/ui/Page';
import PageHeader from '../../components/ui/PageHeader';
import BackLink from '../../components/ui/BackLink';
import Spinner from '../../components/ui/Spinner';
import Button from '../../components/ui/Button';
import NavIcon from '../../components/layout/NavIcon';
import OfflineBanner from '../../components/ui/OfflineBanner';
import { checkIsOnline, useOfflineStatus } from '../../offline/status.js';
import { loadWithCache, TRUCKLOADS_CACHE } from '../../offline/backOfficeCache.js';
import { mergeTruckloads, queuedPapers } from '../../offline/truckloads.js';
import { subscribeOutbox } from '../../offline/outbox.js';
import { loadPartnerKonnectCheck } from '../../offline/partnerKonnectCheck.js';
import { listSessions, removeSession, subscribePhotoSessions } from '../../offline/paperPhotos.js';
import { expireOldPhotos } from '../../offline/photoExpiry.js';
import {
  loadToEnter, openSet, runPhotoSets, sessionSetKey, subscribePhotoSets, throwAwaySet,
} from '../../offline/photoSets.js';
import { runReadAhead } from '../../offline/readAhead.js';
import { subscribeReadAhead } from '../../offline/readAheadStore.js';
import { manilaDay } from '../../utils/sivArchive.js';
import { enteredRemovedWords } from './photo/enteredDuplicates.js';
import { onlyRemovedNotice, sessionKeptUntil } from './photo/photoSession.js';
import { keptUntilText } from './photo/PaperPhotos.jsx';
import { photoSrc, screenTurn } from './photo/textReader.js';
import PhotoFillScreen from './photo/PhotoFillScreen.jsx';
import { makeFindDuplicate } from './findDuplicate.js';
import { fmtDay } from './TruckloadDialogs.jsx';
import { plural } from './truckloadStatus.js';
import { WEBSITE, WEBSITE_NO_CONNECTION_READ_MESSAGE } from '../../config/website.js';
import useLatestRead from '../../utils/useLatestRead.js';
import { openWebSet, throwAwayWebSet } from './photo/web/webSets.js';
import WebSetScreen from './photo/web/WebSetScreen.jsx';

// "To enter": every set of photos of the papers waiting to be entered, on every device
// (offline/photoSets.js, migration 071). Grouped by the day the photos were taken, the
// newest day on top; one card per set. Opening a set downloads its photos here and opens
// the reading and review (PhotoFillScreen.jsx); the device that opens it holds it, so it
// is never confirmed twice from two devices. A set another device is still sending
// (migration 072) says so and does not open until its photos are all in. A set waiting
// here is read ahead (offline/readAhead.js) and says so once it is: opening it then shows
// its reading at once. Papers taken out of a set as SIVs already entered are counted in
// one line (migration 075).

const LIST_REFRESH_MS = 15_000;
const THUMBS = 4;

const timeOf = (at) => (at ? new Date(at).toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Manila' }) : '');

/** "Today", "Yesterday", or the day. */
export function dayLabel(day, now = new Date()) {
  const today = manilaDay(now);
  const yesterday = manilaDay(new Date(new Date(now).getTime() - 86400000));
  if (day === today) return 'Today';
  if (day === yesterday) return 'Yesterday';
  return fmtDay(day);
}

/** The sets by the Manila day their photos were taken, the newest day first. */
export function byDay(sets) {
  const groups = new Map();
  for (const s of sets) {
    const day = s.taken_at ? manilaDay(s.taken_at) : '';
    if (!groups.has(day)) groups.set(day, []);
    groups.get(day).push(s);
  }
  return [...groups].sort(([a], [b]) => b.localeCompare(a)).map(([day, list]) => ({ day, sets: list }));
}

/** A small copy of one photo on the server, fetched only when shown. */
function ServerThumb({ id }) {
  const [src, setSrc] = useState(null);
  useEffect(() => {
    let alive = true;
    let url = null;
    if (!checkIsOnline()) return undefined;
    api.request(`/incoming/photos/${id}?size=thumb`, { binary: true, timeoutMs: 30_000 })
      .then((blob) => {
        if (!alive || !(blob instanceof Blob)) return;
        url = URL.createObjectURL(blob);
        setSrc(url);
      })
      .catch(() => {});
    return () => { alive = false; if (url) URL.revokeObjectURL(url); };
  }, [id]);
  return src ? <img src={src} alt="" className="w-full h-full object-cover" />
    : <NavIcon name="photo" className="w-6 h-6 text-slate-500" />;
}

function Thumb({ photo }) {
  return (
    <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-lg overflow-hidden border border-slate-300 bg-slate-100 flex items-center justify-center shrink-0"
         data-testid="toenter-thumb">
      {photo.photo ? (
        <img src={photoSrc(photo.photo, { thumb: true })} alt="" className="w-full h-full object-cover"
             style={{ transform: `rotate(${screenTurn(photo.photo, { thumb: true })}deg)` }} />
      ) : <ServerThumb id={photo.id} />}
    </div>
  );
}

export function SetCard({ set, session, keptForYears, busy, online, onOpen, onThrow, onTakeOver }) {
  const [throwing, setThrowing] = useState(false);
  const [askTake, setAskTake] = useState(false);
  const n = set.photos.length;
  const heldElsewhere = Boolean(set.holder && !set.here);
  const until = session && !keptForYears ? sessionKeptUntil(session) : null;
  const status = heldElsewhere ? `Open on ${set.holder.by_name || 'another'}'s device`
    : set.here ? 'Open here'
      : set.arriving ? 'Still arriving'
        : set.uploading
          ? (online ? `Sending ${set.uploading.sent + 1} of ${set.uploading.total}…` : `${plural(set.uploading.total - set.uploading.sent, 'photo')} not sent yet`)
          : set.readAhead ? 'Read — ready to check'
            : null;
  return (
    <div className="p-4 rounded-xl border border-slate-300 bg-white space-y-3" data-testid="toenter-set" data-set-key={set.key}>
      <div className="flex gap-2 overflow-hidden">
        {set.photos.slice(0, THUMBS).map((p, i) => <Thumb key={p.id || p.photo?.path || i} photo={p} />)}
        {n > THUMBS && (
          <div className="w-16 h-16 sm:w-20 sm:h-20 rounded-lg border border-slate-300 bg-slate-50 flex items-center justify-center text-base font-semibold text-slate-700 shrink-0">
            +{n - THUMBS}
          </div>
        )}
      </div>
      <div>
        <p className="text-base font-semibold text-slate-900" data-testid="toenter-set-count">{plural(n, 'photo')}</p>
        <p className="text-base text-slate-700" data-testid="toenter-set-by">
          {set.by ? `${set.by} · ` : ''}{timeOf(set.taken_at)}
        </p>
        {status && <p className={`text-base ${heldElsewhere ? 'text-amber-900 font-semibold' : 'text-slate-800'}`} data-testid="toenter-set-status">{status}</p>}
        {until && <p className="text-sm text-slate-700" data-testid="photofill-kept-until">{keptUntilText(until, 2)}</p>}
        {session?.removed?.count > 0 && <RemovedWaitingLine n={session.removed.count} />}
        {set.removed > 0 && <p className="text-sm text-slate-700">{plural(set.removed, 'photo')} removed after 14 days</p>}
        {set.enteredRemoved > 0 && <p className="text-sm text-slate-700" data-testid="toenter-entered-removed">{enteredRemovedWords(set.enteredRemoved)}</p>}
      </div>
      {throwing ? (
        <div className="p-3 bg-red-50 rounded-lg border border-red-200 space-y-2">
          <p className="text-base font-semibold text-red-900">Throw away {n === 1 ? 'this photo' : `these ${n} photos`}? This can't be undone.</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setThrowing(false)}>{n === 1 ? 'Keep it' : 'Keep them'}</Button>
            <Button variant="danger" onClick={() => { setThrowing(false); onThrow(); }} data-testid="toenter-throw-yes">Yes, throw away</Button>
          </div>
        </div>
      ) : askTake ? (
        <div className="p-3 bg-amber-50 rounded-lg border border-amber-300 space-y-2">
          <p className="text-base font-semibold text-amber-950">Take over from {set.holder?.by_name || 'the other device'}? It can then no longer enter them.</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" onClick={() => setAskTake(false)}>Cancel</Button>
            <Button onClick={() => { setAskTake(false); onTakeOver(); }} loading={busy} data-testid="toenter-takeover-yes">Take over</Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {heldElsewhere ? (
            <Button variant="secondary" onClick={() => setAskTake(true)} data-testid="toenter-takeover">Take over</Button>
          ) : (
            <Button onClick={onOpen} loading={busy} disabled={!n || set.arriving} data-testid="toenter-open">Open</Button>
          )}
          {!heldElsewhere && (
            <Button variant="ghost" className="text-red-700" onClick={() => setThrowing(true)} data-testid="toenter-throw">Throw away</Button>
          )}
        </div>
      )}
    </div>
  );
}

/** How many photos of a set went because their papers were not entered within 14 days. */
export function RemovedWaitingLine({ n }) {
  return (
    <p className="text-base text-slate-800" data-testid="photofill-removed">
      {n === 1 ? '1 photo' : `${n} photos`} not entered within 14 days {n === 1 ? 'was' : 'were'} removed.
    </p>
  );
}

/** The truckloads and the AR, for reading and confirming a set here (as Incoming has them). */
export function useEnteringContext() {
  const [truckloads, setTruckloads] = useState([]);
  const [queued, setQueued] = useState({ sivs: [], manifests: [] });
  const [arCheck, setArCheck] = useState(null);
  const load = useCallback(async () => {
    const [held, ar] = await Promise.all([
      loadWithCache(TRUCKLOADS_CACHE, () => api.get('/incoming/truckloads'), { dateField: 'received_at' }).catch(() => null),
      loadPartnerKonnectCheck().catch(() => null),
    ]);
    if (held) setTruckloads(Array.isArray(held.data) ? held.data : []);
    setArCheck(ar?.data || null);
  }, []);
  const loadQueued = useCallback(() => queuedPapers().then(setQueued).catch(() => {}), []);
  useEffect(() => { load(); loadQueued(); return subscribeOutbox(() => { loadQueued(); }); }, [load, loadQueued]);
  const all = useMemo(() => mergeTruckloads(truckloads, queued), [truckloads, queued]);
  const findDuplicate = useMemo(() => makeFindDuplicate(all), [all]);
  return { all, findDuplicate, arCheck, reload: () => Promise.all([load(), loadQueued()]) };
}

/**
 * "To enter" as the build shows it: the tablet's, or the website's (ADR 0027 piece 3),
 * which lists the same sets by the same rules and opens one in its own review
 * (photo/web/WebSetScreen.jsx): no reader and no storage in a browser.
 */
export default function ToEnterPage({ website = WEBSITE, ...props } = {}) {
  return website ? <WebToEnterPage {...props} /> : <TabletToEnterPage {...props} />;
}

function DayGroups({ groups, now, children }) {
  return (
    <div className="space-y-6" data-testid="toenter-list">
      {groups.map((g) => (
        <section key={g.day} data-testid="toenter-day" data-day={g.day}>
          <h2 className="text-sm font-bold text-slate-600 uppercase tracking-widest mb-3">{g.day ? dayLabel(g.day, now) : 'No day'}</h2>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">{g.sets.map(children)}</div>
        </section>
      ))}
    </div>
  );
}

// The website's list: the server's open sets, as the tablet lists them — a set still
// arriving does not open, a set another device holds can only be taken over. Opening one
// holds it under this browser's own id and shows it at once; nothing is downloaded into
// storage, nothing is read ahead, and a set is thrown away on the server on the spot.
function WebToEnterPage({ now: nowProp } = {}) {
  const navigate = useNavigate();
  const { addToast } = useToast();
  const [list, setList] = useState(null);
  const [busy, setBusy] = useState(null);
  const [opened, setOpened] = useState(null); // the set's session (webSets.js)
  const { isOnline } = useOfflineStatus();
  const ctx = useEnteringContext();
  const startRead = useLatestRead();

  const load = useCallback(async () => {
    const isLatest = startRead();
    const out = await loadToEnter().catch(() => null);
    if (!out || ((out.fromCache || out.error) && !isLatest())) return;
    setList(out);
  }, [startRead]);
  useEffect(() => {
    load();
    const timer = setInterval(() => { if (checkIsOnline()) load(); }, LIST_REFRESH_MS);
    timer?.unref?.(); // never keeps a test run alive
    window.addEventListener('online', load);
    return () => { clearInterval(timer); window.removeEventListener('online', load); };
  }, [load]);
  useRefreshListener(() => Promise.all([load(), ctx.reload()]));

  const open = async (set, { takeOver = false } = {}) => {
    setBusy(set.key);
    try {
      const out = await openWebSet(set, { takeOver });
      if (out.session) setOpened(out.session);
      else if (out.offline) addToast(WEBSITE_NO_CONNECTION_READ_MESSAGE, 'error');
      else if (out.held) addToast(`Open on ${out.held.by_name || 'another'}'s device.`, 'error');
      else if (out.closed) addToast('These photos were already entered or thrown away.', 'error');
      else if (out.arriving) addToast('These photos are still arriving.', 'error');
      else addToast('That did not work. Try again.', 'error');
    } finally {
      setBusy(null);
      load();
    }
  };

  const throwAway = async (set) => {
    try { await throwAwayWebSet(set); } catch (err) { addToast(err?.message || 'That did not work. Try again.', 'error'); }
    load();
  };

  const groups = list ? byDay(list.sets) : [];
  const n = list?.sets.length || 0;
  // The one line a failed read left when no copy is held, shown where the list would be.
  const loadError = list?.error ? list.error.message || 'Failed to load the photos.' : '';

  return (
    <Page>
      <BackLink onClick={() => navigate('/incoming')} className="mb-1">Incoming Supplies</BackLink>
      <PageHeader title={`To enter${list && !loadError ? ` (${n})` : ''}`} />
      {list?.fromCache && <OfflineBanner cachedAt={list.cachedAt} />}

      {!list ? (
        <div className="flex items-center justify-center h-64"><Spinner size="lg" /></div>
      ) : loadError ? (
        <p role="alert" data-testid="toenter-load-error" className="text-center text-slate-700 text-base py-20">{loadError}</p>
      ) : n === 0 ? (
        <p className="text-center text-slate-600 text-base py-20" data-testid="toenter-empty">Nothing to enter.</p>
      ) : (
        <DayGroups groups={groups} now={nowProp || new Date()}>
          {(s) => (
            <SetCard key={s.key} set={s} session={null} keptForYears={list.keptForYears} busy={busy === s.key} online={isOnline}
                     onOpen={() => open(s)} onThrow={() => throwAway(s)} onTakeOver={() => open(s, { takeOver: true })} />
          )}
        </DayGroups>
      )}

      {opened && (
        <WebSetScreen
          key={opened.set.key}
          session={opened}
          truckloads={ctx.all}
          findDuplicate={ctx.findDuplicate}
          arCheck={ctx.arCheck}
          keptForYears={Boolean(list?.keptForYears)}
          onClose={() => { setOpened(null); load(); ctx.reload(); }}
          onChanged={() => ctx.reload()}
        />
      )}
    </Page>
  );
}

function TabletToEnterPage({ now: nowProp } = {}) {
  const navigate = useNavigate();
  const { addToast } = useToast();
  const [list, setList] = useState(null);
  const [sessions, setSessions] = useState([]);
  const [busy, setBusy] = useState(null);
  const [opened, setOpened] = useState(null); // a read session's id
  const { isOnline } = useOfflineStatus();
  const ctx = useEnteringContext();

  const load = useCallback(async () => {
    const [out, ss] = await Promise.all([loadToEnter().catch(() => null), listSessions().catch(() => [])]);
    if (out) setList(out);
    setSessions(ss);
  }, []);

  useEffect(() => {
    // A waiting paper past its 14 days goes first (only on a server that does not keep
    // photos for years), then the list.
    expireOldPhotos({ now: nowProp || new Date() }).catch(() => {}).then(load);
    runPhotoSets().catch(() => {});
    runReadAhead().catch(() => {});
    const offSets = subscribePhotoSets(() => { load(); });
    const offSessions = subscribePhotoSessions(() => { load(); });
    const offAhead = subscribeReadAhead(() => { load(); });
    // Every look at the list also reads ahead whatever has come in since.
    const timer = setInterval(() => { if (checkIsOnline()) { load(); runReadAhead().catch(() => {}); } }, LIST_REFRESH_MS);
    timer?.unref?.(); // never keeps a test run alive
    const refresh = () => { load(); runPhotoSets().catch(() => {}); runReadAhead().catch(() => {}); };
    window.addEventListener('online', refresh);
    window.addEventListener('leyble:drain-complete', refresh);
    return () => {
      offSets(); offSessions(); offAhead(); clearInterval(timer);
      window.removeEventListener('online', refresh);
      window.removeEventListener('leyble:drain-complete', refresh);
    };
  }, [load, nowProp]);
  useRefreshListener(() => Promise.all([load(), ctx.reload()]));

  const sessionFor = useMemo(() => {
    const m = new Map(sessions.filter((s) => !s._done).map((s) => [sessionSetKey(s), s]));
    return (set) => (set.here ? m.get(set.key) || null : null);
  }, [sessions]);
  const notices = sessions.filter((s) => onlyRemovedNotice(s));

  const open = async (set, { takeOver = false } = {}) => {
    setBusy(set.key);
    try {
      const out = await openSet(set, { takeOver });
      if (out.sessionId) setOpened(out.sessionId);
      else if (out.offline) addToast('Opening these photos needs a connection.', 'error');
      else if (out.held) addToast(`Open on ${out.held.by_name || 'another'}'s device.`, 'error');
      else if (out.closed) addToast('These photos were already entered or thrown away.', 'error');
      else if (out.arriving) addToast('These photos are still arriving.', 'error');
      else addToast('The photos did not download. Try again.', 'error');
    } catch {
      addToast('The photos did not download. Try again.', 'error');
    } finally {
      setBusy(null);
      load();
    }
  };

  const throwAway = async (set) => {
    try { await throwAwaySet(set); } catch { addToast('That did not work. Try again.', 'error'); }
    load();
  };

  const groups = list ? byDay(list.sets) : [];
  const n = list?.sets.length || 0;

  return (
    <Page>
      <BackLink onClick={() => navigate('/incoming')} className="mb-1">Incoming Supplies</BackLink>
      <PageHeader title={`To enter${list ? ` (${n})` : ''}`} />
      {list?.fromCache && <OfflineBanner cachedAt={list.cachedAt} />}

      {notices.map((s) => (
        <div key={s.id} className={`${SECTION_GAP} flex flex-wrap items-center justify-between gap-3 p-4 rounded-xl border border-slate-300 bg-white`}
             data-testid="photofill-removed-notice">
          <RemovedWaitingLine n={s.removed.count} />
          <Button variant="secondary" onClick={() => removeSession(s.id).catch(() => {})} data-testid="photofill-removed-ok">OK</Button>
        </div>
      ))}

      {!list ? (
        <div className="flex items-center justify-center h-64"><Spinner size="lg" /></div>
      ) : n === 0 ? (
        <p className="text-center text-slate-600 text-base py-20" data-testid="toenter-empty">Nothing to enter.</p>
      ) : (
        <div className="space-y-6" data-testid="toenter-list">
          {groups.map((g) => (
            <section key={g.day} data-testid="toenter-day" data-day={g.day}>
              <h2 className="text-sm font-bold text-slate-600 uppercase tracking-widest mb-3">{g.day ? dayLabel(g.day, nowProp || new Date()) : 'No day'}</h2>
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                {g.sets.map((s) => (
                  <SetCard key={s.key} set={s} session={sessionFor(s)} keptForYears={list.keptForYears} busy={busy === s.key} online={isOnline}
                           onOpen={() => open(s)} onThrow={() => throwAway(s)} onTakeOver={() => open(s, { takeOver: true })} />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}

      {opened && (
        <PhotoFillScreen
          key={opened}
          sessionId={opened}
          truckloads={ctx.all}
          findDuplicate={ctx.findDuplicate}
          arCheck={ctx.arCheck}
          onClose={() => { setOpened(null); load(); ctx.reload(); }}
          onChanged={() => ctx.reload()}
        />
      )}
    </Page>
  );
}
