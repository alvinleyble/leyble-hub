// The daily reading (migration 061, lib/arDaily/, routes/partnerkonnect.js): the server
// signs in to the AR once each weekday, reads the statement with the app's own page
// reader, saves the reading the way a phone's is saved, and signs out.
//
// Everything runs against the MADE-UP AR site (e2e/appium/fixtures/partnerkonnect-site.mjs,
// started here on free local ports) with its invented login. Nothing here can reach the
// real AR: every reading is given AR_TEST_ORIGINS, and the address rule refuses anything
// else. Every secret is a throwaway value made up for this file.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://localhost/leyble_hub';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-32-chars-minimum!!';

const db = require('../src/db');
const vault = require('../src/lib/arDaily/vault');
const schedule = require('../src/lib/arDaily/schedule');
const { createSite, realSite, siteFromEnv, KIND } = require('../src/lib/arDaily/site');
const { createSession, ArPageError } = require('../src/lib/arDaily/http');
const { readTheAr } = require('../src/lib/arDaily/flow');
const { readPage } = require('../src/lib/arDaily/pageDom');
const { expectedCopies, ROOT } = require('../src/lib/arDaily/copyClientReader');
const job = require('../src/lib/arDaily/job');
const routes = require('../src/routes/partnerkonnect');
const { errorHandler } = require('../src/middleware/errorHandler');

const REPO = path.join(__dirname, '..', '..');
const SECRET = 'throwaway-test-secret-for-the-daily-reading-0001';
const OTHER_SECRET = 'a-different-throwaway-secret-for-the-daily-0002';
const MIGRATION = fs.readFileSync(path.join(__dirname, '../db/migrations/061_ar_daily_reading.sql'), 'utf8');
const MIGRATION_074 = fs.readFileSync(path.join(__dirname, '../db/migrations/074_ar_daily_not_saved.sql'), 'utf8');
const MIGRATION_076 = fs.readFileSync(path.join(__dirname, '../db/migrations/076_ar_read_now.sql'), 'utf8');

// The job's made-up clock is compared with times the database stamps with its real
// NOW() (a login's saved_at, an attempt's started_at), so its days are always ahead of
// the real clock: the first Monday at least two weeks from today, and the days around it.
const dayAfter = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const MONDAY = (() => {
  let d = dayAfter(new Date().toISOString().slice(0, 10), 14);
  while (new Date(`${d}T00:00:00Z`).getUTCDay() !== 1) d = dayAfter(d, 1);
  return d;
})();
const FRIDAY = dayAfter(MONDAY, -3);
const TUESDAY = dayAfter(MONDAY, 1);
const WEDNESDAY = dayAfter(MONDAY, 2);
const at = (day, hhmm) => new Date(`${day}T${hhmm}:00+08:00`);

let ar;        // the made-up AR
let TEST_USER;
let TEST_PASSWORD;
let ENV;
let device;    // the client's reader and parsers, as the phone runs them

before(async () => {
  ({ TEST_USER, TEST_PASSWORD } = await import(path.join(REPO, 'e2e/appium/fixtures/partnerkonnect-login.mjs')));
  const { startMadeUpAr } = await import(path.join(REPO, 'e2e/appium/fixtures/partnerkonnect-site.mjs'));
  ar = await startMadeUpAr({ loginPort: 0, appPort: 0, listen: '127.0.0.1' });
  ENV = { AR_LOGIN_SECRET: SECRET, AR_TEST_ORIGINS: `${ar.loginOrigin},${ar.appOrigin}`, NODE_ENV: 'test' };
  device = {
    ...(await import(path.join(REPO, 'client/src/pages/incoming/partnerkonnect/pageReader.js'))),
    ...(await import(path.join(REPO, 'client/src/utils/partnerKonnect.js'))),
    ...(await import(path.join(REPO, 'e2e/appium/fixtures/partnerkonnect-site.mjs'))),
    ...(await import(path.join(REPO, 'client/test/fixtures/partnerKonnectPages.mjs'))),
  };
});

after(async () => {
  if (ar) await ar.close();
});

const site = () => createSite(ar.loginOrigin, ar.appOrigin);
const login = (over = {}) => ({ user: TEST_USER, password: TEST_PASSWORD, ...over });

// What Node's fetch throws when a request fails: a TypeError "fetch failed" whose cause
// is the socket's own error (or this side's own timeout, thrown as it is).
const fetchFailed = (cause) => Object.assign(new TypeError('fetch failed'), { cause });
const sysError = (code, syscall, message) => Object.assign(new Error(message), { code, syscall });
// Failures before any byte of the request could leave: the login never left the server.
const NEVER_CONNECTED = {
  'name not found': fetchFailed(sysError('ENOTFOUND', 'getaddrinfo', 'getaddrinfo ENOTFOUND partnerkonnect.ccbp.com.ph')),
  'connection refused': fetchFailed(sysError('ECONNREFUSED', 'connect', 'connect ECONNREFUSED 127.0.0.1:1007')),
  'connection not made in time': fetchFailed(Object.assign(new Error('Connect Timeout Error'), { name: 'ConnectTimeoutError', code: 'UND_ERR_CONNECT_TIMEOUT' })),
  'secure connection never set up': fetchFailed(Object.assign(new Error('certificate has expired'), { code: 'CERT_HAS_EXPIRED' })),
};
// Failures that may come after the request was sent.
const MAYBE_SENT = {
  'the other side closed': fetchFailed(Object.assign(new Error('other side closed'), { name: 'SocketError', code: 'UND_ERR_SOCKET' })),
  'connection reset': fetchFailed(sysError('ECONNRESET', 'read', 'read ECONNRESET')),
  'no answer in time': new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
};
// The made-up site, except that the sign-in post fails with `error` before it reaches it.
const postFails = (error) => async (url, init) => {
  if (init.method === 'POST') throw error;
  return fetch(url, init);
};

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

async function saveAndWait(over = {}, { now = at(MONDAY, '10:00'), env = ENV } = {}) {
  const { attemptId, done } = await job.saveLogin(db, {
    user: over.user ?? TEST_USER, password: over.password ?? TEST_PASSWORD, userId: null, env, now,
  });
  const out = await done;
  return { attemptId, out };
}

const attempts = async () => (await db.query(
  `SELECT id, to_char(manila_day, 'YYYY-MM-DD') AS day, claims_day, started_by, result, step, http_status,
          last_path, page_title, form_fields, signed_out, reading_id
     FROM ar_daily_attempts ORDER BY id`
)).rows;
const loginRow = async () => (await db.query('SELECT generation, sealed, stop_reason FROM ar_daily_login WHERE id = 1')).rows[0];

