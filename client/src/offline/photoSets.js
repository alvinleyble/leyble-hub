import { nativeStore } from './nativeStore.js';
import { PHOTO_SET_DEVICE_KEY, PHOTO_SET_PREFIX, PHOTOS_KEPT_FOR_YEARS_KEY } from './keys.js';
import { checkIsOnline } from './status.js';
import { api } from '../api/client.js';
import { loadWithCache, PHOTO_SETS_CACHE } from './backOfficeCache.js';
import { listSessions, loadSession, newId, removeSession, saveSession } from './paperPhotos.js';
import {
  discardServerPhotos, forgetSecondReadings, loadSecondReadings, runSecondReadings, settleSecondReadings,
} from './secondReadings.js';
import { addPhotos, newSession, pagesToDiscard } from '../pages/incoming/photo/photoSession.js';
import { photoSrc, removePhoto, savePhoto } from '../pages/incoming/photo/textReader.js';
import { listPrepared, loadPrepared, releasePrepared, removePrepared, takePrepared } from './readAheadStore.js';

// "To enter" on this device (migration 071, server lib/photoSets.js).
//
// "+ New SIV" → Camera or Gallery reads nothing here: each go of photos is one set on
// the server that every device lists in "To enter". Whoever enters opens the set from
// there; the device that opens it holds it, downloads its photos and reads and reviews
// them as before (PhotoFillScreen.jsx) — or, read ahead here while it waited
// (offline/readAhead.js), opens with its reading done. Every read session on this
// device — one opened from "To enter", one started inside a truckload, and one an older
// build left unfinished — is a set too, held by this device, so nothing waiting lives
// only here.
//
// One record per set this device still has work for (`v25.photoset.<key>`), written only
// here:
//
//   key          the set's own key, made by the device that started it (a read session's
//                id for a session that became a set)
//   server_id    the server's id, once the set is there
//   taking       the photo screen is still adding photos to it
//   held         this device holds it: a read session here (session_id) works on it
//   photos       [{ id, photo, order, added_at, photo_id, state, keep_file }]: each photo
//                and its trip — 'waiting' (not on the server yet), 'sent', 'gone' (the
//                file went, or the server would not keep it). A photo taken here and
//                sent is deleted from this device (keep_file false): the server has it,
//                and the device that enters it downloads it. A photo the server took out
//                of the set as a paper already entered is 'gone' too (why 'entered'), and
//                so is one that moved on to another set as a missing page of its SIV
//                (why 'moved', joinMissingPages), so the count below never includes it
//   closing      { how: 'entered'|'thrown', discard: [photo ids] } — a close not sent yet
//   told_count   the photo count the server was last told (photoCount below)
//   closed_elsewhere  the server refused a photo of this held set because another device
//                entered it or threw it away: nothing more of it is sent. The session here
//                is settled as before, by stillHeld → dropLostSession at its Confirm, or
//                by closing it
//
// The server is told how many photos the set has before any of them goes up, and again
// whenever that changes (migration 072): its photos not gone, and one more while the
// photo screen is still adding to it. Until that many are on the server, every other
// device lists the set as still arriving and does not open it; this device opens it as
// before.
//
// The record goes once nothing is left to send. Everything is sent by runPhotoSets: on
// every drain pass of the offline core (its 30 s loop and every return of the line) and
// whenever a screen asks. Without a connection the photos wait here, and "To enter"
// says so.

const recordKey = (key) => `${PHOTO_SET_PREFIX}${key}`;
const UPLOAD_TIMEOUT_MS = 60_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;
// Taking papers out deletes their photos' bytes on the server, one after another: given
// the app's usual 5 seconds, a larger one would be told "failed" here while the server
// went on and took the photos out.
const DROP_TIMEOUT_MS = 60_000;

/** How many photos the server is told the set has: one more while still being taken. */
export const photoCount = (rec) => rec.photos.filter((p) => p.state !== 'gone').length + (rec.taking ? 1 : 0);

// The sets the photo screen of this running app started. A set still marked as being
// taken that is not one of them was left by an app that was closed mid-photo: it is done.
const takenHere = new Set();

