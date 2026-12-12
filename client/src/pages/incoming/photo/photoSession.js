// A truckload's papers by photo, from the photos to Confirm — the logic behind the photo
// screens (PhotoFillScreen.jsx), with no React in it.
//
//   1. photos in (camera or picked, several at once, any order), every one read whatever
//      its size; a small one's paper says to check the figures (textReader.js)
//   2. each photo read on the device, one at a time, with progress; a page that is
//      neither an SIV nor a load manifest is refused; a load manifest page is set aside
//      (never entered, never questioned) and its photo kept with the truckload's
//   3. the SIV pages joined into papers (truckloadRead.js) and marked (reviewMarks.js);
//      each SIV goes to the live truckload with its Load No, else a new one dated the
//      day the truck came (truckloadTarget.js) — two Load Nos, two truckloads
//   4. one Confirm enters every SIV through the same local-first path as typing it
//      (offline/truckloads.js) and keeps the photos
//
// The session is saved after every step (offline/paperPhotos.js), so leaving the screen
// or closing the app in the middle loses nothing.

import { paperNumberKey } from '../../../utils/sivTotals.js';
import { filledLines, formToPayload } from '../sivForm.js';
import { dayOf as storedDay, loadNoOf, numberKeysOf, truckloadForLoadNo } from '../truckloadTarget.js';
import { placeSivPage } from './sivRead.js';
import { pageKind, placeManifestPage } from './manifestRead.js';
import { buildReviewPapers } from './truckloadRead.js';
import { blocking, leftOut, sivMarks } from './reviewMarks.js';
import { readPhoto, removePhoto } from './textReader.js';
import { newId } from '../../../offline/paperPhotos.js';

const today = () => new Date().toLocaleDateString('en-CA');

// The date printed on an SIV has been the day AFTER the truck came on every SIV read so
// far. This rests on four papers only: change it here and the day question follows.
export const PRINTED_DATE_DAYS_AFTER_TRUCK = 1;

const addDays = (iso, n) => {
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return null;
  d.setDate(d.getDate() + n);
  return d.toLocaleDateString('en-CA');
};
/** The day the truck came, as an SIV's printed date tells it. */
export const truckDayFromPrinted = (printed) => (printed ? addDays(printed, -PRINTED_DATE_DAYS_AFTER_TRUCK) : null);

/**
 * A new session.
 * @param {object} [target]  the truckload, when started inside one: a list row ({ id } on
 *        the server, or a `_local` row with its client_key). Its SIVs with no Load No (or
 *        its own) stay on it; any other Load No goes where that number goes. Left out when
 *        started from the Incoming list.
 */
export function newSession(target = null) {
  let t = null;
  if (target && !target._local && target.id && !String(target.id).startsWith('local-')) {
    t = { kind: 'existing', id: target.id, received_at: storedDay(target.received_at) };
  } else if (target?.client_key) {
    t = { kind: 'local', client_key: target.client_key, received_at: storedDay(target.received_at) };
  }
  return {
    id: newId('ps'),
    created_at: new Date().toISOString(),
    target: t,
    // The day a NEW truckload of these papers came: today unless changed.
    day: today(),
    // Per truckload of this set: the day chosen in the day question, and that it was asked.
    days: {},
    // This device's key for each new truckload, made at Confirm and kept, so a second
    // Confirm after a refusal puts the rest on the same truck.
    newKeys: {},
    pages: [],
    papers: [],
    setAside: [],
    repeats: [],
  };
}

/** Photos the bridge returned → pages, each waiting to be read, whatever its size. */
export function addPhotos(session, photos, source) {
  const pages = photos.map((photo) => ({
    id: newId('pg'),
    source,
    photo,
    state: 'waiting',
    refusal: null,
    added_at: new Date().toISOString(),
  }));
  return { ...session, pages: [...session.pages, ...pages] };
}

/**
 * A page left 'reading' by a closed app is read again — and so is one a saved session
 * still holds as refused for its size, from before every photo was read.
 */
export function resumeSession(session) {
  const again = (p) => p.state === 'reading' || (p.state === 'refused' && p.refusal === 'small');
  // A session saved by an older build had a target of its own for a new truckload and a
  // load manifest paper: now each SIV finds its truckload, and a manifest is set aside.
  const target = session.target && session.target.kind !== 'new' ? session.target : null;
  return rebuild({
    days: {},
    newKeys: {},
    setAside: [],
    ...session,
    // An older build's day belonged to its target truckload unless that one was new.
    day: ('days' in session || session.target?.kind === 'new') ? (session.day || today()) : today(),
    target,
    papers: (session.papers || []).filter((p) => p.kind === 'siv'),
    pages: session.pages.map((p) => (again(p) ? { ...p, state: 'waiting', refusal: null } : p)),
  });
}

