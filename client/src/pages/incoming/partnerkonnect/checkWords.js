// The AR check in words: every outcome the server works out
// (server/src/lib/partnerKonnectCheck.js), said the same way on the bar, the full list
// and the sheet on Incoming Supplies' first screen.
//
// The store's own words: SIV, Delivery No., BO, empties, and AR for Coca-Cola's portal
// (PartnerKonnect; the owners call its statement page the AR, so every word on screen
// does too, while code names keep the old word). The app's figure is "the AR should
// ask", the AR's own is "the AR asks". Every outcome is a word as well as a colour; only
// "Differs" and "Not in AR" wear the warning colour. Everything else is plain slate:
// not a problem. An SIV not seen leaves the bar's count and the full list once its due
// date has passed; the sheet goes on showing it. The same thing gets the same words
// everywhere: a bill on the AR with no SIV in the app is "not in Hub", an SIV the AR
// never showed is "not in AR".

import { formatPeso } from '../../../utils/money';
import { toneClass } from '../../../utils/statusBadges';

export const peso = (cents) => formatPeso(cents / 100);

/** As the AR writes an amount: "12,345.67", "-2,500.00" — no peso sign. Centavos in. */
export function arAmount(cents) {
  const n = Math.abs(cents) / 100;
  const text = n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return cents < 0 ? `-${text}` : text;
}

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// An amount difference smaller than this, either way, counts as matching: 1.00 peso, in
// centavos (the AR's rounding of a BO credit can leave a centavo). The server's copy is
// SMALL_GAP in server/src/lib/partnerKonnectCheck.js; keep the two in step.
export const SMALL_GAP = 100;

/** True for an amount difference (centavos) the check calls a difference. */
export const gapDiffers = (gap) => Number.isFinite(gap) && Math.abs(gap) >= SMALL_GAP;

export const OUTCOME = {
  matches:      { label: 'Matches',                    tone: 'green' },
  differs:      { label: 'Differs',                    tone: 'amber' },
  cant_compare: { label: "Can't compare yet",          tone: 'slate' },
  not_seen:     { label: 'Not in AR',                  tone: 'amber' },
  not_checked:  { label: 'Not checked',                tone: 'slate' },
  not_entered:  { label: 'Not in Hub',                 tone: 'slate' },
  others:       { label: 'Others',                     tone: 'slate' },
};

export const outcomeLabel = (outcome) => OUTCOME[outcome]?.label || '';
export const outcomeTone = (outcome) => toneClass(OUTCOME[outcome]?.tone || 'slate');

/** The outcomes in the Check filter's order (the first option, "All SIVs", is none). */
export const CHECK_OUTCOMES = ['differs', 'matches', 'not_seen', 'cant_compare', 'not_checked'];

/** "All SIVs": the first option of each filter on the sheet. */
export const ALL_SIVS = 'All SIVs';

// Paying, as the AR's locked checkboxes show it (server/src/lib/partnerKonnectPayment.js).
// What the AR shows, not a reminder: no due dates, no "pay now". A greyed-out checkbox
// on a bill not yet shown as paid is "Previously ticked": paid already, or ticked for a
// payment still to be made — the app reads only that the box is greyed out, never who
// ticked it. The colours follow an order's own: open in blue (Pending), ticked in amber
// (In Transit), done in green (Delivered). A bill whose state is not known gets no label.
export const PAYMENT = {
  to_pay: { label: 'Still to pay',      tone: 'blue' },
  on_way: { label: 'Previously ticked', tone: 'amber' },
  paid:   { label: 'Paid',              tone: 'green' },
};

/** The payment states in the filter's order. */
export const PAYMENT_STATES = ['to_pay', 'on_way', 'paid'];

export const paymentLabel = (state) => PAYMENT[state]?.label || '';
export const paymentTone = (state) => toneClass(PAYMENT[state]?.tone || 'slate');

/** "3 bills · ₱45,000.00" */
export const billsAndTotal = ({ count = 0, total = 0 } = {}) => `${plural(count, 'bill')} · ${peso(total)}`;

