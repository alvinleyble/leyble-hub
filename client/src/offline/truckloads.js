import {
  enqueue, drainOutbox, listRecords, notifyOutboxListeners, patchQueuedPayload, QUEUED, NEEDS_ATTENTION,
} from './outbox.js';
import { nativeStore } from './nativeStore.js';
import { outboxKey } from './keys.js';
import {
  readBackOfficeCache, writeBackOfficeCache, TRUCKLOAD_DETAILS_CACHE,
} from './backOfficeCache.js';
import { queuedDeliveriesFromOutbox, logDeliveryLocalFirst } from './deliveries.js';
import { paperNumberKey } from '../utils/sivTotals.js';

// The truckload is the Incoming entry (migration 054): one truck, at most one load
// manifest, and its SIVs.
//
// A truckload is never sent on its own. Its first paper creates it on the server — or
// joins the truckload already holding that truck's number — and that is one code path
// for a connected tablet and a blind one (ADR 0015 §8: entering what came off a truck is
// additive, so it works offline). Each paper carries where it belongs:
//
//   truckload_id      a truckload this device already knows on the server
//   truckload_key     this device's own key for a truckload it started and that has no
//                     server id yet; the first paper to arrive records where it went and
//                     the rest follow it
//   truckload_number  that truckload's number as far as this device knows (its
//                     manifest's Shipment Number, else an SIV's Load No), so a paper
//                     with no number of its own still joins the right truck
//   received_at       the day the truck came, for a truckload the paper creates
//
// Two tablets entering the same truck blind meet at sync, and the server joins them by
// that number instead of making two truckloads. A second load manifest for a truckload
// that already has one is refused there (409) and waits in Needs attention.

export const MANIFEST_ENTITY = 'load_manifest';

/** A fresh key for a truckload started on this device. */
export function newTruckloadKey() {
  const rand = globalThis.crypto?.randomUUID
    ? globalThis.crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `tl-${rand}`;
}

/**
 * What a paper entered into `target` must carry. `target` is a truckload from the list:
 * a server row ({ id }) or one this device started ({ client_key, received_at }).
 * `ownNumber` is the paper's own Shipment Number / Load No.
 */
export async function truckloadFields(target, { ownNumber = null } = {}) {
  if (target && !target._local && target.id && !String(target.id).startsWith('local-')) {
    return { truckload_id: Number(target.id) };
  }
  const key = target?.client_key || newTruckloadKey();
  const number = target?.number_hint || await localTruckloadNumber(key) || ownNumber || null;
  return {
    truckload_key: key,
    ...(number ? { truckload_number: String(number) } : {}),
    ...(target?.received_at ? { received_at: dateOnly(target.received_at) } : {}),
  };
}