/**
 * Read every waiting page, one at a time, oldest first.
 *
 * Works on the LATEST session through `io`, never on a copy it took at the start, so
 * photos added while it reads are read too and nothing done meanwhile is overwritten:
 *   io.get()        the session as it is now
 *   io.update(fn)   apply fn to the session as it is now, persist it, redraw
 */
export async function readWaiting(io, { read = readPhoto, place = placePage, seconds = () => null } = {}) {
  for (;;) {
    const page = io.get().pages.find((p) => p.state === 'waiting');
    if (!page) break;
    await io.update((s) => setPage(s, page.id, { state: 'reading' }));
    let next;
    try {
      const doc = await read(page.photo.path);
      next = place(doc);
      next.photo = { ...page.photo, turn: Number(doc?.turn) || 0 };
      next.read_ms = doc?.ms ?? null;
    } catch (err) {
      next = { state: 'failed', refusal: 'failed', error: String(err?.message || err) };
    }
    // The page may have been removed while it was being read.
    if (!io.get().pages.some((p) => p.id === page.id)) continue;
    await io.update((s) => rebuild(setPage(s, page.id, next), seconds()));
  }
  return io.get();
}

/** One read → the page's fields, or a refusal when it is not one of the two papers. */
export function placePage(doc) {
  const { kind } = pageKind(doc);
  if (kind === 'siv') return { state: 'read', kind, placed: placeSivPage(doc) };
  if (kind === 'manifest') return { state: 'read', kind, placed: placeManifestPage(doc) };
  return { state: 'refused', refusal: 'not-paper', kind: null, placed: null };
}

function setPage(session, id, patch) {
  return { ...session, pages: session.pages.map((p) => (p.id === id ? { ...p, ...patch } : p)) };
}

/**
 * Rebuild the papers from the read pages, keeping the person's work on unchanged ones.
 * @param {object} [seconds]  the second readings ({ records, serverOff }); left out, a
 *        paper already built keeps whatever second reading it was built with
 */
export function rebuild(session, seconds = null) {
  const { papers, setAside, repeats } = buildReviewPapers(session.pages, session.papers, seconds);
  return { ...session, papers, setAside, repeats };
}

/** Take a page out (the person removed a photo). Its file is deleted. */
export async function removePage(session, pageId, seconds = null) {
  const page = session.pages.find((p) => p.id === pageId);
  if (page) await removePhoto(page.photo?.path);
  return rebuild({ ...session, pages: session.pages.filter((p) => p.id !== pageId) }, seconds);
}

export const reading = (session) => session.pages.some((p) => p.state === 'waiting' || p.state === 'reading');

// The second reading's states that keep a paper waiting (secondRead.js secondFor).
export const SECOND_WAITS = new Set(['waiting', 'stopped']);

// ── The review ──────────────────────────────────────────────────────────────

const mostCommon = (keys) => {
  const n = new Map();
  for (const k of keys) n.set(k, (n.get(k) || 0) + 1);
  let best = null;
  for (const [k, c] of n) if (!best || c > best[1]) best = [k, c];
  return best ? best[0] : null;
};

function rowDest(row) {
  if (!row._local && row.id && !String(row.id).startsWith('local-')) {
    return { key: `id:${row.id}`, kind: 'existing', id: row.id, row, number: loadNoOf(row), ownDay: storedDay(row.received_at) };
  }
  return { key: `ck:${row.client_key}`, kind: 'local', client_key: row.client_key, row, number: loadNoOf(row), ownDay: storedDay(row.received_at) };
}

function targetDest(target, truckloads) {
  const row = target.kind === 'existing'
    ? truckloads.find((t) => !t._local && String(t.id) === String(target.id))
    : truckloads.find((t) => t._local && t.client_key === target.client_key);
  if (row) return rowDest(row);
  return target.kind === 'existing'
    ? { key: `id:${target.id}`, kind: 'existing', id: target.id, row: null, number: null, ownDay: target.received_at || null }
    : { key: `ck:${target.client_key}`, kind: 'local', client_key: target.client_key, row: null, number: null, ownDay: target.received_at || null };
}

/**
 * Where each SIV of the session goes: the truckload it was opened from (no Load No, or
 * its own), else the live truckload on the list with its Load No, else a new truckload —
 * one per Load No, and one of its own for an SIV with no Load No.
 */