// ── The saved login ─────────────────────────────────────────────────────────

describe('the saved login: sealed with a key from AR_LOGIN_SECRET', () => {
  it('opens with the same secret, with a fresh nonce on every save', () => {
    const a = vault.seal({ user: 'U1', password: 'P1' }, SECRET);
    const b = vault.seal({ user: 'U1', password: 'P1' }, SECRET);
    assert.notDeepEqual(a, b, 'two saves of the same login never look alike');
    assert.notDeepEqual(a.subarray(0, 12), b.subarray(0, 12), 'a fresh nonce each time');
    assert.deepEqual(vault.open(a, SECRET), { user: 'U1', password: 'P1' });
    assert.equal(a.toString('latin1').includes('P1'), false, 'the stored bytes never hold the password');
  });

  it('a changed secret cannot open it; a missing or short secret means the daily reading is off', () => {
    const sealed = vault.seal({ user: 'U1', password: 'P1' }, SECRET);
    assert.throws(() => vault.open(sealed, OTHER_SECRET), { code: 'login_unreadable' });
    assert.equal(vault.secretFrom({}), null);
    assert.equal(vault.secretFrom({ AR_LOGIN_SECRET: 'too-short' }), null);
    assert.equal(vault.secretFrom({ AR_LOGIN_SECRET: SECRET }), SECRET);
  });
});

// ── Only the AR ─────────────────────────────────────────────────────────────

describe('only the AR: one rule for every address', () => {
  it('allows https on the AR\'s host on ports 1007 and 443 only', () => {
    const s = realSite();
    assert.equal(s.isAllowed('https://partnerkonnect.ccbp.com.ph:1007/login.aspx'), true);
    assert.equal(s.isAllowed('https://partnerkonnect.ccbp.com.ph/arssc_new/meps_ar_payment.aspx'), true);
    assert.equal(s.isAllowed('http://partnerkonnect.ccbp.com.ph:1007/login.aspx'), false, 'never http');
    assert.equal(s.isAllowed('https://partnerkonnect.ccbp.com.ph:8443/'), false, 'no other port');
    assert.equal(s.isAllowed('https://evil.example/partnerkonnect.ccbp.com.ph'), false);
    assert.equal(s.isAllowed('https://partnerkonnect.ccbp.com.ph@evil.example/'), false, 'user info is elsewhere');
    assert.equal(s.isAllowed('https://partnerkonnect.ccbp.com.ph.evil.example/'), false);
    assert.equal(s.isExactLoginPage('https://partnerkonnect.ccbp.com.ph/login.aspx'), false, 'the sign-in page is on :1007 only');
    assert.equal(s.kindOf('https://partnerkonnect.ccbp.com.ph:1007/Default'), KIND.PORTAL_HOME);
    assert.equal(s.kindOf('https://partnerkonnect.ccbp.com.ph/arssc_new/meps_ar_payment.aspx'), KIND.STATEMENT);
  });

  it('a made-up address is a setting refused when NODE_ENV=production', () => {
    assert.equal(siteFromEnv({}).isTest, false);
    assert.equal(siteFromEnv({ AR_TEST_ORIGINS: 'http://127.0.0.1:1,http://127.0.0.1:2' }).isTest, true);
    assert.throws(() => siteFromEnv({ NODE_ENV: 'production', AR_TEST_ORIGINS: 'http://127.0.0.1:1,http://127.0.0.1:2' }), /refused/);
    assert.throws(() => siteFromEnv({ AR_TEST_ORIGINS: 'http://127.0.0.1:1,http://10.0.0.1:2' }), /one host/);
  });

  it('a redirect to anywhere else is not followed, and ends as the page not as expected', async () => {
    const asked = [];
    const s = createSite('https://ar.test:1007', 'https://ar.test');
    const fakeFetch = async (url) => {
      asked.push(url);
      return new Response('', { status: 302, headers: { Location: 'https://elsewhere.example/steal' } });
    };
    const session = createSession(s, { fetch: fakeFetch });
    await assert.rejects(session.get(s.loginUrl()), ArPageError);
    assert.deepEqual(asked, ['https://ar.test:1007/login.aspx'], 'nothing was ever sent to the other address');
  });

  it('the login is posted only to the sign-in page, never in a query, never again after a redirect', async () => {
    const sent = [];
    const s = createSite('https://ar.test:1007', 'https://ar.test');
    const fakeFetch = async (url, init) => {
      sent.push({ url, method: init.method, body: init.body });
      if (init.method === 'POST') return new Response('', { status: 302, headers: { Location: '/Default' } });
      return new Response('<title>Home</title>', { status: 200 });
    };
    const session = createSession(s, { fetch: fakeFetch });
    assert.throws(() => session.postSignIn('https://ar.test/arssc_new/login.aspx', [['u', 'x']]), ArPageError);
    assert.throws(() => session.postSignIn('https://elsewhere.example/login.aspx', [['u', 'x']]), ArPageError);
    await session.postSignIn('https://ar.test:1007/login.aspx', [['txtUserID', 'U-SECRET'], ['txtPassword', 'P-SECRET']]);
    assert.equal(sent.length, 2);
    assert.equal(sent[0].method, 'POST');
    assert.equal(new URL(sent[0].url).search, '', 'no query');
    assert.match(sent[0].body, /P-SECRET/);
    assert.equal(sent[1].method, 'GET', 'the redirect after the post is a plain GET');
    assert.equal(sent[1].body, undefined, 'the login is not sent after the redirect');
    assert.equal(sent.some((r) => r.url.includes('SECRET')), false);
  });

  it('a redirect that would resend the form (307) is refused', async () => {
    const s = createSite('https://ar.test:1007', 'https://ar.test');
    let calls = 0;
    const fakeFetch = async () => { calls += 1; return new Response('', { status: 307, headers: { Location: '/login.aspx' } }); };
    await assert.rejects(createSession(s, { fetch: fakeFetch }).postSignIn('https://ar.test:1007/login.aspx', [['a', 'b']]), ArPageError);
    assert.equal(calls, 1);
  });

  it('a sign-in form whose action points elsewhere is never submitted', async () => {
    ar.reset();
    ar.configure({ formAction: 'https://elsewhere.example/login.aspx' });
    const out = await readTheAr({ site: site(), http: createSession(site()), login: login() });
    assert.equal(out.result, 'page');
    assert.equal(out.step, 'sign-in page');
    assert.equal(out.posted, false);
    assert.equal(ar.state.posts.length, 0, 'nothing was posted');
    ar.reset();
  });
});

// ── Reading ─────────────────────────────────────────────────────────────────

