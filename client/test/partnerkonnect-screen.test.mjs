// The PartnerKonnect screen (pages/incoming/partnerkonnect/PartnerKonnectScreen.jsx) with
// a stand-in for the native screen: the sign-in button and its small print, the save
// question, the no-screen-lock line, the "saved login did not work" line, the statement
// read by itself and saved (once, then again only when a document changed), the
// Offsetting Summary read once a visit, the reading line, "Couldn't read the statement",
// a reading kept on the phone and sent the next time (as the account that read it), a
// tap that could not reach PartnerKonnect, Settings' Forget line, the PartnerKonnect
// check's bar in the reading line's place once a reading is saved, and an SIV opened
// from the check's list on the Incoming page.
// Every value on the made-up pages is invented.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { render, React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { AuthProvider, __setIsNativeForTest } from '../src/context/AuthContext.jsx';
import { __resetMemoryBackend } from '../src/offline/nativeStore.js';
import { __setPortal } from '../src/pages/incoming/partnerkonnect/portal.js';
import { pendingReadingCount } from '../src/offline/partnerKonnectReadings.js';
import { writeBackOfficeCache, PK_CHECK_CACHE } from '../src/offline/backOfficeCache.js';
import { CHECK, SIVS, checkOf } from './fixtures/partnerKonnectCheck.mjs';
import {
  paymentPage, offsettingPage, SAMPLE_ROWS, SAMPLE_TOTALS, SAMPLE_OFFSETS,
} from './fixtures/partnerKonnectPages.mjs';

const PartnerKonnectScreen = (await import('../src/pages/incoming/partnerkonnect/PartnerKonnectScreen.jsx')).default;
const PartnerKonnectLoginRow = (await import('../src/pages/settings/PartnerKonnectLoginRow.jsx')).default;
const IncomingPage = (await import('../src/pages/incoming/IncomingPage.jsx')).default;

const JOSIE = { id: 2, email: 'josie@leyblestore.com', full_name: 'Josie', role: 'admin' };
const LUIS = { id: 3, email: 'luis@leyblestore.com', full_name: 'Luis', role: 'admin' };

const PAY_URL = 'https://partnerkonnect.ccbp.com.ph/arssc_new/meps_ar_payment.aspx';
const OFF_URL = 'https://partnerkonnect.ccbp.com.ph/arssc_new/meps_ar_offsetting_summ.aspx';

function evalIn(html, url, script) {
  return new JSDOM(html, { url, runScripts: 'outside-only' }).window.eval(script);
}

/** A stand-in for PartnerKonnectPlugin: records calls, serves made-up pages, emits events. */
function fakePortal({ saved = false, secure = true } = {}) {
  const listeners = {};
  const f = {
    calls: [],
    statementHtml: paymentPage({ asOf: '12/01/26', rows: SAMPLE_ROWS, totals: SAMPLE_TOTALS }),
    offsettingHtml: offsettingPage({ records: SAMPLE_OFFSETS }),
    saveAnswer: { saved: true },
    signInAnswer: { started: true },
    log(name, arg) { f.calls.push(arg === undefined ? [name] : [name, arg]); },
    status: async () => ({ saved, secure }),
    open: async (o) => { f.log('open', o); return { saved, secure }; },
    setBounds: async () => {},
    setVisible: async (o) => f.log('setVisible', o.visible),
    signInWithSaved: async () => { f.log('signInWithSaved'); return f.signInAnswer; },
    typeDifferentLogin: async () => f.log('typeDifferentLogin'),
    saveTypedLogin: async () => { f.log('saveTypedLogin'); return f.saveAnswer; },
    discardTypedLogin: async () => f.log('discardTypedLogin'),
    forgetLogin: async (o) => f.log('forgetLogin', o.userId),
    openStatement: async () => f.log('openStatement'),
    readStatement: async ({ script }) => { f.log('readStatement'); return { json: evalIn(f.statementHtml, PAY_URL, script) }; },
    readOffsetting: async ({ script }) => { f.log('readOffsetting'); return { json: evalIn(f.offsettingHtml, OFF_URL, script) }; },
    close: async () => f.log('close'),
    signOut: async () => f.log('signOut'),
    addListener: (event, fn) => {
      (listeners[event] ||= []).push(fn);
      return Promise.resolve({ remove() { listeners[event] = listeners[event].filter((x) => x !== fn); } });
    },
    emit: (event, data) => act(async () => {
      (listeners[event] || []).forEach((fn) => fn(data));
      for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 0));
    }),
    count: (name) => f.calls.filter((c) => c[0] === name).length,
  };
  return f;
}

