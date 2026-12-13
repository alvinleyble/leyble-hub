// What the review screen marks on each paper read from a photo — pure functions.
//
// A mark says, in plain words, which numbers to check against the paper. Every mark is
// one of:
//   fix    must be fixed by typing the value (a required value that could not be read,
//          or a value the SIV form refuses) — it cannot be accepted
//   check  fix it, or accept it as the paper really says (a sum that does not add up,
//          an optional value left blank, a missing page)
//   warn   a soft warning; it never blocks (a Delivery No not shaped like the others)
//   info   said plainly, nothing to do (an SIV already entered is left out)
//
// A mark is resolved when its condition no longer holds (the person fixed the value) or
// the person accepted it (`paper.accepted[mark.id]`). Confirm waits on every unresolved
// fix and check mark of every paper that will be entered.
//
// Only what the PartnerKonnect check, stock and price history read is ever asked about
// (the yardstick): a value that could not be read is marked only for MARKED_UNREAD, and
// the printed sums the app does not keep (each item's Amount and Discount amount, Sub
// Total, Products, Discount, the EMPTIES rows and totals, Containers against the EMPTIES
// total) are still worked out but raise a mark only when the printed Total is there and
// does not add up. Everything else a photo reads is kept, and never questioned.
//
// Each page is also read by the server's second reader; a yardstick value the two read
// differently, that the paper's own sums could not settle, is one "check" mark with the
// value or two values to tap (paper.differ, from secondRead.js; chooseValue below).

import { computeSivTotals, paperNumberKey, toCentavos } from '../../../utils/sivTotals.js';
import { formatPeso } from '../../../utils/money.js';
import { filledLines, validateSivForm, withFullRows } from '../sivForm.js';
import { missingPages } from './truckloadRead.js';

const peso = (cents) => formatPeso(cents / 100);
const cents = (v) => { try { return toCentavos(v); } catch { return undefined; } };
const blank = (v) => v === null || v === undefined || String(v).trim() === '';
const whole = (v) => (blank(v) ? null : (Number.isInteger(Number(v)) ? Number(v) : undefined));

const HEADER_NAMES = {
  delivery_no: 'Delivery No', order_no: 'Ord.No', load_no: 'Load No', invoice_date: 'Date',
  payment_terms_days: 'Payment terms', printed_total: 'Total', containers_amount: 'Containers',
  sub_total_cases: 'Sub Total cases', products: 'Products', discount: 'Discount',
  empties_count: 'Empties count', empties_amount: 'Empties amount',
  shipment_no: 'Shipment Number', delivery_date: 'Delivery Date', printed_total_cases: 'Total For Delivered Products',
};
const LINE_NAMES = {
  article_no: 'Article No', cases: 'cases', unit_price: 'price', discount_per_case: 'discount a case',
  amount: 'amount', disc_amount: 'discount amount',
};
const EMPTIES_NAMES = { delivered: 'DEL', returned: 'RET', net: 'NET', deposit_per_case: 'deposit', amount: 'amount' };

// Values the SIV cannot be entered without; everything else that was not read may be
// left blank if the paper really has nothing there.
const REQUIRED_SIV = new Set(['delivery_no']);
const REQUIRED_SIV_LINE = new Set(['cases', 'unit_price']);

// The only values a "Could not be read" mark is ever raised for.
export const MARKED_UNREAD = new Set(['delivery_no', 'load_no', 'payment_terms_days', 'printed_total', 'containers_amount']);
export const MARKED_UNREAD_LINE = new Set(['cases', 'unit_price', 'discount_per_case']);
const marksUnread = (fieldId) => {
  const [scope, , f] = fieldId.split(':');
  if (scope === 'line') return MARKED_UNREAD_LINE.has(f);
  return MARKED_UNREAD.has(fieldId);
};

/** Where a field id points on a paper, in words: "Load No", "cases, item 2". */
export function fieldName(paper, fieldId) {
  const [scope, key, f] = fieldId.split(':');
  if (scope === 'line') {
    const i = paper.form.lines.findIndex((l) => l._key === key);
    const name = LINE_NAMES[f] || f;
    return `${name}, item ${i + 1}`;
  }
  if (scope === 'empties') {
    const i = paper.form.empties.findIndex((e) => e._key === key);
    return `${EMPTIES_NAMES[f] || f}, empties row ${i + 1}`;
  }
  return HEADER_NAMES[fieldId] || fieldId;
}

