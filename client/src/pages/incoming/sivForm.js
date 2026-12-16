// SIV entry form state — pure functions, no React.
//
// ── Where a photo will fill the form ──────────────────────────────────────────
// `sivToFormState(siv)` is THE one place a plain SIV data object becomes the form.
// Typing, correcting a saved SIV and — in a later piece — reading the paper from a
// photo all go through it; DeliveryFormModal takes the object as its `prefill` prop.
// The object is the paper and nothing else:
//
//   {
//     supplier_name, delivery_no, order_no, load_no,
//     invoice_date:  'YYYY-MM-DD'  (the date printed),
//     received_at:   'YYYY-MM-DD'  (the day the truck came; default today),
//     payment_terms_days, printed_total, containers_amount, notes,
//     no_empties_block?: true | 'empty'  (read from photos of every page: none with an
//                       EMPTIES block, or — 'empty' — its block has no row and a zero total),
//     lines:   [{ article_no, description, cases, unit_price, discount_per_case,
//                 bo_cases, cancelled_cases, cancel_reason, product_id?,
//                 return_deposit_per_case? }],
//     empties: [{ code, description, delivered, returned, net, deposit_per_case, amount,
//                 deposit_source? }],
//     returned_empties: [{ size_name, cases, deposit_per_case }],
//   }
//
// What went back on the truck (migration 055) is entered by the person, all in one place,
// the Returns section — typed, or on the photo review suggested from the handwritten
// RETURNS box and put there only by one tap (photo/returnsSuggest.js): the Full part as rows of an item of
// this SIV, a number of cases and BO or Cancelled (`full_rows`, stored per item as
// `bo_cases` / `cancelled_cases`), the empties that went back as rows of a size and a
// number of cases (`returned_empties`), and — only where the EMPTIES block cannot tell
// it — the container deposit per case of an item's full cases
// (`return_deposit_per_case`).
//
// Kept in the form and sent as before, but no longer shown or typed: Ord.No, the date on
// the paper, Supplier (always Coca-Cola), Notes, an item's printed description (shown as
// plain text) and a Cancelled reason. A photo still reads them, and correcting an SIV
// sends back what it was entered with.
//
// Worked out, never typed (the yardstick below, the one place each formula lives):
//   an item's Amount and Discount amount   cases × price, cases × discount a case
//                                          (lineWorkedOut)
//   each EMPTIES row's NET and Amount      DEL − RET, NET × its deposit per case
//                                          (emptiesWorkedOut); Total Empties their sum
//   Containers                             Total Empties, whenever the EMPTIES block
//                                          holds a row (containersOf); 0 when photos of
//                                          every page show no EMPTIES block, or
//                                          one with no row and a zero total
//                                          (`no_empties_block`); else the
//                                          Containers typed or read, as before
//   Products, Discount, Total              computeSivTotals (utils/sivTotals.js)
// An EMPTIES row's `net` and `amount`, and `containers_amount` beside an EMPTIES block,
// hold the figure printed on the paper (read, or as stored): only a check, shown when it
// differs. What is sent is what is worked out. Each row's deposit is typed, read, or
// offered from the deposit remembered for its code (migration 066, applyEmptiesDeposits);
// `deposit_source` says which, so the server knows whether to remember it.
//
// A printed figure cut off at the form's edge ("155,20…", utils/paperFigures.js) is
// never a number: it agrees with a worked-out figure when its digits are that figure's
// first digits. A cut-off printed Total that agrees is that worked-out Total; one that
// does not is no printed Total at all.
//
// Every field is optional. Money may be a number or text ("1,234.50", "-10.00"). A line
// with no product_id is matched to our product from its article number (articleMatches.js),
// and asked about at confirmation if the article has never been seen.

import { articleText, centavosToText, computeSivTotals, paperNumberKey, toCentavos } from '../../utils/sivTotals.js';
import { agreeingFigure, cutOffAgrees, cutOffText, isCutOff } from '../../utils/paperFigures.js';
import { computeAmountToPay, dueDate } from '../../utils/sivReturns.js';

// A product's stock unit with a count, read naturally: "1 case", "75 cases", "−1 case",
// "2.5 cases". Display only — the stored unit is never changed.
export function unitLabel(count, unit) {
  const name = (unit || 'case').trim() || 'case';
  if (Math.abs(Number(count)) === 1) return name;
  if (/s$/i.test(name)) return name;
  if (/(x|ch|sh)$/i.test(name)) return `${name}es`;
  return `${name}s`;
}

