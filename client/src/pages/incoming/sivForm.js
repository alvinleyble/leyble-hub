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
//     lines:   [{ article_no, description, cases, unit_price, discount_per_case,
//                 bo_cases, cancelled_cases, cancel_reason, product_id?,
//                 return_deposit_per_case? }],
//     empties: [{ code, description, delivered, returned, net, deposit_per_case, amount }],
//     returned_empties: [{ size_name, cases, deposit_per_case }],
//   }
//
// What went back on the truck (migration 055) is typed by the person, never read from
// a photo, all in one place, the Returns section: the Full part as rows of an item of
// this SIV, a number of cases and BO or Cancelled (`full_rows`, stored per item as
// `bo_cases` / `cancelled_cases`), the empties that went back as rows of a size and a
// number of cases (`returned_empties`), and — only where the EMPTIES block cannot tell
// it — the container deposit per case of an item's full cases
// (`return_deposit_per_case`).
//
// Kept in the form and sent as before, but no longer shown or typed: Ord.No, the date on
// the paper, Supplier (always Coca-Cola), Notes, an item's printed description (shown as
// plain text), a Cancelled reason, and the printed EMPTIES block. A photo still reads
// them, and correcting an SIV sends back what it was entered with.
//
// Every field is optional. Money may be a number or text ("1,234.50", "-10.00"). A line
// with no product_id is matched to our product from its article number (articleMatches.js),
// and asked about at confirmation if the article has never been seen.

import { computeSivTotals, paperNumberKey, toCentavos } from '../../utils/sivTotals.js';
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
    ...over,
  };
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
    notes:              text(siv.notes),
    lines:              finalLines,
    full_rows:          fullRowsFromLines(finalLines),
    empties:            (siv.empties || []).map((e) => emptyEmptiesLine({
      code: text(e.code), description: text(e.description),
      delivered: text(e.delivered), returned: text(e.returned), net: text(e.net),
      deposit_per_case: moneyText(e.deposit_per_case), amount: moneyText(e.amount),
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

const isBlankReturned = (e) => !['size_name', 'cases'].some((k) => String(e[k] ?? '').trim() !== '');

/** The empties-back rows that hold anything. A photo session saved before this piece has none. */
export function filledReturned(form) {
  return (form.returned_empties || []).filter((e) => !isBlankReturned(e));
}

/** Cases that went back full on one line: BO + Cancelled. */
export const fullBack = (l) => (wholeOrZero(l.bo_cases) || 0) + (wholeOrZero(l.cancelled_cases) || 0);

/** The worked-out Total for what is on the form right now (centavos). */
export function formTotals(form) {
  const safe = (v) => { try { toCentavos(v); return v; } catch { return null; } };
  return computeSivTotals({
    lines: filledLines(form).map((l) => ({
      cases: Number(l.cases), unit_price: safe(l.unit_price), discount_per_case: safe(l.discount_per_case),
    })),
    containers_amount: safe(form.containers_amount),
    printed_total: safe(form.printed_total),
  });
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
    printed_total: form.printed_total,
    containers_amount: form.containers_amount,
    lines: lines.map((l) => ({
      article_no: l.article_no, description: l.description, cases: Number(l.cases),
      unit_price: l.unit_price, discount_per_case: l.discount_per_case,
      bo_cases: l.bo_cases, cancelled_cases: l.cancelled_cases,
      return_deposit_per_case: l.return_deposit_per_case,
    })),
    empties: form.empties.filter((e) => !isBlankEmpties(e)),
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
  if (badMoney(form.printed_total)) e.printed_total = 'Type the Total as printed, e.g. 12,345.67.';
  if (badMoney(form.containers_amount)) e.containers_amount = 'Type the amount as printed, e.g. 1,500.00.';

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
    printed_total:      blank(form.printed_total),
    containers_amount:  blank(form.containers_amount) ?? '0.00',
    notes:              blank(form.notes),
    items: filledLines(form).map((l) => ({
      product_id:        Number(l.product_id),
      article_no:        blank(l.article_no),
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
    empties: form.empties.filter((e) => !isBlankEmpties(e)).map((e) => ({
      code: blank(e.code),
      description: blank(e.description),
      delivered: intOrNull(e.delivered),
      returned: intOrNull(e.returned),
      net: intOrNull(e.net),
      deposit_per_case: blank(e.deposit_per_case),
      amount: blank(e.amount),
    })),
    returned_empties: filledReturned(form).map((e) => ({
      size_name: blank(e.size_name),
      cases: intOrNull(e.cases),
      deposit_per_case: blank(e.deposit_per_case),
      ...(e.size_source === 'changed' ? { size_source: 'changed' } : {}),
    })),
  };
}
