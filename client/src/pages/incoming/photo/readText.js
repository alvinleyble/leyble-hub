// What the on-device reader returns, made usable — pure functions, no React.
//
// The reader (Google ML Kit text recognition, run on the device by the TextReader
// bridge, textReader.js) returns lines of text with their boxes, and each line's words
// ("elements") with theirs:
//
//   { w, h, lines: [{ text, box: [left, top, right, bottom], angle,
//                     elements: [{ text, box }] }] }
//
// It returns text, never fields. The placement in sivRead.js and manifestRead.js finds
// the fields by their printed labels and their columns, using the helpers here.
//
// Every amount is held as whole centavos (an integer), never a float — the same rule as
// sivTotals.js. A value that cannot be read is null: blank on the form, never guessed
// and never zero.

import { CUT_MARK, isCutOff } from '../../../utils/paperFigures.js';

// Letters the reader puts where the paper has a digit.
const DIGIT_FIXES = { O: '0', o: '0', D: '0', Q: '0', l: '1', I: '1', '|': '1', i: '1', ']': '1', '[': '1' };

export function fixDigits(s) {
  let out = '';
  for (const c of String(s)) out += DIGIT_FIXES[c] ?? c;
  return out;
}

// Strip any of `chars` from both ends (Python's str.strip(chars)).
function stripChars(s, chars) {
  let a = 0;
  let b = s.length;
  while (a < b && chars.includes(s[a])) a += 1;
  while (b > a && chars.includes(s[b - 1])) b -= 1;
  return s.slice(a, b);
}

// A comma is never taken for the decimal point: on an SIV a comma only ever groups
// thousands, so "6,40" is a figure cut off at the form's edge (parseCutOff), never 6.40.
const MONEY_RE = /^-?\d{1,3}(?:,\d{3})*[.-]\d{2}$|^-?\d+[.-]\d{2}$/;

/**
 * A printed peso amount as read → whole centavos, or null. Tolerates O/l for 0/1, spaces
 * inside the number, and '-' where the paper has the decimal point ("124-0o",
 * "-5, 120-00"). A figure cut off at the form's edge ("6,40", "112,000") is null here,
 * exactly as the server's second reader refuses it (lib/secondReader money()).
 */
export function parseMoney(s) {
  if (s === null || s === undefined) return null;
  let t = fixDigits(stripChars(String(s).trim(), '>< )(|')).replace(/ /g, '');
  if (t.startsWith('--')) t = t.slice(1);
  if (!MONEY_RE.test(t)) return null;
  const neg = t.startsWith('-');
  const body = neg ? t.slice(1) : t;
  const whole = body.slice(0, -3).replace(/,/g, '');
  const cents = body.slice(-2);
  if (!/^\d+$/.test(whole)) return null;
  const v = Number(whole) * 100 + Number(cents);
  return neg ? -v : v;
}

/**
 * A printed peso amount cut off at the form's right edge, as read → its printed text
 * with CUT_MARK at the end ("-6,40…", "155,20…", "112,000…"), or null. It has a comma or
 * a dot, but does not end in ".dd", or its last comma group is not three digits. Never a
 * number (utils/paperFigures.js): it is kept only to check a worked-out figure against.
 */
export function parseCutOff(s) {
  if (s === null || s === undefined) return null;
  let t = fixDigits(stripChars(String(s).trim(), '>< )(|')).replace(/ /g, '');
  if (t.startsWith('--')) t = t.slice(1);
  if (parseMoney(t) !== null || !/[,.]/.test(t)) return null;
  const value = `${t}${CUT_MARK}`;
  return isCutOff(value) ? value : null;
}

/** A printed amount as read: whole centavos, a cut-off figure's text (parseCutOff), or null. */
export const readFigure = (s) => parseMoney(s) ?? parseCutOff(s);

/** A whole count as read (cases, a page number) → number, or null. Up to 5 digits. */
export function parseCount(s) {
  if (s === null || s === undefined) return null;
  const t = fixDigits(stripChars(String(s).trim(), '><')).replace(/ /g, '');
  return /^\d{1,5}$/.test(t) ? Number(t) : null;
}

export function levenshtein(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i];
    for (let j = 1; j <= b.length; j += 1) {
      cur.push(Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] !== b[j - 1] ? 1 : 0)));
    }
    prev = cur;
  }
  return prev[b.length];
}

/** The letters of `text`, lower-cased, within `k` edits of `word`. */
export function fuzzy(text, word, k) {
  const t = String(text).toLowerCase().replace(/[^a-z]/g, '');
  return levenshtein(t, word) <= k;
}

// ── Geometry ────────────────────────────────────────────────────────────────

/** A rotation of the page by `thetaDeg`, so text runs left to right. */
export function makeRotation(thetaDeg) {
  const th = (thetaDeg * Math.PI) / 180;
  const c = Math.cos(th);
  const s = Math.sin(th);
  const rot = (x, y) => [x * c + y * s, -x * s + y * c];
  rot.quarter = (((Math.round(thetaDeg / 90)) % 4) + 4) % 4;
  rot.theta = thetaDeg;
  return rot;
}

