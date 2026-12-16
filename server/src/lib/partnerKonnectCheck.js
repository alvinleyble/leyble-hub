// The PartnerKonnect check: what PartnerKonnect asks for each SIV, against what the app
// works out it should ask (lib/sivReturns.js), from every reading ever kept
// (migration 056). Worked out on every read and never stored, like the amount to pay.
//
// A pure function: the SIVs, the kept documents, the offsetting records, the readings'
// times and how much of the Offsetting Summary each read, and today's date go in;
// everything the bar, the full list and List by SIV show comes out. No database and no
// clock in here.
//
// ── Words ──────────────────────────────────────────────────────────────────────
// An SIV's lines     every kept document whose Delivery No. is the SIV's, whenever it
//                    was last seen (leading zeros dropped on both sides). A credit that
//                    came weeks later, after the SIV's own line left the statement, still
//                    joins it.
// A remainder line   a document an Offsetting Summary record's ARA Remarks names: the
//                    new document an offset left the rest of a bill under. It is not a
//                    new bill, so it is never added in; the original bill stands.
// What left as a line came
//                    for a line with a positive Invoice Amount that is not a remainder
//                    line: the lines under the same Delivery No. that left the statement
//                    in the reading that first showed it (last seen in the reading that
//                    counts just before that one). Remainder lines are part of it only
//                    for a stand-in for their net, below.
// A stand-in line    a new document the AR put in place of lines that left the
//                    statement, with no record to say so. `stands_in` names the lines
//                    it took the place of. It is one of two kinds:
//                    - for their net: what left as it came adds up to its amount, to the
//                      centavo — remainder lines included (what an offset left of a bill,
//                      less a credit taken off it, under one new number), or else
//                      without them (a bill and its credit replaced by one document for
//                      what was left to pay). It asks nothing those lines did not, so it
//                      is never added in; they stand, as the original bill stands beside
//                      a remainder line, and a remainder line among them stays out.
//                    - for still-open lines: some of what left as it came, remainder
//                      lines aside, was still open when last seen (an Open Amount kept
//                      and not 0.00), whatever the amounts (a gross bill replaced by one
//                      net of empties, no credit ever shown). A paid line leaves the
//                      statement with 0.00 open, so a line that left still open was
//                      taken back, not paid. The new line is what the AR asks now: it is
//                      added in, and the open lines it replaced are not (`replaced_by`),
//                      nor whatever a stand-in among them stood for (a remainder line
//                      among those stays a remainder line, out already). Paid lines that
//                      left with them stand.
//                    A second bill of any other amount after paid lines left, or one that
//                    came after a reading still showing nothing had left, is added in.
// A bill line        a line with a positive Invoice Amount that is added in.
// An offset-unknown line
//                    a bill line no kept record names, where no reading that saw it
//                    read the Offsetting Summary whole (outcome `all`). The readings
//                    that saw a line are those made from when it was first seen to when
//                    it was last seen, by the readings' own times. It may be a remainder
//                    line the app could not learn of. Where one of those readings did
//                    read the summary whole and no record names the line, it is not one.
// The SIV's own line its earliest bill line by Doc. Date. Its Due Date is PartnerKonnect's.
// The statement as last read
//                    the documents last seen in the latest reading whose outcome is
//                    `read`.
// A reading that counts (for "Not seen" and stand-in lines)
//                    outcome `read` and at least one statement line. A reading saved as
//                    read with no lines (an earlier build did that) never makes a bill
//                    look missing, or makes a line look as if it left.
//
// ── Outcomes for an SIV ────────────────────────────────────────────────────────
// PartnerKonnect's total is the sum of the SIV's lines that are added in: every line but
// remainder lines, stand-in lines for a net, and lines a stand-in replaced while still
// open, credits included.
// An SIV whose app amount is below zero (empties worth more than the goods) has no bill
// line: the AR shows it as credits only. When every line added in is a credit, their sum
// is PartnerKonnect's total, and no due date is compared (a credit's is not a bill's).
// matches       PartnerKonnect's total is within SMALL_GAP of the app's (less than 1.00
//               peso apart, either way: Coca-Cola's rounding of a BO credit can leave a
//               centavo), and its due date the app's (by calendar day) where the app has
//               one. `gap` still says the real difference, centavos and all.
// differs       the amounts are 1.00 peso or more apart, or the due dates differ.
// cant_compare  the app's amount is missing a figure (PartnerKonnect's total still
//               shows), or PartnerKonnect's lines give no honest total, and `why` says
//               which way:
//                 only_remainder             only what an offset left of the bill was seen
//                 no_own_line                no bill line (only a credit under it), and
//                                            the app's amount is zero or more or missing:
//                                            a late credit whose bill was never seen
//                 extra_line_maybe_remainder more than one bill line, one of them
//                                            offset-unknown: one may be what an offset left
//                 maybe_only_remainder       one bill line, offset-unknown, and its
//                                            own amount is less than the app's: it
//                                            may be only what an offset left
//               A single offset-unknown bill line of the app's amount or more is judged
//               like any other, its credits included.
// not_seen      no line ever seen, and a reading that counts was made while the bill
//               should have been on PartnerKonnect: from three business days after the
//               truck came (Monday to Friday, Manila days, no holidays) to the due date.
//               A bill already paid has left the statement, so the app cannot tell it
//               from one that is missing: the SIV keeps this outcome, but it is in the
//               bar's count and the list's group only until its due date has passed.
// not_checked   no line ever seen and no honest answer, and `why` says what is in the way:
//                 too_early            three business days have not passed since the truck
//                 needs_terms          no payment terms, so no due date: the app cannot
//                                      tell until when the bill should be there
//                 due_before_reach     due before the third business day after the
//                                      truck: there was no time it should have been there
//                 not_read_while_open  it had such a time, and no reading that counts
//                                      was made in it; or the day it should have been
//                                      there from came before the day of the first
//                                      reading that counts (`before_first_reading`): the
//                                      bill could have come and gone, paid, before the
//                                      app ever read the AR. A bill whose whole time
//                                      there was read, and that never showed, is not_seen
//
// Every Delivery No. counted in the bar's bills is in exactly one group of the list:
// an SIV with lines is always matches, differs or cant_compare.
//
// ── PartnerKonnect lines with no SIV ───────────────────────────────────────────
// not_entered   a Delivery No. on the statement as last read that no live SIV has ("Not in
//               Hub" on screen). `open_to_pay` marks the ones still open to pay — a bill
//               the AR shows as still to pay (a positive amount, its checkbox not greyed
//               out, an amount still open), or, where its paying state is not known
//               (the checkboxes or open amounts were not read), any positive total. Only
//               those are counted
//               (counts.not_entered): papers to enter before paying. The rest — already
//               ticked or paid, and credits — are listed, not counted
//               (counts.not_entered_other). With
//               only remainder lines it is marked `only_remainder`: what an offset left
//               of a bill, not a bill to enter, and its `total` is that amount. With
//               more than one bill line, one of them offset-unknown, it is marked
//               `maybe_remainder`. Neither is ever offered as a Delivery No. typed wrong.
// others        a line on the statement as last read with no Delivery No. (penalties,
//               incentive credits), with PartnerKonnect's own label. Nothing compared.
// The store's own payments stay out of both. On the statement a payment carries the
// customer number in Assignment No. — all digits, and in the kept lines shaped like a
// Delivery No. — with the payment's own number in Reference No., and it takes money
// off. An SIV's credit line has the Delivery No. in Reference No. too, or nothing; its
// bill may carry some other reference, but a bill adds money. So a line that takes money
// off, with an all-digit Assignment No. and a different Reference No., is a payment —
// told only for numbers no live SIV has, so an SIV's own lines are never dropped by it.
//
// ── Paying ─────────────────────────────────────────────────────────────────────
// Each SIV and each not-entered bill also carries `payment`: still to pay, a payment on
// its way, or paid, as the AR's locked checkboxes show it (lib/partnerKonnectPayment.js),
// or null when that is not known. `payments` sums it over the statement as last read and
// lists the store's own payment documents still open there, each with the bills it covers
// where two readings' rows say it (`readingRows`; lib/partnerKonnectPayment.js's "The
// bills a payment covers"). None of it changes an outcome above.

