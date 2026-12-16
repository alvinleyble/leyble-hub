// What was picked, checked while the papers are still at hand — pure functions, no React.
//
// Right after the chosen photos are read by the tablet (the second reader is not waited
// for), the photo screen shows ONE summary at the top: what needs doing now, most useful
// first, then one line for the rest. Every line is worked out from what the screen already
// holds — the session's pages, reviewState()'s papers and marks, the joining's repeats —
// and is never stored:
//
//   missing   an SIV with a page not here (its "Page n of n"), with what is here
//   unread    a photo read as neither an SIV nor a load manifest
//   poor      an SIV photo that read too little of the form's fixed layout, or whose
//             printed block runs off the photo where the form has a margin (readQuality)
//   entered   an SIV already entered, left out
//   repeat    a page chosen twice, counted once
//   ready     how many SIVs and load manifests were read and wait for review, and —
//             with the AR on the device — how many of them agree with it and need no
//             look (arStanding.js)
//
// It never blocks reviewing or Confirm, and each card keeps its own lines.

import { plural } from '../truckloadStatus.js';
import { hasPhrase, labelLetters, makeRotation, orient, readLines, readPageCounter } from './readText.js';
import { missingPages } from './truckloadRead.js';

// ── A poor photo, from what the tablet's reader already gives ───────────────────
//
// ML Kit gives no confidence, only the text it found and where. Three things in that
// tell a poor photo from a good one, with no image processing:
//   1. how much text it found (lines, characters) — kept for the record;
//   2. how many of the labels every SIV page prints it recognised: the title, the six
//      header labels and the five column headings of the item table (sivRead.js);
//   3. whether the printed block runs to the photo's edge on a side where the form has a
//      margin: the left, the top or the bottom. Never the right: the paper often prints
//      its figures past the form's right edge ("6,40…"), and that is not a bad photo.
//
// The synthetic papers (test/fixtures/syntheticPapers.mjs) read all 12 labels, through a
// pen mark, turned or with a slipped label. A page is an SIV at all from two SIV-only
// phrases (manifestRead.js pageKind), so a page with fewer than half the labels was told
// from the rest of the form only by a few words: that is a photo the reader could hardly
// read. Kept cautious on purpose: a photo is called out only when its own values were
// not all read AND its SIV still has something open to check.

// The fixed layout every SIV page prints, each read with the reader's slips allowed.
// The short ones (Date, Page) are matched only exactly, so stray text is not taken for them.
const SIV_LAYOUT = ['Delivery Receipt', 'Delivery No', 'Ord.No', 'Load No', 'Date', 'Payment terms', 'Page',
  'Article', 'Description', 'Quantity', 'Unit Price', 'Amount'];
const slipsFor = (label) => (labelLetters(label).length < 6 ? 0 : undefined);

/** Fewer layout labels than this, of the 12, and the photo is hard to read. */
export const LAYOUT_LABELS_MIN = 6;

// How near the photo's edge the printed block may come on a side with a margin before it
// is cut off: half a percent of the photo across that way, and never under 2 px. A page
// photographed on a table has the table all round it; a close-cropped one still keeps the
// form's own margin.
const EDGE_SHARE = 0.005;

/**
 * What one read says about how well the photo read.
 * @param {object} doc  the reader's answer ({ w, h, lines })
 * @returns {{ lines, chars, labels: { found, of }, cut: string[] }}
 *   `cut`: the sides ('left', 'top', 'bottom') where the text runs to the photo's edge
 */
export function readQuality(doc) {
  const lines = readLines(doc);
  let found = 0;
  for (const label of SIV_LAYOUT) {
    const k = slipsFor(label);
    const hit = label === 'Page'
      ? Boolean(readPageCounter(lines.map((l) => l.text).join('\n'))) || lines.some((l) => hasPhrase(l.text, label, 0))
      : lines.some((l) => hasPhrase(l.text, label, k));
    if (hit) found += 1;
  }
  return {
    lines: lines.length,
    chars: lines.reduce((n, l) => n + String(l.text).replace(/\s/g, '').length, 0),
    labels: { found, of: SIV_LAYOUT.length },
    cut: cutSides(doc, lines),
  };
}