let savedApi;
let posted;
let postedOpts;
let postAnswer;
let me;

beforeEach(() => {
  savedApi = { get: api.get, post: api.post, request: api.request };
  __resetMemoryBackend();
  __setIsNativeForTest(false);
  localStorage.clear();
  posted = [];
  postedOpts = [];
  postAnswer = null;
  me = JOSIE;
  api.get = async (path) => {
    if (path === '/auth/me') return me;
    throw new Error(`unexpected GET ${path}`);
  };
  api.post = async (path, body, opts) => {
    if (path !== '/partnerkonnect/readings') throw new Error(`unexpected POST ${path}`);
    if (postAnswer) return postAnswer(body);
    posted.push(body);
    postedOpts.push(opts);
    return { reading: { id: posted.length } };
  };
});

afterEach(async () => {
  Object.assign(api, savedApi);
  __setPortal(null);
  await api.forgetAccountToken(JOSIE.email);
});

const settle = () => act(async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 0)); });

async function open(portal) {
  __setPortal(portal);
  const view = render(React.createElement(ToastProvider, null,
    React.createElement(AuthProvider, null, React.createElement(PartnerKonnectScreen, { onClose: () => {} }))));
  await settle();
  return view;
}

const q = (view, id) => view.container.querySelector(`[data-testid="${id}"]`);

test('with a saved login: the one-tap button, its small print and the link under it', async () => {
  const portal = fakePortal({ saved: true });
  const view = await open(portal);
  assert.equal(portal.calls[0][0], 'open');
  assert.equal(portal.calls[0][1].userId, '2', 'opened for the signed-in Leyble Hub user');
  const button = q(view, 'pk-sign-in');
  assert.equal(button.textContent.trim(), 'Sign in to the AR');
  assert.ok(button.querySelector('svg'), 'with a fingerprint mark');
  assert.match(button.className, /bg-blue-700/, "the app's primary Button");
  assert.match(q(view, 'pk-one-tap').textContent, /Uses your fingerprint or screen lock/);
  assert.equal(q(view, 'pk-type-different').textContent, 'Type a different login');

  view.click(button);
  await settle();
  assert.equal(portal.count('signInWithSaved'), 1, 'one tap, one sign-in');
  assert.match(q(view, 'pk-sign-in').textContent, /Signing in/);
  view.unmount();
});

test('"Type a different login" leaves the saved login unused this time', async () => {
  const portal = fakePortal({ saved: true });
  const view = await open(portal);
  view.click(q(view, 'pk-type-different'));
  await settle();
  assert.equal(portal.count('typeDifferentLogin'), 1);
  assert.equal(q(view, 'pk-sign-in'), null);
  assert.match(q(view, 'pk-type-hint').textContent, /Type your AR login on the page above/);
  view.unmount();
});

test('a typed login that worked: the save question, Save asks the phone, Not now forgets it', async () => {
  let portal = fakePortal();
  let view = await open(portal);
  assert.match(q(view, 'pk-type-hint').textContent, /Once it works, you can save it for one-tap sign-in/);
  await portal.emit('signIn', { result: 'typed-worked' });
  assert.match(q(view, 'pk-save-question').textContent, /Save this login for one-tap sign-in on this phone\?/);
  view.click(q(view, 'pk-save'));
  await settle();
  assert.equal(portal.count('saveTypedLogin'), 1);
  assert.equal(q(view, 'pk-save-question'), null);
  view.unmount();

  portal = fakePortal();
  view = await open(portal);
  await portal.emit('signIn', { result: 'typed-worked' });
  view.click(q(view, 'pk-not-now'));
  await settle();
  assert.equal(portal.count('discardTypedLogin'), 1);
  assert.equal(portal.count('saveTypedLogin'), 0);
  assert.equal(q(view, 'pk-save-question'), null);
  view.unmount();
});

