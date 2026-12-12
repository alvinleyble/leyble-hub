// The daily reading (migration 061, ADR 0021): the server signs in to the AR once each
// weekday at a moment between 16:00 and 18:00 Manila time, reads the statement with the
// app's own page reader, saves the reading the way a phone's reading is saved, and signs
// out. Saving a login in Settings reads once straight away, and that counts as the day's
// sign-in.
//
// The rules it keeps:
//   - It runs only where AR_LOGIN_SECRET is set (32+ characters) and a login is saved;
//     AR_DAILY_READING=off switches it off without removing the login.
//   - The day is claimed in the database (ar_daily_attempts' partial unique index) before
//     any sign-in, so a restart or a second instance never signs in twice in one day.
//   - One sign-in, one try. Nothing retries by itself, for any reason.
//   - After the login was posted, anything but a clear sign-in stops the job until a
//     person types the login again: a refusal (the login is forgotten), an answer that
//     cannot be told from one, or no answer at all. A failure BEFORE the post (no
//     connection, a changed sign-in page) leaves it for the next weekday.
//   - A weekday whose window passed with no attempt is recorded as "did not run", for
//     the latest such day only.
//
// Nothing here logs a value: the login exists only inside one attempt, between opening
// it and building the sign-in post.

const crypto = require('node:crypto');
const vault = require('./vault');
const schedule = require('./schedule');
const { siteFromEnv } = require('./site');
const { createSession } = require('./http');
const { readTheAr } = require('./flow');
const { readingBody } = require('./readingBody');
const { saveReading } = require('../partnerKonnectReadings');

const STALE_ATTEMPT_MS = 15 * 60 * 1000;
const TICK_MS = 60 * 1000;
const MAX_USER = 100;
const MAX_PASSWORD = 200;

function settings(env = process.env) {
  const secret = vault.secretFrom(env);
  const switchedOff = String(env.AR_DAILY_READING || '').trim().toLowerCase() === 'off';
  return {
    secret,
    switchedOff,
    available: Boolean(secret) && !switchedOff,
    // The day's minute is chosen from this, never from the secret's raw value.
    salt: secret ? crypto.createHmac('sha256', secret).update('ar-daily minute').digest('hex').slice(0, 16) : '',
  };
}

async function loadLogin(runner) {
  const { rows: [row] } = await runner.query(
    `SELECT l.generation, l.sealed, l.saved_at, l.saved_by, u.full_name AS saved_by_name, l.stopped_at, l.stop_reason
       FROM ar_daily_login l LEFT JOIN users u ON u.id = l.saved_by
      WHERE l.id = 1`
  );
  return row || null;
}

const usable = (login) => Boolean(login && login.sealed && !login.stop_reason);

// ── A failed day, as the Needs Attention details name it ─────────────────────

const KIND_OF = {
  no_connection: 'no_connection',
  refused: 'refused',
  unclear: 'page',
  page: 'page',
  did_not_run: 'did_not_run',
  login_unreadable: 'login_unreadable',
};

/**
 * The latest failure, the day it fell on and how many weekdays in a row have gone without
 * a reading by the server; null when the latest finished attempt read.
 */
async function latestFailure(runner, { now, stopped }) {
  const { rows } = await runner.query(
    `SELECT to_char(manila_day, 'YYYY-MM-DD') AS day, result
       FROM ar_daily_attempts
      WHERE result IS NOT NULL
      ORDER BY manila_day DESC, id DESC
      LIMIT 60`
  );
  if (!rows.length || rows[0].result === 'read') return null;
  const lastRead = rows.findIndex((r) => r.result === 'read');
  const failed = lastRead < 0 ? rows : rows.slice(0, lastRead);
  const first = failed.reduce((d, r) => (r.day < d ? r.day : d), failed[0].day);
  let last = failed.reduce((d, r) => (r.day > d ? r.day : d), failed[0].day);
  if (stopped) {
    const opened = schedule.latestOpenedWeekday(now);
    if (opened && opened > last) last = opened;
  }
  return {
    day: rows[0].day,
    kind: KIND_OF[rows[0].result] || 'page',
    days: Math.max(1, schedule.weekdaysBetween(first, last)),
  };
}

