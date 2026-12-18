// A truckload's papers by photo, from the photos to Confirm — the logic behind the photo
// screens (PhotoFillScreen.jsx), with no React in it.
//
//   1. photos in (camera or picked, several at once, any order), every one read whatever
//      its size; a small one's paper says to check the figures (textReader.js)
//   2. each photo read on the device, one at a time, with progress; a page that is
//      neither an SIV nor a load manifest is refused; a load manifest page is set aside
//      (never entered, never questioned) and its photo kept with the truckload's
//   3. the SIV pages joined into papers (truckloadRead.js) and marked (reviewMarks.js);
//      each SIV goes to the live truckload with its Load No, else a new one
//      (truckloadTarget.js) — two Load Nos, two truckloads. A new truckload's day is
//      never asked: it is its SIVs' printed date minus PRINTED_DATE_DAYS_AFTER_TRUCK, a
//      first guess the AR replaces later, or its load manifest's Delivery Date the same
//      way when its SIVs' dates were not read or disagree. Only a truck none of these can
//      date is marked for the person to pick its day. A Delivery No or Load No one
//      slip from a number the app already knows is put right or asked (knownNumbers.js).
//   4. Confirm — the "finalization" — enters every CLEAN SIV (isClean) through the same
//      local-first path as typing it (offline/truckloads.js) and keeps the photos. The
//      others stay in the set, as they are, for the same Confirm once they are clean.
//
// The session is saved after every step (offline/paperPhotos.js), so leaving the screen
// or closing the app in the middle loses nothing.

import { articleKey, paperNumberKey } from '../../../utils/sivTotals.js';
import { filledLines, formToPayload } from '../sivForm.js';
import { dayOf as storedDay, loadNoOf, numberKeysOf, truckloadForLoadNo } from '../truckloadTarget.js';
import { placeSivPage } from './sivRead.js';
import { pageKind, placeManifestPage } from './manifestRead.js';
import { buildReviewPapers, missingPages, secondHeads } from './truckloadRead.js';
import { blocking, leftOut, sivMarks } from './reviewMarks.js';
import { knownLoadNos, withKnownNumbers } from './knownNumbers.js';
import { readPhoto, removePhoto } from './textReader.js';
import { readQuality } from './photoCheck.js';
import { arStanding } from './arStanding.js';
import { newId } from '../../../offline/paperPhotos.js';
import { isRemoveDue, keptUntil } from '../../../utils/photoDays.js';

const today = () => new Date().toLocaleDateString('en-CA');

// The date printed on an SIV has been the day AFTER the truck came on every SIV read so
// far. This rests on four papers only: change it here and the first guess follows. The
// AR's Doc. Date replaces the guess when the AR is read (server lib/truckDays.js).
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
 * The Delivery Date of each load manifest read in the set, by its Shipment Number
 * (leading zeros ignored), as 'YYYY-MM-DD' — only where every page of it that carries one
 * says the same. A manifest's Delivery Date has been the date its SIVs print on every
 * paper read so far, so it tells the truck's day the same way (truckDayFromPrinted).
 */
export function manifestDays(session) {
  const days = new Map();
  for (const p of session?.pages || []) {
    if (p.state !== 'read' || p.kind !== 'manifest') continue;
    const k = paperNumberKey(p.placed?.shipment_no);
    const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(String(p.placed?.delivery_date || ''));
    if (!k || !m) continue;
    if (!days.has(k)) days.set(k, new Set());
    days.get(k).add(`${m[3]}-${m[2]}-${m[1]}`);
  }
  return new Map([...days].filter(([, s]) => s.size === 1).map(([k, s]) => [k, [...s][0]]));
}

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
    // Kept for a session an older build saved; a new truckload's day is its SIVs'
    // printed date minus one (truckDays below).
    day: today(),
    // Per new truckload of this set whose day a person picked: { day, answered: true }.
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
  // How well an SIV photo read, for the summary's "hard to read" (photoCheck.js).
  if (kind === 'siv') return { state: 'read', kind, placed: placeSivPage(doc), quality: readQuality(doc) };
  if (kind === 'manifest') return { state: 'read', kind, placed: placeManifestPage(doc) };
  return { state: 'refused', refusal: 'not-paper', kind: null, placed: null };
}

