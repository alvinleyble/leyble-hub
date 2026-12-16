import { checkIsOnline } from './status.js';
import { api } from '../api/client.js';
import { newId } from './paperPhotos.js';
import { forgetSecondReadings, loadSeconds, runSecondReadings } from './secondReadings.js';
import {
  deviceKey, downloadSetPhoto, dropEnteredPapers, findSession, listRecords,
} from './photoSets.js';
import { isTaken, listPrepared, loadPrepared, removePrepared, savePrepared } from './readAheadStore.js';
import { loadWithCache, TRUCKLOADS_CACHE } from './backOfficeCache.js';
import { mergeTruckloads, queuedPapers } from './truckloads.js';
import { loadPartnerKonnectCheck } from './partnerKonnectCheck.js';
import { loadArticleMatches } from './articleMatches.js';
import { newSession, readWaiting, rebuild, reviewState } from '../pages/incoming/photo/photoSession.js';
import { readPhoto, readerAvailable, removePhoto } from '../pages/incoming/photo/textReader.js';
import { cleanDuplicates } from '../pages/incoming/photo/enteredDuplicates.js';
import { makeFindDuplicate } from '../pages/incoming/findDuplicate.js';

// "To enter" read while it waits: a set's pages are read on this device as soon as its
// photos are all in, before anyone opens it, so opening it shows the reading and the
// review at once (ADR 0026 decision 9).
//
// Opening a set used to do everything then, in turn, while the person waited: download
// each photo, read each on the tablet (ML Kit), then ask the server for each SIV page's
// second reading — the slow part, one page at a time. Each of those now happens here, in
// the background, on every pass of the offline core (its 30 s loop and every return of the
// line) and whenever "To enter" is shown:
//
//   1. the set's photos are downloaded into a set read ahead (readAheadStore.js) — held by
//      nobody: no hold is sent, so any device can still open it
//   2. each page is read on the tablet, as the screen would (photoSession.js readWaiting)
//   3. each read page's second reading is asked for (secondReadings.js sends a set read
//      ahead like any read session); the server reads a page once, however many devices
//      ask, and answers again from what it kept
//   4. once read, a paper that is an SIV already entered, nothing in doubt, is taken out
//      of the set without asking (photo/enteredDuplicates.js; the server checks it again,
//      lib/photoSets.js dropEntered); a set left with nothing leaves "To enter"
//
// Opening the set here then takes the set read ahead as its read session
// (photoSets.js openSet): nothing left to download, read or wait for.
//
// What is never read ahead: a set still arriving (another device is still sending its
// photos), a set held by a device (the one entering it reads it itself), a set this
// device is still sending or holds itself, and anything without a connection or without
// the tablet's reader (a browser). Such a set reads on open, as before. The second
// reader's monthly limit holds as it always has: a page past it stops, and the set reads
// on open with the reading stopped, exactly as it would have.

const defaultIo = () => ({
  online: () => checkIsOnline(),
  readerAvailable: () => readerAvailable(),
  listSets: () => api.request('/incoming/photo-sets'),
  read: (path) => readPhoto(path),
  removeFile: (path) => removePhoto(path),
  context: () => enteringContext(),
  secondReadings: () => runSecondReadings(),
});
let io = defaultIo();
/** Tests only: stand-ins for the line, the reader, the server's list and the review's context. */
export function __setReadAheadIo(over) { io = over ? { ...io, ...over } : defaultIo(); }

class Taken extends Error {}

/** The truckloads (with the papers waiting to sync) and the AR, as "To enter" has them. */
async function enteringContext() {
  const [held, queued, ar, known] = await Promise.all([
    loadWithCache(TRUCKLOADS_CACHE, () => api.get('/incoming/truckloads'), { dateField: 'received_at' }).catch(() => null),
    queuedPapers().catch(() => ({ sivs: [], manifests: [] })),
    loadPartnerKonnectCheck().catch(() => null),
    loadArticleMatches().catch(() => new Map()),
  ]);
  const all = mergeTruckloads(Array.isArray(held?.data) ? held.data : [], queued);
  return { truckloads: all, findDuplicate: makeFindDuplicate(all)(null), arCheck: ar?.data || null, known };
}

const livePhotos = (s) => (s.photos || []).filter((p) => !p.removed_at);