// The sides of the upright page where the text reaches the photo's edge. Turned by
// whole quarters only (the page's own small tilt is left alone), so the photo's frame
// stays a rectangle.
function cutSides(doc, lines) {
  const w = Number(doc?.w) || 0;
  const h = Number(doc?.h) || 0;
  const boxed = lines.filter((l) => Array.isArray(l.box) && l.box.length === 4);
  if (!w || !h || !boxed.length) return [];
  const rot = makeRotation(orient(boxed).quarter * 90);
  const extent = (pts) => {
    const xs = pts.map(([x]) => x);
    const ys = pts.map(([, y]) => y);
    return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  };
  const corners = ([l, t, r, b]) => [[l, t], [r, t], [l, b], [r, b]].map(([x, y]) => rot(x, y));
  const frame = extent(corners([0, 0, w, h]));
  const text = extent(boxed.flatMap((l) => corners(l.box)));
  const near = (gap, across) => gap <= Math.max(2, EDGE_SHARE * across);
  const across = { x: frame.x1 - frame.x0, y: frame.y1 - frame.y0 };
  const out = [];
  if (near(text.y0 - frame.y0, across.y)) out.push('top');
  if (near(text.x0 - frame.x0, across.x)) out.push('left');
  if (near(frame.y1 - text.y1, across.y)) out.push('bottom');
  return out;
}

const has = (v) => v !== null && v !== undefined && v !== '';

/**
 * Were all of this SIV page's values read? The header's numbers, date, terms and page
 * counter; every item's cases, price and amount (a figure cut off at the edge counts as
 * read: it is kept as printed); the summary's Products and Total where the summary is on
 * this page; each EMPTIES row's DEL, NET and deposit.
 */
export function pageValuesAllRead(placed) {
  const h = placed?.header || {};
  if (!has(h.delivery_no) || !has(h.load_no) || !has(h.date) || !has(h.terms_days) || !h.page) return false;
  if (!placed.found?.items || !(placed.items || []).length) return false;
  if (placed.items.some((it) => !has(it.cases) || !has(it.unit_price) || !has(it.amount))) return false;
  if (placed.found.summary && (!has(placed.summary?.total) || !has(placed.summary?.products))) return false;
  if ((placed.empties?.rows || []).some((r) => !has(r.del) || !has(r.net) || !has(r.deposit))) return false;
  return true;
}

/**
 * Is this read SIV page a poor photo? → { why: 'hard' } (read too little of the form's
 * layout), { why: 'cut', sides } (runs off the photo on a side with a margin), or null.
 * A page read by an older build carries no quality and is never called out; nor is one
 * whose values were all read.
 */
export function poorPhoto(page) {
  const q = page?.quality;
  if (!q || page.state !== 'read' || page.kind !== 'siv') return null;
  if (pageValuesAllRead(page.placed)) return null;
  if (q.labels && q.labels.found < LAYOUT_LABELS_MIN) return { why: 'hard' };
  const sides = (q.cut || []).filter((s) => s !== 'right');
  if (sides.length) return { why: 'cut', sides };
  return null;
}

// ── The summary ───────────────────────────────────────────────────────────────

const sivName = (paper) => {
  const n = String(paper?.form?.delivery_no || '').trim();
  return n ? `SIV ${n}` : 'An SIV with no Delivery No';
};

/**
 * The summary of what was picked, most useful first.
 * @param {object} session  the photo session
 * @param {object} state    reviewState(session, …)
 * @returns {Array<object>} items, each { kind, key, … }; the last is always `ready`
 */