describe('the server reads what the phone reads', () => {
  it('runs a copy of the client\'s reader and parsers that is byte for byte the client\'s', () => {
    for (const { to, text } of expectedCopies(ROOT)) {
      assert.equal(fs.readFileSync(path.join(ROOT, to), 'utf8'), text,
        `${to} differs from its client file: run node server/src/lib/arDaily/copyClientReader.js`);
    }
    const copy = require('../src/lib/arDaily/client-copy/pageReader');
    assert.equal(copy.readPartnerKonnectPage.toString(), device.readPartnerKonnectPage.toString(), 'the same script runs in the page');
  });

  it('a reading of the made-up site equals the device path\'s reading of the same pages, value for value', async () => {
    ar.reset();
    const out = await readTheAr({ site: site(), http: createSession(site()), login: login() });
    assert.equal(out.result, 'read', JSON.stringify(out.record));
    assert.equal(out.signedOut, true);

    // The device path: the client's own reader, serialised and evaluated in the page, and
    // the client's own parsers — the way client/test/partnerkonnect-reader.test.mjs runs it.
    const deviceRead = (html, url, specs) => {
      const dom = new JSDOM(html, { url, runScripts: 'outside-only' });
      return JSON.parse(dom.window.eval(device.readerScript(specs)));
    };
    const st = device.parseStatement(deviceRead(device.statementPage(), site().statementUrl(), { statement: device.READER_SPECS.statement }));
    const off = device.parseOffsetting(deviceRead(device.offsettingSummaryPage(), site().offsettingUrl(), { offsetting: device.READER_SPECS.offsetting }));
    assert.equal(st.ok, true);
    assert.deepEqual(out.statement, st, 'the statement, value for value');
    assert.deepEqual(out.offsetting, off, 'the Offsetting Summary, value for value');
    // (The body it saves is the phone's body: client/test/ar-daily-reading.test.mjs.)
  });

  it('a page with a hidden box and hidden text reads what the page SHOWS, as in a browser', () => {
    const url = 'https://partnerkonnect.ccbp.com.ph/arssc_new/meps_ar_payment.aspx';
    const html = `<html><head><style>.h{display:none}</style></head><body><table>
      <tr><td>Doc. Date</td><td>Invoice Amount</td><td>Open Amount</td></tr>
      <tr><td>11/07/26</td>
          <td><span>31,780.50</span><span class="h">99999</span></td>
          <td><input class="h" type="text" value="1"><input type="text" value="21,780.50" disabled></td></tr>
    </table></body></html>`;
    const page = readPage(html, url, { t: ['Doc. Date', 'Invoice Amount', 'Open Amount'] });
    const row = page.tables.t.rows[0].cells;
    assert.equal(row[1].text, '31,780.50', 'text a page hides is not what the cell shows');
    assert.equal(row[2].input, '21,780.50', 'a box hidden by the page\'s own style is skipped');
    // Without the server's innerText the page would read the hidden text too.
    const bare = new JSDOM(html, { url, runScripts: 'outside-only' });
    const plain = JSON.parse(bare.window.eval(device.readerScript({ t: ['Doc. Date', 'Invoice Amount', 'Open Amount'] })));
    assert.equal(plain.tables.t.rows[0].cells[1].text, '31,780.5099999');
  });

  it('reads each row\'s locked checkbox as the phone does: locked, not locked, none', () => {
    const url = 'https://partnerkonnect.ccbp.com.ph/arssc_new/meps_ar_payment.aspx';
    const html = device.paymentPage({ asOf: '12/01/26', rows: device.SAMPLE_ROWS, totals: device.SAMPLE_TOTALS, unlocked: [0, 8] });
    const server = device.parseStatement(readPage(html, url, { statement: device.READER_SPECS.statement }));
    const dom = new JSDOM(html, { url, runScripts: 'outside-only' });
    const phone = device.parseStatement(JSON.parse(dom.window.eval(device.readerScript({ statement: device.READER_SPECS.statement }))));
    assert.equal(server.ok, true, server.reason);
    assert.deepEqual(server.rows.map((r) => r.locked), [false, true, null, true, true, true, true, true, false]);
    assert.deepEqual(server.rows, phone.rows, 'value for value, the locked state included');
  });

  it('a statement on more than one page is refused as the phone refuses it, and ">>" is never pressed', async () => {
    const url = site().statementUrl();
    const html = device.paymentPage({ asOf: '12/01/26', rows: device.SAMPLE_ROWS, totals: device.SAMPLE_TOTALS, pages: 2 });
    const st = device.parseStatement(readPage(html, url, { statement: device.READER_SPECS.statement }));
    assert.equal(st.ok, false);
    assert.equal(st.reason, 'The statement has more than one page');
  });

  it('the way in lands on a page that refuses a request without a Referer, as the real AR\'s does: the reading goes on to the statement, as the phone does', async () => {
    // The real AR answers meps_ar_acct_payable_blnk.aspx with IIS's "403 - Forbidden:
    // Access is denied." when no Referer is sent. The phone's loadUrl sends none either and
    // goes on to the statement from whatever page the link lands on, short of a server
    // error; the first real reading stopped there instead (page, step portal home, 403).
    ar.reset();
    const out = await readTheAr({ site: site(), http: createSession(site()), login: login() });
    const landing = ar.state.requests.filter((r) => r.path.toLowerCase() === '/arssc_new/meps_ar_acct_payable_blnk.aspx');
    assert.equal(landing.length, 1, 'the way in landed on the page that answers 403');
    assert.equal(landing[0].referer, false, 'no Referer was sent to it, as the phone sends none');
    assert.equal(out.result, 'read', JSON.stringify(out.record));
    assert.equal(out.statement.ok, true);
    assert.equal(out.signedOut, true);
  });

  it('a way in that lands on a server error, or outside the signed-in part, still ends the reading there', async () => {
    const answers = {
      'a server error': (url, res) => (/meps_ar_acct_payable_blnk/i.test(url)
        ? new Response('<html><head><title>Server Error</title></head><body>Runtime Error</body></html>', { status: 500, headers: { 'Content-Type': 'text/html' } })
        : res),
      'the session expired': (url, res) => (/meps_ar_acct_payable_blnk/i.test(url)
        ? new Response('', { status: 302, headers: { Location: `${ar.appOrigin}/arssc_new/SessionExpired.aspx` } })
        : res),
    };
    for (const [what, answer] of Object.entries(answers)) {
      ar.reset();
      const out = await readTheAr({
        site: site(), http: createSession(site(), { fetch: async (url, init) => answer(url, await fetch(url, init)) }), login: login(),
      });
      assert.equal(out.result, 'page', what);
      assert.equal(out.step, 'portal home', what);
      assert.equal(ar.state.requests.some((r) => r.path.toLowerCase() === '/arssc_new/meps_ar_payment.aspx'), false, `${what}: no statement asked for`);
      assert.equal(out.signedOut, true, `${what}: signed out after the sign-in`);
    }
    ar.reset();
  });

  it('nothing is ever posted to the statement\'s part of the site; the only post is the sign-in', async () => {
    ar.reset();
    await readTheAr({ site: site(), http: createSession(site()), login: login() });
    const appPort = Number(new URL(ar.appOrigin).port);
    assert.equal(ar.state.posts.filter((p) => p.port === appPort).length, 0);
    assert.deepEqual(ar.state.posts.map((p) => p.path), ['/login.aspx']);
    assert.equal(ar.state.requests.filter((r) => r.method !== 'GET' && r.method !== 'POST').length, 0);
  });

  it('signs out after a failure that follows a sign-in', async () => {
    ar.reset();
    ar.configure({ statement: 'changed-header' });
    const out = await readTheAr({ site: site(), http: createSession(site()), login: login() });
    assert.equal(out.result, 'page');
    assert.equal(out.step, 'reading');
    assert.equal(out.signedOut, true);
    assert.equal(ar.state.signOuts, 1);
    assert.equal(ar.state.sessions.size, 0, 'no session left open on the AR');
    ar.reset();
  });

  it('a page whose only sign-out is a postback link: nothing is posted, and the cookies are dropped', async () => {
    ar.reset();
    ar.configure({ signOut: 'postback' });
    const session = createSession(site());
    const out = await readTheAr({ site: site(), http: session, login: login() });
    assert.equal(out.result, 'read');
    assert.equal(out.signedOut, false, 'no plain sign-out link to follow');
    assert.deepEqual(ar.state.posts.map((p) => p.path), ['/login.aspx'], 'the sign-in is the only post');
    assert.equal(ar.state.signOuts, 0);
    assert.equal(session.hasCookies(), false, 'the session\'s cookies are dropped');
    ar.reset();
  });
});

