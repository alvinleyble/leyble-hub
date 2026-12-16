// A paper read from a "To enter" photo that is an SIV already entered — nothing in doubt —
// is taken out of its set without asking (lib/photoSets.js dropEntered; the device's half
// is client/src/pages/incoming/photo/enteredDuplicates.js).
//
// The device says which papers it found: each one's Delivery No a live SIV already holds,
// both readers reading that Delivery No the same, no mark, nothing unread. The server
// does not take its word for the rest and checks, for each paper:
//
//   1. a live (not voided) SIV holds its Delivery No
//   2. every photo of it was read by the second reader, and each reading's Delivery No is
//      that Delivery No — the second half of "read the same by both readers" (the device
//      vouches for its own half)
//   3. every figure on the paper is the SIV's own (sameFigures): the header's numbers,
//      date, terms, printed Total and Containers; each item's article, cases, price and
//      discount; each EMPTIES row's code, DEL, RET and deposit — in the order printed
//
// Anything short of that and the paper stays, for the review exactly as before. What a
// person adds after the paper (BO, Cancelled, what went back) is not on the paper, and is
// never compared.

const { toCentavos, paperNumberKey, articleKey } = require('./sivTotals');

const blank = (v) => v === null || v === undefined || String(v).trim() === '';

/** A peso amount → centavos (a discount by its size); null when blank, NaN when not one. */
function money(v, { size = false } = {}) {
  if (blank(v)) return null;
  try {
    const c = toCentavos(String(v));
    return size ? Math.abs(c) : c;
  } catch {
    return NaN;
  }
}

/** A whole count → number; null when blank, NaN when not one. */
function count(v) {
  if (blank(v)) return null;
  const n = Number(String(v).trim());
  return Number.isFinite(n) ? n : NaN;
}

const day = (v) => (blank(v) ? null : String(v instanceof Date ? v.toISOString() : v).slice(0, 10));
const same = (a, b) => (a === null && b === null) || a === b; // NaN is never the same as anything

const HEADER = [
  ['delivery_no', paperNumberKey],
  ['order_no', paperNumberKey],
  ['load_no', paperNumberKey],
  ['invoice_date', day],
  ['payment_terms_days', count],
  ['printed_total', (v) => money(v)],
  ['containers_amount', (v) => money(v)],
];
const ITEM = [
  ['article_no', articleKey],
  ['cases', count],
  ['unit_price', (v) => money(v)],
  // No discount printed is a discount of nothing, as the SIV keeps it (0.00).
  ['discount_per_case', (v) => money(v, { size: true }), 0],
];
const EMPTIES = [
  ['code', paperNumberKey],
  ['delivered', count],
  ['returned', count],
  ['deposit_per_case', (v) => money(v)],
];

const keyOr = (fn, v, none) => (blank(v) ? (none === undefined ? null : fn(none)) : fn(v));
const rowsSame = (fields, a, b) => fields.every(([f, fn, none]) => same(keyOr(fn, a?.[f], none), keyOr(fn, b?.[f], none)));

/**
 * Every figure the paper prints, as read, against the SIV as stored: the field that
 * differs first, or null when they are all the same.
 * @param {object} paper  { delivery_no, order_no, load_no, invoice_date, payment_terms_days,
 *                          printed_total, containers_amount, items: [...], empties: [...] }
 * @param {object} siv    a supplier_deliveries row with its `items` and `empties`
 * @returns {string|null}
 */
function firstDifference(paper, siv) {
  if (!paper || !siv) return 'missing';
  for (const [f, fn] of HEADER) if (!same(keyOr(fn, paper[f]), keyOr(fn, siv[f]))) return f;
  const pi = Array.isArray(paper.items) ? paper.items : [];
  const si = siv.items || [];
  if (pi.length !== si.length) return 'items';
  for (let i = 0; i < pi.length; i += 1) if (!rowsSame(ITEM, pi[i], si[i])) return `item ${i + 1}`;
  const pe = Array.isArray(paper.empties) ? paper.empties : [];
  const se = siv.empties || [];
  if (pe.length !== se.length) return 'empties';
  for (let i = 0; i < pe.length; i += 1) if (!rowsSame(EMPTIES, pe[i], se[i])) return `empties row ${i + 1}`;
  return null;
}

const sameFigures = (paper, siv) => firstDifference(paper, siv) === null;

/** The live SIV holding this Delivery No, with its items and EMPTIES rows, or null. */
async function liveSivFor(q, deliveryNo) {
  const key = paperNumberKey(deliveryNo);
  if (!key) return null;
  const { rows: [siv] } = await q.query(
    `SELECT id, delivery_no, order_no, load_no, invoice_date::text AS invoice_date, payment_terms_days,
            printed_total, containers_amount
       FROM supplier_deliveries
      WHERE delivery_no_key = $1 AND voided_at IS NULL
      ORDER BY id LIMIT 1`, [key]);
  if (!siv) return null;
  const [{ rows: items }, { rows: empties }] = await Promise.all([
    q.query('SELECT article_no, cases, unit_cost AS unit_price, discount_per_case FROM supplier_delivery_items WHERE delivery_id = $1 ORDER BY id', [siv.id]),
    q.query('SELECT code, delivered, returned, deposit_per_case FROM supplier_delivery_empties WHERE delivery_id = $1 ORDER BY id', [siv.id]),
  ]);
  return { ...siv, items, empties };
}

/**
 * The second reader read each of these photos, and read this Delivery No on every one.
 * A photo with no reading kept (not read yet, the reader off or at its limit) is not.
 */
async function secondReadsDeliveryNo(q, photoIds, deliveryNo) {
  const key = paperNumberKey(deliveryNo);
  if (!key || !photoIds.length) return false;
  const { rows } = await q.query(
    `SELECT DISTINCT ON (photo_id) photo_id, reading FROM second_reader_calls
      WHERE photo_id = ANY($1::int[]) AND outcome = 'read' ORDER BY photo_id, id DESC`, [photoIds]);
  if (rows.length !== new Set(photoIds).size) return false;
  return rows.every((r) => paperNumberKey(r.reading?.header?.delivery_no) === key);
}

module.exports = { firstDifference, sameFigures, liveSivFor, secondReadsDeliveryNo };