/** The current value of a field id on a paper (form or printed sums). */
export function fieldValue(paper, fieldId) {
  const [scope, key, f] = fieldId.split(':');
  if (scope === 'line') {
    if (f === 'amount' || f === 'disc_amount') return paper.printed?.lines?.[key]?.[f] ?? '';
    return paper.form.lines.find((l) => l._key === key)?.[f] ?? '';
  }
  if (scope === 'empties') return paper.form.empties.find((e) => e._key === key)?.[f] ?? '';
  if (paper.printed && fieldId in paper.printed && !(fieldId in paper.form)) return paper.printed[fieldId];
  return paper.form[fieldId] ?? '';
}

const capital = (t) => t.charAt(0).toUpperCase() + t.slice(1);

/**
 * A value tapped on a "check it on the paper" mark: it goes into its box, and the mark
 * is settled even when it is the value already there.
 */
export function chooseValue(paper, fieldId, value) {
  const [scope, key, f] = fieldId.split(':');
  const form = scope === 'line'
    ? { ...paper.form, lines: paper.form.lines.map((l) => (l._key === key ? { ...l, [f]: value } : l)) }
    : { ...paper.form, [fieldId]: value };
  return { ...paper, form, decided: { ...(paper.decided || {}), [fieldId]: value } };
}

const isRequired = (paper, fieldId) => {
  const [scope, , f] = fieldId.split(':');
  if (scope === 'line') return REQUIRED_SIV_LINE.has(f);
  return REQUIRED_SIV.has(fieldId);
};

const known = (v) => v !== null && v !== undefined;

/**
 * One item's Amount and Discount amount, worked out — the figures the review card shows
 * and the line marks check, in centavos: cases × price per case, and cases × discount
 * per case (as a positive figure; the card shows it as a minus). Each is null while its
 * cases or its price (or discount) is blank or not a number. The paper's own printed
 * figure is kept beside it, and `…Differs` is true only when that figure was read and
 * does not match.
 * @param {object} line         a form line { cases, unit_price, discount_per_case }
 * @param {object} [printedLine] what the paper printed for it { amount, disc_amount }
 */
export function lineWorkedOut(line, printedLine = {}) {
  const c = whole(line?.cases);
  const price = cents(line?.unit_price);
  const disc = cents(line?.discount_per_case);
  const amount = known(c) && known(price) ? c * price : null;
  const discAmount = known(c) && known(disc) ? c * Math.abs(disc) : null;
  const pa = cents(printedLine?.amount);
  const pd = cents(printedLine?.disc_amount);
  const paperAmount = known(pa) ? pa : null;
  const paperDiscAmount = known(pd) ? Math.abs(pd) : null;
  return {
    amount, discAmount, paperAmount, paperDiscAmount,
    amountDiffers: amount !== null && paperAmount !== null && amount !== paperAmount,
    discAmountDiffers: discAmount !== null && paperDiscAmount !== null && discAmount !== paperDiscAmount,
  };
}

/** The Delivery No printed on these papers so far: 9 digits starting 80. A hint only. */
export const DELIVERY_NO_SHAPE = /^80\d{7}$/;

/**
 * Marks for one SIV paper.
 * @param {object} paper  a review paper (truckloadRead.js sivReviewPaper)
 * @param {object} ctx
 * @param {(key:string)=>object|null} [ctx.findDuplicate]  an SIV already entered with this Delivery No
 * @param {Set<string>} [ctx.repeatedInSession]  paper ids whose Delivery No another paper here already has
 */