function setPage(session, id, patch) {
  return { ...session, pages: session.pages.map((p) => (p.id === id ? { ...p, ...patch } : p)) };
}

/**
 * Rebuild the papers from the read pages, keeping the person's work on unchanged ones.
 * The pages join into SIVs by both readers (truckloadRead.js groupPages): what the
 * second reader read at the top of each page is kept on the session (`secondHeads`), so
 * a rebuild with no second readings at hand joins them the same way. A set saved by an
 * older build has none: it joins by both readers the first time it is rebuilt with them.
 * @param {object} [seconds]  the second readings ({ records, serverOff }); left out, a
 *        paper already built keeps whatever second reading it was built with
 */
export function rebuild(session, seconds = null) {
  const heads = seconds ? secondHeads(seconds.records, session.secondHeads) : (session.secondHeads || null);
  const { papers, setAside, repeats } = buildReviewPapers(session.pages, session.papers, seconds,
    { heads, oneReading: session.oneReading || null });
  return { ...session, papers, setAside, repeats, ...(heads ? { secondHeads: heads } : {}) };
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

/**
 * The person chose to go on without a second reading that stopped: those pages stand on
 * the tablet's own reading (secondRead.js secondFor, state 'one'), the choice is kept
 * with the set — so opening it again does not ask the second reader again by itself —
 * and Try again stays there. A usable reading arriving later is used as usual.
 * @param {string[]} pageIds   the paper's pages
 * @param {Map} [records]      the second readings: only a page whose reading stopped is chosen
 */
export function goOnWithoutSecond(session, pageIds, records = null) {
  const stopped = pageIds.filter((id) => !records || records.get(id)?.state === 'stopped');
  return { ...session, oneReading: [...new Set([...(session.oneReading || []), ...stopped])] };
}

/** The pages whose stopped second reading the person went on without. */
export const wentOnWithout = (session) => new Set(session?.oneReading || []);

// ── The review ──────────────────────────────────────────────────────────────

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
  // A truckload that already exists keeps its own day; a new one's is worked out from
  // its SIVs (truckDays, once the marks are known).
  for (const d of dests.values()) d.day = d.kind === 'new' ? null : (d.ownDay || session.day || today());
  return { dests, destOf };
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
// The two readers read the paper's date differently and the person has not said which.
const dateInDoubt = (v) => v.marks.some((m) => m.type === 'differ' && m.fields[0] === 'invoice_date' && !m.resolved);

/**
 * The day each NEW truckload of the set came — never asked. It is the printed date its
 * SIVs carry, minus PRINTED_DATE_DAYS_AFTER_TRUCK: a first guess (daySource 'guess') that
 * the AR's Doc. Date replaces when the AR is read. A truckload that already exists keeps
 * its day, whatever its SIVs print.
 *
 * In the two cases that would ask, a load manifest of the truck photographed in the set
 * (its Shipment Number is the truck's Load No) dates it instead, when its Delivery Date
 * was read: that date minus PRINTED_DATE_DAYS_AFTER_TRUCK, the same first guess
 * (dayFrom 'manifest'). A truck whose SIVs already give a day keeps it.
 *
 * Only two cases wait on a person, each for its own truck alone (dayMark): no SIV of the
 * truck has a printed date either reader read ('unread'), or its SIVs carry different
 * dates ('disagree'), and no manifest of it dates it. The day the person picks is theirs
 * (daySource 'person'). A truck whose only date is still in doubt between the two readers
 * waits too (dayWaiting) but is not marked: that paper's own mark already asks.
 *
 * Sets on each destination: day, daySource, dayFrom, dayWaiting, dayMark.
 */
export function truckDays(session, dests, view) {
  for (const d of dests.values()) {
    d.daySource = null;
    d.dayFrom = null;
    d.dayWaiting = false;
    d.dayMark = null;
    if (d.kind !== 'new') continue;
    const mine = view.filter((v) => d.paperIds.includes(v.paper.id) && !v.leftOut);
    // An SIV of it entered on an earlier Confirm made the truckload: that day stands.
    const done = mine.find((v) => v.paper.entered?.dest?.day);
    if (done) {
      d.day = done.paper.entered.dest.day;
      d.daySource = done.paper.entered.dest.daySource || null;
      continue;
    }
    const picked = session.days?.[d.key];
    if (picked?.answered && picked.day) {
      d.day = picked.day;
      d.daySource = 'person';
      continue;
    }
    const settled = mine.filter((v) => !dateInDoubt(v));
    const printed = [...new Set(settled.map((v) => String(v.paper.form.invoice_date || '').trim())
      .filter((x) => ISO_DAY.test(x)))].sort();
    if (printed.length === 1 && truckDayFromPrinted(printed[0])) {
      d.day = truckDayFromPrinted(printed[0]);
      d.daySource = 'guess';
      continue;
    }
    // Its SIVs' dates were not read, or disagree: its load manifest in the set, when its
    // Delivery Date was read, dates it the same way — still a first guess, nobody asked.
    const wouldAsk = printed.length > 1 || (mine.length > 0 && settled.length === mine.length);
    const fromManifest = d.loadKey && wouldAsk
      ? truckDayFromPrinted(manifestDays(session).get(d.loadKey) || null) : null;
    if (fromManifest) {
      d.day = fromManifest;
      d.daySource = 'guess';
      d.dayFrom = 'manifest';
      continue;
    }
    d.day = null;
    d.dayWaiting = true;
    if (printed.length > 1) {
      d.dayMark = { reason: 'disagree', printed, choices: printed.map(truckDayFromPrinted).filter(Boolean) };
    } else if (mine.length && settled.length === mine.length) {
      d.dayMark = { reason: 'unread', printed: [], choices: [] };
    }
  }
}

/** The day a person picked for a truck whose day is marked: that truckload's only. */
export function answerDay(session, destKey, day) {
  return { ...session, days: { ...(session.days || {}), [destKey]: { day, answered: true } } };
}

/**
 * CLEAN — the one rule for what Confirm enters: an SIV to be entered (not left out, not
 * entered yet) with no open fix or check mark, whose second reading is in (or the
 * second reader is off), and whose truck's day is not waiting on a person.
 *
 * @param {object} v     a paper's view (reviewState().view)
 * @param {object} dest  its destination (reviewState().dests)
 */
export function isClean(v, dest) {
  return !v.leftOut && !v.paper.entered && v.blocking.length === 0
    && !SECOND_WAITS.has(v.paper.second?.state)
    && Boolean(dest) && !dest.dayWaiting && Boolean(dest.day);
}

/**
 * Everything the review screen shows, worked out from the session.
 *
 * @param {object} session
 * @param {object} ctx
 * @param {object[]} ctx.truckloads   the Incoming list (server rows and this device's waiting ones)
 * @param {(key)=>object|null} ctx.findDuplicate  an SIV already entered with that Delivery No
 */
export function reviewState(session, { truckloads = [], findDuplicate = null, arCheck = null } = {}) {
  // A Delivery No or Load No one slip from a number the app already knows, put right or
  // asked about (knownNumbers.js) — worked out here, never stored.
  const known = withKnownNumbers(session.papers || [], {
    arCheck, knownLoads: knownLoadNos(session, truckloads), findDuplicate,
  });
  const seenAs = { ...session, papers: known };
  const papers = known.filter((p) => p.kind === 'siv');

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
    // A paper whose last save got no answer may be the very SIV the list now holds under
    // its Delivery No: it is never taken for one entered before. Confirm again asks the
    // server under the same key (deliveries.js), and the server's answer settles it.
    const marks = sivMarks(p, { findDuplicate: p.entered || p.unanswered ? null : findDuplicate, repeatedInSession, joined: session.joined });
    const out = leftOut(p, marks);
    return { paper: p, marks, leftOut: out, blocking: out || p.entered ? [] : blocking(marks) };
  });

  const { dests, destOf } = destinations(seenAs, truckloads);
  truckDays(seenAs, dests, view);
  for (const v of view) {
    const d = dests.get(destOf.get(v.paper.id));
    v.dayWaiting = !v.paper.entered && !v.leftOut && Boolean(d?.dayWaiting);
    v.clean = isClean(v, d);
    // Where it stands against the AR as this device last read it (arStanding.js), or
    // null with no AR on the device.
    v.ar = arStanding(v, { arCheck, truckDay: d?.day || null });
  }
  const toEnter = view.filter((v) => !v.leftOut && !v.paper.entered);
  // A truck marked for its day, once, whatever the number of its SIVs.
  const dayMarks = [...dests.values()].filter((d) => d.dayMark && toEnter.some((v) => d.paperIds.includes(v.paper.id)));
  const unresolved = toEnter.reduce((n, v) => n + v.blocking.length, 0) + dayMarks.length;
  const stillReading = reading(session);
  // A paper whose second reading is not in is not clean: it stays behind, and no longer
  // holds the others.
  const waitingSecond = toEnter.filter((v) => SECOND_WAITS.has(v.paper.second?.state));
  const clean = stillReading ? [] : toEnter.filter((v) => v.clean);

  return {
    view, dests, destOf, dayMarks, setAside: session.setAside || [],
    toEnter, clean, remain: toEnter.length - clean.length, unresolved, stillReading, waitingSecond,
    canConfirm: !stillReading && clean.length > 0,
  };
}

