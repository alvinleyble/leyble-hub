// Putting the two readings of an SIV together — pure functions, no React.
//
// Every SIV page is read twice: on the tablet (sivRead.js) and by the server's second
// reader (offline/secondReadings.js), which answers in the same placed-page shape. For
// the values the yardstick reads (reviewMarks.js) — Delivery No, Load No, the printed
// Date, payment terms, the printed Total, Containers, and per item the article number,
// cases, unit price and cash discount — the two are put together like this:
//
//   both read the same (as values: 641 and 641.00 are the same)  → filled, no mark
//   they differ, or only one of them read it:
//     a value the paper's own sums check (cases, prices, discounts, Containers, Total),
//     when exactly one candidate makes them add up                → taken, no mark
//     otherwise                                                  → filled with the
//       tablet's value (else the other), and one "check" mark on that box showing the
//       value or the two values to tap
//   neither read it                                              → as today
//
// "Add up" means the printed Total is matched (plainly or with the 1% deduction) by the
// items and Containers, and each item whose printed amount both readers agree on (or
// only one read) is cases × price — with every page of the SIV here. A value nothing
// uses is never asked about: the tablet's is kept, else the other reader's.
//
// A figure cut off at the form's edge ("155,20…", utils/paperFigures.js) is not a value
// read: the server's reader refuses one outright. Beside a whole figure the other reader
// read, it gives way to it (and only checks it); with nothing beside it, it is kept as
// the check it is, and never asked about.
//
// Some values cannot be what the paper prints, whatever the sums say: an article number
// is 6 digits starting with 1, and a Delivery No is 9 digits. When the two readers differ
// and exactly one of them read such a value, the other is taken without asking (counted
// in `settled`, and kept in `impossible` so the screen can say why). When both could be
// real and exactly one is an article the store already knows (`isKnownArticle`), that one
// fills the box, and the choice is still asked.
//
// The second reader may settle a cut-off or unclear value from the rest of the page and
// say so (its reading's `concluded`, server/src/lib/secondReader/index.js). Such a value
// is not a disagreement when the tablet read nothing there: it fills the box, and its
// reason rides out in `concluded` for the screen to show. When the tablet read a
// different value in full, the two are weighed like any others.

import { computeSivTotals, paperNumberKey, toCentavos } from '../../../utils/sivTotals.js';
import { cutOffAgrees, isCutOff } from '../../../utils/paperFigures.js';

const blank = (v) => v === null || v === undefined || String(v).trim() === '';
const cents = (v) => { try { return toCentavos(v); } catch { return undefined; } };

export const HEADER_FIELDS = ['delivery_no', 'load_no', 'invoice_date', 'payment_terms_days', 'printed_total', 'containers_amount'];
export const LINE_FIELDS = ['article_no', 'cases', 'unit_price', 'discount_per_case'];
const SUM_HEADER = new Set(['printed_total', 'containers_amount']);
const SUM_LINE = new Set(['cases', 'unit_price', 'discount_per_case']);
const MONEY = new Set(['printed_total', 'containers_amount', 'unit_price', 'discount_per_case']);
const NUMBER = new Set(['delivery_no', 'load_no', 'article_no']);
const COUNT = new Set(['payment_terms_days', 'cases']);
const MAX_COMBINATIONS = 1024;

/** An article number the paper can print: 6 digits starting with 1. */
export const ARTICLE_SHAPE = /^1\d{5}$/;
/** A Delivery No the paper can print: 9 digits. */
export const DELIVERY_NO_DIGITS = /^\d{9}$/;
const POSSIBLE = {
  article_no: (v) => ARTICLE_SHAPE.test(String(v ?? '').replace(/\s/g, '')),
  delivery_no: (v) => DELIVERY_NO_DIGITS.test(String(v ?? '').replace(/\s/g, '')),
};
/** Can this value be what the paper printed? Only the two numbers above are judged. */
export const possibleValue = (field, v) => (POSSIBLE[field] ? POSSIBLE[field](v) : true);

/** The comparison form of a value: two values are the same when these are equal. */
export function sameKey(field, v) {
  if (blank(v)) return null;
  if (MONEY.has(field)) {
    const c = cents(v);
    if (c === undefined || c === null) return `?${String(v).trim()}`;
    // A discount is held as its size whichever way it was printed.
    return `c${field === 'discount_per_case' ? Math.abs(c) : c}`;
  }
  if (NUMBER.has(field)) return `n${paperNumberKey(v)}`;
  if (COUNT.has(field)) return Number.isFinite(Number(v)) ? `k${Number(v)}` : `?${v}`;
  return `s${String(v).trim()}`;
}