// ── A connection that fails at the sign-in post ─────────────────────────────

describe('a connection that fails at the sign-in post', () => {
  for (const [what, error] of Object.entries(NEVER_CONNECTED)) {
    it(`never connected (${what}): the login never left, so it was not posted`, async () => {
      ar.reset();
      const out = await readTheAr({ site: site(), http: createSession(site(), { fetch: postFails(error) }), login: login() });
      assert.equal(out.result, 'no_connection');
      assert.equal(out.step, 'sign-in');
      assert.equal(out.posted, false);
      assert.equal(ar.state.posts.length, 0);
    });
  }

  for (const [what, error] of Object.entries(MAYBE_SENT)) {
    it(`may have been sent (${what}): counted as posted`, async () => {
      ar.reset();
      const out = await readTheAr({ site: site(), http: createSession(site(), { fetch: postFails(error) }), login: login() });
      assert.equal(out.result, 'no_connection');
      assert.equal(out.posted, true);
    });
  }

  it('the job is told just before the sign-in leaves; when telling it fails, nothing is posted', async () => {
    ar.reset();
    const seen = [];
    const out = await readTheAr({
      site: site(), http: createSession(site()), login: login(),
      beforePost: async () => { seen.push(ar.state.posts.length); },
    });
    assert.equal(out.result, 'read');
    assert.deepEqual(seen, [0], 'once, with nothing posted yet');

    ar.reset();
    const failed = await readTheAr({
      site: site(), http: createSession(site()), login: login(),
      beforePost: async () => { throw new Error('the database is not answering'); },
    });
    assert.equal(failed.posted, false);
    assert.equal(ar.state.posts.length, 0, 'the login never left');
  });

  it('a connection never made for the redirect after the post: the post had already gone', async () => {
    ar.reset();
    let postedYet = false;
    const fakeFetch = async (url, init) => {
      if (init.method === 'POST') { postedYet = true; return fetch(url, init); }
      if (postedYet) throw NEVER_CONNECTED['connection refused'];
      return fetch(url, init);
    };
    const out = await readTheAr({ site: site(), http: createSession(site(), { fetch: fakeFetch }), login: login() });
    assert.equal(ar.state.signIns.length, 1, 'the sign-in reached the AR');
    assert.equal(out.result, 'no_connection');
    assert.equal(out.posted, true);
  });
});

// ── When it runs ────────────────────────────────────────────────────────────

describe('when it runs: Manila weekdays, between 16:00 and 18:00', () => {
  const salt = 'test-salt';
  const A_MONDAY = '2027-01-04'; // a Monday on the calendar
  it('15:59 no; inside the window from the day\'s minute; 18:00 no; Saturday no', () => {
    const due = schedule.dueAt(A_MONDAY, salt);
    assert.equal(schedule.dueDay(at(A_MONDAY, '15:59'), salt), null);
    assert.equal(schedule.dueDay(new Date(due.getTime() - 60_000), salt), null);
    assert.equal(schedule.dueDay(due, salt), A_MONDAY);
    assert.equal(schedule.dueDay(at(A_MONDAY, '17:59'), salt), A_MONDAY);
    assert.equal(schedule.dueDay(at(A_MONDAY, '18:00'), salt), null);
    assert.equal(schedule.dueDay(at('2027-01-09', '17:59'), salt), null, 'Saturday');
    assert.equal(schedule.dueDay(at('2027-01-10', '17:59'), salt), null, 'Sunday');
    const m = schedule.manilaParts(due).minute;
    assert.ok(m >= 16 * 60 && m < 18 * 60);
  });

  it('the Manila day, not the UTC day: 08:30 UTC Monday is 16:30 Manila Monday; 16:30 UTC is Tuesday 00:30', () => {
    assert.equal(schedule.manilaParts(new Date('2027-01-04T08:30:00Z')).day, A_MONDAY);
    assert.equal(schedule.manilaParts(new Date('2027-01-04T16:30:00Z')).day, '2027-01-05');
    assert.equal(schedule.dueDay(new Date('2027-01-04T09:59:00Z'), salt), A_MONDAY, '17:59 Manila');
    assert.equal(schedule.dueDay(new Date('2027-01-04T16:30:00Z'), salt), null, 'Tuesday 00:30 Manila');
    // Friday 23:30 UTC is Saturday in Manila.
    assert.equal(schedule.dueDay(new Date('2027-01-08T09:30:00Z'), salt), '2027-01-08');
    assert.equal(schedule.dueDay(new Date('2027-01-08T23:30:00Z'), salt), null);
  });

  it('not the same minute every day', () => {
    const minutes = new Set(['2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07', '2027-01-08']
      .map((d) => schedule.chosenMinute(d, salt)));
    assert.ok(minutes.size > 1);
  });
});