/**
 * Lines across the papers Confirm will enter (the clean ones) whose article has no product
 * yet — or, given one paper's view (Answer on its line), that paper's own, clean or not.
 */
export function matchQuestions(state, only = null) {
  const seen = new Map();
  for (const v of only ? [only] : (state.clean || state.toEnter)) {
    if (v.paper.kind !== 'siv') continue;
    for (const l of filledLines(v.paper.form)) {
      if (l.product_id) continue;
      const key = articleKey(l.article_no) || `${v.paper.id}:${l._key}`;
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
          const key = articleKey(l.article_no) || `${p.id}:${l._key}`;
          return answers[key]
            ? { ...l, product_id: String(answers[key]), match_source: 'asked', _matchKey: articleKey(l.article_no) }
            : l;
        }),
      },
    })),
  };
}

// ── Confirm ─────────────────────────────────────────────────────────────────

// Which SIV a set-aside load manifest goes with: one of its own truck (its Shipment
// Number is their Load No) entered now, else one entered on an earlier Confirm. While
// its truck still has an SIV waiting in the set, none — the Confirm that enters it takes
// the manifest. With no SIV of the set on its number, the first one entered now.
function manifestHome(m, now, session) {
  const mk = paperNumberKey(m.number);
  const own = (x) => mk && paperNumberKey(x.form.load_no) === mk;
  const here = now.find((e) => own(e.paper));
  if (here) return here;
  const truck = (session.papers || []).filter((p) => p.kind === 'siv' && p.target !== 'skip' && own(p));
  const before = truck.find((p) => p.entered?.truckload);
  if (before) {
    const t = before.entered.truckload;
    return { paper: before, target: { id: t.truckload_id ?? null, client_key: t.truckload_key ?? null } };
  }
  return truck.length ? null : (now[0] || null);
}

