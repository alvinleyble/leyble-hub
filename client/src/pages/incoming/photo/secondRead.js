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
//     a value that feeds a printed sum, when the sums say which  → taken, no mark
//     otherwise                                                  → filled with the
//       tablet's value (else the other), and one "check" mark on that box showing the
//       value or the two values to tap
//   neither read it                                              → as today
//
// "The sums say which": every way of taking the values the two read differently is
// tried (MAX_COMBINATIONS at most; past that, nothing is settled and it is asked). The
// values tried are everything that feeds a printed sum — each item's cases, price and
// discount, each EMPTIES row's DEL, RET and deposit, Containers and the Total — and the
// printed sums themselves (each item's Amount and Discount amount, Sub Total, Products,
// Discount, each EMPTIES row's NET and Amount, TOTAL EMPTIES, Containers, the Total). A
// way agrees when every printed sum that was read matches what its values work out to
// (printedSumsAgree; a cut-off figure by its digits). A value is taken when every way
// that agrees takes it and some checked sum depends on it. When exactly ONE way agrees,
// all its values are taken together, and `agreed` says which came from which reading,
// for the one note the card shows. All this needs every page of the SIV here.
//
// A value that feeds no printed sum (Delivery No, Load No, the Date, terms, an article
// number) keeps its own rules below, and is asked when they do not settle it. A printed
// sum is never asked: it has no box. Of its two readings it keeps the one the values
// work out to, so a Products read right by either reader is never a thing to check. A
// row of the EMPTIES block read differently is never asked either (as before): left
// unsettled, it keeps the tablet's values, and the sums' own marks point at it.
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

import { computeSivTotals, onePercentDeduction, paperNumberKey, toCentavos } from '../../../utils/sivTotals.js';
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

// The printed sums: figures the paper prints and the form keeps no box for. They are
// tried with the rest, never asked about, and compared as these fields are.
const KEY_AS = {
  amount: 'unit_price', disc_amount: 'discount_per_case', products: 'unit_price', discount: 'discount_per_case',
  empties_amount: 'unit_price', deposit_per_case: 'unit_price',
  sub_total_cases: 'cases', empties_count: 'cases', delivered: 'cases', returned: 'cases', net: 'cases',
};
const keyAs = (f) => KEY_AS[f] || f;
const known = (v) => v !== null && v !== undefined;
const ROW_FIELDS = ['delivered', 'returned', 'net', 'deposit_per_case', 'amount'];
const PRINTED_TOP = ['sub_total_cases', 'products', 'discount', 'empties_count', 'empties_amount'];

/** Pairs of EMPTIES row indexes [tablet, other]: by position when both read as many, else by code. */
function alignRows(r1, r2) {
  if (r1.length === r2.length) return r1.map((_, i) => [i, i]);
  const used = new Set();
  return r1.map((a, i) => {
    const k = paperNumberKey(a.code);
    const j = k ? r2.findIndex((b, x) => !used.has(x) && paperNumberKey(b.code) === k) : -1;
    if (j < 0) return [i, null];
    used.add(j);
    return [i, j];
  });
}

const count = (v) => {
  if (blank(v)) return null;
  const n = Number(v);
  return Number.isInteger(n) ? n : undefined;
};
const wholeMoney = (v) => {
  if (blank(v) || isCutOff(v)) return null;
  const c = cents(v);
  return c === null ? null : c;
};
// A printed figure against the figure worked out: null when there is nothing to check.
function figureAgrees(printed, worked, { size = false } = {}) {
  if (blank(printed) || !known(worked)) return null;
  if (isCutOff(printed)) return cutOffAgrees(printed, Math.abs(worked));
  const c = cents(printed);
  if (!known(c)) return null;
  return size ? Math.abs(c) === Math.abs(worked) : c === worked;
}
function countAgrees(printed, worked) {
  const p = count(printed);
  if (!known(p) || !known(worked)) return null;
  return p === worked;
}