/** The candidates for one value: [] neither read it, [v] agreed or only one read it, [a, b] they differ. */
function candidates(field, a, b) {
  if (MONEY.has(field) && (isCutOff(a) || isCutOff(b))) {
    if (isCutOff(a) && isCutOff(b)) return { values: [a], agreed: true };
    const whole = isCutOff(a) ? b : a;
    const cut = isCutOff(a) ? a : b;
    if (blank(whole)) return { values: [cut], agreed: true };
    // The cut-off one's digits are the start of the whole one: the two agree.
    return { values: [whole], agreed: cutOffAgrees(cut, Math.abs(cents(whole) ?? NaN)) };
  }
  const ka = sameKey(field, a);
  const kb = sameKey(field, b);
  if (ka === null && kb === null) return { values: [], agreed: true };
  if (ka === kb) return { values: [blank(a) ? b : a], agreed: true };
  if (ka === null) return { values: [b], agreed: false };
  if (kb === null) return { values: [a], agreed: false };
  return { values: [a, b], agreed: false };
}

/** Pairs of line indexes [tablet, other]: by position when both read as many, else by article. */
export function alignLines(l1, l2) {
  if (l1.length === l2.length) return l1.map((_, i) => [i, i]);
  const used = new Set();
  const pairs = l1.map((a, i) => {
    const k = paperNumberKey(a.article_no);
    const j = k ? l2.findIndex((b, x) => !used.has(x) && paperNumberKey(b.article_no) === k) : -1;
    if (j < 0) return [i, null];
    used.add(j);
    return [i, j];
  });
  l2.forEach((_, j) => {
    if (used.has(j)) return;
    let at = 0;
    pairs.forEach((p, x) => { if (p[1] !== null && p[1] < j) at = x + 1; });
    pairs.splice(at, 0, [null, j]);
  });
  return pairs;
}

/**
 * Do the paper's own sums add up with these values?
 * @param {object} form  { lines: [{ cases, unit_price, discount_per_case, amount, disc_amount }], containers_amount, printed_total }
 */
export function sumsAddUp(form) {
  if (cents(form.printed_total) === null || cents(form.printed_total) === undefined) return false;
  if (!form.lines.length) return false;
  for (const l of form.lines) {
    const c = Number(l.cases);
    const p = cents(l.unit_price);
    if (!Number.isInteger(c) || c <= 0 || p === null || p === undefined) return false;
    const amount = cents(l.amount);
    if (amount !== null && amount !== undefined && c * p !== amount) return false;
    const d = cents(l.discount_per_case);
    const da = cents(l.disc_amount);
    if (d !== undefined && d !== null && da !== null && da !== undefined && c * Math.abs(d) !== Math.abs(da)) return false;
  }
  const totals = computeSivTotals({
    lines: form.lines, containers_amount: form.containers_amount, printed_total: form.printed_total,
  });
  return Boolean(totals.rule);
}

const firstOf = (a, b) => (blank(a) ? (blank(b) ? (a ?? b ?? null) : b) : a);
// A printed sum: a whole figure from either reader before one cut off at the edge.
const firstWhole = (a, b) => (isCutOff(a) && !blank(b) ? b : firstOf(a, b));

/**
 * Two joined SIVs (truckloadRead.js joinSivPages: the tablet's, and the second reader's
 * of the same pages) → one, with what is still in doubt.
 *
 * @param {object} j1   the tablet's joined SIV { siv, printed, expected, found }
 * @param {object} j2   the second reader's (its `concluded`: what it settled, with why)
 * @param {object} [opts]
 * @param {boolean} [opts.allPages=true]  every page of the SIV is here (else the sums cannot decide)
 * @param {(articleNo:string)=>boolean} [opts.isKnownArticle]  an article the store already knows
 * @returns {{ siv, printed, expected, found, differ: Array<{scope, field, index?, choices}>, settled: number,
 *             impossible: Array<{scope, field, index?, value, other}>,
 *             concluded: Array<{scope, field, index?, value, reason}> }}
 */