export function sivMarks(rawPaper, ctx = {}) {
  const paper = { ...rawPaper, form: withFullRows(rawPaper.form) };
  const marks = [];
  const sums = [];
  const { form, printed } = paper;
  const lines = filledLines(form);

  // Could not be read — only the values the yardstick reads.
  for (const fieldId of paper.unread || []) {
    const v = fieldValue(paper, fieldId);
    if (!fieldExists(paper, fieldId) || !marksUnread(fieldId)) continue;
    const required = isRequired(paper, fieldId);
    marks.push({
      id: `unread:${fieldId}`, type: 'unread', level: required ? 'fix' : 'check', fields: [fieldId],
      text: `Could not be read: ${fieldName(paper, fieldId)}. Type it from the paper.`,
      accept: required ? null : 'Leave it blank',
      fixed: !blank(v),
    });
  }

  // Read two ways by the two readers (secondRead.js), or by one of them only, and the
  // paper's sums could not say which: the value, or the two values, to tap. Typing
  // another value settles it too.
  for (const [fieldId, d] of Object.entries(paper.differ || {})) {
    if (!fieldExists(paper, fieldId)) continue;
    const v = String(fieldValue(paper, fieldId) ?? '');
    marks.push({
      id: `differ:${fieldId}`, type: 'differ', level: 'check', fields: [fieldId],
      text: `${capital(fieldName(paper, fieldId))}: check it on the paper.`,
      choices: d.choices,
      fixed: Boolean(paper.decided?.[fieldId]) || v !== String(d.filled ?? ''),
    });
  }

  // The sums. An item's Amount and Discount amount are worked out, never typed: a line
  // that does not add up points at its cases, price and discount, the boxes there are.
  lines.forEach((l, i) => {
    const c = whole(l.cases);
    const w = lineWorkedOut(l, printed?.lines?.[l._key]);
    if (c && w.amountDiffers) {
      sums.push(sumMark(`sum:line:${l._key}:amount`, [`line:${l._key}:cases`, `line:${l._key}:unit_price`],
        `Item ${i + 1} does not add up: ${c} × ${peso(cents(l.unit_price))} = ${peso(w.amount)}, but the paper's amount reads ${peso(w.paperAmount)}. Check the cases and the price against the paper.`));
    }
    if (c && w.discAmountDiffers) {
      sums.push(sumMark(`sum:line:${l._key}:discount`, [`line:${l._key}:cases`, `line:${l._key}:discount_per_case`],
        `Item ${i + 1}'s discount does not add up: ${c} × ${peso(Math.abs(cents(l.discount_per_case)))} = ${peso(w.discAmount)}, but the paper's discount amount reads ${peso(w.paperDiscAmount)}. Check the cases and the discount a case against the paper.`));
    }
  });
  // With a page missing, the paper's own sums (Sub Total, Products, Discount, Total)
  // cover items not here: they are checked once every page is, not marked now.
  const pagesBefore = missingPages(paper.pages || []);
  const allPages = !(pagesBefore.known && pagesBefore.missing.length);
  const caseSum = lines.reduce((n, l) => n + (whole(l.cases) || 0), 0);
  const allCases = allPages && lines.every((l) => whole(l.cases));
  const subTotal = whole(printed?.sub_total_cases);
  if (subTotal !== null && subTotal !== undefined && allCases && lines.length && subTotal !== caseSum) {
    sums.push(sumMark('sum:subtotal', ['sub_total_cases', ...lines.map((l) => `line:${l._key}:cases`)],
      `The cases add up to ${caseSum}, but Sub Total reads ${subTotal}. Check each item's cases and the Sub Total against the paper.`));
  }
  let totals = null;
  try {
    totals = computeSivTotals({
      lines: lines.map((l) => ({ cases: Number(l.cases), unit_price: cents(l.unit_price) === undefined ? null : l.unit_price,
        discount_per_case: cents(l.discount_per_case) === undefined ? null : l.discount_per_case })),
      containers_amount: cents(form.containers_amount) === undefined ? null : form.containers_amount,
      printed_total: cents(form.printed_total) === undefined ? null : form.printed_total,
    });
  } catch { totals = null; }
  const linesComplete = allPages && lines.length > 0 && lines.every((l) => whole(l.cases) && cents(l.unit_price) !== null && cents(l.unit_price) !== undefined);
  const products = cents(printed?.products);
  if (totals && linesComplete && products !== null && products !== undefined && products !== totals.products) {
    sums.push(sumMark('sum:products', ['products', ...lines.map((l) => `line:${l._key}:unit_price`)],
      `The items add up to ${peso(totals.products)}, but Products reads ${peso(products)}. Check the cases and prices against the paper.`));
  }
  const discount = cents(printed?.discount);
  if (totals && linesComplete && discount !== null && discount !== undefined && Math.abs(discount) !== totals.discount) {
    sums.push(sumMark('sum:discount', ['discount', ...lines.map((l) => `line:${l._key}:discount_per_case`)],
      `The item discounts add up to ${peso(totals.discount)}, but Discount reads ${peso(Math.abs(discount))}. Check each discount against the paper.`));
  }
  // EMPTIES.
  const rows = form.empties.filter((e) => !['code', 'delivered', 'returned', 'net', 'deposit_per_case', 'amount'].every((k) => blank(e[k])));
  rows.forEach((e, i) => {
    const d = whole(e.delivered); const r = whole(e.returned); const n = whole(e.net);
    const dep = cents(e.deposit_per_case); const amt = cents(e.amount);
    const bad = [];
    if (d !== null && d !== undefined && r !== null && r !== undefined && n !== null && n !== undefined && d - r !== n) bad.push(`DEL ${d} − RET ${r} should be NET ${d - r}, not ${n}`);
    if (n !== null && n !== undefined && dep && amt !== null && amt !== undefined && n * dep !== amt) bad.push(`NET ${n} × ${peso(dep)} = ${peso(n * dep)}, but the amount reads ${peso(amt)}`);
    if (bad.length) {
      sums.push(sumMark(`sum:empties:${e._key}`, ['delivered', 'returned', 'net', 'deposit_per_case', 'amount'].map((f) => `empties:${e._key}:${f}`),
        `Empties row ${i + 1} does not add up: ${bad.join('; ')}. Check it against the paper.`));
    }
  });
  const nets = rows.map((e) => whole(e.net));
  const amts = rows.map((e) => cents(e.amount));
  const eCount = whole(printed?.empties_count);
  if (eCount !== null && eCount !== undefined && nets.every((v) => v !== null && v !== undefined)) {
    const sum = nets.reduce((a, b) => a + b, 0);
    if (sum !== eCount) {
      sums.push(sumMark('sum:empties-count', ['empties_count', ...rows.map((e) => `empties:${e._key}:net`)],
        `The empties NET add up to ${sum}, but the empties count reads ${eCount}. Check them against the paper.`));
    }
  }
  const eAmount = cents(printed?.empties_amount);
  if (eAmount !== null && eAmount !== undefined && amts.every((v) => v !== null && v !== undefined)) {
    const sum = amts.reduce((a, b) => a + b, 0);
    if (sum !== eAmount) {
      sums.push(sumMark('sum:empties-amount', ['empties_amount', ...rows.map((e) => `empties:${e._key}:amount`)],
        `The empties amounts add up to ${peso(sum)}, but the empties total reads ${peso(eAmount)}. Check them against the paper.`));
    }
  }
  const containers = cents(form.containers_amount);
  if (eAmount !== null && eAmount !== undefined && containers !== null && containers !== undefined && containers !== eAmount) {
    sums.push(sumMark('sum:containers', ['containers_amount', 'empties_amount'],
      `Containers reads ${peso(containers)}, but the empties total reads ${peso(eAmount)}. They should be the same; check both against the paper.`));
  }
  // The printed sums speak only when the printed Total is there and does not add up.
  if (totals && linesComplete && totals.printed !== null && !totals.rule) {
    marks.push({
      ...sumMark('sum:total', ['printed_total', 'containers_amount', ...lines.map((l) => `line:${l._key}:unit_price`)],
        `The Total does not add up: printed ${peso(totals.printed)}; worked out ${peso(totals.plain)}, or ${peso(totals.withDeduction)} with the 1% deduction. Check the prices, cases, Containers and Total against the paper.`),
      accept: 'Enter it with “Total differs”',
    });
    marks.push(...sums);
  }

  // Pages.
  const pages = missingPages(paper.pages || []);
  if (pages.known && pages.missing.length) {
    marks.push({
      id: 'pages:missing', type: 'pages', level: 'check', fields: [],
      text: `${pages.missing.length === 1 ? `Page ${pages.missing[0]}` : `Pages ${pages.missing.join(', ')}`} of ${pages.of} ${pages.missing.length === 1 ? 'is' : 'are'} not here. Add a photo of ${pages.missing.length === 1 ? 'it' : 'them'}, or enter this SIV without ${pages.missing.length === 1 ? 'it' : 'them'}. Its sums are checked once every page is here.`,
      accept: 'Enter it without that page', fixed: false,
    });
  } else if (!pages.known && !paper.hasSummary) {
    marks.push({
      id: 'pages:unknown', type: 'pages', level: 'check', fields: [],
      text: 'Could not read “Page … of …”, and this SIV has no TRANSACTION SUMMARY. Check that every page of it is here.',
      accept: 'Every page is here', fixed: false,
    });
  }

  // Numbers.
  const deliveryNo = String(form.delivery_no || '').trim();
  if (deliveryNo && !DELIVERY_NO_SHAPE.test(deliveryNo)) {
    marks.push({
      id: 'warn:delivery-no', type: 'shape', level: 'warn', fields: ['delivery_no'],
      text: `Delivery No ${deliveryNo} is not 9 digits starting with 80, like the others so far. Look at the paper to be sure.`,
      fixed: false,
    });
  }
  const key = paperNumberKey(deliveryNo);
  const dup = key && ctx.findDuplicate ? ctx.findDuplicate(key) : null;
  if (dup) {
    marks.push({
      id: 'info:duplicate', type: 'duplicate', level: 'info', fields: ['delivery_no'],
      text: `SIV ${dup.delivery_no} is already entered${dup._where ? ` (${dup._where})` : ''}. This one will be left out. If the Delivery No was read wrong, correct it.`,
      fixed: false,
    });
  } else if (ctx.repeatedInSession?.has(paper.id)) {
    marks.push({
      id: 'info:duplicate', type: 'duplicate', level: 'info', fields: ['delivery_no'],
      text: `Another SIV here has the same Delivery No ${deliveryNo}. This one will be left out. If the Delivery No was read wrong, correct it.`,
      fixed: false,
    });
  }
  // What the SIV form itself refuses (full cases over what was delivered, …).
  const errs = validateSivForm(form, { deliveryNoRequired: false });
  const formProblems = formErrorList(paper, errs);
  if (formProblems.length) {
    marks.push({
      id: 'form', type: 'form', level: 'fix', fields: formProblems.map((p) => p.fieldId),
      text: formProblems.map((p) => p.text).join(' '), fixed: false,
    });
  }
  return finish(paper, marks);
}

