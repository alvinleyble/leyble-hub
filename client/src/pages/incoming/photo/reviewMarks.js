// What the review screen marks on each paper read from a photo — pure functions.
//
// A mark says, in plain words, which numbers to check against the paper. Every mark is
// one of:
//   fix    must be fixed by typing the value (a required value that could not be read,
//          or a value the SIV form refuses) — it cannot be accepted
//   check  fix it, or accept it as the paper really says (a sum that does not add up,
//          an optional value left blank, a missing page, a Load No of another truck)
//   warn   a soft warning; it never blocks (a Delivery No not shaped like the others)
//   info   said plainly, nothing to do (an SIV already entered is left out)
//
// A mark is resolved when its condition no longer holds (the person fixed the value) or
// the person accepted it (`paper.accepted[mark.id]`). Confirm waits on every unresolved
// fix and check mark of every paper that will be entered.

import { computeSivTotals, paperNumberKey, toCentavos } from '../../../utils/sivTotals.js';
import { formatPeso } from '../../../utils/money.js';
import { filledLines, validateSivForm } from '../sivForm.js';
import { filledManifestLines, manifestRowsTotal, validateManifestForm } from '../manifestForm.js';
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

const isRequired = (paper, fieldId) => {
  if (paper.kind === 'manifest') return fieldId === 'shipment_no' || /^line:.*:cases$/.test(fieldId);
  const [scope, , f] = fieldId.split(':');
  if (scope === 'line') return REQUIRED_SIV_LINE.has(f);
  return REQUIRED_SIV.has(fieldId);
};

/** The Delivery No printed on these papers so far: 9 digits starting 80. A hint only. */
export const DELIVERY_NO_SHAPE = /^80\d{7}$/;

/**
 * Marks for one SIV paper.
 * @param {object} paper  a review paper (truckloadRead.js sivReviewPaper)
 * @param {object} ctx
 * @param {(key:string)=>object|null} [ctx.findDuplicate]  an SIV already entered with this Delivery No
 * @param {Set<string>} [ctx.repeatedInSession]  paper ids whose Delivery No another paper here already has
 * @param {string|null} [ctx.truckKey]  the truckload's number (leading zeros ignored)
 */