export function mergeJoined(j1, j2, { allPages = true, isKnownArticle = null } = {}) {
  const pairs = alignLines(j1.siv.lines, j2.siv.lines);
  // The second reader's conclusions, by where they land in the merged SIV.
  const lineOf = new Map(pairs.map(([, j], index) => [j, index]).filter(([j]) => j !== null));
  const concludedBy = new Map();
  for (const c of j2.concluded || []) {
    if (c.scope === 'line') {
      if (lineOf.has(c.index)) concludedBy.set(`line:${lineOf.get(c.index)}:${c.field}`, c);
    } else {
      concludedBy.set(`${c.scope}:${c.scope === 'empties' ? `${c.index}:` : ''}${c.field}`, c);
    }
  }
  // A value the second reader concluded, where the tablet read nothing, is not in doubt.
  const settledBySecond = (key, tablet, c) => !c.agreed && c.values.length === 1 && blank(tablet)
    && concludedBy.has(key);
  const disputes = []; // { scope, field, index?, values, sum }
  const header = {};
  for (const f of HEADER_FIELDS) {
    const c = candidates(f, j1.siv[f], j2.siv[f]);
    header[f] = c.values[0] ?? null;
    if (!c.agreed && !settledBySecond(`header:${f}`, j1.siv[f], c)) {
      disputes.push({ scope: 'header', field: f, values: c.values, sum: SUM_HEADER.has(f) });
    }
  }
  const lines = pairs.map(([i, j], index) => {
    const a = i === null ? {} : j1.siv.lines[i];
    const b = j === null ? {} : j2.siv.lines[j];
    const pa = i === null ? {} : (j1.printed.lines[i] || {});
    const pb = j === null ? {} : (j2.printed.lines[j] || {});
    const line = { description: firstOf(a.description, b.description) };
    for (const f of LINE_FIELDS) {
      const c = candidates(f, a[f], b[f]);
      line[f] = c.values[0] ?? null;
      if (!c.agreed && !settledBySecond(`line:${index}:${f}`, a[f], c)) {
        disputes.push({ scope: 'line', field: f, index, values: c.values, sum: SUM_LINE.has(f) });
      }
    }
    // The printed amounts check the sums when the two agree, or only one read them.
    const am = candidates('unit_price', pa.amount, pb.amount);
    const dm = candidates('unit_price', pa.disc_amount, pb.disc_amount);
    return {
      line, printedAmounts: { amount: am.values, disc_amount: dm.values },
      expected: [...new Set([...(i === null ? [] : j1.expected.lines[i]), ...(j === null ? [] : j2.expected.lines[j])])],
    };
  });

  // A value the paper cannot print gives way to the other reader's, without asking. Of
  // two real-looking article numbers, a known one fills the box (still asked about).
  const settledValue = new Map();
  const impossible = [];
  for (const d of disputes) {
    if (d.values.length !== 2 || !POSSIBLE[d.field]) continue;
    const real = d.values.filter((v) => possibleValue(d.field, v));
    if (real.length === 1) {
      settledValue.set(d, real[0]);
      impossible.push({
        scope: d.scope, field: d.field, ...(d.scope === 'line' ? { index: d.index } : {}),
        value: String(real[0]), other: String(d.values.find((v) => v !== real[0])),
      });
    } else if (real.length === 2 && d.field === 'article_no' && isKnownArticle) {
      const known = d.values.filter((v) => isKnownArticle(v));
      if (known.length === 1) d.values = [known[0], ...d.values.filter((v) => v !== known[0])];
    }
  }

  // Which values the sums settle: try every combination of the disputed ones.
  const sumDisputes = disputes.filter((d) => d.sum);
  const combos = sumDisputes.reduce((n, d) => n * d.values.length, 1);
  if (allPages && sumDisputes.length && combos <= MAX_COMBINATIONS) {
    const passing = [];
    const pick = new Array(sumDisputes.length).fill(0);
    for (let n = 0; n < combos; n += 1) {
      let r = n;
      for (let x = 0; x < sumDisputes.length; x += 1) { pick[x] = r % sumDisputes[x].values.length; r = Math.floor(r / sumDisputes[x].values.length); }
      const valueOf = (scope, field, index) => {
        const x = sumDisputes.findIndex((d) => d.scope === scope && d.field === field && d.index === index);
        if (x >= 0) return sumDisputes[x].values[pick[x]];
        return scope === 'header' ? header[field] : lines[index].line[field];
      };
      const form = {
        printed_total: valueOf('header', 'printed_total'),
        containers_amount: valueOf('header', 'containers_amount'),
        lines: lines.map((l, index) => ({
          cases: valueOf('line', 'cases', index),
          unit_price: valueOf('line', 'unit_price', index),
          discount_per_case: valueOf('line', 'discount_per_case', index),
          amount: l.printedAmounts.amount.length === 1 ? l.printedAmounts.amount[0] : null,
          disc_amount: l.printedAmounts.disc_amount.length === 1 ? l.printedAmounts.disc_amount[0] : null,
        })),
      };
      if (sumsAddUp(form)) passing.push([...pick]);
    }
    if (passing.length) {
      sumDisputes.forEach((d, x) => {
        const chosen = new Set(passing.map((p) => p[x]));
        if (chosen.size === 1) settledValue.set(d, d.values[[...chosen][0]]);
      });
    }
  }

  const differ = [];
  for (const d of disputes) {
    const value = settledValue.has(d) ? settledValue.get(d) : d.values[0];
    if (d.scope === 'header') header[d.field] = value; else lines[d.index].line[d.field] = value;
    if (!settledValue.has(d)) {
      differ.push({ scope: d.scope, field: d.field, ...(d.scope === 'line' ? { index: d.index } : {}), choices: d.values.map(String) });
    }
  }

  // The printed amount kept with each item: the one that fits it when the two differ.
  const printedLines = lines.map((l) => {
    const fit = (vals) => {
      if (vals.length < 2) return vals[0] ?? null;
      const c = Number(l.line.cases);
      const p = cents(l.line.unit_price);
      const hit = vals.find((v) => Number.isInteger(c) && p !== null && p !== undefined && cents(v) === c * p);
      return hit ?? vals[0];
    };
    const disc = (vals) => {
      if (vals.length < 2) return vals[0] ?? null;
      const c = Number(l.line.cases);
      const d = cents(l.line.discount_per_case);
      return vals.find((v) => Number.isInteger(c) && d !== null && d !== undefined && Math.abs(cents(v)) === c * Math.abs(d)) ?? vals[0];
    };
    return { amount: fit(l.printedAmounts.amount), disc_amount: disc(l.printedAmounts.disc_amount) };
  });

  const s1 = j1.siv;
  const s2 = j2.siv;
  const siv = {
    ...s1,
    ...header,
    order_no: firstOf(s1.order_no, s2.order_no),
    lines: lines.map((l) => l.line),
    empties: s1.empties.length ? s1.empties : s2.empties,
  };
  const p1 = j1.printed;
  const p2 = j2.printed;
  const printed = {
    lines: printedLines,
    sub_total_cases: firstOf(p1.sub_total_cases, p2.sub_total_cases),
    products: firstWhole(p1.products, p2.products),
    discount: firstWhole(p1.discount, p2.discount),
    empties_count: firstOf(p1.empties_count, p2.empties_count),
    empties_amount: firstWhole(p1.empties_amount, p2.empties_amount),
  };
  const found = {
    items: j1.found.items || j2.found.items,
    empties: j1.found.empties || j2.found.empties,
    summary: j1.found.summary || j2.found.summary,
  };
  const expected = {
    header: j1.expected.header,
    lines: lines.map((l) => l.expected),
    sub_total_cases: j1.expected.sub_total_cases || j2.expected.sub_total_cases,
    empties: siv.empties === s1.empties ? j1.expected.empties : j2.expected.empties,
    empties_totals: j1.expected.empties_totals || j2.expected.empties_totals,
    summary: j1.expected.summary || j2.expected.summary,
  };
  // What the second reader concluded, where its value is the one the SIV now holds.
  const concluded = [];
  for (const [key, c] of concludedBy) {
    const [scope, a, b] = key.split(':');
    let now;
    let field;
    let index;
    if (scope === 'header') { field = a; now = siv[field]; }
    else if (scope === 'printed') { field = a; now = printed[field]; }
    else if (scope === 'line') {
      index = Number(a); field = b;
      now = field === 'amount' || field === 'disc_amount' ? printedLines[index]?.[field] : siv.lines[index]?.[field];
    } else if (scope === 'empties') {
      if (siv.empties !== s2.empties) continue;
      index = Number(a); field = b; now = siv.empties[index]?.[field];
    } else continue;
    const keyField = MONEY.has(field) || ['amount', 'disc_amount', 'products', 'discount', 'empties_amount', 'deposit_per_case'].includes(field)
      ? 'unit_price' : field;
    if (blank(now) || sameKey(keyField, now) !== sameKey(keyField, c.value)) continue;
    concluded.push({ scope, field, ...(index !== undefined ? { index } : {}), value: c.value, reason: c.reason });
  }
  return { siv, printed, expected, found, differ, settled: settledValue.size, impossible, concluded };
}