/** What Settings and the Needs Attention details show. Never the login, whole or in part. */
async function dailyStatus(runner, { env = process.env, now = new Date() } = {}) {
  const cfg = settings(env);
  if (!cfg.secret) return { available: false, reason: 'no_secret', login: null, stopped: null, latest: null, failure: null };
  const login = await loadLogin(runner);
  const { rows: [latest] } = await runner.query(
    `SELECT a.started_by, to_char(a.manila_day, 'YYYY-MM-DD') AS day, a.started_at, a.finished_at, a.result,
            r.read_at AS reading_read_at, r.document_count
       FROM ar_daily_attempts a LEFT JOIN partnerkonnect_readings r ON r.id = a.reading_id
      ORDER BY a.manila_day DESC, a.id DESC
      LIMIT 1`
  );
  const stopped = login?.stop_reason || null;
  return {
    available: cfg.available,
    reason: cfg.switchedOff ? 'switched_off' : null,
    login: login && login.sealed ? { saved_at: login.saved_at, saved_by_name: login.saved_by_name || null } : null,
    stopped,
    latest: latest ? {
      started_by: latest.started_by,
      day: latest.day,
      started_at: latest.started_at,
      finished_at: latest.finished_at,
      result: latest.result,
      running: latest.result === null,
      read_at: latest.reading_read_at || null,
      document_count: latest.reading_read_at ? Number(latest.document_count) || 0 : null,
    } : null,
    // A failure is shown only while the daily reading is on and a login (or the record of
    // a refused one) is kept: removing the login takes the line away with it.
    failure: cfg.available && login ? await latestFailure(runner, { now, stopped }) : null,
  };
}

// ── One attempt ──────────────────────────────────────────────────────────────

/** Claim the day for this attempt. → the attempt's id, or null (the day was claimed already). */
async function claim(runner, { day, startedBy, generation }) {
  const { rows: [claimed] } = await runner.query(
    `INSERT INTO ar_daily_attempts (manila_day, claims_day, started_by, login_generation)
     VALUES ($1, TRUE, $2, $3)
     ON CONFLICT (manila_day) WHERE claims_day DO NOTHING
     RETURNING id`,
    [day, startedBy, generation]
  );
  if (claimed) return claimed.id;
  if (startedBy !== 'save') return null;
  // A save always reads once, as the proof the login works; the day stays claimed by
  // whatever claimed it first, so the schedule makes no second sign-in that day either.
  const { rows: [extra] } = await runner.query(
    `INSERT INTO ar_daily_attempts (manila_day, claims_day, started_by, login_generation)
     VALUES ($1, FALSE, 'save', $2) RETURNING id`,
    [day, generation]
  );
  return extra.id;
}

async function finish(runner, id, out) {
  await runner.query(
    `UPDATE ar_daily_attempts
        SET finished_at = NOW(), result = $2, step = $3, http_status = $4, last_path = $5, page_title = $6,
            form_fields = $7, signed_out = $8, reading_id = $9
      WHERE id = $1`,
    [id, out.result, out.step || null, out.record?.http_status ?? null, out.record?.last_path ?? null,
      out.record?.page_title ?? null, out.record?.form_fields ?? null, out.signedOut ?? null, out.readingId ?? null]
  );
}

async function stopLogin(runner, generation, reason, { forget = false } = {}) {
  await runner.query(
    `UPDATE ar_daily_login
        SET stopped_at = NOW(), stop_reason = $2, sealed = CASE WHEN $3 THEN NULL ELSE sealed END
      WHERE id = 1 AND generation = $1`,
    [generation, reason, forget]
  );
}

/**
 * Run one claimed attempt to its end. Never throws: whatever happens is recorded.
 * @returns {Promise<object>} the outcome (no login in it)
 */
async function runClaimed(pool, { id, generation, env, fetch, now = () => new Date() }) {
  const cfg = settings(env);
  const out = { result: null, step: null, record: null, signedOut: null, readingId: null };
  try {
    const login = await loadLogin(pool);
    if (!login || login.generation !== generation || !login.sealed) {
      out.result = 'did_not_run';
      await finish(pool, id, out);
      return out;
    }
    let opened;
    try {
      opened = vault.open(login.sealed, cfg.secret);
    } catch {
      out.result = 'login_unreadable';
      await stopLogin(pool, generation, 'unreadable');
      await finish(pool, id, out);
      return out;
    }
    const site = siteFromEnv(env);
    const read = await readTheAr({ site, http: createSession(site, { fetch }), login: opened });
    opened = null;
    Object.assign(out, { result: read.result, step: read.step, record: read.record, signedOut: read.signedOut });
    if (read.statement) {
      try {
        const saved = await saveReading(pool, {
          body: readingBody({ statement: read.statement, offsetting: read.offsetting, readAt: now() }),
          readBy: null,
          byServer: true,
        });
        out.readingId = saved.reading?.id ?? null;
      } catch (err) {
        if (!err?.status) throw err;
        // The server's own check refused what the page gave: the page is not as expected.
        out.result = 'page';
      }
    }
    // After the post, anything but a clear sign-in stops the job. Stopped before the
    // attempt is marked finished, so no one reads a finished refusal with the login kept.
    if (read.result === 'refused') await stopLogin(pool, generation, 'refused', { forget: true });
    else if (read.posted && !read.signedIn) {
      await stopLogin(pool, generation, read.result === 'no_connection' ? 'no_answer' : 'unclear');
    }
    await finish(pool, id, out);
    return out;
  } catch (err) {
    console.error(`Daily AR reading: attempt ${id} could not be recorded (${err?.code || err?.name || 'error'})`);
    return out;
  }
}

// ── Saving, replacing and removing the login ─────────────────────────────────