const { toCentavos, paperNumberKey, onePercentDeduction } = require('./sivTotals');
const { deliveryNoFrom } = require('./partnerKonnect');
const { billPayment, isOwnPayment, paymentBills, paymentSummary } = require('./partnerKonnectPayment');

const BUSINESS_DAYS_TO_REACH = 3;
// An amount difference smaller than this, either way, counts as matching: 1.00 peso, in
// centavos. One threshold for the whole app — the client's copy is SMALL_GAP in
// client/src/pages/incoming/partnerkonnect/checkWords.js; keep the two in step.
const SMALL_GAP = 100;

/** True for an amount difference (centavos) the check calls a difference. */
const amountGapDiffers = (gap) => Number.isInteger(gap) && Math.abs(gap) >= SMALL_GAP;
const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000; // Asia/Manila: UTC+8, no daylight saving
const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const dayOf = (v) => {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString().slice(0, 10);
  const s = String(v).slice(0, 10);
  return DAY_RE.test(s) ? s : null;
};

/** The Manila calendar day a moment fell on, 'YYYY-MM-DD'. */
function manilaDay(at) {
  const t = at instanceof Date ? at.getTime() : Date.parse(at);
  if (Number.isNaN(t)) return null;
  return new Date(t + MANILA_OFFSET_MS).toISOString().slice(0, 10);
}