// ── The job, against a database ─────────────────────────────────────────────

describe('the daily reading job', () => {
  before(async () => {
    await db.query(MIGRATION); // a second run changes nothing
    await db.query(MIGRATION_074); // 061 re-run above takes 074's result back out; this restores it
    await db.query(MIGRATION_074);
    await db.query(MIGRATION_076); // and 076's 'read_now', which 061 takes back out the same way
  });
  beforeEach(async () => {
    ar.reset();
    await clearDaily();
  });
  after(clearDaily);

  it('a save reads at once, counts as the day\'s sign-in, and the reading is saved as read by the server', async () => {
    const { out } = await saveAndWait();
    assert.equal(out.result, 'read');
    assert.equal(ar.state.signIns.length, 1);
    const [a] = await attempts();
    assert.equal(a.started_by, 'save');
    assert.equal(a.day, MONDAY);
    assert.equal(a.claims_day, true);
    assert.equal(a.result, 'read');
    assert.equal(a.signed_out, true);
    const { rows: [r] } = await db.query('SELECT read_by, read_by_server, outcome, document_count FROM partnerkonnect_readings WHERE id = $1', [a.reading_id]);
    assert.deepEqual(r, { read_by: null, read_by_server: true, outcome: 'read', document_count: 9 });

    // The same day's window: no second sign-in.
    assert.equal(await job.tick(db, { env: ENV, now: at(MONDAY, '17:59') }), null);
    assert.equal(ar.state.signIns.length, 1);
    // The next weekday: it runs.
    const next = await job.tick(db, { env: ENV, now: at(TUESDAY, '17:59') });
    assert.equal(next.result, 'read');
    assert.equal(ar.state.signIns.length, 2);
  });

  it('two ticks at once make one sign-in; a restart inside the window makes none after the day is claimed', async () => {
    await job.saveLogin(db, { user: TEST_USER, password: TEST_PASSWORD, userId: null, env: ENV, now: at(FRIDAY, '10:00') })
      .then((s) => s.done);
    ar.reset();
    const now = at(MONDAY, '17:59');
    const [x, y] = await Promise.all([job.tick(db, { env: ENV, now }), job.tick(db, { env: ENV, now })]);
    assert.equal([x, y].filter(Boolean).length, 1);
    assert.equal(ar.state.signIns.length, 1);
    assert.equal(await job.tick(db, { env: ENV, now: at(MONDAY, '17:59') }), null, 'the restarted server finds the day claimed');
    assert.equal(ar.state.signIns.length, 1);
  });

  it('a refused login stops the job and is forgotten; no later day signs in', async () => {
    const { out } = await saveAndWait({ password: 'not-the-password' });
    assert.equal(out.result, 'refused');
    const row = await loginRow();
    assert.equal(row.sealed, null, 'forgotten');
    assert.equal(row.stop_reason, 'refused');
    const status = await job.dailyStatus(db, { env: ENV });
    assert.equal(status.login, null);
    assert.equal(status.stopped, 'refused');
    assert.equal(status.failure.kind, 'refused');
    assert.equal(await job.tick(db, { env: ENV, now: at(TUESDAY, '17:59') }), null);
    assert.equal(ar.state.signIns.length, 1, 'never tried again by itself');
  });

  it('an unclear answer after the post stops the job; no answer after the post stops it too', async () => {
    ar.configure({ signInAnswer: 'unclear' });
    let { out } = await saveAndWait();
    assert.equal(out.result, 'unclear');
    assert.equal((await loginRow()).stop_reason, 'unclear');
    assert.ok((await loginRow()).sealed, 'kept, but stopped');
    let status = await job.dailyStatus(db, { env: ENV });
    assert.equal(status.stopped, 'unclear', 'the answer says it has stopped');
    assert.ok(status.login);
    assert.equal(await job.tick(db, { env: ENV, now: at(TUESDAY, '17:59') }), null);

    await clearDaily();
    ar.reset();
    ar.configure({ signInAnswer: 'drop' });
    ({ out } = await saveAndWait());
    assert.equal(out.result, 'no_connection');
    assert.equal((await loginRow()).stop_reason, 'no_answer');
    status = await job.dailyStatus(db, { env: ENV });
    assert.equal(status.stopped, 'no_answer', 'not a plain "no connection": it has stopped');
    assert.deepEqual(status.failure, { day: MONDAY, kind: 'no_connection' });
    assert.equal(await job.tick(db, { env: ENV, now: at(TUESDAY, '17:59') }), null);
    assert.equal(ar.state.signIns.length, 1);
  });

  it('a sign-in post whose connection was never made does NOT stop the job: the next weekday tries once', async () => {
    const { done } = await job.saveLogin(db, {
      user: TEST_USER, password: TEST_PASSWORD, userId: null, env: ENV, now: at(MONDAY, '10:00'),
      fetch: postFails(NEVER_CONNECTED['connection refused']),
    });
    const out = await done;
    assert.equal(out.result, 'no_connection');
    assert.equal(ar.state.signIns.length, 0);
    const row = await loginRow();
    assert.equal(row.stop_reason, null);
    assert.ok(row.sealed);
    const [a] = await attempts();
    assert.equal(a.step, 'sign-in');
    const status = await job.dailyStatus(db, { env: ENV });
    assert.equal(status.stopped, null);
    assert.deepEqual(status.failure, { day: MONDAY, kind: 'no_connection' });
    assert.equal((await job.tick(db, { env: ENV, now: at(TUESDAY, '17:59') })).result, 'read');
    assert.equal(ar.state.signIns.length, 1);
  });

  it('a redirect elsewhere after the post is unclear and stops the job, and is not followed', async () => {
    ar.configure({ signInAnswer: 'elsewhere' });
    const { out } = await saveAndWait();
    assert.equal(out.result, 'unclear');
    assert.equal(ar.state.requests.some((r) => r.path === '/landing'), false);
    // An answer that redirects out of the AR after the post cannot be told from a refusal.
    assert.equal((await loginRow()).stop_reason, 'unclear');
  });

  it('no connection and a changed sign-in page do NOT stop the job: the next weekday tries once', async () => {
    const env = { ...ENV, AR_TEST_ORIGINS: 'http://127.0.0.1:9,http://127.0.0.1:10' }; // nothing listens there
    let { out } = await saveAndWait({}, { env });
    assert.equal(out.result, 'no_connection');
    assert.equal((await loginRow()).stop_reason, null);
    const [a] = await attempts();
    assert.equal(a.step, 'sign-in page');

    ar.configure({ signInPage: 'changed' });
    out = await job.tick(db, { env: ENV, now: at(TUESDAY, '17:59') });
    assert.equal(out.result, 'page');
    assert.equal(ar.state.posts.length, 0, 'nothing posted to a sign-in page the app does not know');
    assert.equal((await loginRow()).stop_reason, null);
    const b = (await attempts()).at(-1);
    assert.equal(b.step, 'sign-in page');
    assert.equal(b.last_path, '/login.aspx');
    assert.equal(b.page_title, 'Partner KOnnect');
    assert.deepEqual(b.form_fields, [], 'the names of the form fields seen: none on that page');

    ar.reset();
    out = await job.tick(db, { env: ENV, now: at(WEDNESDAY, '17:59') });
    assert.equal(out.result, 'read');
  });

  it('a restart after the sign-in was posted: the cut-off attempt is no answer, and the job stops', async () => {
    let stepAtPost;
    let reached;
    const postReached = new Promise((r) => { reached = r; });
    // The server stops as the sign-in leaves: no answer ever comes back to this attempt.
    const stopsAtPost = async (url, init) => {
      if (init.method !== 'POST') return fetch(url, init);
      stepAtPost = (await attempts()).at(-1).step;
      reached();
      return new Promise(() => {});
    };
    await job.saveLogin(db, {
      user: TEST_USER, password: TEST_PASSWORD, userId: null, env: ENV, now: at(MONDAY, '10:00'), fetch: stopsAtPost,
    });
    await postReached;
    assert.equal(stepAtPost, 'sign-in', 'recorded before the sign-in was sent');

    // Back up the next weekday, inside the window.
    assert.equal(await job.tick(db, { env: ENV, now: at(TUESDAY, '17:59') }), null);
    assert.deepEqual((await attempts()).map((a) => [a.day, a.result]), [[MONDAY, 'no_connection']], 'no new day claimed');
    assert.equal((await loginRow()).stop_reason, 'no_answer');
    const status = await job.dailyStatus(db, { env: ENV });
    assert.equal(status.stopped, 'no_answer');
    assert.deepEqual(status.failure, { day: MONDAY, kind: 'no_connection' });
    assert.equal(ar.state.signIns.length, 0, 'never signed in again by itself');
  });

  // The database the job saves into, except that what `fails` names fails as a database
  // error does: no status, a SQLSTATE code.
  const dbFailing = (fails) => {
    const dbError = () => Object.assign(new Error('deadlock detected'), { code: '40P01' });
    const wrap = (runner) => async (text, params) => {
      if (fails(typeof text === 'string' ? text : text?.text || '')) throw dbError();
      return runner(text, params);
    };
    return {
      query: wrap((t, p) => db.query(t, p)),
      connect: async () => {
        const client = await db.connect();
        const real = client.query.bind(client);
        return { query: wrap(real), release: (...a) => client.release(...a) };
      },
    };
  };

  it('a database error saving the statement after a clear sign-in finishes the attempt as not saved; the job goes on', async () => {
    const pool = dbFailing((sql) => /INSERT INTO partnerkonnect_readings/.test(sql));
    const { done } = await job.saveLogin(pool, {
      user: TEST_USER, password: TEST_PASSWORD, userId: null, env: ENV, now: at(MONDAY, '10:00'),
    });
    const out = await done;
    assert.equal(out.result, 'not_saved');
    assert.equal(ar.state.signIns.length, 1);
    const [a] = await attempts();
    assert.equal(a.result, 'not_saved', 'finished, never left running');
    assert.equal(a.reading_id, null);
    assert.equal((await loginRow()).stop_reason, null, 'the AR answered: the login is not in doubt');
    const status = await job.dailyStatus(db, { env: ENV });
    assert.equal(status.stopped, null);
    assert.deepEqual(status.failure, { day: MONDAY, kind: 'not_saved' });
    // The next weekday reads as usual.
    const next = await job.tick(db, { env: ENV, now: at(TUESDAY, '17:59') });
    assert.equal(next.result, 'read');
    assert.equal((await loginRow()).stop_reason, null);
  });

  it('an attempt cut off after a clear sign-in (even recording it failed) is not saved, never no answer', async () => {
    // The save fails and so does writing the attempt's end: the attempt stays unfinished.
    const pool = dbFailing((sql) => /INSERT INTO partnerkonnect_readings|SET finished_at = NOW\(\), result = \$2/.test(sql));
    const { done } = await job.saveLogin(pool, {
      user: TEST_USER, password: TEST_PASSWORD, userId: null, env: ENV, now: at(MONDAY, '10:00'),
    });
    await done;
    const [stuck] = await attempts();
    assert.equal(stuck.result, null);
    assert.equal(stuck.step, 'reading', 'moved past the sign-in once the AR answered');

    const next = await job.tick(db, { env: ENV, now: at(TUESDAY, '17:59') });
    assert.equal(next.result, 'read', 'the next weekday reads');
    assert.deepEqual((await attempts()).map((x) => [x.day, x.result]), [[MONDAY, 'not_saved'], [TUESDAY, 'read']]);
    assert.equal((await loginRow()).stop_reason, null);
  });

  it('a restart before the sign-in was posted: the cut-off attempt did not run, and the next weekday reads', async () => {
    let reached;
    const firstPageAsked = new Promise((r) => { reached = r; });
    const stopsAtFirstPage = async () => { reached(); return new Promise(() => {}); };
    await job.saveLogin(db, {
      user: TEST_USER, password: TEST_PASSWORD, userId: null, env: ENV, now: at(MONDAY, '10:00'), fetch: stopsAtFirstPage,
    });
    await firstPageAsked;

    const out = await job.tick(db, { env: ENV, now: at(TUESDAY, '17:59') });
    assert.equal(out.result, 'read');
    assert.deepEqual((await attempts()).map((a) => [a.day, a.result]), [[MONDAY, 'did_not_run'], [TUESDAY, 'read']]);
    assert.equal((await loginRow()).stop_reason, null);
    assert.equal(ar.state.signIns.length, 1);
  });

  it('a reading cut off and then removed is still settled: never "reading" for good, and a login can be saved again', async () => {
    let reached;
    const firstPageAsked = new Promise((r) => { reached = r; });
    const stopsAtFirstPage = async () => { reached(); return new Promise(() => {}); };
    await job.saveLogin(db, {
      user: TEST_USER, password: TEST_PASSWORD, userId: null, env: ENV, now: at(MONDAY, '10:00'), fetch: stopsAtFirstPage,
    });
    await firstPageAsked;
    await job.removeLogin(db);

    assert.equal(await job.tick(db, { env: ENV, now: at(TUESDAY, '17:59') }), null);
    const status = await job.dailyStatus(db, { env: ENV });
    assert.equal(status.latest.running, false);
    assert.equal(status.latest.result, 'did_not_run');
    const { out } = await saveAndWait({}, { now: at(WEDNESDAY, '10:00') });
    assert.equal(out.result, 'read');
  });

  it('a refused AR address setting: a save is refused, and nothing is claimed', async () => {
    const env = { ...ENV, NODE_ENV: 'production' };
    assert.equal(job.settings(env).available, false);
    await assert.rejects(
      job.saveLogin(db, { user: TEST_USER, password: TEST_PASSWORD, userId: null, env, now: at(MONDAY, '10:00') }),
      { status: 409, code: 'not_available' },
    );
    assert.deepEqual(await attempts(), []);
    assert.equal((await job.dailyStatus(db, { env })).available, false);
  });

  it('records for a failed step the field names, never their values, and never a query', async () => {
    ar.configure({ statement: 'changed-header' });
    await saveAndWait();
    const [a] = await attempts();
    assert.equal(a.result, 'page');
    assert.equal(a.step, 'reading');
    assert.equal(a.last_path, '/arssc_new/meps_ar_payment.aspx');
    assert.ok(a.form_fields.includes('ctl00$cph_body$btn_Process'));
    const text = JSON.stringify(await attempts());
    assert.equal(text.includes('?'), false);
    assert.equal(text.includes('31,780.50'), false, 'no figure of the statement');
    assert.equal(text.includes(TEST_PASSWORD), false);
    assert.equal(text.includes(TEST_USER), false);
  });

  it('a weekday whose window passed with no attempt is recorded as "did not run", the latest such day only', async () => {
    await saveAndWait({}, { now: at(FRIDAY, '10:00') }); // a Friday, read at once
    ar.reset();
    // Wednesday 09:00: Monday and Tuesday both went by with no attempt.
    assert.equal(await job.tick(db, { env: ENV, now: at(WEDNESDAY, '09:00') }), null);
    const list = await attempts();
    assert.deepEqual(list.map((a) => [a.day, a.result]), [[FRIDAY, 'read'], [TUESDAY, 'did_not_run']]);
    assert.equal(ar.state.signIns.length, 0, 'recording it signs in nowhere');
    const status = await job.dailyStatus(db, { env: ENV });
    assert.deepEqual(status.failure, { day: TUESDAY, kind: 'did_not_run' });
    // A later reading by the server takes the line away.
    await job.tick(db, { env: ENV, now: at(WEDNESDAY, '17:59') });
    assert.equal((await job.dailyStatus(db, { env: ENV })).failure, null);
  });

  it('several weekdays failed: the line names the latest day and its kind only', async () => {
    const env = { ...ENV, AR_TEST_ORIGINS: 'http://127.0.0.1:9,http://127.0.0.1:10' };
    await saveAndWait({}, { env, now: at(FRIDAY, '10:00') }); // Friday: no connection
    await job.tick(db, { env, now: at(MONDAY, '17:59') });
    await job.tick(db, { env, now: at(TUESDAY, '17:59') });
    const status = await job.dailyStatus(db, { env });
    assert.deepEqual(status.failure, { day: TUESDAY, kind: 'no_connection' });
  });

  it('a changed secret stops the job and asks for the login again; no secret: nothing is stored or run', async () => {
    await saveAndWait();
    ar.reset();
    const env = { ...ENV, AR_LOGIN_SECRET: OTHER_SECRET };
    const out = await job.tick(db, { env, now: at(TUESDAY, '17:59') });
    assert.equal(out.result, 'login_unreadable');
    assert.equal(ar.state.signIns.length, 0);
    assert.equal((await loginRow()).stop_reason, 'unreadable');
    assert.equal((await loginRow()).sealed, null, 'a login that can no longer be read is forgotten');
    const status = await job.dailyStatus(db, { env });
    assert.equal(status.stopped, 'unreadable');
    assert.equal(status.login, null, 'so Settings asks for it again');
    assert.equal(status.failure.kind, 'login_unreadable');

    const none = { AR_TEST_ORIGINS: ENV.AR_TEST_ORIGINS };
    await assert.rejects(job.saveLogin(db, { user: 'X', password: 'Y', userId: null, env: none }), { status: 409, code: 'not_available' });
    assert.equal(await job.tick(db, { env: none, now: at(WEDNESDAY, '17:59') }), null);
    assert.deepEqual(await job.dailyStatus(db, { env: none }), {
      available: false, reason: 'no_secret', login: null, stopped: null, latest: null, failure: null,
    });
  });

  it('a login saved again after a removal waits for the removed one\'s reading, and is never stopped or forgotten by it', async () => {
    ar.configure({ signInDelayMs: 1500 });
    const first = await job.saveLogin(db, { user: TEST_USER, password: 'not-the-password', userId: null, env: ENV, now: at(MONDAY, '10:00') });
    for (let i = 0; i < 100 && ar.state.signIns.length < 1; i += 1) await new Promise((r) => setTimeout(r, 20));
    assert.equal(ar.state.signIns.length, 1, 'the first reading is waiting on its sign-in');
    const before = (await loginRow()).generation;
    await job.removeLogin(db);
    // One reading at a time: saved while the removed login's reading is still signing in,
    // the new login is refused and nothing changes; no second sign-in is made.
    await assert.rejects(
      job.saveLogin(db, { user: TEST_USER, password: TEST_PASSWORD, userId: null, env: ENV, now: at(MONDAY, '10:01') }),
      { status: 409, code: 'reading_running', message: 'A reading is running.' },
    );
    assert.equal(await loginRow(), undefined, 'the refused save kept nothing');
    assert.equal((await first.done).result, 'refused');
    const second = await job.saveLogin(db, { user: TEST_USER, password: TEST_PASSWORD, userId: null, env: ENV, now: at(MONDAY, '10:02') });
    assert.ok((await loginRow()).generation > before, 'a new generation, above the removed one');
    assert.equal((await second.done).result, 'read');
    assert.equal(ar.state.signIns.length, 2, 'one sign-in each, never two at once');
    const row = await loginRow();
    assert.equal(row.stop_reason, null, 'the removed login\'s refusal did not stop the new one');
    assert.ok(row.sealed, 'nor forget it');
  });

  it('a phone\'s reading does not stand in for the server\'s: the day still runs', async () => {
    await saveAndWait({}, { now: at(FRIDAY, '10:00') });
    ar.reset();
    // A person reads the AR with the one tap on Monday afternoon: nothing in the job moves.
    const out = await job.tick(db, { env: ENV, now: at(MONDAY, '17:59') });
    assert.equal(out.result, 'read');
  });
});