/**
 * Can this device read the set ahead now? Not while another device is still sending it,
 * while a device holds it, or while this device is still sending or holds it itself.
 */
export function readableAhead(s, { record = null, session = null } = {}) {
  if (!s || s.closed_at || s.arriving || s.holder || session) return false;
  if (record && (record.taking || record.held || record.closing || (record.photos || []).some((p) => p.state === 'waiting'))) return false;
  return livePhotos(s).length > 0;
}

/**
 * The set read ahead, with the set's photos as the server has them now: a page whose photo
 * left the set goes (its file too), a photo not here yet is downloaded as a page to read.
 * Answers the record, or null when a download did not work (tried on the next pass).
 */
async function withPhotos(s, held) {
  const photos = livePhotos(s);
  const want = new Map(photos.map((p, i) => [p.id, i]));
  let cur = held || {
    ...newSession(null), set: { key: s.client_key, id: s.id }, created_at: s.taken_at || new Date().toISOString(),
  };
  const gone = cur.pages.filter((pg) => !want.has(pg.photo_id));
  let changed = !held;
  if (gone.length) {
    for (const pg of gone) await io.removeFile(pg.photo?.path);
    await forgetSecondReadings(gone.map((pg) => pg.id));
    cur = { ...cur, pages: cur.pages.filter((pg) => want.has(pg.photo_id)) };
    changed = true;
  }
  const have = new Set(cur.pages.map((pg) => pg.photo_id));
  for (const p of photos) {
    if (have.has(p.id)) continue;
    let photo;
    try { photo = await downloadSetPhoto(p.id); } catch { photo = null; }
    if (!photo) {
      if (changed && !(await savePrepared(rebuild(cur)))) throw new Taken();
      return null;
    }
    cur = {
      ...cur,
      pages: [...cur.pages, {
        id: newId('pg'), source: 'set', photo, state: 'waiting', refusal: null, photo_id: p.id, added_at: p.added_at || new Date().toISOString(),
      }],
    };
    changed = true;
    // Kept after every photo, so a pass cut off keeps what it downloaded.
    if (!(await savePrepared(cur))) { await io.removeFile(photo.path); throw new Taken(); }
  }
  if (changed) {
    cur = rebuild({ ...cur, pages: [...cur.pages].sort((a, b) => want.get(a.photo_id) - want.get(b.photo_id)), ready: false });
    if (!(await savePrepared(cur))) throw new Taken();
  }
  return cur;
}

/** Every page read on the tablet, one at a time, as the screen reads them. */
async function readPages(start, seconds) {
  let cur = start;
  await readWaiting({
    get: () => cur,
    update: async (fn) => {
      const next = fn(cur);
      if (!(await savePrepared(next))) throw new Taken();
      cur = next;
      return cur;
    },
  }, { read: io.read, seconds: () => seconds });
  return cur;
}

/** Every SIV page's second reading is in (or the reader is off), and nothing is still being read. */
export function readAll(session, { records, serverOff }) {
  if (!session?.pages?.length) return false;
  if (session.pages.some((p) => p.state === 'waiting' || p.state === 'reading')) return false;
  return session.pages.filter((p) => p.state === 'read' && p.kind === 'siv').every((p) => {
    const r = records.get(p.id);
    return r ? (r.state === 'done' || r.state === 'off') : serverOff;
  });
}

/** A paper by its photos, as the record of a set read ahead remembers one the server kept. */
const paperKey = (photoIds) => [...photoIds].sort((a, b) => a - b).join(',');

/**
 * Take out of a set read ahead the papers that are SIVs already entered, nothing in doubt.
 * A paper the server looked at and kept (a figure differs from the SIV entered, say) is
 * remembered with the record (`enteredKept`, by its photos) and not asked about again:
 * this runs on every pass, on every device, and the server would only keep it again.
 * Answers the record (null when the set closed for it).
 */