// A save that threw with no answer in time, or a server error, may have saved the SIV
// (the website's: offline/deliveries.js). "Nothing was saved" and a refusal are settled.
const mayHaveSaved = (err) => !err?.websiteNotSaved
  && (err?.timedOut === true || err?.name === 'AbortError' || Number(err?.status) >= 500);

/**
 * Enter every CLEAN SIV (isClean) — Confirm, the "finalization" — each through the same
 * local-first path as typing it, so each adds its stock exactly as an SIV confirmed today
 * does, and without a connection each waits to sync. Each goes to its own truckload
 * (destinations above); a new truckload starts on its day (truckDays above), its SIVs
 * saying where that day came from. The SIVs that are not clean stay in the set as they
 * are, for the same Confirm once they are; an SIV of a new truck entered on a later tap
 * joins the truckload an earlier tap started (the session keeps its key). Then the
 * photos are kept — a set-aside load manifest's with its own truckload (manifestHome).
 *
 * @param {object} session
 * @param {object} state            reviewState(session, …)
 * @param {object} io
 * @param {Function} io.logSiv       logSivIntoTruckload
 * @param {Function} io.save         persist the session after each paper
 * @param {Function} io.keepPhotos   keep the photos of the entered papers
 * @param {Function} [io.photoIdOf]  (page id) → the server's id of that page's photo, if kept
 * @param {string}   io.profileKey
 * @returns {Promise<{ session, entered, refused, where }>}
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
  const clean = state.clean || state.toEnter;
  const keptBefore = new Set(s.keptPages || []);
  const manifestFor = new Map();
  for (const m of state.setAside || []) {
    const fresh = m.pageIds.filter((id) => !keptBefore.has(id));
    const home = fresh.length ? manifestHome(m, clean, s) : null;
    if (!home || home.paper.entered) continue; // only an SIV entered now can carry it
    manifestFor.set(home.paper.id, [...(manifestFor.get(home.paper.id) || []), ...idsOf(fresh)]);
  }
  let manifestCarry = [];

  for (const v of clean) {
    const p = v.paper;
    const d = state.dests.get(state.destOf.get(p.id));
    const target = await targetFor(d);
    const photoIds = idsOf(p.pageIds);
    const manifestIds = [...new Set([...manifestCarry, ...(manifestFor.get(p.id) || [])])];
    const payload = formToPayload({ ...p.form, received_at: d.day });
    // Where a truckload this SIV starts got its day (migration 060): a first guess the
    // AR may replace, or a person's. Ignored when it joins a truckload that exists, and
    // by an older server.
    if (d.kind === 'new' && d.daySource) payload.day_source = d.daySource;
    if (photoIds.length) payload.photo_ids = photoIds;
    if (manifestIds.length) payload.manifest_photo_ids = manifestIds;
    let result;
    try {
      result = await io.logSiv(payload, target, { profileKey: io.profileKey });
    } catch (err) {
      result = { refused: err?.message || 'It did not save.', unanswered: mayHaveSaved(err) };
    }
    // A refused SIV hands its load manifest's photos on to the next one.
    manifestCarry = result?.refused ? manifestIds : [];
    if (result?.refused) {
      refused.push({ paper: p, reason: result.refused });
      s = await io.save(setPaper(s, p.id, { error: result.refused, unanswered: Boolean(result.unanswered) }));
      continue;
    }
    const where = result?.truckloadFields || {};
    s = await io.save(setPaper(s, p.id, {
      error: null,
      unanswered: false,
      // The form as entered, with any number put right from what the app knows.
      form: p.form,
      known: p.known || null,
      entered: {
        at: new Date().toISOString(), synced: Boolean(result?.synced), delivery_ref: result?.deliveryRef || null,
        truckload: where, dest: { key: d.key, kind: d.kind, number: d.number, day: d.day, daySource: d.daySource || null },
        // It went in agreeing with the AR (arStanding.js): Confirm's result counts these.
        ...(v.ar?.kind === 'agrees' ? { matched_ar: true } : {}),
      },
    }));
    entered.push({ paper: p, dest: d, target: { id: where.truckload_id ?? target.id ?? null, client_key: where.truckload_key ?? target.client_key ?? null } });
    await io.keepPhotos(s.pages.filter((pg) => p.pageIds.includes(pg.id)).map((pg) => {
      const groupPage = (p.pages || []).find((x) => x.id === pg.id);
      return {
        id: pg.id,
        photo: pg.photo,
        added_at: pageAddedAt(s, pg),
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

  // A load manifest photographed with the papers: never entered, its photo kept with its
  // own truckload, on whichever Confirm made it.
  const keptPages = new Set(s.keptPages || []);
  if (entered.length) {
    for (const m of state.setAside || []) {
      const fresh = m.pageIds.filter((id) => !keptPages.has(id));
      const home = fresh.length ? manifestHome(m, entered, s) : null;
      if (!home) continue;
      await io.keepPhotos(s.pages.filter((pg) => fresh.includes(pg.id)).map((pg) => {
        const groupPage = (m.pages || []).find((x) => x.id === pg.id);
        return {
          id: pg.id,
          photo: pg.photo,
          added_at: pageAddedAt(s, pg),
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
  return { session: s, entered: entered.map((e) => e.paper), refused, where: [...byDest.values()] };
}

/** Every SIV of the set entered so far, on any Confirm, and where each went: one line per truckload. */
export function enteredWhere(session) {
  const papers = (session.papers || []).filter((p) => p.kind === 'siv' && p.entered);
  const byDest = new Map();
  for (const p of papers) {
    const d = p.entered.dest || {};
    const key = d.key || `paper:${p.id}`;
    if (!byDest.has(key)) byDest.set(key, { kind: d.kind, number: d.number, day: d.day, sivs: [] });
    byDest.get(key).sivs.push(p.form.delivery_no || '—');
  }
  return { entered: papers, where: [...byDest.values()] };
}

