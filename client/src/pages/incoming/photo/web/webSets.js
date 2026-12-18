// "To enter" on the website (ADR 0027 piece 3) — the logic, no React.
//
// The website enters the photo sets the tablets took. It has no reader of its own and
// keeps nothing in the browser, so it does not use the tablet's machinery
// (offline/photoSets.js, secondReadings.js: files on the device, records waiting to be
// sent). What it does instead, each step one request to the server, answered or failed
// on the spot:
//
//   open     POST /incoming/photo-sets/:id/hold under this browser's own id (the same
//            `deviceKey` a tablet holds under), so every other device lists the set as
//            open here, by whom. Nothing is downloaded into storage.
//   read     each page asks POST /incoming/photos/:id/reading once, when the set is
//            opened: the server's reading, answered from the one kept when a tablet read
//            the set ahead (never paid for twice). That reading is the page's ONLY
//            reading: it is placed as the page's own (`only_reading`), so the review's
//            printed-sum checks run on it exactly as they run on a tablet's, and nothing
//            that needs two readings to agree can arise. No reading (the reader off,
//            stopped, over its limit, its answer unusable, or the line down): the page's
//            form opens empty (`not_read`) and is typed, the photo beside it.
//   photo    GET /incoming/photos/:id, shown from memory (an object URL); never stored.
//   confirm  the same Confirm as the tablet's (photoSession.js confirmSession), each SIV
//            sent at once with its photos' ids (offline/deliveries.js, the website's
//            branch); a save that does not reach the server says so and saves nothing.
//   close    POST /incoming/photo-sets/:id/close, at once: the set leaves "To enter" on
//            every device.
//
// The set being worked on is held in memory for this page only (`sessions`): closing the
// review and opening the set again keeps what was typed; a reload starts from the
// server's readings again, and what was entered shows as already entered.
//
// Which paper a page is comes from the server when a tablet already said (its photo's
// kind). A page nobody read yet is asked for as an SIV page, as a guess the server does
// not keep (`guess`); a person can say it is a load manifest instead, and that the
// server keeps (`rekind`, taken from the website only).

import { api } from '../../../../api/client.js';
import { deviceKey } from '../../../../offline/photoSets.js';
import { keptPageIds, newSession, pagesToDiscard, rebuild } from '../photoSession.js';

// Longer than the server waits for its reader (offline/secondReadings.js keeps the same).
export const READING_TIMEOUT_MS = 240_000;
const PHOTO_TIMEOUT_MS = 60_000;
const CLOSE_TIMEOUT_MS = 60_000;
/** How many pages ask for their reading at once. */
export const READ_AT_ONCE = 3;

const defaultIo = () => ({ request: (...a) => api.request(...a), device: () => deviceKey() });
let io = defaultIo();
/** Tests only: stand-ins for the server and this browser's id. */
export function __setWebSetIo(over) { io = over ? { ...io, ...over } : defaultIo(); }

// The sets opened on this page, by set key. Memory only: nothing of a set is kept in the
// browser's storage.
const sessions = new Map();
/** Tests only. */
export function __clearWebSessions() { sessions.clear(); }

const post = (path, body, opts = {}) => io.request(path, { method: 'POST', body: JSON.stringify(body), ...opts });
const notReached = (err) => !err?.status;

export const pageIdOf = (photoId) => `wp-${photoId}`;

// ── A page with no reading ──────────────────────────────────────────────────

/** An SIV page nothing was read from: the shape a reading has, every value blank. */
export function blankSivPlaced() {
  return {
    kind: 'siv',
    header: { delivery_no: null, order_no: null, load_no: null, date: null, terms_days: null, page: null },
    items: [],
    sub_total_cases: null,
    empties: { rows: [], total_count: null, total_amount: null },
    summary: { products: null, discount: null, containers: null, total: null },
    found: { items: false, empties: false, summary: false },
    only_reading: true,
    not_read: true,
  };
}

/** A load manifest page nothing was read from. */
export function blankManifestPlaced() {
  return {
    kind: 'manifest', shipment_no: null, delivery_date: null, page: null, products: [], seq: [], subtotals: [],
    total_delivered: null, found: { products: false }, only_reading: true, not_read: true,
  };
}

const blankPlaced = (kind) => (kind === 'manifest' ? blankManifestPlaced() : blankSivPlaced());

// ── The session ─────────────────────────────────────────────────────────────

const livePhotos = (serverSet) => (serverSet?.photos || []).filter((p) => !p.removed_at);