// ── The routes: the login goes in and never comes back ──────────────────────

describe('the daily reading routes', () => {
  let server;
  let base;
  let token;
  const saved = {};
  let typedUser;

  before(async () => {
    typedUser = TEST_USER;
    for (const k of ['AR_LOGIN_SECRET', 'AR_TEST_ORIGINS']) saved[k] = process.env[k];
    process.env.AR_LOGIN_SECRET = SECRET;
    process.env.AR_TEST_ORIGINS = ENV.AR_TEST_ORIGINS;
    const { rows: [u] } = await db.query(`SELECT id, email, full_name, role FROM users WHERE email = 'josie@leyblestore.com'`);
    token = jwt.sign({ id: u.id, email: u.email, role: u.role, full_name: u.full_name }, process.env.JWT_SECRET);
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
    await clearDaily();
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  const call = (p, options = {}) => fetch(`${base}${p}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(options.headers || {}) },
  });
  async function untilDone() {
    for (let i = 0; i < 100; i += 1) {
      const s = await (await call('/daily')).json();
      if (s.latest && !s.latest.running) return s;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('the reading never finished');
  }

  // Everything the server wrote while the callback ran: console and process output.
  async function captured(fn) {
    const lines = [];
    const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info };
    const origOut = process.stdout.write.bind(process.stdout);
    const origErr = process.stderr.write.bind(process.stderr);
    const keep = (...a) => { lines.push(a.map((x) => (x instanceof Error ? `${x.stack} ${JSON.stringify(x)}` : typeof x === 'string' ? x : JSON.stringify(x))).join(' ')); };
    Object.assign(console, { log: keep, error: keep, warn: keep, info: keep });
    process.stdout.write = (c, ...r) => { lines.push(String(c)); return origOut(c, ...r); };
    process.stderr.write = (c, ...r) => { lines.push(String(c)); return origErr(c, ...r); };
    try {
      return { value: await fn(), text: () => lines.join('\n') };
    } finally {
      Object.assign(console, orig);
      process.stdout.write = origOut;
      process.stderr.write = origErr;
    }
  }

  it('save, read at once, show only that a login is saved — no answer, log, row or error carries what was typed', async () => {
    const answers = [];
    const { text } = await captured(async () => {
      let res = await call('/daily/login', { method: 'PUT', body: JSON.stringify({ user: typedUser, password: TEST_PASSWORD }) });
      assert.equal(res.status, 202);
      answers.push(await res.text());
      const done = await untilDone();
      answers.push(JSON.stringify(done));
      assert.equal(done.latest.result, 'read');
      assert.equal(done.latest.started_by, 'save');
      assert.equal(done.login.saved_by_name, 'Josie');
      assert.ok(done.login.saved_at);
      assert.deepEqual(Object.keys(done.login).sort(), ['saved_at', 'saved_by_name']);
      // The AR sheet's check rests on it.
      const check = await (await call('/check')).json();
      assert.equal(check.statement.reading_id, (await attempts()).at(-1).reading_id);

      // A refused one, an empty one, a malformed body, and a removal.
      res = await call('/daily/login', { method: 'PUT', body: JSON.stringify({ user: typedUser, password: 'Wrong-Pass-55' }) });
      answers.push(await res.text());
      answers.push(JSON.stringify(await untilDone()));
      res = await call('/daily/login', { method: 'PUT', body: JSON.stringify({ user: typedUser }) });
      assert.equal(res.status, 400);
      answers.push(await res.text());
      res = await call('/daily/login', { method: 'PUT', body: `{"user":"${typedUser}","password":"${TEST_PASSWORD}"` });
      assert.equal(res.status, 400);
      answers.push(await res.text());
      res = await call('/daily/login', { method: 'DELETE' });
      assert.equal(res.status, 200);
      const removed = await res.json();
      answers.push(JSON.stringify(removed));
      assert.equal(removed.login, null);
      assert.equal(removed.failure, null, 'removing the login takes the line away');
    });
    const everything = [answers.join('\n'), text()].join('\n');
    for (const typed of [typedUser, TEST_PASSWORD, 'Wrong-Pass-55']) {
      assert.equal(everything.includes(typed), false, `"${typed.slice(0, 3)}…" appeared in an answer or the log`);
    }
    const { rows } = await db.query(
      `SELECT (SELECT COALESCE(json_agg(a), '[]') FROM ar_daily_attempts a)::text AS attempts,
              (SELECT COALESCE(json_agg(l), '[]') FROM ar_daily_login l)::text AS login,
              (SELECT COALESCE(json_agg(x), '[]') FROM activity_logs x WHERE x.created_at > NOW() - INTERVAL '5 minutes')::text AS audit,
              (SELECT COALESCE(json_agg(r), '[]') FROM partnerkonnect_readings r WHERE r.read_by_server)::text AS readings`
    );
    const stored = Object.values(rows[0]).join('\n');
    for (const typed of [typedUser, TEST_PASSWORD, 'Wrong-Pass-55']) {
      assert.equal(stored.includes(typed), false, 'nothing stored carries what was typed');
    }
  });

  it('a refused login is said, and forgotten', async () => {
    await call('/daily/login', { method: 'PUT', body: JSON.stringify({ user: typedUser, password: 'Wrong-Pass-55' }) });
    const s = await untilDone();
    assert.equal(s.latest.result, 'refused');
    assert.equal(s.login, null);
    assert.equal(s.stopped, 'refused');
  });

  it('without AR_LOGIN_SECRET the daily reading is not available and nothing is stored', async () => {
    delete process.env.AR_LOGIN_SECRET;
    try {
      const s = await (await call('/daily')).json();
      assert.equal(s.available, false);
      assert.equal(s.reason, 'no_secret');
      const res = await call('/daily/login', { method: 'PUT', body: JSON.stringify({ user: typedUser, password: TEST_PASSWORD }) });
      assert.equal(res.status, 409);
      assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM ar_daily_login')).rows[0].n, 0);
    } finally {
      process.env.AR_LOGIN_SECRET = SECRET;
    }
  });

  it('the readings route a phone uses is unchanged, and still files a reading under its account', async () => {
    const res = await call('/readings', { method: 'POST', body: JSON.stringify({ read_at: '2027-01-04T08:00:00Z', outcome: 'failed', failure_reason: 'test' }) });
    assert.equal(res.status, 201);
    const { reading } = await res.json();
    assert.equal(reading.read_by_server, false);
    assert.equal(reading.read_by_name, 'Josie');
    await db.query('DELETE FROM partnerkonnect_readings WHERE id = $1', [reading.id]);
  });
});