export const DEFAULT_SUPPLIER = 'Coca-Cola';

// The family's words. Never "damaged", "shortage" or "cuts".
export const CANCEL_REASONS = [
  { value: 'wrong_item',    label: 'Wrong item loaded' },
  { value: 'wrong_booking', label: 'Wrong booking' },
  { value: 'sotex',         label: 'SOTEX (soon to expire)' },
  { value: 'other',         label: 'Other' },
];
export const cancelReasonLabel = (v) => CANCEL_REASONS.find((r) => r.value === v)?.label ?? v ?? '';

const localToday = () => new Date().toLocaleDateString('en-CA');

const wholeOrZero = (v) => {
  const n = Number(String(v ?? '').trim() || 0);
  return Number.isInteger(n) && n >= 0 ? n : NaN;
};

let keySeq = 0;
const nextKey = () => `k${Date.now().toString(36)}${(keySeq++).toString(36)}`;

const text = (v) => (v === null || v === undefined ? '' : String(v));

// Money shown in an input: as typed, or a stored NUMERIC ("250.00") as is.
const moneyText = (v) => {
  if (v === null || v === undefined || v === '') return '';
  return String(v).trim();
};

// The paper prints the cash discount negative; the form keeps the magnitude and shows
// the minus beside the field.
const discountText = (v) => {
  const t = moneyText(v).replace(/^[-−]\s*/, '');
  return t;
};

const dateText = (v) => {
  if (!v) return '';
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-CA');
};

export function emptyLine(over = {}) {
  return {
    _key: nextKey(),
    article_no: '',
    description: '',
    cases: '',
    unit_price: '',
    discount_per_case: '',
    bo_cases: '0',
    cancelled_cases: '0',
    cancel_reason: '',
    product_id: '',
    // 'asked' = answered at this confirmation (first time seen), 'changed' = someone
    // re-pointed a remembered match, '' = taken from the remembered match.
    match_source: '',
    notes: '',
    return_deposit_per_case: '',
    ...over,
  };
}

/** One row of empties that went back: a size, its deposit per case, a number of cases. */
export function emptyReturnedRow(over = {}) {
  return {
    _key: nextKey(),
    size_name: '', deposit_per_case: '', cases: '',
    // 'changed' when someone corrected the remembered deposit of this size here.
    size_source: '',
    ...over,
  };
}

/** One Full row of the Returns section: an item of this SIV, its cases, BO or Cancelled. */
export function emptyFullRow(over = {}) {
  return { _key: nextKey(), line_key: '', cases: '', kind: 'bo', ...over };
}

/** The Full rows for lines as stored: a BO row and a Cancelled row per item that has them. */
export function fullRowsFromLines(lines = []) {
  const rows = [];
  for (const l of lines) {
    const bo = wholeOrZero(l.bo_cases) || 0;
    const cancelled = wholeOrZero(l.cancelled_cases) || 0;
    if (bo > 0) rows.push(emptyFullRow({ line_key: l._key, cases: String(bo), kind: 'bo' }));
    if (cancelled > 0) rows.push(emptyFullRow({ line_key: l._key, cases: String(cancelled), kind: 'cancelled' }));
  }
  return rows;
}

const rowCases = (r) => {
  const n = Number(String(r.cases ?? '').trim());
  return Number.isInteger(n) && n > 0 ? n : 0;
};

/**
 * The form with its Full rows (derived from the items when a saved session or an older
 * form has none) and each item's BO and Cancelled worked out from them. Everything that
 * reads `bo_cases` / `cancelled_cases` goes through this.
 */
export function withFullRows(form) {
  if (!form) return form;
  const rows = Array.isArray(form.full_rows) ? form.full_rows : fullRowsFromLines(form.lines || []);
  const lines = (form.lines || []).map((l) => {
    const mine = rows.filter((r) => r.line_key === l._key);
    const bo = mine.filter((r) => r.kind !== 'cancelled').reduce((n, r) => n + rowCases(r), 0);
    const cancelled = mine.filter((r) => r.kind === 'cancelled').reduce((n, r) => n + rowCases(r), 0);
    return { ...l, bo_cases: String(bo), cancelled_cases: String(cancelled) };
  });
  return { ...form, full_rows: rows, lines };
}

/** Take an item off the form, with its Full rows. */
export function removeLine(form, key) {
  const lines = form.lines.filter((l) => l._key !== key);
  return withFullRows({
    ...form,
    lines: lines.length ? lines : [emptyLine()],
    full_rows: (withFullRows(form).full_rows || []).filter((r) => r.line_key !== key),
  });
}