// The bills a payment covers (server/src/lib/partnerKonnectPayment.js, paymentBills):
// why the app cannot tell, when it cannot. What the readings show, never a guess.
const CANT_TIE = {
  first_reading: 'it was already on the AR at the first reading the app has.',
  not_read: 'the readings either side of the day it first showed did not read which bills were marked.',
  came_marked: 'a bill first showed on the AR already marked, in the same reading as this payment.',
  none_marked: 'no bill became marked between the reading before and the one that first showed this payment.',
};

/** "The app cannot tell which bills this payment covers: …" */
export function cantTieWords(bills) {
  const start = 'The app cannot tell which bills this payment covers: ';
  if (bills?.why === 'with_other_payment') {
    const others = bills.with || [];
    const named = others.length === 1 ? `Payment ${others[0]}` : `Payments ${listed(others)}`;
    return `${start}${named} first showed on the AR in the same reading, and the AR does not say which bills each one is for.`;
  }
  return `${start}${CANT_TIE[bills?.why] || 'the readings do not say.'}`;
}

/**
 * The difference between a payment and some bills, in words: "The payment is ₱500.00
 * more than these bills." `what` names the bills; `who` the payment(s).
 */
export function paymentDifferenceWords(difference, { what = 'these bills', who = 'The payment', many = false } = {}) {
  if (!difference) return `${who} ${many ? 'come' : 'comes'} to the same as ${what}.`;
  return `${who} ${many ? 'are' : 'is'} ${peso(Math.abs(difference))} ${difference > 0 ? 'more' : 'less'} than ${what}.`;
}

// What the app's amount still needs (sivSummary's `missing`).
export const NEEDS = {
  printed_total: 'Needs the printed Total',
  deposit: 'Needs a deposit for what went back',
  rule: 'The Total does not match the items',
  empties: 'An Empties row is not finished',
};

export const needsWords = (missing = []) => missing.map((m) => NEEDS[m]).filter(Boolean).join('; ');

const NOT_CHECKED = {
  too_early: 'Too early: a bill takes a few days to reach the AR.',
  needs_terms: 'Needs the payment terms: without a due date, the app cannot tell when this bill should be on the AR.',
  due_before_reach: 'This bill was due before a bill usually reaches the AR, so the app cannot tell whether it was missing.',
  not_read_while_open: "The AR wasn't read while this bill was open.",
};

// Under every "Not in AR": the app holds no payments, so it cannot tell a bill
// already paid, which leaves the statement, from one that is missing.
const NOT_SEEN_MAYBE_PAID = 'If this bill was already paid, the AR has cleared it.';

// Why the AR's lines under a Delivery No. give no total to compare.
const NO_TOTAL = {
  only_remainder: 'The AR shows only what is left of this bill after an offset.',
  no_own_line: 'The AR shows no line of its own for this bill.',
  extra_line_maybe_remainder: "The AR shows more than one bill line under this Delivery No. One may be what an offset left, and the Offsetting Summary wasn't read whole.",
  maybe_only_remainder: "This may be only what is left of the bill after an offset. The Offsetting Summary wasn't read whole.",
};

/** Under a "Not in Hub" bill whose lines may include what an offset left. */
export const NOT_ENTERED_MAYBE_REMAINDER = "One of these lines may be what an offset left of the bill. The Offsetting Summary wasn't read whole.";

/** Under a "Not in Hub" Delivery No. that shows only what an offset left of a bill. */
export const NOT_ENTERED_ONLY_REMAINDER = "This is what is left of a bill after an offset, not a bill to enter. The amount is what is left, not the bill's total.";

/**
 * The gap in words: "₱250.00 more than it should", "₱250.00 less than it should".
 * `money` writes the amount (the sheet passes `arAmount`, which has no peso sign).
 */
export function gapWords(gap, money = peso) {
  if (!gap) return 'The same as it should';
  return `${money(Math.abs(gap))} ${gap > 0 ? 'more' : 'less'} than it should`;
}

const days = (n) => plural(Math.abs(n), 'day');

