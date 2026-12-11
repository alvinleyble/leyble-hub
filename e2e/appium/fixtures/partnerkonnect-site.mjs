// A made-up PartnerKonnect, for the on-device PartnerKonnect test only. It serves the
// pages of client/test/fixtures/partnerKonnectPages.mjs the way the real site is laid
// out: the sign-in page on one port, the signed-in pages under /arssc_new/ on another,
// one host, a session cookie, and SessionExpired.aspx for a signed-out visit. As on the
// real site, a sign-in lands on the portal home on the sign-in port (/Default), and the
// pages under /arssc_new/ open only after its "View Invoices & Make Payments" link
// (/arssc_new/Default.aspx?t=…) has been loaded: straight from the home, the statement
// answers with SessionExpired.aspx. Every login, customer, document number and amount
// here is invented.
//
// Its statement is the sample one and one more ordinary bill, 0819000104, with the same
// day and amount as the line an offset left under 0819000099: the on-device test enters
// an SIV for it under another Delivery No.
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
  loginPage, sessionExpiredPage, homePage, portalHomePage, paymentPage, offsettingPage,
  SAMPLE_ROWS, SAMPLE_TOTALS, SAMPLE_OFFSETS,
} from '../../../client/test/fixtures/partnerKonnectPages.mjs';
import { TEST_USER, TEST_PASSWORD } from './partnerkonnect-login.mjs';

const LOGIN_PORT = Number(process.env.PK_LOGIN_PORT || 18007);
const APP_PORT = Number(process.env.PK_APP_PORT || 18443);
const HOST = process.env.PK_PUBLIC_HOST || '10.0.2.2';

const STATEMENT_ROWS = [
  ...SAMPLE_ROWS,
  { doc_date: '10/28/26', document_no: '5190000104', reference_no: '9190000104', assignment_no: '0819000104',
    due_date: '11/27/26', invoice_amount: '7,315.00', amount_paid: '.00', offsetting_amount: '.00', open_amount: '7,315.00' },
];
const STATEMENT_TOTALS = { ...SAMPLE_TOTALS, invoice_amount: '98,040.35', open_amount: '88,040.35' };

const state = {
  password: TEST_PASSWORD,
  statement: 'normal',
  sessions: new Set(),
  entered: new Set(),  // sessions that came in through the portal home's link
  entries: new Map(),  // the link's one-time query → its session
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
  if (url.pathname.toLowerCase() === '/default' || url.pathname.toLowerCase() === '/default.aspx') {
    if (session.kind !== 'valid') return send(res, 302, '', { Location: `http://${HOST}:${LOGIN_PORT}/login.aspx` });
    const t = randomBytes(9).toString('base64url');
    state.entries.set(t, session.id);
    return send(res, 200, portalHomePage({ entryHref: `http://${HOST}:${APP_PORT}/arssc_new/Default.aspx?t=${t}&m=S&s=IS` }));
  }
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
      Location: `http://${HOST}:${LOGIN_PORT}/Default`,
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
  const expired = () => send(res, 302, '', { Location: `http://${HOST}:${APP_PORT}/arssc_new/SessionExpired.aspx` });
  if (session.kind !== 'valid') return expired();
  if (p === '/arssc_new/default.aspx') {
    const t = url.searchParams.get('t');
    if (!t || state.entries.get(t) !== session.id) return expired();
    state.entries.delete(t);
    state.entered.add(session.id);
    return send(res, 302, '', { Location: `http://${HOST}:${APP_PORT}/arssc_new/meps_ar_acct_payable_blnk.aspx` });
  }
  if (!state.entered.has(session.id)) return expired();
  if (p === '/arssc_new/meps_ar_acct_payable_blnk.aspx') return send(res, 200, homePage());
  if (p === '/arssc_new/meps_ar_payment.aspx') {
    const headers = state.statement === 'changed-header'
      ? ['Doc. Date', 'Document No.', 'Reference No.', 'Assignment No.', 'Due Date',
        'Invoice Amount', 'Amount Paid', 'Offsetting Amount', 'Balance', 'Payment Amount']
      : undefined;
    return send(res, 200, paymentPage({ asOf: '12/01/26', rows: STATEMENT_ROWS, totals: STATEMENT_TOTALS, headers }));
  }
  if (p === '/arssc_new/meps_ar_offsetting_summ.aspx') return send(res, 200, offsettingPage({ records: SAMPLE_OFFSETS }));
  return send(res, 404, 'Not found');
});

loginServer.listen(LOGIN_PORT, '0.0.0.0');
appServer.listen(APP_PORT, '0.0.0.0', () => {
  process.stdout.write(`made-up PartnerKonnect: sign-in :${LOGIN_PORT}, pages :${APP_PORT}\n`);
});
