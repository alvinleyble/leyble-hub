import React, { useEffect, useState, useCallback } from 'react';
import { useRefreshListener } from '../../offline/refresh';
import { api } from '../../api/client';
import { useToast } from '../../components/ui/Toast';
import Page, { SECTION_GAP } from '../../components/ui/Page';
import PageHeader from '../../components/ui/PageHeader';
import SearchFilterBar, { FilterField, FILTER_INPUT } from '../../components/ui/SearchFilterBar';
import ListCard from '../../components/ui/ListCard';
import { TagBadge } from '../../components/ui/Badge';
import Spinner from '../../components/ui/Spinner';
import OfflineBanner from '../../components/ui/OfflineBanner';
import DeliveryFormModal from './DeliveryFormModal';
import DeliveryDetailPanel from './DeliveryDetailPanel';
import { loadWithCache, DELIVERIES_CACHE } from '../../offline/backOfficeCache.js';
import { queuedDeliveriesFromOutbox, mergeDeliveries } from '../../offline/deliveries.js';
import { subscribeOutbox } from '../../offline/outbox.js';
import NavIcon from '../../components/layout/NavIcon';
import { formatPeso } from '../../utils/money';
import { paperNumberKey } from '../../utils/sivTotals.js';

// The filters the server applies to a live read, applied here instead when the rows
// came from the local cache or from the outbox. Same predicates as GET /incoming
// (`q`: the supplier, or the paper's Delivery No / Load No / Ord.No).
export function filterDeliveries(rows, { supplierFilter, fromDate, toDate }) {
  const needle = (supplierFilter || '').trim().toLowerCase();
  const key = paperNumberKey(supplierFilter);
  return rows.filter((d) => {
    if (needle) {
      const hit = ['supplier_name', 'delivery_no', 'load_no', 'order_no']
        .some((f) => String(d[f] || '').toLowerCase().includes(needle))
        || (key && (paperNumberKey(d.delivery_no) === key || paperNumberKey(d.load_no) === key));
      if (!hit) return false;
    }
    const t = Date.parse(d.received_at);
    if (Number.isNaN(t)) return true;
    if (fromDate && t < Date.parse(fromDate)) return false;
    if (toDate && t >= Date.parse(toDate) + 24 * 60 * 60 * 1000) return false;
    return true;
  });
}

/**
 * SIVs of one truck together: same Load No (leading zeros ignored) → one truck group,
 * headed by the day the truck came. An entry without a Load No stands alone. Groups
 * keep the list's newest-first order by their newest SIV.
 *
 * Truck-level data does not exist yet; a later piece adds some (what went back on the
 * truck), keyed by the same `load_no_key`.
 */
export function groupByTruck(rows) {
  const groups = [];
  const byLoad = new Map();
  for (const d of rows) {
    const key = d.load_no_key || paperNumberKey(d.load_no);
    if (!key) {
      groups.push({ key: `one-${d.id}`, load_no: null, received_at: d.received_at, sivs: [d] });
      continue;
    }
    let g = byLoad.get(key);
    if (!g) {
      g = { key: `load-${key}`, load_no: d.load_no, received_at: d.received_at, sivs: [] };
      byLoad.set(key, g);
      groups.push(g);
    }
    g.sivs.push(d);
    // The day the truck came: the earliest any of its SIVs says.
    if (Date.parse(d.received_at) < Date.parse(g.received_at)) g.received_at = d.received_at;
  }
  return groups;
}

// What the list says about an SIV's Total against the paper.
function totalCheckBadge(d) {
  if (!d.delivery_no || d.printed_total === null || d.printed_total === undefined) return null;
  return d.total_rule
    ? { label: 'Total matches', tone: 'bg-emerald-50 text-emerald-800 border-emerald-300' }
    : { label: 'Total differs', tone: 'bg-amber-50 text-amber-900 border-amber-400' };
}

const PILL = 'inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-sm font-semibold border whitespace-nowrap';