export function destinations(session, truckloads = []) {
  const dests = new Map();
  const destOf = new Map();
  const target = session.target ? targetDest(session.target, truckloads) : null;
  const targetKeys = target?.row ? numberKeysOf(target.row) : [];
  // truckloadForLoadNo must not find the opened truckload itself.
  const others = target ? truckloads.filter((t) => !(target.row && t === target.row)) : truckloads;
  for (const p of session.papers || []) {
    if (p.kind !== 'siv') continue;
    const loadKey = paperNumberKey(p.form.load_no);
    let d;
    // A truckload with no Load No of its own takes the first Load No no other live
    // truckload has.
    const unnumberedTarget = target && !targetKeys.length && !truckloadForLoadNo(others, p.form.load_no)
      && ![...dests.values()].some((x) => x.key === target.key && x.loadKey && x.loadKey !== loadKey);
    if (target && (!loadKey || targetKeys.includes(loadKey) || unnumberedTarget)) d = target;
    else if (!loadKey) d = { key: `new:paper:${p.id}`, kind: 'new', number: null, ownDay: null };
    else {
      const row = truckloadForLoadNo(truckloads, p.form.load_no);
      d = row ? rowDest(row) : { key: `new:${loadKey}`, kind: 'new', number: String(p.form.load_no).trim(), ownDay: null };
    }
    if (!dests.has(d.key)) dests.set(d.key, { ...d, paperIds: [] });
    const dest = dests.get(d.key);
    dest.paperIds.push(p.id);
    if (loadKey && !dest.loadKey) { dest.loadKey = loadKey; if (!dest.number) dest.number = String(p.form.load_no).trim(); }
    destOf.set(p.id, d.key);
  }
  for (const d of dests.values()) {
    const chosen = session.days?.[d.key]?.day;
    d.day = chosen || (d.kind === 'new' ? session.day : (d.ownDay || session.day));
  }
  return { dests, destOf };
}

/**
 * The one question this screen adds: per truckload of the set, when an SIV's printed date
 * was read and the day taken is not the day before it. Never asked when the date was not
 * read, never more than once per truckload, and gone once answered.
 */
export function dayQuestions(session, dests, view) {
  const out = [];
  for (const d of dests.values()) {
    if (session.days?.[d.key]?.answered) continue;
    const printed = mostCommon(view
      .filter((v) => d.paperIds.includes(v.paper.id) && !v.leftOut && !v.paper.entered)
      .map((v) => String(v.paper.form.invoice_date || '').trim())
      .filter((x) => /^\d{4}-\d{2}-\d{2}$/.test(x)));
    if (!printed) continue;
    const expected = truckDayFromPrinted(printed);
    if (expected && expected !== d.day) {
      out.push({ destKey: d.key, number: d.number, kind: d.kind, printed, expected, taken: d.day });
    }
  }
  return out;
}

/** The answer to a day question: the day the truck came, for that truckload only. */
export function answerDay(session, destKey, day) {
  return { ...session, days: { ...(session.days || {}), [destKey]: { day, answered: true } } };
}

/**
 * Everything the review screen shows, worked out from the session.
 *
 * @param {object} session
 * @param {object} ctx
 * @param {object[]} ctx.truckloads   the Incoming list (server rows and this device's waiting ones)
 * @param {(key)=>object|null} ctx.findDuplicate  an SIV already entered with that Delivery No
 */
export function reviewState(session, { truckloads = [], findDuplicate = null } = {}) {
  const papers = (session.papers || []).filter((p) => p.kind === 'siv');

  // An SIV read twice under one Delivery No after a correction: the later one waits.
  const seen = new Map();
  const repeatedInSession = new Set();
  for (const p of papers) {
    if (p.entered) continue;
    const k = paperNumberKey(p.form.delivery_no);
    if (!k) continue;
    if (seen.has(k)) repeatedInSession.add(p.id); else seen.set(k, p.id);
  }

  const view = papers.map((p) => {
    const marks = sivMarks(p, { findDuplicate: p.entered ? null : findDuplicate, repeatedInSession });
    const out = leftOut(p, marks);
    return { paper: p, marks, leftOut: out, blocking: out || p.entered ? [] : blocking(marks) };
  });

  const { dests, destOf } = destinations(session, truckloads);
  const days = dayQuestions(session, dests, view);
  const toEnter = view.filter((v) => !v.leftOut && !v.paper.entered);
  const unresolved = toEnter.reduce((n, v) => n + v.blocking.length, 0) + days.length;
  const stillReading = reading(session);
  // A paper whose second reading is not in is not entered, and Confirm (all or nothing
  // in this piece) waits for it.
  const waitingSecond = toEnter.filter((v) => SECOND_WAITS.has(v.paper.second?.state));

  return {
    view, dests, destOf, dayQuestions: days, setAside: session.setAside || [],
    toEnter, unresolved, stillReading, waitingSecond,
    canConfirm: !stillReading && toEnter.length > 0 && unresolved === 0 && waitingSecond.length === 0,
  };
}