/**
 * Does every printed sum that was read agree with these values? Each sum is checked only
 * when it was read and everything it is worked out from is there; `involved` names the
 * values (and printed figures) some checked sum depended on, as `line:i:field`,
 * `pline:i:amount`, `empties:k:field`, `header:field` or `printed:field`.
 *
 * @param {object} v  { lines: [{ cases, unit_price, discount_per_case, amount, disc_amount }],
 *   rows: [{ delivered, returned, net, deposit_per_case, amount }], printed_total,
 *   containers_amount, sub_total_cases, products, discount, empties_count, empties_amount }
 * @returns {{ ok: boolean, involved: Set<string>, checked: number }}
 */
export function printedSumsAgree(v) {
  const involved = new Set();
  let ok = true;
  let checked = 0;
  const check = (r, keys) => {
    if (r === null) return;
    checked += 1;
    for (const k of keys) involved.add(k);
    if (!r) ok = false;
  };
  // The items: each line's Amount and Discount amount, then Sub Total, Products, Discount.
  const L = v.lines.map((l) => ({ c: count(l.cases), p: wholeMoney(l.unit_price), d: wholeMoney(l.discount_per_case) }));
  L.forEach((l, i) => {
    if (!(l.c > 0)) return;
    if (known(l.p)) check(figureAgrees(v.lines[i].amount, l.c * l.p), [`line:${i}:cases`, `line:${i}:unit_price`, `pline:${i}:amount`]);
    if (known(l.d)) {
      check(figureAgrees(v.lines[i].disc_amount, l.c * Math.abs(l.d), { size: true }),
        [`line:${i}:cases`, `line:${i}:discount_per_case`, `pline:${i}:disc_amount`]);
    }
  });
  const caseKeys = L.map((_, i) => `line:${i}:cases`);
  const priceKeys = L.map((_, i) => `line:${i}:unit_price`);
  const discKeys = L.map((_, i) => `line:${i}:discount_per_case`);
  const allCases = L.length > 0 && L.every((l) => l.c > 0);
  if (allCases) check(countAgrees(v.sub_total_cases, L.reduce((n, l) => n + l.c, 0)), [...caseKeys, 'printed:sub_total_cases']);
  // A blank discount is none; one that is not a figure leaves the sums unworked.
  const complete = allCases && L.every((l) => known(l.p) && l.d !== undefined);
  let products = null;
  let discount = null;
  if (complete) {
    products = L.reduce((n, l) => n + l.c * l.p, 0);
    discount = L.reduce((n, l) => n + l.c * Math.abs(l.d || 0), 0);
    check(figureAgrees(v.products, products), [...caseKeys, ...priceKeys, 'printed:products']);
    check(figureAgrees(v.discount, discount, { size: true }), [...caseKeys, ...discKeys, 'printed:discount']);
  }
  // The EMPTIES rows: NET = DEL − RET, Amount = NET × deposit, then their totals.
  const R = v.rows.map((r, k) => {
    const del = count(r.delivered);
    const ret = count(r.returned);
    const dep = wholeMoney(r.deposit_per_case);
    const keys = [];
    let n = null;
    if (known(del) && known(ret)) {
      n = del - ret;
      keys.push(`empties:${k}:delivered`, `empties:${k}:returned`);
      check(countAgrees(r.net, n), [...keys, `empties:${k}:net`]);
    } else if (known(count(r.net))) {
      n = count(r.net);
      keys.push(`empties:${k}:net`);
    }
    let amt = null;
    if (known(n) && known(dep)) {
      amt = n * dep;
      keys.push(`empties:${k}:deposit_per_case`);
      check(figureAgrees(r.amount, amt), [...keys, `empties:${k}:amount`]);
    } else if (known(wholeMoney(r.amount))) {
      amt = wholeMoney(r.amount);
      keys.push(`empties:${k}:amount`);
    }
    return { n, amt, keys };
  });
  const rowKeys = R.flatMap((r) => r.keys);
  let containers = null;
  let containerKeys = [];
  if (R.length) {
    if (R.every((r) => known(r.n))) check(countAgrees(v.empties_count, R.reduce((s, r) => s + r.n, 0)), [...rowKeys, 'printed:empties_count']);
    if (R.every((r) => known(r.amt))) {
      containers = R.reduce((s, r) => s + r.amt, 0);
      containerKeys = rowKeys;
      check(figureAgrees(v.empties_amount, containers), [...rowKeys, 'printed:empties_amount']);
      check(figureAgrees(v.containers_amount, containers), [...rowKeys, 'header:containers_amount']);
    }
  } else if (blank(v.containers_amount)) {
    // No row and no Containers read: the empties total, or nothing charged.
    const e = wholeMoney(v.empties_amount);
    containers = known(e) ? e : 0;
    containerKeys = known(e) ? ['printed:empties_amount'] : [];
  } else {
    containers = wholeMoney(v.containers_amount);
    containerKeys = ['header:containers_amount'];
    check(figureAgrees(v.empties_amount, containers), ['header:containers_amount', 'printed:empties_amount']);
  }
  // The Total: plainly, or with the 1% deduction.
  if (complete && known(containers) && !blank(v.printed_total)) {
    const net = products - discount;
    const plain = net + containers;
    const withDeduction = plain - onePercentDeduction(net);
    let r = null;
    if (isCutOff(v.printed_total)) r = cutOffAgrees(v.printed_total, plain) || cutOffAgrees(v.printed_total, withDeduction);
    else if (known(cents(v.printed_total))) r = [plain, withDeduction].includes(cents(v.printed_total));
    check(r, [...caseKeys, ...priceKeys, ...discKeys, ...containerKeys, 'header:printed_total']);
  }
  return { ok, involved, checked };
}

