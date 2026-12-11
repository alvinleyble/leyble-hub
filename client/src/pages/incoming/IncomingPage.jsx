import React, { useEffect, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useRefreshListener } from '../../offline/refresh';
import { api } from '../../api/client';
import { useToast } from '../../components/ui/Toast';
import Page, { SECTION_GAP } from '../../components/ui/Page';
import PageHeader from '../../components/ui/PageHeader';
import SearchFilterBar, { FilterField, FILTER_INPUT } from '../../components/ui/SearchFilterBar';
import ListCard from '../../components/ui/ListCard';
import { TagBadge } from '../../components/ui/Badge';
import Spinner from '../../components/ui/Spinner';
import Button from '../../components/ui/Button';
import OfflineBanner from '../../components/ui/OfflineBanner';
import { loadWithCache, TRUCKLOADS_CACHE } from '../../offline/backOfficeCache.js';
import { mergeTruckloads, newTruckloadKey, queuedPapers } from '../../offline/truckloads.js';
import { subscribeOutbox } from '../../offline/outbox.js';
import { loadArticleMatches } from '../../offline/articleMatches.js';
import { paperNumberKey } from '../../utils/sivTotals.js';
import TruckloadPanel, { Pill } from './TruckloadPanel.jsx';
import PhotoFillScreen from './photo/PhotoFillScreen.jsx';
import SivListScreen from './SivListScreen.jsx';
import PartnerKonnectScreen from './partnerkonnect/PartnerKonnectScreen.jsx';
import { listSessions, subscribePhotoSessions } from '../../offline/paperPhotos.js';
import { TruckloadDayDialog, fmtDay } from './TruckloadDialogs.jsx';
import {
  MARKS, TRUCKLOAD_STATUS, plural, statusLabel, statusTone, truckloadNumber,
} from './truckloadStatus.js';

// The Incoming list: one row per truckload (migration 054) — the day the truck came, its
// number, its status and marks, how many SIVs and cases.

/**
 * The filters GET /incoming/truckloads applies, applied here instead when the rows came
 * from the local copy or the outbox. `q` finds a truckload by any paper number on it
 * (Delivery No, Load No, Ord.No, Shipment Number — leading zeros ignored) or its supplier.
 */
export function filterTruckloads(rows, { query, status, fromDate, toDate }) {
  const needle = (query || '').trim().toLowerCase();
  const key = paperNumberKey(query);
  return rows.filter((t) => {
    if (status && t.status !== status) return false;
    if (needle) {
      const numbers = [t.shipment_no, ...(t.sivs || []).flatMap((s) => [s.delivery_no, s.load_no, s.order_no])]
        .filter(Boolean);
      const hit = numbers.some((n) => String(n).toLowerCase().includes(needle) || (key && paperNumberKey(n) === key))
        || (t.sivs || []).some((s) => String(s.supplier_name || '').toLowerCase().includes(needle));
      if (!hit) return false;
    }
    const at = Date.parse(t.received_at);
    if (Number.isNaN(at)) return true;
    if (fromDate && at < Date.parse(fromDate)) return false;
    if (toDate && at >= Date.parse(toDate) + 24 * 60 * 60 * 1000) return false;
    return true;
  });
}

function Marks({ t }) {
  return (
    <>
      <Pill tone={statusTone(t.status)} testId="truckload-row-status">{statusLabel(t.status)}</Pill>
      {t.total_differs && <Pill tone={MARKS.totalDiffers.tone} testId="truckload-row-total-differs">{MARKS.totalDiffers.label}</Pill>}
      {t._waiting > 0 && <TagBadge kind="unsynced" />}
    </>
  );
}

