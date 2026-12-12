// When the daily reading runs: once per Manila day, Monday to Friday, at a moment
// between 16:00 and 18:00 Asia/Manila, not the same minute every day. Pure: every
// function takes the clock as an argument, so the window is tested with any time.
//
// Manila keeps UTC+8 all year (no daylight saving), the same fixed offset as
// lib/partnerKonnectCheck.js's manilaDay.

const crypto = require('node:crypto');

const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_START_MIN = 16 * 60;
const WINDOW_MINUTES = 120;

const toMs = (at) => (at instanceof Date ? at.getTime() : Date.parse(at));

/** The Manila calendar day, weekday (0 Sunday … 6 Saturday) and minute of the day. */
function manilaParts(at) {
  const t = toMs(at);
  const local = new Date(t + MANILA_OFFSET_MS);
  return {
    day: local.toISOString().slice(0, 10),
    weekday: local.getUTCDay(),
    minute: local.getUTCHours() * 60 + local.getUTCMinutes(),
  };
}

const dayMs = (day) => Date.parse(`${day}T00:00:00Z`);
const addDays = (day, n) => new Date(dayMs(day) + n * DAY_MS).toISOString().slice(0, 10);
const weekdayOf = (day) => new Date(dayMs(day)).getUTCDay();
const isWeekday = (day) => { const w = weekdayOf(day); return w !== 0 && w !== 6; };

/** The moment (UTC Date) a Manila day reaches `minute` minutes past midnight. */
function manilaMoment(day, minute) {
  return new Date(dayMs(day) - MANILA_OFFSET_MS + minute * 60 * 1000);
}

/**
 * The day's minute inside the window, 0–119 past 16:00. Stable for a day (a restart
 * agrees with itself) and different from day to day; `salt` keeps two servers' choices
 * apart and is never a secret's raw value.
 */
function chosenMinute(day, salt = '') {
  const h = crypto.createHash('sha256').update(`ar-daily:${salt}:${day}`).digest();
  return h.readUInt32BE(0) % WINDOW_MINUTES;
}

/** The moment the day's reading is due. */
function dueAt(day, salt = '') {
  return manilaMoment(day, WINDOW_START_MIN + chosenMinute(day, salt));
}

/** The moment the day's window closes (18:00 Manila). */
const windowEnd = (day) => manilaMoment(day, WINDOW_START_MIN + WINDOW_MINUTES);

/**
 * Is a scheduled reading due right now? A weekday, at or after the day's chosen minute,
 * and before 18:00. Whether the day was already claimed is the database's question.
 * @returns {string|null} the Manila day that is due, or null
 */
function dueDay(now, salt = '') {
  const { day } = manilaParts(now);
  if (!isWeekday(day)) return null;
  const t = toMs(now);
  return t >= dueAt(day, salt).getTime() && t < windowEnd(day).getTime() ? day : null;
}

/** The latest weekday whose window has fully passed by `now` (today after 18:00, else earlier). */
function latestClosedWeekday(now) {
  const t = toMs(now);
  let day = manilaParts(now).day;
  for (let i = 0; i < 8; i += 1) {
    if (isWeekday(day) && windowEnd(day).getTime() <= t) return day;
    day = addDays(day, -1);
  }
  return null;
}

/** The latest weekday whose window has opened by `now` (today from 16:00, else earlier). */
function latestOpenedWeekday(now) {
  const t = toMs(now);
  let day = manilaParts(now).day;
  for (let i = 0; i < 8; i += 1) {
    if (isWeekday(day) && manilaMoment(day, WINDOW_START_MIN).getTime() <= t) return day;
    day = addDays(day, -1);
  }
  return null;
}

/** How many weekdays from `from` to `to`, both included (0 when `to` is before `from`). */
function weekdaysBetween(from, to) {
  if (!from || !to || to < from) return 0;
  let n = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) if (isWeekday(d)) n += 1;
  return n;
}

module.exports = {
  MANILA_OFFSET_MS,
  manilaParts,
  manilaMoment,
  isWeekday,
  chosenMinute,
  dueAt,
  windowEnd,
  dueDay,
  latestClosedWeekday,
  latestOpenedWeekday,
  weekdaysBetween,
  addDays,
};