function CheckBadge({ d }) {
  const b = totalCheckBadge(d);
  if (!b) return null;
  return <span className={`${PILL} ${b.tone}`} data-testid="incoming-total-check">{b.label}</span>;
}

const sivTitle = (d) => (d.delivery_no ? `SIV ${d.delivery_no}` : d.supplier_name);
const sivTotal = (d) => (d.printed_total != null ? d.printed_total : d.total_with_deduction ?? d.total_plain);

function casesSummary(d) {
  const parts = [];
  if (Number(d.cases_total)) parts.push(`${d.cases_total} cs`);
  if (Number(d.bo_total)) parts.push(`BO ${d.bo_total}`);
  if (Number(d.cancelled_total)) parts.push(`Cancelled ${d.cancelled_total}`);
  return parts.join(' · ');
}

export default function IncomingPage() {
  const { addToast } = useToast();

  const [deliveries, setDeliveries]   = useState([]);
  const [loading, setLoading]         = useState(true);
  const [creating, setCreating]       = useState(false);
  const [editing, setEditing]         = useState(null);
  const [selectedId, setSelectedId]   = useState(null);

  const [supplierFilter, setSupplierFilter] = useState('');
  const [fromDate, setFromDate]             = useState('');
  const [toDate, setToDate]                 = useState('');

  const [fromCache, setFromCache]       = useState(false);
  const [cachedAt, setCachedAt]         = useState(null);
  const [queuedDeliveries, setQueued]   = useState([]);

  const hasFilters = Boolean(supplierFilter.trim() || fromDate || toDate);

  // ADR 0015 §9 — the deliveries list is readable offline from a bounded local copy
  // (30 days; see backOfficeCache.js). Only the unfiltered baseline is cached, so a
  // filtered read never overwrites it and the filters are applied to the held copy
  // here instead.
  const load = useCallback(({ silent = false } = {}) => {
    if (!silent) setLoading(true);
    const params = new URLSearchParams();
    if (supplierFilter.trim()) params.set('q', supplierFilter.trim());
    if (fromDate) params.set('from_date', fromDate);
    if (toDate)   params.set('to_date', toDate);
    const qs = params.toString();

    return loadWithCache(DELIVERIES_CACHE, () => api.get(`/incoming${qs ? `?${qs}` : ''}`), {
      cacheable: !hasFilters, dateField: 'received_at',
    })
      .then(({ data, fromCache: cached, cachedAt: at }) => {
        const rows = Array.isArray(data) ? data : [];
        setDeliveries(cached ? filterDeliveries(rows, { supplierFilter, fromDate, toDate }) : rows);
        setFromCache(cached);
        setCachedAt(at);
      })
      .catch(() => addToast('Offline and this device has no deliveries saved yet — connect once to set it up.', 'error'))
      .finally(() => { if (!silent) setLoading(false); });
  }, [supplierFilter, fromDate, toDate, hasFilters, addToast]);

  useEffect(() => { load(); }, [load]);

  // ADR 0015 §8 — deliveries logged blind live in the outbox until they drain, so the
  // server's list cannot see them. Same rule as queued customers and queued products:
  // merge them in, or the truck someone deliberately logged during the outage is
  // invisible on exactly the screen they logged it for.
  const loadQueued = useCallback(async () => {
    setQueued(await queuedDeliveriesFromOutbox());
  }, []);

  useEffect(() => {
    loadQueued();
    return subscribeOutbox(() => loadQueued());
  }, [loadQueued]);

  // Pull-down / re-tapping the menu item: reload quietly behind the rows on screen.
  useRefreshListener(() => Promise.all([load({ silent: true }), loadQueued()]));

  const visibleQueued = filterDeliveries(queuedDeliveries, { supplierFilter, fromDate, toDate });
  const displayDeliveries = mergeDeliveries(deliveries, visibleQueued);

  const groups = groupByTruck(displayDeliveries);

  // The live SIV already holding a Delivery No, as far as this device can see (the list
  // it holds plus SIVs waiting to sync). The server is the final word.
  const findDuplicate = (exceptId) => (key) => (key
    ? displayDeliveries.find((d) => String(d.id) !== String(exceptId)
        && (d.delivery_no_key || paperNumberKey(d.delivery_no)) === key) || null
    : null);

  const fmtReceived = (d) => new Date(d.received_at).toLocaleDateString('en-PH', {
    year: 'numeric', month: 'short', day: 'numeric',
  });
  const fmtFilterDate = (v) => {
    const [y, m, d] = String(v).split('-').map(Number);
    return y && m && d
      ? new Date(y, m - 1, d).toLocaleDateString('en-PH', { month: 'short', day: 'numeric', year: 'numeric' })
      : v;
  };
  const activeFilters = [
    fromDate && { key: 'from', label: `From ${fmtFilterDate(fromDate)}`, onRemove: () => setFromDate('') },
    toDate && { key: 'to', label: `To ${fmtFilterDate(toDate)}`, onRemove: () => setToDate('') },
  ].filter(Boolean);
  const openDelivery = (d) => { if (!d._unsynced) setSelectedId(d.id); };

  return (
    <Page>
      {/* ADR 0015 §8 — logging a truck is additive and conflict-free, so it works
          blind. Editing and voiding an already-logged delivery do not. */}
      <PageHeader title="Incoming Supplies" primary={{ label: '+ Enter SIV', onClick: () => setCreating(true) }} />

      {fromCache && <OfflineBanner cachedAt={cachedAt} />}

      {/* ── Search + Filters (design standard Q3) ────────────────── */}
      <SearchFilterBar
        className={SECTION_GAP}
        value={supplierFilter}
        onChange={setSupplierFilter}
        placeholder="Delivery No, Load No or supplier"
        ariaLabel="Search by Delivery No, Load No or supplier"
        active={activeFilters}
        panel={(
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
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

      {/* ── List: SIVs of one truck together ─────────────────────── */}
      {loading ? (
        <div className="flex items-center justify-center h-64">
          <Spinner size="lg" />
        </div>
      ) : displayDeliveries.length === 0 ? (
        <p className="text-center text-slate-500 text-base py-20">
          {(supplierFilter || fromDate || toDate)
            ? 'No SIVs match your search.'
            : 'No SIVs entered yet. Enter one to get started.'}
        </p>
      ) : (
        <div className="space-y-4">
          {groups.map((g) => (
            <div key={g.key} className="bg-white rounded-xl border border-slate-200 overflow-hidden" data-testid="incoming-group">
              {g.load_no && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 lg:px-5 py-3 bg-slate-100 border-b border-slate-300"
                     data-testid="incoming-truck">
                  <NavIcon name="truck" className="w-6 h-6 text-slate-700" />
                  <p className="text-base font-bold text-slate-900">Truck · Load No {g.load_no}</p>
                  <p className="text-base text-slate-700">came {fmtReceived(g)}</p>
                  <p className="text-sm text-slate-600 ml-auto">{g.sivs.length} SIV{g.sivs.length === 1 ? '' : 's'}</p>
                </div>
              )}

              {/* Phone + upright-tablet cards */}
              <div className="lg:hidden divide-y divide-slate-200">
                {g.sivs.map((d) => (
                  <ListCard
                    key={d.id}
                    onClick={() => openDelivery(d)}
                    data-testid="incoming-row"
                    title={sivTitle(d)}
                    titleRight={sivTotal(d) != null ? formatPeso(sivTotal(d)) : `${d.item_count ?? 0} item${Number(d.item_count) === 1 ? '' : 's'}`}
                    meta={[d.delivery_no ? d.supplier_name : null, !g.load_no ? fmtReceived(d) : null,
                           `${d.item_count ?? 0} item${Number(d.item_count) === 1 ? '' : 's'}`, casesSummary(d)]
                      .filter(Boolean).join(' · ')}
                    metaRight={`By ${d.created_by_name ?? '—'}`}
                    badges={[
                      <CheckBadge key="check" d={d} />,
                      d._unsynced && <TagBadge key="sync" kind="unsynced" />,
                    ]}
                  >
                    {d.notes && <p className="mt-1 text-sm text-slate-600 line-clamp-2">{d.notes}</p>}
                  </ListCard>
                ))}
              </div>

              <table className="hidden lg:table w-full text-base">
                <thead>
                  <tr className="bg-slate-50 text-slate-600 text-sm uppercase tracking-wider border-b border-slate-400">
                    <th className="text-left px-4 lg:px-5 py-3 font-semibold">SIV</th>
                    <th className="text-left px-4 lg:px-5 py-3 font-semibold">{g.load_no ? 'Supplier' : 'Truck came'}</th>
                    <th className="text-right px-4 lg:px-5 py-3 font-semibold">Items</th>
                    <th className="text-left px-4 lg:px-5 py-3 font-semibold">Cases</th>
                    <th className="text-right px-4 lg:px-5 py-3 font-semibold">Total</th>
                    <th className="text-left px-4 lg:px-5 py-3 font-semibold">Entered By</th>
                  </tr>
                </thead>
                <tbody>
                  {g.sivs.map((d) => (
                    <tr
                      key={d.id}
                      onClick={() => openDelivery(d)}
                      data-testid="incoming-row"
                      className="border-t border-slate-300 hover:bg-blue-50 cursor-pointer transition-colors"
                    >
                      <td className="px-4 lg:px-5 py-4 font-semibold text-slate-900">
                        {sivTitle(d)}
                        {d._unsynced && <TagBadge kind="unsynced" className="ml-2 align-middle" />}
                        {d.notes && (
                          <p className="text-sm text-slate-600 font-normal mt-0.5 truncate max-w-xs">{d.notes}</p>
                        )}
                      </td>
                      <td className="px-4 lg:px-5 py-4 text-slate-700">
                        {g.load_no ? d.supplier_name : <>{fmtReceived(d)}<span className="block text-sm text-slate-600">{d.delivery_no ? d.supplier_name : ''}</span></>}
                      </td>
                      <td className="px-4 lg:px-5 py-4 text-right tabular-nums text-slate-700">{d.item_count}</td>
                      <td className="px-4 lg:px-5 py-4 text-slate-700 tabular-nums">{casesSummary(d) || '—'}</td>
                      <td className="px-4 lg:px-5 py-4 text-right">
                        <span className="tabular-nums text-slate-900 whitespace-nowrap">{sivTotal(d) != null ? formatPeso(sivTotal(d)) : '—'}</span>
                        <span className="block mt-1"><CheckBadge d={d} /></span>
                      </td>
                      <td className="px-4 lg:px-5 py-4 text-slate-600">{d.created_by_name ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      )}

      {/* ── Modal / Panel ─────────────────────────────────────────── */}
      {creating && (
        <DeliveryFormModal
          prefill={null}
          findDuplicate={findDuplicate(null)}
          onClose={() => setCreating(false)}
          onSaved={() => { setCreating(false); load(); loadQueued(); }}
        />
      )}

      {editing && (
        <DeliveryFormModal
          delivery={editing}
          findDuplicate={findDuplicate(editing.id)}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); load(); }}
        />
      )}

      {selectedId !== null && (
        <DeliveryDetailPanel
          deliveryId={selectedId}
          cachedDelivery={displayDeliveries.find((d) => String(d.id) === String(selectedId)) || null}
          onClose={() => setSelectedId(null)}
          onEdit={(d) => { setSelectedId(null); setEditing(d); }}
          onDeleted={() => { setSelectedId(null); load(); }}
        />
      )}
    </Page>
  );
}
