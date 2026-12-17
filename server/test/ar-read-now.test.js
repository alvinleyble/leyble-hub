// "Read now" (migration 076, ADR 0021's amendment, ADR 0027 #10): a person at the
// website's AR tab asks the server to sign in to the AR and read on the spot. It is the
// daily reading's own flow with one more way to start it:
//
//   - taken from a website request only (the forwarder's mark, signed in by cookie);
//   - one reading at a time, the day's own included;
//   - recorded as started by 'read_now', with who asked;
//   - never the day's own reading: it neither uses the day up nor stands in for it;
//   - a refused sign-in forgets the login and stops every reading, as it always has.
//
// Everything runs against the MADE-UP AR site (e2e/appium/fixtures/partnerkonnect-site.mjs,
// started here on free local ports) with its invented login. Nothing here can reach the
// real AR: every reading is given AR_TEST_ORIGINS. Every secret is a throwaway value.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://localhost/leyble_hub';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-32-chars-minimum!!';

const db = require('../src/db');
const job = require('../src/lib/arDaily/job');
const routes = require('../src/routes/partnerkonnect');
const { errorHandler } = require('../src/middleware/errorHandler');
const { WEBSITE_CLIENT_HEADER, WEBSITE_CLIENT_VALUE } = require('../src/lib/websiteClient');

const REPO = path.join(__dirname, '..', '..');
const SECRET = 'throwaway-test-secret-for-the-read-now-tests-01';
const MIGRATION = fs.readFileSync(path.join(__dirname, '../db/migrations/076_ar_read_now.sql'), 'utf8');

// The job's made-up clock is compared with times the database stamps with its real
// NOW(), so its days are always ahead of the real clock (as in ar-daily-reading.test.js).
const dayAfter = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const MONDAY = (() => {
  let d = dayAfter(new Date().toISOString().slice(0, 10), 14);
  while (new Date(`${d}T00:00:00Z`).getUTCDay() !== 1) d = dayAfter(d, 1);
  return d;
})();
const TUESDAY = dayAfter(MONDAY, 1);
const WEDNESDAY = dayAfter(MONDAY, 2);
const at = (day, hhmm) => new Date(`${day}T${hhmm}:00+08:00`);

let ar;
let TEST_USER;
let TEST_PASSWORD;
let ENV;
let asker;   // the account that asks: made up for this file, and removed after it

before(async () => {
  ({ TEST_USER, TEST_PASSWORD } = await import(path.join(REPO, 'e2e/appium/fixtures/partnerkonnect-login.mjs')));
  const { startMadeUpAr } = await import(path.join(REPO, 'e2e/appium/fixtures/partnerkonnect-site.mjs'));
  ar = await startMadeUpAr({ loginPort: 0, appPort: 0, listen: '127.0.0.1' });
  ENV = { AR_LOGIN_SECRET: SECRET, AR_TEST_ORIGINS: `${ar.loginOrigin},${ar.appOrigin}`, NODE_ENV: 'test' };
  await db.query(MIGRATION);
  await db.query(MIGRATION); // a second run changes nothing
  ({ rows: [asker] } = await db.query(
    `INSERT INTO users (email, password_hash, full_name, role, is_active)
     VALUES ($1, 'dummyhash', 'Read Now Test', 'admin', TRUE) RETURNING id, email, full_name, role`,
    [`test-read-now-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.invalid`]
  ));
});

after(async () => {
  await clearDaily();
  if (asker) await db.query('DELETE FROM users WHERE id = $1', [asker.id]);
  if (ar) await ar.close();
});

