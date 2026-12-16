import { assignmentNoFor } from '../../utils/partnerKonnect.js';
import { manilaDay } from '../../utils/sivArchive.js';
import { fmtDay } from '../../utils/priceHistory.js';
import { SMALL_GAP } from './partnerkonnect/checkWords.js';

// The Report button on an SIV that differs from the AR (grill of 2026-12-15, Q11 to Q14):
// it opens WhatsApp with this message and the SIV's photos, and the person picks the
// Coca-Cola group and sends it. No bot and nothing sent by the Hub itself.
//
// The message is the owner's, as agreed (example numbers):
//
//   Good day. Please verify Delivery No. 0801319259 (Dec 15, 2026).
//
//   Our computation: ₱24,545.07
//   (Total ₱35,331.70 − empties ₱10,080.00 − BO ₱706.63)
//   AR: ₱25,251.70
//   Difference: ₱706.63 more in the AR
//
//   Due in the AR: Dec 25, 2026.
//   SIV attached. Thank you.
//
// Filled from the SIV and the check (`pk_check` on its row of GET /incoming/sivs):
// - the Delivery No. as the AR and the paper write it, leading zero and all;
// - the date is the SIV's Doc. Date as the sheet shows it, the day its truck came;
// - our computation and the AR's amount are the check's own (`should_ask`, `pk_total`);
// - the parts are the SIV's own working (computeAmountToPay, the rule the check runs),
//   each left out when zero: "empties", the BO and Cancelled goods ("BO", "cancelled",
//   or "BO and cancelled"), and "deposits" for the deposit on what went back full. The
//   line is left out whole if the parts do not come to our computation;
// - when only the due date differs, the two due dates stand in place of the amounts;
// - "SIV attached." only when a photo goes with it.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MINUS = '−';

/** "Dec 15, 2026" from 'YYYY-MM-DD'; '' for anything else. */
export function messageDate(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
  if (!m) return '';
  return `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}`;
}

/** "₱24,545.07" from centavos, always without a sign. */
export function messagePeso(cents) {
  const v = Math.abs(Number(cents) || 0);
  const whole = Math.floor(v / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `₱${whole}.${String(v % 100).padStart(2, '0')}`;
}

/** True when the Report button shows: the check says the SIV differs from the AR. */
export const canReport = (check) => check?.outcome === 'differs';

function goodsWord(amount) {
  const bo = amount.goods.some((g) => g.bo > 0);
  const cancelled = amount.goods.some((g) => g.cancelled > 0);
  if (bo && cancelled) return 'BO and cancelled';
  return cancelled ? 'cancelled' : 'BO';
}

/** "(Total ₱35,331.70 − empties ₱10,080.00 − BO ₱706.63)", or null. */
export function partsLine(amount, shouldAsk) {
  if (!amount || amount.printed === null || amount.printed === undefined || amount.amount === null) return null;
  if (amount.amount !== shouldAsk) return null;
  const parts = [
    ['empties', amount.emptiesTotal],
    [goodsWord(amount), amount.goodsTotal],
    ['deposits', amount.depositsTotal],
  ].filter(([, v]) => Number(v) !== 0);
  if (!parts.length) return null;
  const words = parts.map(([w, v]) => `${v < 0 ? '+' : MINUS} ${w} ${messagePeso(v)}`);
  return `(Total ${messagePeso(amount.printed)} ${words.join(' ')})`;
}

/**
 * The message, as one string with plain line breaks.
 *
 * @param {object}  o
 * @param {object}  o.siv        the SIV: delivery_no, and `truck_day` or `received_at`
 * @param {object}  o.check      its `pk_check` (outcome differs)
 * @param {object} [o.amount]    savedAmount(siv) (SivDetail.jsx): the parts of our working
 * @param {boolean}[o.attached]  a photo goes with the message
 */
export function reportMessage({ siv, check, amount = null, attached = false }) {
  const day = siv?.truck_day || manilaDay(siv?.received_at);
  const date = messageDate(day);
  const lines = [`Good day. Please verify Delivery No. ${assignmentNoFor(siv?.delivery_no)}${date ? ` (${date})` : ''}.`, ''];
  // The check says which differs; an answer without the flag, by its own rule (SMALL_GAP).
  const amountDiffers = Number.isInteger(check?.gap) && (check.amount_differs === undefined
    ? Math.abs(check.gap) >= SMALL_GAP : check.amount_differs === true);
  const ourDue = messageDate(check?.due_date || amount?.due);
  const arDue = messageDate(check?.pk_due_date);
  if (amountDiffers) {
    lines.push(`Our computation: ${messagePeso(check.should_ask)}`);
    const parts = partsLine(amount, check.should_ask);
    if (parts) lines.push(parts);
    lines.push(`AR: ${messagePeso(check.pk_total)}`);
    lines.push(`Difference: ${messagePeso(check.gap)} ${check.gap > 0 ? 'more' : 'less'} in the AR`);
    lines.push('');
    if (check.due_differs && ourDue) lines.push(`Our due date: ${ourDue}.`);
    if (arDue) lines.push(`Due in the AR: ${arDue}.`);
  } else {
    if (ourDue) lines.push(`Our due date: ${ourDue}.`);
    if (arDue) lines.push(`Due in the AR: ${arDue}.`);
    lines.push('');
  }
  lines.push(attached ? 'SIV attached. Thank you.' : 'Thank you.');
  // No blank line twice, and none at the end.
  return lines.filter((l, i) => !(l === '' && lines[i - 1] === '')).join('\n').trim();
}

/** "Reported Dec 16", by the Manila day of the tap. */
export function reportedWords(at) {
  const day = manilaDay(at);
  return day ? `Reported ${fmtDay(day, { year: false })}` : 'Reported';
}
