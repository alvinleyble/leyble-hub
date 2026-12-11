// Readings of PartnerKonnect's statement, on their way to the server (migration 056).
//
// A reading is kept on the phone first, then sent. The server answers it, or a resend
// of it with the same `request_key`, with the stored row, so a reading whose answer was
// lost is never saved twice. One that cannot reach the server stays here and is sent the
// next time the PartnerKonnect screen opens (`sendPendingReadings`). One the server
// refuses (it did not read as PartnerKonnect's shape) can never succeed and is dropped.

import { api } from '../api/client.js';
import { nativeStore } from './nativeStore.js';
import { PK_PENDING_PREFIX } from './keys.js';
import { newRequestKey } from './requestKeys.js';
import { getStation } from './station.js';

const pendingKey = (requestKey) => `${PK_PENDING_PREFIX}${requestKey}`;

/**
 * The body POST /partnerkonnect/readings takes, from what was read.
 *
 * @param {object} o
 * @param {object} o.statement   parseStatement's answer ({ ok, asOf, rows } or { ok: false, reason })
 * @param {object|null} o.offsetting  parseOffsetting's answer, or null when not read this time
 * @param {Date} [o.readAt]
 * @param {string|null} [o.deviceKey]
 */
export function buildReading({ statement, offsetting = null, readAt = new Date(), deviceKey = null }) {
  const reading = {
    request_key: newRequestKey(),
    read_at: readAt.toISOString(),
    device_key: deviceKey,
  };
  if (statement?.ok) {
    reading.outcome = 'read';
    reading.statement_as_of = statement.asOf;
    reading.rows = statement.rows;
  } else {
    reading.outcome = 'failed';
    reading.failure_reason = statement?.reason || "Couldn't read the statement";
    reading.rows = [];
  }
  reading.offsetting = offsetting
    ? {
      outcome: offsetting.outcome,
      total_records: offsetting.total_records ?? null,
      failure_reason: offsetting.failure_reason || null,
      records: offsetting.outcome === 'failed' ? [] : offsetting.records,
    }
    : { outcome: 'not_read', records: [] };
  return reading;
}

export async function deviceKey() {
  try {
    return (await getStation())?.device_key || null;
  } catch {
    return null;
  }
}

async function send(reading) {
  try {
    const out = await api.post('/partnerkonnect/readings', reading);
    await nativeStore.remove(pendingKey(reading.request_key));
    return { sent: true, reading: out?.reading || null };
  } catch (err) {
    if (err?.status === 400) {
      // It will never read: keeping it would only resend it forever.
      await nativeStore.remove(pendingKey(reading.request_key));
      return { refused: true, message: err.message };
    }
    return { kept: true };
  }
}

/** Keep a reading on the phone, then send it. → { sent } | { kept } | { refused, message } */
export async function saveReading(reading) {
  await nativeStore.setJson(pendingKey(reading.request_key), reading);
  return send(reading);
}

/** Send every reading still on the phone, oldest first. → how many are still waiting. */
export async function sendPendingReadings() {
  const keys = await nativeStore.keysWithPrefix(PK_PENDING_PREFIX);
  const readings = [];
  for (const k of keys) {
    const r = await nativeStore.getJson(k);
    if (r?.request_key) readings.push(r);
  }
  readings.sort((a, b) => String(a.read_at).localeCompare(String(b.read_at)));
  let waiting = 0;
  for (const r of readings) {
    const out = await send(r);
    if (out.kept) waiting += 1;
  }
  return waiting;
}

export async function pendingReadingCount() {
  return (await nativeStore.keysWithPrefix(PK_PENDING_PREFIX)).length;
}

/** The latest reading the server holds, with its rows and offsetting records. */
export async function fetchLatestReading() {
  const out = await api.get('/partnerkonnect/readings/latest');
  return out?.reading || null;
}