async function clearDaily() {
  await db.query('DELETE FROM ar_daily_attempts');
  await db.query('DELETE FROM ar_daily_login');
  const { rows } = await db.query('SELECT id FROM partnerkonnect_readings WHERE read_by_server');
  const ids = rows.map((r) => r.id);
  if (ids.length) {
    await db.query(`DELETE FROM partnerkonnect_documents
                     WHERE first_seen_reading_id = ANY($1::int[]) OR last_seen_reading_id = ANY($1::int[])`, [ids]);
    await db.query(`DELETE FROM partnerkonnect_offsetting_records
                     WHERE first_seen_reading_id = ANY($1::int[]) OR last_seen_reading_id = ANY($1::int[])`, [ids]);
    await db.query('DELETE FROM partnerkonnect_readings WHERE id = ANY($1::int[])', [ids]);
  }
}

// Every attempt, oldest first. Left out: the "did not run" the clock records for the
// weekday before the made-up Monday (the login was saved before that day's window).
const attempts = async () => (await db.query(
  `SELECT id, to_char(manila_day, 'YYYY-MM-DD') AS day, claims_day, started_by, requested_by, result, step, reading_id
     FROM ar_daily_attempts
    WHERE NOT (result = 'did_not_run' AND manila_day < $1)
    ORDER BY id`,
  [MONDAY]
)).rows;
const loginRow = async () => (await db.query('SELECT generation, sealed, stop_reason FROM ar_daily_login WHERE id = 1')).rows[0];

/** A login saved and read once, on `day` at 10:00 (the save claims that day). */
async function saveLogin({ day = MONDAY, password = TEST_PASSWORD, env = ENV } = {}) {
  const { done } = await job.saveLogin(db, { user: TEST_USER, password, userId: null, env, now: at(day, '10:00') });
  await done;
  ar.reset();
}

/** A login kept with no attempt on record: the day is still unclaimed. */
async function keepLogin() {
  await saveLogin();
  await db.query('DELETE FROM ar_daily_attempts');
}

async function readNowAndWait(over = {}) {
  const { attemptId, done } = await job.readNow(db, { userId: asker.id, env: ENV, now: at(MONDAY, '11:00'), ...over });
  return { attemptId, out: await done };
}

const refusal = (fn) => fn().then(() => { throw new Error('it started a reading'); }, (err) => err);

// The made-up site, except that the sign-in post waits until `release()` is called.
function heldAtSignIn() {
  let reached;
  let release;
  const atPost = new Promise((r) => { reached = r; });
  const gate = new Promise((r) => { release = r; });
  return {
    atPost,
    release,
    fetch: async (url, init) => {
      if (init.method === 'POST') { reached(); await gate; }
      return fetch(url, init);
    },
  };
}

describe('Read now: the reading itself', () => {
  beforeEach(async () => { ar.reset(); await clearDaily(); });

  it('signs in, reads and saves the reading as the server\'s; the record says Read now started it and who asked', async () => {
    await saveLogin();
    const { out } = await readNowAndWait();
    assert.equal(out.result, 'read');
    assert.equal(ar.state.signIns.length, 1);
    assert.equal(ar.state.signOuts, 1);
    const a = (await attempts()).at(-1);
    assert.equal(a.started_by, 'read_now');
    assert.equal(a.requested_by, asker.id);
    assert.equal(a.claims_day, false, 'it never claims the day');
    assert.equal(a.day, MONDAY);
    assert.equal(a.result, 'read');
    const { rows: [r] } = await db.query('SELECT read_by, read_by_server, outcome FROM partnerkonnect_readings WHERE id = $1', [a.reading_id]);
    assert.deepEqual(r, { read_by: null, read_by_server: true, outcome: 'read' });
    const status = await job.dailyStatus(db, { env: ENV });
    assert.equal(status.latest.started_by, 'read_now');
    assert.equal(status.latest.result, 'read');
    assert.equal(status.failure, null);
  });

  it('can be asked again and again: each is its own sign-in', async () => {
    await saveLogin();
    await readNowAndWait();
    await readNowAndWait();
    assert.equal(ar.state.signIns.length, 2);
    assert.deepEqual((await attempts()).map((a) => a.started_by), ['save', 'read_now', 'read_now']);
  });

  it('no login kept, or the reading off on this server: nothing starts, and it says which', async () => {
    let err = await refusal(() => job.readNow(db, { userId: asker.id, env: ENV }));
    assert.equal(err.status, 409);
    assert.equal(err.code, 'no_login');
    err = await refusal(() => job.readNow(db, { userId: asker.id, env: { ...ENV, AR_LOGIN_SECRET: '' } }));
    assert.equal(err.code, 'not_available');
    assert.equal((await attempts()).length, 0);
    assert.equal(ar.state.requests.length, 0, 'nothing was sent to the AR');
  });
});