export function emptyEmptiesLine(over = {}) {
  return {
    _key: nextKey(),
    code: '', description: '', delivered: '', returned: '', net: '',
    deposit_per_case: '', amount: '',
    // 'paper' read off the paper, 'remembered' offered from its code, 'changed' a person
    // corrected the remembered deposit here, '' typed for a code not yet remembered.
    deposit_source: '',
    ...over,
  };
}

/** The comparison form of an EMPTIES code: trimmed, upper-cased. Mirrors migration 066's code_key. */
export const emptiesCodeKey = (code) => String(code ?? '').trim().toUpperCase();

/**
 * Offer each row with no deposit the deposit remembered for its code. A deposit read off
 * the paper or typed is never replaced.
 * @param {Map<string, {deposit_per_case}>} deposits  code key → remembered (offline/emptiesDeposits.js)
 */
export function applyEmptiesDeposits(empties = [], deposits = new Map()) {
  return empties.map((e) => {
    const rem = deposits.get(emptiesCodeKey(e.code));
    if (!rem || String(e.deposit_per_case ?? '').trim() !== '') return e;
    return { ...e, deposit_per_case: moneyText(rem.deposit_per_case), deposit_source: 'remembered' };
  });
}

/**
 * One EMPTIES row with one field changed by a person. A new code takes its remembered
 * deposit when the row's deposit was only offered (or blank); a deposit typed that
 * differs from the remembered one corrects it for every SIV after ('changed').
 */
export function setEmptiesField(row, field, value, deposits = new Map()) {
  const next = { ...row, [field]: value };
  if (field === 'code') {
    const rem = deposits.get(emptiesCodeKey(value));
    const offered = row.deposit_source === 'remembered' || String(row.deposit_per_case ?? '').trim() === '';
    if (offered) {
      next.deposit_per_case = rem ? moneyText(rem.deposit_per_case) : '';
      next.deposit_source = rem ? 'remembered' : '';
    }
  }
  if (field === 'deposit_per_case') {
    const rem = deposits.get(emptiesCodeKey(row.code));
    let same = false;
    try { same = rem && toCentavos(value) === toCentavos(rem.deposit_per_case); } catch { same = false; }
    next.deposit_source = !rem ? '' : (same ? 'remembered' : 'changed');
  }
  return next;
}

/**
 * A plain SIV object (see the header) → form state. The single prefill point.
 */
export function sivToFormState(siv = {}) {
  const lines = (siv.lines || []).map((l) => emptyLine({
    article_no:        text(l.article_no),
    description:       text(l.description),
    cases:             text(l.cases),
    unit_price:        moneyText(l.unit_price),
    discount_per_case: discountText(l.discount_per_case),
    bo_cases:          text(l.bo_cases ?? 0) || '0',
    cancelled_cases:   text(l.cancelled_cases ?? 0) || '0',
    cancel_reason:     text(l.cancel_reason),
    product_id:        l.product_id ? String(l.product_id) : '',
    match_source:      l.match_source || '',
    notes:             text(l.notes),
    return_deposit_per_case: moneyText(l.return_deposit_per_case),
    _legacyQuantity:   l._legacyQuantity,
  }));
  const finalLines = lines.length ? lines : [emptyLine()];
  return {
    supplier_name:      text(siv.supplier_name) || DEFAULT_SUPPLIER,
    delivery_no:        text(siv.delivery_no),
    order_no:           text(siv.order_no),
    load_no:            text(siv.load_no),
    invoice_date:       dateText(siv.invoice_date),
    received_at:        dateText(siv.received_at) || localToday(),
    payment_terms_days: text(siv.payment_terms_days),
    printed_total:      moneyText(siv.printed_total),
    containers_amount:  moneyText(siv.containers_amount),
    // Read whole from photos with no EMPTIES block on any page, or one with no row and a
    // zero total ('empty'): Containers is 0 (containersOf). Never set by typing or by a
    // saved SIV.
    ...(siv.no_empties_block ? { no_empties_block: siv.no_empties_block === 'empty' ? 'empty' : true } : {}),
    notes:              text(siv.notes),
    lines:              finalLines,
    full_rows:          fullRowsFromLines(finalLines),
    empties:            (siv.empties || []).map((e) => emptyEmptiesLine({
      code: text(e.code), description: text(e.description),
      delivered: text(e.delivered), returned: text(e.returned), net: text(e.net),
      deposit_per_case: moneyText(e.deposit_per_case), amount: moneyText(e.amount),
      deposit_source: e.deposit_source || '',
    })),
    returned_empties:   (siv.returned_empties || []).map((e) => emptyReturnedRow({
      size_name: text(e.size_name), deposit_per_case: moneyText(e.deposit_per_case), cases: text(e.cases),
    })),
  };
}