test('no secure screen lock: no offer to save, and a line saying why', async () => {
  const portal = fakePortal({ secure: false });
  const view = await open(portal);
  await portal.emit('signIn', { result: 'typed-worked-no-lock' });
  assert.equal(q(view, 'pk-save-question'), null);
  assert.equal(q(view, 'pk-no-lock').querySelector('p').textContent,
    'Set a screen lock on this phone to use one-tap sign-in.');
  view.unmount();
});

test('a saved login that PartnerKonnect turned down: one line saying it was forgotten, no button', async () => {
  const portal = fakePortal({ saved: true });
  const view = await open(portal);
  view.click(q(view, 'pk-sign-in'));
  await settle();
  await portal.emit('page', { kind: 'login' });
  await portal.emit('signIn', { result: 'saved-failed' });
  assert.match(q(view, 'pk-saved-failed').textContent, /The saved login did not work and was forgotten/);
  assert.equal(q(view, 'pk-sign-in'), null, 'nothing to tap again: it is typed once');
  assert.equal(portal.count('signInWithSaved'), 1);
  view.unmount();
});

test('a tap that could not reach PartnerKonnect: the saved login is kept and the button stays to try again', async () => {
  const portal = fakePortal({ saved: true });
  const view = await open(portal);
  view.click(q(view, 'pk-sign-in'));
  await settle();
  await portal.emit('signIn', { result: 'saved-unreached' });
  assert.equal(q(view, 'pk-saved-unreached').textContent.trim(),
    "Couldn't reach the AR. Your saved login is kept; tap Sign in to try again.");
  assert.equal(q(view, 'pk-saved-failed'), null, 'not told it was forgotten');
  assert.equal(q(view, 'pk-sign-in').textContent.trim(), 'Sign in to the AR');
  assert.equal(portal.count('forgetLogin'), 0);
  view.click(q(view, 'pk-sign-in'));
  await settle();
  assert.equal(portal.count('signInWithSaved'), 2, 'tried again only because it was tapped again');
  assert.equal(q(view, 'pk-saved-unreached'), null);
  view.unmount();
});

test('the statement is read by itself, saved with the Offsetting Summary, and the line says so', async () => {
  const portal = fakePortal();
  const view = await open(portal);
  await portal.emit('page', { kind: 'statement' });
  assert.equal(portal.count('readStatement'), 1);
  assert.equal(portal.count('readOffsetting'), 1);
  assert.equal(posted.length, 1);
  const r = posted[0];
  assert.equal(r.outcome, 'read');
  assert.equal(r.statement_as_of, '12/01/26');
  assert.equal(r.rows.filter((x) => x.kind === 'document').length, 8);
  assert.equal(r.offsetting.outcome, 'all');
  assert.equal(r.offsetting.records.length, 3);
  assert.match(r.request_key, /^rk_/);
  assert.equal(JSON.stringify(r).includes('payment_amount'), false);
  assert.match(q(view, 'pk-reading-line').textContent, /^Read \d{1,2}:\d{2} [AP]M · 8 lines · 3 offsetting records$/);
  assert.equal(await pendingReadingCount(), 0, 'sent, so nothing waits on the phone');

  // The same statement again (a redraw): read, not saved again, Offsetting Summary not reread.
  await portal.emit('page', { kind: 'statement' });
  assert.equal(portal.count('readStatement'), 2);
  assert.equal(posted.length, 1);
  assert.equal(portal.count('readOffsetting'), 1);

  // A document changed: saved again, still without rereading the Offsetting Summary.
  portal.statementHtml = paymentPage({
    asOf: '12/01/26',
    rows: SAMPLE_ROWS.map((x, i) => (i === 0 ? { ...x, amount_paid: '48,250.00', open_amount: '.00' } : x)),
  });
  await portal.emit('page', { kind: 'statement' });
  assert.equal(posted.length, 2);
  assert.equal(posted[1].offsetting.outcome, 'not_read');
  assert.equal(portal.count('readOffsetting'), 1);

  // What was read: the lines and the offsetting records; the site is hidden meanwhile.
  view.click(q(view, 'pk-reading-line'));
  await settle();
  assert.ok(q(view, 'pk-read-view'));
  assert.deepEqual(portal.calls.filter((c) => c[0] === 'setVisible').at(-1), ['setVisible', false]);
  assert.equal(view.all('[data-testid="pk-read-lines-table"] tbody tr').length, 8);
  assert.match(q(view, 'pk-read-lines-table').textContent, /0819000101/);
  assert.match(q(view, 'pk-read-lines-table').textContent, /₱48,250\.00/);
  assert.equal(view.all('[data-testid="pk-read-offset"]').length, 3);
  view.click(q(view, 'pk-read-back'));
  await settle();
  assert.deepEqual(portal.calls.filter((c) => c[0] === 'setVisible').at(-1), ['setVisible', true]);
  view.unmount();
  assert.equal(portal.count('close'), 1, 'closing the screen signs out of PartnerKonnect');
});

