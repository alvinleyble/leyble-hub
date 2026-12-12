import { nativeStore } from './nativeStore.js';
import { SECOND_READER_OFF_KEY, SECOND_READING_PREFIX } from './keys.js';
import { checkIsOnline } from './status.js';
import { api } from '../api/client.js';
import { listSessions } from './paperPhotos.js';
import { photoSrc } from '../pages/incoming/photo/textReader.js';

// Each read page of "Add papers by photo" goes to the server (migration 059): the photo
// is kept there, and an SIV page comes back with the server's second reading, which the
// review screen puts beside the tablet's own (photo/secondRead.js).
//
// One record per page, `v25.secondread.<page id>`, written only here — never inside the
// read session, so this never races the screen's own saves:
//
//   state 'waiting'   not sent yet, or sent and not answered (no connection, the server
//                     or its reader out of reach). Sent again by itself: on every drain
//                     pass of the offline core (its 30 s loop and every return of the
//                     line) and whenever the screen asks. One out-of-reach answer waits
//                     RETRY_AFTER_MS before the next try, so nothing loops.
//   state 'done'      an SIV page with its second reading, or a load manifest page kept
//   state 'off'       the second reader is off on this server, or the server is older
//                     and has no such route: the page stands on the tablet's reading
//   state 'stopped'   the monthly limit is reached, the reader refused the key, its
//                     answer could not be used, or the photo is too large. Never sent
//                     again by itself; the person can ask again (retrySecondReadings).
//
// `photo_id` is the server's id for the page's photo; Confirm sends the ids with each SIV.

export const RETRY_AFTER_MS = 2 * 60 * 1000;
// Longer than the server waits for its reader (90 s, tried twice): a reading is slow by
// nature, and timing out first would only ask again for the same answer.
export const READING_TIMEOUT_MS = 240_000;
const UPLOAD_TIMEOUT_MS = 60_000;

const key = (pageId) => `${SECOND_READING_PREFIX}${pageId}`;

