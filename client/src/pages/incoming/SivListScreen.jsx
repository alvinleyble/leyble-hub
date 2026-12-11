import React, { useCallback, useEffect, useMemo, useState } from 'react';
import NavIcon from '../../components/layout/NavIcon';
import Spinner from '../../components/ui/Spinner';
import OfflineBanner from '../../components/ui/OfflineBanner';
import FormField from '../../components/ui/FormField';
import { TagBadge } from '../../components/ui/Badge';
import { subscribeOutbox } from '../../offline/outbox.js';
import { filterSivRows, loadSivList } from '../../offline/sivList.js';
import { formatPeso } from '../../utils/money';
import { fmtDay } from './TruckloadDialogs.jsx';
import { plural } from './truckloadStatus.js';
import { NEEDS, outcomeDetails, peso as pkPeso, readWhen } from './partnerkonnect/checkWords.js';
import { OutcomePill } from './partnerkonnect/PartnerKonnectCheckList.jsx';

// The list by SIV, for holding beside PartnerKonnect: one row per live SIV — its
// Delivery No, the day the truck came, the due date, the printed Total, what went back,
// and what PartnerKonnect should ask. Voided SIVs are left out. Reads without a
// connection from the copy held last, with this device's waiting SIVs merged in.
//
// Each SIV also shows what the PartnerKonnect check found for it, in words, and the date
// and time of the reading that rests on (`pk_check`, GET /incoming/sivs). An SIV whose
// bill has left the statement keeps the outcome its kept lines give; one still waiting
// to sync has no outcome yet.

const peso = (cents) => formatPeso(cents / 100);

export function wentBackWords(r) {
  const parts = [];
  if (r.bo_cases) parts.push(`BO ${r.bo_cases}`);
  if (r.cancelled_cases) parts.push(`Cancelled ${r.cancelled_cases}`);
  if (r.empties_back_cases) parts.push(`Empties ${plural(r.empties_back_cases, 'case')}`);
  return parts.length ? parts.join(' · ') : 'Nothing';
}

function Amount({ r, big = false }) {
  if (r.amount === null || r.amount === undefined) {
    return (
      <span className="text-base text-amber-900 font-semibold" data-testid="siv-list-amount">
        — {(r.missing || []).map((m) => NEEDS[m]).filter(Boolean).join('; ')}
      </span>
    );
  }
  return (
    <span className={`${big ? 'text-lg' : 'text-base'} font-bold tabular-nums whitespace-nowrap ${r.amount < 0 ? 'text-red-800' : 'text-slate-900'}`}
          data-testid="siv-list-amount">
      {peso(r.amount)}
    </span>
  );
}

/** What the PartnerKonnect check found for this SIV, and the reading it rests on. */
export function PkOutcome({ c, framed = false }) {
  if (!c?.outcome) return null;
  const details = outcomeDetails(c);
  if (c.outcome === 'cant_compare' && c.pk_total !== undefined && c.pk_total !== null) {
    details.unshift(`PartnerKonnect asks ${pkPeso(c.pk_total)}.`);
  }
  return (
    <div className={framed ? 'mt-2 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2' : ''} data-testid="siv-list-pk">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {framed && <span className="text-base text-slate-700">PartnerKonnect</span>}
        <OutcomePill outcome={c.outcome} data-testid="siv-list-pk-outcome" />
      </div>
      {details.map((d) => <p key={d} className="mt-1 text-base text-slate-800">{d}</p>)}
      {c.reading_at && (
        <p className="mt-1 text-sm text-slate-700" data-testid="siv-list-pk-when">Reading of {readWhen(c.reading_at)}</p>
      )}
    </div>
  );
}

const Due = ({ r }) => (r.due_date
  ? <span className="whitespace-nowrap" data-testid="siv-list-due">{fmtDay(r.due_date)}</span>
  : <span className="text-amber-900" data-testid="siv-list-due">Needs the payment terms</span>);

/**
 * @param {object[]} truckloads  the Incoming list, to give a waiting SIV its truck's day
 *                               and to open an SIV's truckload
 * @param {Function} onClose
 * @param {Function} [onOpenTruckload]  (truckload row) open it
 */
