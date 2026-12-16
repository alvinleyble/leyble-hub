// A made-up PartnerKonnect, for the on-device PartnerKonnect tests and the server's daily
// reading tests only. It serves the pages of client/test/fixtures/partnerKonnectPages.mjs
// the way the real site is laid out: the sign-in page on one port, the signed-in pages
// under /arssc_new/ on another, one host, a session cookie, and SessionExpired.aspx for a
// signed-out visit. As on the real site, a sign-in lands on the portal home on the sign-in
// port (/Default), and the pages under /arssc_new/ open only after its "View Invoices &
// Make Payments" link (/arssc_new/Default.aspx?t=…) has been loaded: straight from the
// home, the statement answers with SessionExpired.aspx. The link redirects to
// meps_ar_acct_payable_blnk.aspx, which, as on the real site, answers 403 ("Access is
// denied", before any session is looked at) to a request that carries no Referer: the
// phone's loadUrl sends none, nor does the server's reading, and both go on to the
// statement. Its "Log out" link (/Logout.aspx) ends the session. Every login, customer,
// document number and amount here is invented.
//
// Its statement is the sample one and one more ordinary bill, 0819000104, with the same
// day and amount as the line an offset left under 0819000099: the on-device test enters
// an SIV for it under another Delivery No.
//
// Every address it gives out is on the host the request came to: the debug APK reaches it
// at http://10.0.2.2:<port> when built with
//   PK_TEST_LOGIN_ORIGIN=http://10.0.2.2:18007 PK_TEST_APP_ORIGIN=http://10.0.2.2:18443
// (a release build never knows any address but the real one — PortalSite.java), and a
// local server's daily reading at http://127.0.0.1:<port>, given
//   AR_TEST_ORIGINS=http://127.0.0.1:18007,http://127.0.0.1:18443
//
//   node fixtures/partnerkonnect-site.mjs            listens on 18007 and 18443
//
// Test controls, on the signed-in port: GET /__test/state (what the site saw: sign-ins,
// sign-outs, every request and whether it carried a session and a Referer, every post's
// field NAMES), POST /__test/config { password, statement: 'normal' | 'changed-header',
// signInPage: 'normal' | 'changed', signInAnswer: 'normal' | 'unclear' | 'drop' |
// 'elsewhere', loginRedirect: 'none' | 'elsewhere', formAction, signInDelayMs (the
// sign-in answers that much later, at most 20 s), signOut: 'link' | 'postback' (the
// portal home's "Log out" is a postback link, and the page shows no plain one), reset }.
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import {
  loginPage, sessionExpiredPage, homePage, portalHomePage, paymentPage, offsettingPage,
  SAMPLE_ROWS, SAMPLE_TOTALS, SAMPLE_OFFSETS,
} from '../../../client/test/fixtures/partnerKonnectPages.mjs';
import { TEST_USER, TEST_PASSWORD } from './partnerkonnect-login.mjs';

export const STATEMENT_ROWS = [
  ...SAMPLE_ROWS,
  { doc_date: '10/28/26', document_no: '5190000104', reference_no: '9190000104', assignment_no: '0819000104',
    due_date: '11/27/26', invoice_amount: '7,315.00', amount_paid: '.00', offsetting_amount: '.00', open_amount: '7,315.00' },
];
export const STATEMENT_TOTALS = { ...SAMPLE_TOTALS, invoice_amount: '98,040.35', open_amount: '88,040.35' };
export const STATEMENT_AS_OF = '12/01/26';

// IIS's own page for a 403, as the real site sends it for the landing page above.
const accessDeniedPage = () => `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-strict.dtd">
<html xmlns="http://www.w3.org/1999/xhtml"><head><meta http-equiv="Content-Type" content="text/html; charset=iso-8859-1"/>
<title>403 - Forbidden: Access is denied.</title></head><body><div id="header"><h1>Server Error</h1></div>
<div id="content"><fieldset><h2>403 - Forbidden: Access is denied.</h2>
<h3>You do not have permission to view this directory or page using the credentials that you supplied.</h3></fieldset></div></body></html>`;