/** A word or a line, with its centre and size in the upright frame. */
export function makeToken(text, box, rot, line) {
  const cx = (box[0] + box[2]) / 2;
  const cy = (box[1] + box[3]) / 2;
  const bw = box[2] - box[0];
  const bh = box[3] - box[1];
  const [x, y] = rot(cx, cy);
  const even = rot.quarter % 2 === 0;
  return { text, x, y, h: even ? bh : bw, w: even ? bw : bh, line };
}

const centre = (box) => [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2];

/**
 * The rotation that makes words within a line run left to right: the lines' median angle
 * or its opposite, whichever puts more neighbouring words in reading order.
 */
export function orient(lines) {
  const angles = lines.map((l) => Number(l.angle) || 0).sort((a, b) => a - b);
  const med = angles.length ? angles[Math.floor(angles.length / 2)] : 0;
  let best = null;
  for (const cand of [med, -med]) {
    const r = makeRotation(cand);
    let good = 0;
    let total = 0;
    for (const l of lines) {
      const els = l.elements || [];
      for (let i = 0; i + 1 < els.length; i += 1) {
        const [xa] = r(...centre(els[i].box));
        const [xb] = r(...centre(els[i + 1].box));
        total += 1;
        if (xb > xa) good += 1;
      }
    }
    const score = total ? good / total : 0;
    if (best === null || score > best.score) best = { score, theta: cand };
  }
  return makeRotation(best.theta);
}

const NUMLIKE = /^[-\d,.Oo]+$/;
const LEADING_DIGITS = /^-?\d[\d,]*$/;

/**
 * Word tokens, with neighbouring words of one line joined when together they make one
 * number ("89," + "600.00"; "10423" + "8" when that makes a long number).
 */
export function wordTokens(lines, rot) {
  const toks = [];
  lines.forEach((l, i) => {
    const els = (l.elements && l.elements.length) ? l.elements : [{ text: l.text, box: l.box }];
    const merged = [];
    for (const e of els) {
      const prev = merged[merged.length - 1];
      if (prev) {
        const joined = prev.text + e.text;
        const numlike = NUMLIKE.test(fixDigits(prev.text)) && NUMLIKE.test(fixDigits(e.text));
        // "155," + "20": one figure cut off at the edge, joined like a whole one.
        const asMoney = parseMoney(joined) !== null || (/,$/.test(prev.text) && parseCutOff(joined) !== null);
        const longNumber = LEADING_DIGITS.test(fixDigits(prev.text)) && !asMoney
          && /^\d+$/.test(fixDigits(joined)) && fixDigits(joined).length >= 7;
        if (numlike && (asMoney || longNumber)) {
          const b1 = prev.box;
          const b2 = e.box;
          merged[merged.length - 1] = {
            text: joined,
            box: [Math.min(b1[0], b2[0]), Math.min(b1[1], b2[1]), Math.max(b1[2], b2[2]), Math.max(b1[3], b2[3])],
          };
          continue;
        }
      }
      merged.push({ text: e.text, box: e.box });
    }
    for (const e of merged) toks.push(makeToken(e.text, e.box, rot, i));
  });
  return toks;
}

export function lineTokens(lines, rot) {
  return lines.map((l, i) => makeToken(l.text, l.box, rot, i));
}

export function median(values) {
  const s = [...values].sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : null;
}

export const nearestX = (cands, x) => (cands.length
  ? cands.reduce((best, t) => (Math.abs(t.x - x) < Math.abs(best.x - x) ? t : best))
  : null);

export const byY = (a, b) => a.y - b.y;

/** The lines the reader found, with blank ones left out. */
export const readLines = (doc) => (doc?.lines || []).filter((l) => String(l.text || '').trim());

/** All the read text, one line per line, for label searches. */
export const readTextOf = (lines) => lines.map((l) => l.text).join('\n');

/** "Page 1 of 2", read from anywhere on the page → { n, of } or null. */
export function readPageCounter(text) {
  const m = /Page\s*[:;.]?\s*(\d)\s*of\s*(\d)/i.exec(text);
  return m ? { n: Number(m[1]), of: Number(m[2]) } : null;
}

/** A read figure → the text the SIV form holds: centavos as "1234.50", a cut-off figure as read. */
export const figureText = (v) => (typeof v === 'string' ? v : centsText(v));

/** The size of a read figure (a discount is printed negative): centavos, or a cut-off figure without its sign. */
export const figureAbs = (v) => (typeof v === 'string' ? v.replace(/^-/, '') : (v === null || v === undefined ? v : Math.abs(v)));

/** Centavos → "1234.50", the text the SIV form holds. */
export function centsText(cents) {
  if (cents === null || cents === undefined) return null;
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}