export default function IncomingPage() {
  const { addToast } = useToast();
  const navigate = useNavigate();

  const [truckloads, setTruckloads] = useState([]);
  const [loading, setLoading]       = useState(true);
  const [opened, setOpened]         = useState(null);
  const [starting, setStarting]     = useState(false);

  const [query, setQuery]       = useState('');
  const [status, setStatus]     = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate]     = useState('');

  const [fromCache, setFromCache] = useState(false);
  const [cachedAt, setCachedAt]   = useState(null);
  const [queued, setQueued]       = useState({ sivs: [], manifests: [] });
  // Papers by photo: the screen open ({ sessionId?, target? }), and the unfinished
  // photo sessions on this device, which wait here until they are confirmed.
  const [photoFill, setPhotoFill] = useState(null);
  const [sessions, setSessions]   = useState([]);
  // Counts the times the photo screen closed, so a truckload open under it reads its
  // papers again and shows the ones just added.
  const [photosClosed, setPhotosClosed] = useState(0);
  // The list by SIV, for holding beside PartnerKonnect.
  const [sivList, setSivList]     = useState(false);
  // PartnerKonnect itself, inside the app: sign in, and its statement is read and kept.
  const [partnerKonnect, setPartnerKonnect] = useState(false);

  const hasFilters = Boolean(query.trim() || status || fromDate || toDate);

  // ADR 0015 §9 — readable offline from a bounded local copy. Only the unfiltered list
  // is cached; offline, the filters are applied to that copy here.
  const load = useCallback(({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    const params = new URLSearchParams();
    if (query.trim()) params.set('q', query.trim());
    if (status) params.set('status', status);
    if (fromDate) params.set('from_date', fromDate);
    if (toDate) params.set('to_date', toDate);
    const qs = params.toString();
    return loadWithCache(TRUCKLOADS_CACHE, () => api.get(`/incoming/truckloads${qs ? `?${qs}` : ''}`), {
      cacheable: !hasFilters, dateField: 'received_at',
    })
      .then(({ data, fromCache: cached, cachedAt: at }) => {
        const rows = Array.isArray(data) ? data : [];
        setTruckloads(cached ? filterTruckloads(rows, { query, status, fromDate, toDate }) : rows);
        setFromCache(cached);
        setCachedAt(at);
      })
      .catch(() => addToast('Offline and this device has no deliveries saved yet — connect once to set it up.', 'error'))
      .finally(() => { if (!silent) setLoading(false); });
  }, [query, status, fromDate, toDate, hasFilters, addToast]);

  useEffect(() => { load(); }, [load]);
  // Hold the remembered article matches while the line is up, so an SIV entered here
  // later without a connection still knows its products (they are otherwise first read
  // when a form opens, which may be offline).
  useEffect(() => { loadArticleMatches().catch(() => {}); }, []);

  // Papers entered blind live in the outbox until they drain. Merge them in, or the
  // truck someone deliberately entered during the outage is invisible on exactly the
  // screen they entered it on.
  const loadQueued = useCallback(async () => { setQueued(await queuedPapers()); }, []);
  useEffect(() => {
    loadQueued();
    return subscribeOutbox(() => { loadQueued(); });
  }, [loadQueued]);

  useEffect(() => {
    const loadSessions = () => listSessions().then(setSessions).catch(() => {});
    loadSessions();
    return subscribePhotoSessions(loadSessions);
  }, []);

  useRefreshListener(() => Promise.all([load({ silent: true }), loadQueued()]));

  // A paper entered blind leaves the outbox when it syncs, taking its waiting row with
  // it; the server's copy has to replace it then, not on the next manual refresh — or
  // the truck just entered vanishes from the list. Same for coming back online.
  useEffect(() => {
    const refresh = () => { load({ silent: true }); loadQueued(); };
    if (typeof window === 'undefined') return undefined;
    window.addEventListener('online', refresh);
    window.addEventListener('leyble:drain-complete', refresh);
    return () => {
      window.removeEventListener('online', refresh);
      window.removeEventListener('leyble:drain-complete', refresh);
    };
  }, [load, loadQueued]);

  const all = mergeTruckloads(truckloads, queued);
  const display = filterTruckloads(all, { query, status, fromDate, toDate });

  // The live SIV already holding a Delivery No, as far as this device can see. The
  // server is the final word.
  const findDuplicate = (exceptId) => (key) => {
    if (!key) return null;
    for (const t of all) {
      if (t.status === 'voided') continue;
      const hit = (t.sivs || []).find((s) => String(s.id) !== String(exceptId)
        && (s.delivery_no_key || paperNumberKey(s.delivery_no)) === key);
      if (hit) return hit;
    }
    return null;
  };

  const activeFilters = [
    status && { key: 'status', label: statusLabel(status), onRemove: () => setStatus('') },
    fromDate && { key: 'from', label: `From ${fmtDay(fromDate)}`, onRemove: () => setFromDate('') },
    toDate && { key: 'to', label: `To ${fmtDay(toDate)}`, onRemove: () => setToDate('') },
  ].filter(Boolean);

  const reloadAll = async () => { await Promise.all([load({ silent: true }), loadQueued()]); };

  const startTruckload = (day) => {
    setStarting(false);
    const key = newTruckloadKey();
    setOpened({
      id: `local-${key}`, _local: true, client_key: key, received_at: day, status: 'incomplete',
      sivs: [], siv_count: 0, cases_total: 0, client_keys: [],
    });
  };

  return (
    <Page>
      <PageHeader
        title="Incoming Supplies"
        primary={{ label: '+ New truckload', shortLabel: '+ Truckload', onClick: () => setStarting(true), testId: 'truckload-new' }}
        actions={[{ label: 'Start by photo', icon: 'camera', onClick: () => setPhotoFill({}), testId: 'truckload-photo' }]}
      />

      {/* The list of Coca-Cola articles: latest MSRP per article, and the pairs. */}
      <div className={SECTION_GAP}>
        <Button variant="secondary" onClick={() => navigate('/incoming/articles')} data-testid="incoming-articles">
          Coca-Cola articles and prices
        </Button>
      </div>

      {sessions.length > 0 && (
        <div className={`${SECTION_GAP} space-y-2`} data-testid="photofill-unfinished">
          {sessions.map((s) => {
            const photos = (s.pages || []).length;
            const read = (s.papers || []).length;
            return (
              <div key={s.id} className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-xl border border-blue-300 bg-blue-50">
                <p className="text-base text-blue-950 min-w-0">
                  <span className="font-semibold">Papers by photo, not entered yet</span>
                  {' · '}{plural(photos, 'photo')}{read ? ` · ${plural(read, 'paper')} read` : ''} · started {fmtDay(s.created_at)}
                </p>
                <Button variant="secondary" onClick={() => setPhotoFill({ sessionId: s.id })} data-testid="photofill-continue">
                  Continue
                </Button>
              </div>
            );
          })}
        </div>
      )}

      <div className={`${SECTION_GAP} flex flex-col gap-3 sm:flex-row sm:flex-wrap`}>
        <Button variant="secondary" className="w-full sm:w-auto" onClick={() => setSivList(true)} data-testid="siv-list-open">
          List by SIV, for PartnerKonnect
        </Button>
        <Button variant="secondary" className="w-full sm:w-auto" onClick={() => setPartnerKonnect(true)} data-testid="partnerkonnect-open">
          PartnerKonnect
        </Button>
      </div>

      {fromCache && <OfflineBanner cachedAt={cachedAt} />}

      <SearchFilterBar
        className={SECTION_GAP}
        value={query}
        onChange={setQuery}
        placeholder="Delivery No, Load No or Shipment Number"
        ariaLabel="Search by Delivery No, Load No, Shipment Number or supplier"
        active={activeFilters}
        panel={(
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <FilterField label="Status">
              <select value={status} onChange={(e) => setStatus(e.target.value)} className={FILTER_INPUT} aria-label="Status">
                <option value="">All</option>
                {Object.entries(TRUCKLOAD_STATUS).map(([code, s]) => <option key={code} value={code}>{s.label}</option>)}
              </select>
            </FilterField>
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
      ) : display.length === 0 ? (
        <p className="text-center text-slate-500 text-base py-20">
          {hasFilters ? 'No truckloads match your search.' : 'No truckloads entered yet. Start one when a truck comes.'}
        </p>
      ) : (
        <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
          {/* Phone + upright-tablet cards */}
          <div className="lg:hidden divide-y divide-slate-200">
            {display.map((t) => (
              <ListCard
                key={t.id}
                onClick={() => setOpened(t)}
                data-testid="truckload-row"
                title={truckloadNumber(t)}
                titleRight={plural(Number(t.cases_total || 0), 'case')}
                meta={`Came ${fmtDay(t.received_at)} · ${plural(Number(t.siv_count || 0), 'SIV')}${t.shipment_no ? '' : ' · no load manifest'}`}
                badges={[<Marks key="m" t={t} />]}
              />
            ))}
          </div>

          <table className="hidden lg:table w-full text-base">
            <thead>
              <tr className="bg-slate-50 text-slate-600 text-sm uppercase tracking-wider border-b border-slate-400">
                <th className="text-left px-5 py-3 font-semibold">Truck came</th>
                <th className="text-left px-5 py-3 font-semibold">Truckload</th>
                <th className="text-left px-5 py-3 font-semibold">Status</th>
                <th className="text-right px-5 py-3 font-semibold">SIVs</th>
                <th className="text-right px-5 py-3 font-semibold">Cases</th>
                <th className="text-left px-5 py-3 font-semibold">Load manifest</th>
              </tr>
            </thead>
            <tbody>
              {display.map((t) => (
                <tr
                  key={t.id} onClick={() => setOpened(t)} data-testid="truckload-row"
                  className={`border-t border-slate-300 hover:bg-blue-50 cursor-pointer transition-colors ${t.status === 'voided' ? 'text-slate-600' : ''}`}
                >
                  <td className="px-5 py-4 whitespace-nowrap">{fmtDay(t.received_at)}</td>
                  <td className="px-5 py-4 font-semibold text-slate-900">{truckloadNumber(t)}</td>
                  <td className="px-5 py-4"><div className="flex flex-wrap gap-1.5"><Marks t={t} /></div></td>
                  <td className="px-5 py-4 text-right tabular-nums">{Number(t.siv_count || 0)}</td>
                  <td className="px-5 py-4 text-right tabular-nums">{Number(t.cases_total || 0)}</td>
                  <td className="px-5 py-4 text-slate-700">{t.shipment_no ? 'In' : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {starting && (
        <TruckloadDayDialog
          title="New truckload" confirmLabel="Start truckload"
          note="Then add its load manifest and its SIVs. Nothing is saved until you add a paper."
          onClose={() => setStarting(false)} onSave={startTruckload}
        />
      )}

      {sivList && (
        <SivListScreen
          truckloads={all}
          onClose={() => setSivList(false)}
          onOpenTruckload={(t) => { setSivList(false); setOpened(t); }}
        />
      )}

      {partnerKonnect && (
        <PartnerKonnectScreen
          onClose={() => setPartnerKonnect(false)}
          onOpenSiv={(bill) => setOpened(all.find((t) => String(t.id) === String(bill.truckload_id)) || { id: bill.truckload_id })}
          covered={Boolean(opened)}
        />
      )}

      {/* Over the PartnerKonnect screen when an SIV is opened from its check: there it is
          for correcting figures by hand, so papers by photo are not offered. */}
      {opened && (
        <div className={partnerKonnect ? 'relative z-[60]' : undefined}>
          <TruckloadPanel
            target={opened}
            truckloads={all}
            queued={queued}
            findDuplicate={findDuplicate}
            onClose={() => { setOpened(null); reloadAll(); }}
            onChanged={reloadAll}
            onPhotos={partnerKonnect ? undefined : (target) => setPhotoFill({ target })}
            reloadKey={photosClosed}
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
          queued={queued}
          findDuplicate={findDuplicate}
          onClose={() => { setPhotoFill(null); setPhotosClosed((n) => n + 1); reloadAll(); }}
          onChanged={reloadAll}
        />
      )}
    </Page>
  );
}
