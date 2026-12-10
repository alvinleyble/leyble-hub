import { api } from '../api/client.js';
import { loadWithCache, SIV_LIST_CACHE } from './backOfficeCache.js';
import { queuedDeliveriesFromOutbox } from './deliveries.js';
import { paperNumberKey } from '../utils/sivTotals.js';
import { sivSummary } from '../utils/sivReturns.js';

// The list by SIV, for holding beside PartnerKonnect: one row per live SIV with its
// Delivery No, the day the truck came, the due date, the printed Total, what went back
// and what PartnerKonnect should ask.
//
// The server works each row out (GET /incoming/sivs, lib/sivReturns.js). Like the
// truckload list it reads without a connection from the copy this device held last
// (ADR 0015 §9), and the SIVs this device entered that are still waiting to sync are
// worked out here by the same rule and merged in.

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
 * The server's rows with the waiting ones merged in, newest truck first. A waiting SIV
 * whose server copy is already in the list (same delivery reference) drops out.
 * `truckDayFor(siv)` gives a waiting SIV's truckload day where the list knows it.
 */
export function mergeSivRows(serverRows = [], waiting = [], truckDayFor = () => null) {
  const synced = new Set(serverRows.map((r) => r.delivery_ref).filter(Boolean));
  const local = waiting
    .filter((d) => d.delivery_no && !(d.delivery_ref && synced.has(d.delivery_ref)))
    .map((d) => waitingSivRow(d, truckDayFor(d)));
  return [...local, ...serverRows]
    .sort((a, b) => String(b.truck_day || '').localeCompare(String(a.truck_day || '')));
}

/**
 * Finds an SIV by its Delivery No typed with or without leading zeros (PartnerKonnect
 * shows it with one), or by part of it.
 */
export function filterSivRows(rows, query) {
  const key = paperNumberKey(String(query || '').replace(/\s+/g, ''));
  if (!key) return rows;
  return rows.filter((r) => {
    const k = r.delivery_no_key || paperNumberKey(r.delivery_no);
    return k && (k === key || k.includes(key));
  });
}

/** @returns {Promise<{rows:object[], fromCache:boolean, cachedAt:string|null}>} */
export async function loadSivList({ truckDayFor } = {}) {
  let rows = [];
  let fromCache = false;
  let cachedAt = null;
  try {
    const out = await loadWithCache(SIV_LIST_CACHE, () => api.get('/incoming/sivs'), { dateField: 'received_at' });
    rows = Array.isArray(out.data) ? out.data : [];
    fromCache = out.fromCache;
    cachedAt = out.cachedAt;
  } catch {
    fromCache = true; // nothing held and no connection: only what waits here
  }
  const waiting = await queuedDeliveriesFromOutbox();
  return { rows: mergeSivRows(rows, waiting, truckDayFor), fromCache, cachedAt };
}
