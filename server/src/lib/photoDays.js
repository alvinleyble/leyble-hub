// How long a paper photo is kept (ADR 0023): shrunk 7 days after the day it was added,
// removed 14 days after it. The real papers are kept on site.
//
// Client mirror: client/src/utils/photoDays.js. KEEP THE TWO IN STEP — the server shrinks
// and removes the photos it keeps (lib/paperPhotoShrink.js) and the device removes its own
// copies and says on a waiting paper the day its photo goes, both by this rule.
// server/test/paper-photo-days.test.js runs both on the same cases and fails if they
// differ.
//
// The day that counts is the day the photo was added (on the server: paper_photos.
// created_at; on the device: the moment it was taken or picked), in Manila time. Never the
// truck's day or the paper's printed date, so an old paper entered late keeps its photo
// for the full time. The same for every photo: an SIV's, a load manifest's, and one whose
// paper is not entered yet.
//
//   shrunk    on the photo's day plus 7 it is not yet; from the next Manila day on it is
//   removed   on the photo's day plus 14 it is still there; from the next Manila day on
//             it is not
//
// `now` is passed in, so a test sets the clock.

const { manilaDay } = require('./sivArchive');

const SHRINK_AFTER_DAYS = 7;
const REMOVE_AFTER_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

function addDays(day, n) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/** The Manila day a photo was added, 'YYYY-MM-DD'; null for no moment. */
function photoDay(addedAt) {
  return manilaDay(addedAt);
}

/** The last day a photo added at `addedAt` is still kept: its day plus 14. Null for no moment. */
function keptUntil(addedAt) {
  const day = photoDay(addedAt);
  return day ? addDays(day, REMOVE_AFTER_DAYS) : null;
}

/** The day a photo added at `addedAt` is removed: the day after keptUntil. Null for no moment. */
function removalDay(addedAt) {
  const day = photoDay(addedAt);
  return day ? addDays(day, REMOVE_AFTER_DAYS + 1) : null;
}

function past(addedAt, days, now) {
  const day = photoDay(addedAt);
  const today = manilaDay(now);
  return Boolean(day && today && addDays(day, days) < today);
}

/** True when a photo added at `addedAt` is to be shrunk at `now` (from day 8). */
function isShrinkDue(addedAt, now = new Date()) {
  return past(addedAt, SHRINK_AFTER_DAYS, now);
}

/** True when a photo added at `addedAt` is to be removed at `now` (from day 15). */
function isRemoveDue(addedAt, now = new Date()) {
  return past(addedAt, REMOVE_AFTER_DAYS, now);
}

module.exports = {
  SHRINK_AFTER_DAYS, REMOVE_AFTER_DAYS, photoDay, keptUntil, removalDay, isShrinkDue, isRemoveDue,
};