function setPaper(session, id, patch) {
  return { ...session, papers: session.papers.map((p) => (p.id === id ? { ...p, ...patch } : p)) };
}

/** The pages kept with a paper: an entered SIV's, and a load manifest's kept with its truckload. */
export function keptPageIds(session) {
  return new Set([...(session.papers || []).filter((p) => p.entered).flatMap((p) => p.pageIds || []), ...(session.keptPages || [])]);
}

/** Files of pages that were not kept with a paper: refused photos and repeats. */
export function pagesToDiscard(session) {
  const keep = keptPageIds(session);
  return session.pages.filter((pg) => !keep.has(pg.id));
}

// ── Fourteen days (ADR 0023) ────────────────────────────────────────────────
//
// A photo is kept 14 days after the day it was added (utils/photoDays.js), the same for
// a paper not entered yet. On this device a waiting paper goes WITH its photos: a page is
// never taken out of a paper on its own, so no paper is left half there. Each waiting
// paper (an SIV not entered, a load manifest not kept) goes on the day after its OLDEST
// page's fourteenth day; a page in no paper (refused, photographed twice, not read yet)
// on its own. The session says how many photos went (`removed`), and Incoming says so in
// one line. A page already kept with an entered paper is not taken out of the set: its
// file goes with the kept photo's (offline/photoExpiry.js), and it is marked `removed_at`.

