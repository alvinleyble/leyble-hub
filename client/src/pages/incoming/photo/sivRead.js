// Placing a read SIV page into its fields — pure functions, no React.
//
// Geometry and a few printed labels only; nothing here knows any value. The layout is
// Coca-Cola's SIV ("Delivery Receipt"):
//
//   header        Delivery No: · Ord.No: · Load No : · Date:MM/DD/YYYY ·
//                 "Payment terms: 7 day from billing day" · "Page:1 of 1"
//   item table    between the Article / QUANTITY heading and "Sub Total": a 6-digit
//                 article left of the DESCRIPTION column, cases under QUANTITY, price
//                 under UNIT PRICE, amount under AMOUNT; the "Cash Discount" row under
//                 each item carries the discount per case and its amount (negative)
//   ">>406<<"     the printed count of cases (Sub Total)
//   EMPTIES       between "EMPTIES DEL RET NET DEPOSIT AMOUNT" and "TOTAL EMPTIES": a
//                 3-digit code, DEL, RET, NET, deposit, amount; ">> n <<" the count and
//                 ">x<" the amount
//   TRANSACTION SUMMARY   Products, Discount, Containers, Total
//
// Each column has its own small vertical offset from the article, because a photo is
// slightly keystoned; it is measured from the rows themselves. A value that is not
// found is left out (null), never guessed and never zero — except a blank RET in the
// EMPTIES block, which is DEL − NET (the reader often misses a lone "0").
//
// The amounts at the form's right edge (each item's amount and discount amount, the
// EMPTIES amounts and total, the TRANSACTION SUMMARY) are often cut off where the paper
// ran out: "6,40" for -6,400.00. Such a figure is kept as its printed text with a mark
// (readText.js parseCutOff, utils/paperFigures.js), never read as 6.40, and only ever
// used to check the figure worked out.

import {
  byY, figureAbs, fixDigits, fuzzy, hasPhrase, labelledValues, labelLetters, levenshtein, lineTokens, makeToken,
  median, nearestX, orient, parseCount, parseMoney, phraseDistance, readFigure, readLines, readPageCounter,
  readTextOf, wordTokens,
} from './readText.js';

const NUM = '[\\dOolI ]{6,14}';

// Every "… No" label the SIV header prints side by side. A label is read with the
// reader's slips allowed ("Delivery Wo", "Load N0"), but only when it is closer to its
// own label than to every other one here (readText.js whichLabel), so "Driver No" or
// "Outlet No" is never taken for the Delivery No.
export const SIV_HEADER_LABELS = {
  driver_no: 'Driver No',
  load_no: 'Load No',
  outlet_no: 'Outlet No',
  bill_to_no: 'Bill to No',
  delivery_no: 'Delivery No',
  order_no: 'Ord.No',
  po_no: 'PO.No',
  tel_no: 'Tel.No',
  date: 'Date',
};

// A Delivery No found through a misread label must still look like one: 9 digits, or
// one digit missing or extra (knownNumbers.js may still put that right). The same
// 9-digit rule the two readers are held to (secondRead.js DELIVERY_NO_DIGITS).
const digitsOf = (raw) => fixDigits(raw).replace(/ /g, '').replace(/[^\d]/g, '');
const SHAPE_AFTER_SLIP = { delivery_no: (v) => v.length >= 8 && v.length <= 10 };

// "12/03/2026"; the reader sometimes splits a number with a space ("12/03/2 026"), so a
// single space between digits is allowed and dropped.
const DATE_VALUE = '([\\dOolI](?: ?[\\dOolI])?)\\s*\\/\\s*([\\dOolI] ?[\\dOolI])\\s*\\/\\s*([\\dOolI](?: ?[\\dOolI]){3})(?![\\dOolI])';