export function chosenCheck(session, state) {
  const pages = session?.pages || [];
  const photoNo = new Map(pages.map((p, i) => [p.id, i + 1]));
  const byId = new Map(pages.map((p) => [p.id, p]));
  const toEnter = state?.toEnter || [];
  const items = [];

  // An SIV with a page not here: which, with what is here.
  const called = new Set();
  for (const v of toEnter) {
    if (!v.marks.some((m) => m.id === 'pages:missing' && !m.resolved)) continue;
    const mp = missingPages(v.paper.pages || []);
    if (!mp.missing.length) continue;
    called.add(v.paper.id);
    items.push({
      kind: 'missing', key: `missing:${v.paper.id}`, paperId: v.paper.id, name: sivName(v.paper),
      have: (v.paper.pages || []).map((p) => p.n).filter(Boolean).sort((a, b) => a - b), missing: mp.missing, of: mp.of,
    });
  }

  // A photo that is neither paper.
  for (const pg of pages) {
    if (pg.state !== 'refused' && pg.state !== 'failed') continue;
    items.push({ kind: 'unread', key: `unread:${pg.id}`, pageId: pg.id, photo: photoNo.get(pg.id), source: pg.source, failed: pg.state === 'failed' });
  }

  // A photo that read poorly, of an SIV still to enter that has something open.
  for (const v of toEnter) {
    if (!v.blocking.length) continue;
    for (const id of v.paper.pageIds || []) {
      const pg = byId.get(id);
      const poor = poorPhoto(pg);
      if (!poor) continue;
      called.add(v.paper.id);
      items.push({ kind: 'poor', key: `poor:${id}`, pageId: id, photo: photoNo.get(id), source: pg.source, name: sivName(v.paper), ...poor });
    }
  }

  // An SIV already entered: when, and that it is left out.
  for (const v of state?.view || []) {
    if (v.paper.entered) continue;
    const dup = v.marks.find((m) => m.type === 'duplicate' && m.already);
    if (!dup) continue;
    items.push({ kind: 'entered', key: `entered:${v.paper.id}`, paperId: v.paper.id, name: sivName(v.paper), on: dup.already.on || null });
  }

  // A page chosen twice: counted once.
  for (const r of session?.repeats || []) {
    if (r.kind !== 'siv') continue;
    items.push({ kind: 'repeat', key: `repeat:${r.pageId}`, pageId: r.pageId, number: r.number || '', n: r.n ?? null, source: byId.get(r.pageId)?.source });
  }

  // The rest.
  const manifests = (state?.setAside || []).length;
  items.push({
    kind: 'ready', key: 'ready',
    sivs: toEnter.filter((v) => !called.has(v.paper.id)).length,
    agree: toEnter.filter((v) => !called.has(v.paper.id) && v.ar?.kind === 'agrees').length,
    more: called.size > 0,
    manifests,
    entered: (session?.papers || []).some((p) => p.entered),
  });
  return items;
}

const andList = (xs) => (xs.length <= 1 ? String(xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const pagesWords = (ns) => `${ns.length === 1 ? 'page' : 'pages'} ${andList(ns)}`;
const SIDE_WORDS = { top: 'the top', left: 'the left side', bottom: 'the bottom' };
const again = (source) => (source === 'camera' ? 'Take' : 'Choose');

// How many of the SIVs read agree with the AR and need no look.
function agreeWords(agree, sivs) {
  if (!agree) return '';
  if (agree === sivs) return sivs === 1 ? ' It matches the AR and needs no look.' : ' All of them match the AR and need no look.';
  return agree === 1 ? ' 1 matches the AR and needs no look.' : ` ${agree} match the AR and need no look.`;
}

/**
 * The words of one summary item.
 * @returns {{ title?: string, text: string, action?: string }}
 *   `title` names the photo, `action` is the main button's words
 */
export function checkWords(item) {
  switch (item.kind) {
    case 'missing': {
      const here = item.have.length ? `${pagesWords(item.have)} of ${item.of} ${item.have.length === 1 ? 'is' : 'are'} here, ` : '';
      return {
        text: `${item.name}: ${here}${pagesWords(item.missing)} ${item.missing.length === 1 ? 'is' : 'are'} missing.`,
        action: `Add ${pagesWords(item.missing)}`,
      };
    }
    case 'unread':
      return {
        title: `Photo ${item.photo}`,
        text: item.failed ? 'This photo could not be read.' : 'This photo could not be read as an SIV or a load manifest.',
        action: `${again(item.source)} it again`,
      };
    case 'poor':
      return {
        title: `Photo ${item.photo} · ${item.name}`,
        text: item.why === 'cut'
          ? `This photo cuts off ${andList(item.sides.map((s) => SIDE_WORDS[s] || s))} of the page. ${again(item.source)} one with the whole page.`
          : `This photo is hard to read. ${again(item.source)} a sharper one.`,
        action: `${again(item.source)} it again`,
      };
    case 'entered':
      return { text: `${item.name} was already entered${item.on ? ` on ${item.on}` : ''}. It is left out.` };
    case 'repeat':
      return {
        text: `SIV ${item.number}${item.n ? `, page ${item.n},` : ''} was ${item.source === 'camera' ? 'photographed' : 'chosen'} twice. It is counted once.`,
      };
    case 'ready': {
      const parts = [];
      if (item.sivs) parts.push(plural(item.sivs, item.more ? 'more SIV' : 'SIV', item.more ? 'more SIVs' : 'SIVs'));
      if (item.manifests) parts.push(plural(item.manifests, 'load manifest'));
      const agree = agreeWords(item.agree, item.sivs);
      if (parts.length) return { text: `Read and ready to review: ${parts.join(' and ')}.${agree}` };
      return { text: item.entered ? 'Nothing left to review.' : (item.more ? 'Nothing else was read.' : 'No SIV or load manifest was read.') };
    }
    default:
      return { text: '' };
  }
}

/** True when the summary has nothing to say but its one line. */
export const allWell = (items) => items.every((i) => i.kind === 'ready');