/** A saved delivery (GET /incoming/:id) → the plain SIV object, for correcting it. */
export function deliveryToSiv(d) {
  return {
    supplier_name: d.supplier_name,
    delivery_no: d.delivery_no,
    order_no: d.order_no,
    load_no: d.load_no,
    invoice_date: d.invoice_date,
    received_at: d.received_at,
    payment_terms_days: d.payment_terms_days,
    printed_total: d.printed_total,
    containers_amount: d.containers_amount,
    notes: d.notes,
    lines: (d.items || []).map((it) => ({
      article_no: it.article_no,
      description: it.description,
      // A line entered before SIV entry has no case breakdown; its quantity is the cases.
      cases: it.cases ?? it.quantity_received,
      unit_price: it.unit_cost ?? '',
      discount_per_case: it.discount_per_case,
      bo_cases: it.bo_cases,
      cancelled_cases: it.cancelled_cases,
      cancel_reason: it.cancel_reason,
      product_id: it.product_id,
      notes: it.notes,
      return_deposit_per_case: it.return_deposit_per_case,
      _legacyQuantity: it.cases == null ? Number(it.quantity_received) : undefined,
    })),
    empties: d.empties || [],
    returned_empties: d.returned_empties || [],
  };
}

/** True when a saved entry has a half case the whole-case SIV form cannot hold. */
export function hasHalfCases(d) {
  return (d?.items || []).some((it) => it.cases == null && !Number.isInteger(Number(it.quantity_received)));
}

/** Cases that go into stock for one line: cases − BO − Cancelled (never below 0). */
export function stockedCases(line) {
  const cases = Number(line.cases);
  const held = (wholeOrZero(line.bo_cases) || 0) + (wholeOrZero(line.cancelled_cases) || 0);
  if (!Number.isInteger(cases) || cases <= 0) return 0;
  return Math.max(0, cases - held);
}

const isBlankLine = (l) => !['article_no', 'description', 'cases', 'unit_price', 'discount_per_case']
  .some((k) => String(l[k] ?? '').trim() !== '');

const isBlankEmpties = (e) => !['code', 'description', 'delivered', 'returned', 'net', 'deposit_per_case', 'amount']
  .some((k) => String(e[k] ?? '').trim() !== '');

export function filledLines(form) {
  return form.lines.filter((l) => !isBlankLine(l));
}

/** The EMPTIES rows that hold anything. */
export function filledEmpties(form) {
  return (form.empties || []).filter((e) => !isBlankEmpties(e));
}

const blankText = (v) => v === null || v === undefined || String(v).trim() === '';
const centsOrUndef = (v) => { try { return toCentavos(v); } catch { return undefined; } };
const wholeOrNull = (v) => (blankText(v) ? null : (Number.isInteger(Number(v)) ? Number(v) : undefined));
const isKnown = (v) => v !== null && v !== undefined;

/**
 * A figure printed on the paper against the one worked out (centavos). `differs` is true
 * only when the paper's figure was read and does not match: a whole figure that is not
 * the same, or a cut-off one whose digits are not the start of it. `size` compares sizes
 * (a discount is printed negative).
 * @returns {{ read:boolean, cents:number|null, cut:string|null, differs:boolean }}
 *   `cut` is the cut-off figure in words ("155,20… (cut off)")
 */
export function paperAgainst(value, worked, { size = false } = {}) {
  const none = { read: false, cents: null, cut: null, differs: false };
  if (blankText(value)) return none;
  if (isCutOff(value)) {
    return { read: true, cents: null, cut: cutOffText(value), differs: isKnown(worked) && !cutOffAgrees(value, worked) };
  }
  let c = centsOrUndef(value);
  if (!isKnown(c)) return none;
  if (size) c = Math.abs(c);
  return { read: true, cents: c, cut: null, differs: isKnown(worked) && c !== worked };
}