/** "7 day from billing day" → 7, read with a slip in its words ("7 dav fron"), or null. */
function termsDays(text) {
  for (const m of String(text).matchAll(/(?<![A-Za-z\d])([\dOolI]{1,3})\s*([A-Za-z|!]+(?:\s+[A-Za-z|!]+)?)/g)) {
    const digits = fixDigits(m[1]);
    if (!/^\d+$/.test(digits)) continue;
    const words = labelLetters(m[2]);
    if (levenshtein(words.slice(0, 7), 'dayfrom') <= 2 || levenshtein(words.slice(0, 8), 'daysfrom') <= 2) return Number(digits);
  }
  return null;
}

/** The SIV header from the read text: numbers, the printed date, terms, page counter. */
export function sivHeader(lines) {
  const text = readTextOf(lines);
  const numbers = labelledValues(text, {
    known: SIV_HEADER_LABELS, want: ['delivery_no', 'order_no', 'load_no'], value: `(${NUM})`,
    accept: (name, m) => !SHAPE_AFTER_SLIP[name] || SHAPE_AFTER_SLIP[name](digitsOf(m[1])),
  });
  const value = (name) => (numbers[name] ? digitsOf(numbers[name].match[1]) || null : null);
  const h = {
    delivery_no: value('delivery_no'),
    order_no: value('order_no'),
    load_no: value('load_no'),
    date: null,
    terms_days: termsDays(text),
    page: readPageCounter(text),
  };
  const d = labelledValues(text, { known: SIV_HEADER_LABELS, want: ['date'], value: DATE_VALUE }).date;
  if (d) h.date = [d.match[1], d.match[2], d.match[3]].map((v) => fixDigits(v.replace(/ /g, ''))).join('/');
  return h;
}

