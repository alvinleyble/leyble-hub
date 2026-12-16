// The Dashboard's AR tab (grill.md Q1–Q12 and its "Calls from the plan review"):
// worked out on every read from the AR check (lib/partnerKonnectCheck.js, via
// loadPartnerKonnectCheck's own reads) and never stored. The screen only lays it out.
//
//   still_to_pay   the AR's own total: every bill the statement as last read shows still
//                  to pay (payments.to_pay), and of those, the ones with no SIV entered
//                  (not_in_hub) (Q6)
//   week           what to pay by the paying week's last banking day: every bill still to
//                  pay that falls due before next week's last banking day, past due
//                  included (Q3, Q4, Q10; lib/bankDays.js). One total.
//   next_week      what falls due from next week's last banking day up to the day before
//                  the week after's (Q8)
//   past_due       bills still to pay whose due date is before today (Q7). RED, and
//                  counted on the tab button's badge — AMBER instead while the AR holds a
//                  payment of the store's it has not applied yet (Q7b) — and neither while
//                  the reading is OLD (call A), when the due dates have run on past a
//                  statement that may already have been paid
//   reading.old    the last good reading is older than the last weekday reading that should
//                  have happened (arDaily/schedule.js latestClosedWeekday), or the daily
//                  reading has failed or stopped since it (arDaily/job.js dailyStatus)
//   last_payment   the store's newest payment the AR has shown, applied or still held
//                  open (Q9)
//   weeks          billed and paid, week by week (Monday to Sunday), from the week of the
//                  first statement the AR was read for (Q2, Q11). Billed: the bills under a
//                  Delivery No. by Doc. Date, less that Delivery No.'s credits — a line the
//                  AR re-issued (an offset's remainder, a stand-in) is the same bill, not a
//                  new one. Paid: the store's own payments by Doc. Date, one per Reference
//                  No. (the payment's own number survives the AR re-numbering it once
//                  applied).

const { comparePartnerKonnect, manilaDay } = require('./partnerKonnectCheck');
const { isOwnPayment, linePayment } = require('./partnerKonnectPayment');
const { listSivs, loadPartnerKonnectKept } = require('./sivList');
const { toCentavos } = require('./sivTotals');
const { deliveryNoFrom } = require('./partnerKonnect');
const { addDays, mondayOf, payingWeek } = require('./bankDays');
const { latestClosedWeekday } = require('./arDaily/schedule');
const { dailyStatus } = require('./arDaily/job');

const cents = (v) => {
  try {
    return toCentavos(v);
  } catch {
    return null;
  }
};
const dayOf = (v) => {
  if (!v) return null;
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  const s = String(v);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
};
const tally = (list) => ({ count: list.length, total: list.reduce((s, b) => s + b.amount, 0) });

/**
 * Each bill still to pay on the statement as last read: its amount still to pay and the
 * day it falls due (the earliest Due Date among its lines still to pay).
 */
function billsToPay(check) {
  const latestId = check.statement ? check.statement.reading_id : null;
  const out = [];
  const add = (bill, inHub) => {
    if (bill.payment?.state !== 'to_pay' || !Number.isInteger(bill.payment.amount)) return;
    const due = (bill.lines || [])
      .filter((l) => l.last_seen_reading_id === latestId && l.amount > 0 && linePayment(l)?.state === 'to_pay')
      .map((l) => l.due_date)
      .filter(Boolean)
      .sort()[0] || bill.due_date || null;
    out.push({ amount: bill.payment.amount, due_date: due, in_hub: inHub });
  };
  for (const s of check.sivs || []) if (s.on_statement) add(s, true);
  for (const b of check.bills?.not_entered || []) add(b, false);
  return out;
}

/** Billed and paid, week by week, from `from` (a Monday) to the week of `today`. */
function weeklyHistory({ check, documents, from, today }) {
  if (!from) return [];
  const billed = new Map();
  const paid = new Map();
  const put = (map, day, amount) => {
    if (!day || !Number.isInteger(amount)) return;
    const week = mondayOf(day);
    map.set(week, (map.get(week) || 0) + amount);
  };
  // The check's lines carry which ones the AR re-issued; a Delivery No. it does not list
  // (gone from the statement, no SIV entered) is read from the kept documents as they are.
  const deliveryLines = [
    ...(check.sivs || []).flatMap((s) => s.lines || []),
    ...(check.bills?.not_entered || []).flatMap((b) => (b.lines || []).filter((l) => !isOwnPayment(l))),
  ];
  const listed = new Set(deliveryLines.map((l) => l.document_no));
  for (const d of documents || []) {
    if (listed.has(d.document_no) || !(d.delivery_no || deliveryNoFrom(d.assignment_no))) continue;
    const line = { amount: cents(d.invoice_amount), doc_date: dayOf(d.doc_date), assignment_no: d.assignment_no, reference_no: d.reference_no };
    if (line.amount !== null && !isOwnPayment(line)) deliveryLines.push(line);
  }
  for (const l of deliveryLines) {
    if (l.amount === null) continue;
    if (l.amount > 0 && (l.remainder || (l.stands_in && l.stands_in.length))) continue;
    put(billed, l.doc_date, l.amount);
  }
  const seen = new Set();
  const payments = (documents || [])
    .map((d) => ({ ...d, amount: cents(d.invoice_amount), doc_date: dayOf(d.doc_date) }))
    .filter((d) => isOwnPayment(d))
    .sort((a, b) => String(a.doc_date).localeCompare(String(b.doc_date)));
  for (const p of payments) {
    const key = String(p.reference_no).trim();
    if (seen.has(key)) continue;
    seen.add(key);
    put(paid, p.doc_date, -p.amount);
  }
  const current = mondayOf(today);
  const weeks = [];
  for (let w = mondayOf(from); w <= current; w = addDays(w, 7)) {
    weeks.push({ week: w, billed: billed.get(w) || 0, paid: paid.get(w) || 0, current: w === current });
  }
  return weeks;
}