const dayMs = (day) => Date.parse(`${day}T00:00:00Z`);
const addDays = (day, n) => new Date(dayMs(day) + n * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (from, to) => Math.round((dayMs(to) - dayMs(from)) / DAY_MS);

/** `n` business days (Monday to Friday) after `day`. */
function addBusinessDays(day, n) {
  let d = day;
  let left = n;
  while (left > 0) {
    d = addDays(d, 1);
    const w = new Date(dayMs(d)).getUTCDay();
    if (w !== 0 && w !== 6) left -= 1;
  }
  return d;
}

const cents = (v) => {
  try {
    return toCentavos(v);
  } catch {
    return null;
  }
};

const timeOf = (v) => {
  if (!v) return null;
  const t = v instanceof Date ? v.getTime() : Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};

const latestTime = (times) => times.filter(Boolean).sort().pop() || null;

// The Document Nos the Offsetting Summary names as what an offset left of a bill.
function remainderDocumentKeys(offsetting, documentKeys) {
  const out = new Set();
  for (const r of offsetting || []) {
    const remarks = String(r?.ara_remarks || '');
    if (!remarks.trim()) continue;
    const clearing = paperNumberKey(r.clearing_document_no);
    for (const token of remarks.match(/[A-Za-z0-9]+/g) || []) {
      const key = paperNumberKey(token);
      if (key && key !== clearing && documentKeys.has(key)) out.add(key);
    }
  }
  return out;
}

function lineFrom(doc, remainders) {
  const key = paperNumberKey(doc.document_no);
  return {
    document_no: doc.document_no,
    doc_date: dayOf(doc.doc_date),
    due_date: dayOf(doc.due_date),
    reference_no: doc.reference_no || null,
    assignment_no: doc.assignment_no || null,
    amount: cents(doc.invoice_amount),
    open_amount: cents(doc.open_amount), // as last seen; null when the reading kept none
    amount_paid: cents(doc.amount_paid),
    offsetting_amount: cents(doc.offsetting_amount),
    // Whether its checkbox was locked as last seen (migration 067); null when not known.
    locked: doc.checkbox_locked === true || doc.checkbox_locked === false ? doc.checkbox_locked : null,
    remainder: remainders.has(key),
    stands_in: null, // the Document Nos a stand-in line took the place of (markStandIns)
    replaced_by: null, // the stand-in, added in, that a still-open line was replaced by
    added_in: !remainders.has(key), // in PartnerKonnect's total (markStandIns may change it)
    first_seen_at: timeOf(doc.first_seen_at),
    first_seen_reading_id: doc.first_seen_reading_id ?? null,
    last_seen_reading_id: doc.last_seen_reading_id ?? null,
    last_seen_at: timeOf(doc.last_seen_at),
  };
}

const byDocDate = (a, b) => String(a.doc_date || '9999').localeCompare(String(b.doc_date || '9999'))
  || String(a.document_no).localeCompare(String(b.document_no));

/** A line that is added in (see Outcomes). */
const isCounted = (l) => l.added_in;

/** The lines with a positive Invoice Amount that are added in, earliest first. */
function billLines(lines) {
  return lines.filter((l) => isCounted(l) && l.amount !== null && l.amount > 0).sort(byDocDate);
}

const sum = (lines) => lines.reduce((s, l) => s + (l.amount || 0), 0);

const byFirstSeen = (a, b) => String(a.first_seen_at || '').localeCompare(String(b.first_seen_at || ''))
  || String(a.document_no).localeCompare(String(b.document_no));

/** A line still asking something when it was last seen. An open amount not kept is not known to be open. */
const leftOpen = (l) => l.open_amount !== null && l.open_amount !== 0;

// Marks each stand-in line under one Delivery No. (see Words): `stands_in` lists the
// Document Nos of the lines it took the place of. A stand-in for their net is not added
// in, and they stand; a stand-in for still-open lines of another amount is added in, and
// they carry `replaced_by` and are not. `counting` is the readings that count, oldest first.
function markStandIns(lines, counting) {
  // The lines that left the statement in the reading that first showed `line`, or null
  // when `line` cannot stand in for anything. Remainder lines among them only with
  // `withRemainders`.
  const leftAsItCame = (line, { withRemainders = false } = {}) => {
    if (line.remainder || line.amount === null || !(line.amount > 0) || !line.first_seen_at) return null;
    const before = counting.filter((r) => r.at < line.first_seen_at).pop();
    if (!before) return null;
    return lines.filter((l) => l !== line && (withRemainders || !l.remainder) && l.amount !== null
      && l.last_seen_reading_id === before.id).sort(byDocDate);
  };
  // What left as `line` came, when it adds up to `line`'s amount: with what an offset left
  // of a bill (what was left, less a credit, under a new number), else without it.
  const netOfWhatLeft = (line) => {
    for (const withRemainders of [true, false]) {
      const left = leftAsItCame(line, { withRemainders });
      if (left?.length && sum(left) === line.amount) return left;
    }
    return null;
  };
  const byNo = new Map(lines.map((l) => [l.document_no, l]));
  // Out of the total, for `by`: and so is whatever a net stand-in carried in its place. A
  // remainder line is out of it already, and stays a remainder line.
  const replace = (l, by) => {
    if (l.replaced_by || l.remainder) return;
    l.replaced_by = by.document_no;
    l.added_in = false;
    if (l.stands_in && l !== by) for (const no of l.stands_in) if (byNo.has(no)) replace(byNo.get(no), by);
  };

  // A stand-in for the net of what left: never added in.
  const stoodFor = new Set();
  for (const line of lines) {
    const left = netOfWhatLeft(line);
    if (left) {
      line.stands_in = left.map((l) => l.document_no);
      line.added_in = false;
      for (const no of line.stands_in) stoodFor.add(no);
    }
  }
  // A stand-in for lines that left still open, whatever the amounts: it is what the AR asks now.
  for (const line of lines.slice().sort(byFirstSeen)) {
    if (line.stands_in) continue;
    const left = (leftAsItCame(line) || []).filter((l) => leftOpen(l) && !l.replaced_by && !stoodFor.has(l.document_no));
    if (!left.length) continue;
    line.stands_in = left.map((l) => l.document_no);
    for (const l of left) replace(l, line);
  }
}

// What the gap equals, when it equals exactly one part of the app's working.
function reasonFor(gap, w) {
  if (!(gap > 0)) return null;
  const parts = [['empties', w.empties_total], ['goods', w.goods_total], ['deposits', w.deposits_total]]
    .filter(([, v]) => Number.isInteger(v) && v !== 0);
  const fits = parts.filter(([, v]) => v === gap).map(([k]) => k);
  if (parts.length > 1 && w.taken_off === gap) fits.push('taken_off');
  return fits.length === 1 ? fits[0] : null;
}

// ── Which credit the AR has not taken off (the Dashboard's AR tab) ─────────────
// reasonFor above matches the gap against the three totals; the Dashboard names the
// credit itself: one credit written on the SIV, or two that share nothing, equal to the
// gap to the centavo. Each credit is a set of parts of computeAmountToPay's answer
// (lib/sivReturns.js) — an empties size `e<i>`, a returned line's goods `g<i>`, its
// deposit `d<i>` — so two credits overlap when they share a part.
//
//   empties     one size of empties back, or every size together
//   bo          a line's BO goods (after the 1% cut where the Total took it), alone or
//               with that line's deposit; or every BO line's goods together
//   cancelled   the same for Cancelled
//   deposits    a returned line's deposit alone, or every such deposit together
//   returns     a line with both BO and Cancelled; or a fit made of two different kinds
const CREDIT_KINDS = ['empties', 'bo', 'cancelled', 'deposits', 'returns'];

/**
 * The credits written on one SIV, from computeAmountToPay's answer. Centavos.
 * @returns {Array<{ kind: string, amount: number, parts: string[] }>}
 */
function sivCredits(r) {
  if (!r) return [];
  const out = [];
  const add = (kind, amount, parts) => { if (Number.isInteger(amount) && amount > 0) out.push({ kind, amount, parts }); };
  const empties = r.empties || [];
  empties.forEach((e, i) => add('empties', e.amount, [`e${i}`]));
  if (empties.length > 1) add('empties', r.emptiesTotal, empties.map((_, i) => `e${i}`));
  const goods = r.goods || [];
  const deposits = new Map((r.deposits || []).map((d) => [d.index, d]));
  const cut = (amount) => (r.rule === 'one_percent' ? onePercentDeduction(amount) : 0);
  const kindOf = (g) => (g.bo && g.cancelled ? 'returns' : g.bo ? 'bo' : 'cancelled');
  for (const g of goods) {
    const net = g.amount - cut(g.amount);
    add(kindOf(g), net, [`g${g.index}`]);
    const d = deposits.get(g.index);
    if (d) {
      add('deposits', d.amount, [`d${g.index}`]);
      add(kindOf(g), net + d.amount, [`g${g.index}`, `d${g.index}`]);
    }
  }
  if (goods.length > 1) {
    const kinds = new Set(goods.map(kindOf));
    add(kinds.size === 1 ? [...kinds][0] : 'returns', r.goodsTotal, goods.map((g) => `g${g.index}`));
  }
  if (deposits.size > 1) add('deposits', r.depositsTotal, [...deposits.keys()].map((i) => `d${i}`));
  return out;
}

/**
 * Which credit the AR has not taken off, when one credit — or two that share no part —
 * equals the gap to the centavo, and every such fit names the same kind. Only for an AR
 * that asks more: a gap the other way has two opposite readings (a credit taken off
 * twice, or a return left off the SIV), and the words would have to guess.
 * @returns {string|null} one of CREDIT_KINDS
 */
function creditNotTakenOff(gap, credits) {
  if (!Number.isInteger(gap) || gap < SMALL_GAP || !Array.isArray(credits)) return null;
  const one = (kinds) => (kinds.size === 1 ? [...kinds][0] : null);
  const singles = new Set(credits.filter((c) => c.amount === gap).map((c) => c.kind));
  if (singles.size) return one(singles);
  const pairs = new Set();
  for (let i = 0; i < credits.length; i += 1) {
    for (let j = i + 1; j < credits.length; j += 1) {
      const a = credits[i];
      const b = credits[j];
      if (a.amount + b.amount !== gap || a.parts.some((p) => b.parts.includes(p))) continue;
      pairs.add(a.kind === b.kind ? a.kind : 'returns');
    }
  }
  return one(pairs);
}

const intOrNull = (v) => (Number.isInteger(v) ? v : null);

/**
 * A Delivery No. with no SIV that is still open to pay (see not_entered): still to pay
 * as the AR shows it; or, its paying state not known, a positive total. Already ticked,
 * paid, or a credit: no.
 */
function openToPay(payment, total) {
  if (payment) return payment.state === 'to_pay';
  return total > 0;
}

/**
 * @param {object}   o
 * @param {object[]} o.sivs        live SIVs as GET /incoming/sivs lists them: id,
 *                                 delivery_no, truck_day, truckload_id, and sivSummary's
 *                                 amount, due_date, printed, taken_off, empties_total,
 *                                 goods_total, deposits_total, missing (money in centavos)
 * @param {object[]} o.documents   partnerkonnect_documents rows
 * @param {object[]} o.offsetting  partnerkonnect_offsetting_records rows
 * @param {object[]} o.readings    { id, read_at, outcome, document_count, offsetting_outcome,
 *                                 statement_as_of }
 * @param {object[]} [o.readingRows] { id, rows } the rows as read of the readings either
 *                                 side of each own payment's first sighting (sivList.js)
 * @param {string}   o.today       'YYYY-MM-DD', a Manila day
 * @returns {object} { today, statement, counts, pesos, bills, sivs }
 */
function comparePartnerKonnect({ sivs = [], documents = [], offsetting = [], readings = [], readingRows = [], today } = {}) {
  const todayDay = dayOf(today);

  // ── Readings ─────────────────────────────────────────────────────────────────
  const read = (readings || [])
    .filter((r) => r && r.outcome === 'read' && timeOf(r.read_at))
    .sort((a, b) => timeOf(a.read_at).localeCompare(timeOf(b.read_at)) || (a.id - b.id));
  const latest = read[read.length - 1] || null;
  const counting = read
    .filter((r) => Number(r.document_count) > 0)
    .map((r) => ({ id: r.id, at: timeOf(r.read_at), day: manilaDay(r.read_at) }));
  const firstReadDay = counting.length ? counting[0].day : null;
  const wholeSummaryTimes = read.filter((r) => r.offsetting_outcome === 'all').map((r) => timeOf(r.read_at));
  const offsetUnknown = (line) => !wholeSummaryTimes
    .some((at) => at >= line.first_seen_at && at <= line.last_seen_at);

  // ── Documents, by Delivery No. ───────────────────────────────────────────────
  const docKeys = new Set((documents || []).map((d) => paperNumberKey(d?.document_no)).filter(Boolean));
  const remainders = remainderDocumentKeys(offsetting, docKeys);
  const linesByKey = new Map();
  const others = [];
  const ownPayments = []; // the store's own payment documents on the statement as last read
  const onLatest = (line) => Boolean(latest) && line.last_seen_reading_id === latest.id;
  let lockedKnown = false; // some line on the statement as last read had its checkbox read
  const lineByNo = new Map(); // every kept document's line, for what a paid bill shows now
  for (const doc of documents || []) {
    if (!doc?.document_no) continue;
    const line = lineFrom(doc, remainders);
    lineByNo.set(line.document_no, line);
    if (onLatest(line) && line.locked !== null) lockedKnown = true;
    const key = paperNumberKey(doc.delivery_no || deliveryNoFrom(doc.assignment_no));
    if (key) {
      if (!linesByKey.has(key)) linesByKey.set(key, []);
      linesByKey.get(key).push(line);
    } else if (onLatest(line) && isOwnPayment(line)) {
      ownPayments.push(line);
    } else if (onLatest(line)) {
      others.push({
        document_no: line.document_no,
        label: line.assignment_no || line.reference_no || line.document_no,
        doc_date: line.doc_date,
        due_date: line.due_date,
        amount: line.amount,
      });
    }
  }
  for (const lines of linesByKey.values()) markStandIns(lines, counting);
  const onStatement = (lines) => Boolean(latest) && lines.some((l) => l.last_seen_reading_id === latest.id);

  // ── Each live SIV ────────────────────────────────────────────────────────────
  const liveSivs = (sivs || []).filter((s) => s && !s.voided_at && paperNumberKey(s.delivery_no));
  const sivKeys = new Set();
  const results = liveSivs.map((s) => {
    const key = paperNumberKey(s.delivery_no);
    sivKeys.add(key);
    const truckDay = dayOf(s.truck_day);
    const dueDate = dayOf(s.due_date);
    const shouldAsk = intOrNull(s.amount);
    const working = {
      printed: intOrNull(s.printed),
      empties_total: intOrNull(s.empties_total) ?? 0,
      goods_total: intOrNull(s.goods_total) ?? 0,
      deposits_total: intOrNull(s.deposits_total) ?? 0,
      taken_off: intOrNull(s.taken_off) ?? 0,
      should_ask: shouldAsk,
    };
    const lines = (linesByKey.get(key) || []).slice().sort(byDocDate);
    const base = {
      siv_id: s.id,
      delivery_no: s.delivery_no,
      truck_day: truckDay,
      truckload_id: s.truckload_id ?? null,
      due_date: dueDate,
      should_ask: shouldAsk,
      missing: Array.isArray(s.missing) ? s.missing : [],
      working,
      lines,
      on_statement: onStatement(lines),
      payment: billPayment(lines, latest ? latest.id : null),
      maybe: [],
    };

    if (lines.length) {
      const readingAt = latestTime(lines.map((l) => l.last_seen_at));
      const counted = lines.filter(isCounted);
      if (!counted.length) return { ...base, outcome: 'cant_compare', why: 'only_remainder', reading_at: readingAt };
      const bills = billLines(lines);
      // No bill line: only a net-negative SIV is compared, by its credits (see Outcomes).
      const netNegative = shouldAsk !== null && shouldAsk < 0
        && counted.every((l) => l.amount !== null && l.amount < 0);
      if (!bills.length && !netNegative) return { ...base, outcome: 'cant_compare', why: 'no_own_line', reading_at: readingAt };
      const pkTotal = sum(counted);
      if (bills.some(offsetUnknown)) {
        if (bills.length > 1) {
          return { ...base, outcome: 'cant_compare', why: 'extra_line_maybe_remainder', reading_at: readingAt };
        }
        if (shouldAsk !== null && bills[0].amount < shouldAsk) {
          return { ...base, outcome: 'cant_compare', why: 'maybe_only_remainder', reading_at: readingAt };
        }
      }
      const pkDue = bills.length ? bills[0].due_date : null; // a credit's Due Date is not a bill's
      const out = { ...base, pk_total: pkTotal, pk_due_date: pkDue, reading_at: readingAt };
      if (shouldAsk === null) return { ...out, outcome: 'cant_compare' };
      const gap = pkTotal - shouldAsk;
      const dueCompared = Boolean(dueDate && pkDue);
      const dueGap = dueCompared ? daysBetween(dueDate, pkDue) : null;
      const amountDiffers = amountGapDiffers(gap);
      const dueDiffers = dueCompared && dueGap !== 0;
      return {
        ...out,
        outcome: amountDiffers || dueDiffers ? 'differs' : 'matches',
        gap,
        amount_differs: amountDiffers,
        due_compared: dueCompared,
        due_gap_days: dueGap,
        due_differs: dueDiffers,
        reason: amountDiffers ? reasonFor(gap, working) : null,
      };
    }

    // No line ever seen under this Delivery No.
    if (!truckDay || !todayDay) return { ...base, outcome: 'not_checked', why: 'not_read_while_open', reading_at: null };
    const from = addBusinessDays(truckDay, BUSINESS_DAYS_TO_REACH);
    const window = { expected_from: from, expected_to: dueDate };
    if (todayDay < from) return { ...base, ...window, outcome: 'not_checked', why: 'too_early', reading_at: null };
    // The bill should have been on the AR before the app first read it: it may have come
    // and gone, paid, before the app ever looked.
    if (firstReadDay && from < firstReadDay) {
      return { ...base, ...window, outcome: 'not_checked', why: 'not_read_while_open', before_first_reading: true, reading_at: null };
    }
    if (!dueDate) return { ...base, ...window, outcome: 'not_checked', why: 'needs_terms', reading_at: null };
    if (dueDate < from) return { ...base, ...window, outcome: 'not_checked', why: 'due_before_reach', reading_at: null };
    const inside = counting.filter((r) => r.day && r.day >= from && r.day <= dueDate);
    if (!inside.length) return { ...base, ...window, outcome: 'not_checked', why: 'not_read_while_open', reading_at: null };
    return { ...base, ...window, outcome: 'not_seen', reading_at: inside[inside.length - 1].at };
  });

  // ── Delivery Nos. on the statement that no live SIV has ──────────────────────
  const notEntered = [];
  let billsOnStatement = 0;
  for (const [key, all] of linesByKey) {
    if (!onStatement(all)) continue;
    if (sivKeys.has(key)) { billsOnStatement += 1; continue; }
    const lines = all.filter((l) => !isOwnPayment(l)).sort(byDocDate);
    for (const l of all) if (isOwnPayment(l) && onLatest(l)) ownPayments.push(l);
    if (!lines.length) continue; // the store's own payment
    billsOnStatement += 1;
    const counted = lines.filter(isCounted);
    const bills = billLines(lines);
    const own = bills[0] || lines[0];
    const total = sum(counted.length ? counted : lines);
    const payment = billPayment(lines, latest.id);
    notEntered.push({
      delivery_no: key, // as the paper prints it: no leading zero
      doc_date: own.doc_date,
      due_date: own.due_date,
      total,
      only_remainder: !counted.length,
      open_to_pay: openToPay(payment, total),
      maybe_remainder: bills.length > 1 && bills.some(offsetUnknown),
      lines,
      reading_at: latestTime(lines.map((l) => l.last_seen_at)),
      payment,
      maybe: [],
    });
  }
  notEntered.sort((a, b) => byDocDate(a, b) || String(a.delivery_no).localeCompare(String(b.delivery_no)));

  // ── A Delivery No. that may have been typed wrong ────────────────────────────
  for (const r of results) {
    if (r.lines.length || r.should_ask === null || !r.truck_day) continue;
    for (const b of notEntered) {
      if (b.only_remainder || b.maybe_remainder) continue;
      if (b.doc_date === r.truck_day && b.total === r.should_ask) {
        r.maybe.push(b.delivery_no);
        b.maybe.push({ siv_id: r.siv_id, delivery_no: r.delivery_no, truckload_id: r.truckload_id });
      }
    }
  }

  // ── The bar ──────────────────────────────────────────────────────────────────
  const rowsByReading = new Map((readingRows || []).filter((r) => r && Array.isArray(r.rows)).map((r) => [r.id, r.rows]));
  const onIt = results.filter((r) => r.on_statement);
  const of = (list, outcome) => list.filter((r) => r.outcome === outcome);
  const checkedRows = onIt.filter((r) => r.outcome === 'matches' || r.outcome === 'differs');
  const notSeenNotYetDue = results.filter((r) => r.outcome === 'not_seen' && todayDay <= r.due_date);
  const counts = {
    bills: billsOnStatement,
    checked: checkedRows.length,
    matches: of(onIt, 'matches').length,
    differs: of(onIt, 'differs').length,
    cant_compare: of(onIt, 'cant_compare').length,
    not_entered: notEntered.filter((b) => b.open_to_pay).length,
    not_entered_other: notEntered.filter((b) => !b.open_to_pay).length,
    others: others.length,
    not_seen: notSeenNotYetDue.length,
  };
  const pkAsks = checkedRows.reduce((s, r) => s + r.pk_total, 0);
  const shouldAskTotal = checkedRows.reduce((s, r) => s + r.should_ask, 0);
  const newestFirst = (a, b) => String(b.truck_day || '').localeCompare(String(a.truck_day || ''))
    || String(a.delivery_no).localeCompare(String(b.delivery_no));

  return {
    today: todayDay,
    statement: latest ? {
      reading_id: latest.id,
      read_at: timeOf(latest.read_at),
      statement_as_of: dayOf(latest.statement_as_of),
      document_count: Number(latest.document_count) || 0,
    } : null,
    counts,
    pesos: checkedRows.length
      ? { pk_asks: pkAsks, should_ask: shouldAskTotal, gap: pkAsks - shouldAskTotal }
      : null,
    // Still to pay / a payment on its way, over every bill on the statement as last read
    // (lib/partnerKonnectPayment.js). Null before the first reading.
    payments: latest ? paymentSummary({
      bills: [...onIt, ...notEntered],
      payments: ownPayments.sort(byDocDate).map((p) => ({
        ...p,
        bills: paymentBills({ payment: p, counting, rowsByReading, lineByNo, latestId: latest.id }),
      })),
      known: lockedKnown,
    }) : null,
    bills: {
      differs: of(onIt, 'differs').sort(newestFirst),
      not_seen: notSeenNotYetDue.sort(newestFirst),
      cant_compare: of(onIt, 'cant_compare').sort(newestFirst),
      matches: of(onIt, 'matches').sort(newestFirst),
      not_entered: notEntered,
      others: others.sort(byDocDate),
    },
    sivs: results,
  };
}

/**
 * The Doc. Date of each Delivery No.'s own line — its earliest bill line, the same line
 * the check's due date comes from — among the documents given (one reading's). A
 * Delivery No. with no bill line there (only a credit, or only what an offset left) is
 * not in the answer. Used to date a truckload whose day is still a first guess
 * (lib/truckDays.js); nothing here is compared.
 *
 * @param {object} o
 * @param {object[]} o.documents   documents as documentsFrom (lib/partnerKonnect.js) gives them
 * @param {object[]} o.offsetting  every kept offsetting record
 * @returns {Map<string, string>}  Delivery No. key → 'YYYY-MM-DD'
 */
function ownBillDocDates({ documents = [], offsetting = [] } = {}) {
  const docKeys = new Set(documents.map((d) => paperNumberKey(d?.document_no)).filter(Boolean));
  const remainders = remainderDocumentKeys(offsetting, docKeys);
  const linesByKey = new Map();
  for (const doc of documents) {
    if (!doc?.document_no) continue;
    const key = paperNumberKey(doc.delivery_no || deliveryNoFrom(doc.assignment_no));
    if (!key) continue;
    if (!linesByKey.has(key)) linesByKey.set(key, []);
    linesByKey.get(key).push(lineFrom(doc, remainders));
  }
  const out = new Map();
  for (const [key, lines] of linesByKey) {
    const own = billLines(lines)[0];
    if (own?.doc_date) out.set(key, own.doc_date);
  }
  return out;
}

const COMPACT_FIELDS = ['outcome', 'why', 'before_first_reading', 'reading_at', 'pk_total', 'pk_due_date', 'should_ask', 'gap',
  'amount_differs', 'due_compared', 'due_gap_days', 'due_differs', 'reason', 'missing', 'maybe', 'on_statement',
  'payment'];

/** One SIV's outcome without its lines and working: what List by SIV shows. */
function compactCheck(result) {
  if (!result) return null;
  const out = {};
  for (const f of COMPACT_FIELDS) if (result[f] !== undefined) out[f] = result[f];
  return out;
}

module.exports = {
  BUSINESS_DAYS_TO_REACH, SMALL_GAP, amountGapDiffers, manilaDay, addBusinessDays, comparePartnerKonnect, compactCheck, ownBillDocDates,
  CREDIT_KINDS, sivCredits, creditNotTakenOff,
};
