import {
  enqueue, drainOutbox, listRecords, notifyOutboxListeners, QUEUED, NEEDS_ATTENTION,
} from './outbox.js';
import { nativeStore } from './nativeStore.js';
import { outboxKey } from './keys.js';
import { issueDeliveryRef } from './station.js';
import { applyCatalogueDelta, getCachedEntity } from './catalogue.js';
import { computeSivTotals, centavosToText, paperNumberKey, toCentavos } from '../utils/sivTotals.js';
import { WEBSITE } from '../config/website.js';

// ADR 0015 §8 — logging an incoming supplier delivery works fully offline.
//
// Brewery trucks arrive and unload during blackouts. If the tablet cannot record what
// came off the truck, warehouse stock immediately desynchronises from what the counter
// is selling from, and the shop starts seeing out-of-stock on pallets it is standing
// next to. Logging a delivery is mathematically additive (ADR 0005 §1) — an
// independent header, its items, and stock going UP — so two tablets blindly logging
// two different trucks merge without a conflict, and this needs none of §6's
// reconciliation machinery.
//
// The delivery carries a device-issued reference, `<station>-DEL-<seq>` (station.js),
// which is its identity — what a human names it by. What makes a RESEND safe is the
// outbox record's own request_key (ADR 0017 #9, requestKeys.js): a resent record
// arrives at a POST /incoming that already holds that key and is answered with the
// stored delivery and a 200, never a second truckload of stock. The mechanism in
// server/src/lib/idempotency.js is table-agnostic and always anticipated this second
// table; migrations 036 and 039 give supplier_deliveries the columns and partial
// unique indexes it needs to join in.
//
// EDITING an already-synced delivery and VOIDING one stay online-only (§8): a void
// reverses stock movements on a record other devices can see, which is the same shape
// as a customer merge, not the same shape as logging a truck.

/**
 * Saves a delivery from this device: reference issued locally, queued, drained.
 * One code path online and blind.
 *
 * When the line is up and the server REFUSES the SIV outright — most importantly a
 * Delivery No that is already entered (409 `duplicate_delivery_no`) — the record is
 * taken back out of the outbox and `refused` carries the server's reason, so the form
 * can say so on the spot instead of parking it in Needs attention. Blind, the same
 * refusal happens at drain and the record waits in Needs attention with that message.
 *
 * The website (ADR 0027) is never a station, so it has no device letter to issue a
 * reference under: its SIV goes with none, which the server takes (`delivery_ref` is
 * optional there, and the retry key is the request's own). It is sent at once and never
 * kept (`enqueue()`'s website branch): a refusal comes back as `refused`, exactly as
 * above, and a save that did not reach the server throws, saying nothing was saved.
 *
 * @returns {Promise<{record:object, deliveryRef:string|null, synced:boolean, refused?:string}>}
 */
export async function logDeliveryLocalFirst(payload, { profileKey, website = WEBSITE }) {
  if (website) return logDeliveryOnWebsite(payload, { profileKey });
  const { delivery_ref } = await issueDeliveryRef();

  const record = await enqueue({
    entityType: 'delivery',
    endpoint:   '/incoming',
    method:     'POST',
    payload:    { ...payload, delivery_ref },
    profileKey,
    // Reuses the outbox's own resend-identity field; the server reads it out of the
    // payload, so this is purely so a caller can find its record again by reference.
    receiptNumber: delivery_ref,
  });

  await drainOutbox().catch(() => null);
  const after = (await listRecords().catch(() => [])).find((r) => r.id === record.id);

  const status = Number(after?.last_error_status);
  if (after?.status === NEEDS_ATTENTION && status >= 400 && status < 500) {
    await nativeStore.remove(outboxKey(record.id));
    notifyOutboxListeners({ type: 'discard' });
    return { record, deliveryRef: delivery_ref, synced: false, refused: after.last_error || 'Refused' };
  }

  await applyLocalRestock(payload.items);
  return { record, deliveryRef: delivery_ref, synced: !after };
}

// An SIV's save does far more than an order's (its truckload, lines, empties, photos,
// remembered matches and sizes, stock, two logs, the truckload's papers checked) and
// takes seconds against the production database: past REQUEST_TIMEOUT_MS's 5, the
// first SIV of a truck the longest, since it also makes the truckload. Given 5 the
// browser gave up on saves the server then finished, and Confirm took its own SIV for
// one entered before. So an SIV gets a deadline that fits it.
export const SIV_SAVE_TIMEOUT_MS = 60_000;

async function logDeliveryOnWebsite(payload, { profileKey }) {
  const send = () => enqueue({
    entityType: 'delivery', endpoint: '/incoming', method: 'POST', payload, profileKey, website: true,
    timeoutMs: SIV_SAVE_TIMEOUT_MS,
  });
  let record;
  try {
    try {
      record = await send();
    } catch (err) {
      // No answer, or the server failed after the request reached it: the SIV may be
      // saved. Asked again, it goes under the same retry key (outbox.js sendNow holds
      // it), and the server answers a key it holds with the SIV that first try saved,
      // or saves it now: so what is said next is what the server holds, never a guess.
      if (!mayHaveLanded(err)) throw err;
      record = await send();
    }
  } catch (err) {
    // The server answered and refused it (a Delivery No already entered, …): its own
    // reason, for the form. Anything else did not reach it, and is the caller's to say.
    const status = Number(err?.status);
    if (status >= 400 && status < 500 && !err.websiteNotSaved) {
      return { record: null, deliveryRef: null, synced: false, refused: err.message || 'Refused' };
    }
    throw err;
  }
  await applyLocalRestock(payload.items);
  return { record, deliveryRef: null, synced: true };
}