/** The moment a page was added: its own, or its session's for a page saved by an older build. */
export const pageAddedAt = (session, page) => page?.added_at || session?.created_at || null;

const earliest = (moments) => moments.filter(Boolean)
  .sort((a, b) => Date.parse(a) - Date.parse(b))[0] || null;

/**
 * The waiting pages of a set, in the groups that go together: each SIV not entered yet
 * (all its pages), each load manifest not kept yet, each page in no paper on its own.
 * @returns {Array<{ ids: string[], paperId?: string, addedAt: string|null }>}
 */
export function waitingGroups(session) {
  const taken = keptPageIds(session);
  const have = new Set((session.pages || []).map((p) => p.id));
  const groups = [];
  const take = (ids, extra = {}) => {
    const mine = (ids || []).filter((id) => have.has(id) && !taken.has(id));
    if (!mine.length) return;
    mine.forEach((id) => taken.add(id));
    groups.push({ ids: mine, ...extra });
  };
  for (const p of session.papers || []) if (!p.entered) take(p.pageIds, { paperId: p.id });
  for (const m of session.setAside || []) take(m.pageIds);
  for (const pg of session.pages || []) take([pg.id]);
  const byId = new Map((session.pages || []).map((p) => [p.id, p]));
  return groups.map((g) => ({ ...g, addedAt: earliest(g.ids.map((id) => pageAddedAt(session, byId.get(id)))) }));
}

/** The last day a waiting paper's photos are kept ('YYYY-MM-DD'), or null. */
export function paperKeptUntil(session, paper) {
  const g = waitingGroups(session).find((x) => x.paperId === paper?.id);
  return g ? keptUntil(g.addedAt) : null;
}

/** The first day any waiting photo of the set goes, as its last kept day ('YYYY-MM-DD'), or null. */
export function sessionKeptUntil(session) {
  const days = waitingGroups(session).map((g) => keptUntil(g.addedAt)).filter(Boolean).sort();
  return days[0] || null;
}

/** The waiting pages whose fourteen days are over at `now`, with their whole paper. */
export function expiringPageIds(session, now = new Date()) {
  return waitingGroups(session).filter((g) => isRemoveDue(g.addedAt, now)).flatMap((g) => g.ids);
}