/**
 * Where an SIV's second reading stands, from its pages' records
 * (offline/secondReadings.js). A page waiting with the server out of reach still waits.
 * @returns {{ state: 'both'|'off'|'waiting'|'stopped', why: string|null, placed: object[]|null }}
 *   placed — the second reading of each page, in the group's page order, when 'both'
 *   (a page the reader is off for stands on the tablet's own reading)
 */
export function secondFor(group, records, { serverOff = false } = {}) {
  if (!records) return { state: 'off', why: null, placed: null };
  // The server's last word was that its second reader is off: a page not yet sent does
  // not wait for an answer that would say the same.
  const recs = group.pageIds.map((id) => records.get(id) || (serverOff ? { state: 'off' } : null));
  const stopped = recs.find((r) => r?.state === 'stopped');
  if (stopped) return { state: 'stopped', why: stopped.why || null, placed: null };
  if (recs.some((r) => !r || r.state === 'waiting')) {
    return { state: 'waiting', why: recs.find((r) => r?.state === 'waiting' && r.why)?.why || null, placed: null };
  }
  if (recs.every((r) => r.state === 'off')) return { state: 'off', why: null, placed: null };
  return {
    state: 'both', why: null,
    placed: recs.map((r, i) => (r.state === 'done' && r.reading ? r.reading : group.placed[i])),
  };
}