describe('Read now: one reading at a time', () => {
  beforeEach(async () => { ar.reset(); await clearDaily(); });

  it('a second request while one is running starts nothing and says one is running', async () => {
    await saveLogin();
    const held = heldAtSignIn();
    const first = await job.readNow(db, { userId: asker.id, env: ENV, now: at(MONDAY, '11:00'), fetch: held.fetch });
    await held.atPost;
    const err = await refusal(() => job.readNow(db, { userId: asker.id, env: ENV, now: at(MONDAY, '11:00') }));
    assert.equal(err.status, 409);
    assert.equal(err.code, 'reading_running');
    assert.equal((await attempts()).filter((a) => a.started_by === 'read_now').length, 1);
    held.release();
    assert.equal((await first.done).result, 'read');
    assert.equal(ar.state.signIns.length, 1, 'one sign-in');
    // Once it has ended, the next request reads.
    assert.equal((await readNowAndWait()).out.result, 'read');
  });

  it('two requests at once: exactly one starts', async () => {
    await saveLogin();
    const ask = () => job.readNow(db, { userId: asker.id, env: ENV, now: at(MONDAY, '11:00') })
      .then((s) => s.done.then(() => 'started'), (err) => err.code);
    const answers = await Promise.all([ask(), ask(), ask()]);
    assert.deepEqual(answers.sort(), ['reading_running', 'reading_running', 'started']);
    assert.equal(ar.state.signIns.length, 1);
  });

  it('while the day\'s own reading is running, a request starts nothing', async () => {
    await keepLogin();
    const held = heldAtSignIn();
    const daily = job.tick(db, { env: ENV, now: at(MONDAY, '17:59'), fetch: held.fetch });
    await held.atPost;
    const err = await refusal(() => job.readNow(db, { userId: asker.id, env: ENV, now: at(MONDAY, '17:59') }));
    assert.equal(err.code, 'reading_running');
    held.release();
    assert.equal((await daily).result, 'read');
    assert.deepEqual((await attempts()).map((a) => a.started_by), ['schedule']);
    assert.equal(ar.state.signIns.length, 1);
  });

  it('while a save\'s reading is running, a request starts nothing', async () => {
    const held = heldAtSignIn();
    const { done } = await job.saveLogin(db, {
      user: TEST_USER, password: TEST_PASSWORD, userId: null, env: ENV, now: at(MONDAY, '10:00'), fetch: held.fetch,
    });
    await held.atPost;
    const err = await refusal(() => job.readNow(db, { userId: asker.id, env: ENV, now: at(MONDAY, '10:00') }));
    assert.equal(err.code, 'reading_running');
    held.release();
    await done;
  });

  it('while a Read now is signing in, saving the login starts no second sign-in: refused, the login kept as it was', async () => {
    await saveLogin();
    const kept = await loginRow();
    const held = heldAtSignIn();
    const asked = await job.readNow(db, { userId: asker.id, env: ENV, now: at(MONDAY, '11:00'), fetch: held.fetch });
    await held.atPost;
    const err = await refusal(() => job.saveLogin(db, {
      user: TEST_USER, password: TEST_PASSWORD, userId: null, env: ENV, now: at(MONDAY, '11:00'),
    }));
    assert.equal(err.status, 409);
    assert.equal(err.code, 'reading_running');
    assert.equal(err.message, 'A reading is running.');
    assert.deepEqual(await loginRow(), kept, 'the same login, the same generation');
    assert.deepEqual((await attempts()).map((a) => a.started_by), ['save', 'read_now'], 'no attempt for the save');
    held.release();
    assert.equal((await asked.done).result, 'read');
    assert.equal(ar.state.signIns.length, 1, 'one sign-in');
    assert.equal((await loginRow()).stop_reason, null);
    // Once the reading has ended, the save goes through and reads.
    const { done } = await job.saveLogin(db, { user: TEST_USER, password: TEST_PASSWORD, userId: null, env: ENV, now: at(MONDAY, '11:05') });
    assert.equal((await done).result, 'read');
    assert.equal(ar.state.signIns.length, 2);
  });

  it('a save and a Read now at the same moment: exactly one starts a reading', async () => {
    await saveLogin();
    const save = () => job.saveLogin(db, { user: TEST_USER, password: TEST_PASSWORD, userId: null, env: ENV, now: at(MONDAY, '11:00') })
      .then((s) => s.done.then(() => 'started'), (err) => err.code);
    const read = () => job.readNow(db, { userId: asker.id, env: ENV, now: at(MONDAY, '11:00') })
      .then((s) => s.done.then(() => 'started'), (err) => err.code);
    const answers = await Promise.all([save(), read(), save()]);
    assert.deepEqual(answers.sort(), ['reading_running', 'reading_running', 'started']);
    assert.equal(ar.state.signIns.length, 1);
  });

  it('the day\'s own reading waits for a Read now to end, then runs that same day', async () => {
    await keepLogin();
    const held = heldAtSignIn();
    const asked = await job.readNow(db, { userId: asker.id, env: ENV, now: at(MONDAY, '17:50'), fetch: held.fetch });
    await held.atPost;
    // The attempt started at the made-up 17:50, not the real clock's now.
    await db.query('UPDATE ar_daily_attempts SET started_at = $1 WHERE id = $2', [at(MONDAY, '17:50'), asked.attemptId]);

    assert.equal(await job.tick(db, { env: ENV, now: at(MONDAY, '17:55') }), null, 'not while one is running');
    assert.deepEqual((await attempts()).map((a) => [a.started_by, a.claims_day, a.result]), [['read_now', false, null]],
      'the day is left unclaimed');
    assert.equal(ar.state.signIns.length, 0);

    held.release();
    assert.equal((await asked.done).result, 'read');
    const daily = await job.tick(db, { env: ENV, now: at(MONDAY, '17:56') });
    assert.equal(daily.result, 'read', 'the next look at the clock reads');
    assert.deepEqual((await attempts()).map((a) => [a.started_by, a.claims_day, a.result]),
      [['read_now', false, 'read'], ['schedule', true, 'read']]);
    assert.equal(ar.state.signIns.length, 2);
  });
});

