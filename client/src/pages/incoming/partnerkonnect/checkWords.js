// The PartnerKonnect check in words: every outcome the server works out
// (server/src/lib/partnerKonnectCheck.js), said the same way on the bar, the full list
// and List by SIV.
//
// The store's own words: SIV, Delivery No., BO, empties, PartnerKonnect. The app's figure
// is "PartnerKonnect should ask", PartnerKonnect's own is "PartnerKonnect asks". Every
// outcome is a word as well as a colour; only "Differs" and "Not seen on PartnerKonnect"
// wear the warning colour. Everything else is plain slate: not a problem. An SIV not
// seen leaves the bar's count and the full list once its due date has passed; List by
// SIV goes on showing it.

import { formatPeso } from '../../../utils/money';
import { toneClass } from '../../../utils/statusBadges';

export const peso = (cents) => formatPeso(cents / 100);

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const OUTCOME = {
  matches:      { label: 'Matches',                    tone: 'green' },
  differs:      { label: 'Differs',                    tone: 'amber' },
  cant_compare: { label: "Can't compare yet",          tone: 'slate' },
  not_seen:     { label: 'Not seen on PartnerKonnect', tone: 'amber' },
  not_checked:  { label: 'Not checked',                tone: 'slate' },
  not_entered:  { label: 'Not entered',                tone: 'slate' },
  others:       { label: 'Others',                     tone: 'slate' },
};

export const outcomeLabel = (outcome) => OUTCOME[outcome]?.label || '';
export const outcomeTone = (outcome) => toneClass(OUTCOME[outcome]?.tone || 'slate');

// What the app's amount still needs (sivSummary's `missing`).
export const NEEDS = {
  printed_total: 'Needs the printed Total',
  deposit: 'Needs a deposit for what went back',
  rule: 'The Total does not match the items',
  empties: 'An Empties row is not finished',
};

export const needsWords = (missing = []) => missing.map((m) => NEEDS[m]).filter(Boolean).join('; ');

const NOT_CHECKED = {
  too_early: 'Too early: a bill takes a few days to reach PartnerKonnect.',
  needs_terms: 'Needs the payment terms: without a due date, the app cannot tell when this bill should be on PartnerKonnect.',
  due_before_reach: 'This bill was due before a bill usually reaches PartnerKonnect, so the app cannot tell whether it was missing.',
  not_read_while_open: "PartnerKonnect wasn't read while this bill was open.",
};

// Under every "Not seen on PartnerKonnect": the app holds no payments, so it cannot tell
// a bill already paid, which leaves the statement, from one that is missing.
const NOT_SEEN_MAYBE_PAID = 'If this bill was already paid, PartnerKonnect has cleared it.';

// Why PartnerKonnect's lines under a Delivery No. give no total to compare.
const NO_TOTAL = {
  only_remainder: 'PartnerKonnect shows only what is left of this bill after an offset.',
  no_own_line: 'PartnerKonnect shows no line of its own for this bill.',
  extra_line_maybe_remainder: "PartnerKonnect shows more than one bill line under this Delivery No. One may be what an offset left, and the Offsetting Summary wasn't read whole.",
  maybe_only_remainder: "This may be only what is left of the bill after an offset. The Offsetting Summary wasn't read whole.",
};

/** Under a "Not entered" bill whose lines may include what an offset left. */
export const NOT_ENTERED_MAYBE_REMAINDER = "One of these lines may be what an offset left of the bill. The Offsetting Summary wasn't read whole.";

/** Under a "Not entered" Delivery No. that shows only what an offset left of a bill. */
export const NOT_ENTERED_ONLY_REMAINDER = "This is what is left of a bill after an offset, not a bill to enter. The amount is what is left, not the bill's total.";

/** The gap in words: "₱250.00 more than it should", "₱250.00 less than it should". */
export function gapWords(gap) {
  if (!gap) return 'The same as it should';
  return `${peso(Math.abs(gap))} ${gap > 0 ? 'more' : 'less'} than it should`;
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
      return 'The gap equals the empties written on this SIV. PartnerKonnect has not taken them off so far.';
    case 'goods':
      return 'The gap equals the BO and cancelled goods written on this SIV. PartnerKonnect has not taken them off so far.';
    case 'deposits':
      return 'The gap equals the deposits of the BO and cancelled cases written on this SIV. PartnerKonnect has not taken them off so far.';
    case 'taken_off':
      return `The gap equals everything written on this SIV: ${listed(takenOffParts(working))}. PartnerKonnect has not taken them off so far.`;
    default:
      return null;
  }
}

/**
 * The short lines under an SIV's outcome: what differs, why it can't be compared, why
 * it was not checked. Each is a sentence the owners can read on its own.
 */
export function outcomeDetails(c) {
  if (!c) return [];
  const out = [];
  if (c.outcome === 'differs') {
    if (c.amount_differs) out.push(`PartnerKonnect asks ${peso(Math.abs(c.gap))} ${c.gap > 0 ? 'more' : 'less'}.`);
    if (c.due_differs) out.push(`Due ${days(c.due_gap_days)} ${c.due_gap_days < 0 ? 'earlier' : 'later'} on PartnerKonnect.`);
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
    out.push(`The Delivery No. may have been typed wrong: PartnerKonnect has ${c.maybe.join(', ')} on the same day for the same amount.`);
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
    ['not_entered', c.not_entered, `${c.not_entered} not entered`],
    ['not_seen', c.not_seen, `${c.not_seen} not seen`],
    ['cant_compare', c.cant_compare, `${c.cant_compare} can't compare yet`],
    ['others', c.others, plural(c.others, 'other')],
  ].filter(([, n]) => n > 0).map(([kind, , label]) => ({ kind, label }));
}