function pageFor(photo) {
  return {
    id: pageIdOf(photo.id),
    source: 'set',
    photo: { id: photo.id },
    photo_id: photo.id,
    state: 'waiting',
    refusal: null,
    added_at: photo.added_at || new Date().toISOString(),
    // What the server knows the page to be: 'siv' or 'manifest' once a tablet read it,
    // 'page' while nobody has. A 'page' is asked for as an SIV page (`guessed`).
    asked: photo.kind === 'manifest' ? 'manifest' : 'siv',
    guessed: photo.kind !== 'siv' && photo.kind !== 'manifest',
  };
}

/** The session with the set's photos as they are on the server now. */
function withServerPhotos(session, serverSet) {
  const photos = livePhotos(serverSet);
  const want = new Set(photos.map((p) => p.id));
  const have = new Set(session.pages.map((pg) => pg.photo_id));
  const kept = session.pages.filter((pg) => want.has(pg.photo_id));
  const added = photos.filter((p) => !have.has(p.id)).map(pageFor);
  if (kept.length === session.pages.length && !added.length) return session;
  return rebuild({ ...session, pages: [...kept, ...added] });
}

/**
 * Open a set on the website: this browser holds it from now on, under its own id.
 * @param {object} set  a set from the list ({ key, id, arriving })
 * @param {boolean} [takeOver]  take it from the device holding it
 * @returns {Promise<{ session } | { offline: true } | { held: holder } | { closed: true } | { arriving: true } | { failed: true }>}
 */
export async function openWebSet(set, { takeOver = false } = {}) {
  if (!set?.id) return { failed: true };
  if (set.arriving) return { arriving: true };
  let serverSet;
  try {
    const out = await post(`/incoming/photo-sets/${set.id}/hold`, { device_key: await io.device(), take_over: takeOver });
    serverSet = out.set;
  } catch (err) {
    if (notReached(err)) return { offline: true };
    if (err.status === 409 && err.data?.code === 'held') return { held: err.data.holder || {} };
    if (err.status === 409 || err.status === 404) return { closed: true };
    return { failed: true };
  }
  const before = sessions.get(set.key);
  const session = before && !before._done
    ? withServerPhotos(before, serverSet)
    : {
      ...newSession(null), web: true, set: { key: set.key, id: set.id },
      created_at: serverSet.taken_at || new Date().toISOString(),
      pages: livePhotos(serverSet).map(pageFor),
    };
  sessions.set(set.key, session);
  return { session };
}

/** The session of a set opened on this page, or null. */
export const heldWebSession = (key) => sessions.get(key) || null;

/** Keep the session as it is now (memory only); one that is done goes. */
export function keepWebSession(session) {
  if (!session?.set?.key) return;
  if (session._done) sessions.delete(session.set.key);
  else sessions.set(session.set.key, session);
}

// ── Reading ─────────────────────────────────────────────────────────────────

/**
 * Ask the server for one page's reading. Never throws: answers what the page becomes.
 * @param {object} page
 * @param {object} [opts]
 * @param {boolean} [opts.rekind]  the person said which paper it is (`page.asked`)
 * @returns {Promise<object>} a patch for the page, or { gone: true } when its photo left the server
 */
export async function askReading(page, { rekind = false } = {}) {
  const kind = page.asked === 'manifest' ? 'manifest' : 'siv';
  let out;
  try {
    out = await post(`/incoming/photos/${page.photo_id}/reading`,
      { kind, ...(rekind ? { rekind: true } : (page.guessed ? { guess: true } : {})) }, { timeoutMs: READING_TIMEOUT_MS });
  } catch (err) {
    if (err?.status === 404) return { gone: true };
    const why = notReached(err) ? (err?.timedOut ? 'no_answer' : 'no_connection') : 'unreachable';
    return { state: 'read', kind, placed: blankPlaced(kind), noReading: why };
  }
  const reading = out?.reading;
  if (reading && (reading.kind === 'siv' || reading.kind === 'manifest')) {
    return { state: 'read', kind: reading.kind, placed: { ...reading, only_reading: true }, noReading: null, asked: reading.kind };
  }
  return { state: 'read', kind, placed: blankPlaced(kind), noReading: out?.no_reading || 'unusable' };
}

const setPage = (session, id, patch) => ({ ...session, pages: session.pages.map((p) => (p.id === id ? { ...p, ...patch } : p)) });

/**
 * A page's answer into the session. A page that now has a reading builds its paper
 * afresh (a form typed for want of one is replaced by it); one that still has none
 * leaves the paper, and what was typed on it, as it is.
 */
export function placeAnswer(session, pageId, answer) {
  if (!session.pages.some((p) => p.id === pageId)) return session;
  if (answer.gone) return rebuild({ ...session, pages: session.pages.filter((p) => p.id !== pageId) });
  const next = setPage(session, pageId, answer);
  const fresh = !answer.noReading;
  return rebuild(fresh
    ? { ...next, papers: next.papers.filter((p) => p.entered || !p.pageIds.includes(pageId)) }
    : next);
}