describe('Read now: the daily reading keeps its own rule and its own count', () => {
  beforeEach(async () => { ar.reset(); await clearDaily(); });

  it('a Read now before the window does not use the day up: the day\'s own reading still runs, once', async () => {
    await keepLogin();
    await readNowAndWait({ now: at(MONDAY, '09:00') });
    const daily = await job.tick(db, { env: ENV, now: at(MONDAY, '17:59') });
    assert.equal(daily.result, 'read');
    assert.equal(await job.tick(db, { env: ENV, now: at(MONDAY, '17:59') }), null, 'once');
    assert.deepEqual((await attempts()).map((a) => [a.day, a.started_by, a.claims_day]),
      [[MONDAY, 'read_now', false], [MONDAY, 'schedule', true]]);
    assert.equal(ar.state.signIns.length, 2);
  });

  it('a Read now after the day\'s own reading changes nothing of it, and the next weekday runs as ever', async () => {
    await keepLogin();
    await job.tick(db, { env: ENV, now: at(MONDAY, '17:59') });
    await readNowAndWait({ now: at(MONDAY, '18:30') });
    await readNowAndWait({ now: at(TUESDAY, '08:00') });
    assert.equal(await job.tick(db, { env: ENV, now: at(TUESDAY, '15:59') }), null, 'not before the window');
    const next = await job.tick(db, { env: ENV, now: at(TUESDAY, '17:59') });
    assert.equal(next.result, 'read');
    assert.deepEqual((await attempts()).filter((a) => a.claims_day).map((a) => [a.day, a.started_by]),
      [[MONDAY, 'schedule'], [TUESDAY, 'schedule']]);
  });

  it('a weekday the daily reading missed is still recorded as "did not run", Read now or not', async () => {
    await keepLogin();
    // Monday: someone read at 11:00, but the server was not running in the window.
    await readNowAndWait({ now: at(MONDAY, '11:00') });
    assert.equal(await job.tick(db, { env: ENV, now: at(TUESDAY, '09:00') }), null);
    const rows = (await attempts()).map((a) => [a.day, a.started_by, a.claims_day, a.result]);
    assert.deepEqual(rows, [[MONDAY, 'read_now', false, 'read'], [MONDAY, 'schedule', true, 'did_not_run']]);
  });

  it('a Read now that reads takes a failed day\'s line away, as any later reading by the server does', async () => {
    await keepLogin();
    ar.configure({ signInPage: 'changed' });
    const failed = await job.tick(db, { env: ENV, now: at(MONDAY, '17:59') });
    assert.equal(failed.result, 'page');
    assert.deepEqual((await job.dailyStatus(db, { env: ENV })).failure, { day: MONDAY, kind: 'page' });
    ar.reset();
    await readNowAndWait({ now: at(TUESDAY, '08:00') });
    assert.equal((await job.dailyStatus(db, { env: ENV })).failure, null);
  });

  it('a Read now the AR did not answer, before the sign-in: said as no connection, and nothing stops', async () => {
    await saveLogin();
    const down = async () => { throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('refused'), { code: 'ECONNREFUSED', syscall: 'connect' }) }); };
    const { out } = await readNowAndWait({ fetch: down });
    assert.equal(out.result, 'no_connection');
    const status = await job.dailyStatus(db, { env: ENV });
    assert.equal(status.stopped, null);
    assert.ok(status.login, 'the login is kept');
    assert.deepEqual(status.failure, { day: MONDAY, kind: 'no_connection' });
    // Asked again, it reads.
    assert.equal((await readNowAndWait()).out.result, 'read');
  });
});