/** "12/03/2026" (month first, as the SIV prints it) → "2026-12-03", or null. */
export function sivDateToIso(printed) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(printed || ''));
  if (!m) return null;
  const month = Number(m[1]);
  const day = Number(m[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  return `${m[3]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

// The block titles, each read with a slip allowed and never taken for another: the
// EMPTIES heading is not TOTAL EMPTIES, and the summary's Total is not Sub Total or
// Grand Total (both longer). The strict spellings keep working as before.
const EMPTIES_LETTERS = labelLetters('EMPTIES');
const TOTAL_EMPTIES_LETTERS = labelLetters('TOTAL EMPTIES');
function isTotalEmpties(text) {
  if (/TOTAL\s*EM/.test(String(text).toUpperCase())) return true;
  const letters = labelLetters(text);
  return levenshtein(letters.slice(0, TOTAL_EMPTIES_LETTERS.length), TOTAL_EMPTIES_LETTERS) <= 2;
}
function isEmptiesTitle(text) {
  const up = String(text).toUpperCase();
  if (/EM[PF]T/.test(up)) return !up.includes('TOTAL') && !isTotalEmpties(text);
  const first = String(text).trim().split(/\s+/)[0] || '';
  return levenshtein(labelLetters(first), EMPTIES_LETTERS) <= 2 && !isTotalEmpties(text) && phraseDistance(text, 'total') > 1;
}
function isTotalLabel(text, letters) {
  if (['total', 'tota'].includes(letters)) return true;
  const l = labelLetters(text);
  return l.length <= 6 && levenshtein(l, 'total') <= 1;
}

/**
 * One read SIV page → its fields. Money in centavos; null where not read; an amount cut
 * off at the edge as its marked printed text ("155,20…").
 *
 * @returns {{ theta, header, items, sub_total_cases, empties, summary, found }}
 *   `found` says which printed blocks were located at all (items / empties / summary),
 *   which is how a missing value is told from a block that is simply not on this page.
 */
export function placeSivPage(doc) {
  const lines = readLines(doc);
  const rot = orient(lines);
  const toks = wordTokens(lines, rot);
  const L = lineTokens(lines, rot);
  const hmed = median(L.map((t) => t.h)) ?? 30;
  const tol = 0.6 * hmed;
  const out = {
    theta: Math.round(rot.theta * 10) / 10,
    header: sivHeader(lines),
    items: [],
    sub_total_cases: null,
    empties: { rows: [], total_count: null, total_amount: null },
    summary: { products: null, discount: null, containers: null, total: null },
    found: { items: false, empties: false, summary: false },
  };

  const findLine = (pred) => {
    const c = L.filter((t) => pred(t.text));
    return c.length ? c.reduce((a, b) => (b.y < a.y ? b : a)) : null;
  };

  // ── Item table ──────────────────────────────────────────────────────────
  const artHdr = findLine((s) => (fuzzy(s, 'article', 2) && s.length < 12) || fuzzy(s, 'quantity', 2));
  const descHdr = findLine((s) => fuzzy(s, 'description', 3));
  const subTot = findLine((s) => fuzzy(s, 'subtotal', 2));
  let emptHdr = null;
  for (const t of [...L].sort(byY)) {
    if (isEmptiesTitle(t.text) && (!artHdr || t.y > artHdr.y)) { emptHdr = t; break; }
  }
  const totEmpt = findLine(isTotalEmpties);

  if (artHdr) {
    out.found.items = true;
    const y0 = artHdr.y;
    const y1 = subTot ? subTot.y : (emptHdr ? emptHdr.y : 1e9);
    const hdrZone = toks.filter((t) => Math.abs(t.y - y0) < 3 * hmed);
    const qcol = nearestX(hdrZone.filter((t) => fuzzy(t.text, 'quantity', 2)), 0);
    const pcol = hdrZone.filter((t) => fuzzy(t.text, 'price', 1) || fuzzy(t.text, 'unit', 1));
    const acol = hdrZone.filter((t) => fuzzy(t.text, 'amount', 2));
    const px = pcol.length ? pcol.reduce((n, t) => n + t.x, 0) / pcol.length : null;
    const ax = acol.length ? Math.max(...acol.map((t) => t.x)) : null;
    const qx = qcol ? qcol.x : null;
    const region = toks.filter((t) => y0 + tol < t.y && t.y < y1 - tol);
    const xlim = (descHdr && Math.abs(descHdr.y - y0) < 3 * hmed)
      ? descHdr.x - descHdr.w / 2
      : Math.min(...L.map((t) => t.x)) + 6 * hmed;

    const arts = [];
    for (const t of region) {
      const m = /^(\d{6})(\d|\W)?$/.exec(fixDigits(t.text));
      if (m && t.x < xlim) { t.art = m[1]; t.artSuspect = Boolean(m[2]); arts.push(t); }
    }
    // An article the reader split in two ("10423 8"): join the line's first two words.
    const seen = new Set(arts.map((a) => a.line));
    lines.forEach((l, li) => {
      if (seen.has(li)) return;
      const els = l.elements || [];
      if (els.length < 2) return;
      const j = fixDigits(els[0].text + els[1].text);
      if (/^\d{6}$/.test(j) && /^\d+$/.test(fixDigits(els[0].text))) {
        const b1 = els[0].box;
        const b2 = els[1].box;
        const t = makeToken(els[0].text + els[1].text,
          [b1[0], Math.min(b1[1], b2[1]), b2[2], Math.max(b1[3], b2[3])], rot, li);
        if (y0 + tol < t.y && t.y < y1 - tol && t.x < xlim) { t.art = j; t.artSuspect = true; arts.push(t); }
      }
    });
    arts.sort(byY);

    const colClass = (t) => {
      if (px === null || ax === null) return null;
      return Math.abs(t.x - px) < Math.abs(t.x - ax) ? 'p' : 'a';
    };
    const ints = region.filter((t) => parseCount(t.text) !== null && parseMoney(t.text) === null
      && !arts.includes(t) && (qx === null || Math.abs(t.x - qx) < 6 * hmed));
    const money = region.filter((t) => readFigure(t.text) !== null);
    const cols = { q: ints, p: money.filter((t) => colClass(t) === 'p'), a: money.filter((t) => colClass(t) === 'a') };
    // Each column's vertical offset from the article column (keystone), from the rows.
    // A value counts only for the article row nearest it, so a row whose own value was
    // not read does not borrow the next row's and skew the offset.
    const nearestArt = (t) => arts.reduce((b, a) => (Math.abs(t.y - a.y) < Math.abs(t.y - b.y) ? a : b));
    const colOffset = (c) => {
      const dys = [];
      for (const a of arts) {
        const cs = cols[c].filter((t) => Math.abs(t.y - a.y) < 2 * hmed && (c === 'q' || !/^-/.test(String(readFigure(t.text))))
          && nearestArt(t) === a);
        if (cs.length) dys.push(cs.map((t) => t.y - a.y).reduce((m, d) => (Math.abs(d) < Math.abs(m) ? d : m)));
      }
      return median(dys) ?? 0;
    };
    const off = { q: colOffset('q'), p: colOffset('p'), a: colOffset('a') };
    const used = new Set();
    const pick = (c, yexp) => {
      const cs = cols[c].filter((t) => Math.abs(t.y - yexp) < 0.75 * hmed && !used.has(t));
      if (!cs.length) return null;
      const t = cs.reduce((b, x) => (Math.abs(x.y - yexp) < Math.abs(b.y - yexp) ? x : b));
      used.add(t);
      return t;
    };
    const descRight = qx !== null ? qx - 2 * hmed : (px !== null ? px - 4 * hmed : Infinity);

    arts.forEach((a, k) => {
      const ynext = k + 1 < arts.length ? arts[k + 1].y : y1;
      const cash = L.filter((l) => a.y + tol / 2 < l.y && l.y < ynext && fuzzy(l.text, 'cashdiscount', 3));
      const ddy = cash.length ? cash.reduce((m, l) => (l.y < m.y ? l : m)).y - a.y : hmed * 1.1;
      const it = {
        article_no: a.art,
        article_suspect: a.artSuspect,
        description: null,
        cases: null, unit_price: null, amount: null, disc_case: null, disc_amount: null,
        cash_row: cash.length > 0,
      };
      let t = pick('q', a.y + off.q);
      if (t) it.cases = parseCount(t.text);
      // A price or discount a case sits mid-form and is never cut off: only a whole
      // amount is read there. The AMOUNT column is at the edge.
      t = pick('p', a.y + off.p);
      if (t) it.unit_price = parseMoney(t.text);
      t = pick('a', a.y + off.a);
      if (t) it.amount = readFigure(t.text);
      t = pick('p', a.y + off.p + ddy);
      if (t && parseMoney(t.text) !== null) it.disc_case = Math.abs(parseMoney(t.text));
      t = pick('a', a.y + off.a + ddy);
      if (t) it.disc_amount = figureAbs(readFigure(t.text));
      // The description, as printed: the words on the article's row between the article
      // and the QUANTITY column. Shown for the person to read; no check depends on it.
      const words = toks.filter((w) => Math.abs(w.y - a.y) < tol && w.x > a.x + a.w / 2 && w.x < descRight
        && !/^[\d.,\s-]+$/.test(w.text))
        .sort((p, q) => p.x - q.x).map((w) => w.text);
      if (words.length) it.description = words.join(' ').slice(0, 80);
      out.items.push(it);
    });

    // The printed case count ">>406<<".
    const marks = toks.filter((t) => t.text.includes('>>') || t.text.includes('<<'))
      .filter((t) => (!subTot || t.y > subTot.y - 2 * tol) && (!emptHdr || t.y < emptHdr.y - tol))
      .sort(byY);
    for (const t of marks) {
      const m = />>\s*([\dOolI]+)/.exec(t.text) || /^\s*([\dOolI]+)\s*<<.*$/.exec(t.text);
      const v = m ? parseCount(m[1]) : null;
      if (v !== null) { out.sub_total_cases = v; break; }
    }
  }

  // ── EMPTIES block ───────────────────────────────────────────────────────
  if (emptHdr) {
    out.found.empties = true;
    const ye0 = emptHdr.y;
    const ye1 = totEmpt ? totEmpt.y : ye0 + 6 * hmed;
    const hz = toks.filter((t) => Math.abs(t.y - ye0) < 1.2 * tol + 2);
    const cols = {};
    for (const [name, word, k] of [['del', 'del', 0], ['ret', 'ret', 0], ['net', 'net', 0], ['deposit', 'deposit', 2], ['amount', 'amount', 2]]) {
      const c = hz.find((t) => fuzzy(t.text, word, k));
      if (c) cols[name] = c.x;
    }
    if ('del' in cols && 'ret' in cols && !('net' in cols)) cols.net = cols.ret + (cols.ret - cols.del);
    const reg = toks.filter((t) => ye0 + tol < t.y && t.y < ye1 + 2 * tol);
    let codes = reg.filter((t) => /^\d{3}$/.test(fixDigits(t.text)) && t.x < emptHdr.x - 2 * emptHdr.w);
    if (codes.length) {
      const x0 = Math.min(...codes.map((t) => t.x));
      codes = codes.filter((t) => t.x < x0 + 1.5 * hmed);
    }
    codes.sort(byY);
    for (const code of codes) {
      const row = reg.filter((t) => Math.abs(t.y - code.y) <= tol && t.x > code.x);
      const r = { code: fixDigits(code.text), del: null, ret: null, net: null, deposit: null, amount: null, ret_worked_out: false };
      const rowInts = row.filter((t) => parseCount(t.text) !== null && parseMoney(t.text) === null);
      const rowMoney = row.filter((t) => readFigure(t.text) !== null);
      for (const nm of ['del', 'ret', 'net']) {
        if (nm in cols && rowInts.length) {
          const c = nearestX(rowInts, cols[nm]);
          if (Math.abs(c.x - cols[nm]) < 3 * hmed) r[nm] = parseCount(c.text);
        }
      }
      for (const nm of ['deposit', 'amount']) {
        if (nm in cols && rowMoney.length) {
          const c = nearestX(rowMoney, cols[nm]);
          // The deposit is mid-form: only a whole amount. The amount may be cut off.
          if (Math.abs(c.x - cols[nm]) < 6 * hmed) r[nm] = nm === 'deposit' ? parseMoney(c.text) : readFigure(c.text);
        }
      }
      // A lone "0" under RET is often missed: a blank RET is DEL − NET.
      if (r.ret === null && r.del !== null && r.net !== null && r.del - r.net >= 0) {
        r.ret = r.del - r.net;
        r.ret_worked_out = true;
      }
      out.empties.rows.push(r);
    }
    const zone = toks.filter((t) => ye0 - tol < t.y && t.y < ye1 + 2 * tol);
    for (const t of zone) {
      const s = t.text.replace(/ /g, '');
      if (!s.includes('>') && !s.includes('<')) continue;
      const core = s.replace(/[<>]/g, '');
      const m = />>\s*([\dOolI]+)/.exec(s);
      if (readFigure(core) !== null && out.empties.total_amount === null) {
        out.empties.total_amount = readFigure(core);
      } else if (out.empties.total_count === null && m && parseCount(m[1]) !== null) {
        out.empties.total_count = parseCount(m[1]);
      }
    }
    // Split by the reader into '>>' '0' '<<': look at whole lines too.
    for (const l of L) {
      if (!(ye0 - tol < l.y && l.y < ye1 + 2 * tol)) continue;
      if (out.empties.total_count === null) {
        const m = />>\s*([\dOolI]+)\s*<</.exec(l.text);
        if (m && parseCount(m[1]) !== null) out.empties.total_count = parseCount(m[1]);
      }
      if (out.empties.total_amount === null) {
        const m = />\s*([-\d,.\sOol]+\d)\s*</.exec(l.text);
        if (m && readFigure(m[1]) !== null) out.empties.total_amount = readFigure(m[1]);
      }
    }
    // The block printed with nothing in it: its TOTAL EMPTIES line is there, and no figure
    // at all from its heading to that line (truckloadRead.js emptiesSay).
    if (totEmpt && !out.empties.rows.length && out.empties.total_count === null && out.empties.total_amount === null
      && !zone.some((t) => /\d/.test(t.text))) out.empties.shown_empty = true;
  }

  // ── TRANSACTION SUMMARY ─────────────────────────────────────────────────
  const floor = totEmpt ? totEmpt.y : (emptHdr ? emptHdr.y : -1e9);
  const labels = {};
  for (const t of [...L].sort(byY)) {
    if (t.y <= floor) continue;
    const s = t.text.replace(/[^A-Za-z]/g, '');
    for (const [name, word] of [['products', 'products'], ['discount', 'discount'], ['containers', 'containers']]) {
      if (!labels[name] && fuzzy(s, word, 2)) labels[name] = t;
    }
  }
  if (labels.containers) {
    for (const t of [...L].sort(byY)) {
      const s = t.text.toLowerCase().replace(/[^a-z]/g, '');
      if (t.y > labels.containers.y + tol / 2 && isTotalLabel(t.text, s)) { labels.total = t; break; }
    }
  }
  // A figure belongs to the label on its own line: of the worded lines in the summary's
  // label column left of it, the one nearest it up or down, once the figure column's own
  // small vertical offset is taken off (a photo is slightly keystoned; measured from the
  // labels' nearest figures, as the item columns are). So a figure on the Total line
  // (whole or cut off at the edge) is never taken for a blank Containers line just above
  // it, nor any other label's figure for its neighbour's.
  const labelList = Object.values(labels);
  const labelLeft = Math.min(...labelList.map((l) => l.x - l.w / 2));
  const worded = L.filter((l) => /[A-Za-z]{3,}/.test(l.text) && l.x + l.w / 2 >= labelLeft - 2 * hmed);
  const figureNear = (lab) => toks.filter((t) => Math.abs(t.y - lab.y) < hmed && t.x > lab.x + lab.w / 2 && readFigure(t.text) !== null);
  const off = median(labelList.map((lab) => {
    const c = figureNear(lab);
    return c.length ? c.map((t) => t.y - lab.y).reduce((m, d) => (Math.abs(d) < Math.abs(m) ? d : m)) : null;
  }).filter((d) => d !== null)) ?? 0;
  const ownLabel = (t) => {
    const left = worded.filter((l) => t.x > l.x + l.w / 2 || l.line === t.line);
    const y = t.y - off;
    return left.length ? left.reduce((b, l) => (Math.abs(l.y - y) < Math.abs(b.y - y) ? l : b)) : null;
  };
  for (const [name, lab] of Object.entries(labels)) {
    // A whole figure first; one cut off at the edge only when no whole one was read.
    for (const read of [parseMoney, readFigure]) {
      const cands = figureNear(lab).filter((t) => read(t.text) !== null && ownLabel(t) === lab);
      if (cands.length) {
        const best = cands.reduce((b, t) => (Math.abs(t.y - off - lab.y) < Math.abs(b.y - off - lab.y) ? t : b));
        out.summary[name] = read(best.text);
        break;
      }
    }
  }
  if (out.summary.discount !== null) out.summary.discount = figureAbs(out.summary.discount);
  out.found.summary = Boolean(labels.products || labels.total || /TRANS\w*\s*SUM/i.test(readTextOf(lines))
    || hasPhrase(readTextOf(lines), 'TRANSACTION SUMMARY', 3));
  return out;
}