/**
 * Ask for every waiting page's reading, READ_AT_ONCE at a time, on the session as it is
 * now (never a copy taken at the start):
 *   io.get()        the session as it is now
 *   io.update(fn)   apply fn to it and redraw; must change it before it first waits
 */
export async function readWaitingWeb(screen, { ask = askReading, atOnce = READ_AT_ONCE } = {}) {
  const worker = async () => {
    for (;;) {
      const s = screen.get();
      const page = s && !s._done ? s.pages.find((p) => p.state === 'waiting') : null;
      if (!page) return;
      await screen.update((cur) => setPage(cur, page.id, { state: 'reading' }));
      const answer = await ask(page, { rekind: Boolean(page.rekind) });
      await screen.update((cur) => placeAnswer(cur, page.id, { ...answer, rekind: false }));
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, atOnce) }, worker));
  return screen.get();
}

/** Ask again for these pages (Try again). */
export function askAgain(session, pageIds) {
  const ids = new Set(pageIds);
  return { ...session, pages: session.pages.map((p) => (ids.has(p.id) && p.state === 'read' && p.noReading ? { ...p, state: 'waiting' } : p)) };
}

/**
 * May a person say these pages are the other paper? Never a page kept with an entered
 * SIV. "It is an SIV" for any load manifest set aside; "It is a load manifest" only for
 * pages nobody's reader named: the website's own guess, or a page with no reading.
 */
export function maySayKind(session, pageIds, kind) {
  const kept = keptPageIds(session);
  const pages = pageIds.map((id) => session.pages.find((p) => p.id === id)).filter(Boolean);
  if (!pages.length || pages.some((p) => p.state !== 'read' || kept.has(p.id))) return false;
  return kind === 'siv' ? pages.every((p) => p.kind === 'manifest') : pages.every((p) => p.kind === 'siv' && (p.guessed || p.noReading));
}

/** A person says which paper these pages are: asked for again as that paper; the server keeps it. */
export function sayKind(session, pageIds, kind) {
  if (!maySayKind(session, pageIds, kind)) return session;
  const ids = new Set(pageIds);
  return {
    ...session,
    pages: session.pages.map((p) => (ids.has(p.id) ? { ...p, state: 'waiting', asked: kind, rekind: true } : p)),
  };
}

// ── A missing page from another set ─────────────────────────────────────────

const JOIN_TIMEOUT_MS = 15_000;

/** Read on the server photos nobody has read yet, READ_AT_ONCE at a time (as any page here). */
async function readUnread(unread) {
  const list = [...unread];
  const worker = async () => {
    for (let u = list.shift(); u; u = list.shift()) {
      await post(`/incoming/photos/${u.photo_id}/reading`, { kind: 'siv', ...(u.kind === 'page' ? { guess: true } : {}) },
        { timeoutMs: READING_TIMEOUT_MS }).catch(() => null);
    }
  };
  await Promise.all(Array.from({ length: READ_AT_ONCE }, worker));
}

/**
 * The pages this set's SIVs lack that wait in another set in "To enter" (one SIV
 * photographed in two goes): the server moves each into this set (lib/photoSets.js
 * joinPages). When none was found and some photos of the other sets were never read,
 * they are read now (the website reads any page that way) and the server is asked once
 * more. A page that left a set open on this page leaves its session too.
 * @param {object} session
 * @param {Array} wants  pageJoin.js missingPageWants
 * @returns {Promise<{ joined: Array<{ page, move }>, moved: number, unread: number } | null>} null: not answered
 */