/**
 * One item's Amount and Discount amount, worked out — the figures the screens show and
 * the line marks check, in centavos: cases × price per case, and cases × discount per
 * case (as a positive figure; the screens show it as a minus). Each is null while its
 * cases or its price (or discount) is blank or not a number. The paper's own printed
 * figure is kept beside it, and `…Differs` is true only when that figure was read and
 * does not match (a cut-off one: when its digits are not the start of it).
 * @param {object} line         a form line { cases, unit_price, discount_per_case }
 * @param {object} [printedLine] what the paper printed for it { amount, disc_amount }
 */
export function lineWorkedOut(line, printedLine = {}) {
  const c = wholeOrNull(line?.cases);
  const price = centsOrUndef(line?.unit_price);
  const disc = centsOrUndef(line?.discount_per_case);
  const amount = isKnown(c) && isKnown(price) ? c * price : null;
  const discAmount = isKnown(c) && isKnown(disc) ? c * Math.abs(disc) : null;
  const pa = paperAgainst(printedLine?.amount, amount);
  const pd = paperAgainst(printedLine?.disc_amount, discAmount, { size: true });
  return {
    amount, discAmount,
    paperAmount: pa.cents, paperDiscAmount: pd.cents,
    paperAmountCut: pa.cut, paperDiscAmountCut: pd.cut,
    amountDiffers: pa.differs, discAmountDiffers: pd.differs,
  };
}

/**
 * One EMPTIES row, worked out: NET = DEL − RET (a blank RET is 0) and Amount = NET × its
 * deposit per case, in centavos; null while what it comes from is blank or not a number.
 * The paper's own NET and Amount (the row's `net` / `amount`) are checks beside them.
 */
export function emptiesWorkedOut(row) {
  const d = wholeOrNull(row?.delivered);
  const r = wholeOrNull(row?.returned);
  const dep = centsOrUndef(row?.deposit_per_case);
  const net = isKnown(d) && r !== undefined ? d - (r ?? 0) : null;
  const amount = net !== null && isKnown(dep) ? net * dep : null;
  const paperNet = wholeOrNull(row?.net);
  const pa = paperAgainst(row?.amount, amount);
  return {
    net, amount,
    paperNet: isKnown(paperNet) ? paperNet : null,
    netDiffers: net !== null && isKnown(paperNet) && paperNet !== net,
    paperAmount: pa.cents, paperAmountCut: pa.cut, amountDiffers: pa.differs,
  };
}

/** Total Empties: the rows' NET and Amount added up (each null while a row's is). */
export function emptiesTotals(form) {
  const rows = filledEmpties(form).map(emptiesWorkedOut);
  const sum = (k) => (rows.every((w) => w[k] !== null) ? rows.reduce((n, w) => n + w[k], 0) : null);
  return { rows: rows.length, count: sum('net'), amount: sum('amount') };
}

/**
 * Containers for the yardstick (centavos): Total Empties whenever the EMPTIES block holds
 * a row (`workedOut`; null while a row's amount cannot be worked out); 0 when the paper
 * was read whole and has no EMPTIES block (`noEmptiesBlock`, also `workedOut`: the
 * printed Containers is then only a check); else the Containers typed or read
 * (`containers_amount`), as before there was a block.
 *
 * `form.no_empties_block` is set only from photos (truckloadRead.js sivReviewPaper):
 * every page of the SIV is here by its "Page n of n", and none of them has an EMPTIES
 * block — or ('empty', `emptyBlock`) the block has no row and its total reads zero.
 * With a page missing it is never set — the rows may be on that page.
 */
export function containersOf(form) {
  const t = emptiesTotals(form);
  if (t.rows > 0) return { workedOut: true, cents: t.amount };
  if (form.no_empties_block) {
    return { workedOut: true, cents: 0, noEmptiesBlock: true, ...(form.no_empties_block === 'empty' ? { emptyBlock: true } : {}) };
  }
  const c = centsOrUndef(form.containers_amount);
  return { workedOut: false, cents: isKnown(c) ? c : null };
}

const isBlankReturned = (e) => !['size_name', 'cases'].some((k) => String(e[k] ?? '').trim() !== '');

/** The empties-back rows that hold anything. A photo session saved before this piece has none. */
export function filledReturned(form) {
  return (form.returned_empties || []).filter((e) => !isBlankReturned(e));
}

/** Cases that went back full on one line: BO + Cancelled. */
export const fullBack = (l) => (wholeOrZero(l.bo_cases) || 0) + (wholeOrZero(l.cancelled_cases) || 0);

/**
 * The worked-out Total for what is on the form right now (centavos), with Containers as
 * containersOf says. A cut-off printed Total that agrees with the Total worked out (plainly
 * or with the 1% deduction) is that Total; one that does not counts as no printed Total.
 * `printedCut` is null, or { text: "155,20… (cut off)", agrees }.
 */