const CHANGED_HEADERS = ['Doc. Date', 'Document No.', 'Reference No.', 'Assignment No.', 'Due Date',
  'Invoice Amount', 'Amount Paid', 'Offsetting Amount', 'Balance', 'Payment Amount'];

/** The made-up statement page, as served (also read directly by the tests). */
export function statementPage(variant = 'normal') {
  return paymentPage({
    asOf: STATEMENT_AS_OF, rows: STATEMENT_ROWS, totals: STATEMENT_TOTALS,
    headers: variant === 'changed-header' ? CHANGED_HEADERS : undefined,
  });
}
export const offsettingSummaryPage = () => offsettingPage({ records: SAMPLE_OFFSETS });

const DEFAULTS = {
  password: TEST_PASSWORD,
  statement: 'normal',
  signInPage: 'normal',
  signInAnswer: 'normal',
  loginRedirect: 'none',
  formAction: null,
  signInDelayMs: 0,
  signOut: 'link',
};

/**
 * Start the made-up site. → { state, loginOrigin, appOrigin, configure, close }
 * @param {object} [o]
 * @param {number} [o.loginPort] 0 picks a free port
 * @param {number} [o.appPort]
 * @param {string} [o.listen]    the address to listen on
 */
export async function startMadeUpAr({ loginPort = 18007, appPort = 18443, listen = '0.0.0.0' } = {}) {
  const state = {
    ...DEFAULTS,
    sessions: new Set(),
    entered: new Set(),  // sessions that came in through the portal home's link
    entries: new Map(),  // the link's one-time query → its session
    signIns: [],      // { ok, at }
    signOuts: 0,
    requests: [],     // { port, path, method, query, referer, session: 'none' | 'valid' | 'stale' }
    posts: [],        // { port, path, fields: [names only] }
  };
  let LOGIN_PORT = loginPort;
  let APP_PORT = appPort;
  const hostOf = (req) => (String(req.headers.host || '').replace(/:\d+$/, '') || '10.0.2.2');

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

  function note(req, port, url, session) {
    state.requests.push({
      port, path: url.pathname, method: req.method, query: Boolean(url.search), referer: Boolean(req.headers.referer), session: session.kind,
    });
  }

  const loginServer = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const HOST = hostOf(req);
    const session = sessionOf(req);
    note(req, LOGIN_PORT, url, session);
    const p = url.pathname.toLowerCase();
    if (req.method === 'POST') {
      const raw = await readBody(req);
      state.posts.push({ port: LOGIN_PORT, path: url.pathname, fields: [...new URLSearchParams(raw).keys()] });
      req.body = raw;
    }
    if (p === '/default' || p === '/default.aspx') {
      if (session.kind !== 'valid') return send(res, 302, '', { Location: `http://${HOST}:${LOGIN_PORT}/login.aspx` });
      const t = randomBytes(9).toString('base64url');
      state.entries.set(t, session.id);
      return send(res, 200, portalHomePage({
        entryHref: `http://${HOST}:${APP_PORT}/arssc_new/Default.aspx?t=${t}&m=S&s=IS`, signOut: state.signOut,
      }));
    }
    if (p === '/logout.aspx') {
      if (session.kind === 'valid') {
        state.sessions.delete(session.id);
        state.entered.delete(session.id);
        state.signOuts += 1;
      }
      return send(res, 302, '', { Location: `http://${HOST}:${LOGIN_PORT}/login.aspx`, 'Set-Cookie': 'ASP.NET_SessionId=; path=/; Max-Age=0' });
    }
    if (p !== '/login.aspx') return send(res, 404, 'Not found');
    if (req.method === 'POST') {
      const form = new URLSearchParams(req.body);
      const ok = form.get('txtUserID') === TEST_USER && form.get('txtPassword') === state.password;
      state.signIns.push({ ok, at: new Date().toISOString() });
      if (state.signInDelayMs > 0) await new Promise((r) => setTimeout(r, Math.min(state.signInDelayMs, 20000)));
      if (state.signInAnswer === 'drop') { req.socket.destroy(); return undefined; }
      if (state.signInAnswer === 'elsewhere') return send(res, 302, '', { Location: 'https://elsewhere.example/landing' });
      if (!ok) return send(res, 200, loginPage({ message: 'Invalid User ID or Password.' }));
      if (state.signInAnswer === 'unclear') return send(res, 500, '<html><head><title>Server Error</title></head><body>Runtime Error</body></html>');
      const id = randomBytes(12).toString('hex');
      state.sessions.add(id);
      return send(res, 302, '', {
        'Set-Cookie': `ASP.NET_SessionId=${id}; path=/; HttpOnly`,
        Location: `http://${HOST}:${LOGIN_PORT}/Default`,
      });
    }
    if (state.loginRedirect === 'elsewhere') return send(res, 302, '', { Location: 'https://elsewhere.example/login.aspx' });
    if (state.signInPage === 'changed') {
      return send(res, 200, '<html><head><title>Partner KOnnect</title></head><body><p>Sign in with your new account.</p></body></html>');
    }
    return send(res, 200, loginPage(state.formAction ? { action: state.formAction } : {}));
  });

  const appServer = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const HOST = hostOf(req);
    const p = url.pathname.toLowerCase();
    if (p === '/__test/state') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        signIns: state.signIns, signOuts: state.signOuts, requests: state.requests, posts: state.posts,
        statement: state.statement, sessions: state.sessions.size,
      }));
    }
    if (p === '/__test/config' && req.method === 'POST') {
      const body = JSON.parse((await readBody(req)) || '{}');
      for (const k of Object.keys(DEFAULTS)) if (body[k] !== undefined) state[k] = body[k];
      if (body.reset) {
        Object.assign(state, DEFAULTS, body.password ? { password: body.password } : {});
        state.signIns = []; state.requests = []; state.posts = []; state.signOuts = 0;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end('{"ok":true}');
    }
    const session = sessionOf(req);
    note(req, APP_PORT, url, session);
    if (req.method === 'POST') {
      const raw = await readBody(req);
      state.posts.push({ port: APP_PORT, path: url.pathname, fields: [...new URLSearchParams(raw).keys()] });
    }
    if (p === '/arssc_new/sessionexpired.aspx') return send(res, 200, sessionExpiredPage());
    if (!p.startsWith('/arssc_new/')) return send(res, 404, 'Not found');
    // The real site refuses this one page without a Referer, signed in or not, ahead of
    // its own session check (its 403 carries no ASP.NET version header).
    if (p === '/arssc_new/meps_ar_acct_payable_blnk.aspx' && !req.headers.referer) return send(res, 403, accessDeniedPage());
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
    if (p === '/arssc_new/meps_ar_payment.aspx') return send(res, 200, statementPage(state.statement));
    if (p === '/arssc_new/meps_ar_offsetting_summ.aspx') return send(res, 200, offsettingSummaryPage());
    return send(res, 404, 'Not found');
  });

  const listenOn = (server, port) => new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, listen, () => resolve(server.address().port));
  });
  LOGIN_PORT = await listenOn(loginServer, loginPort);
  APP_PORT = await listenOn(appServer, appPort);
  const shown = listen === '0.0.0.0' ? '127.0.0.1' : listen;
  return {
    state,
    loginOrigin: `http://${shown}:${LOGIN_PORT}`,
    appOrigin: `http://${shown}:${APP_PORT}`,
    configure(next) {
      for (const k of Object.keys(DEFAULTS)) if (next[k] !== undefined) state[k] = next[k];
    },
    reset() {
      Object.assign(state, DEFAULTS);
      state.signIns = []; state.requests = []; state.posts = []; state.signOuts = 0;
      state.sessions.clear(); state.entered.clear(); state.entries.clear();
    },
    close: () => Promise.all([loginServer, appServer].map((s) => new Promise((r) => {
      s.closeAllConnections?.();
      s.close(() => r());
    }))),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const loginPort = Number(process.env.PK_LOGIN_PORT || 18007);
  const appPort = Number(process.env.PK_APP_PORT || 18443);
  startMadeUpAr({ loginPort, appPort }).then(() => {
    process.stdout.write(`made-up PartnerKonnect: sign-in :${loginPort}, pages :${appPort}\n`);
  });
}
