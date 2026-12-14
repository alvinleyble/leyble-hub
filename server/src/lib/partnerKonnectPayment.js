// What the AR shows about paying a bill: still to pay, a payment on its way, or paid.
// Worked out on every read from the kept documents (migration 067) and never stored,
// like the rest of the AR check (lib/partnerKonnectCheck.js, which calls this for every
// Delivery No. it lists). These are words for what the AR shows, not reminders: nothing
// here knows about due dates.
//
// On the AR's Statement of Account each bill row has a checkbox the owners tick to choose
// what to pay. A LOCKED (greyed-out) checkbox means the row can no longer be ticked: it is
// paid, or it was ticked for a payment still on its way. The page reader reads only that
// (never whether a box is ticked); `locked` is null where it was not told.
//
// ── One line on the statement as last read ────────────────────────────────────
// still to pay      not locked, and an Open Amount showing (that amount)
// payment on its way
//                   locked, and an Open Amount still showing (that amount); or locked
//                   with 0.00 open and nothing applied to cover it: neither an Amount
//                   Paid nor an Offsetting Amount (the whole Invoice Amount, less what
//                   was applied) — the AR zeroes the open amount of a bill ticked for a
//                   payment before the payment is applied
// paid              0.00 open, and an Amount Paid or an Offsetting Amount covers its
//                   Invoice Amount
// unknown (null)    `locked` was never read for it, or no Open Amount was kept, or not
//                   locked with 0.00 open and nothing applied
//
// ── A bill: the lines under one Delivery No. ──────────────────────────────────
// On the statement as last read, the bill's lines there with a positive Invoice Amount
// decide it, whatever the check adds into its total (a remainder line or a stand-in is
// what is open now; the lines it stands for have left): still to pay when any of them is,
// else a payment on its way when any of them is, else paid. A credit is never a bill to
// pay. Unknown when any of those lines is unknown, or when only credits are there.
// Gone from the statement as last read: paid when every line it last showed — leaving
// out lines a stand-in took the place of (the check's `replaced_by` / `stands_in`) — was
// seen with 0.00 open as it left. A line that left still open was taken back, not paid:
// unknown.
//
// Money in centavos, as the check's lines carry it.

const STATES = ['to_pay', 'on_way', 'paid'];

const abs = (v) => Math.abs(Number.isInteger(v) ? v : 0);

/**
 * One line's state on the statement as last read.
 * @param {object} line  { amount, open_amount, amount_paid, offsetting_amount, locked } (centavos)
 * @returns {{ state: 'to_pay'|'on_way'|'paid', amount: number }|null}
 */
function linePayment(line) {
  if (!line || (line.locked !== true && line.locked !== false)) return null;
  const open = line.open_amount;
  if (!Number.isInteger(open)) return null;
  if (open !== 0) return { state: line.locked ? 'on_way' : 'to_pay', amount: open };
  const applied = abs(line.amount_paid) + abs(line.offsetting_amount);
  const whole = abs(line.amount);
  if (applied > 0 && applied >= whole) return { state: 'paid', amount: 0 };
  if (!line.locked) return null;
  const sign = Number.isInteger(line.amount) && line.amount < 0 ? -1 : 1;
  return { state: 'on_way', amount: sign * (whole - applied) };
}

/**
 * A bill's state, from the check's lines under its Delivery No.
 * @param {object[]} lines          the check's lines (lineFrom), stand-ins already marked
 * @param {number|null} latestId    the id of the latest reading whose outcome is `read`
 * @returns {{ state: 'to_pay'|'on_way'|'paid', amount: number|null }|null}
 *   amount: what is still to pay, or on its way; null for paid
 */
function billPayment(lines, latestId) {
  if (latestId === null || latestId === undefined || !lines?.length) return null;
  const current = lines.filter((l) => l.last_seen_reading_id === latestId);
  if (!current.length) {
    const stoodFor = new Set(lines.flatMap((l) => l.stands_in || []));
    const last = lines.filter((l) => !l.replaced_by && !stoodFor.has(l.document_no));
    if (!last.some((l) => Number.isInteger(l.amount) && l.amount > 0)) return null;
    return last.every((l) => l.open_amount === 0) ? { state: 'paid', amount: null } : null;
  }
  const bills = current.filter((l) => Number.isInteger(l.amount) && l.amount > 0);
  if (!bills.length) return null;
  const each = bills.map(linePayment);
  if (each.some((s) => s === null)) return null;
  for (const state of ['to_pay', 'on_way']) {
    const of = each.filter((s) => s.state === state);
    if (of.length) return { state, amount: of.reduce((sum, s) => sum + s.amount, 0) };
  }
  return { state: 'paid', amount: null };
}

/**
 * The summary the AR check's bar shows: how many bills are still to pay and their total,
 * how many have a payment on its way and theirs. Only bills (a Delivery No.'s positive
 * lines); credits and the store's own payment documents are never in either total. The
 * store's payment documents still open on the statement are listed apart, each one a
 * payment on its way.
 *
 * @param {object[]} bills     { payment } for every Delivery No. on the statement as last read
 * @param {object[]} payments  { document_no, doc_date, open_amount } own payment documents
 *                             on the statement as last read
 * @param {boolean}  known     some line on the statement as last read had its checkbox read
 */
function paymentSummary({ bills = [], payments = [], known = false } = {}) {
  const tally = (state) => {
    const of = bills.filter((b) => b.payment?.state === state);
    return { count: of.length, total: of.reduce((s, b) => s + (b.payment.amount || 0), 0) };
  };
  return {
    known,
    to_pay: tally('to_pay'),
    on_way: tally('on_way'),
    paid: tally('paid').count,
    payment_documents: payments
      .filter((p) => Number.isInteger(p.open_amount) && p.open_amount !== 0)
      .map((p) => ({ document_no: p.document_no, doc_date: p.doc_date, amount: Math.abs(p.open_amount), state: 'on_way' })),
  };
}

module.exports = { STATES, linePayment, billPayment, paymentSummary };