function refuse(status, message, code) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function checkTyped(user, password) {
  if (typeof user !== 'string' || typeof password !== 'string') throw refuse(400, 'Type the user ID and the password.', 'missing');
  const u = user.trim();
  if (!u || !password) throw refuse(400, 'Type the user ID and the password.', 'missing');
  if (u.length > MAX_USER || password.length > MAX_PASSWORD) throw refuse(400, 'That is longer than an AR login can be.', 'too_long');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(u + password)) throw refuse(400, 'That is not an AR login.', 'invalid');
  return u;
}

/**
 * Save (or replace) the login and read the AR once straight away. The day is claimed
 * before this returns, so the answer already shows the reading as running; the reading
 * itself finishes in the background (it can take longer than a phone waits for a reply).
 * → { attemptId, done } where `done` settles when the reading has been recorded.
 */
async function saveLogin(pool, { user, password, userId, env = process.env, fetch, now = new Date() }) {
  const cfg = settings(env);
  if (!cfg.secret) throw refuse(409, 'The daily reading is off on this server.', 'not_available');
  if (cfg.switchedOff) throw refuse(409, 'The daily reading is switched off on this server.', 'switched_off');
  const u = checkTyped(user, password);
  const sealed = vault.seal({ user: u, password }, cfg.secret);
  const { rows: [row] } = await pool.query(
    `INSERT INTO ar_daily_login (id, generation, sealed, saved_at, saved_by, stopped_at, stop_reason)
     VALUES (1, 1, $1, NOW(), $2, NULL, NULL)
     ON CONFLICT (id) DO UPDATE SET
       generation = ar_daily_login.generation + 1, sealed = EXCLUDED.sealed, saved_at = EXCLUDED.saved_at,
       saved_by = EXCLUDED.saved_by, stopped_at = NULL, stop_reason = NULL
     RETURNING generation`,
    [sealed, userId ?? null]
  );
  const day = schedule.manilaParts(now).day;
  const attemptId = await claim(pool, { day, startedBy: 'save', generation: row.generation });
  const done = runClaimed(pool, { id: attemptId, generation: row.generation, env, fetch });
  return { attemptId, done };
}

async function removeLogin(pool) {
  await pool.query('DELETE FROM ar_daily_login WHERE id = 1');
}

// ── The schedule ─────────────────────────────────────────────────────────────

/**
 * One look at the clock. Records a day that did not run, and starts the day's reading
 * when it is due and not yet claimed. → the outcome of a reading it ran, or null.
 */
async function tick(pool, { env = process.env, now = new Date(), fetch } = {}) {
  const cfg = settings(env);
  if (!cfg.available) return null;
  const login = await loadLogin(pool);
  if (!login) return null;

  // An attempt that never finished (the server stopped mid-reading) did not run.
  await pool.query(
    `UPDATE ar_daily_attempts SET result = 'did_not_run', finished_at = NOW()
      WHERE result IS NULL AND started_at < $1`,
    [new Date(now.getTime() - STALE_ATTEMPT_MS)]
  );
  if (!usable(login)) return null;

  // The latest weekday whose window closed with no attempt at all, while this login was
  // already saved: recorded once, as its own kind.
  const missed = schedule.latestClosedWeekday(now);
  if (missed && new Date(login.saved_at).getTime() < schedule.windowEnd(missed).getTime()) {
    await pool.query(
      `INSERT INTO ar_daily_attempts (manila_day, claims_day, started_by, started_at, finished_at, login_generation, result)
       SELECT $1, TRUE, 'schedule', $2, $2, $3, 'did_not_run'
        WHERE NOT EXISTS (SELECT 1 FROM ar_daily_attempts WHERE manila_day = $1)
       ON CONFLICT (manila_day) WHERE claims_day DO NOTHING`,
      [missed, now, login.generation]
    );
  }

  const day = schedule.dueDay(now, cfg.salt);
  if (!day) return null;
  const id = await claim(pool, { day, startedBy: 'schedule', generation: login.generation });
  if (!id) return null;
  return runClaimed(pool, { id, generation: login.generation, env, fetch });
}

/** Start the clock in a running server. Quiet where the daily reading is off. */
function startDailyReading(pool, { env = process.env, everyMs = TICK_MS } = {}) {
  try {
    siteFromEnv(env);
  } catch (err) {
    console.error(`Daily AR reading: not started (${err.message})`);
    return () => {};
  }
  let busy = false;
  const run = async () => {
    if (busy || !settings(env).available) return;
    busy = true;
    try {
      await tick(pool, { env, now: new Date() });
    } catch (err) {
      console.error(`Daily AR reading: the clock's check failed (${err?.code || err?.name || 'error'})`);
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(run, everyMs);
  timer.unref?.();
  const first = setTimeout(run, 15_000);
  first.unref?.();
  return () => { clearInterval(timer); clearTimeout(first); };
}

module.exports = {
  settings, dailyStatus, saveLogin, removeLogin, tick, startDailyReading, readingBody, latestFailure, claim,
};
