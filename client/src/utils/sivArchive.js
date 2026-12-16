// When an SIV is archived: sixty days after the truck came.
//
// Server mirror: server/src/lib/sivArchive.js. KEEP THE TWO IN STEP — the server sends
// each SIV's day that counts and the device takes an archived SIV off Incoming Supplies'
// first screen by this rule. server/test/siv-archive.test.js runs both on the same cases
// and fails if they differ.
//
// Archiving decides nothing about photos: a paper photo is shrunk 7 days and removed 14
// days after the day it was added, whatever its SIV's day (utils/photoDays.js, ADR 0023).
// `manilaDay` here is the one both rules count Manila days with.
//
// The day that counts is the day of the truckload the SIV belongs to, whatever set it
// (a first guess, the AR, a person) — so when the AR moves a truck's day the SIV follows
// it. An SIV in no truckload counts from its own printed date. An SIV with neither is
// never archived. The server sends that day on each row of GET /incoming/sivs as
// `archive_day`; a row without it (an older server) is never archived.
//
// "Past 60 days" is in Manila time: on the truck's day plus 60 days it is not yet
// archived; from the next Manila day on it is. `now` is passed in, so a test sets the
// clock.

export const ARCHIVE_AFTER_DAYS = 60;
const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 'YYYY-MM-DD' when `v` is one (a DATE as text), else null. */
function dayText(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).slice(0, 10);
  return DAY_RE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) ? s : null;
}

/** The Manila calendar day a moment fell on, 'YYYY-MM-DD'; null for no moment. */
export function manilaDay(at) {
  if (at === null || at === undefined || at === '') return null;
  const t = at instanceof Date ? at.getTime() : Date.parse(at);
  if (Number.isNaN(t)) return null;
  return new Date(t + MANILA_OFFSET_MS).toISOString().slice(0, 10);
}

function addDays(day, n) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/**
 * The day that counts for one SIV.
 * @param {object} o
 * @param {string|Date|null} o.truckloadReceivedAt  its truckload's day (a moment), or null
 *                                                  when it is in no truckload
 * @param {string|null}      o.printedDate          the date printed on it, 'YYYY-MM-DD'
 * @returns {string|null} 'YYYY-MM-DD', or null: never archived
 */
export function archiveDayOf({ truckloadReceivedAt = null, printedDate = null } = {}) {
  if (truckloadReceivedAt !== null && truckloadReceivedAt !== undefined && truckloadReceivedAt !== '') {
    return manilaDay(truckloadReceivedAt);
  }
  return dayText(printedDate);
}

/** The last day that counts which is archived on `now`'s Manila day. */
export function lastArchivedDay(now = new Date()) {
  const today = manilaDay(now);
  return today ? addDays(today, -(ARCHIVE_AFTER_DAYS + 1)) : null;
}

/** True when an SIV whose day that counts is `archiveDay` is archived at `now`. */
export function isArchived(archiveDay, now = new Date()) {
  const day = dayText(archiveDay);
  const last = lastArchivedDay(now);
  return Boolean(day && last && day <= last);
}