export function formTotals(form) {
  const safe = (v) => { try { toCentavos(v); return v; } catch { return null; } };
  const lines = filledLines(form).map((l) => ({
    cases: Number(l.cases), unit_price: safe(l.unit_price), discount_per_case: safe(l.discount_per_case),
  }));
  const containers = containersOf(form);
  const containersAmount = centavosToText(containers.cents);
  const extra = {
    containersWorkedOut: containers.workedOut, containersNoEmpties: Boolean(containers.noEmptiesBlock),
    containersEmptyBlock: Boolean(containers.emptyBlock), printedCut: null,
  };
  if (isCutOff(form.printed_total)) {
    const base = computeSivTotals({ lines, containers_amount: containersAmount });
    const hit = agreeingFigure(form.printed_total, [base.plain, base.withDeduction]);
    const t = hit === null ? base : computeSivTotals({ lines, containers_amount: containersAmount, printed_total: centavosToText(hit) });
    return { ...t, ...extra, printedCut: { text: cutOffText(form.printed_total), agrees: hit !== null } };
  }
  return { ...computeSivTotals({ lines, containers_amount: containersAmount, printed_total: safe(form.printed_total) }), ...extra };
}

/** The printed Total as a figure that can be stored: a cut-off one that agrees is the Total worked out; one that does not is none. */
export function resolvedPrintedTotal(form) {
  if (!isCutOff(form.printed_total)) return blank(form.printed_total);
  const t = formTotals(form);
  return t.printedCut?.agrees ? centavosToText(t.printed) : null;
}

/** The EMPTIES rows as sent and as the amount is worked out from: NET and Amount worked out. */
function emptiesOut(form) {
  return filledEmpties(form).map((e) => {
    const w = emptiesWorkedOut(e);
    return {
      code: blank(e.code),
      description: blank(e.description),
      delivered: intOrNull(e.delivered),
      returned: intOrNull(e.returned),
      net: w.net ?? intOrNull(e.net),
      deposit_per_case: blank(e.deposit_per_case),
      amount: w.amount !== null ? centavosToText(w.amount) : (isCutOff(e.amount) ? null : blank(e.amount)),
      ...(e.deposit_source === 'paper' || e.deposit_source === 'changed' ? { deposit_source: e.deposit_source } : {}),
    };
  });
}

/** Containers as sent: worked out when the EMPTIES block holds a row, else as typed. */
function containersText(form) {
  const c = containersOf(form);
  if (c.workedOut) return centavosToText(c.cents ?? 0);
  return blank(form.containers_amount);
}

/**
 * What PartnerKonnect should ask for the SIV on the form right now, with its parts, and
 * the due date — worked out as it is typed (utils/sivReturns.js). `truckDay` is the day
 * the truck came ('YYYY-MM-DD'); the form's own field when not given.
 */
export function formAmount(rawForm, truckDay = rawForm.received_at) {
  const form = withFullRows(rawForm);
  const lines = filledLines(form);
  const result = computeAmountToPay({
    printed_total: resolvedPrintedTotal(form),
    containers_amount: containersText(form),
    lines: lines.map((l) => ({
      article_no: l.article_no, description: l.description, cases: Number(l.cases),
      unit_price: l.unit_price, discount_per_case: l.discount_per_case,
      bo_cases: l.bo_cases, cancelled_cases: l.cancelled_cases,
      return_deposit_per_case: l.return_deposit_per_case,
    })),
    empties: emptiesOut(form),
    returned_empties: filledReturned(form),
  });
  return { ...result, lineKeys: lines.map((l) => l._key), due: dueDate(truckDay, form.payment_terms_days) };
}

/**
 * Field errors for the form, or {} when it can be confirmed. A missing product is NOT an
 * error here — that is the match question, asked at confirmation.
 *
 * @param {object} form
 * @param {object} [opts]
 * @param {boolean} [opts.deliveryNoRequired=true]  false only when correcting an entry
 *                  made before SIV entry, which never had one
 * @param {(key:string)=>object|null} [opts.findDuplicate]  the live SIV already holding a
 *                  Delivery No (by paperNumberKey), as far as this device knows
 */