/** The set without these pages, counting them as removed. Their files are the caller's to delete. */
export function expirePages(session, ids, now = new Date()) {
  if (!ids.length) return session;
  const gone = new Set(ids);
  const next = rebuild({ ...session, pages: session.pages.filter((p) => !gone.has(p.id)) });
  return {
    ...next,
    papers: next.papers.filter((p) => !(p.pageIds || []).some((id) => gone.has(id))),
    removed: { count: (session.removed?.count || 0) + ids.length, at: new Date(now).toISOString() },
  };
}

/** Nothing of the set is left to enter: all that remains is the line saying photos were removed. */
export const onlyRemovedNotice = (session) => Boolean(session?.removed?.count) && waitingGroups(session).length === 0;

/** Everything is entered (or deliberately left out): the session can go. */
export function finished(session, state) {
  return state.toEnter.length === 0 && session.papers.some((p) => p.entered);
}

/**
 * Nothing is left to enter, so the set can be finished (Finish, in place of Confirm):
 * every SIV it holds is entered or left out — already entered elsewhere, read twice, or
 * left out by the person — and no photo is still being read. Unlike `finished`, it does
 * not need an SIV entered: a set holding only an SIV that was entered two days earlier
 * can be closed too.
 */
export function canFinish(session, state) {
  return !state.stillReading && state.toEnter.length === 0 && (session.pages || []).length > 0;
}

/**
 * What closing the set keeps and throws away: the SIVs it entered (they stay, with their
 * photos), the SIVs left out, and the photos kept with no SIV — those are thrown away.
 */
export function setTally(session, state = null) {
  const entered = (session.papers || []).filter((p) => p.kind === 'siv' && p.entered);
  const leftOut = state ? state.view.filter((v) => v.leftOut && !v.paper.entered).map((v) => v.paper) : [];
  const waiting = state ? state.toEnter.map((v) => v.paper) : [];
  return { entered, leftOut, waiting, discard: pagesToDiscard(session) };
}

const sivName = (paper) => {
  const n = String(paper?.form?.delivery_no || '').trim();
  return n ? `SIV ${n}` : 'An SIV with no Delivery No';
};

/**
 * Why Confirm cannot enter anything yet, one plain line per SIV waiting (and per truck
 * whose day is asked), the most useful first: a missing page names the page.
 * @param {object} state  reviewState(…)
 * @returns {string[]}
 */
export function confirmWaitsOn(state) {
  if (state.stillReading) return ['The photos are still being read.'];
  const out = [];
  // Most useful first: a reading to ask for again, a page to photograph, then the rest.
  const rank = (v) => (v.paper.second?.state === 'stopped' ? 0
    : v.blocking.some((m) => m.id === 'pages:missing') ? 1 : 2);
  const toEnter = [...state.toEnter].sort((a, b) => rank(a) - rank(b));
  for (const v of toEnter) {
    if (v.clean) continue;
    const name = sivName(v.paper);
    const st = v.paper.second?.state;
    if (st === 'stopped') { out.push(`${name}: its second reading stopped. Tap “Try again”, or “Go on without the second reading”.`); continue; }
    if (st === 'waiting') { out.push(`${name}: waiting for its second reading.`); continue; }
    const missing = v.blocking.find((m) => m.id === 'pages:missing');
    const pages = missingPages(v.paper.pages || []);
    if (missing && pages.missing.length) {
      const which = pages.missing.length === 1 ? `page ${pages.missing[0]}` : `pages ${pages.missing.join(', ')}`;
      const rest = v.blocking.length - 1;
      out.push(`${name}: ${which} of ${pages.of} is not here${rest > 0 ? `, and ${rest} more ${rest === 1 ? 'thing' : 'things'} to check` : ''}.`);
      continue;
    }
    if (v.blocking.length) { out.push(`${name}: ${v.blocking.length === 1 ? '1 thing' : `${v.blocking.length} things`} to check.`); continue; }
    if (v.dayWaiting && !(state.dayMarks || []).length) out.push(`${name}: the day its truck came.`);
  }
  for (const d of state.dayMarks || []) {
    out.push(`${d.number ? `Load No ${d.number}` : 'An SIV with no Load No'}: pick the day the truck came.`);
  }
  return [...new Set(out)];
}
