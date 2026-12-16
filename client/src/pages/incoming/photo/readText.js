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

// ── Printed labels, read with the slips a camera reader makes ──────────────────
//
// A label is compared by its letters only, lower-cased, with the characters the reader
// confuses for one another made one ("0" "o" "q" → o; "1" "l" "i" "|" "!" → l; "5" "s"
// → s), so "Load N0", "Dellvery No" and "Delivery No" are the same letters. What is left
// is counted in edits: one or two wrong, missing or extra letters ("Delivery Wo").
//
// Tolerance never swaps one label for another: a label is decided by the best match
// among every label the paper prints there (`known`), and only when that best match is
// closer than any other label's. Of two labels equally close, neither is taken.

const LOOK_ALIKE = { 0: 'o', q: 'o', 1: 'l', i: 'l', '|': 'l', '!': 'l', 5: 's' };

/**
 * The letters of printed text as a label is compared: lower-cased, look-alikes made one,
 * anything else left out. A word with no letter in it (a number, a date) is left out
 * whole, and so is a run of two or more digits, so only a stray look-alike inside a
 * word counts as a letter.
 */
export function labelLetters(text) {
  return String(text ?? '').split(/\s+/).map((w) => {
    if (!/[A-Za-z]/.test(w)) return '';
    let out = '';
    for (const ch of w.replace(/\d{2,}/g, '').toLowerCase()) {
      const c = LOOK_ALIKE[ch] ?? ch;
      if (c >= 'a' && c <= 'z') out += c;
    }
    return out;
  }).join('');
}

/** How many slips a label of these letters may carry: two for a long one, else one. */
export const labelTolerance = (letters) => (letters.length >= 8 ? 2 : 1);

/**
 * The fewest edits that make the END of the printed words into `label`. A label after
 * another word ("Bill to No" ends in "to No") is weighed from each word on; one glued to
 * the word before it ("OutletNoDelivery No") counts the cut inside a word as one slip
 * more, so "Lord No" is as close to "Load No" as to "Ord.No" — and neither is taken.
 */
function endDistance(printed, label) {
  const words = String(printed ?? '').split(/\s+/).map(labelLetters);
  const letters = words.join('');
  const starts = new Set();
  let at = 0;
  for (const w of words) { starts.add(at); at += w.length; }
  let best = levenshtein(letters, label);
  for (let i = 1; i < letters.length; i += 1) {
    if (letters.length - i < label.length - 2) break;
    best = Math.min(best, levenshtein(letters.slice(i), label) + (starts.has(i) ? 0 : 1));
  }
  return best;
}

/**
 * Which of the `known` labels these printed words are, or null.
 * @param {string} printed  the label's words as read ("Delivery Wo")
 * @param {object} known    name → the label as printed ({ delivery_no: 'Delivery No', … })
 * @returns {{ name: string, slips: number }|null}  `slips`: 0 when it reads exactly
 */
export function whichLabel(printed, known) {
  const letters = labelLetters(printed);
  if (letters.length < 2) return null;
  let best = null;
  let second = Infinity;
  for (const [name, label] of Object.entries(known)) {
    const d = endDistance(printed, labelLetters(label));
    if (!best || d < best.slips) {
      if (best) second = Math.min(second, best.slips);
      best = { name, slips: d, tol: labelTolerance(labelLetters(label)) };
    } else {
      second = Math.min(second, d);
    }
  }
  if (!best || best.slips > best.tol || best.slips >= second) return null;
  return { name: best.name, slips: best.slips };
}

/**
 * The fewest edits that make some stretch of `text`'s letters (labelLetters) into
 * `phrase`: is the phrase printed anywhere in it, with up to that many slips?
 */
export function phraseDistance(text, phrase) {
  const t = labelLetters(text);
  const p = labelLetters(phrase);
  if (!p.length) return 0;
  let prev = Array.from({ length: p.length + 1 }, (_, i) => i);
  let best = prev[p.length];
  for (let j = 1; j <= t.length; j += 1) {
    const cur = [0];
    for (let i = 1; i <= p.length; i += 1) {
      cur.push(Math.min(prev[i] + 1, cur[i - 1] + 1, prev[i - 1] + (p[i - 1] !== t[j - 1] ? 1 : 0)));
    }
    best = Math.min(best, cur[p.length]);
    prev = cur;
  }
  return best;
}

