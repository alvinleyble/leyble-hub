// The daily reading (migration 061, ADR 0021): the server signs in to the AR once each
// weekday at a moment between 16:00 and 18:00 Manila time, reads the statement with the
// app's own page reader, saves the reading the way a phone's reading is saved, and signs
// out. Saving a login in Settings reads once straight away, and that counts as the day's
// sign-in.
//
// The rules it keeps:
//   - It runs only where AR_LOGIN_SECRET is set (32+ characters) and a login is saved;
//     removing the login in Settings is how it is stopped.
//   - The day is claimed in the database (ar_daily_attempts' partial unique index) before
//     any sign-in, so a restart or a second instance never signs in twice in one day.
//   - One sign-in, one try. Nothing retries by itself, for any reason.
//   - After the login was posted, anything but a clear sign-in stops the job until a
//     person types the login again: a refusal (the login is forgotten), an answer that
//     cannot be told from one, or no answer at all, including an attempt cut off from the
//     sign-in on (its step is written just before the post). A login that can no longer
//     be read (AR_LOGIN_SECRET changed) is forgotten and stops it too. A failure BEFORE
//     the post (no connection, including one never made for the post itself; a changed
//     sign-in page; an attempt cut off before it) leaves it for the next weekday. So
//     does a reading that cannot be saved after a clear sign-in (`not_saved`, migration
//     074): the AR answered, so nothing about the login is in doubt.
//   - A weekday whose window passed with no attempt is recorded as "did not run", for
//     the latest such day only.
//
// A reading started on request (the website's "Read now", migration 076, ADR 0027 #10)
// is the same attempt, run by the same code, so a refused sign-in forgets the login and
// stops everything exactly as above. What is its own:
//   - It never claims its day, so the day's own reading still runs once, by its own rule.
//   - One reading at a time: it starts nothing while any attempt is unfinished, and the
//     day's own reading waits for one to end before it claims its day. Saving a login is
//     refused while any attempt is unfinished (its own reading would sign in beside it).
//     All three claims are made under one database lock, so none can slip past another.
//   - Its record says 'read_now' started it, and who asked.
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

// Longer than any reading can take (every request of every step at its 30 s timeout), so
// only an attempt whose server stopped is ever taken for one that never finished.
const STALE_ATTEMPT_MS = 60 * 60 * 1000;
const TICK_MS = 60 * 1000;
const MAX_USER = 100;
const MAX_PASSWORD = 200;

function siteIsSet(env) {
  try {
    siteFromEnv(env);
    return true;
  } catch {
    return false;
  }
}

