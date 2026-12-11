// A made-up PartnerKonnect, for the on-device PartnerKonnect test only. It serves the
// pages of client/test/fixtures/partnerKonnectPages.mjs the way the real site is laid
// out: the sign-in page on one port, the signed-in pages under /arssc_new/ on another,
// one host, a session cookie, and SessionExpired.aspx for a signed-out visit. Every
// login, customer, document number and amount here is invented.
//
// The debug APK reaches it at http://10.0.2.2:<port> when built with
//   PK_TEST_LOGIN_ORIGIN=http://10.0.2.2:18007 PK_TEST_APP_ORIGIN=http://10.0.2.2:18443
// (a release build never knows any address but the real one — PortalSite.java).
//
//   node fixtures/partnerkonnect-site.mjs            listens on 18007 and 18443
//
// Test controls, on the signed-in port: GET /__test/state (what the site saw: sign-ins,
// and whether each page request carried a session), POST /__test/config
// { password, statement: 'normal' | 'changed-header' }.
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import {
  loginPage, sessionExpiredPage, homePage, paymentPage, offsettingPage,
  SAMPLE_ROWS, SAMPLE_TOTALS, SAMPLE_OFFSETS,
} from '../../../client/test/fixtures/partnerKonnectPages.mjs';
import { TEST_USER, TEST_PASSWORD } from './partnerkonnect-login.mjs';

const LOGIN_PORT = Number(process.env.PK_LOGIN_PORT || 18007);
const APP_PORT = Number(process.env.PK_APP_PORT || 18443);
const HOST = process.env.PK_PUBLIC_HOST || '10.0.2.2';

const state = {
  password: TEST_PASSWORD,
  statement: 'normal',
  sessions: new Set(),
  signIns: [],      // { ok, at }
  requests: [],     // { path, method, session: 'none' | 'valid' | 'stale' }
};

function sessionOf(req) {
  const m = /(?:^|;\s*)ASP\.NET_SessionId=([^;]+)/.exec(req.headers.cookie || '');
  if (!m) return { id: null, kind: 'none' };
  return { id: m[1], kind: state.sessions.has(m[1]) ? 'valid' : 'stale' };
}

function send(res, status, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 100000) req.destroy(); });
    req.on('end', () => resolve(data));
  });
}

const loginServer = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const session = sessionOf(req);
  state.requests.push({ port: LOGIN_PORT, path: url.pathname, method: req.method, session: session.kind });
  if (url.pathname.toLowerCase() !== '/login.aspx') return send(res, 404, 'Not found');
  if (req.method === 'POST') {
    const form = new URLSearchParams(await readBody(req));
    const ok = form.get('txtUserID') === TEST_USER && form.get('txtPassword') === state.password;
    state.signIns.push({ ok, at: new Date().toISOString() });
    if (!ok) return send(res, 200, loginPage({ message: 'Invalid User ID or Password.' }));
    const id = randomBytes(12).toString('hex');
    state.sessions.add(id);
    return send(res, 302, '', {
      'Set-Cookie': `ASP.NET_SessionId=${id}; path=/; HttpOnly`,
      Location: `http://${HOST}:${APP_PORT}/arssc_new/home.aspx`,
    });
  }
  return send(res, 200, loginPage());
});

const appServer = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname.toLowerCase();
  if (p === '/__test/state') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ signIns: state.signIns, requests: state.requests, statement: state.statement }));
  }
  if (p === '/__test/config' && req.method === 'POST') {
    const body = JSON.parse((await readBody(req)) || '{}');
    if (body.password) state.password = body.password;
    if (body.statement) state.statement = body.statement;
    if (body.reset) { state.signIns = []; state.requests = []; }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end('{"ok":true}');
  }
  const session = sessionOf(req);
  state.requests.push({ port: APP_PORT, path: url.pathname, method: req.method, session: session.kind });
  if (p === '/arssc_new/sessionexpired.aspx') return send(res, 200, sessionExpiredPage());
  if (!p.startsWith('/arssc_new/')) return send(res, 404, 'Not found');
  if (session.kind !== 'valid') return send(res, 302, '', { Location: `http://${HOST}:${APP_PORT}/arssc_new/SessionExpired.aspx` });
  if (p === '/arssc_new/home.aspx') return send(res, 200, homePage());
  if (p === '/arssc_new/meps_ar_payment.aspx') {
    const headers = state.statement === 'changed-header'
      ? ['Doc. Date', 'Document No.', 'Reference No.', 'Assignment No.', 'Due Date',
        'Invoice Amount', 'Amount Paid', 'Offsetting Amount', 'Balance', 'Payment Amount']
      : undefined;
    return send(res, 200, paymentPage({ asOf: '12/01/26', rows: SAMPLE_ROWS, totals: SAMPLE_TOTALS, headers }));
  }
  if (p === '/arssc_new/meps_ar_offsetting_summ.aspx') return send(res, 200, offsettingPage({ records: SAMPLE_OFFSETS }));
  return send(res, 404, 'Not found');
});

loginServer.listen(LOGIN_PORT, '0.0.0.0');
appServer.listen(APP_PORT, '0.0.0.0', () => {
  process.stdout.write(`made-up PartnerKonnect: sign-in :${LOGIN_PORT}, pages :${APP_PORT}\n`);
});