describe('Read now: a refused sign-in is handled as the daily reading handles it', () => {
  beforeEach(async () => { ar.reset(); await clearDaily(); });

  it('the login is forgotten, every reading stops, and it is said', async () => {
    await saveLogin();
    ar.configure({ password: 'the-AR-password-was-changed' });
    const { out } = await readNowAndWait();
    assert.equal(out.result, 'refused');
    const row = await loginRow();
    assert.equal(row.sealed, null, 'forgotten');
    assert.equal(row.stop_reason, 'refused');
    const status = await job.dailyStatus(db, { env: ENV });
    assert.equal(status.login, null);
    assert.equal(status.stopped, 'refused');
    assert.equal(status.failure.kind, 'refused');
    assert.equal(status.latest.started_by, 'read_now');

    // Nothing reads again by itself, and Read now starts nothing either.
    assert.equal(await job.tick(db, { env: ENV, now: at(TUESDAY, '17:59') }), null);
    const err = await refusal(() => job.readNow(db, { userId: asker.id, env: ENV, now: at(TUESDAY, '09:00') }));
    assert.equal(err.status, 409);
    assert.equal(err.code, 'stopped');
    assert.equal(ar.state.signIns.length, 1, 'one refused sign-in, and no more');

    // Typed again in Settings: readings run again.
    ar.reset();
    await saveLogin({ day: WEDNESDAY });
    assert.equal((await readNowAndWait({ now: at(WEDNESDAY, '11:00') })).out.result, 'read');
  });

  it('an unclear answer to the sign-in stops readings too, with the login kept', async () => {
    await saveLogin();
    ar.configure({ signInAnswer: 'unclear' });
    const { out } = await readNowAndWait();
    assert.equal(out.result, 'unclear');
    const row = await loginRow();
    assert.ok(row.sealed);
    assert.equal(row.stop_reason, 'unclear');
    const err = await refusal(() => job.readNow(db, { userId: asker.id, env: ENV }));
    assert.equal(err.code, 'stopped');
  });

  it('a Read now cut off at its sign-in (the server stopped) is settled as the daily one is: no answer, and readings stop', async () => {
    await keepLogin();
    const stops = async (url, init) => (init.method === 'POST' ? new Promise(() => {}) : fetch(url, init));
    const { attemptId } = await job.readNow(db, { userId: asker.id, env: ENV, now: at(MONDAY, '11:00'), fetch: stops });
    for (let i = 0; i < 100 && (await attempts()).at(-1).step !== 'sign-in'; i += 1) await new Promise((r) => setTimeout(r, 20));
    assert.equal(await job.tick(db, { env: ENV, now: at(TUESDAY, '17:59') }), null);
    const a = (await attempts()).find((x) => x.id === attemptId);
    assert.equal(a.result, 'no_connection');
    assert.equal((await loginRow()).stop_reason, 'no_answer');
  });
});

