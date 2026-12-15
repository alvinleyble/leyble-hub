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
// ── The bills a payment covers ────────────────────────────────────────────────
// The AR never says which bills one of the store's payments is for. The readings do say
// it, as long as they read the checkboxes: ticking bills for a payment locks them, and the
// payment's own line shows up. So for each payment still open on the statement as last
// read, the bills it covers are the lines (a bill, a credit, a penalty; never a payment
// of the store's own) whose checkbox went from not locked, in the last reading that
// counts before the payment was first seen, to locked, in the reading that first showed
// it. Each is listed with the amount it showed open in that reading before (its Invoice
// Amount when no Open Amount was kept there). Worked out from the two readings' own rows
// (partnerkonnect_readings.rows), which never change, so the list stays the same however
// the AR changes those lines later.
//
// Where the two readings cannot say it, the app says it cannot tell, and why (`why`):
//   first_reading       no reading that counts was made before the one that first showed it
//   not_read            either reading did not read a checkbox that matters: a line locked
//                       in the second whose box the first did not read, a line not locked
//                       in the first whose box the second did not read, or no box read at
//                       all in either (a reading from before the checkboxes were read)
//   came_marked         a line first showed on the AR already locked and not paid: it may
//                       have been marked for this payment, or not
//   with_other_payment  another of the store's payments also first showed in that reading:
//                       the lines marked between the two readings are for the two together,
//                       and nothing says how they split
//   none_marked         no line became locked between the two readings
// A line that became locked in a later reading, with no new payment beside it, is tied to
// no payment: it is among the bills marked as being paid now that no payment covers.
//
// After the payment, the AR may take a covered line off the statement and put another in
// its place (lib/partnerKonnectCheck.js: `replaced_by`, `stands_in`). Each covered line
// then says what it shows now: still there, and the amount; replaced, by which Document
// No. and its amount; or left with nothing the check says took its place, and then the
// lines the statement shows now under the same Delivery No., if any, are listed as they
// are (`same_delivery_now`), never called a replacement. When every line is still there
// or replaced, `now_total` adds up what they show now, each line in their place counted
// once.
//
// Money in centavos, as the check's lines carry it.