function sumMark(id, fields, text) {
  return { id, type: 'sum', level: 'check', fields, text, accept: 'The paper says this', fixed: false };
}

function fieldExists(paper, fieldId) {
  const [scope, key] = fieldId.split(':');
  if (scope === 'line') return paper.form.lines.some((l) => l._key === key);
  if (scope === 'empties') return paper.form.empties.some((e) => e._key === key);
  if (scope === 'returned') return (paper.form.returned_empties || []).some((e) => e._key === key);
  if (scope === 'full') return (paper.form.full_rows || []).some((r) => r._key === key);
  return true;
}

function formErrorList(paper, errs) {
  const out = [];
  const unreadBlank = (fieldId) => (paper.unread || []).includes(fieldId) && blank(fieldValue(paper, fieldId));
  for (const k of ['received_at', 'payment_terms_days', 'printed_total', 'containers_amount']) {
    if (errs[k] && !unreadBlank(k)) out.push({ fieldId: k, text: errs[k] });
  }
  if (errs.lines) out.push({ fieldId: 'lines', text: errs.lines });
  for (const [key, le] of Object.entries(errs.lineErrors || {})) {
    const i = paper.form.lines.findIndex((l) => l._key === key);
    for (const [f, t] of Object.entries(le)) {
      if (unreadBlank(`line:${key}:${f}`)) continue; // already marked as not read
      out.push({ fieldId: `line:${key}:${f}`, text: `Item ${i + 1}: ${t}` });
    }
  }
  // What went back (typed by the person, never read): a Full or Empties row not finished.
  for (const [key, fe] of Object.entries(errs.fullErrors || {})) {
    const i = (paper.form.full_rows || []).findIndex((r) => r._key === key);
    for (const [f, t] of Object.entries(fe)) out.push({ fieldId: `full:${key}:${f}`, text: `Full, row ${i + 1}: ${t}` });
  }
  for (const [key, re] of Object.entries(errs.returnedErrors || {})) {
    const i = (paper.form.returned_empties || []).findIndex((e) => e._key === key);
    for (const [f, t] of Object.entries(re)) out.push({ fieldId: `returned:${key}:${f}`, text: `Empties back, row ${i + 1}: ${t}` });
  }
  return out;
}

function finish(paper, marks) {
  return marks.map((m) => {
    const accepted = Boolean(m.accept && paper.accepted?.[m.id]);
    return { ...m, accepted, resolved: m.fixed || accepted || m.level === 'warn' || m.level === 'info' };
  });
}

/** True when the marks leave the paper out of what Confirm enters. */
export const leftOut = (paper, marks) => paper.target === 'skip' || marks.some((m) => m.type === 'duplicate');

/** Marks that still stand in the way of Confirm. */
export const blocking = (marks) => marks.filter((m) => !m.resolved && (m.level === 'fix' || m.level === 'check'));