describe('POST /partnerkonnect/daily/read: from the website only', () => {
  let server;
  let base;
  let token;
  const saved = {};
  const WEBSITE = { [WEBSITE_CLIENT_HEADER]: WEBSITE_CLIENT_VALUE };

  before(async () => {
    for (const k of ['AR_LOGIN_SECRET', 'AR_TEST_ORIGINS']) saved[k] = process.env[k];
    process.env.AR_LOGIN_SECRET = SECRET;
    process.env.AR_TEST_ORIGINS = ENV.AR_TEST_ORIGINS;
    token = jwt.sign({ id: asker.id, email: asker.email, role: asker.role, full_name: asker.full_name }, process.env.JWT_SECRET);
    const app = express();
    app.use(express.json({ limit: '10mb' }));
    app.use(cookieParser());
    app.use('/api/v1/partnerkonnect', routes);
    app.use(errorHandler);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    base = `http://localhost:${server.address().port}/api/v1/partnerkonnect`;
  });
  beforeEach(async () => { ar.reset(); await clearDaily(); });
  after(async () => {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  // The website: the forwarder's mark, signed in by the cookie, no Authorization.
  const website = (p, options = {}) => fetch(`${base}${p}`, {
    ...options, headers: { 'Content-Type': 'application/json', Cookie: `jwt=${token}`, ...WEBSITE, ...(options.headers || {}) },
  });
  // The Android app: Authorization: Bearer, never the mark.
  const android = (p, options = {}) => fetch(`${base}${p}`, {
    ...options, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(options.headers || {}) },
  });
  async function untilDone() {
    for (let i = 0; i < 100; i += 1) {
      const s = await (await website('/daily')).json();
      if (s.latest && !s.latest.running) return s;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('the reading never finished');
  }
  const saveOverRoute = async (password = TEST_PASSWORD) => {
    const res = await website('/daily/login', { method: 'PUT', body: JSON.stringify({ user: TEST_USER, password }) });
    assert.equal(res.status, 202);
    return untilDone();
  };

  it('answers with the reading already running, reads, and records who asked', async () => {
    await saveOverRoute();
    ar.reset();
    const res = await website('/daily/read', { method: 'POST' });
    assert.equal(res.status, 202);
    const started = await res.json();
    assert.equal(started.latest.started_by, 'read_now');
    const done = await untilDone();
    assert.equal(done.latest.started_by, 'read_now');
    assert.equal(done.latest.result, 'read');
    assert.ok(done.latest.read_at);
    assert.equal(ar.state.signIns.length, 1);
    assert.equal((await attempts()).at(-1).requested_by, asker.id);
    // The AR check rests on the new reading.
    const check = await (await website('/check')).json();
    assert.equal(check.statement.reading_id, (await attempts()).at(-1).reading_id);
  });

  it('the Android app cannot start one: a Bearer request is refused, with or without the mark, and nothing starts', async () => {
    await saveOverRoute();
    ar.reset();
    for (const extra of [{}, WEBSITE]) {
      const res = await android('/daily/read', { method: 'POST', headers: extra });
      assert.equal(res.status, 403);
      assert.equal((await res.json()).code, 'website_only');
    }
    // A browser that did not come through the site's forwarder is refused too.
    const res = await fetch(`${base}/daily/read`, { method: 'POST', headers: { Cookie: `jwt=${token}` } });
    assert.equal(res.status, 403);
    assert.equal(ar.state.requests.length, 0, 'nothing was sent to the AR');
    assert.deepEqual((await attempts()).map((a) => a.started_by), ['save']);
  });

  it('not signed in: refused before anything', async () => {
    const res = await fetch(`${base}/daily/read`, { method: 'POST', headers: WEBSITE });
    assert.equal(res.status, 401);
  });

  it('a request while a reading is running starts nothing and says one is running', async () => {
    await saveOverRoute();
    ar.reset();
    ar.configure({ signInDelayMs: 400 });
    const first = await website('/daily/read', { method: 'POST' });
    assert.equal(first.status, 202);
    const second = await website('/daily/read', { method: 'POST' });
    assert.equal(second.status, 409);
    const body = await second.json();
    assert.equal(body.code, 'reading_running');
    assert.equal(body.error, 'A reading is running.');
    assert.equal(body.status.latest.running, true);
    await untilDone();
    assert.equal(ar.state.signIns.length, 1);
  });

  it('no login kept: nothing starts, and it says so', async () => {
    const res = await website('/daily/read', { method: 'POST' });
    assert.equal(res.status, 409);
    const body = await res.json();
    assert.equal(body.code, 'no_login');
    assert.equal(body.status.login, null);
    assert.equal(ar.state.requests.length, 0);
  });

  it('a refused sign-in: the login is forgotten, the status says readings have stopped, and the next request says so', async () => {
    await saveOverRoute();
    ar.reset();
    ar.configure({ password: 'the-AR-password-was-changed' });
    assert.equal((await website('/daily/read', { method: 'POST' })).status, 202);
    const done = await untilDone();
    assert.equal(done.latest.result, 'refused');
    assert.equal(done.login, null);
    assert.equal(done.stopped, 'refused');
    const again = await website('/daily/read', { method: 'POST' });
    assert.equal(again.status, 409);
    assert.equal((await again.json()).code, 'stopped');
    assert.equal(ar.state.signIns.length, 1);
  });

  it('the daily reading\'s own routes answer the Android app as before', async () => {
    await saveOverRoute();
    const res = await android('/daily');
    assert.equal(res.status, 200);
    const s = await res.json();
    assert.deepEqual(Object.keys(s).sort(), ['available', 'failure', 'latest', 'login', 'reason', 'stopped']);
    assert.deepEqual(Object.keys(s.latest).sort(),
      ['day', 'document_count', 'finished_at', 'read_at', 'result', 'running', 'started_at', 'started_by']);
    assert.equal(s.latest.started_by, 'save');
    // Saving and removing the login stay open to the app, as they were.
    assert.equal((await android('/daily/login', { method: 'DELETE' })).status, 200);
  });
});
