// Which days the bank is open, and the paying week the Dashboard's AR tab counts toward
// (grill.md Q3, Q4, Q5, Q5b, Q10 and the plan review's call G: the branch is closed on
// regular holidays AND special non-working days). Pure: every function takes its days as
// 'YYYY-MM-DD' Manila calendar days, so any week is tested with any date.
//
// A banking day is Monday to Friday and not a closed day. Closed days are of two kinds:
//   built in   fixed by law every year (New Year's Day, Araw ng Kagitingan, …) or worked
//              out by rule (Maundy Thursday and Good Friday from Easter, National Heroes
//              Day on August's last Monday)
//   declared   the days each year's proclamation adds (Chinese New Year, All Souls' Day,
//              Christmas Eve, Last Day of the Year, …). DECLARED holds them per year; add
//              the next year's list here when its proclamation is published. This lives on
//              the server, so adding a year needs a server deploy, never a new app build.
// Eid'l Fitr and Eid'l Adha are proclaimed separately each year, once their dates are
// known; add them to DECLARED when they are.
//
// The paying week (Monday to Sunday) ends on its LAST banking day. The amount for a week
// is every bill still to pay that falls due before NEXT week's last banking day (Q10):
// those can wait no longer than this week's payment. Next week's amount is what falls due
// from next week's last banking day to the day before the week after's. The week moves on
// the day after its own last banking day, so a deadline already passed is never shown.

const DAY_MS = 24 * 60 * 60 * 1000;
const dayMs = (day) => Date.parse(`${day}T00:00:00Z`);
const addDays = (day, n) => new Date(dayMs(day) + n * DAY_MS).toISOString().slice(0, 10);
const weekdayOf = (day) => new Date(dayMs(day)).getUTCDay();
const isDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(dayMs(v));

/** The Monday of the week (Monday to Sunday) a day falls in. */
const mondayOf = (day) => addDays(day, -((weekdayOf(day) + 6) % 7));

// Fixed every year (Republic Acts and the yearly proclamations agree on these).
const FIXED = [
  ['01-01', "New Year's Day"],
  ['04-09', 'Araw ng Kagitingan'],
  ['05-01', 'Labor Day'],
  ['06-12', 'Independence Day'],
  ['08-21', 'Ninoy Aquino Day'],
  ['11-01', "All Saints' Day"],
  ['11-30', 'Bonifacio Day'],
  ['12-08', 'Immaculate Conception'],
  ['12-25', 'Christmas Day'],
  ['12-30', 'Rizal Day'],
];

// Declared by each year's proclamation, beyond the fixed and rule-based days.
// 2026: Proclamation No. 1006, s. 2025. 2027: Proclamation No. 1427, s. 2026.
const DECLARED = {
  2026: [
    ['2026-02-17', 'Chinese New Year'],
    ['2026-11-02', "All Souls' Day"],
    ['2026-12-24', 'Christmas Eve'],
    ['2026-12-31', 'Last Day of the Year'],
  ],
  2027: [
    ['2027-02-06', 'Chinese New Year'],
    ['2027-11-02', "All Souls' Day"],
    ['2027-12-24', 'Christmas Eve'],
    ['2027-12-31', 'Last Day of the Year'],
  ],
};

/** Easter Sunday of a year (Gregorian, the anonymous algorithm). */
function easter(year) {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const dayOfMonth = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${String(month).padStart(2, '0')}-${String(dayOfMonth).padStart(2, '0')}`;
}

/** August's last Monday. */
function lastMondayOfAugust(year) {
  let day = `${year}-08-31`;
  while (weekdayOf(day) !== 1) day = addDays(day, -1);
  return day;
}

const byYear = new Map();
/** Every closed day of a year: Map 'YYYY-MM-DD' → name. */
function closedDays(year) {
  if (byYear.has(year)) return byYear.get(year);
  const out = new Map();
  for (const [md, name] of FIXED) out.set(`${year}-${md}`, name);
  const e = easter(year);
  out.set(addDays(e, -3), 'Maundy Thursday');
  out.set(addDays(e, -2), 'Good Friday');
  out.set(lastMondayOfAugust(year), 'National Heroes Day');
  for (const [day, name] of DECLARED[year] || []) out.set(day, name);
  byYear.set(year, out);
  return out;
}

/** The name of the closed day a day is, or null. */
const closedDayName = (day) => closedDays(Number(day.slice(0, 4))).get(day) || null;

/** Is the bank open: Monday to Friday and not a closed day. */
const isBankDay = (day) => {
  const w = weekdayOf(day);
  return w !== 0 && w !== 6 && !closedDayName(day);
};

/** The last banking day of the week starting `monday`, or null when the whole week is closed. */
function lastBankDay(monday) {
  for (let i = 4; i >= 0; i -= 1) {
    const day = addDays(monday, i);
    if (isBankDay(day)) return day;
  }
  return null;
}

/** The next week (from `monday` on) that has a banking day, and that day. */
function nextPayingWeek(monday) {
  let m = monday;
  for (let i = 0; i < 6; i += 1) {
    const last = lastBankDay(m);
    if (last) return { monday: m, last };
    m = addDays(m, 7);
  }
  return null;
}

/**
 * The paying week `today` counts toward, and the two windows of due dates.
 * @param {string} today 'YYYY-MM-DD', a Manila day
 * @returns {{ week: string, pay_by: string, due_before: string, due_to: string,
 *             next: { week: string, pay_by: string, due_before: string },
 *             closed: { day: string, name: string }[] } | null}
 *   week        the Monday of the paying week
 *   pay_by      its last banking day
 *   due_before  this week's amount counts bills due before this day (next week's
 *               last banking day); `due_to` is the day before it, as the card says it
 *   next        next week: its Monday and last banking day; its amount counts bills due
 *               from `pay_by` up to the day before `due_before`
 *   closed      the paying week's weekdays the bank is closed, for the one-line note
 */
function payingWeek(today) {
  if (!isDay(today)) return null;
  let current = nextPayingWeek(mondayOf(today));
  if (!current) return null;
  if (today > current.last) current = nextPayingWeek(addDays(current.monday, 7));
  if (!current) return null;
  const next = nextPayingWeek(addDays(current.monday, 7));
  const after = next && nextPayingWeek(addDays(next.monday, 7));
  if (!next || !after) return null;
  const closed = [];
  for (let i = 0; i < 5; i += 1) {
    const day = addDays(current.monday, i);
    const name = closedDayName(day);
    if (name) closed.push({ day, name });
  }
  return {
    week: current.monday,
    pay_by: current.last,
    due_before: next.last,
    due_to: addDays(next.last, -1),
    next: { week: next.monday, pay_by: next.last, due_before: after.last },
    closed,
  };
}

module.exports = {
  DECLARED, addDays, mondayOf, easter, closedDays, closedDayName, isBankDay, lastBankDay, payingWeek,
};
