import { api } from '../api/client.js';
import { loadWithCache, SIV_LIST_CACHE } from './backOfficeCache.js';
import { paperNumberKey } from '../utils/sivTotals.js';
import { sivSummary } from '../utils/sivReturns.js';
import { WEBSITE } from '../config/website.js';

// The list by SIV, the rows of Incoming Supplies' first screen (pages/incoming/
// SivSheet.jsx): one row per live SIV with its Delivery No, the day the truck came, the
// due date, the printed Total, what went back and what the AR should ask.
//
// The server works each row out (GET /incoming/sivs, lib/sivReturns.js). Like the
// truckload list it reads without a connection from the copy this device held last
// (ADR 0015 §9), and the SIVs this device entered that are still waiting to sync are
// worked out here by the same rule and merged in (mergeSivRows), by the screen, which
// already holds them and the truckloads that give them their day.

const dayOf = (v) => {
  if (!v) return null;
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString('en-CA');
};

/** A waiting SIV (queuedDeliveriesFromOutbox) as a row of the list. */
export function waitingSivRow(d, truckDay = null) {
  const day = truckDay || dayOf(d.received_at);
  return {
    id: d.id,
    delivery_no: d.delivery_no,
    delivery_no_key: d.delivery_no_key || paperNumberKey(d.delivery_no),
    delivery_ref: d.delivery_ref,
    load_no: d.load_no,
    truckload_id: d.truckload_id,
    truckload_key: d.truckload_key,
    payment_terms_days: d.payment_terms_days,
    printed_total: d.printed_total,
    total_rule: d.total_rule,
    received_at: d.received_at,
    truck_day: day,
    ...sivSummary({
      printed_total: d.printed_total,
      containers_amount: d.containers_amount,
      payment_terms_days: d.payment_terms_days,
      lines: (d.items || []).map((it) => ({ ...it, unit_price: it.unit_cost ?? it.unit_price })),
      empties: d.empties || [],
      returned_empties: d.returned_empties || [],
    }, day),
    _unsynced: true,
  };
}

/**
 * The server's rows with the waiting ones merged in. A waiting SIV whose server copy is
 * already in the list (same delivery reference) drops out. `truckDayFor(siv)` gives a
 * waiting SIV's truckload day where the list knows it. The sheet puts them in order.
 */
export function mergeSivRows(serverRows = [], waiting = [], truckDayFor = () => null) {
  const synced = new Set(serverRows.map((r) => r.delivery_ref).filter(Boolean));
  const local = waiting
    .filter((d) => d.delivery_no && !(d.delivery_ref && synced.has(d.delivery_ref)))
    .map((d) => waitingSivRow(d, truckDayFor(d)));
  return [...local, ...serverRows];
}

/**
 * The server's rows, or the copy held last (on the website, ADR 0027: never a copy). The
 * waiting SIVs (queuedPapers().sivs) are merged in by the caller with mergeSivRows.
 * @returns {Promise<{rows:object[], fromCache:boolean, cachedAt:string|null, error?:Error}>}
 */
export async function loadSivList({ website = WEBSITE } = {}) {
  try {
    const out = await loadWithCache(SIV_LIST_CACHE, () => api.get('/incoming/sivs'), { dateField: 'received_at', website });
    return { rows: Array.isArray(out.data) ? out.data : [], fromCache: out.fromCache, cachedAt: out.cachedAt };
  } catch (error) {
    return { rows: [], fromCache: true, cachedAt: null, error }; // nothing held and no connection: only what waits here
  }
}
