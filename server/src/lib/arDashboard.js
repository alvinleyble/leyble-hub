// The Dashboard's AR tab: what is off between the AR and the SIVs, worst first, and
// whether the reading it comes from can be trusted. Worked out on every read from the
// AR check (lib/partnerKonnectCheck.js) and never stored; the screen only words it
// (client/src/utils/arDashboard.js holds the words, one fixed phrase per kind).
//
// Each line is one of six kinds, in this order (worst first; within a kind the biggest
// amount first, a due date the newest day first):
//
//   more        AR asks more     an SIV on the statement whose AR total is ₱1.00 or more
//                                over what the SIV should be billed. `reason` names the
//                                credit not taken off, when one fits the gap to the
//                                centavo (creditNotTakenOff)
//   not_in_ar   Not in AR        an SIV the AR never showed over a time it was read while
//                                the bill should have been there (the check's not_seen),
//                                until its due date
//   charge      Extra charge     a line on the statement with no Delivery No. and a
//                                positive amount, under the AR's own label
//   not_in_hub  Not in Hub       an AR bill with no SIV, still open to pay, whose Doc. Date
//                                is before yesterday (today's and yesterday's papers are
//                                normally not entered yet)
//   less        AR asks less     ₱1.00 or more under. Never a reason
//   due         Due date differs an SIV whose amount matches but whose due date differs,
//                                on a bill still to pay
//
// One line per SIV: one whose amount and due date both differ shows as the amount.
//
//   matches     the SIVs on the statement that match (the check's counts.matches)
//   reading     null before the first reading; else its state:
//                 ok      to be trusted
//                 old     not read since the last weekday window closed, or the daily
//                         reading has stopped since (readingAge)
//                 failed  the daily reading failed after the last good one
//               and `old_from`, the moment it turns old with no new reading, so a copy
//               held on the device stops being trusted on its own
//   badge       the number of lines, only while the reading is ok
//   not_in_hub  the AR bills still open to pay with no SIV, today's and yesterday's
//               included (the line at the top of the tab, pointing to To enter); 0
//               before the first reading

const { comparePartnerKonnect, manilaDay, creditNotTakenOff } = require('./partnerKonnectCheck');
const { listSivs, loadPartnerKonnectKept } = require('./sivList');
const { latestClosedWeekday, isWeekday, windowEnd, addDays } = require('./arDaily/schedule');
const { dailyStatus } = require('./arDaily/job');

const KINDS = ['more', 'not_in_ar', 'charge', 'not_in_hub', 'less', 'due'];
const RANK = Object.fromEntries(KINDS.map((k, i) => [k, i]));

/**
 * Is the last good reading old?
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

/** The moment a reading made on `readDay` turns old: the next weekday's window closing. */
function oldFrom(readDay) {
  let day = addDays(readDay, 1);
  while (!isWeekday(day)) day = addDays(day, 1);
  return windowEnd(day).toISOString();
}

/** The reading behind the check, and whether it can be trusted. */
function readingState({ statement, daily, now }) {
  if (!statement) return null;
  const readDay = manilaDay(statement.read_at);
  const age = readingAge({ readAt: statement.read_at, now, daily });
  const failedOn = daily?.available && daily.failure?.day > readDay ? daily.failure.day : null;
  return {
    read_at: statement.read_at,
    read_day: readDay,
    statement_as_of: statement.statement_as_of,
    state: !age.old ? 'ok' : failedOn ? 'failed' : 'old',
    failed_on: age.old ? failedOn : null,
    old_from: oldFrom(readDay),
  };
}

/** Still to pay as the AR shows it; with the paying state not known, on the statement. */
const stillToPay = (b) => (b.payment ? b.payment.state === 'to_pay' : true);

/** An AR bill with no SIV that is still open to pay: the Not in Hub lines, any day. */
const openNotEntered = (check) => (check?.bills?.not_entered || []).filter((b) => b.open_to_pay);

/** The lines, worst first. Pure. */
function arLines({ check, credits = new Map() }) {
  const out = [];
  if (!check?.bills) return out;
  const yesterday = addDays(check.today, -1);
  for (const s of check.bills.differs || []) {
    const base = { day: s.truck_day, delivery_no: s.delivery_no };
    if (s.amount_differs) {
      if (s.gap > 0) {
        out.push({ ...base, kind: 'more', amount: s.gap, reason: creditNotTakenOff(s.gap, credits.get(s.siv_id)) });
      } else {
        out.push({ ...base, kind: 'less', amount: -s.gap });
      }
    } else if (s.due_differs && stillToPay(s)) {
      out.push({ ...base, kind: 'due', ar_due: s.pk_due_date, siv_due: s.due_date });
    }
  }
  for (const s of check.bills.not_seen || []) {
    out.push({ kind: 'not_in_ar', day: s.truck_day, delivery_no: s.delivery_no, amount: s.should_ask });
  }
  for (const o of check.bills.others || []) {
    if (Number.isInteger(o.amount) && o.amount > 0) out.push({ kind: 'charge', day: o.doc_date, label: o.label, amount: o.amount });
  }
  for (const b of openNotEntered(check)) {
    if (b.doc_date && b.doc_date < yesterday) {
      out.push({ kind: 'not_in_hub', day: b.doc_date, delivery_no: b.delivery_no, amount: b.total });
    }
  }
  return out.sort((a, b) => RANK[a.kind] - RANK[b.kind]
    || (b.amount ?? 0) - (a.amount ?? 0)
    || String(b.day || '').localeCompare(String(a.day || ''))
    || String(a.delivery_no || '').localeCompare(String(b.delivery_no || '')));
}

/**
 * The AR tab, from the check. Pure.
 * @param {object} o
 * @param {object}   o.check     comparePartnerKonnect's answer
 * @param {Map}      [o.credits] siv_id → sivCredits (lib/partnerKonnectCheck.js)
 * @param {object}   [o.daily]   dailyStatus's answer, or null
 * @param {Date|string} o.now
 */
function arDashboard({ check, credits, daily = null, now }) {
  const reading = readingState({ statement: check?.statement, daily, now });
  const lines = reading ? arLines({ check, credits }) : [];
  return {
    today: manilaDay(now),
    reading,
    lines,
    matches: reading ? check.counts?.matches ?? 0 : 0,
    badge: reading?.state === 'ok' && lines.length ? lines.length : null,
    not_in_hub: reading ? openNotEntered(check).length : 0,
  };
}

/** The AR tab as of now: the check's reads and the daily reading's state, side by side. */
async function loadArDashboard(runner, { now = new Date(), env = process.env } = {}) {
  const [sivs, kept, daily] = await Promise.all([
    listSivs(runner, { credits: true }),
    loadPartnerKonnectKept(runner),
    dailyStatus(runner, { env }).catch(() => null),
  ]);
  const check = comparePartnerKonnect({ sivs, ...kept, today: manilaDay(now) });
  const credits = new Map(sivs.map((s) => [s.id, s.credits]));
  return arDashboard({ check, credits, daily, now });
}

module.exports = { KINDS, arDashboard, arLines, loadArDashboard, readingAge, readingState, oldFrom };