const { toCentavos, paperNumberKey } = require('./sivTotals');
const { parsePkAmount, deliveryNoFrom } = require('./partnerKonnect');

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
 * The store's own payment on a statement line: it takes money off, its Assignment No. is
 * all digits (the customer number) and its Reference No. (the payment's own number) is
 * something else. See lib/partnerKonnectCheck.js's Words.
 * @param {object} line  { amount (centavos), assignment_no, reference_no }
 */
const isOwnPayment = (line) => {
  const assignment = String(line.assignment_no || '').trim();
  const reference = paperNumberKey(line.reference_no);
  return line.amount !== null && line.amount < 0
    && /^\d+$/.test(assignment) && reference !== null && reference !== paperNumberKey(assignment);
};

const cents = (v) => {
  try {
    return toCentavos(v);
  } catch {
    return null;
  }
};

/** A reading's document rows as read (text as the AR shows it), by Document No. */
function readRows(rows) {
  const out = new Map();
  for (const r of rows || []) {
    if (!r || r.kind !== 'document' || !r.document_no) continue;
    const row = {
      document_no: r.document_no,
      assignment_no: r.assignment_no || null,
      reference_no: r.reference_no || null,
      delivery_no: deliveryNoFrom(r.assignment_no),
      amount: cents(parsePkAmount(r.invoice_amount)),
      open_amount: cents(parsePkAmount(r.open_amount)),
      amount_paid: cents(parsePkAmount(r.amount_paid)),
      offsetting_amount: cents(parsePkAmount(r.offsetting_amount)),
      locked: r.locked === true || r.locked === false ? r.locked : null,
    };
    row.own_payment = isOwnPayment(row);
    out.set(r.document_no, row);
  }
  return out;
}

/** What a line asks now, on the statement as last read: what is open or on its way, 0 when paid. */
function amountNow(line) {
  const p = linePayment(line);
  if (p) return p.state === 'paid' ? 0 : p.amount;
  return Number.isInteger(line.open_amount) ? line.open_amount : line.amount;
}

/**
 * The bills one of the store's payments covers, from the two readings either side of its
 * first sighting (see "The bills a payment covers" above).
 *
 * @param {object} o
 * @param {object} o.payment        the payment's check line: document_no, open_amount,
 *                                  first_seen_at, first_seen_reading_id
 * @param {object[]} o.counting     the readings that count, oldest first: { id, at }
 * @param {Map<number, object[]>} o.rowsByReading  a reading's id → its rows as read
 * @param {Map<string, object>} o.lineByNo  every kept document as a check line (stand-ins
 *                                  marked), by Document No.
 * @param {number} o.latestId       the latest reading whose outcome is `read`
 * @returns {object} { known: true, from_read_at, to_read_at, lines, total, difference,
 *                     now_total, now_difference } or { known: false, why, with? }
 */
function paymentBills({ payment, counting = [], rowsByReading = new Map(), lineByNo = new Map(), latestId }) {
  const amount = Math.abs(payment.open_amount || 0);
  const second = counting.find((r) => r.id === payment.first_seen_reading_id)
    || (payment.first_seen_reading_id ? { id: payment.first_seen_reading_id, at: payment.first_seen_at } : null);
  if (!second) return { known: false, why: 'not_read' };
  const first = counting.filter((r) => r.at < second.at).pop();
  if (!first) return { known: false, why: 'first_reading' };
  const before = rowsByReading.has(first.id) ? readRows(rowsByReading.get(first.id)) : null;
  const after = rowsByReading.has(second.id) ? readRows(rowsByReading.get(second.id)) : null;
  if (!before || !after) return { known: false, why: 'not_read' };
  const anyRead = (rows) => [...rows.values()].some((r) => r.locked !== null);
  if (!anyRead(before) || !anyRead(after)) return { known: false, why: 'not_read' };

  const others = [...after.values()]
    .filter((r) => r.own_payment && r.document_no !== payment.document_no && !before.has(r.document_no))
    .map((r) => r.document_no);
  if (others.length) return { known: false, why: 'with_other_payment', with: others.sort() };

  const marked = [];
  for (const row of after.values()) {
    if (row.own_payment || !Number.isInteger(row.amount) || row.amount === 0) continue;
    const was = before.get(row.document_no);
    if (!was) {
      if (row.locked === true && linePayment(row)?.state !== 'paid') return { known: false, why: 'came_marked' };
      continue;
    }
    if (was.locked === true) continue; // marked before: not this payment's
    if (row.locked === false) continue;
    if (was.locked === null && row.locked === null) continue; // no checkbox read for it either side
    if (was.locked === null || row.locked === null) return { known: false, why: 'not_read' };
    marked.push({ row, was });
  }
  if (!marked.length) return { known: false, why: 'none_marked' };

  // What each covered line shows now: itself, what took its place, or nothing.
  const standInFor = new Map();
  for (const l of lineByNo.values()) for (const no of l.stands_in || []) if (!standInFor.has(no)) standInFor.set(no, l);
  const onStatement = (l) => l.last_seen_reading_id === latestId;
  const nowLine = (no) => {
    let l = lineByNo.get(no);
    const seen = new Set();
    while (l && !onStatement(l) && !seen.has(l.document_no)) {
      seen.add(l.document_no);
      l = l.replaced_by ? lineByNo.get(l.replaced_by) : standInFor.get(l.document_no);
    }
    return l && onStatement(l) ? l : null;
  };

  // What the statement as last read shows under a Delivery No.: said as it is, never as
  // what took a line's place (only the check's own rule says that).
  const underNow = (deliveryNo) => {
    const key = paperNumberKey(deliveryNo);
    if (!key) return [];
    return [...lineByNo.values()]
      .filter((l) => onStatement(l) && !isOwnPayment(l) && paperNumberKey(deliveryNoFrom(l.assignment_no)) === key)
      .map((l) => ({ document_no: l.document_no, amount: l.amount }))
      .sort((a, b) => String(a.document_no).localeCompare(String(b.document_no)));
  };

  const lines = marked.map(({ row, was }) => {
    const shown = Number.isInteger(was.open_amount) && was.open_amount !== 0 ? was.open_amount : row.amount;
    const now = nowLine(row.document_no);
    const out = { document_no: row.document_no, delivery_no: row.delivery_no, amount: shown };
    if (!now) return { ...out, now: 'left', now_amount: null, by: null, same_delivery_now: underNow(row.delivery_no) };
    if (now.document_no === row.document_no) return { ...out, now: 'here', now_amount: amountNow(now), by: null };
    return { ...out, now: 'replaced', now_amount: amountNow(now), by: { document_no: now.document_no, amount: now.amount } };
  }).sort((a, b) => String(a.delivery_no || a.document_no).localeCompare(String(b.delivery_no || b.document_no)));

  const total = lines.reduce((s, l) => s + l.amount, 0);
  let nowTotal = null;
  if (lines.every((l) => l.now !== 'left')) {
    const counted = new Set();
    nowTotal = 0;
    for (const l of lines) {
      const key = l.by ? l.by.document_no : l.document_no;
      if (counted.has(key)) continue;
      counted.add(key);
      nowTotal += l.now_amount;
    }
  }
  return {
    known: true,
    from_read_at: first.at,
    to_read_at: second.at,
    lines,
    total,
    difference: amount - total,
    now_total: nowTotal,
    now_difference: nowTotal === null ? null : amount - nowTotal,
  };
}

/**
 * The summary the AR check's bar shows: how many bills are still to pay and their total,
 * how many have a payment on its way and theirs. Only bills (a Delivery No.'s positive
 * lines); credits and the store's own payment documents are never in either total. The
 * store's payment documents still open on the statement are listed apart, each one a
 * payment on its way, with the bills it covers where the readings say (`bills`,
 * paymentBills).
 *
 * `untied` is there when a payment is listed whose bills the app cannot tell: those
 * payments and their total, the bills marked as being paid now that no other listed
 * payment covers (by Delivery No.), and the difference between the two.
 *
 * @param {object[]} bills     { delivery_no, payment } for every Delivery No. on the
 *                             statement as last read
 * @param {object[]} payments  { document_no, doc_date, open_amount, bills } own payment
 *                             documents on the statement as last read
 * @param {boolean}  known     some line on the statement as last read had its checkbox read
 */
function paymentSummary({ bills = [], payments = [], known = false } = {}) {
  const tally = (state, list = bills) => {
    const of = list.filter((b) => b.payment?.state === state);
    return { count: of.length, total: of.reduce((s, b) => s + (b.payment.amount || 0), 0) };
  };
  const documents = payments
    .filter((p) => Number.isInteger(p.open_amount) && p.open_amount !== 0)
    .map((p) => ({
      document_no: p.document_no,
      doc_date: p.doc_date,
      amount: Math.abs(p.open_amount),
      state: 'on_way',
      ...(p.bills ? { bills: p.bills } : {}),
    }));
  const cantTell = documents.filter((d) => d.bills && !d.bills.known);
  let untied = null;
  if (cantTell.length) {
    const tied = new Set(documents.filter((d) => d.bills?.known)
      .flatMap((d) => d.bills.lines.map((l) => paperNumberKey(l.delivery_no)).filter(Boolean)));
    const markedNow = tally('on_way', bills.filter((b) => !tied.has(paperNumberKey(b.delivery_no))));
    const paymentsTotal = cantTell.reduce((s, d) => s + d.amount, 0);
    untied = {
      payments: cantTell.map((d) => d.document_no),
      total: paymentsTotal,
      marked_now: markedNow,
      others_tied: tied.size > 0,
      difference: paymentsTotal - markedNow.total,
    };
  }
  return {
    known,
    to_pay: tally('to_pay'),
    on_way: tally('on_way'),
    paid: tally('paid').count,
    payment_documents: documents,
    untied,
  };
}

module.exports = { STATES, isOwnPayment, linePayment, billPayment, paymentBills, paymentSummary };