/**
 * The store's newest payment among every document the AR has shown, applied or not (Q9).
 * One the AR still holds open counts too: its ticked bills are already out of the AR's
 * total, so it is already deducted. Once applied the AR re-numbers it but keeps its
 * Reference No. and Doc. Date, so the two copies name the same day and amount: one line.
 */
function lastPayment(documents) {
  let best = null;
  for (const d of documents || []) {
    const amount = cents(d.invoice_amount);
    const day = dayOf(d.doc_date);
    if (!day || !isOwnPayment({ ...d, amount })) continue;
    if (!best || day > best.doc_date) best = { amount: -amount, doc_date: day };
  }
  return best;
}

/**
 * Is the last good reading old (call A)?
 * @returns {{ old: boolean, why: 'late'|'failed'|'stopped'|null }}
 */
function readingAge({ readAt, now, daily }) {
  const readDay = manilaDay(readAt);
  const expected = latestClosedWeekday(now);
  if (expected && readDay < expected) return { old: true, why: 'late' };
  if (daily?.available) {
    if (daily.stopped && readDay < manilaDay(now)) return { old: true, why: 'stopped' };
    if (daily.failure?.day && daily.failure.day > readDay) return { old: true, why: 'failed' };
  }
  return { old: false, why: null };
}

/**
 * The AR tab, from the check and what it was worked out from. Pure.
 * @param {object} o
 * @param {object}   o.check      comparePartnerKonnect's answer
 * @param {object[]} o.documents  every kept document (loadPartnerKonnectKept)
 * @param {object[]} o.readings   every successful reading (loadPartnerKonnectKept)
 * @param {object}   [o.daily]    dailyStatus's answer, or null
 * @param {Date|string} o.now
 */
function arDashboard({ check, documents = [], readings = [], daily = null, now }) {
  const today = manilaDay(now);
  const first = (readings || [])
    .filter((r) => r && r.outcome === 'read' && Number(r.document_count) > 0 && dayOf(r.statement_as_of))
    .map((r) => dayOf(r.statement_as_of))
    .sort()[0] || null;
  const base = {
    today,
    reading: null,
    known: false,
    still_to_pay: null,
    not_in_hub: null,
    week: null,
    next_week: null,
    past_due: null,
    unapplied: false,
    badge: null,
    last_payment: lastPayment(documents),
    weeks: weeklyHistory({ check, documents, from: first, today }),
  };
  if (!check?.statement || !check.payments) return base;

  const age = readingAge({ readAt: check.statement.read_at, now, daily });
  const reading = {
    read_at: check.statement.read_at,
    statement_as_of: check.statement.statement_as_of,
    old: age.old,
    why: age.why,
  };
  const known = Boolean(check.payments.known);
  if (!known) return { ...base, reading };

  const bills = billsToPay(check);
  const pw = payingWeek(today);
  const due = (b) => b.due_date || '9999-12-31';
  const unapplied = (check.payments.payment_documents || []).length > 0;
  const past = tally(bills.filter((b) => due(b) < today));
  const tone = age.old ? 'grey' : unapplied ? 'amber' : 'red';
  return {
    ...base,
    reading,
    known,
    still_to_pay: { count: check.payments.to_pay.count, total: check.payments.to_pay.total },
    not_in_hub: tally(bills.filter((b) => !b.in_hub)),
    week: pw ? {
      pay_by: pw.pay_by,
      due_to: pw.due_to,
      closed: pw.closed,
      ...tally(bills.filter((b) => due(b) < pw.due_before)),
    } : null,
    next_week: pw ? {
      pay_by: pw.next.pay_by,
      ...tally(bills.filter((b) => due(b) >= pw.due_before && due(b) < pw.next.due_before)),
    } : null,
    past_due: { ...past, tone },
    unapplied,
    badge: past.count && !age.old ? { count: past.count, tone } : null,
  };
}

/** The AR tab as of now: two reads in parallel (the check's, the daily reading's state). */
async function loadArDashboard(runner, { now = new Date(), env = process.env } = {}) {
  const [sivs, kept, daily] = await Promise.all([
    listSivs(runner),
    loadPartnerKonnectKept(runner),
    dailyStatus(runner, { env }).catch(() => null),
  ]);
  const check = comparePartnerKonnect({ sivs, ...kept, today: manilaDay(now) });
  return arDashboard({ check, documents: kept.documents, readings: kept.readings, daily, now });
}

module.exports = { arDashboard, loadArDashboard, billsToPay, weeklyHistory, readingAge, lastPayment };