/** Lines across the papers to be entered whose article has no product yet. */
export function matchQuestions(state) {
  const seen = new Map();
  for (const v of state.toEnter) {
    if (v.paper.kind !== 'siv') continue;
    for (const l of filledLines(v.paper.form)) {
      if (l.product_id) continue;
      const key = paperNumberKey(l.article_no) || `${v.paper.id}:${l._key}`;
      if (!seen.has(key)) seen.set(key, { key, article_no: l.article_no || '—', description: l.description });
    }
  }
  return [...seen.values()];
}

/** Put the match answers on every line of every SIV paper with that article. */
export function applyAnswers(session, answers) {
  return {
    ...session,
    papers: session.papers.map((p) => (p.kind !== 'siv' ? p : {
      ...p,
      form: {
        ...p.form,
        lines: p.form.lines.map((l) => {
          const key = paperNumberKey(l.article_no) || `${p.id}:${l._key}`;
          return answers[key]
            ? { ...l, product_id: String(answers[key]), match_source: 'asked', _matchKey: paperNumberKey(l.article_no) }
            : l;
        }),
      },
    })),
  };
}

// ── Confirm ─────────────────────────────────────────────────────────────────

/**
 * Enter every SIV, each through the same local-first path as typing it, so each adds its
 * stock exactly as an SIV confirmed today does, and without a connection each waits to
 * sync. Each goes to its own truckload (destinations above). A day chosen in the day
 * question is the day of that truckload: a new one starts with it; one that already
 * exists is changed to it. Then the photos are kept — a set-aside load manifest's with
 * the truckload of its Shipment Number (else the first one entered).
 *
 * @param {object} session
 * @param {object} state            reviewState(session, …)
 * @param {object} io
 * @param {Function} io.logSiv       logSivIntoTruckload
 * @param {Function} io.save         persist the session after each paper
 * @param {Function} io.keepPhotos   keep the photos of the entered papers
 * @param {Function} [io.setDay]     (target, day) change an existing truckload's day
 * @param {Function} [io.photoIdOf]  (page id) → the server's id of that page's photo, if kept
 * @param {string}   io.profileKey
 * @returns {Promise<{ session, entered, refused, where, dayNotChanged }>}
 */