export default function SivListScreen({ truckloads = [], onClose, onOpenTruckload }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [fromCache, setFromCache] = useState(false);
  const [cachedAt, setCachedAt] = useState(null);
  const [query, setQuery] = useState('');

  const truckFor = useCallback((s) => truckloads.find((t) => (s.truckload_id && String(t.id) === String(s.truckload_id))
    || (s.truckload_key && (t.client_key === s.truckload_key || (t.client_keys || []).includes(s.truckload_key)))) || null,
  [truckloads]);

  const load = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    const truckDayFor = (s) => {
      const t = truckFor(s);
      if (!t?.received_at) return null;
      const v = String(t.received_at);
      return /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : new Date(v).toLocaleDateString('en-CA');
    };
    const out = await loadSivList({ truckDayFor });
    setRows(out.rows);
    setFromCache(out.fromCache);
    setCachedAt(out.cachedAt);
    setLoading(false);
  }, [truckFor]);

  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => subscribeOutbox(() => { load({ silent: true }); }), [load]);
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const refresh = () => load({ silent: true });
    window.addEventListener('online', refresh);
    window.addEventListener('leyble:drain-complete', refresh);
    return () => {
      window.removeEventListener('online', refresh);
      window.removeEventListener('leyble:drain-complete', refresh);
    };
  }, [load]);

  const shown = useMemo(() => filterSivRows(rows, query), [rows, query]);
  const open = (r) => { const t = truckFor(r); if (t && onOpenTruckload) onOpenTruckload(t); };

  return (
    <div className="fixed inset-0 z-50 bg-slate-100 flex flex-col" role="dialog" aria-modal="true"
         aria-labelledby="siv-list-title" data-testid="siv-list-screen">
      <div className="flex items-start justify-between gap-3 px-4 sm:px-6 py-3 border-b border-slate-400 bg-white shrink-0">
        <div className="min-w-0">
          <h2 id="siv-list-title" className="text-xl font-bold text-slate-900">List by SIV</h2>
          <p className="text-base text-slate-700">To hold beside PartnerKonnect: what it should ask for each SIV.</p>
        </div>
        <button
          onClick={onClose} aria-label="Close the list by SIV"
          className="w-12 h-12 shrink-0 flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-700
                     hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
        >
          <NavIcon name="close" className="w-6 h-6" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 py-4 space-y-4">
          {fromCache && <OfflineBanner className="mb-0" cachedAt={cachedAt} />}

          <FormField label="Find an SIV by its Delivery No" hint="With or without the leading zero PartnerKonnect shows">
            <input
              type="search" inputMode="numeric" value={query} onChange={(e) => setQuery(e.target.value)}
              className="w-full sm:max-w-md h-12 px-3 border border-slate-300 rounded-lg text-base text-slate-900 bg-white
                         focus:outline-none focus:ring-2 focus:ring-blue-600"
              data-testid="siv-list-search"
            />
          </FormField>

          {loading ? (
            <div className="flex items-center justify-center h-48"><Spinner size="lg" /></div>
          ) : shown.length === 0 ? (
            <p className="text-center text-slate-600 text-base py-16" data-testid="siv-list-empty">
              {query.trim() ? `No SIV with Delivery No ${query.trim()}.` : 'No SIVs entered yet.'}
            </p>
          ) : (
            <div className="bg-white rounded-xl border border-slate-300 overflow-hidden">
              {/* Phone + upright tablet: cards */}
              <ul className="lg:hidden divide-y divide-slate-200">
                {shown.map((r) => (
                  <li key={r.id} data-testid="siv-list-row" data-delivery-no={r.delivery_no}>
                    <button type="button" onClick={() => open(r)}
                            className="w-full text-left px-4 py-3 min-h-[48px] hover:bg-blue-50 focus-visible:outline-none
                                       focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600">
                      <div className="flex items-start justify-between gap-3">
                        <div className="shrink-0">
                          <p className="text-sm font-semibold text-slate-600 uppercase tracking-widest">Delivery No</p>
                          <p className="text-lg font-bold text-slate-900 tabular-nums">{r.delivery_no}</p>
                        </div>
                        <div className="text-right min-w-0">
                          <p className="text-sm text-slate-600">PartnerKonnect should ask</p>
                          <Amount r={r} big />
                        </div>
                      </div>
                      <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-base">
                        <dt className="text-slate-600">Truck came</dt>
                        <dd className="text-slate-900 text-right">{r.truck_day ? fmtDay(r.truck_day) : '—'}</dd>
                        <dt className="text-slate-600">Due</dt>
                        <dd className="text-slate-900 text-right"><Due r={r} /></dd>
                        <dt className="text-slate-600">Total as printed</dt>
                        <dd className="text-slate-900 text-right tabular-nums">{r.printed !== null && r.printed !== undefined ? peso(r.printed) : '—'}</dd>
                        <dt className="text-slate-600">What went back</dt>
                        <dd className="text-slate-900 text-right" data-testid="siv-list-back">
                          {wentBackWords(r)}
                          {r.taken_off && r.amount !== null ? <span className="block text-slate-700 tabular-nums">{peso(-r.taken_off)}</span> : null}
                        </dd>
                      </dl>
                      <PkOutcome c={r.pk_check} framed />
                      {r._unsynced && <div className="mt-2"><TagBadge kind="unsynced" /></div>}
                    </button>
                  </li>
                ))}
              </ul>

              <table className="hidden lg:table w-full text-base">
                <thead>
                  <tr className="bg-slate-50 text-slate-600 text-sm uppercase tracking-wider border-b border-slate-400">
                    <th className="text-left px-4 py-3 font-semibold">Delivery No</th>
                    <th className="text-left px-4 py-3 font-semibold">Truck came</th>
                    <th className="text-left px-4 py-3 font-semibold">Due</th>
                    <th className="text-right px-4 py-3 font-semibold">Total as printed</th>
                    <th className="text-left px-4 py-3 font-semibold">What went back</th>
                    <th className="text-right px-4 py-3 font-semibold">PartnerKonnect should ask</th>
                    <th className="text-left px-4 py-3 font-semibold">PartnerKonnect</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.id} onClick={() => open(r)} className="border-t border-slate-300 hover:bg-blue-50 cursor-pointer">
                      <td className="px-4 py-3 font-semibold text-slate-900 tabular-nums">
                        {r.delivery_no}
                        {r._unsynced && <div className="mt-1"><TagBadge kind="unsynced" /></div>}
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">{r.truck_day ? fmtDay(r.truck_day) : '—'}</td>
                      <td className="px-4 py-3"><Due r={r} /></td>
                      <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap">
                        {r.printed !== null && r.printed !== undefined ? peso(r.printed) : '—'}
                      </td>
                      <td className="px-4 py-3">
                        {wentBackWords(r)}
                        {r.taken_off && r.amount !== null ? <span className="block text-slate-700 tabular-nums whitespace-nowrap">{peso(-r.taken_off)}</span> : null}
                      </td>
                      <td className="px-4 py-3 text-right"><Amount r={r} /></td>
                      <td className="px-4 py-3 min-w-[14rem]"><PkOutcome c={r.pk_check} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
