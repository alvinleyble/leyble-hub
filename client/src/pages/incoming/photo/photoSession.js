// A truckload's papers by photo, from the photos to Confirm — the logic behind the photo
// screens (PhotoFillScreen.jsx), with no React in it.
//
//   1. photos in (camera or picked, several at once, any order), every one read whatever
//      its size; a small one's paper says to check the figures (textReader.js)
//   2. each photo read on the device, one at a time, with progress; a page that is
//      neither an SIV nor a load manifest is refused
//   3. the pages joined into papers (truckloadRead.js) and marked (reviewMarks.js)
//   4. one Confirm enters every SIV and the load manifest through the same local-first
//      paths as typing them (offline/truckloads.js), keeps the photos, and marks the
//      truckload Complete when its papers are all in or the person accepts the gaps
//
// The session is saved after every step (offline/paperPhotos.js), so leaving the screen
// or closing the app in the middle loses nothing.

import { paperNumberKey } from '../../../utils/sivTotals.js';
import { computeTruckloadCheck, describeGaps } from '../../../utils/truckloadCheck.js';
import { filledLines, formToPayload } from '../sivForm.js';
import { filledManifestLines, manifestFormToPayload } from '../manifestForm.js';
import { placeSivPage } from './sivRead.js';
import { pageKind, placeManifestPage } from './manifestRead.js';
import { buildReviewPapers } from './truckloadRead.js';
import { blocking, leftOut, manifestMarks, sivMarks } from './reviewMarks.js';
import { readPhoto, removePhoto } from './textReader.js';
import { newId } from '../../../offline/paperPhotos.js';

const today = () => new Date().toLocaleDateString('en-CA');
const dayOf = (v) => {
  if (!v) return today();
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? today() : d.toLocaleDateString('en-CA');
};

/**
 * A new session.
 * @param {object} [target]  the truckload the photos are for, when started inside one:
 *        a list row ({ id } on the server, or a `_local` row with its client_key). Left
 *        out when started from the Incoming list: the papers then join the truckload on
 *        the list that has their number, or start a new one.
 */