const listeners = new Set();
/** Called whenever a page's record changes. Returns an unsubscribe function. */
export function subscribeSecondReadings(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const notify = () => { for (const fn of listeners) { try { fn(); } catch { /* the listener's own problem */ } } };

/** Every page's record, as a Map page id → record. */
export async function loadSecondReadings() {
  const out = new Map();
  for (const k of await nativeStore.keysWithPrefix(SECOND_READING_PREFIX)) {
    const r = await nativeStore.getJson(k);
    if (r?.page_id) out.set(r.page_id, r);
  }
  return out;
}

async function save(record) {
  const next = { ...record, at: new Date().toISOString() };
  await nativeStore.setJson(key(record.page_id), next);
  // What the server said about its second reader, for pages not sent yet: a page does
  // not wait, with no connection, for an answer the server has already given.
  if (record.page_kind === 'siv' && record.why !== 'no_file' && (record.state === 'off' || record.state === 'done')) {
    await nativeStore.setJson(SECOND_READER_OFF_KEY, record.state === 'off');
  }
  notify();
  return next;
}

/** The server last said its second reader is off (or it is an older server without one). */
export async function loadServerOff() {
  return (await nativeStore.getJson(SECOND_READER_OFF_KEY)) === true;
}

/** Everything the review screen needs: { records, serverOff }. */
export async function loadSeconds() {
  const [records, serverOff] = await Promise.all([loadSecondReadings(), loadServerOff()]);
  return { records, serverOff };
}

/** Forget these pages' records (their set was entered or thrown away). */
export async function forgetSecondReadings(pageIds) {
  for (const id of pageIds) await nativeStore.remove(key(id));
  if (pageIds.length) notify();
}

/**
 * A set thrown away (or a photo removed): its photos the server kept and that belong to
 * no SIV go too. Best effort and never queued — a photo left behind when this cannot
 * reach the server is harmless and is listed as such in the PR. The server keeps a
 * photo linked to an SIV whatever this asks.
 * @param {string[]} pageIds   the pages going away
 * @param {string[]} keepIds   pages that stay (a photo shared with one is not sent away)
 */
export async function discardServerPhotos(pageIds, keepIds = []) {
  const all = await loadSecondReadings();
  const kept = new Set(keepIds.map((id) => all.get(id)?.photo_id).filter(Boolean));
  const ids = [...new Set(pageIds.map((id) => all.get(id)?.photo_id).filter((id) => id && !kept.has(id)))];
  await forgetSecondReadings(pageIds);
  for (const id of ids) api.del(`/incoming/photos/${id}`).catch(() => {});
}

/** Ask again for pages that stopped (the person tapped "Try again"). */
export async function retrySecondReadings(pageIds) {
  const all = await loadSecondReadings();
  for (const id of pageIds) {
    const r = all.get(id);
    if (r && (r.state === 'stopped' || r.state === 'waiting')) await save({ ...r, state: 'waiting', why: null, next_at: null });
  }
  runSecondReadings().catch(() => {});
}

// ── Sending ──────────────────────────────────────────────────────────────────

/** The photo's bytes, from the file the TextReader bridge saved. */
async function readPhotoBytes(photo) {
  const res = await fetch(photoSrc(photo));
  if (!res.ok) throw new Error('The photo file could not be read.');
  return res.blob();
}

let io = { readBytes: readPhotoBytes, sessions: listSessions, request: (...a) => api.request(...a), online: () => checkIsOnline() };
/** Tests only: stand-ins for the photo file, the sessions, the server and the line. */
export function __setSecondReadingIo(over) { io = over ? { ...io, ...over } : { readBytes: readPhotoBytes, sessions: listSessions, request: (...a) => api.request(...a), online: () => checkIsOnline() }; }

const offlineError = (err) => !err?.status; // nothing answered: a network error or a timeout

const pagesToSend = (session) => (session.pages || [])
  .filter((p) => p.state === 'read' && (p.kind === 'siv' || p.kind === 'manifest'));

async function stillThere(sessionId, pageId) {
  const sessions = await io.sessions();
  return sessions.some((s) => s.id === sessionId && !s._done && (s.pages || []).some((p) => p.id === pageId));
}

/**
 * One page's trip: keep its photo on the server, then (an SIV page) ask for its second
 * reading. Answers the record to save, or { offline: true } when nothing answered.
 */
async function sendPage(session, page, record) {
  let r = { ...record };
  if (!r.photo_id) {
    let bytes;
    try {
      bytes = await io.readBytes(page.photo);
    } catch {
      // The photo's file is gone from this device: nothing to send, and the page stands
      // on the tablet's own reading.
      return { ...r, state: 'off', why: 'no_file' };
    }
    const counter = page.placed?.header?.page || page.placed?.page || null;
    const q = new URLSearchParams({ kind: page.kind });
    if (counter?.n) q.set('page_n', String(counter.n));
    if (counter?.of) q.set('page_of', String(counter.of));
    try {
      const out = await io.request(`/incoming/photos?${q}`, {
        method: 'POST', body: bytes, headers: { 'Content-Type': bytes.type || 'image/jpeg' }, timeoutMs: UPLOAD_TIMEOUT_MS,
      });
      r = { ...r, photo_id: out.id };
    } catch (err) {
      if (offlineError(err)) return { offline: true };
      if (err.status === 404) return { ...r, state: 'off', why: 'off' }; // an older server
      if (err.status === 413) return { ...r, state: 'stopped', why: 'too_large' };
      return { ...r, state: 'waiting', why: 'unreachable', next_at: Date.now() + RETRY_AFTER_MS };
    }
  }
  if (page.kind !== 'siv') return { ...r, state: 'done', why: null };
  try {
    const out = await io.request(`/incoming/photos/${r.photo_id}/reading`, {
      method: 'POST', body: JSON.stringify({}), timeoutMs: READING_TIMEOUT_MS,
    });
    if (out?.reading) return { ...r, state: 'done', reading: out.reading, why: null, next_at: null };
    const why = out?.no_reading || 'unusable';
    if (why === 'off') return { ...r, state: 'off', why };
    if (why === 'unreachable') return { ...r, state: 'waiting', why, next_at: Date.now() + RETRY_AFTER_MS };
    return { ...r, state: 'stopped', why };
  } catch (err) {
    if (offlineError(err)) return { ...r, offline: true };
    if (err.status === 404) return { ...r, photo_id: null, state: 'waiting', why: null }; // the photo went: send it again
    return { ...r, state: 'waiting', why: 'unreachable', next_at: Date.now() + RETRY_AFTER_MS };
  }
}

let running = null;
let again = false;

/**
 * Send every page still waiting, one at a time, oldest set first. Safe to call often:
 * a pass already under way picks the new work up in a follow-up pass.
 */
export function runSecondReadings() {
  if (running) { again = true; return running; }
  running = (async () => {
    try {
      do {
        again = false;
        await onePass();
      } while (again);
    } finally {
      running = null;
    }
  })();
  return running;
}

async function onePass() {
  if (!io.online()) return;
  const sessions = (await io.sessions()).filter((s) => !s._done)
    .sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
  const records = await loadSecondReadings();
  for (const session of sessions) {
    for (const page of pagesToSend(session)) {
      const held = records.get(page.id);
      if (held && held.state !== 'waiting') continue;
      if (held?.next_at && held.next_at > Date.now()) continue;
      const record = held || { page_id: page.id, session_id: session.id, page_kind: page.kind, state: 'waiting', photo_id: null };
      const out = await sendPage(session, page, record);
      if (out.offline) {
        // Nothing answered: the line is down. Keep what was done (a photo already kept)
        // and stop; the next pass, on the line's return, goes on from here.
        const { offline: _o, ...kept } = out;
        if (kept.photo_id && kept.photo_id !== record.photo_id) await save({ ...record, ...kept, state: 'waiting' });
        return;
      }
      // The page (or its whole set) went while it was being sent: let its photo go too.
      if (!(await stillThere(session.id, page.id))) {
        if (out.photo_id) io.request(`/incoming/photos/${out.photo_id}`, { method: 'DELETE' }).catch(() => {});
        continue;
      }
      await save(out);
    }
  }
}
