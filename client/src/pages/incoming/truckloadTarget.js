// Which truckload an SIV goes into — pure functions, no React.
//
// There is no "New truckload" step. An SIV goes to the live truckload that has its Load
// No (leading zeros ignored); with none on the list, it starts one, dated today unless
// the person changes the day. An SIV with no Load No starts its own truckload. Inside a
// truckload (typing or photos from its page) an SIV with no Load No stays on that one.
//
// The server places a paper the same way at sync (lib/truckloads.js placeInTruckload):
// a new device key carrying a number joins the truckload the server already holds with
// that number, so an SIV entered offline still lands on the right truck.

import { paperNumberKey } from '../../utils/sivTotals.js';
import { newTruckloadKey } from '../../offline/truckloads.js';

export const today = () => new Date().toLocaleDateString('en-CA');

/** A stored day ('YYYY-MM-DD' or a TIMESTAMPTZ) as the tablet's own date. */
export const dayOf = (v) => {
  if (!v) return null;
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString('en-CA');
};

/** Every number a truckload of the list answers to, leading zeros ignored. */
export const numberKeysOf = (t) => [
  t?.shipment_no, t?.number_key, t?.number_hint, ...(t?.sivs || []).map((s) => s.load_no),
].map(paperNumberKey).filter(Boolean);

/** The live truckload on the list with this Load No, or null. */
export function truckloadForLoadNo(truckloads = [], loadNo, { except = null } = {}) {
  const key = paperNumberKey(loadNo);
  if (!key) return null;
  return truckloads.find((t) => t.status !== 'voided' && !(except && sameTruckload(t, except))
    && numberKeysOf(t).includes(key)) || null;
}

/** True when two list rows / references name the same truckload. */
export function sameTruckload(a, b) {
  if (!a || !b) return false;
  if (a.id && b.id && String(a.id) === String(b.id)) return true;
  return Boolean(a.client_key && b.client_key && a.client_key === b.client_key);
}

/** A row of the list → what offline/truckloads.js truckloadFields takes. */
export function targetRef(row) {
  if (!row) return null;
  if (!row._local && row.id && !String(row.id).startsWith('local-')) {
    return { id: row.id, received_at: dayOf(row.received_at) };
  }
  return { _local: true, client_key: row.client_key || newTruckloadKey(), received_at: dayOf(row.received_at), number_hint: row.number_hint || undefined };
}

/** A truckload that does not exist yet, started by this SIV. */
export function newTarget(loadNo, day) {
  const number = String(loadNo ?? '').trim();
  return { _local: true, client_key: newTruckloadKey(), received_at: day || today(), ...(number ? { number_hint: number } : {}), _new: true };
}

/**
 * The truckload a new SIV joins, as a list row, or null when it starts one: the
 * truckload it was opened from when that one carries its Load No (or has none yet, and
 * no other live truckload has it), else the live truckload with its Load No. With no
 * Load No it stays on the truckload it was opened from.
 */
export function joinedTruckload(truckloads, loadNo, { openedFrom = null } = {}) {
  const key = paperNumberKey(loadNo);
  if (!key) return openedFrom || null;
  if (openedFrom) {
    const own = numberKeysOf(openedFrom);
    if (own.includes(key)) return openedFrom;
    if (!own.length && !truckloadForLoadNo(truckloads, loadNo, { except: openedFrom })) return openedFrom;
  }
  return truckloadForLoadNo(truckloads, loadNo, { except: openedFrom });
}

/** Where a new SIV goes (joinedTruckload), as what logSivIntoTruckload takes. */
export function placeSiv(truckloads, loadNo, { openedFrom = null, day = null } = {}) {
  const row = joinedTruckload(truckloads, loadNo, { openedFrom });
  return row ? targetRef(row) : newTarget(loadNo, day);
}

/** A truckload's own number as the person reads it: an SIV's Load No, as printed. */
export function loadNoOf(t) {
  const printed = (t?.sivs || []).map((s) => s.load_no).find((v) => String(v ?? '').trim());
  return printed || t?.number_hint || t?.number_key || null;
}