export function newSession(target = null) {
  let t;
  if (target && !target._local && target.id && !String(target.id).startsWith('local-')) {
    t = { kind: 'existing', id: target.id };
  } else if (target?.client_key) {
    t = { kind: 'local', client_key: target.client_key };
  } else {
    t = { kind: 'new', client_key: newId('tl') };
  }
  return {
    id: newId('ps'),
    created_at: new Date().toISOString(),
    target: t,
    day: dayOf(target?.received_at),
    pages: [],
    papers: [],
    repeats: [],
    acceptGaps: false,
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
  return {
    ...session,
    pages: session.pages.map((p) => (again(p) ? { ...p, state: 'waiting', refusal: null } : p)),
  };
}

/**
 * Read every waiting page, one at a time, oldest first.
 *
 * Works on the LATEST session through `io`, never on a copy it took at the start, so
 * photos added while it reads are read too and nothing done meanwhile is overwritten:
 *   io.get()        the session as it is now
 *   io.update(fn)   apply fn to the session as it is now, persist it, redraw
 */
export async function readWaiting(io, { read = readPhoto, place = placePage } = {}) {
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
    await io.update((s) => rebuild(setPage(s, page.id, next)));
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

/** Rebuild the papers from the read pages, keeping the person's work on unchanged ones. */
export function rebuild(session) {
  const { papers, repeats } = buildReviewPapers(session.pages, session.papers);
  return { ...session, papers, repeats };
}

/** Take a page out (the person removed a photo). Its file is deleted. */
export async function removePage(session, pageId) {
  const page = session.pages.find((p) => p.id === pageId);
  if (page) await removePhoto(page.photo?.path);
  return rebuild({ ...session, pages: session.pages.filter((p) => p.id !== pageId) });
}

export const reading = (session) => session.pages.some((p) => p.state === 'waiting' || p.state === 'reading');

// ── The review ──────────────────────────────────────────────────────────────

const numberKeysOf = (t) => [t.shipment_no, t.number_key, ...(t.sivs || []).map((s) => s.load_no)]
  .map(paperNumberKey).filter(Boolean);

const mostCommon = (keys) => {
  const n = new Map();
  for (const k of keys) n.set(k, (n.get(k) || 0) + 1);
  let best = null;
  for (const [k, c] of n) if (!best || c > best[1]) best = [k, c];
  return best ? best[0] : null;
};

/** The SIV papers and the manifest paper, as plain papers for the check. */
const sivForCheck = (p) => ({
  id: p.id, delivery_no: p.form.delivery_no, load_no: p.form.load_no,
  items: filledLines(p.form).map((l) => ({ article_no: l.article_no, description: l.description, cases: Number(l.cases) || 0 })),
});
const manifestForCheck = (p) => ({
  shipment_no: p.form.shipment_no,
  lines: filledManifestLines(p.form).map((l) => ({ article_no: l.article_no, description: l.description, cases: Number(l.cases) || 0 })),
});

/**
 * Everything the review screen shows, worked out from the session.
 *
 * @param {object} session
 * @param {object} ctx
 * @param {object[]} ctx.truckloads   the Incoming list (server rows and this device's waiting ones)
 * @param {object|null} ctx.existing  the target truckload's papers when it already exists:
 *                                    { manifest, sivs } (sivs with their items)
 * @param {(key)=>object|null} ctx.findDuplicate  an SIV already entered with that Delivery No
 * @param {Map} [ctx.matches]         remembered article matches (articleMatches.js)
 */
export function reviewState(session, { truckloads = [], existing = null, findDuplicate = null } = {}) {
  const papers = session.papers || [];
  const manifests = papers.filter((p) => p.kind === 'manifest');
  const sivs = papers.filter((p) => p.kind === 'siv');

  // Which truckload these papers go into.
  let target = session.target;
  const readManifestKey = paperNumberKey(manifests.find((p) => p.target === 'this')?.form.shipment_no);
  const readLoadKey = mostCommon(sivs.map((p) => paperNumberKey(p.form.load_no)).filter(Boolean));
  let joined = null;
  if (target.kind === 'new') {
    const key = readManifestKey || readLoadKey;
    joined = key ? truckloads.find((t) => t.status !== 'voided' && !(t._local && t.client_key === target.client_key)
      && numberKeysOf(t).includes(key)) : null;
    if (joined) {
      target = joined._local ? { kind: 'local', client_key: joined.client_key, joined: true } : { kind: 'existing', id: joined.id, joined: true };
    }
  }
  const row = target.kind === 'existing'
    ? truckloads.find((t) => String(t.id) === String(target.id)) || null
    : truckloads.find((t) => t._local && t.client_key === target.client_key) || null;

  const existingManifest = existing?.manifest || null;
  const truckKey = paperNumberKey(existingManifest?.shipment_no) || readManifestKey
    || paperNumberKey(row?.shipment_no) || mostCommon([
      ...(existing?.sivs || []).map((s) => paperNumberKey(s.load_no)), ...sivs.map((p) => paperNumberKey(p.form.load_no)),
    ].filter(Boolean));

  // An SIV read twice under one Delivery No after a correction: the later one waits.
  const seen = new Map();
  const repeatedInSession = new Set();
  for (const p of sivs) {
    if (p.entered) continue;
    const k = paperNumberKey(p.form.delivery_no);
    if (!k) continue;
    if (seen.has(k)) repeatedInSession.add(p.id); else seen.set(k, p.id);
  }

  let manifestTaken = Boolean(existingManifest);
  const view = papers.map((p) => {
    let marks;
    if (p.kind === 'siv') {
      marks = sivMarks(p, {
        findDuplicate: p.entered ? null : findDuplicate,
        repeatedInSession,
        truckKey,
      });
    } else {
      const key = paperNumberKey(p.form.shipment_no);
      const otherTruck = Boolean(truckKey && key && key !== truckKey);
      const alreadyHasManifest = !otherTruck && manifestTaken && p.target === 'this' && !p.entered;
      if (!otherTruck && p.target === 'this' && !p.entered) manifestTaken = true;
      marks = manifestMarks(p, { alreadyHasManifest, otherTruck });
    }
    const out = leftOut(p, marks);
    return { paper: p, marks, leftOut: out, blocking: out || p.entered ? [] : blocking(marks) };
  });

  const goingHere = view.filter((v) => !v.leftOut && v.paper.target === 'this');
  const checkManifest = existingManifest
    || (goingHere.find((v) => v.paper.kind === 'manifest') ? manifestForCheck(goingHere.find((v) => v.paper.kind === 'manifest').paper) : null);
  const checkSivs = [
    ...(existing?.sivs || []),
    ...goingHere.filter((v) => v.paper.kind === 'siv' && !v.paper.entered).map((v) => sivForCheck(v.paper)),
  ];
  const check = computeTruckloadCheck({ manifest: checkManifest, sivs: checkSivs });
  const gaps = describeGaps(check);
  const toEnter = view.filter((v) => !v.leftOut && !v.paper.entered);
  const unresolved = toEnter.reduce((n, v) => n + v.blocking.length, 0);
  const stillReading = reading(session);

  return {
    target, joined, row, truckKey, view, check, gaps,
    toEnter, unresolved, stillReading,
    canConfirm: !stillReading && toEnter.length > 0 && unresolved === 0,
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
 * Enter everything: the load manifest first (it names the truck), then each SIV — each
 * through the same local-first path as typing it, so each adds its stock exactly as an
 * SIV confirmed today does, and without a connection each waits to sync. Then the photos
 * are kept, and the truckload is marked Complete when its papers are all in or the
 * person accepted the gaps — that needs a connection and every paper synced.
 *
 * @param {object} session
 * @param {object} state            reviewState(session, …)
 * @param {object} io
 * @param {Function} io.logManifest  logManifestLocalFirst
 * @param {Function} io.logSiv       logSivIntoTruckload
 * @param {Function} io.save         persist the session after each paper
 * @param {Function} io.keepPhotos   keep the photos of the entered papers
 * @param {Function} io.complete     (truckloadRef, { acceptGaps, gaps }) → { complete, reason }
 * @param {string}   io.profileKey
 * @returns {Promise<{ session, entered, refused, complete, reason }>}
 */
export async function confirmSession(session, state, io) {
  let s = session;
  const entered = [];
  const refused = [];
  const ordered = [...state.toEnter].sort((a, b) => (a.paper.kind === 'manifest' ? -1 : 0) - (b.paper.kind === 'manifest' ? -1 : 0));

  // The truckload for papers staying on it; a new one per other truck's number.
  const here = state.target.kind === 'existing'
    ? { id: state.target.id }
    : { _local: true, client_key: state.target.client_key, received_at: s.day,
        number_hint: state.truckKey || undefined };
  const others = new Map();
  const targetFor = (p) => {
    if (p.target === 'this') return here;
    if (p.target?.truckload_id) return { id: p.target.truckload_id };
    const number = p.kind === 'siv' ? p.form.load_no : p.form.shipment_no;
    const key = paperNumberKey(number) || p.id;
    if (!others.has(key)) others.set(key, { _local: true, client_key: newId('tl'), received_at: s.day, number_hint: number || undefined });
    return others.get(key);
  };

  for (const v of ordered) {
    const p = v.paper;
    const target = targetFor(p);
    let result;
    try {
      if (p.kind === 'manifest') {
        result = await io.logManifest(manifestFormToPayload(p.form), target, { profileKey: io.profileKey });
      } else {
        result = await io.logSiv(formToPayload({ ...p.form, received_at: s.day }), target, { profileKey: io.profileKey });
      }
    } catch (err) {
      result = { refused: err?.message || 'It did not save.' };
    }
    if (result?.refused) {
      refused.push({ paper: p, reason: result.refused });
      s = await io.save(setPaper(s, p.id, { error: result.refused }));
      continue;
    }
    const where = result?.truckloadFields || {};
    s = await io.save(setPaper(s, p.id, {
      error: null,
      entered: { at: new Date().toISOString(), synced: Boolean(result?.synced), delivery_ref: result?.deliveryRef || null, truckload: where },
    }));
    entered.push(p);
    await io.keepPhotos(s.pages.filter((pg) => p.pageIds.includes(pg.id)).map((pg) => {
      const groupPage = (p.pages || []).find((x) => x.id === pg.id);
      return {
        id: pg.id,
        photo: pg.photo,
        page: { n: groupPage?.n ?? null, of: groupPage?.of ?? null },
        paper: p.kind === 'siv'
          ? { kind: 'siv', number: p.form.delivery_no, delivery_ref: result?.deliveryRef || null }
          : { kind: 'manifest', number: p.form.shipment_no },
        truckload: {
          id: where.truckload_id ?? target.id ?? null,
          client_key: where.truckload_key ?? target.client_key ?? null,
          number: p.kind === 'siv' ? (p.form.load_no || state.truckKey) : p.form.shipment_no,
        },
      };
    }));
  }

  let complete = false;
  let reason = null;
  if (!refused.length && entered.some((p) => p.target === 'this')) {
    const wantComplete = state.check.allAgree || (s.acceptGaps && state.gaps.length > 0);
    if (wantComplete) {
      try {
        const res = await io.complete(here, { acceptGaps: state.gaps.length > 0, gaps: state.gaps });
        complete = Boolean(res?.complete);
        reason = res?.reason || null;
      } catch (err) {
        reason = err?.message || 'not-confirmed';
      }
    } else {
      reason = 'gaps';
    }
  }
  return { session: s, entered, refused, complete, reason };
}

function setPaper(session, id, patch) {
  return { ...session, papers: session.papers.map((p) => (p.id === id ? { ...p, ...patch } : p)) };
}

/** Files of pages that were not kept with a paper: refused photos and repeats. */
export function pagesToDiscard(session) {
  const keep = new Set(session.papers.filter((p) => p.entered).flatMap((p) => p.pageIds));
  return session.pages.filter((pg) => !keep.has(pg.id));
}

/** Everything is entered (or deliberately left out): the session can go. */
export function finished(session, state) {
  return state.toEnter.length === 0 && session.papers.some((p) => p.entered);
}