// "No connection. Nothing was saved." (websiteNotSaved) and a refusal (4xx) are settled;
// no answer in time, or a 5xx, says nothing about whether the server saved it.
function mayHaveLanded(err) {
  if (!err || err.websiteNotSaved) return false;
  const status = Number(err.status);
  return err.timedOut === true || err.name === 'AbortError' || status >= 500;
}

// Stock the truck actually left behind, applied to the held catalogue copy so the
// Inventory screen and the order pickers stop showing the pre-delivery count while the
// record waits. Self-correcting: once the delivery syncs, the next products delta
// replaces the row with the server's own figure (which already includes this).
async function applyLocalRestock(items = []) {
  try {
    const held = await getCachedEntity('products');
    const bumped = [];
    for (const item of items) {
      const row = held.find((p) => String(p.id) === String(item.product_id));
      if (!row) continue;
      bumped.push({
        ...row,
        current_stock: Number(row.current_stock || 0) + Number(item.quantity_received || 0),
      });
    }
    if (bumped.length) await applyCatalogueDelta('products', bumped);
  } catch {
    // Convenience only — never fail the save over the cached copy.
  }
}

/**
 * Deliveries this device logged that have not reached the server yet. The list screen
 * merges these in, or a delivery someone deliberately logged during the outage is
 * invisible on exactly the screen they logged it for (same rule as queued customers
 * and queued products).
 */
export async function queuedDeliveriesFromOutbox() {
  try {
    const records = await listRecords();
    return records
      .filter((r) => r.entity_type === 'delivery' && r.status === QUEUED)
      .map((r) => {
        const p = r.payload || {};
        const items = p.items || [];
        // An SIV waiting to sync shows the same paper fields and Total check as a synced
        // one, worked out here by the same arithmetic the server will use.
        const totals = p.delivery_no ? safeTotals(p) : null;
        return {
          id: `local-${r.id}`,
          _outboxId: r.id,
          delivery_ref: p.delivery_ref || null,
          supplier_name: p.supplier_name || 'Supplier',
          notes: p.notes || null,
          received_at: p.received_at || r.created_at,
          delivery_no: p.delivery_no || null,
          delivery_no_key: paperNumberKey(p.delivery_no),
          order_no: p.order_no || null,
          load_no: p.load_no || null,
          load_no_key: paperNumberKey(p.load_no),
          // Which truckload it was entered into (migration 054): a server id, or this
          // device's key for a truckload it started blind. Absent on a record queued by
          // an older build.
          truckload_id: p.truckload_id ?? null,
          truckload_key: p.truckload_key ?? null,
          truckload_number: p.truckload_number ?? null,
          invoice_date: p.invoice_date || null,
          payment_terms_days: p.payment_terms_days ?? null,
          printed_total: moneyText(p.printed_total),
          containers_amount: moneyText(p.containers_amount),
          products_amount: totals ? centavosToText(totals.products) : null,
          discount_amount: totals ? centavosToText(totals.discount) : null,
          total_plain: totals ? centavosToText(totals.plain) : null,
          total_with_deduction: totals ? centavosToText(totals.withDeduction) : null,
          total_rule: totals ? totals.rule : null,
          item_count: items.length,
          cases_total: items.reduce((n, it) => n + (Number(it.cases) || 0), 0),
          bo_total: items.reduce((n, it) => n + (Number(it.bo_cases) || 0), 0),
          cancelled_total: items.reduce((n, it) => n + (Number(it.cancelled_cases) || 0), 0),
          items: items.map((it) => ({
            ...it,
            unit_price: moneyText(it.unit_price),
            // The server's name for the price per case, so a waiting row reads like a synced one.
            unit_cost: moneyText(it.unit_price),
            discount_per_case: moneyText(it.discount_per_case, { magnitude: true }),
            return_deposit_per_case: moneyText(it.return_deposit_per_case),
          })),
          empties: (p.empties || []).map((e) => ({
            ...e,
            deposit_per_case: moneyText(e.deposit_per_case),
            amount: moneyText(e.amount),
          })),
          // What went back on the truck (migration 055); absent from an older build's record.
          returned_empties: (p.returned_empties || []).map((e) => ({
            ...e,
            deposit_per_case: moneyText(e.deposit_per_case),
          })),
          created_by_name: null,
          _unsynced: true,
        };
      });
  } catch {
    return [];
  }
}

// The payload keeps money exactly as typed ("5,600.00", "-8"), which is what the server
// is sent. The screen formats with Number(), which reads "5,600.00" as NaN and prints
// ₱0.00 — so a waiting row carries the server's plain shape ("5600.00") instead. A
// value the arithmetic cannot read is left blank rather than shown as a wrong amount.
// A cash discount is held as its size, the way the server stores it.
function moneyText(value, { magnitude = false } = {}) {
  try {
    const cents = toCentavos(value);
    if (cents === null) return null;
    return centavosToText(magnitude ? Math.abs(cents) : cents);
  } catch {
    return null;
  }
}

function safeTotals(p) {
  try {
    return computeSivTotals({
      lines: (p.items || []).map((it) => ({
        cases: it.cases, unit_price: it.unit_price, discount_per_case: it.discount_per_case,
      })),
      containers_amount: p.containers_amount,
      printed_total: p.printed_total,
    });
  } catch {
    return null;
  }
}

/**
 * Merges the server's list with this device's still-queued ones, newest first,
 * deduped by delivery reference — a queued delivery whose server copy has shown up
 * simply drops out of the local half (same rule as mergeParkedOrders).
 */
export function mergeDeliveries(serverRows = [], localRows = []) {
  const seen = new Set(serverRows.map((d) => d.delivery_ref).filter(Boolean));
  const merged = [...localRows.filter((d) => !seen.has(d.delivery_ref)), ...serverRows];
  return merged.sort((a, b) => new Date(b.received_at) - new Date(a.received_at));
}