export function validateSivForm(rawForm, { deliveryNoRequired = true, findDuplicate } = {}) {
  const form = withFullRows(rawForm);
  const e = {};
  if (deliveryNoRequired && !form.delivery_no.trim()) e.delivery_no = 'Delivery No is required.';
  if (form.delivery_no.trim() && findDuplicate) {
    const dup = findDuplicate(paperNumberKey(form.delivery_no));
    if (dup) {
      e.delivery_no = `SIV ${dup.delivery_no} is already entered. Open it from the list to correct it.`;
    }
  }
  if (!form.received_at) e.received_at = 'The day the truck came is required.';
  if (form.payment_terms_days.trim()) {
    const n = Number(form.payment_terms_days);
    if (!Number.isInteger(n) || n <= 0) e.payment_terms_days = 'Payment terms must be a whole number of days.';
  }
  const badMoney = (v) => { try { toCentavos(v); return false; } catch { return true; } };
  // A printed Total cut off at the form's edge stays a check (formTotals), never an error.
  if (badMoney(form.printed_total) && !isCutOff(form.printed_total)) e.printed_total = 'Type the Total as printed, e.g. 12,345.67.';
  if (!containersOf(form).workedOut && badMoney(form.containers_amount)) {
    e.containers_amount = 'Type the amount as printed, e.g. 1,500.00.';
  }
  // Each EMPTIES row: DEL and RET in whole cases and its deposit per case, so its NET
  // and Amount can be worked out.
  const emptiesErrors = {};
  for (const r of filledEmpties(form)) {
    const ee = {};
    const d = wholeOrNull(r.delivered);
    if (d === null) ee.delivered = 'Type DEL.';
    else if (d === undefined || d < 0) ee.delivered = 'DEL in whole cases.';
    const ret = wholeOrNull(r.returned);
    if (ret === undefined || (ret !== null && ret < 0)) ee.returned = 'RET in whole cases.';
    const dep = centsOrUndef(r.deposit_per_case);
    if (dep === null) ee.deposit_per_case = 'Type the deposit per case, e.g. 124.00.';
    else if (dep === undefined || dep < 0) ee.deposit_per_case = 'Type a deposit, e.g. 124.00.';
    if (Object.keys(ee).length) emptiesErrors[r._key] = ee;
  }
  if (Object.keys(emptiesErrors).length) e.emptiesErrors = emptiesErrors;

  const lines = filledLines(form);
  if (!lines.length) e.lines = 'Add at least one item from the SIV.';
  const lineErrors = {};
  lines.forEach((l) => {
    const le = {};
    if (!l.article_no.trim() && !l.product_id) le.article_no = 'Article number is required.';
    const cases = Number(l.cases);
    if (!String(l.cases).trim()) le.cases = 'Cases is required.';
    else if (!Number.isInteger(cases) || cases <= 0) le.cases = 'Whole cases, more than 0.';
    if (!String(l.unit_price).trim()) le.unit_price = 'Unit price is required (0.00 for free goods).';
    else if (badMoney(l.unit_price) || (toCentavos(l.unit_price) ?? 0) < 0) le.unit_price = 'Type a price, e.g. 250.00.';
    if (badMoney(l.discount_per_case)) le.discount_per_case = 'Type the discount, e.g. 10.00.';
    if (Object.keys(le).length) lineErrors[l._key] = le;
  });
  if (Object.keys(lineErrors).length) e.lineErrors = lineErrors;
  Object.assign(e, validateReturned(form, lineErrors));
  return e;
}

/**
 * Errors in what went back: each Full row needs an item and whole cases, and an item's
 * Full rows together cannot be more than it delivered; each empties row needs a size,
 * whole cases and a deposit; a deposit typed for an item's full cases must be an amount.
 * `lineErrors` (by line key) is added to in place, so the item shows its own error.
 */
