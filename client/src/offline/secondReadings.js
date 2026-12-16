import { nativeStore } from './nativeStore.js';
import { SECOND_READER_OFF_KEY, SECOND_READING_PREFIX } from './keys.js';
import { checkIsOnline } from './status.js';
import { api } from '../api/client.js';
import { listSessions } from './paperPhotos.js';
import { listPrepared } from './readAheadStore.js';
import { photoSrc } from '../pages/incoming/photo/textReader.js';
import { isRemoveDue } from '../utils/photoDays.js';

// Each read page of "Add papers by photo" goes to the server (migration 059): the photo
// is kept there, and an SIV page comes back with the server's second reading, which the
// review screen puts beside the tablet's own (photo/secondRead.js). A load manifest page
// is read a second time too, its own reading going with the request (migration 063):
// the server puts the two together for its truckload's papers check
// (server/src/lib/manifestCheck.js). Nothing on the review screen reads a manifest
// page's record, so it never holds an SIV and never asks anything. Its photo is sent
// before the SIV pages, its reading asked for after them; a set entered before that
// reading keeps the record on its own (`orphan`) until it is asked for.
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
//                     and its reading asked for (whatever the second reader answered)
//   state 'off'       the second reader is off on this server, or the server is older
//                     and has no such route: the page stands on the tablet's reading.
//                     Also (why 'removed') a photo the server already removed, 14 days
//                     after it was added (ADR 0023): it is never sent or read again
//
// A page whose own fourteen days are over is never sent: its paper goes with it
// (offline/photoExpiry.js), and the server would only refuse or remove it.
//   state 'stopped'   the monthly limit is reached, the reader refused the key, its
//                     answer could not be used, or the photo is too large. Never sent
//                     again by itself; the person can ask again (retrySecondReadings).
//
// `photo_id` is the server's id for the page's photo; Confirm sends the ids with each SIV.
// A page downloaded from a "To enter" set (offline/photoSets.js) is on the server
// already: it carries its `photo_id`, is never sent again, and its reading request says
// which paper the page is (the server kept it unread, as a 'page'). When the server no
// longer has that photo (404) it left its set there — taken out as already entered, or the
// set entered or thrown away on another device — and the page is not sent again either:
// 'off' with why 'removed'.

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
  if (record.page_kind === 'siv' && record.why !== 'no_file' && record.why !== 'removed'
      && (record.state === 'off' || record.state === 'done')) {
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
 * no SIV go too. Best effort and never queued here — a set's close carries the same list
 * and is kept until the server has it (offline/photoSets.js). The server keeps a photo
 * linked to an SIV whatever this asks.
 * @param {string[]} pageIds   the pages going away
 * @param {string[]} keepIds   pages that stay (a photo shared with one is not sent away)
 * @param {object[]} [pages]   the pages themselves: one downloaded from "To enter" knows
 *                             its photo's id with no record here
 */
export async function discardServerPhotos(pageIds, keepIds = [], pages = []) {
  const all = await loadSecondReadings();
  const own = new Map((pages || []).filter((p) => p?.photo_id).map((p) => [p.id, p.photo_id]));
  const idOf = (id) => all.get(id)?.photo_id || own.get(id) || null;
  const kept = new Set(keepIds.map(idOf).filter(Boolean));
  const ids = [...new Set(pageIds.map(idOf).filter((id) => id && !kept.has(id)))];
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

// The sets read here: the read sessions, and the "To enter" sets read ahead while they
// wait (offline/readAheadStore.js) — whose pages are asked for their second reading the
// same way, before anyone opens them.
// A set read ahead is marked `ahead`: its requests say so, and the server answers one it
// already paid for and could not use from that call instead of paying again — every device
// reads ahead, so each would otherwise pay for the same failure.
const allSessions = async () => [...await listSessions(), ...(await listPrepared()).map((s) => ({ ...s, ahead: true }))];
const defaultIo = () => ({ readBytes: readPhotoBytes, sessions: allSessions, request: (...a) => api.request(...a), online: () => checkIsOnline() });
let io = defaultIo();
/** Tests only: stand-ins for the photo file, the sessions, the server and the line. */
export function __setSecondReadingIo(over) { io = over ? { ...io, ...over } : defaultIo(); }

const offlineError = (err) => !err?.status; // nothing answered: a network error or a timeout

const pagesToSend = (session, now = new Date()) => (session.pages || [])
  .filter((p) => p.state === 'read' && (p.kind === 'siv' || p.kind === 'manifest')
    && !isRemoveDue(p.added_at || session.created_at, now));

/**
 * The device's own reading of a load manifest page, as it goes to the server with the
 * request for the second one: what the papers check uses, nothing else.
 */
export function manifestDeviceReading(placed) {
  if (!placed) return null;
  return {
    kind: 'manifest',
    shipment_no: placed.shipment_no ?? null,
    page: placed.page?.n && placed.page?.of ? { n: placed.page.n, of: placed.page.of } : null,
    products: (placed.products || []).map((p) => ({ article_no: p.article_no ?? null, cases: p.cases ?? null })),
  };
}

// The manifest pages of a session that count: one per page of each set-aside manifest,
// never a page photographed twice (truckloadRead.js leaves the repeat out of setAside).
const keptManifestPages = (session) => new Set((session.setAside || []).flatMap((m) => m.pageIds || []));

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
      if (err.status === 410) return { ...r, state: 'off', why: 'removed' }; // removed after 14 days: never kept again
      if (err.status === 413) return { ...r, state: 'stopped', why: 'too_large' };
      return { ...r, state: 'waiting', why: 'unreachable', next_at: Date.now() + RETRY_AFTER_MS };
    }
  }
  // A load manifest page: its photo is kept, and its reading is asked for after the SIV
  // pages' (askManifestReading), carrying the device's own.
  if (page.kind !== 'siv') return { ...r, state: 'waiting', why: null, next_at: null, device_reading: manifestDeviceReading(page.placed) };
  const counter = page.placed?.header?.page || page.placed?.page || null;
  try {
    const out = await io.request(`/incoming/photos/${r.photo_id}/reading`, {
      // Which paper it is, for a page the server kept unread ("To enter").
      method: 'POST',
      body: JSON.stringify({ kind: 'siv', page_n: counter?.n ?? null, page_of: counter?.of ?? null, ...(session.ahead ? { ahead: true } : {}) }),
      timeoutMs: READING_TIMEOUT_MS,
    });
    if (out?.reading) return { ...r, state: 'done', reading: out.reading, why: null, next_at: null };
    const why = out?.no_reading || 'unusable';
    if (why === 'off' || why === 'removed') return { ...r, state: 'off', why };
    if (why === 'unreachable') return { ...r, state: 'waiting', why, next_at: Date.now() + RETRY_AFTER_MS };
    return { ...r, state: 'stopped', why };
  } catch (err) {
    if (offlineError(err)) return { ...r, offline: true };
    // A page from a "To enter" set whose photo is gone from the server left its set there:
    // taken out as already entered, or its set entered or thrown away on another device.
    // It is never sent again — it would be kept as a photo of no set, and read again.
    if (err.status === 404 && page.photo_id) return { ...r, state: 'off', why: 'removed' };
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

/**
 * A load manifest page's reading (migration 063): the device's own reading goes with the
 * request and is kept on the server whatever the second reader answers, so the page is
 * done on any answer but "out of reach". It never waits on a person and never holds an
 * SIV: nothing on the review screen reads this record.
 * `ahead`: asked for a set read ahead. `fromSet`: the page came from a "To enter" set.
 */
async function askManifestReading(record, { ahead = false, fromSet = false } = {}) {
  try {
    const out = await io.request(`/incoming/photos/${record.photo_id}/reading`, {
      method: 'POST',
      body: JSON.stringify({
        kind: 'manifest', device_reading: record.device_reading || null,
        page_n: record.device_reading?.page?.n ?? null, page_of: record.device_reading?.page?.of ?? null,
        ...(ahead ? { ahead: true } : {}),
      }),
      timeoutMs: READING_TIMEOUT_MS,
    });
    if (!out?.reading && out?.no_reading === 'unreachable') {
      return { ...record, state: 'waiting', why: 'unreachable', next_at: Date.now() + RETRY_AFTER_MS };
    }
    return { ...record, state: 'done', why: out?.reading ? null : (out?.no_reading || 'unusable'), next_at: null };
  } catch (err) {
    if (offlineError(err)) return { offline: true };
    // An older server reads no manifest page: the photo is kept, as it was there before.
    if (err.status === 400) return { ...record, state: 'done', why: 'off', next_at: null };
    // A "To enter" set's photo that left its set on the server: never sent again (sendPage).
    if (err.status === 404 && fromSet) return { ...record, state: 'done', why: 'removed', next_at: null };
    if (err.status === 404) return { ...record, photo_id: null, state: 'waiting', why: null, next_at: null }; // the photo went: send it again
    return { ...record, state: 'waiting', why: 'unreachable', next_at: Date.now() + RETRY_AFTER_MS };
  }
}

const due = (held) => !(held?.next_at && held.next_at > Date.now());
const newRecord = (session, page) => ({
  page_id: page.id, session_id: session.id, page_kind: page.kind, state: 'waiting', photo_id: page.photo_id || null,
});

/**
 * A set entered whole: its pages' records go, except a kept load manifest page whose
 * photo is on the server and whose reading is not asked for yet. That one stays, on its
 * own, until its reading is asked for (onePass, last) — the set going does not take the
 * device's reading of the manifest with it.
 * @param {object} session  the entered set (photoSession.js), with its keptPages
 */
export async function settleSecondReadings(session) {
  const all = await loadSecondReadings();
  const kept = new Set(session?.keptPages || []);
  const forget = [];
  for (const pg of session?.pages || []) {
    const r = all.get(pg.id);
    if (r && r.page_kind === 'manifest' && kept.has(pg.id) && r.photo_id && r.state === 'waiting') {
      await save({ ...r, orphan: true });
    } else {
      forget.push(pg.id);
    }
  }
  await forgetSecondReadings(forget);
}

async function onePass() {
  if (!io.online()) return;
  const sessions = (await io.sessions()).filter((s) => !s._done)
    .sort((a, b) => String(a.created_at || '').localeCompare(String(b.created_at || '')));
  const records = await loadSecondReadings();
  const keep = async (record) => { const next = await save(record); records.set(record.page_id, next); };
  for (const session of sessions) {
    const pages = pagesToSend(session);
    // A load manifest page's photo first: Confirm links it to its truckload only once it
    // is kept, and keeping it is quick. Its reading comes after the SIV pages'.
    const order = [...pages.filter((p) => p.kind === 'manifest'), ...pages.filter((p) => p.kind === 'siv')];
    for (const page of order) {
      const held = records.get(page.id);
      if (held && held.state !== 'waiting') continue;
      if (page.kind === 'manifest' && held?.photo_id) continue;
      if (!due(held)) continue;
      const record = held || newRecord(session, page);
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
      await keep(out);
    }
    // The manifest pages' readings, last: never one photographed twice.
    const kept = keptManifestPages(session);
    for (const page of pages.filter((p) => p.kind === 'manifest' && kept.has(p.id))) {
      const held = records.get(page.id);
      if (!held || held.state !== 'waiting' || !held.photo_id || !due(held)) continue;
      const out = await askManifestReading(held, { ahead: Boolean(session.ahead), fromSet: Boolean(page.photo_id) });
      if (out.offline) return;
      if (!(await stillThere(session.id, page.id))) {
        // Entered meanwhile (settleSecondReadings kept the record): it is done now.
        // Thrown away meanwhile (the record went): its photo goes too.
        if (await nativeStore.getJson(key(page.id))) await forgetSecondReadings([page.id]);
        else io.request(`/incoming/photos/${held.photo_id}`, { method: 'DELETE' }).catch(() => {});
        continue;
      }
      await keep(out);
    }
  }
  // A manifest page of a set already entered, its reading still to ask for.
  for (const r of (await loadSecondReadings()).values()) {
    if (!r.orphan || r.page_kind !== 'manifest' || r.state !== 'waiting' || !r.photo_id || !due(r)) continue;
    const out = await askManifestReading(r);
    if (out.offline) return;
    if (out.state === 'waiting' && out.photo_id) await save(out);
    else await forgetSecondReadings([r.page_id]);
  }
}