export async function confirmSession(session, state, io) {
  let s = session;
  const entered = [];
  const refused = [];
  const keys = { ...(s.newKeys || {}) };

  const targetFor = async (d) => {
    if (d.kind === 'existing') return { id: d.id };
    if (d.kind === 'local') return { _local: true, client_key: d.client_key, received_at: d.day, number_hint: d.number || undefined };
    if (!keys[d.key]) {
      keys[d.key] = newId('tl');
      s = await io.save({ ...s, newKeys: { ...keys } });
    }
    return { _local: true, client_key: keys[d.key], received_at: d.day, number_hint: d.number || undefined };
  };

  // The server's ids of the photos it kept: each SIV carries its own pages', and the SIV
  // a set-aside load manifest goes with (as its photo is kept below) carries the
  // manifest's, so the server links them to that SIV's truckload. They ride the SIV's
  // own local-first record, so this works the same with or without a connection.
  const photoIdOf = io.photoIdOf || (() => null);
  const idsOf = (pageIds) => [...new Set(pageIds.map(photoIdOf).filter(Boolean))];
  const manifestFor = new Map();
  for (const m of state.setAside || []) {
    const mk = paperNumberKey(m.number);
    const home = state.toEnter.find((v) => mk && paperNumberKey(v.paper.form.load_no) === mk) || state.toEnter[0];
    if (!home) continue;
    manifestFor.set(home.paper.id, [...(manifestFor.get(home.paper.id) || []), ...idsOf(m.pageIds)]);
  }
  let manifestCarry = [];

  for (const v of state.toEnter) {
    const p = v.paper;
    const d = state.dests.get(state.destOf.get(p.id));
    const target = await targetFor(d);
    const photoIds = idsOf(p.pageIds);
    const manifestIds = [...new Set([...manifestCarry, ...(manifestFor.get(p.id) || [])])];
    const payload = formToPayload({ ...p.form, received_at: d.day });
    if (photoIds.length) payload.photo_ids = photoIds;
    if (manifestIds.length) payload.manifest_photo_ids = manifestIds;
    let result;
    try {
      result = await io.logSiv(payload, target, { profileKey: io.profileKey });
    } catch (err) {
      result = { refused: err?.message || 'It did not save.' };
    }
    // A refused SIV hands its load manifest's photos on to the next one.
    manifestCarry = result?.refused ? manifestIds : [];
    if (result?.refused) {
      refused.push({ paper: p, reason: result.refused });
      s = await io.save(setPaper(s, p.id, { error: result.refused }));
      continue;
    }
    const where = result?.truckloadFields || {};
    s = await io.save(setPaper(s, p.id, {
      error: null,
      entered: {
        at: new Date().toISOString(), synced: Boolean(result?.synced), delivery_ref: result?.deliveryRef || null,
        truckload: where, dest: { key: d.key, kind: d.kind, number: d.number, day: d.day },
      },
    }));
    entered.push({ paper: p, dest: d, target: { id: where.truckload_id ?? target.id ?? null, client_key: where.truckload_key ?? target.client_key ?? null } });
    await io.keepPhotos(s.pages.filter((pg) => p.pageIds.includes(pg.id)).map((pg) => {
      const groupPage = (p.pages || []).find((x) => x.id === pg.id);
      return {
        id: pg.id,
        photo: pg.photo,
        page: { n: groupPage?.n ?? null, of: groupPage?.of ?? null },
        paper: { kind: 'siv', number: p.form.delivery_no, delivery_ref: result?.deliveryRef || null },
        truckload: {
          id: where.truckload_id ?? target.id ?? null,
          client_key: where.truckload_key ?? target.client_key ?? null,
          number: p.form.load_no || d.number || null,
        },
      };
    }));
  }

  // A day chosen for a truckload that already exists changes that truckload's day.
  const dayNotChanged = [];
  for (const d of state.dests.values()) {
    const chosen = s.days?.[d.key];
    if (!chosen?.answered || d.kind === 'new' || chosen.day === d.ownDay) continue;
    if (!entered.some((e) => e.dest.key === d.key)) continue;
    try {
      await io.setDay?.(d.kind === 'existing' ? { id: d.id } : { _local: true, client_key: d.client_key }, chosen.day);
    } catch {
      dayNotChanged.push(d);
    }
  }

  // A load manifest photographed with the papers: never entered, its photo kept.
  const keptPages = new Set(s.keptPages || []);
  if (entered.length) {
    for (const m of state.setAside || []) {
      const mk = paperNumberKey(m.number);
      const home = entered.find((e) => mk && paperNumberKey(e.paper.form.load_no) === mk) || entered[0];
      const fresh = m.pageIds.filter((id) => !keptPages.has(id));
      if (!fresh.length) continue;
      await io.keepPhotos(s.pages.filter((pg) => fresh.includes(pg.id)).map((pg) => {
        const groupPage = (m.pages || []).find((x) => x.id === pg.id);
        return {
          id: pg.id,
          photo: pg.photo,
          page: { n: groupPage?.n ?? null, of: groupPage?.of ?? null },
          paper: { kind: 'manifest', number: m.number || null },
          truckload: { id: home.target.id, client_key: home.target.client_key, number: m.number || home.paper.form.load_no || null },
        };
      }));
      fresh.forEach((id) => keptPages.add(id));
    }
    s = await io.save({ ...s, keptPages: [...keptPages] });
  }

  // Where each SIV went, one line per truckload.
  const byDest = new Map();
  for (const e of entered) {
    if (!byDest.has(e.dest.key)) byDest.set(e.dest.key, { kind: e.dest.kind, number: e.dest.number, day: e.dest.day, sivs: [] });
    byDest.get(e.dest.key).sivs.push(e.paper.form.delivery_no || '—');
  }
  return { session: s, entered: entered.map((e) => e.paper), refused, where: [...byDest.values()], dayNotChanged };
}

function setPaper(session, id, patch) {
  return { ...session, papers: session.papers.map((p) => (p.id === id ? { ...p, ...patch } : p)) };
}

/** Files of pages that were not kept with a paper: refused photos and repeats. */
export function pagesToDiscard(session) {
  const keep = new Set([...session.papers.filter((p) => p.entered).flatMap((p) => p.pageIds), ...(session.keptPages || [])]);
  return session.pages.filter((pg) => !keep.has(pg.id));
}

/** Everything is entered (or deliberately left out): the session can go. */
export function finished(session, state) {
  return state.toEnter.length === 0 && session.papers.some((p) => p.entered);
}