const listed = (names) => (names.length > 2
  ? `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`
  : names.join(' and '));

// The parts of the working that are not zero, as "everything taken off" names them.
function takenOffParts(w = {}) {
  const names = [];
  if (w.empties_total) names.push('the empties');
  if (w.goods_total) names.push('the BO and cancelled goods');
  if (w.deposits_total) names.push(w.goods_total ? 'their deposits' : 'the deposits of the BO and cancelled cases');
  return names;
}

/**
 * The reason line, only where the gap equals exactly one part of the app's working, or
 * everything taken off (`working` then says which parts that is: only those not zero).
 */
export function reasonWords(reason, working) {
  switch (reason) {
    case 'empties':
      return 'The gap equals the empties written on this SIV. The AR has not taken them off so far.';
    case 'goods':
      return 'The gap equals the BO and cancelled goods written on this SIV. The AR has not taken them off so far.';
    case 'deposits':
      return 'The gap equals the deposits of the BO and cancelled cases written on this SIV. The AR has not taken them off so far.';
    case 'taken_off':
      return `The gap equals everything written on this SIV: ${listed(takenOffParts(working))}. The AR has not taken them off so far.`;
    default:
      return null;
  }
}

/**
 * The short lines under an SIV's outcome: what differs, why it can't be compared, why
 * it was not checked. Each is a sentence the owners can read on its own. `money` writes
 * an amount (the sheet passes `arAmount`, which has no peso sign).
 */
export function outcomeDetails(c, money = peso) {
  if (!c) return [];
  const out = [];
  if (c.outcome === 'differs') {
    if (c.amount_differs) out.push(`The AR asks ${money(Math.abs(c.gap))} ${c.gap > 0 ? 'more' : 'less'}.`);
    if (c.due_differs) out.push(`Due ${days(c.due_gap_days)} ${c.due_gap_days < 0 ? 'earlier' : 'later'} on the AR.`);
  }
  if ((c.outcome === 'differs' || c.outcome === 'matches') && c.due_compared === false) {
    out.push('Due date not compared: this SIV has no payment terms.');
  }
  if (c.outcome === 'cant_compare') {
    const words = [NO_TOTAL[c.why], needsWords(c.missing)].filter(Boolean);
    out.push(...(words.length ? words : ['A figure is missing.']));
  }
  if (c.outcome === 'not_checked' && NOT_CHECKED[c.why]) out.push(NOT_CHECKED[c.why]);
  if (c.outcome === 'not_seen') out.push(NOT_SEEN_MAYBE_PAID);
  if ((c.maybe || []).length && c.outcome !== 'not_entered') {
    out.push(`The Delivery No. may have been typed wrong: the AR has ${c.maybe.join(', ')} on the same day for the same amount.`);
  }
  return out;
}

/** "Dec 11, 2:41 PM" */
export function readWhen(at) {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return '';
  const day = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return `${day}, ${time}`;
}

/** The bar's first line: "Checked 6 of 47 bills: 5 match, 1 differs". */
export function checkedWords(counts) {
  const c = counts || {};
  const head = `Checked ${c.checked || 0} of ${plural(c.bills || 0, 'bill')}`;
  if (!c.checked) return head;
  const parts = [];
  if (c.matches) parts.push(`${c.matches} ${c.matches === 1 ? 'matches' : 'match'}`);
  if (c.differs) parts.push(`${c.differs} ${c.differs === 1 ? 'differs' : 'differ'}`);
  return `${head}: ${parts.join(', ')}`;
}

/** The other counts that are not zero, in the bar's order. */
export function otherCounts(counts) {
  const c = counts || {};
  return [
    ['not_entered', c.not_entered, `${c.not_entered} not in Hub`],
    ['not_seen', c.not_seen, `${c.not_seen} not in AR`],
    ['cant_compare', c.cant_compare, `${c.cant_compare} can't compare yet`],
    ['others', c.others, plural(c.others, 'other')],
  ].filter(([, n]) => n > 0).map(([kind, , label]) => ({ kind, label }));
}