export function sivMarks(paper, ctx = {}) {
  const marks = [];
  const { form, printed } = paper;
  const lines = filledLines(form);

  // Could not be read.
  for (const fieldId of paper.unread || []) {
    const v = fieldValue(paper, fieldId);
    if (!fieldExists(paper, fieldId)) continue;
    const required = isRequired(paper, fieldId);
    marks.push({
      id: `unread:${fieldId}`, type: 'unread', level: required ? 'fix' : 'check', fields: [fieldId],
      text: `Could not be read: ${fieldName(paper, fieldId)}. Type it from the paper.`,
      accept: required ? null : 'Leave it blank',
      fixed: !blank(v),
    });
  }

  // The sums.
  lines.forEach((l, i) => {
    const c = whole(l.cases);
    const price = cents(l.unit_price);
    const amount = cents(printed?.lines?.[l._key]?.amount);
    const disc = cents(l.discount_per_case);
    const discAmount = cents(printed?.lines?.[l._key]?.disc_amount);
    if (c && price !== null && price !== undefined && amount !== null && amount !== undefined && c * price !== amount) {
      marks.push(sumMark(`sum:line:${l._key}:amount`, [`line:${l._key}:cases`, `line:${l._key}:unit_price`, `line:${l._key}:amount`],
        `Item ${i + 1} does not add up: ${c} × ${peso(price)} = ${peso(c * price)}, but the amount reads ${peso(amount)}. Check the cases, the price and the amount against the paper.`));
    }
    if (c && disc !== null && disc !== undefined && discAmount !== null && discAmount !== undefined
        && c * Math.abs(disc) !== Math.abs(discAmount)) {
      marks.push(sumMark(`sum:line:${l._key}:discount`, [`line:${l._key}:cases`, `line:${l._key}:discount_per_case`, `line:${l._key}:disc_amount`],
        `Item ${i + 1}'s discount does not add up: ${c} × ${peso(Math.abs(disc))} = ${peso(c * Math.abs(disc))}, but the discount amount reads ${peso(Math.abs(discAmount))}. Check them against the paper.`));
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
    marks.push(sumMark('sum:subtotal', ['sub_total_cases', ...lines.map((l) => `line:${l._key}:cases`)],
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
    marks.push(sumMark('sum:products', ['products', ...lines.map((l) => `line:${l._key}:unit_price`)],
      `The items add up to ${peso(totals.products)}, but Products reads ${peso(products)}. Check the cases and prices against the paper.`));
  }
  const discount = cents(printed?.discount);
  if (totals && linesComplete && discount !== null && discount !== undefined && Math.abs(discount) !== totals.discount) {
    marks.push(sumMark('sum:discount', ['discount', ...lines.map((l) => `line:${l._key}:discount_per_case`)],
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
      marks.push(sumMark(`sum:empties:${e._key}`, ['delivered', 'returned', 'net', 'deposit_per_case', 'amount'].map((f) => `empties:${e._key}:${f}`),
        `Empties row ${i + 1} does not add up: ${bad.join('; ')}. Check it against the paper.`));
    }
  });
  const nets = rows.map((e) => whole(e.net));
  const amts = rows.map((e) => cents(e.amount));
  const eCount = whole(printed?.empties_count);
  if (eCount !== null && eCount !== undefined && nets.every((v) => v !== null && v !== undefined)) {
    const sum = nets.reduce((a, b) => a + b, 0);
    if (sum !== eCount) {
      marks.push(sumMark('sum:empties-count', ['empties_count', ...rows.map((e) => `empties:${e._key}:net`)],
        `The empties NET add up to ${sum}, but the empties count reads ${eCount}. Check them against the paper.`));
    }
  }
  const eAmount = cents(printed?.empties_amount);
  if (eAmount !== null && eAmount !== undefined && amts.every((v) => v !== null && v !== undefined)) {
    const sum = amts.reduce((a, b) => a + b, 0);
    if (sum !== eAmount) {
      marks.push(sumMark('sum:empties-amount', ['empties_amount', ...rows.map((e) => `empties:${e._key}:amount`)],
        `The empties amounts add up to ${peso(sum)}, but the empties total reads ${peso(eAmount)}. Check them against the paper.`));
    }
  }
  const containers = cents(form.containers_amount);
  if (eAmount !== null && eAmount !== undefined && containers !== null && containers !== undefined && containers !== eAmount) {
    marks.push(sumMark('sum:containers', ['containers_amount', 'empties_amount'],
      `Containers reads ${peso(containers)}, but the empties total reads ${peso(eAmount)}. They should be the same; check both against the paper.`));
  }
  if (totals && linesComplete && totals.printed !== null && !totals.rule) {
    marks.push({
      ...sumMark('sum:total', ['printed_total', 'containers_amount', ...lines.map((l) => `line:${l._key}:unit_price`)],
        `The Total does not add up: printed ${peso(totals.printed)}; worked out ${peso(totals.plain)}, or ${peso(totals.withDeduction)} with the 1% deduction. Check the prices, cases, Containers and Total against the paper.`),
      accept: 'Enter it with “Total differs”',
    });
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
  const loadKey = paperNumberKey(form.load_no);
  if (ctx.truckKey && loadKey && loadKey !== ctx.truckKey) {
    marks.push({
      id: 'load-no', type: 'load-no', level: 'check', fields: ['load_no'],
      text: `Load No ${form.load_no} differs from this truckload's number. Is it from another truck?`,
      accept: 'Keep it on this truckload', fixed: paper.target !== 'this',
    });
  }

  // What the SIV form itself refuses (BO and Cancelled over the cases, a missing reason…).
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

/** Marks for the load manifest paper. */
export function manifestMarks(paper, ctx = {}) {
  const marks = [];
  for (const fieldId of paper.unread || []) {
    if (!fieldExists(paper, fieldId)) continue;
    const required = isRequired(paper, fieldId);
    marks.push({
      id: `unread:${fieldId}`, type: 'unread', level: required ? 'fix' : 'check', fields: [fieldId],
      text: `Could not be read: ${fieldId.startsWith('line:') ? `cases, row ${paper.form.lines.findIndex((l) => l._key === fieldId.split(':')[1]) + 1}` : HEADER_NAMES[fieldId]}. Type it from the paper.`,
      accept: required ? null : 'Leave it blank',
      fixed: !blank(fieldValue(paper, fieldId)),
    });
  }
  const total = manifestRowsTotal(paper.form);
  const rows = filledManifestLines(paper.form);
  if (total.matches === false && rows.every((l) => whole(l.cases))) {
    marks.push(sumMark('sum:manifest-total', ['printed_total_cases', ...rows.map((l) => `line:${l._key}:cases`)],
      `The rows add up to ${total.sum} cases, but Total For Delivered Products reads ${total.printed}. Check each row's cases and the total against the paper.`));
  }
  const pages = missingPages(paper.pages || []);
  if (pages.known && pages.missing.length) {
    marks.push({
      id: 'pages:missing', type: 'pages', level: 'check', fields: [],
      text: `Page ${pages.missing.join(', ')} of ${pages.of} of the load manifest is not here. Add a photo of it, or save the load manifest without it.`,
      accept: 'Save it without that page', fixed: false,
    });
  } else if (!pages.known) {
    marks.push({
      id: 'pages:unknown', type: 'pages', level: 'check', fields: [],
      text: 'Could not read “Page … of …” on the load manifest. Check that every page of it is here.',
      accept: 'Every page is here', fixed: false,
    });
  }
  if (ctx.alreadyHasManifest) {
    marks.push({
      id: 'info:manifest-exists', type: 'duplicate', level: 'info', fields: [],
      text: 'This truckload already has a load manifest. This one will be left out.',
      fixed: false,
    });
  }
  if (ctx.otherTruck) {
    marks.push({
      id: 'load-no', type: 'load-no', level: 'check', fields: ['shipment_no'],
      text: `Shipment Number ${paper.form.shipment_no} is not this truckload's. Is it from another truck?`,
      accept: null, fixed: paper.target !== 'this',
    });
  }
  const errs = validateManifestForm(paper.form);
  const problems = [];
  if (errs.shipment_no && !(paper.unread || []).includes('shipment_no')) problems.push({ fieldId: 'shipment_no', text: errs.shipment_no });
  if (errs.printed_total_cases) problems.push({ fieldId: 'printed_total_cases', text: errs.printed_total_cases });
  if (errs.lines) problems.push({ fieldId: 'lines', text: errs.lines });
  for (const [k, le] of Object.entries(errs.lineErrors || {})) {
    const i = paper.form.lines.findIndex((l) => l._key === k);
    for (const [f, t] of Object.entries(le)) {
      if ((paper.unread || []).includes(`line:${k}:${f}`) && blank(fieldValue(paper, `line:${k}:${f}`))) continue;
      problems.push({ fieldId: `line:${k}:${f}`, text: `Row ${i + 1}: ${t}` });
    }
  }
  if (problems.length) {
    marks.push({ id: 'form', type: 'form', level: 'fix', fields: problems.map((p) => p.fieldId), text: problems.map((p) => p.text).join(' '), fixed: false });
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
  return true;
}

function formErrorList(paper, errs) {
  const out = [];
  const unreadBlank = (fieldId) => (paper.unread || []).includes(fieldId) && blank(fieldValue(paper, fieldId));
  for (const k of ['supplier_name', 'received_at', 'payment_terms_days', 'printed_total', 'containers_amount']) {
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
  // What went back (typed by the person, never read): an Empties row not finished.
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