const dateOnly = (v) => {
  const s = String(v || '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s : d.toLocaleDateString('en-CA');
};

// The number of a truckload this device started, from the papers it still holds for it.
async function localTruckloadNumber(key) {
  const records = await listRecords().catch(() => []);
  const mine = records.filter((r) => r.payload?.truckload_key === key);
  const manifest = mine.find((r) => r.entity_type === MANIFEST_ENTITY && r.payload?.shipment_no);
  if (manifest) return manifest.payload.shipment_no;
  const siv = mine.find((r) => r.entity_type === 'delivery' && r.payload?.load_no);
  if (siv) return siv.payload.load_no;
  return mine.find((r) => r.payload?.truckload_number)?.payload.truckload_number || null;
}

// A paper of a blind truckload that went into the queue before the truckload had a
// number (an SIV with no Load No, typed before the manifest) is given it now, so at
// sync it still joins this truck rather than starting one of its own.
async function shareNumber(key, number) {
  if (!key || !number) return;
  const records = await listRecords().catch(() => []);
  for (const r of records) {
    if (r.status === QUEUED && r.payload?.truckload_key === key && !r.payload.truckload_number) {
      await patchQueuedPayload(r.id, { truckload_number: String(number) }).catch(() => {});
    }
  }
}

/**
 * Enter an SIV into a truckload: piece 1's local-first save, with where it belongs.
 * @returns the same as logDeliveryLocalFirst, plus `truckloadFields`
 */
export async function logSivIntoTruckload(payload, target, { profileKey, website }) {
  const fields = await truckloadFields(target, { ownNumber: payload.load_no });
  const out = await logDeliveryLocalFirst({ ...payload, ...fields }, { profileKey, website });
  if (!out.refused) await shareNumber(fields.truckload_key, fields.truckload_number);
  return { ...out, truckloadFields: fields };
}

/**
 * Enter a truckload's load manifest. One code path online and blind, like an SIV:
 * queued with its own retry key, drained at once. When the line is up and the server
 * refuses it outright — a truckload that already has a load manifest — the record is
 * taken back out and `refused` carries the reason, so the form says so on the spot.
 * Blind, the same refusal waits in Needs attention with that message.
 */
export async function logManifestLocalFirst(payload, target, { profileKey }) {
  const fields = await truckloadFields(target, { ownNumber: payload.shipment_no });
  // A manifest names its truck: it is the truckload's number from now on.
  if (fields.truckload_key) fields.truckload_number = payload.shipment_no;
  const record = await enqueue({
    entityType: MANIFEST_ENTITY,
    endpoint: '/incoming/manifests',
    method: 'POST',
    payload: { ...payload, ...fields },
    profileKey,
  });
  await drainOutbox().catch(() => null);
  const after = (await listRecords().catch(() => [])).find((r) => r.id === record.id);
  const status = Number(after?.last_error_status);
  if (after?.status === NEEDS_ATTENTION && status >= 400 && status < 500) {
    await nativeStore.remove(outboxKey(record.id));
    notifyOutboxListeners({ type: 'discard' });
    return { record, synced: false, refused: after.last_error || 'Refused', truckloadFields: fields };
  }
  await shareNumber(fields.truckload_key, fields.truckload_number);
  return { record, synced: !after, truckloadFields: fields };
}

/**
 * Change the day a truck came, for every SIV on it. A truckload on the server is changed
 * there (it needs a connection); one this device started and has not synced yet carries
 * the day on each of its waiting papers.
 *
 * @param {object} target  { id } on the server, or { client_key } for one started here
 * @param {string} day     'YYYY-MM-DD'
 * @param {object} io      { patch: (url, body) => Promise } — api.patch
 */
export async function changeTruckloadDay(target, day, { patch }) {
  if (target && !target._local && target.id && !String(target.id).startsWith('local-')) {
    return patch(`/incoming/truckloads/${target.id}`, { received_at: day });
  }
  const records = await listRecords().catch(() => []);
  for (const r of records) {
    if (r.status === QUEUED && target?.client_key && r.payload?.truckload_key === target.client_key) {
      // A day a person set: never a first guess the AR may replace (migration 060).
      await patchQueuedPayload(r.id, { received_at: day, day_source: 'person' });
    }
  }
  return null;
}

/** Load manifests this device entered that have not reached the server yet. */
export async function queuedManifestsFromOutbox() {
  try {
    const records = await listRecords();
    return records
      .filter((r) => r.entity_type === MANIFEST_ENTITY && r.status === QUEUED)
      .map((r) => {
        const p = r.payload || {};
        return {
          id: `local-${r.id}`,
          _outboxId: r.id,
          _unsynced: true,
          shipment_no: p.shipment_no || '',
          delivery_date: p.delivery_date || null,
          printed_total_cases: p.printed_total_cases ?? null,
          lines: (p.lines || []).map((l, i) => ({ id: `local-${r.id}-${i}`, ...l, match: null })),
          truckload_id: p.truckload_id ?? null,
          truckload_key: p.truckload_key ?? null,
          truckload_number: p.truckload_number ?? null,
          received_at: p.received_at || r.created_at,
        };
      });
  } catch {
    return [];
  }
}

/** Every paper still waiting on this device: { sivs, manifests }. */
export async function queuedPapers() {
  const [sivs, manifests] = await Promise.all([queuedDeliveriesFromOutbox(), queuedManifestsFromOutbox()]);
  return { sivs, manifests };
}

const sivSummary = (d) => ({
  id: d.id, delivery_no: d.delivery_no, delivery_no_key: d.delivery_no_key || paperNumberKey(d.delivery_no),
  load_no: d.load_no, load_no_key: d.load_no_key || paperNumberKey(d.load_no), order_no: d.order_no,
  delivery_ref: d.delivery_ref, supplier_name: d.supplier_name, printed_total: d.printed_total,
  total_rule: d.total_rule, cases_total: d.cases_total, created_at: d.created_at || d.queued_at || null, _unsynced: true,
});

const differs = (s) => Boolean(s.delivery_no && s.printed_total != null && !s.total_rule);

/**
 * The server's truckload list with this device's waiting papers merged in. A paper for
 * a truckload the server already has joins that row (counts, cases, "Waiting to sync");
 * a paper for a truckload started here that has not synced yet shows as its own row,
 * `local-<key>`. A waiting SIV whose server copy is already in the list drops out.
 * Newest truck first.
 */
export function mergeTruckloads(serverRows = [], { sivs = [], manifests = [] } = {}) {
  const rows = serverRows.map((r) => ({ ...r, sivs: [...(r.sivs || [])], _waiting: 0 }));
  const byId = new Map(rows.map((r) => [String(r.id), r]));
  const byKey = new Map();
  for (const r of rows) for (const k of r.client_keys || []) byKey.set(k, r);
  const synced = new Set(rows.flatMap((r) => r.sivs.map((s) => s.delivery_ref)).filter(Boolean));
  const local = new Map();

  const home = (paper) => {
    const found = (paper.truckload_id && byId.get(String(paper.truckload_id)))
      || (paper.truckload_key && byKey.get(paper.truckload_key));
    if (found) return found;
    // Started on this device and not on the server yet — or queued by an older build,
    // which carries no truckload at all and so stands alone until it syncs.
    const key = paper.truckload_key || `outbox-${paper._outboxId}`;
    let row = local.get(key);
    if (!row) {
      row = {
        id: `local-${key}`, _local: true, client_key: paper.truckload_key || null,
        received_at: paper.received_at, status: 'incomplete', sivs: [], shipment_no: null,
        manifest_id: null, siv_count: 0, cases_total: 0, total_differs: false, client_keys: [],
        number_hint: paper.truckload_number || null, _waiting: 0,
      };
      local.set(key, row);
    }
    return row;
  };

  for (const s of sivs) {
    if (s.delivery_ref && synced.has(s.delivery_ref)) continue;
    const row = home(s);
    row.sivs.push(sivSummary(s));
    row.siv_count = Number(row.siv_count || 0) + 1;
    row.cases_total = Number(row.cases_total || 0) + Number(s.cases_total || 0);
    row.total_differs = row.total_differs || differs(s);
    row._waiting += 1;
  }
  for (const m of manifests) {
    const row = home(m);
    if (!row.shipment_no) {
      row.shipment_no = m.shipment_no;
      row.manifest_id = m.id;
    }
    row._waiting += 1;
  }

  return [...local.values(), ...rows]
    .sort((a, b) => new Date(b.received_at) - new Date(a.received_at));
}

/** The waiting papers that belong to one truckload of the list. */
export function papersFor(truckload, { sivs = [], manifests = [] } = {}) {
  if (!truckload) return { sivs: [], manifests: [] };
  const keys = new Set([truckload.client_key, ...(truckload.client_keys || [])].filter(Boolean));
  const id = truckload._local ? null : String(truckload.id);
  const outboxKeyOf = String(truckload.id).startsWith('local-outbox-') ? String(truckload.id).slice('local-outbox-'.length) : null;
  const mine = (p) => (id && String(p.truckload_id) === id)
    || (p.truckload_key && keys.has(p.truckload_key))
    || (outboxKeyOf && !p.truckload_key && !p.truckload_id && String(p._outboxId) === outboxKeyOf);
  return { sivs: sivs.filter(mine), manifests: manifests.filter(mine) };
}

// ── Opened truckloads, held for reading blind ─────────────────────────────────

const HELD_DETAILS = 30;

export async function rememberTruckloadDetail(detail) {
  if (!detail?.id) return;
  try {
    const held = (await readBackOfficeCache(TRUCKLOAD_DETAILS_CACHE))?.value || [];
    const rest = held.filter((d) => String(d.id) !== String(detail.id));
    await writeBackOfficeCache(TRUCKLOAD_DETAILS_CACHE, [detail, ...rest].slice(0, HELD_DETAILS));
  } catch {
    // Convenience only.
  }
}

/**
 * A voided truckload or a voided SIV can be deleted for good (migration 065), on any
 * device. The list and the list by SIV are held whole and replaced at every live read,
 * so a deleted one leaves them by itself; the truckloads this device holds opened are
 * held one by one and would keep it. Given the whole truckload list just read live,
 * drop the held truckloads it no longer has, and from the rest the voided SIVs it no
 * longer names (`voided_siv_ids`; a row from an older server carries none and is left
 * as it is). Never throws.
 * @param {object[]} liveRows GET /incoming/truckloads, unfiltered
 */
export async function forgetDeletedTruckloads(liveRows) {
  if (!Array.isArray(liveRows)) return;
  try {
    const held = await readBackOfficeCache(TRUCKLOAD_DETAILS_CACHE);
    const details = held?.value;
    if (!Array.isArray(details) || !details.length) return;
    const rows = new Map(liveRows.map((r) => [String(r.id), r]));
    let changed = false;
    const kept = [];
    for (const d of details) {
      const row = rows.get(String(d.id));
      if (!row) { changed = true; continue; }
      if (Array.isArray(row.voided_siv_ids) && Array.isArray(d.voided_sivs)) {
        const still = new Set(row.voided_siv_ids.map(String));
        const voided = d.voided_sivs.filter((v) => still.has(String(v.id)));
        if (voided.length !== d.voided_sivs.length) {
          changed = true;
          kept.push({ ...d, voided_sivs: voided });
          continue;
        }
      }
      kept.push(d);
    }
    if (changed) await writeBackOfficeCache(TRUCKLOAD_DETAILS_CACHE, kept);
  } catch {
    // Convenience only: the next live read tries again.
  }
}

/** @returns {Promise<{value:object, cachedAt:string}|null>} */
export async function heldTruckloadDetail(id) {
  try {
    const held = await readBackOfficeCache(TRUCKLOAD_DETAILS_CACHE);
    const value = (held?.value || []).find((d) => String(d.id) === String(id));
    return value ? { value, cachedAt: held.cachedAt } : null;
  } catch {
    return null;
  }
}
