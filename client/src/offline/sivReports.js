import { api } from '../api/client';
import { enqueue, drainOutbox, listRecords, QUEUED, NEEDS_ATTENTION } from './outbox.js';

// "Reported" on an SIV that differs from the AR (migration 070): the Report button opens
// WhatsApp with the message, and tapping it records when, on the server, so every device
// shows "Reported <day>". The Hub knows the button was tapped, not that the message went.
//
// The tap works with no connection — WhatsApp holds its own message until it can send —
// so the record goes through the outbox like any other write from this device
// (ADR 0015): queued with the device's time of the tap, sent when the line is up. The
// server only ever moves the day forward, so a resend, or a report queued offline and
// sent after a newer one, changes nothing.
//
// While it waits, the screens show it from the outbox (queuedSivReports): the same
// "two sources" a blind edit has on Inventory and Customers.

export const SIV_REPORTED_ENTITY = 'siv_reported';

/**
 * Record a tap of Report on one live SIV, from this device.
 * @param {number|string} sivId     the SIV's server id
 * @param {object}        [o]
 * @param {string}        [o.profileKey]  the signed-in account (D14)
 * @param {Date}          [o.now]
 * @returns {Promise<string>} the time recorded (ISO)
 */
export async function recordSivReported(sivId, { profileKey = null, now = new Date() } = {}) {
  const at = now.toISOString();
  const account = profileKey || (await api.getActiveProfile());
  await enqueue({
    entityType: SIV_REPORTED_ENTITY,
    endpoint: `/incoming/${sivId}/reported`,
    method: 'POST',
    payload: { reported_at: at },
    profileKey: account,
  });
  drainOutbox().catch(() => {});
  return at;
}

/** The reports still waiting in the outbox: Map(SIV id → the latest time tapped). */
export async function queuedSivReports() {
  const out = new Map();
  for (const r of await listRecords().catch(() => [])) {
    if (r.entity_type !== SIV_REPORTED_ENTITY || (r.status !== QUEUED && r.status !== NEEDS_ATTENTION)) continue;
    const id = /^\/incoming\/(\d+)\/reported$/.exec(r.endpoint || '')?.[1];
    const at = r.payload?.reported_at;
    if (!id || !at) continue;
    if (!out.has(id) || out.get(id) < at) out.set(id, at);
  }
  return out;
}

/** The later of two times (ISO strings, or null). */
export const laterTime = (a, b) => {
  if (!a) return b || null;
  if (!b) return a;
  return Date.parse(a) >= Date.parse(b) ? a : b;
};