const firstOf = (a, b) => (blank(a) ? (blank(b) ? (a ?? b ?? null) : b) : a);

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
 *             concluded: Array<{scope, field, index?, value, reason}>,
 *             agreed: Array<{scope, field, index?, value, from: 'tablet'|'second'}> }}
 *   agreed — when exactly one way of taking the values the two read differently makes
 *   every printed sum read agree: each value the two read differently, as taken, and whose
 *   reading it came from (scope 'printed' for Products and the other printed sums,
 *   'pline' for an item's printed amounts)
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
  // Every value the two read differently: { scope, field, index?, values, sum, ask, from }.
  // `ask` — a box the person can be asked about; `sum` — it feeds a printed sum; `from` —
  // which reading each value came from.
  const disputes = [];
  const fromOf = (values, a) => values.map((v) => (v === a ? 'tablet' : 'second'));
  const dispute = (scope, field, index, c, a, { sum, ask }) => {
    disputes.push({ scope, field, ...(index !== null ? { index } : {}), values: c.values, sum, ask, from: fromOf(c.values, a) });
  };
  const header = {};
  for (const f of HEADER_FIELDS) {
    const c = candidates(f, j1.siv[f], j2.siv[f]);
    header[f] = c.values[0] ?? null;
    if (!c.agreed && !settledBySecond(`header:${f}`, j1.siv[f], c)) {
      dispute('header', f, null, c, j1.siv[f], { sum: SUM_HEADER.has(f), ask: true });
    }
  }
  const printedLines = [];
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
        dispute('line', f, index, c, a[f], { sum: SUM_LINE.has(f), ask: true });
      }
    }
    // The printed amounts: tried with the rest when the two read them differently.
    const pl = {};
    for (const f of ['amount', 'disc_amount']) {
      const c = candidates(keyAs(f), pa[f], pb[f]);
      pl[f] = c.values[0] ?? null;
      if (!c.agreed) dispute('pline', f, index, c, pa[f], { sum: true, ask: false });
    }
    printedLines.push(pl);
    return {
      line,
      expected: [...new Set([...(i === null ? [] : j1.expected.lines[i]), ...(j === null ? [] : j2.expected.lines[j])])],
    };
  });
  // The printed sums of the whole paper.
  const p1 = j1.printed;
  const p2 = j2.printed;
  const printedTop = {};
  for (const f of PRINTED_TOP) {
    const c = candidates(keyAs(f), p1[f], p2[f]);
    printedTop[f] = c.values[0] ?? null;
    if (!c.agreed) dispute('printed', f, null, c, p1[f], { sum: true, ask: false });
  }
  // The EMPTIES rows: the tablet's, row by row beside the second reader's of the same
  // code. A row only one of them read is the tablet's, else the other's, as it was.
  const s1 = j1.siv;
  const s2 = j2.siv;
  const rowsFromTablet = s1.empties.length > 0;
  const rows = (rowsFromTablet ? s1.empties : s2.empties).map((r) => ({ ...r }));
  if (rowsFromTablet && s2.empties.length) {
    for (const [i, j] of alignRows(s1.empties, s2.empties)) {
      if (j === null) continue;
      const a = s1.empties[i];
      const b = s2.empties[j];
      rows[i].code = firstOf(a.code, b.code);
      for (const f of ROW_FIELDS) {
        const c = candidates(keyAs(f), a[f], b[f]);
        rows[i][f] = c.values[0] ?? null;
        if (!c.agreed) dispute('empties', f, i, c, a[f], { sum: true, ask: false });
      }
    }
  }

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
      const known1 = d.values.filter((v) => isKnownArticle(v));
      if (known1.length === 1) {
        d.from = [d.from[d.values.indexOf(known1[0])], ...d.from.filter((_, x) => d.values[x] !== known1[0])];
        d.values = [known1[0], ...d.values.filter((v) => v !== known1[0])];
      }
    }
  }

  // Which values the sums settle: try every combination of the disputed ones that feed a
  // printed sum. A value is settled when every combination that makes all the printed
  // sums read agree takes it, and some checked sum depends on it.
  const sumDisputes = disputes.filter((d) => d.sum);
  const combos = sumDisputes.reduce((n, d) => n * d.values.length, 1);
  const keyOf = (d) => `${d.scope}:${d.index !== undefined ? `${d.index}:` : ''}${d.field}`;
  const base = (scope, field, index) => {
    if (scope === 'header') return header[field];
    if (scope === 'line') return lines[index].line[field];
    if (scope === 'pline') return printedLines[index][field];
    if (scope === 'empties') return rows[index][field];
    return printedTop[field];
  };
  let agreed = [];
  if (allPages && sumDisputes.length && combos <= MAX_COMBINATIONS) {
    const at = new Map(sumDisputes.map((d, x) => [keyOf(d), x]));
    const passing = [];
    const pick = new Array(sumDisputes.length).fill(0);
    for (let n = 0; n < combos; n += 1) {
      let r = n;
      for (let x = 0; x < sumDisputes.length; x += 1) { pick[x] = r % sumDisputes[x].values.length; r = Math.floor(r / sumDisputes[x].values.length); }
      const valueOf = (scope, field, index) => {
        const x = at.get(`${scope}:${index !== undefined ? `${index}:` : ''}${field}`);
        return x === undefined ? base(scope, field, index) : sumDisputes[x].values[pick[x]];
      };
      const out = printedSumsAgree({
        lines: lines.map((_, i) => ({
          cases: valueOf('line', 'cases', i), unit_price: valueOf('line', 'unit_price', i),
          discount_per_case: valueOf('line', 'discount_per_case', i),
          amount: valueOf('pline', 'amount', i), disc_amount: valueOf('pline', 'disc_amount', i),
        })),
        rows: rows.map((_, k) => Object.fromEntries(ROW_FIELDS.map((f) => [f, valueOf('empties', f, k)]))),
        printed_total: valueOf('header', 'printed_total'),
        containers_amount: valueOf('header', 'containers_amount'),
        ...Object.fromEntries(PRINTED_TOP.map((f) => [f, valueOf('printed', f)])),
      });
      if (out.ok) passing.push({ pick: [...pick], involved: out.involved });
    }
    if (passing.length) {
      sumDisputes.forEach((d, x) => {
        const chosen = new Set(passing.map((p) => p.pick[x]));
        const key = d.scope === 'pline' ? `pline:${d.index}:${d.field}` : keyOf(d);
        if (chosen.size === 1 && passing.every((p) => p.involved.has(key))) settledValue.set(d, d.values[[...chosen][0]]);
      });
    }
    // Exactly one way makes every printed sum agree: say which values came from which reading.
    if (passing.length === 1) {
      agreed = sumDisputes
        .filter((d) => d.values.length === 2 && settledValue.has(d))
        .map((d) => {
          const x = d.values.indexOf(settledValue.get(d));
          return { scope: d.scope, field: d.field, ...(d.index !== undefined ? { index: d.index } : {}), value: d.values[x], from: d.from[x] };
        });
    }
  }

  const differ = [];
  for (const d of disputes) {
    const value = settledValue.has(d) ? settledValue.get(d) : d.values[0];
    if (d.scope === 'header') header[d.field] = value;
    else if (d.scope === 'line') lines[d.index].line[d.field] = value;
    else if (d.scope === 'pline') printedLines[d.index][d.field] = value;
    else if (d.scope === 'empties') rows[d.index][d.field] = value;
    else printedTop[d.field] = value;
    if (d.ask && !settledValue.has(d)) {
      differ.push({ scope: d.scope, field: d.field, ...(d.scope === 'line' ? { index: d.index } : {}), choices: d.values.map(String) });
    }
  }
  // A printed sum the sums did not settle: of its two readings, the one that agrees with
  // the figure worked out from the values now in the boxes (a printed sum has no box of
  // its own, so it is never a thing to check when either reader read it as worked out).
  const fitted = (d, worked, opts) => {
    if (settledValue.has(d) || d.values.length < 2 || !known(worked)) return;
    const hit = d.values.find((v) => figureAgrees(v, worked, opts) === true);
    if (hit === undefined) return;
    if (d.scope === 'pline') printedLines[d.index][d.field] = hit;
    else if (d.scope === 'empties') rows[d.index][d.field] = hit;
    else printedTop[d.field] = hit;
  };
  const L = lines.map((l) => ({ c: count(l.line.cases), p: wholeMoney(l.line.unit_price), d: wholeMoney(l.line.discount_per_case) }));
  const allLines = L.length > 0 && L.every((l) => l.c > 0 && known(l.p) && l.d !== undefined);
  const rowNet = (r) => (known(count(r.delivered)) && known(count(r.returned)) ? count(r.delivered) - count(r.returned) : null);
  const rowAmount = (r) => (known(rowNet(r)) && known(wholeMoney(r.deposit_per_case)) ? rowNet(r) * wholeMoney(r.deposit_per_case) : null);
  for (const d of disputes) {
    if (d.scope === 'pline') {
      const l = L[d.index];
      if (!(l.c > 0)) continue;
      if (d.field === 'amount' && known(l.p)) fitted(d, l.c * l.p);
      if (d.field === 'disc_amount' && known(l.d)) fitted(d, l.c * Math.abs(l.d), { size: true });
    } else if (d.scope === 'printed') {
      if (d.field === 'products' && allLines) fitted(d, L.reduce((n, l) => n + l.c * l.p, 0));
      if (d.field === 'discount' && allLines) fitted(d, L.reduce((n, l) => n + l.c * Math.abs(l.d || 0), 0), { size: true });
      if (d.field === 'sub_total_cases' && allLines) {
        const sum = L.reduce((n, l) => n + l.c, 0);
        const hit = settledValue.has(d) ? undefined : d.values.find((v) => count(v) === sum);
        if (hit !== undefined) printedTop.sub_total_cases = hit;
      }
      if (d.field === 'empties_amount' && rows.length && rows.every((r) => known(rowAmount(r)))) {
        fitted(d, rows.reduce((n, r) => n + rowAmount(r), 0));
      }
    } else if (d.scope === 'empties' && d.field === 'amount') {
      fitted(d, rowAmount(rows[d.index]));
    }
  }

  const siv = {
    ...s1,
    ...header,
    order_no: firstOf(s1.order_no, s2.order_no),
    lines: lines.map((l) => l.line),
    empties: rows.map((r) => ({ ...r, deposit_source: known(r.deposit_per_case) && !blank(r.deposit_per_case) ? 'paper' : '' })),
  };
  const printed = {
    lines: printedLines,
    ...printedTop,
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
    empties: rowsFromTablet ? j1.expected.empties : j2.expected.empties,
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
      if (rowsFromTablet && !s2.empties.length) continue;
      if (rowsFromTablet && s1.empties.length !== s2.empties.length) continue;
      index = Number(a); field = b; now = siv.empties[index]?.[field];
    } else continue;
    const keyField = MONEY.has(field) || ['amount', 'disc_amount', 'products', 'discount', 'empties_amount', 'deposit_per_case'].includes(field)
      ? 'unit_price' : field;
    if (blank(now) || sameKey(keyField, now) !== sameKey(keyField, c.value)) continue;
    concluded.push({ scope, field, ...(index !== undefined ? { index } : {}), value: c.value, reason: c.reason });
  }
  const settled = [...settledValue.keys()].filter((d) => d.ask).length;
  return { siv, printed, expected, found, differ, settled, impossible, concluded, agreed };
}