test('a statement that does not read: "Couldn\'t read the statement", no documents, the reason kept', async () => {
  const portal = fakePortal();
  portal.statementHtml = paymentPage({
    asOf: '12/01/26', rows: SAMPLE_ROWS,
    headers: ['Doc. Date', 'Document No.', 'Reference No.', 'Assignment No.', 'Due Date',
      'Invoice Amount', 'Amount Paid', 'Offsetting Amount', 'Balance', 'Payment Amount'],
  });
  const view = await open(portal);
  await portal.emit('page', { kind: 'statement' });
  assert.match(q(view, 'pk-reading-line').textContent, /Couldn't read the statement/);
  assert.equal(posted.length, 1);
  assert.equal(posted[0].outcome, 'failed');
  assert.deepEqual(posted[0].rows, []);
  assert.match(posted[0].failure_reason, /statement table was not found/);
  assert.equal(portal.count('readOffsetting'), 0);
  // The same failure again is not saved again.
  await portal.emit('page', { kind: 'statement' });
  assert.equal(posted.length, 1);
  view.click(q(view, 'pk-reading-line'));
  await settle();
  assert.ok(q(view, 'pk-read-failed'));
  view.unmount();
});

test('a statement whose rows are not recognised: "Couldn\'t read the statement", never a 0-line reading', async () => {
  // Build 50 saved this as "read", with 0 lines: the statement and its as-of date were
  // found, and no line under them.
  const portal = fakePortal();
  portal.statementHtml = paymentPage({ asOf: '12/01/26', rows: SAMPLE_ROWS, totals: SAMPLE_TOTALS })
    .replace(/<input id="[^"]*_cbx_check" type="checkbox"[^>]*>/g, '');
  const view = await open(portal);
  await portal.emit('page', { kind: 'statement' });
  assert.match(q(view, 'pk-reading-line').textContent, /Couldn't read the statement/);
  assert.doesNotMatch(q(view, 'pk-reading-line').textContent, /0 lines/);
  assert.equal(posted.length, 1);
  assert.equal(posted[0].outcome, 'failed', 'not saved as a successful reading');
  assert.deepEqual(posted[0].rows, [], 'so no documents are stored');
  assert.match(posted[0].failure_reason, /No document lines/);
  view.unmount();
});

test('signed in on the portal home: "Open the statement" takes the way PartnerKonnect allows', async () => {
  const portal = fakePortal();
  const view = await open(portal);
  await portal.emit('page', { kind: 'portal_home' });
  assert.ok(q(view, 'pk-open-statement'), 'the portal home is a signed-in page');
  view.click(q(view, 'pk-open-statement'));
  await settle();
  assert.equal(portal.count('openStatement'), 1);
  assert.equal(portal.count('readStatement'), 0, 'nothing is read off the portal home');
  view.unmount();
});

test('a reading that cannot reach the server is kept on the phone and sent when the screen opens again', async () => {
  postAnswer = () => { throw Object.assign(new Error('Failed to fetch'), { timedOut: true }); };
  let portal = fakePortal();
  let view = await open(portal);
  await portal.emit('page', { kind: 'statement' });
  assert.ok(q(view, 'pk-reading-kept'));
  assert.equal(await pendingReadingCount(), 1);
  view.unmount();

  postAnswer = null;
  portal = fakePortal();
  view = await open(portal);
  assert.equal(posted.length, 1, 'sent as the screen opened');
  assert.equal(await pendingReadingCount(), 0);
  view.unmount();
});

test('a kept reading is sent as the account that read it, never as whoever is signed in now', async () => {
  postAnswer = () => { throw Object.assign(new Error('Failed to fetch'), { timedOut: true }); };
  const portal = fakePortal();
  let view = await open(portal);
  await portal.emit('page', { kind: 'statement' });
  assert.equal(await pendingReadingCount(), 1, 'read by Josie, kept on the phone');
  view.unmount();

  // Luis signs in on this phone, which holds no sign-in for Josie: it waits.
  postAnswer = null;
  me = LUIS;
  await api.setActiveProfile(LUIS.email);
  view = await open(fakePortal());
  assert.equal(posted.length, 0, 'never sent as Luis');
  assert.equal(await pendingReadingCount(), 1);
  view.unmount();

  // Josie's own sign-in is held on this phone again: sent under it.
  await api.rememberAccountToken(JOSIE.email, 'josie-token');
  view = await open(fakePortal());
  assert.equal(posted.length, 1);
  assert.deepEqual(postedOpts[0], { accountKey: JOSIE.email });
  assert.equal(await pendingReadingCount(), 0);
  view.unmount();
});

test('a reading the server refuses is not kept to be resent forever', async () => {
  postAnswer = () => { throw Object.assign(new Error('Row 1 is not a row'), { status: 400 }); };
  const portal = fakePortal();
  const view = await open(portal);
  await portal.emit('page', { kind: 'statement' });
  assert.equal(await pendingReadingCount(), 0);
  view.unmount();
});

test('Settings: "Forget the saved PartnerKonnect login" only when one is saved, and it forgets', async () => {
  let forgot = null;
  let view = render(React.createElement(ToastProvider, null, React.createElement(PartnerKonnectLoginRow, {
    userId: 2, check: async () => false, forget: async () => {},
  })));
  await settle();
  assert.equal(q(view, 'settings-pk-forget'), null);
  view.unmount();

  view = render(React.createElement(ToastProvider, null, React.createElement(PartnerKonnectLoginRow, {
    userId: 2, check: async () => true, forget: async (id) => { forgot = id; },
  })));
  await settle();
  assert.match(q(view, 'settings-pk-forget').textContent, /Forget the saved AR login/);
  assert.doesNotMatch(q(view, 'settings-pk-forget').textContent, /PartnerKonnect/);
  view.click(q(view, 'settings-pk-forget'));
  await settle();
  assert.equal(forgot, 2);
  assert.equal(q(view, 'settings-pk-forget'), null);
  view.unmount();
});

// ── The PartnerKonnect check's bar ────────────────────────────────────────────

function serveCheck(answer = CHECK) {
  const base = api.get;
  api.get = async (path) => {
    if (path === '/partnerkonnect/check') {
      if (answer instanceof Error) throw answer;
      return answer;
    }
    return base(path);
  };
}

test('once a reading is saved, the check\'s bar takes the reading line\'s place and opens the full list', async () => {
  serveCheck();
  const portal = fakePortal();
  const view = await open(portal);
  await portal.emit('page', { kind: 'statement' });
  assert.equal(posted.length, 1);
  assert.equal(q(view, 'pk-check-counts').textContent, 'Checked 5 of 8 bills: 2 match, 3 differ');
  assert.match(q(view, 'pk-check-pesos').textContent, /The AR asks ₱87,336\.37/);
  assert.match(q(view, 'pk-reading-line').textContent, /^Read \d{1,2}:\d{2} [AP]M · 8 lines · 3 offsetting records$/,
    'the time of the reading');

  view.click(q(view, 'pk-check-bar'));
  await settle();
  assert.ok(q(view, 'pk-check-list'));
  assert.deepEqual(portal.calls.filter((c) => c[0] === 'setVisible').at(-1), ['setVisible', false], 'the site is hidden meanwhile');
  // Round 1's view of the lines as read, from the list by a plain link, and back.
  view.click(q(view, 'pk-check-show-lines'));
  await settle();
  assert.ok(q(view, 'pk-read-view'));
  assert.equal(q(view, 'pk-check-list'), null);
  view.click(q(view, 'pk-read-back'));
  await settle();
  assert.ok(q(view, 'pk-check-list'), 'back to the list it was opened from');
  view.click(q(view, 'pk-check-back'));
  await settle();
  assert.equal(q(view, 'pk-check-list'), null);
  assert.deepEqual(portal.calls.filter((c) => c[0] === 'setVisible').at(-1), ['setVisible', true]);
  view.unmount();
});

test('a statement that does not read: "Couldn\'t read the statement" and no counts from that reading', async () => {
  serveCheck();
  await writeBackOfficeCache(PK_CHECK_CACHE, CHECK);
  const portal = fakePortal();
  portal.statementHtml = paymentPage({ asOf: '12/01/26', rows: SAMPLE_ROWS, totals: SAMPLE_TOTALS })
    .replace(/<input id="[^"]*_cbx_check" type="checkbox"[^>]*>/g, '');
  const view = await open(portal);
  await portal.emit('page', { kind: 'statement' });
  assert.match(q(view, 'pk-reading-line').textContent, /Couldn't read the statement/);
  assert.equal(q(view, 'pk-check-bar'), null);
  assert.equal(q(view, 'pk-check-counts'), null);
  view.unmount();
});

test('a reading waiting to reach the server: the bar says so and shows the last outcomes held, with their time', async () => {
  await writeBackOfficeCache(PK_CHECK_CACHE, CHECK);
  serveCheck(Object.assign(new Error('Failed to fetch'), { timedOut: true }));
  postAnswer = () => { throw Object.assign(new Error('Failed to fetch'), { timedOut: true }); };
  const portal = fakePortal();
  const view = await open(portal);
  await portal.emit('page', { kind: 'statement' });
  assert.equal(await pendingReadingCount(), 1);
  assert.match(q(view, 'pk-check-waiting').textContent,
    /This reading is waiting to be sent to Leyble Hub\. Showing the last check held, from the reading of Dec 11, \d{1,2}:41 [AP]M\./);
  assert.equal(q(view, 'pk-check-counts').textContent, 'Checked 5 of 8 bills: 2 match, 3 differ');
  view.click(q(view, 'pk-check-bar'));
  await settle();
  assert.match(q(view, 'pk-check-list').textContent, /This reading is waiting to be sent to Leyble Hub/);
  view.unmount();
});

test('with no check to show (never held, no answer), the bar stays the plain reading line', async () => {
  serveCheck(Object.assign(new Error('Failed to fetch'), { timedOut: true }));
  const portal = fakePortal();
  const view = await open(portal);
  await portal.emit('page', { kind: 'statement' });
  assert.equal(q(view, 'pk-check-bar'), null);
  assert.match(q(view, 'pk-reading-line').textContent, /^Read .* · 8 lines · 3 offsetting records$/);
  view.unmount();
});

// ── An SIV opened from the check's list ───────────────────────────────────────

test('an SIV opened from the check: no papers by photo there, and once corrected its row changes with PartnerKonnect still open', async () => {
  // SIV 819000188 (truckload 906) has no printed Total, so its bill can't be compared yet.
  const truckload = {
    id: 906, received_at: '2026-12-10T00:00:00Z', status: 'incomplete', shipment_no: null,
    siv_count: 1, cases_total: 10, client_keys: [], sivs: [{ id: 6, delivery_no: '819000188' }],
  };
  const detail = {
    ...truckload, manifest: null, voided_sivs: [], history: [],
    sivs: [{ id: 6, delivery_no: '819000188', supplier_name: 'Coca-Cola', printed_total: null, total_rule: null, items: [], history: [] }],
  };
  let check = CHECK;
  let checksAsked = 0;
  let sheetRow = { id: 6, delivery_no: '819000188', truckload_id: 906, truck_day: '2026-12-10', amount: null, missing: ['printed_total'] };
  api.get = async (path) => {
    if (path === '/auth/me') return me;
    if (path === '/partnerkonnect/check') { checksAsked += 1; return check; }
    if (path === '/incoming/truckloads') return [truckload];
    if (path === '/incoming/truckloads/906') return detail;
    if (path === '/incoming/sivs') return [sheetRow];
    return [];
  };
  const portal = fakePortal();
  __setPortal(portal);
  const view = render(React.createElement(ToastProvider, null,
    React.createElement(AuthProvider, null, React.createElement(IncomingPage))));
  await settle();

  // Opened from the sheet, the truckload offers papers by photo.
  view.click(q(view, 'siv-list-row'));
  await settle();
  assert.ok(q(view, 'truckload-add-photo'));
  view.click(view.byLabel('Close truckload'));
  await settle();

  assert.equal(q(view, 'partnerkonnect-open').textContent.trim(), 'AR', 'the button names the portal AR');
  view.click(q(view, 'partnerkonnect-open'));
  await settle();
  assert.equal(document.querySelector('#pk-title').textContent, 'AR', 'and so does its screen');
  await portal.emit('page', { kind: 'statement' });
  view.click(q(view, 'pk-check-bar'));
  await settle();
  const bill = () => view.all('[data-testid="pk-check-bill"]').find((b) => b.dataset.deliveryNo === '819000188');
  const outcome = () => bill().querySelector('[data-testid="pk-check-outcome"]').textContent;
  assert.equal(outcome(), "Can't compare yet");
  view.click(bill().querySelector('[data-testid="pk-check-bill-toggle"]'));
  view.click(bill().querySelector('[data-testid="pk-check-open-siv"]'));
  await settle();
  assert.ok(view.byLabel('Close truckload'), "the SIV's truckload opens over PartnerKonnect");
  assert.deepEqual(portal.calls.filter((c) => c[0] === 'setVisible').at(-1), ['setVisible', false]);
  assert.equal(q(view, 'truckload-add-photo'), null, 'no papers by photo while it is open over PartnerKonnect');

  // Its printed Total is typed in there; the server then works the bill out as a match.
  check = checkOf({ sivs: SIVS.map((s) => (s.id === 6 ? { ...s, printed: 1248000, amount: 1248000, missing: [] } : s)) });
  const askedBefore = checksAsked;
  view.click(view.byLabel('Close truckload'));
  await settle();
  // (Incoming Supplies' first screen reads it too, for its one line of bills with no papers.)
  assert.ok(checksAsked > askedBefore, 'the check is worked out again when the SIV closes');
  assert.ok(q(view, 'pk-screen'), 'PartnerKonnect is still open');
  assert.equal(portal.count('close'), 0, 'and still signed in');
  assert.equal(portal.count('readStatement'), 1, 'PartnerKonnect is not read again');
  assert.equal(posted.length, 1, 'and no new reading is saved');
  assert.equal(outcome(), 'Matches', 'the row shows the new outcome');
  view.click(q(view, 'pk-check-back'));
  await settle();
  assert.equal(q(view, 'pk-check-counts').textContent, 'Checked 6 of 8 bills: 3 match, 3 differ', 'and so does the bar');

  // Closing the AR reads the sheet again, so each line's Result follows the reading.
  sheetRow = { ...sheetRow, amount: 1248000, missing: [], pk_check: { outcome: 'matches', pk_total: 1248000 } };
  view.click(q(view, 'pk-close'));
  await settle();
  assert.equal(q(view, 'pk-screen'), null);
  const line = view.all('[data-testid="siv-list-row"]').find((r) => r.tagName === 'TR');
  assert.equal(line.querySelector('[data-testid="siv-list-pk-outcome"]')?.textContent, 'Matches', 'the sheet shows the new Result');
  view.unmount();
});