export function validateReturned(rawForm, lineErrors = {}) {
  const form = withFullRows(rawForm);
  const out = {};
  const fullErrors = {};
  const lines = filledLines(form);
  const lineByKey = new Map(lines.map((l) => [l._key, l]));
  const isBlankFull = (r) => !r.line_key && !String(r.cases ?? '').trim();
  for (const r of form.full_rows || []) {
    if (isBlankFull(r)) continue;
    const fe = {};
    if (!r.line_key || !lineByKey.has(r.line_key)) fe.line_key = 'Choose the item.';
    const n = Number(r.cases);
    if (!String(r.cases ?? '').trim()) fe.cases = 'Type the cases.';
    else if (!Number.isInteger(n) || n <= 0) fe.cases = 'Whole cases, more than 0.';
    if (Object.keys(fe).length) fullErrors[r._key] = fe;
  }
  for (const l of lines) {
    const cases = Number(l.cases);
    if (!Number.isInteger(cases) || cases <= 0) continue;
    if (fullBack(l) > cases) {
      for (const r of form.full_rows.filter((x) => x.line_key === l._key)) {
        fullErrors[r._key] = { ...(fullErrors[r._key] || {}), cases: `More than the ${cases} cases delivered.` };
      }
    }
  }
  if (Object.keys(fullErrors).length) out.fullErrors = fullErrors;
  const rowErrors = {};
  for (const r of filledReturned(form)) {
    const re = {};
    if (!String(r.size_name).trim()) re.size_name = 'Choose the size.';
    const n = Number(r.cases);
    if (!String(r.cases).trim()) re.cases = 'Type the cases.';
    else if (!Number.isInteger(n) || n <= 0) re.cases = 'Whole cases, more than 0.';
    let dep = null;
    try { dep = toCentavos(r.deposit_per_case); } catch { dep = undefined; }
    if (String(r.size_name).trim() && (dep === null || dep === undefined || dep < 0)) {
      re.deposit_per_case = 'Type the deposit per case, e.g. 100.00.';
    }
    if (Object.keys(re).length) rowErrors[r._key] = re;
  }
  if (Object.keys(rowErrors).length) out.returnedErrors = rowErrors;
  for (const l of filledLines(form)) {
    if (!fullBack(l) || !String(l.return_deposit_per_case ?? '').trim()) continue;
    let dep;
    try { dep = toCentavos(l.return_deposit_per_case); } catch { dep = undefined; }
    if (dep === undefined || dep < 0) {
      lineErrors[l._key] = { ...(lineErrors[l._key] || {}), return_deposit_per_case: 'Type the deposit per case, e.g. 100.00.' };
      out.lineErrors = lineErrors;
    }
  }
  return out;
}

/** Lines whose article has no product yet — the match question asks about these. */
export function unmatchedLines(form) {
  return filledLines(form).filter((l) => !l.product_id);
}

const blank = (v) => (String(v ?? '').trim() === '' ? null : String(v).trim());
const intOrNull = (v) => (blank(v) === null ? null : Number(v));

/** Form state → POST/PATCH /incoming body. Money stays text so it is never a float. */
export function formToPayload(rawForm) {
  const form = withFullRows(rawForm);
  const deliveryNo = blank(form.delivery_no);
  return {
    supplier_name:      String(form.supplier_name ?? '').trim() || DEFAULT_SUPPLIER,
    // Left out when blank: only an entry from before SIV entry is corrected without
    // one, and leaving it out keeps it as it was.
    ...(deliveryNo ? { delivery_no: deliveryNo } : {}),
    order_no:           blank(form.order_no),
    load_no:            blank(form.load_no),
    invoice_date:       blank(form.invoice_date),
    received_at:        form.received_at,
    payment_terms_days: intOrNull(form.payment_terms_days),
    printed_total:      resolvedPrintedTotal(form),
    containers_amount:  containersText(form) ?? '0.00',
    notes:              blank(form.notes),
    items: filledLines(form).map((l) => ({
      product_id:        Number(l.product_id),
      // Sent with no spaces in it, as the server keeps it ("107 001" is 107001).
      article_no:        blank(articleText(l.article_no)),
      description:       blank(l.description),
      cases:             Number(l.cases),
      unit_price:        blank(l.unit_price),
      discount_per_case: blank(l.discount_per_case),
      bo_cases:          Number(blank(l.bo_cases) ?? 0),
      cancelled_cases:   Number(blank(l.cancelled_cases) ?? 0),
      // No longer asked. An entry stored with a reason keeps it while it has Cancelled cases.
      cancel_reason:     Number(blank(l.cancelled_cases) ?? 0) > 0 ? (l.cancel_reason || null) : null,
      match_source:      l.match_source || null,
      notes:             blank(l.notes),
      // Only for a line with cases that went back; blank means "not typed".
      return_deposit_per_case: fullBack(l) > 0 ? blank(l.return_deposit_per_case) : null,
      // What goes into stock — read by this device's own catalogue bump while the SIV
      // waits to sync; the server works it out again itself.
      quantity_received: stockedCases(l),
    })),
    empties: emptiesOut(form),
    returned_empties: filledReturned(form).map((e) => ({
      size_name: blank(e.size_name),
      cases: intOrNull(e.cases),
      deposit_per_case: blank(e.deposit_per_case),
      ...(e.size_source === 'changed' ? { size_source: 'changed' } : {}),
    })),
  };
}