/**
 * Where an SIV's second reading stands, from its pages' records
 * (offline/secondReadings.js). A page waiting with the server out of reach still waits.
 *
 * A reading that STOPPED (the server had no usable reading, or the photo could not be
 * sent) waits too, until the person chooses to go on without it (`oneReading`, the page
 * ids of that choice, kept with the set: photoSession.js goOnWithoutSecond). Such a page
 * then stands on the tablet's own reading, as with the reader off, while it is stopped
 * or asked again (Try again); a usable reading arriving later puts it back on the two.
 *
 * @param {object} [opts]
 * @param {boolean} [opts.serverOff]
 * @param {Set<string>} [opts.oneReading]  pages whose stopped reading the person went on without
 * @returns {{ state: 'both'|'off'|'one'|'waiting'|'stopped', why: string|null, placed: object[]|null,
 *             one?: true, retrying?: true }}
 *   placed — the second reading of each page, in the group's page order, when 'both'
 *   (a page the reader is off for, or gone on without, stands on the tablet's own reading)
 *   'one'  — every page stands on the tablet's reading because the person went on
 *            without a stopped reading (`why`: why it stopped; `retrying`: asked again)
 *   one    — some page of a 'both' SIV stands on the tablet's reading that way
 */
export function secondFor(group, records, { serverOff = false, oneReading = null } = {}) {
  if (!records) return { state: 'off', why: null, placed: null };
  // The server's last word was that its second reader is off: a page not yet sent does
  // not wait for an answer that would say the same.
  const recs = group.pageIds.map((id) => records.get(id) || (serverOff ? { state: 'off' } : null));
  const alone = recs.map((r, i) => Boolean(oneReading?.has(group.pageIds[i]) && (r?.state === 'stopped' || r?.state === 'waiting')));
  const rest = recs.filter((_, i) => !alone[i]);
  const stopped = rest.find((r) => r?.state === 'stopped');
  if (stopped) return { state: 'stopped', why: stopped.why || null, placed: null };
  if (rest.some((r) => !r || r.state === 'waiting')) {
    return { state: 'waiting', why: rest.find((r) => r?.state === 'waiting' && r.why)?.why || null, placed: null };
  }
  const lone = recs.filter((_, i) => alone[i]);
  if (lone.length) {
    const why = lone.find((r) => r.state === 'stopped')?.why || lone.find((r) => r.why)?.why || null;
    const retrying = lone.some((r) => r.state === 'waiting');
    const flags = { one: true, ...(retrying ? { retrying: true } : {}) };
    if (rest.every((r) => r.state === 'off')) return { state: 'one', why, placed: null, ...flags };
    return {
      state: 'both', why,
      placed: recs.map((r, i) => (!alone[i] && r.state === 'done' && r.reading ? r.reading : group.placed[i])),
      ...flags,
    };
  }
  if (recs.every((r) => r.state === 'off')) return { state: 'off', why: null, placed: null };
  return {
    state: 'both', why: null,
    placed: recs.map((r, i) => (r.state === 'done' && r.reading ? r.reading : group.placed[i])),
  };
}