async function dropEntered(cur, seconds, ctx) {
  const state = reviewState(cur, { truckloads: ctx.truckloads, findDuplicate: ctx.findDuplicate, arCheck: ctx.arCheck });
  const kept = new Set(cur.enteredKept || []);
  const found = cleanDuplicates(cur, state, { findDuplicate: ctx.findDuplicate, records: seconds.records })
    .filter((f) => !kept.has(paperKey(f.photoIds)));
  if (!found.length) return cur;
  const out = await dropEnteredPapers(cur.set, found, await deviceKey());
  if (!out) return cur;
  const held = out.kept.length ? { ...cur, enteredKept: [...kept, ...out.kept.map(paperKey)] } : cur;
  if (!out.removed.length) return held;
  if (out.closed) { await dropPrepared(cur); return null; }
  const gone = new Set(out.removed);
  const pages = cur.pages.filter((pg) => gone.has(pg.photo_id));
  for (const pg of pages) await io.removeFile(pg.photo?.path);
  await forgetSecondReadings(pages.map((pg) => pg.id));
  const next = rebuild({
    ...held, pages: cur.pages.filter((pg) => !gone.has(pg.photo_id)),
    enteredRemoved: (cur.enteredRemoved || 0) + out.count,
  }, seconds);
  if (!(await savePrepared(next))) throw new Taken();
  return next;
}

/** A set read ahead that has no use any more (closed, or opened elsewhere and entered): it goes, files and all. */
async function dropPrepared(rec) {
  if (isTaken(rec.set.key)) return;
  for (const pg of rec.pages || []) await io.removeFile(pg.photo?.path);
  await forgetSecondReadings((rec.pages || []).map((pg) => pg.id));
  await removePrepared(rec.set.key);
}

/**
 * One set's turn: photos, the tablet's reading, the second readings, the papers already entered.
 * `context`: the truckloads and the AR, asked for once in a pass and the same for every set.
 */
async function readOne(s, context) {
  let cur = await withPhotos(s, await loadPrepared(s.client_key));
  if (!cur) return;
  let seconds = await loadSeconds();
  let ctx = null;
  if (cur.pages.some((p) => p.state === 'waiting')) {
    ctx = await context();
    cur = await readPages(cur, { ...seconds, known: ctx.known });
  }
  // The second readings of what was just read (and of anything still waiting from before).
  await io.secondReadings();
  seconds = await loadSeconds();
  const stored = await loadPrepared(s.client_key);
  if (!stored || isTaken(s.client_key) || !io.online()) return;
  ctx = ctx || await context();
  cur = rebuild(stored, { ...seconds, known: ctx.known });
  // A set whose photo count was never said (an older app) is read ahead, but nothing is
  // asked to be taken out of it: the server cannot know its photos are all in, and refuses.
  if (s.photo_count != null) cur = await dropEntered(cur, seconds, ctx);
  if (!cur) return;
  const next = { ...cur, ready: readAll(cur, seconds) };
  // Kept only when something changed: every save tells "To enter", which looks again.
  if (JSON.stringify({ ...next, updated_at: null }) !== JSON.stringify({ ...stored, updated_at: null })) {
    if (!(await savePrepared(next))) throw new Taken();
  }
}

async function onePass() {
  if (!io.online() || !io.readerAvailable()) return;
  let list;
  try { list = await io.listSets(); } catch { return; }
  const sets = Array.isArray(list?.sets) ? list.sets : [];
  const open = new Map(sets.map((s) => [s.client_key, s]));
  // A set no longer waiting (entered or thrown away anywhere): its copy here goes.
  for (const rec of await listPrepared()) if (!open.has(rec.set.key)) await dropPrepared(rec);
  const records = new Map((await listRecords()).map((r) => [r.key, r]));
  const oldestFirst = [...sets].sort((a, b) => String(a.taken_at || '').localeCompare(String(b.taken_at || '')));
  // The truckloads and the AR: asked for once in a pass, by the first set that needs them.
  let asked = null;
  const context = () => { asked = asked || io.context(); return asked; };
  for (const s of oldestFirst) {
    if (!io.online()) return;
    if (!readableAhead(s, { record: records.get(s.client_key), session: await findSession(s.client_key) })) continue;
    try {
      await readOne(s, context);
    } catch (err) {
      if (err instanceof Taken) continue; // opened here meanwhile: the session reads on from here
      // Anything else: tried again on the next pass.
    }
  }
}

let running = null;
let again = false;

/** Read every waiting set ahead, one at a time, oldest first. Safe to call often. */
export function runReadAhead() {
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