const listeners = new Set();
/** Called whenever a set's record changes. Returns an unsubscribe function. */
export function subscribePhotoSets(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const notify = () => { for (const fn of listeners) { try { fn(); } catch { /* the listener's own problem */ } } };

async function readPhotoBytes(photo) {
  const res = await fetch(photoSrc(photo));
  if (!res.ok) throw new Error('The photo file could not be read.');
  return res.blob();
}

const defaultIo = () => ({
  readBytes: readPhotoBytes,
  request: (...a) => api.request(...a),
  online: () => checkIsOnline(),
  savePhoto,
  removeFile: removePhoto,
});
let io = defaultIo();
/** Tests only: stand-ins for the photo files, the server and the line. */
export function __setPhotoSetIo(over) { io = over ? { ...io, ...over } : defaultIo(); }

const offlineError = (err) => !err?.status;

// ── Records ─────────────────────────────────────────────────────────────────

export async function loadRecord(key) {
  return key ? nativeStore.getJson(recordKey(key)) : null;
}

async function saveRecord(rec) {
  await nativeStore.setJson(recordKey(rec.key), { ...rec, at: new Date().toISOString() });
  notify();
}

async function dropRecord(rec, { files = true } = {}) {
  if (files) for (const p of rec.photos || []) if (!p.keep_file && p.state === 'waiting') await io.removeFile(p.photo?.path);
  await nativeStore.remove(recordKey(rec.key));
  notify();
}

export async function listRecords() {
  const out = [];
  for (const k of await nativeStore.keysWithPrefix(PHOTO_SET_PREFIX)) {
    const r = await nativeStore.getJson(k);
    if (r?.key) out.push(r);
  }
  return out;
}

/** This device's own key for holding a set (one per install, never a person). */
export async function deviceKey() {
  const held = await nativeStore.getString(PHOTO_SET_DEVICE_KEY);
  if (held) return held;
  const made = newId('dev');
  await nativeStore.setString(PHOTO_SET_DEVICE_KEY, made);
  return made;
}

/** The server last said its photos are kept for years (R2): no 14-day removal here. */
export async function photosKeptForYears() {
  return (await nativeStore.getJson(PHOTOS_KEPT_FOR_YEARS_KEY)) === true;
}

/** The set a read session works on: its own key, or the session's id for one that became a set. */
export const sessionSetKey = (session) => session?.set?.key || session?.id || null;

// ── Taking photos ("+ New SIV" → Camera or Gallery) ─────────────────────────

/** A new set, started by the photo screen. Nothing is kept until its first photo. */
export function newTakenSet({ byName = null } = {}) {
  const key = newId('set');
  takenHere.add(key);
  return {
    key, server_id: null, taken_at: new Date().toISOString(), by_name: byName,
    taking: true, held: false, session_id: null, photos: [], closing: null,
  };
}

/** Photos the bridge returned go into a set, each sent as soon as it can be. */
export async function addTakenPhotos(set, photos) {
  const held = (await loadRecord(set.key)) || set;
  const start = held.photos.length ? Math.max(...held.photos.map((p) => p.order)) + 1 : 1;
  const now = new Date().toISOString();
  const next = {
    ...held,
    photos: [...held.photos, ...photos.map((photo, i) => ({
      id: newId('ph'), photo, order: start + i, added_at: now, photo_id: null, state: 'waiting', keep_file: false,
    }))],
  };
  await saveRecord(next);
  runPhotoSets().catch(() => {});
  return next;
}

/** Take one photo back out of a set being taken: its file, and its copy on the server. */
export async function removeTakenPhoto(set, photoId) {
  const held = await loadRecord(set.key);
  if (!held) return set;
  const p = held.photos.find((x) => x.id === photoId);
  if (p) {
    await io.removeFile(p.photo?.path);
    if (p.photo_id) io.request(`/incoming/photos/${p.photo_id}`, { method: 'DELETE' }).catch(() => {});
  }
  const next = { ...held, photos: held.photos.filter((x) => x.id !== photoId) };
  if (!next.photos.length && !next.server_id) { await dropRecord(next); return { ...next, photos: [] }; }
  await saveRecord(next);
  return next;
}

/** The photo screen is closed: the set is done being added to, and goes on being sent. */
export async function finishTaking(set) {
  const held = await loadRecord(set.key);
  if (!held) return;
  // A set left with no photo: nothing to enter.
  if (!held.photos.length) {
    if (held.server_id) await saveRecord({ ...held, taking: false, closing: { how: 'thrown', discard: [] } });
    else await dropRecord(held);
  } else {
    await saveRecord({ ...held, taking: false });
  }
  takenHere.delete(set.key);
  runPhotoSets().catch(() => {});
}

// ── Sending ─────────────────────────────────────────────────────────────────

/**
 * Every read session on this device is a set held here: one an older build left
 * unfinished, one started inside a truckload, one opened from "To enter". Its photos
 * follow the session's pages: a page added is sent, a page removed before it was sent is
 * not.
 */
async function mirrorSessions() {
  const sessions = (await listSessions()).filter((s) => !s._done && (s.pages || []).length);
  const seconds = await loadSecondReadings().catch(() => new Map());
  const bySessionKey = new Set();
  for (const s of sessions) {
    const key = sessionSetKey(s);
    bySessionKey.add(key);
    const held = await loadRecord(key);
    if (held?.closing) continue;
    const rec = held || {
      key, server_id: s.set?.id || null, taken_at: s.created_at || new Date().toISOString(), by_name: null,
      taking: false, held: true, session_id: s.id, photos: [], closing: null,
    };
    const pages = s.pages.filter((p) => !p.removed_at && p.photo?.path);
    const known = new Map(rec.photos.map((p) => [p.id, p]));
    const photos = pages.map((pg, i) => {
      const had = known.get(pg.id);
      const photoId = had?.photo_id || pg.photo_id || seconds.get(pg.id)?.photo_id || null;
      return had ? { ...had, photo: pg.photo, keep_file: true, ...(photoId && had.state === 'waiting' ? { photo_id: photoId, state: 'sent' } : {}) }
        : {
          id: pg.id, photo: pg.photo, order: i + 1, added_at: pg.added_at || s.created_at || null,
          photo_id: photoId, state: photoId ? 'sent' : 'waiting', keep_file: true,
        };
    });
    // A page removed after it was sent stays listed as sent: its photo went with it.
    const sentGone = rec.photos.filter((p) => p.state !== 'waiting' && !pages.some((pg) => pg.id === p.id));
    const next = { ...rec, held: true, session_id: s.id, photos: [...photos, ...sentGone] };
    if (!held || JSON.stringify(next.photos) !== JSON.stringify(rec.photos) || held.session_id !== s.id) await saveRecord(next);
  }
  // A set held here whose session went without a close — its last photo removed, or
  // only the line about removed photos left: nothing in it is left to enter. Never while
  // its screen is still open: removing the last photo there and choosing others is one
  // go, and the set must stay open for it.
  for (const rec of await listRecords()) {
    if (rec.held && rec.session_id && !rec.closing && !bySessionKey.has(rec.key) && !openOnScreen.has(rec.session_id)) {
      await saveRecord({ ...rec, session_id: null, closing: { how: 'thrown', discard: [] } });
    }
  }
}

// The read sessions open on a screen of this device right now (PhotoFillScreen).
const openOnScreen = new Set();

/** A read session is open on screen: its set is not closed under it, even with no photo left. */
export function sessionOnScreen(id) {
  if (id) openOnScreen.add(id);
}

/** Its screen closed: a session left with no photo now closes its set as thrown away. */
export function sessionOffScreen(ids) {
  for (const id of ids) openOnScreen.delete(id);
  runPhotoSets().catch(() => {});
}

/**
 * A change made during a set's trip, written onto the record as it is stored now: the
 * photo screen may have added a photo to it while one was going up, and writing the copy
 * the trip started from would lose that photo. Null when the record went meanwhile.
 */
async function update(r, change) {
  const stored = await loadRecord(r.key);
  if (!stored) return null;
  const next = change(stored);
  await saveRecord(next);
  return next;
}
const photoState = (id, patch) => (rec) => ({ ...rec, photos: rec.photos.map((x) => (x.id === id ? { ...x, ...patch } : x)) });

/**
 * Tell the server how many photos the set has, when that changed since it was last told.
 * Answers the record, null when it went meanwhile, false when the line went down.
 * Refused: the set goes on as it is.
 */
async function tellCount(r) {
  const count = photoCount(r);
  if (r.told_count === count) return r;
  try {
    await io.request('/incoming/photo-sets', { method: 'POST', body: JSON.stringify({ client_key: r.key, taken_at: r.taken_at, photo_count: count }) });
  } catch (err) {
    return offlineError(err) ? false : r;
  }
  return update(r, (cur) => ({ ...cur, told_count: count }));
}

/** One set's trip. Answers false when the line went down (stop the pass). */
async function sendRecord(rec) {
  let r = rec;
  const sent = () => r.photos.filter((p) => p.state === 'sent').length;
  if (!r.server_id) {
    // Thrown away before it ever reached the server: nothing there to close.
    if (r.closing) { await dropRecord(r); return true; }
    if (!r.photos.length) return true;
    try {
      const body = { client_key: r.key, taken_at: r.taken_at, photo_count: photoCount(r) };
      if (r.held) body.hold_device = await deviceKey();
      const out = await io.request('/incoming/photo-sets', { method: 'POST', body: JSON.stringify(body) });
      r = await update(r, (cur) => ({ ...cur, server_id: out.set.id, told_count: body.photo_count }));
      if (!r) return true;
    } catch (err) {
      if (offlineError(err)) return false;
      return true; // an older server, or refused: tried again on the next pass
    }
  }
  // Closed on the server by another device: nothing to tell it and nothing to send. A
  // close this device queued since is still sent (answered 409, and the record goes).
  if (r.closed_elsewhere && !r.closing) return true;
  // The count goes before the photos, so a set is never complete with one still to come.
  if (!r.closing) {
    const told = await tellCount(r);
    if (told === false) return false;
    if (!told) return true;
    r = told;
  }
  for (const p of r.photos) {
    if (p.state !== 'waiting') continue;
    if (r.closing?.how === 'thrown' || r.closed_elsewhere) {
      if (!p.keep_file) await io.removeFile(p.photo?.path);
      r = { ...r, photos: r.photos.map((x) => (x.id === p.id ? { ...x, state: 'gone' } : x)) };
      continue;
    }
    let bytes;
    try {
      bytes = await io.readBytes(p.photo);
    } catch {
      r = await update(r, photoState(p.id, { state: 'gone' }));
      if (!r) return true;
      continue;
    }
    const q = new URLSearchParams({ kind: 'page', set_id: String(r.server_id), set_order: String(p.order) });
    try {
      const out = await io.request(`/incoming/photos?${q}`, {
        method: 'POST', body: bytes, headers: { 'Content-Type': bytes.type || 'image/jpeg' }, timeoutMs: UPLOAD_TIMEOUT_MS,
      });
      if (!p.keep_file) await io.removeFile(p.photo?.path);
      r = await update(r, photoState(p.id, { photo_id: out.id, state: 'sent' }));
      if (!r) return true;
    } catch (err) {
      if (offlineError(err)) return false;
      if (err.status === 409 && !r.held) { await dropRecord(r); return true; } // entered or thrown away elsewhere
      // Held here, but entered or thrown away on another device: its photos are never
      // taken again, so none is sent again. The record stays for the session's own end.
      if (err.status === 409) { await update(r, (cur) => ({ ...cur, closed_elsewhere: true })); return true; }
      if (err.status === 410 || err.status === 413) {
        r = await update(r, photoState(p.id, { state: 'gone', why: err.status === 413 ? 'too_large' : 'removed' }));
        if (!r) return true;
      }
      // Anything else: tried again on the next pass.
    }
  }
  if (!r.closing) {
    // A photo that went (unreadable, or refused) lowers the count; one added meanwhile raises it.
    const told = await tellCount(r);
    if (told === false) return false;
    if (!told) return true;
    r = told;
  }
  if (r.closing) {
    try {
      await io.request(`/incoming/photo-sets/${r.server_id}/close`, {
        method: 'POST',
        body: JSON.stringify({ device_key: await deviceKey(), how: r.closing.how, discard: r.closing.discard ?? undefined }),
      });
    } catch (err) {
      if (offlineError(err)) return false;
      if (![404, 409].includes(err.status)) return true; // tried again on the next pass
    }
    await dropRecord(r);
    return true;
  }
  const waiting = r.photos.some((p) => p.state === 'waiting');
  if (!waiting && !r.taking && !r.session_id && sent() + r.photos.filter((p) => p.state === 'gone').length === r.photos.length) {
    await dropRecord(r, { files: false });
  }
  return true;
}

let running = null;
let again = false;

/** Send every set's photos and closes, one at a time. Safe to call often. */
export function runPhotoSets() {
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
  // Left mid-photo by an app that was closed: its photos are all it will have.
  for (const rec of await listRecords()) {
    if (rec.taking && !takenHere.has(rec.key)) await saveRecord({ ...rec, taking: false });
  }
  await mirrorSessions();
  if (!io.online()) return;
  const recs = (await listRecords()).sort((a, b) => String(a.taken_at).localeCompare(String(b.taken_at)));
  for (const rec of recs) {
    if (!(await sendRecord(rec))) return;
  }
}

// ── The list ────────────────────────────────────────────────────────────────

const uploading = (rec) => {
  if (rec.closed_elsewhere) return null;
  const total = rec.photos.filter((p) => p.state !== 'gone').length;
  const sent = rec.photos.filter((p) => p.state === 'sent').length;
  return sent < total ? { sent, total } : null;
};

/** A set read ahead here is finished and still holds exactly the set's photos. */
const readAheadReady = (ahead, photos) => {
  if (!ahead?.ready) return false;
  const mine = new Set(ahead.pages.map((pg) => pg.photo_id));
  return mine.size === photos.length && photos.every((p) => mine.has(p.id));
};

/**
 * "To enter": every set still to enter, the newest taken first — the server's list (or
 * the copy held from it, offline) with this device's own sets not on it yet. Each:
 *   { key, id, taken_at, by, holder, here, photos: [{ id?, photo? }], removed, uploading, arriving,
 *     readAhead, enteredRemoved }
 * `here`: this device holds it. `photos`: on the server by id; still only here by file.
 * `arriving`: another device is still sending its photos; it does not open here yet.
 * `readAhead`: read here while it waited, nothing left to wait for on opening it.
 * `enteredRemoved`: papers taken out of it as SIVs already entered (migration 075).
 * @returns {Promise<{ sets, keptForYears, fromCache, cachedAt }>}
 */
export async function loadToEnter() {
  await mirrorSessions().catch(() => {});
  let error = null; // the server's list failed and no copy of it is held
  const [held, recs, dev, ahead] = await Promise.all([
    loadWithCache(PHOTO_SETS_CACHE, () => api.get('/incoming/photo-sets')).catch((err) => { error = err; return null; }),
    listRecords(),
    deviceKey(),
    listPrepared().catch(() => []),
  ]);
  const aheadBy = new Map(ahead.map((a) => [a.set.key, a]));
  const data = held?.data || null;
  if (data && typeof data.kept_for_years === 'boolean' && !held.fromCache) {
    await nativeStore.setJson(PHOTOS_KEPT_FOR_YEARS_KEY, data.kept_for_years);
  }
  const byKey = new Map(recs.map((r) => [r.key, r]));
  const sets = [];
  const seen = new Set();
  for (const s of data?.sets || []) {
    const rec = byKey.get(s.client_key);
    seen.add(s.client_key);
    if (rec?.closing) continue;
    const kept = (s.photos || []).filter((p) => !p.removed_at);
    const localOnly = rec ? rec.photos.filter((p) => p.state === 'waiting') : [];
    sets.push({
      key: s.client_key, id: s.id, taken_at: s.taken_at, by: s.created_by_name || null,
      holder: s.holder, here: Boolean(s.holder && s.holder.device === dev) || Boolean(rec?.held),
      photos: [...kept.map((p) => ({ id: p.id })), ...localOnly.map((p) => ({ photo: p.photo }))],
      removed: (s.photos || []).length - kept.length,
      uploading: rec ? uploading(rec) : null,
      // The device sending them opens it as before; nothing of it is only here.
      arriving: Boolean(s.arriving) && !rec,
      // Read ahead here while it waited, every page and second reading in, and still
      // exactly these photos (offline/readAhead.js): it opens with nothing to wait for.
      readAhead: readAheadReady(aheadBy.get(s.client_key), kept),
      enteredRemoved: s.entered_removed || 0,
    });
  }
  for (const rec of recs) {
    if (seen.has(rec.key) || rec.closing || !rec.photos.length) continue;
    // Closed on the server since (entered or thrown away elsewhere), and nothing left here to send.
    if (rec.server_id && data && !held.fromCache && !uploading(rec) && !rec.held) continue;
    sets.push({
      key: rec.key, id: rec.server_id, taken_at: rec.taken_at, by: rec.by_name || null,
      holder: null, here: Boolean(rec.held),
      photos: rec.photos.filter((p) => p.state !== 'gone').map((p) => (p.state === 'sent' && !p.keep_file ? { id: p.photo_id } : { photo: p.photo })),
      removed: 0, uploading: uploading(rec), arriving: false, readAhead: false, enteredRemoved: 0,
    });
  }
  sets.sort((a, b) => String(b.taken_at || '').localeCompare(String(a.taken_at || '')));
  return {
    sets,
    keptForYears: typeof data?.kept_for_years === 'boolean' ? data.kept_for_years : await photosKeptForYears(),
    fromCache: Boolean(held?.fromCache),
    cachedAt: held?.cachedAt || null,
    error,
  };
}

// ── Opening, confirming, closing ────────────────────────────────────────────

/** The read session on this device working on a set, or null. */
export async function findSession(key) {
  return (await listSessions()).find((s) => !s._done && sessionSetKey(s) === key) || null;
}

function blobToBase64(blob) {
  return blob.arrayBuffer().then((buf) => {
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  });
}

/** One of the set's photos, from the server into this app's own storage. */
export async function downloadSetPhoto(photoId) {
  return download(photoId);
}
async function download(photoId) {
  const blob = await io.request(`/incoming/photos/${photoId}`, { binary: true, timeoutMs: DOWNLOAD_TIMEOUT_MS });
  if (!(blob instanceof Blob)) throw new Error('The photo did not arrive.');
  return io.savePhoto(await blobToBase64(blob));
}

/** Photos the server has for a set and the session does not: downloaded, as new pages. */
async function addMissing(session, serverSet) {
  const have = new Set(session.pages.map((p) => p.photo_id).filter(Boolean));
  const missing = (serverSet.photos || []).filter((p) => !p.removed_at && !have.has(p.id));
  if (!missing.length) return session;
  const got = [];
  for (const p of missing) {
    try { got.push({ photo: await download(p.id), photo_id: p.id, added_at: p.added_at }); } catch { /* the next open tries again */ }
  }
  if (!got.length) return session;
  const added = addPhotos({ ...session, pages: [] }, got.map((g) => g.photo), 'set').pages
    .map((pg, i) => ({ ...pg, photo_id: got[i].photo_id, added_at: got[i].added_at || pg.added_at }));
  return saveSession({ ...session, pages: [...session.pages, ...added] });
}

/**
 * Open a set here. A set this device already holds opens its own session (with any
 * photo that arrived since); any other needs a connection: this device holds it from
 * now on, and its photos are downloaded into a new read session.
 * @param {object} set          a set from loadToEnter
 * @param {boolean} [takeOver]  take it from the device holding it
 * A set another device is still sending (`arriving`) does not open here until its photos
 * are all in.
 * @returns {Promise<{ sessionId } | { offline: true } | { held: holder } | { closed: true } | { arriving: true } | { failed: true }>}
 */
export async function openSet(set, { takeOver = false } = {}) {
  const dev = await deviceKey();
  const mine = await findSession(set.key);
  if (mine) {
    if (set.id && io.online()) {
      try {
        const out = await io.request(`/incoming/photo-sets/${set.id}/hold`, { method: 'POST', body: JSON.stringify({ device_key: dev, take_over: takeOver }) });
        await addMissing(mine, out.set);
      } catch { /* opened as held: the photos that arrived since come on the next open */ }
    }
    return { sessionId: mine.id };
  }
  const rec = await loadRecord(set.key);
  // Photos this device took and has not sent yet: nobody else can see them, so they open
  // here at once, as a set this device holds.
  if (rec && !rec.server_id) {
    const photos = rec.photos.filter((p) => p.state === 'waiting');
    if (!photos.length) return { failed: true };
    const base = { ...newSession(null), set: { key: rec.key, id: null }, created_at: rec.taken_at };
    const pages = addPhotos(base, photos.map((p) => p.photo), 'set').pages.map((pg, i) => ({ ...pg, id: photos[i].id, added_at: photos[i].added_at || pg.added_at }));
    const session = await saveSession({ ...base, pages });
    await saveRecord({ ...rec, held: true, taking: false, session_id: session.id, photos: rec.photos.map((p) => ({ ...p, keep_file: true })) });
    runPhotoSets().catch(() => {});
    return { sessionId: session.id };
  }
  if (!set.id) return { failed: true };
  if (set.arriving && !rec) return { arriving: true };
  if (!io.online()) return { offline: true };
  let serverSet;
  try {
    const out = await io.request(`/incoming/photo-sets/${set.id}/hold`, { method: 'POST', body: JSON.stringify({ device_key: dev, take_over: takeOver }) });
    serverSet = out.set;
  } catch (err) {
    if (offlineError(err)) return { offline: true };
    if (err.status === 409 && err.data?.code === 'held') return { held: err.data.holder || {} };
    if (err.status === 409 || err.status === 404) return { closed: true };
    return { failed: true };
  }
  // Photos this device took that are still waiting to go up come from their files.
  const local = rec ? rec.photos.filter((p) => p.state === 'waiting') : [];
  // Read ahead here while it waited (offline/readAhead.js): that reading becomes the
  // session, and only a photo it does not have yet is downloaded.
  const ahead = await takePrepared(set.key);
  if (ahead) {
    // Released only when it did not become the session. Once it has, the set stays taken:
    // a read-ahead pass still working on it would otherwise keep its copy again, beside
    // the session, and that copy's end would delete photo files the session uses.
    let out = null;
    try {
      out = await adoptPrepared(ahead, set, serverSet, local);
    } finally {
      if (!out) releasePrepared(set.key);
    }
    if (out) return out;
  }
  const got = [];
  for (const p of (serverSet.photos || []).filter((x) => !x.removed_at)) {
    try {
      got.push({ photo: await download(p.id), photo_id: p.id, added_at: p.added_at });
    } catch {
      for (const g of got) await io.removeFile(g.photo?.path);
      return { failed: true };
    }
  }
  const base = { ...newSession(null), set: { key: set.key, id: set.id }, created_at: serverSet.taken_at || new Date().toISOString() };
  const all = [...got, ...local.map((p) => ({ photo: p.photo, photo_id: null, added_at: p.added_at, id: p.id }))];
  const pages = addPhotos(base, all.map((g) => g.photo), 'set').pages
    .map((pg, i) => ({ ...pg, ...(all[i].id ? { id: all[i].id } : {}), photo_id: all[i].photo_id, added_at: all[i].added_at || pg.added_at }));
  const session = await saveSession({ ...base, pages });
  await saveRecord({
    key: set.key, server_id: set.id, taken_at: serverSet.taken_at, by_name: null, taking: false, held: true,
    session_id: session.id, closing: null,
    photos: pages.map((pg, i) => ({
      id: pg.id, photo: pg.photo, order: i + 1, added_at: pg.added_at, photo_id: pg.photo_id || null,
      state: pg.photo_id ? 'sent' : 'waiting', keep_file: true,
    })),
  });
  runPhotoSets().catch(() => {});
  return { sessionId: session.id };
}

/**
 * A set read ahead here becomes the read session of the set just opened: its pages keep
 * their ids, so their second readings (keyed by page) carry over, and their files stay.
 * A page whose photo left the set goes; a photo of the set it does not have yet is
 * downloaded, to be read on the screen as before. Answers { sessionId }, or null when a
 * download did not work (the set read ahead stays as it was, and opens the old way).
 */
async function adoptPrepared(ahead, set, serverSet, local) {
  const photos = (serverSet.photos || []).filter((x) => !x.removed_at);
  const want = new Map(photos.map((p, i) => [p.id, i]));
  const keep = ahead.pages.filter((pg) => want.has(pg.photo_id));
  const have = new Set(keep.map((pg) => pg.photo_id));
  const got = [];
  for (const p of photos.filter((x) => !have.has(x.id))) {
    try {
      got.push({ photo: await download(p.id), photo_id: p.id, added_at: p.added_at });
    } catch {
      for (const g of got) await io.removeFile(g.photo?.path);
      return null;
    }
  }
  for (const pg of ahead.pages.filter((x) => !want.has(x.photo_id))) await io.removeFile(pg.photo?.path);
  const added = addPhotos({ ...ahead, pages: [] }, [...got.map((g) => g.photo), ...local.map((p) => p.photo)], 'set').pages
    .map((pg, i) => (i < got.length
      ? { ...pg, photo_id: got[i].photo_id, added_at: got[i].added_at || pg.added_at }
      : { ...pg, id: local[i - got.length].id, photo_id: null, added_at: local[i - got.length].added_at || pg.added_at }));
  const order = (pg) => (want.has(pg.photo_id) ? want.get(pg.photo_id) : photos.length);
  const pages = [...keep, ...added].sort((a, b) => order(a) - order(b));
  const { ready: _r, updated_at: _u, enteredKept: _k, ...rest } = ahead;
  // The session first, then the copy read ahead goes: the second readings never find the
  // pages in neither (they would let a photo go that is still being read).
  const session = await saveSession({ ...rest, set: { key: set.key, id: set.id }, created_at: serverSet.taken_at || ahead.created_at, pages });
  await removePrepared(set.key);
  await saveRecord({
    key: set.key, server_id: set.id, taken_at: serverSet.taken_at, by_name: null, taking: false, held: true,
    session_id: session.id, closing: null,
    photos: pages.map((pg, i) => ({
      id: pg.id, photo: pg.photo, order: i + 1, added_at: pg.added_at, photo_id: pg.photo_id || null,
      state: pg.photo_id ? 'sent' : 'waiting', keep_file: true,
    })),
  });
  runPhotoSets().catch(() => {});
  return { sessionId: session.id };
}

/** This device is still taking photos for the set, or has one of its photos still to send. */
async function stillSending(key) {
  await mirrorSessions().catch(() => {});
  const rec = await loadRecord(key);
  return Boolean(rec && (rec.taking || rec.photos.some((p) => p.state === 'waiting')));
}

/**
 * Photos the server took out of a set as already entered: this device's record of the set
 * stops counting them, as the server's own photo count already has. Left counted, the next
 * count this device says (a photo added, or its first after opening the set) would be that
 * many too high, and every other device would list the set as still arriving for good.
 */
async function stopCounting(key, photoIds, why = 'entered') {
  const gone = new Set(photoIds);
  const takenOut = (p) => p.state !== 'gone' && gone.has(p.photo_id);
  const rec = await loadRecord(key);
  if (!rec || !rec.photos.some(takenOut)) return;
  await update(rec, (cur) => ({ ...cur, photos: cur.photos.map((p) => (takenOut(p) ? { ...p, state: 'gone', why } : p)) }));
  runPhotoSets().catch(() => {});
}

/**
 * Ask the server to take out of a set the papers found to be SIVs already entered,
 * nothing in doubt (photo/enteredDuplicates.js cleanDuplicates; the server checks each
 * again, lib/photoSets.js dropEntered). Needs a connection; refused or unanswered, the
 * papers simply stay in the review.
 *
 * Never asked while this device still has a photo of the set to send (`sending`): the
 * server takes nothing out of a set whose photos are not all in, and a set emptied before
 * its last photo arrived would close without it.
 * @param {{ key, id }} set
 * @param {Array<{ photoIds, figures }>} found
 * @returns {Promise<{ removed: number[], count: number, closed: boolean, kept: number[][], sending?: true } | null>}
 *   `kept`: the photos of each paper the server looked at and kept (asked again, it would
 *   only keep it again)
 */
export async function dropEnteredPapers(set, found, device = null) {
  if (!set?.id || !found.length || !io.online()) return null;
  if (await stillSending(set.key)) return { removed: [], count: 0, closed: false, kept: [], sending: true };
  try {
    const out = await io.request(`/incoming/photo-sets/${set.id}/drop-entered`, {
      method: 'POST',
      body: JSON.stringify({
        device_key: device || await deviceKey(),
        papers: found.map((f) => ({ photo_ids: f.photoIds, figures: f.figures })),
      }),
      timeoutMs: DROP_TIMEOUT_MS,
    });
    const removed = Array.isArray(out?.removed) ? out.removed : [];
    const answers = Array.isArray(out?.papers) ? out.papers : [];
    const closed = Boolean(out?.closed);
    if (removed.length && !closed) await stopCounting(set.key, removed).catch(() => {});
    return {
      removed,
      count: answers.filter((p) => p.removed).length,
      closed,
      // The server answers the papers in the order asked.
      kept: found.filter((_, i) => answers[i] && !answers[i].removed).map((f) => f.photoIds),
    };
  } catch {
    return null;
  }
}

const JOIN_TIMEOUT_MS = 15_000;

/**
 * A page moved out of a set this device has a read session for (it held that set too):
 * the page leaves that session, its file here with it, and the set's record stops
 * counting it — the server's count already has. Its photo is not thrown away: it went
 * on to the set asking. A session left with no page goes; its set closes by itself.
 * Looked for in every session here but the asking set's own, so it holds whichever set
 * the photo came from.
 */
async function pageLeftSet(photoId, askingKey) {
  for (const s of await listSessions()) {
    if (s._done || sessionSetKey(s) === askingKey) continue;
    const pages = (s.pages || []).filter((pg) => pg.photo_id === photoId);
    if (!pages.length) continue;
    for (const pg of pages) await io.removeFile(pg.photo?.path);
    await forgetSecondReadings(pages.map((pg) => pg.id)).catch(() => {});
    const gone = new Set(pages.map((pg) => pg.id));
    const left = (s.pages || []).filter((pg) => !gone.has(pg.id));
    if (left.length) await saveSession({ ...s, pages: left, papers: (s.papers || []).filter((p) => p.entered || !p.pageIds?.some((id) => gone.has(id))) });
    else await removeSession(s.id);
    await stopCounting(sessionSetKey(s), [photoId], 'moved');
  }
}

/**
 * The pages this set's SIVs lack that wait in another set in "To enter" (one SIV
 * photographed in two goes): the server moves each into this set (lib/photoSets.js
 * joinPages) and each is downloaded here, as a page to read. Needs a connection.
 *
 * Asked and not answered (the line dropped, or no answer in time), the server may still
 * have moved a page: the set as the server has it now is read back (its hold), and any
 * photo in it this session does not have is taken in the same way, so this device never
 * goes on counting a page that left another of its sets.
 * @param {object} session  the read session of the set
 * @param {Array} wants     pageJoin.js missingPageWants
 * @returns {Promise<{ joined: Array<{ page, move }>, moved: number, unread: number } | null>} null: no answer
 */
export async function joinMissingPages(session, wants, device = null) {
  const key = sessionSetKey(session);
  const rec = await loadRecord(key);
  const id = rec?.server_id || session?.set?.id;
  if (!id || !wants.length || !io.online()) return null;
  const dev = device || await deviceKey();
  let moved;
  let unread = 0;
  let answered = true;
  try {
    const out = await io.request(`/incoming/photo-sets/${id}/join-pages`, {
      method: 'POST',
      body: JSON.stringify({ device_key: dev, wants: wants.map((w) => ({ delivery_nos: w.delivery_nos, missing: w.missing, of: w.of })) }),
      timeoutMs: JOIN_TIMEOUT_MS,
    });
    moved = Array.isArray(out?.moved) ? out.moved : [];
    unread = Array.isArray(out?.unread) ? out.unread.length : 0;
  } catch (err) {
    if (!offlineError(err)) return null; // refused: nothing moved
    answered = false;
    try {
      const out = await io.request(`/incoming/photo-sets/${id}/hold`, { method: 'POST', body: JSON.stringify({ device_key: dev }) });
      // Every photo this set already has here: a page's own, or one sent from here (its
      // record, its second reading) — a photo just taken here is never taken in twice.
      const now = await loadRecord(key);
      const have = new Set([...await photoIdsOf(session.pages), ...(now?.photos || []).map((p) => p.photo_id)].filter(Boolean));
      moved = (out?.set?.photos || []).filter((p) => !p.removed_at && !have.has(p.id))
        .map((p) => ({ photo_id: p.id, page: null, from: null }));
    } catch {
      return null;
    }
  }
  const joined = [];
  for (const m of moved) {
    await pageLeftSet(m.photo_id, key).catch(() => {});
    let photo;
    try { photo = await download(m.photo_id); } catch { continue; } // the next open brings it (addMissing)
    const [page] = addPhotos({ ...newSession(null), pages: [] }, [photo], 'set').pages;
    joined.push({ page: { ...page, photo_id: m.photo_id }, move: m });
  }
  if (moved.length) runPhotoSets().catch(() => {});
  if (!answered && !joined.length) return null;
  return { joined, moved: moved.length, unread };
}

/**
 * Before Confirm: this device still holds the set. Asked only with a connection — offline
 * the device goes on with what it holds.
 * @returns {Promise<{ ok: true } | { lost: holder } | { closed: true }>}
 */
export async function stillHeld(session) {
  const rec = await loadRecord(sessionSetKey(session));
  const id = rec?.server_id || session?.set?.id;
  if (!id || !io.online()) return { ok: true };
  try {
    await io.request(`/incoming/photo-sets/${id}/hold`, { method: 'POST', body: JSON.stringify({ device_key: await deviceKey() }) });
    return { ok: true };
  } catch (err) {
    if (err?.status === 409 && err.data?.code === 'held') return { lost: err.data.holder || {} };
    if (err?.status === 409 || err?.status === 404) return { closed: true };
    return { ok: true };
  }
}

/** The server's ids of these pages' photos. */
async function photoIdsOf(pages) {
  const seconds = await loadSecondReadings().catch(() => new Map());
  return [...new Set(pages.map((pg) => pg.photo_id || seconds.get(pg.id)?.photo_id).filter(Boolean))];
}

/**
 * Close a read session's set — after its last Confirm, by Finish, or thrown away. The
 * SIVs it entered stay, with the photos kept with them (and with a kept load manifest);
 * every other photo goes, here and on the server. The close is kept until the server has
 * it, so no connection loses nothing.
 * @param {object} session
 * @param {'entered'|'thrown'} how
 */
export async function closeSessionSet(session, how) {
  const dropped = pagesToDiscard(session);
  const droppedIds = new Set(dropped.map((pg) => pg.id));
  const discard = await photoIdsOf(dropped);
  // The close first, so a pass running meanwhile never finds the session gone without it.
  const key = sessionSetKey(session);
  const rec = (await loadRecord(key)) || {
    key, server_id: session.set?.id || null, taken_at: session.created_at, by_name: null, taking: false,
    held: true, session_id: null, photos: [], closing: null,
  };
  await saveRecord({ ...rec, session_id: null, closing: { how, discard } });
  for (const pg of dropped) await io.removeFile(pg.photo?.path);
  await removeSession(session.id);
  await discardServerPhotos([...droppedIds], session.pages.map((pg) => pg.id).filter((id) => !droppedIds.has(id)), session.pages)
    .catch(() => {});
  // A load manifest page whose reading is not asked for yet keeps its record, on its
  // own, until it is: the line on its truckload rests on it.
  await settleSecondReadings(session).catch(() => {});
  runSecondReadings().catch(() => {});
  runPhotoSets().catch(() => {});
}

/**
 * Throw a set away from "To enter": one this device reads goes as its session would
 * (closeSessionSet); one only here goes with its files; any other, with every photo of
 * it that no SIV holds, on the server.
 */
export async function throwAwaySet(set) {
  await dropAhead(set.key);
  const session = await findSession(set.key);
  if (session) { await closeSessionSet(session, 'thrown'); return; }
  const rec = await loadRecord(set.key);
  if (rec && !rec.server_id) { await dropRecord(rec); return; }
  await saveRecord({
    ...(rec || { key: set.key, taken_at: set.taken_at, by_name: null, taking: false, held: false, session_id: null, photos: [] }),
    server_id: set.id, taking: false, closing: { how: 'thrown', discard: null },
  });
  runPhotoSets().catch(() => {});
}

/** A set read ahead here that is thrown away: its copy goes, files and all. */
async function dropAhead(key) {
  const ahead = await loadPrepared(key).catch(() => null);
  if (!ahead) return;
  for (const pg of ahead.pages || []) await io.removeFile(pg.photo?.path);
  await forgetSecondReadings((ahead.pages || []).map((pg) => pg.id)).catch(() => {});
  await removePrepared(key);
}

/** A session this device can no longer confirm (taken over, or closed elsewhere): it goes, files and all. */
export async function dropLostSession(session) {
  for (const pg of session.pages || []) await io.removeFile(pg.photo?.path);
  await removeSession(session.id);
  const rec = await loadRecord(sessionSetKey(session));
  if (rec) await dropRecord(rec, { files: false });
}

/** Tests only. */
export const __loadSession = loadSession;