/** Is `phrase` printed in `text`, allowing `k` slips (by default its own tolerance)? */
export const hasPhrase = (text, phrase, k = labelTolerance(labelLetters(phrase))) => phraseDistance(text, phrase) <= k;

// A word of a line, split at a colon; a label glued to its number ("No8013012") is two.
function lineWords(line, base) {
  const out = [];
  for (const m of line.matchAll(/[^\s:;]+/g)) {
    const start = base + m.index;
    const glued = /^([A-Za-z][A-Za-z.|]+?)(\d[^\s:;]+)$/.exec(m[0]);
    if (glued) {
      out.push({ text: glued[1], start, end: start + glued[1].length });
      out.push({ text: glued[2], start: start + glued[1].length, end: start + m[0].length });
    } else {
      out.push({ text: m[0], start, end: start + m[0].length });
    }
  }
  return out;
}

/**
 * The values printed after labels, each label read with tolerance (whichLabel).
 *
 * Every place in the text where up to three words carrying letters are followed by a
 * value of the given shape is a candidate label; it counts as one of `want` only when
 * whichLabel decides it among all of `known`. The first such place for each wanted
 * label wins, as the strict search did before.
 *
 * @param {string} text   the read text, one line per line (readTextOf)
 * @param {object} o
 * @param {object} o.known  name → printed label, every label printed in this part of the paper
 * @param {string[]} o.want the names to find
 * @param {string} o.value  the value's shape, a RegExp source with one capture group or more
 * @param {(name, match, slips) => boolean} [o.accept]  a further check on a value found
 *        through a misread label (slips > 0), such as its printed shape
 * @returns {object} name → { match, slips }
 */
export function labelledValues(text, { known, want, value, accept = () => true }) {
  const found = {};
  const after = new RegExp(`^\\s*[:;.]?\\s*(?:${value})`, 'i');
  let base = 0;
  for (const line of String(text).split('\n')) {
    const words = lineWords(line, base);
    for (let j = 0; j < words.length; j += 1) {
      if (!/[A-Za-z]/.test(words[j].text)) continue;
      const m = after.exec(text.slice(words[j].end));
      if (!m) continue;
      // The label: the run of up to three lettered words ending here, each only a space
      // apart. whichLabel matches its END, so a shorter label inside it is weighed too —
      // against the longer one, never alone ("Bil to No" is not taken for "PO.No").
      let from = j;
      while (from > 0 && j - from < 2 && /[A-Za-z]/.test(words[from - 1].text)
        && /^ +$/.test(text.slice(words[from - 1].end, words[from].start))) from -= 1;
      const hit = whichLabel(text.slice(words[from].start, words[j].end), known);
      if (!hit || !want.includes(hit.name) || found[hit.name]) continue;
      if (hit.slips > 0 && !accept(hit.name, m, hit.slips)) continue;
      found[hit.name] = { match: m, slips: hit.slips };
    }
    base += line.length + 1;
  }
  return found;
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

/**
 * "Page 1 of 2", read from anywhere on the page → { n, of } or null. The words may carry
 * a slip ("Paqe 1 0f 2", "Page l of 2"); the two numbers are single digits, n ≤ of.
 */
export function readPageCounter(text) {
  const re = /(?<![A-Za-z])([A-Za-z]{3,5})\s*[:;.]?\s*([\dOolI])\s*([A-Za-z0-9]{2})\s*([\dOolI])(?![\dOolI])/g;
  for (const m of String(text).matchAll(re)) {
    if (levenshtein(labelLetters(m[1]), 'page') > 1) continue;
    if (levenshtein(labelLetters(m[3]), 'of') > 1 || labelLetters(m[3]).length !== 2) continue;
    const n = Number(fixDigits(m[2]));
    const of = Number(fixDigits(m[4]));
    if (n >= 1 && of >= 1 && n <= of) return { n, of };
  }
  return null;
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