export async function joinWebPages(session, wants, { read = readUnread } = {}) {
  if (!session?.set?.id || !wants.length) return null;
  const ask = async () => post(`/incoming/photo-sets/${session.set.id}/join-pages`,
    { device_key: await io.device(), wants: wants.map((w) => ({ delivery_nos: w.delivery_nos, missing: w.missing, of: w.of })) },
    { timeoutMs: JOIN_TIMEOUT_MS });
  let out;
  try {
    out = await ask();
    if (!out?.moved?.length && out?.unread?.length) {
      await read(out.unread);
      out = await ask();
    }
  } catch (err) {
    if (!notReached(err)) return null; // refused: nothing moved
    // Asked and not answered: the server may still have moved a page. The set as the
    // server has it now (its hold) says which photos came in.
    try {
      const held = await post(`/incoming/photo-sets/${session.set.id}/hold`, { device_key: await io.device() });
      const have = new Set(session.pages.map((pg) => pg.photo_id));
      const came = livePhotos(held?.set).filter((p) => !have.has(p.id));
      if (!came.length) return null;
      out = { set: held.set, moved: came.map((p) => ({ photo_id: p.id, page: null, from: null })), unread: [] };
    } catch {
      return null;
    }
  }
  const moved = Array.isArray(out?.moved) ? out.moved : [];
  const kindOf = new Map((out?.set?.photos || []).map((p) => [p.id, p.kind]));
  // A page that left another set open on this page leaves its session too.
  for (const m of moved) {
    for (const [key, other] of sessions) {
      if (key === session.set.key || other._done || !other.pages.some((pg) => pg.photo_id === m.photo_id)) continue;
      sessions.set(key, rebuild({ ...other, pages: other.pages.filter((pg) => pg.photo_id !== m.photo_id) }));
    }
  }
  return {
    joined: moved.map((m) => ({ page: pageFor({ id: m.photo_id, kind: kindOf.get(m.photo_id) || 'page' }), move: m })),
    moved: moved.length,
    unread: Array.isArray(out?.unread) ? out.unread.length : 0,
  };
}

// ── The photo ───────────────────────────────────────────────────────────────

/** One photo's bytes from the server, for showing. Never kept by the browser (no-store). */
export async function fetchWebPhoto(photoId) {
  const blob = await io.request(`/incoming/photos/${photoId}`, { binary: true, timeoutMs: PHOTO_TIMEOUT_MS, cache: 'no-store' });
  if (!(blob instanceof Blob)) throw new Error('The photo did not arrive.');
  return blob;
}

// ── Removing, confirming, closing ───────────────────────────────────────────

const photoIdsOf = (pages) => [...new Set(pages.map((pg) => pg.photo_id).filter(Boolean))];

/**
 * Throw one photo of the set away, on the server, now. The server lowers the set's photo
 * count in the same call (DELETE /incoming/photos/:id?set_count=lower), so no device ever
 * lists the set as still arriving for want of it, and a retry after no answer changes
 * nothing more.
 * @returns {Promise<object>} the session without the page
 */
export async function removeWebPage(session, pageId) {
  const page = session.pages.find((p) => p.id === pageId);
  if (!page) return session;
  await io.request(`/incoming/photos/${page.photo_id}?set_count=lower`, { method: 'DELETE' });
  return rebuild({ ...session, pages: session.pages.filter((p) => p.id !== pageId) });
}

/**
 * Before Confirm: this browser still holds the set.
 * @returns {Promise<{ ok: true } | { lost: holder } | { closed: true }>}
 */
export async function stillHeldWeb(session) {
  try {
    await post(`/incoming/photo-sets/${session.set.id}/hold`, { device_key: await io.device() });
    return { ok: true };
  } catch (err) {
    if (err?.status === 409 && err.data?.code === 'held') return { lost: err.data.holder || {} };
    if (err?.status === 409 || err?.status === 404) return { closed: true };
    return { ok: true }; // not reached: the save that follows says so
  }
}

/**
 * Close the set on the server, now: the SIVs it entered stay with their photos, every
 * other photo of it goes, and it leaves "To enter" on every device. Throws when the
 * server was not reached or another device holds the set; a set already closed is done.
 * @param {'entered'|'thrown'} how
 */
export async function closeWebSet(session, how) {
  try {
    await post(`/incoming/photo-sets/${session.set.id}/close`,
      { device_key: await io.device(), how, discard: photoIdsOf(pagesToDiscard(session)) }, { timeoutMs: CLOSE_TIMEOUT_MS });
  } catch (err) {
    const closed = err?.status === 404 || (err?.status === 409 && err.data?.code !== 'held');
    if (!closed) throw err;
  }
  sessions.delete(session.set.key);
}

/** A set this browser can no longer enter (taken over, or closed elsewhere): its session goes. */
export function dropWebSession(session) {
  if (session?.set?.key) sessions.delete(session.set.key);
}

/**
 * Throw a whole set away from the list, now. One open on this page goes as its review
 * would close it (what it entered stays); any other, with every photo nothing holds.
 */
export async function throwAwayWebSet(set) {
  const mine = sessions.get(set.key);
  if (mine && !mine._done) { await closeWebSet(mine, 'thrown'); return; }
  try {
    await post(`/incoming/photo-sets/${set.id}/close`, { device_key: await io.device(), how: 'thrown' }, { timeoutMs: CLOSE_TIMEOUT_MS });
  } catch (err) {
    const closed = err?.status === 404 || (err?.status === 409 && err.data?.code !== 'held');
    if (!closed) throw err;
  }
}
