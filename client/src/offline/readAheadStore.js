import { nativeStore } from './nativeStore.js';
import { READ_AHEAD_PREFIX } from './keys.js';

// The sets this device has read ahead (offline/readAhead.js), one record per set under
// `v25.readahead.<set key>`: a read session in all but name — the same shape
// (photoSession.js), with `set: { key, id }` — that no one holds. It is not in the list of
// read sessions (offline/paperPhotos.js), so nothing treats it as a set this device is
// entering: "To enter" does not call it "Open here" and no hold is ever sent for it.
//
// Opening the set here turns it into a read session (offline/photoSets.js openSet): the
// session takes it first (takePrepared), so a read-ahead pass still working on it stops
// writing — a save after that is refused — and the record goes once the session is kept.
//
// Kept in its own module so the second readings (secondReadings.js) can send its pages
// without either module importing the other.

const recordKey = (key) => `${READ_AHEAD_PREFIX}${key}`;

// The sets an opening here has taken: never written again by a read-ahead pass.
const taken = new Set();
// What "To enter" last heard of each set: it is told only when that changes, not on
// every page read.
const told = new Map();
const cardOf = (s) => `${Boolean(s.ready)}:${s.enteredRemoved || 0}`;

const listeners = new Set();
/** Called whenever a set read ahead changes. Returns an unsubscribe function. */
export function subscribeReadAhead(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const notify = () => { for (const fn of listeners) { try { fn(); } catch { /* the listener's own problem */ } } };

export async function loadPrepared(key) {
  return key ? nativeStore.getJson(recordKey(key)) : null;
}

/** Every set read ahead here (whole or partly), oldest first. */
export async function listPrepared() {
  const out = [];
  for (const k of await nativeStore.keysWithPrefix(READ_AHEAD_PREFIX)) {
    const r = await nativeStore.getJson(k);
    if (r?.set?.key) out.push(r);
  }
  return out.sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
}

/**
 * Keep a set read ahead. Refused (false) once an opening here has taken it: the read
 * session it became is the one that counts from then on.
 */
export async function savePrepared(session) {
  const key = session?.set?.key;
  if (!key || taken.has(key)) return false;
  await nativeStore.setJson(recordKey(key), { ...session, updated_at: new Date().toISOString() });
  if (told.get(key) !== cardOf(session)) { told.set(key, cardOf(session)); notify(); }
  return true;
}

export async function removePrepared(key) {
  await nativeStore.remove(recordKey(key));
  told.delete(key);
  notify();
}

/**
 * An opening here takes the set read ahead: no read-ahead pass writes it again. Answers
 * it, or null when there is none. `release` lets the passes have it again.
 */
export async function takePrepared(key) {
  taken.add(key);
  const held = await loadPrepared(key);
  return held;
}
export function releasePrepared(key) { taken.delete(key); }
export const isTaken = (key) => taken.has(key);

/** Tests only. */
export function __resetReadAheadStore() { taken.clear(); told.clear(); }
