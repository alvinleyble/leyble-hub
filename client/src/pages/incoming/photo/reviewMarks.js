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
// the printed sums the app works out (each item's Amount and Discount amount, Sub Total,
// Products, Discount, each EMPTIES row's NET and Amount and their totals, Containers)
// are checked against what the paper printed, but raise a mark only when the printed
// Total is there and does not add up. A mark points only at boxes there are (cases,
// prices, discounts, DEL, RET, deposits). A printed figure cut off at the form's edge
// ("6,40…") is never a number: it agrees when its digits are the start of the figure
// worked out (utils/paperFigures.js). Everything else a photo reads is kept, and never
// questioned.
//
// Each page is also read by the server's second reader; a yardstick value the two read
// differently, that the paper's own sums could not settle, is one "check" mark with the
// value or two values to tap (paper.differ, from secondRead.js; chooseValue below).
// What was settled without asking — a value the second reader concluded from the rest of
// the page, Containers 0 with no EMPTIES block, a reading the paper cannot print — is a
// plain note beside the marks (readerNotes below), never a mark.

import { paperNumberKey, toCentavos } from '../../../utils/sivTotals.js';
import { formatPeso } from '../../../utils/money.js';
import {
  containersOf, emptiesTotals, emptiesWorkedOut, filledEmpties, filledLines, formTotals, lineWorkedOut,
  paperAgainst, validateSivForm, withFullRows,
} from '../sivForm.js';
import { missingPages } from './truckloadRead.js';
import { joinedWords } from './pageJoin.js';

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

// The worked-out figures live in the yardstick (sivForm.js); the marks and the screens
// read them from there.
export { lineWorkedOut, emptiesWorkedOut };

