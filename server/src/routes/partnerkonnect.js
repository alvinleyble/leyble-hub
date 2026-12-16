const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');
const { READING_COLUMNS, saveReading } = require('../lib/partnerKonnectReadings');
const { loadPartnerKonnectCheck } = require('../lib/sivList');
const { guessCount } = require('../lib/truckDays');
const daily = require('../lib/arDaily/job');
const { isWebsiteRequest } = require('../lib/websiteClient');

// PartnerKonnect readings (migration 056): what was read off Coca-Cola's portal (the AR).
//
//   POST   /api/v1/partnerkonnect/readings         save one reading a phone made
//   GET    /api/v1/partnerkonnect/readings/latest  the latest reading, with its lines
//   GET    /api/v1/partnerkonnect/check            the check: every live SIV against
//                                                  every reading kept (read-only)
//   GET    /api/v1/partnerkonnect/daily            the daily reading (migration 061): on
//                                                  this server or not, whether a login is
//                                                  saved (when, by whom), the latest
//                                                  attempt, and the latest failed day
//   PUT    /api/v1/partnerkonnect/daily/login      save or replace the AR login and read
//                                                  the AR once straight away
//   DELETE /api/v1/partnerkonnect/daily/login      remove the saved AR login
//   POST   /api/v1/partnerkonnect/daily/read       the website's "Read now": read the AR
//                                                  on the spot with the saved login. From
//                                                  a website request only (ADR 0027 #10)
//
// The same sign-in and app-version rules as every other /api/v1 route (requireAuth),
// and, like every other route in this app, any signed-in account may use them
// (users.role authorizes nothing). The readings routes keep what the page showed; the
// check route compares it with the app's own SIVs (lib/partnerKonnectCheck.js), worked
// out on every read and never stored.
//
// The daily login routes take the AR login and never give it back: no answer carries the
// user ID or the password, whole or in part, and they log nothing, write no audit row and
// put nothing about what was typed in an error (lib/arDaily/, ADR 0021).

const router = express.Router();
router.use(requireAuth);

// POST /api/v1/partnerkonnect/readings
router.post('/readings', async (req, res, next) => {
  try {
    const { status, reading } = await saveReading(db, { body: req.body, readBy: req.user.id });
    return res.status(status).json({ reading });
  } catch (err) {
    if (err.status && err.status < 500) return res.status(err.status).json({ error: err.message });
    return next(err);
  }
});

// GET /api/v1/partnerkonnect/readings/latest — the latest reading, its rows and its
// Offsetting Summary records exactly as read, or { reading: null } before the first.
router.get('/readings/latest', async (req, res, next) => {
  try {
    const { rows: [r] } = await db.query(
      `SELECT ${READING_COLUMNS}, r.rows, r.offsetting_rows
         FROM partnerkonnect_readings r LEFT JOIN users u ON u.id = r.read_by
        ORDER BY r.read_at DESC, r.id DESC
        LIMIT 1`
    );
    res.json({ reading: r || null });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/partnerkonnect/check — what PartnerKonnect asks for each SIV against what
// the app works out it should ask: the bar's counts and pesos, and the full list.
// Every live SIV's own outcome rides GET /incoming/sivs instead, so this answer does
// not grow with every SIV ever entered. Read-only; nothing is stored. `guesses` says how
// often a truckload's first-guess day was the day the AR gave (lib/truckDays.js).
router.get('/check', async (req, res, next) => {
  try {
    const [{ check: { sivs, ...answer } }, guesses] = await Promise.all([loadPartnerKonnectCheck(db), guessCount(db)]);
    res.json({ ...answer, guesses });
  } catch (err) {
    next(err);
  }
});

// ── The daily reading ────────────────────────────────────────────────────────

// Errors on the login routes are answered and logged by name only: nothing that was
// typed, and no error object that might carry it, goes anywhere.
function dailyError(res, err, what) {
  if (err?.status && err.status < 500) return res.status(err.status).json({ error: err.message, code: err.code });
  console.error(`Daily AR reading: ${what} failed (${err?.code || err?.name || 'error'})`);
  return res.status(500).json({ error: `The AR login could not be ${what === 'remove' ? 'removed' : 'saved'}.` });
}

router.get('/daily', async (req, res, next) => {
  try {
    res.json(await daily.dailyStatus(db));
  } catch (err) {
    next(err);
  }
});

router.put('/daily/login', async (req, res) => {
  let user = req.body?.user;
  let password = req.body?.password;
  if (req.body && typeof req.body === 'object') {
    req.body.user = undefined;
    req.body.password = undefined;
  }
  try {
    const { done } = await daily.saveLogin(db, { user, password, userId: req.user.id });
    user = null;
    password = null;
    done.catch(() => {});
    return res.status(202).json(await daily.dailyStatus(db));
  } catch (err) {
    user = null;
    password = null;
    return dailyError(res, err, 'save');
  }
});

// POST /api/v1/partnerkonnect/daily/read — "Read now" on the website's AR tab. The same
// reading the clock makes, started by a person: one at a time, never the day's own
// reading, and a refused sign-in forgets the login as it always does (lib/arDaily/job.js).
// The answer is the status, already showing the reading as running; a request that
// starts nothing says why in `code` and carries the status too.
router.post('/daily/read', async (req, res) => {
  // Marked by the site's forwarder and signed in by cookie: the Android app has its own
  // AR screen and never reaches this (a Bearer request is never the website's).
  if (!isWebsiteRequest(req)) {
    return res.status(403).json({ error: 'Read now is on the website.', code: 'website_only' });
  }
  try {
    const { done } = await daily.readNow(db, { userId: req.user.id });
    done.catch(() => {});
    return res.status(202).json(await daily.dailyStatus(db));
  } catch (err) {
    if (err?.status && err.status < 500) {
      const status = await daily.dailyStatus(db).catch(() => null);
      return res.status(err.status).json({ error: err.message, code: err.code, status });
    }
    console.error(`Daily AR reading: read now failed (${err?.code || err?.name || 'error'})`);
    return res.status(500).json({ error: 'The AR was not read.' });
  }
});

router.delete('/daily/login', async (req, res) => {
  try {
    await daily.removeLogin(db);
    return res.json(await daily.dailyStatus(db));
  } catch (err) {
    return dailyError(res, err, 'remove');
  }
});

module.exports = router;