function settings(env = process.env) {
  const secret = vault.secretFrom(env);
  return {
    secret,
    // A server whose AR address setting is refused never starts the clock, so it never
    // takes a login either.
    available: Boolean(secret) && siteIsSet(env),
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
  not_saved: 'not_saved',
};

/** The latest failure and the day it fell on; null when the latest finished attempt read. */
async function latestFailure(runner) {
  const { rows: [row] } = await runner.query(
    `SELECT to_char(manila_day, 'YYYY-MM-DD') AS day, result
       FROM ar_daily_attempts
      WHERE result IS NOT NULL
      ORDER BY manila_day DESC, id DESC
      LIMIT 1`
  );
  if (!row || row.result === 'read') return null;
  return { day: row.day, kind: KIND_OF[row.result] || 'page' };
}

/**
 * What Settings and the Needs Attention details show. Never the login, whole or in part.
 * `stopped` says the job has stopped itself until a person types the login again.
 */
async function dailyStatus(runner, { env = process.env } = {}) {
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
  return {
    available: cfg.available,
    reason: null,
    login: login && login.sealed ? { saved_at: login.saved_at, saved_by_name: login.saved_by_name || null } : null,
    stopped: login?.stop_reason || null,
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
    // A failure is shown only while a login (or the record of a stopped one) is kept:
    // removing the login takes the line away with it.
    failure: login ? await latestFailure(runner) : null,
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

// The one lock every claim is made under: a reading started on request, the day's own,
// and a saved login's. Held only for the claim itself, never for a reading.
const CLAIM_LOCK = 7610761;

async function underClaimLock(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [CLAIM_LOCK]);
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Is a reading started on request still unfinished? */
async function requestRunning(runner) {
  const { rows } = await runner.query(
    `SELECT 1 FROM ar_daily_attempts WHERE started_by = 'read_now' AND result IS NULL LIMIT 1`
  );
  return rows.length > 0;
}

/** Is any reading unfinished: the day's own, a save's or one started on request? */
async function anyRunning(runner) {
  const { rows } = await runner.query('SELECT 1 FROM ar_daily_attempts WHERE result IS NULL LIMIT 1');
  return rows.length > 0;
}

/**
 * Claim a reading started on request. → the attempt's id, or null (a reading is
 * running: any unfinished attempt, the day's own included). Never claims the day.
 */
async function claimRequest(pool, { day, userId, generation }) {
  return underClaimLock(pool, async (c) => {
    const { rows: [row] } = await c.query(
      `INSERT INTO ar_daily_attempts (manila_day, claims_day, started_by, requested_by, login_generation)
       SELECT $1, FALSE, 'read_now', $2, $3
        WHERE NOT EXISTS (SELECT 1 FROM ar_daily_attempts WHERE result IS NULL)
       RETURNING id`,
      [day, userId ?? null, generation]
    );
    return row?.id ?? null;
  });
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

/** The attempt is about to post the sign-in: from here on, a cut-off attempt stops the job. */
async function markSigningIn(runner, id) {
  await runner.query(`UPDATE ar_daily_attempts SET step = 'sign-in' WHERE id = $1`, [id]);
}

/** Signed in clearly and read: from here on, a cut-off attempt is a reading not saved, never no answer. */
async function markRead(runner, id) {
  await runner.query(`UPDATE ar_daily_attempts SET step = 'reading' WHERE id = $1`, [id]);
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
      await stopLogin(pool, generation, 'unreadable', { forget: true });
      await finish(pool, id, out);
      return out;
    }
    const site = siteFromEnv(env);
    const read = await readTheAr({
      site, http: createSession(site, { fetch }), login: opened, beforePost: () => markSigningIn(pool, id),
    });
    opened = null;
    Object.assign(out, { result: read.result, step: read.step, record: read.record, signedOut: read.signedOut });
    if (read.statement) {
      try {
        await markRead(pool, id);
        const saved = await saveReading(pool, {
          body: readingBody({ statement: read.statement, offsetting: read.offsetting, readAt: now() }),
          readBy: null,
          byServer: true,
        });
        out.readingId = saved.reading?.id ?? null;
      } catch (err) {
        // The server's own check refused what the page gave: the page is not as expected.
        // Anything else is this side's database: the AR answered and was read, so the
        // attempt finishes as not saved and the job runs again the next weekday.
        out.result = err?.status ? 'page' : 'not_saved';
        if (!err?.status) {
          console.error(`Daily AR reading: attempt ${id} read the AR but could not save it (${err?.code || err?.name || 'error'})`);
        }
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
 * Refused (409 reading_running), with the login kept as it was, while any reading is
 * unfinished.
 * → { attemptId, done } where `done` settles when the reading has been recorded.
 */
async function saveLogin(pool, { user, password, userId, env = process.env, fetch, now = new Date() }) {
  const cfg = settings(env);
  if (!cfg.available) throw refuse(409, 'The daily reading is off on this server.', 'not_available');
  const u = checkTyped(user, password);
  const sealed = vault.seal({ user: u, password }, cfg.secret);
  const day = schedule.manilaParts(now).day;
  // One reading at a time, the save's own included: under the lock Read now and the
  // day's own reading claim under, a save while any reading is unfinished is refused
  // and changes nothing, so it never signs in beside another sign-in.
  const { generation, attemptId } = await underClaimLock(pool, async (c) => {
    if (await anyRunning(c)) throw refuse(409, 'A reading is running.', 'reading_running');
    // A login saved after a removal starts above every generation an attempt already
    // carries, so a reading still running under the removed one never touches it.
    const { rows: [row] } = await c.query(
      `INSERT INTO ar_daily_login (id, generation, sealed, saved_at, saved_by, stopped_at, stop_reason)
       VALUES (1, (SELECT 1 + COALESCE(MAX(login_generation), 0) FROM ar_daily_attempts), $1, NOW(), $2, NULL, NULL)
       ON CONFLICT (id) DO UPDATE SET
         generation = ar_daily_login.generation + 1, sealed = EXCLUDED.sealed, saved_at = EXCLUDED.saved_at,
         saved_by = EXCLUDED.saved_by, stopped_at = NULL, stop_reason = NULL
       RETURNING generation`,
      [sealed, userId ?? null]
    );
    return { generation: row.generation, attemptId: await claim(c, { day, startedBy: 'save', generation: row.generation }) };
  });
  const done = runClaimed(pool, { id: attemptId, generation, env, fetch });
  return { attemptId, done };
}

/**
 * Read the AR now, on a person's request (the website's "Read now"). Refused, with
 * nothing started, where the reading is off, no usable login is kept, or a reading is
 * already running. The reading itself finishes in the background, as a save's does.
 * → { attemptId, done } where `done` settles when the reading has been recorded.
 */
async function readNow(pool, { userId, env = process.env, fetch, now = new Date() }) {
  const cfg = settings(env);
  if (!cfg.available) throw refuse(409, 'AR reading is off on this server.', 'not_available');
  const login = await loadLogin(pool);
  if (login?.stop_reason) throw refuse(409, 'AR readings have stopped. Type the AR login again in Settings.', 'stopped');
  if (!usable(login)) throw refuse(409, 'No AR login is saved. Type it in Settings.', 'no_login');
  const day = schedule.manilaParts(now).day;
  const attemptId = await claimRequest(pool, { day, userId, generation: login.generation });
  if (!attemptId) throw refuse(409, 'A reading is running.', 'reading_running');
  const done = runClaimed(pool, { id: attemptId, generation: login.generation, env, fetch });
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

  // An attempt that never finished (the server stopped mid-reading, or recording what
  // happened failed), with or without a login kept now. Before the sign-in it did not
  // run; at the sign-in, the login may have been sent with no answer, which stops the
  // job as a live no-answer does; after a clear sign-in and a reading (step 'reading',
  // markRead) the AR did answer, so it is a reading not saved and the job goes on.
  await pool.query(
    `WITH cut_off AS (
       UPDATE ar_daily_attempts
          SET result = CASE WHEN step IS NULL THEN 'did_not_run'
                            WHEN step = 'reading' THEN 'not_saved'
                            ELSE 'no_connection' END,
              finished_at = NOW()
        WHERE result IS NULL AND started_at < $1
        RETURNING step, login_generation
     )
     UPDATE ar_daily_login SET stopped_at = NOW(), stop_reason = 'no_answer'
      WHERE id = 1 AND stop_reason IS NULL
        AND generation IN (SELECT login_generation FROM cut_off WHERE step IS NOT NULL AND step <> 'reading')`,
    [new Date(now.getTime() - STALE_ATTEMPT_MS)]
  );
  const login = await loadLogin(pool);
  if (!usable(login)) return null;

  // The latest weekday whose window closed with no attempt at all, while this login was
  // already saved: recorded once, as its own kind.
  const missed = schedule.latestClosedWeekday(now);
  if (missed && new Date(login.saved_at).getTime() < schedule.windowEnd(missed).getTime()) {
    await pool.query(
      `INSERT INTO ar_daily_attempts (manila_day, claims_day, started_by, started_at, finished_at, login_generation, result)
       SELECT $1, TRUE, 'schedule', $2, $2, $3, 'did_not_run'
        WHERE NOT EXISTS (SELECT 1 FROM ar_daily_attempts WHERE manila_day = $1 AND started_by <> 'read_now')
       ON CONFLICT (manila_day) WHERE claims_day DO NOTHING`,
      [missed, now, login.generation]
    );
  }

  const day = schedule.dueDay(now, cfg.salt);
  if (!day) return null;
  // One reading at a time: while a reading started on request is running, the day is
  // left unclaimed, and the next look at the clock claims it.
  const id = await underClaimLock(pool, async (c) => (
    await requestRunning(c) ? null : claim(c, { day, startedBy: 'schedule', generation: login.generation })
  ));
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
  settings, dailyStatus, saveLogin, readNow, removeLogin, tick, startDailyReading, readingBody, latestFailure, claim,
};