// A paper figure, for a mark: "₱2,800.00", or "155,20… (cut off)".
const paperWords = (p) => (p.cut ?? peso(p.cents));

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

  // Containers is worked out from the EMPTIES block whenever it holds a row: then the
  // printed Containers is only a check, never asked for.
  const containers = containersOf(form);
  const asked = (fieldId) => !(fieldId === 'containers_amount' && containers.workedOut);

  // Could not be read — only the values the yardstick reads.
  for (const fieldId of paper.unread || []) {
    const v = fieldValue(paper, fieldId);
    if (!fieldExists(paper, fieldId) || !marksUnread(fieldId) || !asked(fieldId)) continue;
    const required = isRequired(paper, fieldId);
    marks.push({
      id: `unread:${fieldId}`, type: 'unread', level: required ? 'fix' : 'check', fields: [fieldId],
      // A form nothing was read into (the website with no reading, truckloadRead.js
      // `typed`): nobody tried to read it, so it only says what to do.
      text: paper.typed ? `Type the ${fieldName(paper, fieldId)} from the paper.`
        : `Could not be read: ${fieldName(paper, fieldId)}. Type it from the paper.`,
      accept: required ? null : 'Leave it blank',
      fixed: !blank(v),
    });
  }

  // Read two ways by the two readers (secondRead.js), or by one of them only, and the
  // paper's sums could not say which: the value, or the two values, to tap. Typing
  // another value settles it too.
  for (const [fieldId, d] of Object.entries(paper.differ || {})) {
    if (!fieldExists(paper, fieldId) || !asked(fieldId)) continue;
    const v = String(fieldValue(paper, fieldId) ?? '');
    marks.push({
      id: `differ:${fieldId}`, type: 'differ', level: 'check', fields: [fieldId],
      // With why, when the AR's number is offered first (knownNumbers.js).
      text: `${capital(fieldName(paper, fieldId))}: check it on the paper.${d.why ? ` ${d.why}` : ''}`,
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
        `Item ${i + 1} does not add up: ${c} × ${peso(cents(l.unit_price))} = ${peso(w.amount)}, but the paper's amount reads ${w.paperAmountCut ?? peso(w.paperAmount)}. Check the cases and the price against the paper.`));
    }
    if (c && w.discAmountDiffers) {
      sums.push(sumMark(`sum:line:${l._key}:discount`, [`line:${l._key}:cases`, `line:${l._key}:discount_per_case`],
        `Item ${i + 1}'s discount does not add up: ${c} × ${peso(Math.abs(cents(l.discount_per_case)))} = ${peso(w.discAmount)}, but the paper's discount amount reads ${w.paperDiscAmountCut ?? peso(w.paperDiscAmount)}. Check the cases and the discount a case against the paper.`));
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
    sums.push(sumMark('sum:subtotal', lines.map((l) => `line:${l._key}:cases`),
      `The cases add up to ${caseSum}, but Sub Total reads ${subTotal}. Check each item's cases and the Sub Total against the paper.`));
  }
  let totals = null;
  try { totals = formTotals(form); } catch { totals = null; }
  const linesComplete = allPages && lines.length > 0 && lines.every((l) => whole(l.cases) && cents(l.unit_price) !== null && cents(l.unit_price) !== undefined);
  const products = paperAgainst(printed?.products, totals?.products ?? null);
  if (totals && linesComplete && products.differs) {
    sums.push(sumMark('sum:products', lines.map((l) => `line:${l._key}:unit_price`),
      `The items add up to ${peso(totals.products)}, but Products reads ${paperWords(products)}. Check the cases and prices against the paper.`));
  }
  const discount = paperAgainst(printed?.discount, totals?.discount ?? null, { size: true });
  if (totals && linesComplete && discount.differs) {
    sums.push(sumMark('sum:discount', lines.map((l) => `line:${l._key}:discount_per_case`),
      `The item discounts add up to ${peso(totals.discount)}, but Discount reads ${paperWords(discount)}. Check each discount against the paper.`));
  }
  // EMPTIES: each row's NET and Amount are worked out (DEL − RET, NET × deposit); the
  // paper's own figures point at DEL, RET and the deposit when they differ.
  const rows = filledEmpties(form);
  const rowInputs = (e) => ['delivered', 'returned', 'deposit_per_case'].map((f) => `empties:${e._key}:${f}`);
  rows.forEach((e, i) => {
    const w = emptiesWorkedOut(e);
    const bad = [];
    if (w.netDiffers) bad.push(`DEL ${whole(e.delivered)} − RET ${whole(e.returned) ?? 0} = NET ${w.net}, but the paper's NET reads ${w.paperNet}`);
    if (w.amountDiffers) bad.push(`NET ${w.net} × ${peso(cents(e.deposit_per_case))} = ${peso(w.amount)}, but the paper's amount reads ${w.paperAmountCut ?? peso(w.paperAmount)}`);
    if (bad.length) {
      sums.push(sumMark(`sum:empties:${e._key}`, rowInputs(e),
        `Empties row ${i + 1} does not add up: ${bad.join('; ')}. Check DEL, RET and the deposit against the paper.`));
    }
  });
  const et = emptiesTotals(form);
  const eCount = whole(printed?.empties_count);
  if (rows.length && et.count !== null && known(eCount) && et.count !== eCount) {
    sums.push(sumMark('sum:empties-count', rows.flatMap((e) => rowInputs(e).slice(0, 2)),
      `The empties NET add up to ${et.count}, but the empties count reads ${eCount}. Check DEL and RET against the paper.`));
  }
  const eAmount = paperAgainst(printed?.empties_amount, rows.length ? et.amount : null);
  if (eAmount.differs) {
    sums.push(sumMark('sum:empties-amount', rows.flatMap(rowInputs),
      `The empties amounts add up to ${peso(et.amount)}, but the empties total reads ${paperWords(eAmount)}. Check DEL, RET and the deposits against the paper.`));
  }
  if (containers.workedOut) {
    // The paper's Containers is Total Empties printed again: a check on the rows.
    const printedContainers = paperAgainst(form.containers_amount, containers.cents);
    if (printedContainers.differs) {
      sums.push(sumMark('sum:containers', rows.flatMap(rowInputs),
        `Total Empties works out to ${peso(containers.cents)}, but Containers reads ${paperWords(printedContainers)}. Check DEL, RET and the deposits against the paper.`));
    }
  } else {
    const typed = cents(form.containers_amount);
    const ePrinted = cents(printed?.empties_amount);
    if (known(ePrinted) && known(typed) && typed !== ePrinted) {
      sums.push(sumMark('sum:containers', ['containers_amount'],
        `Containers reads ${peso(typed)}, but the empties total reads ${peso(ePrinted)}. They should be the same; check both against the paper.`));
    }
  }
  // The printed sums speak only when the printed Total is there and does not add up. A
  // cut-off printed Total whose digits agree with the Total worked out adds up; one that
  // does not cannot be stored as a figure, so accepting it enters the SIV without one.
  const cutDiffers = totals?.printedCut && !totals.printedCut.agrees;
  if (totals && linesComplete && ((totals.printed !== null && !totals.rule) || cutDiffers)) {
    const fields = ['printed_total', ...(containers.workedOut ? rows.flatMap(rowInputs) : ['containers_amount']),
      ...lines.map((l) => `line:${l._key}:unit_price`)];
    marks.push({
      ...sumMark('sum:total', fields,
        `The Total does not add up: printed ${cutDiffers ? totals.printedCut.text : peso(totals.printed)}; worked out ${peso(totals.plain)}, or ${peso(totals.withDeduction)} with the 1% deduction. Check the prices, cases, ${containers.workedOut ? 'empties' : 'Containers'} and Total against the paper.`),
      accept: cutDiffers ? 'Enter it without the printed Total' : 'Enter it with “Total differs”',
    });
    marks.push(...sums);
  }

  // Pages. A page brought in from another set in "To enter" says so, once (pageJoin.js).
  const joinedHere = (ctx.joined || []).filter((j) => (paper.pageIds || []).includes(j.pageId));
  if (joinedHere.length) {
    marks.push({ id: 'info:joined', type: 'joined', level: 'info', fields: [], text: joinedWords(joinedHere) });
  }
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

  // A page the second reader read as another SIV's here, that did not fit it.
  if (paper.apart?.number) {
    const a = paper.apart;
    const page = a.n ? `page ${a.n}${a.of ? ` of ${a.of}` : ''}` : 'a page';
    const why = a.why === 'page-here' ? `SIV ${a.number} already has its ${page} here`
      : a.why === 'of-differs' ? `this page says ${page}, and SIV ${a.number}'s other pages say otherwise`
        : 'no page number could be read on this page';
    marks.push({
      id: 'info:apart', type: 'apart', level: 'info', fields: [],
      text: `The second reader read Delivery No ${a.number} on this photo, but it is not put with SIV ${a.number}: ${why}. Look at the photos: remove the one that is wrong, or the one taken twice.`,
      fixed: false,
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
      text: `Already entered${dup._entered ? ` on ${dup._entered}` : ''} (SIV ${dup.delivery_no}${dup._where ? `, ${dup._where}` : ''}). Left out, so it is not entered twice. If the Delivery No was read wrong, correct it.`,
      // The same reason, once the set is finished (nothing left to correct).
      done: `already entered${dup._entered ? ` on ${dup._entered}` : ''}${dup._where ? `, ${dup._where}` : ''}. Not entered twice.`,
      // When, for the summary of what was picked (photoCheck.js).
      already: { on: dup._entered || null },
      fixed: false,
    });
  } else if (ctx.repeatedInSession?.has(paper.id)) {
    marks.push({
      id: 'info:duplicate', type: 'duplicate', level: 'info', fields: ['delivery_no'],
      text: `Another SIV here has the same Delivery No ${deliveryNo}. This one will be left out. If the Delivery No was read wrong, correct it.`,
      fixed: false,
    });
  }
  // Left out by the person: said so, with how to undo it.
  if (paper.target === 'skip') {
    marks.push({
      id: 'info:skipped', type: 'skipped', level: 'info', fields: [],
      text: 'You left this one out. It is not entered. Tap “Put it back” to enter it.',
      done: 'you left it out. Not entered.', fixed: false,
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
  for (const [key, ee] of Object.entries(errs.emptiesErrors || {})) {
    const i = paper.form.empties.findIndex((e) => e._key === key);
    for (const [f, t] of Object.entries(ee)) out.push({ fieldId: `empties:${key}:${f}`, text: `Empties row ${i + 1}: ${t}` });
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

// ── Notes: what was worked out or settled without asking ─────────────────────

const MONEY_FIELDS = new Set(['printed_total', 'containers_amount', 'unit_price', 'discount_per_case', 'amount',
  'disc_amount', 'products', 'discount', 'empties_amount', 'deposit_per_case']);
const fieldOf = (fieldId) => fieldId.split(':').pop();
/** A value as the screen writes it: money as ₱1,234.50 (Q15), anything else as it is. */
function valueWords(fieldId, v) {
  const f = fieldOf(fieldId);
  if (MONEY_FIELDS.has(f)) {
    const c = cents(v);
    if (c !== null && c !== undefined) return peso(f === 'discount_per_case' || f === 'disc_amount' || f === 'discount' ? -Math.abs(c) : c);
  }
  return String(v);
}
/** Does the field still hold this value (the person has not typed another)? */
function stillHolds(paper, fieldId, value) {
  const now = fieldValue(paper, fieldId);
  if (MONEY_FIELDS.has(fieldOf(fieldId))) {
    const a = cents(now);
    const b = cents(value);
    return a !== null && a !== undefined && b !== undefined && b !== null && Math.abs(a) === Math.abs(b);
  }
  return paperNumberKey(now) === paperNumberKey(value);
}

// Why a number was put right from what the app already knows (knownNumbers.js): the
// rest of the note after "Read as …".
const holder = (k) => (k.source === 'manifest' ? 'the load manifest here has' : 'a truckload on the list has');
const KNOWN_WHY = {
  delivery_no: {
    second: (k) => `; the AR has ${k.value} with no SIV yet, one digit from it, and the second reader read ${k.value}`,
    shape: (k) => `, which cannot be a Delivery No (not 9 digits); the AR has ${k.value} with no SIV yet, one digit from it`,
  },
  load_no: {
    second: (k) => `; ${holder(k)} ${k.held ?? k.value}, one digit from it, and the second reader read ${k.value}`,
    length: (k) => `; ${holder(k)} ${k.held ?? k.value}, the same with one digit ${k.read.length < String(k.held ?? k.value).replace(/^0+/, '').length ? 'missing' : 'extra'}`,
  },
};

const IMPOSSIBLE_WHY = {
  article_no: 'every article number is 6 digits starting with 1',
  delivery_no: 'a Delivery No is 9 digits',
};

/**
 * The plain notes a paper carries beside its marks — never a mark, never in the way of
 * Confirm. Each is { id, fields, text }:
 *   concluded   a value the second reader settled from the rest of the page, with its
 *               reason ("Containers: ₱0.00. Second reader: no EMPTIES block, so 0.")
 *   no-empties  Containers is 0 because every page is here and none has an EMPTIES block
 *               (sivForm.js containersOf), when the second reader did not already say so
 *   impossible  one reader read a value the paper cannot print, so the other's was taken
 *   known       a Delivery No or Load No read one slip from a number the app already
 *               knows (the AR, a load manifest, a truckload), put right (knownNumbers.js)
 *   agreed      the values the two readers read differently, all taken at once because
 *               exactly one way of taking them makes every printed sum agree
 * A note goes once the person types another value there.
 */
export function readerNotes(rawPaper) {
  const paper = { ...rawPaper, form: withFullRows(rawPaper.form) };
  const notes = [];
  for (const [fieldId, k] of Object.entries(paper.known || {})) {
    const why = KNOWN_WHY[fieldId]?.[k.why];
    if (!why || !stillHolds(paper, fieldId, k.value)) continue;
    notes.push({
      id: `known:${fieldId}`, type: 'known', fields: [fieldId],
      text: `${capital(fieldName(paper, fieldId))}: ${k.value}. Read as ${k.read}${why(k)}.`,
    });
  }
  for (const [fieldId, c] of Object.entries(paper.concluded || {})) {
    if (!fieldExists(paper, fieldId) || !stillHolds(paper, fieldId, c.value)) continue;
    notes.push({
      id: `concluded:${fieldId}`, type: 'concluded', fields: [fieldId],
      // On the website the server's reader is the only one (truckloadRead.js `oneReader`).
      text: `${capital(fieldName(paper, fieldId))}: ${valueWords(fieldId, c.value)}. ${paper.oneReader ? 'Reader' : 'Second reader'}: ${c.reason.replace(/\.$/, '')}.`,
    });
  }
  const containers = containersOf(paper.form);
  if (containers.noEmptiesBlock && !notes.some((n) => n.fields[0] === 'containers_amount')) {
    notes.push({
      id: 'concluded:no-empties', type: 'no-empties', fields: ['containers_amount'],
      text: containers.emptyBlock
        ? `Containers: ${peso(0)}. Every page of this SIV is here and its EMPTIES block has no row and nothing in its total, so nothing was charged for containers.`
        : `Containers: ${peso(0)}. Every page of this SIV is here and none has an EMPTIES block, so nothing was charged for containers.`,
    });
  }
  // Values the two readers read differently, taken together because exactly one way of
  // taking them makes every printed sum agree (secondRead.js): one note for them all,
  // while the person has not typed another value over any of them.
  // (Containers settled by an empty EMPTIES block has its own note above.)
  const agreed = (paper.agreed || []).filter((a) => fieldExists(paper, a.fieldId)
    && !(a.fieldId === 'containers_amount' && containers.noEmptiesBlock));
  if (agreed.length && agreed.every((a) => stillHolds(paper, a.fieldId, a.value))) {
    const words = (from) => agreed.filter((a) => a.from === from)
      .map((a) => `${capital(fieldName(paper, a.fieldId))}: ${valueWords(a.fieldId, a.value)}`).join('; ');
    const parts = [];
    if (words('second')) parts.push(`Taken from the second reading: ${words('second')}.`);
    if (words('tablet')) parts.push(`Taken from the tablet's reading: ${words('tablet')}.`);
    notes.push({
      id: 'agreed', type: 'agreed', fields: agreed.map((a) => a.fieldId),
      text: `${parts.join(' ')} The two readings differed there, and every printed sum on the paper agrees with these.`,
    });
  }
  for (const x of paper.impossible || []) {
    if (!fieldExists(paper, x.fieldId) || !stillHolds(paper, x.fieldId, x.value)) continue;
    notes.push({
      id: `impossible:${x.fieldId}`, type: 'impossible', fields: [x.fieldId],
      text: `${capital(fieldName(paper, x.fieldId))}: ${x.value}. The other reading, ${x.other}, cannot be right: ${IMPOSSIBLE_WHY[fieldOf(x.fieldId)] || 'the paper never prints it'}.`,
    });
  }
  return notes;
}

/** True when the marks leave the paper out of what Confirm enters. */
export const leftOut = (paper, marks) => paper.target === 'skip' || marks.some((m) => m.type === 'duplicate');

/** Marks that still stand in the way of Confirm. */
export const blocking = (marks) => marks.filter((m) => !m.resolved && (m.level === 'fix' || m.level === 'check'));
