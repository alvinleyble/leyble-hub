// ADR 0027 #10 (piece 4) — "Read now" on the website's AR tab: the server signs in to the
// AR and reads on the spot. The bar's words, one fixed line per case; the button asks
// once and the tab says "Reading…" until the reading ends, then loads what was read; a
// reading that fails says why in one line; and the Android build has no bar at all and
// keeps its own "Read AR now". The website side is driven through the explicit `website`
// argument (the switch reads off in the test loader). Every value here is invented.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { React, act } from './render.mjs';
import { MemoryRouter } from 'react-router-dom';
import { api } from '../src/api/client.js';
import { __resetMemoryBackend } from '../src/offline/nativeStore.js';
import { __clearBackOfficeCache } from '../src/offline/backOfficeCache.js';
import { __resetArDailyForTest, setArDailyStatus } from '../src/offline/arDaily.js';
import { manilaToday } from '../src/utils/arDashboard.js';
import {
  readNowBar, readAtWords, NOT_READ, STOPPED, NO_LOGIN, NOT_AVAILABLE, READING, READ_NOW,
} from '../src/utils/arReadNow.js';
import { salesDashboardPayload } from './dashboard-fixture.mjs';

const { createRoot } = await import('react-dom/client');
const DashboardPage = (await import('../src/pages/DashboardPage.jsx')).default;
const SettingsList = (await import('../src/pages/settings/SettingsList.jsx')).default;
const { ToastProvider } = await import('../src/components/ui/Toast.jsx');
const ArReadNow = (await import('../src/pages/dashboard/ArReadNow.jsx')).default;

const h = React.createElement;
const norm = (t) => t.replace(/[  ]/g, ' ');
const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const LATER = new Date(Date.now() + 7 * 86400000).toISOString();

const READ_AT = '2026-12-16T01:13:00.000Z';   // Wed, Dec 16, 9:13 AM in Manila
const NEW_READ_AT = '2026-12-17T06:05:00.000Z'; // Thu, Dec 17, 2:05 PM

const LINE = { kind: 'more', day: '2026-12-11', delivery_no: '900000001', amount: 1873400, reason: 'empties' };

function arPayload(o = {}) {
  return {
    today: manilaToday(),
    reading: {
      read_at: READ_AT, read_day: '2026-12-16', statement_as_of: '2026-12-15', state: 'ok', failed_on: null, old_from: LATER,
    },
    lines: [LINE],
    matches: 24,
    badge: 1,
    ...o,
  };
}

/** GET /partnerkonnect/daily's answer. */
function daily(o = {}) {
  return {
    available: true,
    reason: null,
    login: { saved_at: '2026-12-14T02:10:00.000Z', saved_by_name: 'Person' },
    stopped: null,
    latest: {
      started_by: 'schedule', day: '2026-12-16', started_at: READ_AT, finished_at: READ_AT, result: 'read',
      running: false, read_at: READ_AT, document_count: 9,
    },
    failure: null,
    ...o,
  };
}
const running = (startedBy = 'read_now') => daily({
  latest: { started_by: startedBy, day: '2026-12-17', started_at: NEW_READ_AT, finished_at: null, result: null, running: true, read_at: null, document_count: null },
});
const ended = (result, o = {}) => daily({
  latest: {
    started_by: 'read_now', day: '2026-12-17', started_at: NEW_READ_AT, finished_at: NEW_READ_AT, result,
    running: false, read_at: result === 'read' ? NEW_READ_AT : null, document_count: result === 'read' ? 9 : null,
  },
  ...o,
});

// The server, as the page sees it: what each address answers now, and what was asked.
let server;
function serve(o = {}) {
  server = { ar: arPayload(), daily: daily(), read: () => running(), asked: [], posted: [], ...o };
  api.get = async (path) => {
    server.asked.push(path);
    if (path === '/dashboard/ar') return server.ar;
    if (path === '/partnerkonnect/daily') return server.daily;
    return salesDashboardPayload();
  };
  api.post = async (path, body) => {
    server.posted.push([path, body]);
    if (path !== '/partnerkonnect/daily/read') throw new Error(`unexpected POST ${path}`);
    const answer = await server.read();
    server.daily = answer;
    return answer;
  };
}

/** A refusal as the client throws it: the server's words, its code, and the status it sent. */
const refused = (message, code, status) => Object.assign(new Error(message), { status: 409, data: { error: message, code, status } });

const views = [];
function mount(element) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => { root.render(h(MemoryRouter, null, element)); });
  const view = {
    container,
    q: (id) => container.querySelector(`[data-testid="${id}"]`),
    all: (id) => [...container.querySelectorAll(`[data-testid="${id}"]`)],
    text: (id) => norm(container.querySelector(`[data-testid="${id}"]`)?.textContent || ''),
    click: (id) => act(async () => { container.querySelector(`[data-testid="${id}"]`).click(); }),
    unmount: () => act(() => { root.unmount(); container.remove(); }),
  };
  views.push(view);
  return view;
}

async function openTab(website) {
  const r = mount(h(DashboardPage, { website }));
  await settle();
  await r.click('dashboard-tab-ar');
  await settle();
  return r;
}

/** The bar by itself, asking again every 10 ms while a reading runs. */
async function openBar(props = {}) {
  const r = mount(h(ArReadNow, { readAt: READ_AT, pollMs: 10, ...props }));
  await settle();
  return r;
}

let saved;
beforeEach(async () => {
  saved = { get: api.get, post: api.post, put: api.put };
  await __resetMemoryBackend();
  await __clearBackOfficeCache();
  __resetArDailyForTest();
  serve();
});
afterEach(() => {
  while (views.length) views.pop().unmount();
  Object.assign(api, saved);
  __resetArDailyForTest();
});

// ── The words ────────────────────────────────────────────────────────────────

test('the bar\'s words, one fixed line per case', () => {
  assert.equal(READ_NOW, 'Read now');
  assert.equal(READING, 'Reading…');
  assert.equal(norm(readAtWords(READ_AT)), 'Read Wed, Dec 16, 9:13 AM');
  const bar = (status, o) => { const b = readNowBar(status, { readAt: READ_AT, ...o }); return [b.action, b.busy, b.tone, norm(b.text)]; };

  assert.deepEqual(bar(daily()), ['read', false, 'plain', 'Read Wed, Dec 16, 9:13 AM']);
  assert.deepEqual(bar(daily(), { readAt: null }), ['read', false, 'plain', ''], 'never read: the amber line says so');
  assert.deepEqual(bar(running()), ['read', true, 'plain', 'Reading…']);
  assert.deepEqual(bar(running('schedule')), ['read', true, 'plain', 'Reading…'], 'the day\'s own reading too');
  assert.deepEqual(bar(daily(), { asking: true }), ['read', true, 'plain', 'Reading…']);

  // Why a reading failed.
  assert.deepEqual(bar(ended('no_connection')), ['read', false, 'error', 'Not read: the AR did not answer.']);
  assert.deepEqual(bar(ended('page')), ['read', false, 'error', "Not read: the AR's page was not as expected."]);
  assert.deepEqual(bar(ended('unclear', { stopped: null })), ['read', false, 'error', "Not read: the AR's page was not as expected."]);
  assert.deepEqual(bar(ended('did_not_run')), ['read', false, 'error', 'Not read: the reading did not run.']);
  assert.deepEqual(bar(ended('not_saved')), ['read', false, 'error', 'Not read: the reading could not be saved.']);
  // A failure before the reading the tab shows is over: a phone read the AR since.
  assert.deepEqual(bar(ended('no_connection'), { readAt: '2026-12-17T09:00:00.000Z' }),
    ['read', false, 'plain', 'Read Thu, Dec 17, 5:00 PM']);

  // Nothing to read with: the way to Settings, never a button that cannot work.
  assert.deepEqual(bar(ended('refused', { login: null, stopped: 'refused' })),
    ['settings', false, 'error', 'The AR refused the login. Type it again in Settings.']);
  for (const reason of ['unclear', 'no_answer', 'unreadable']) {
    assert.deepEqual(bar(daily({ stopped: reason })),
      ['settings', false, 'error', 'AR readings have stopped. Type the AR login again in Settings.'], reason);
  }
  assert.deepEqual(bar(daily({ login: null, latest: null })), ['settings', false, 'error', 'No AR login saved.']);
  assert.deepEqual(bar(daily({ available: false, login: null, latest: null })), [null, false, 'plain', 'AR reading is off on this server.']);
  assert.deepEqual(bar(null), [null, false, 'plain', 'Read Wed, Dec 16, 9:13 AM'], 'before the server has answered: no button yet');

  // The request itself got no answer.
  assert.deepEqual(bar(daily(), { problem: 'No connection.' }), ['read', false, 'error', 'No connection.']);

  assert.deepEqual([NOT_READ.no_connection, STOPPED.refused, NO_LOGIN, NOT_AVAILABLE].every((t) => t.length <= 62), true, 'short lines');
});

// ── The tab, on the website and in the Android app ───────────────────────────

test('the website\'s AR tab: when the AR was read, and Read now', async () => {
  const r = await openTab(true);
  assert.equal(r.text('dashboard-ar-read-line'), 'Read Wed, Dec 16, 9:13 AM');
  assert.equal(r.text('dashboard-ar-read-now-web'), 'Read now');
  assert.equal(r.q('dashboard-ar-read-now-web').disabled, false);
  assert.equal(r.q('dashboard-ar-read-now'), null, 'the tablet\'s link to its live AR screen is not here');
  assert.equal(r.all('dashboard-ar-line').length, 1, 'the tab is the tablet\'s');
  assert.equal(r.text('dashboard-ar-matches'), '24 SIVs match · AR as of Tue, Dec 15');
  assert.deepEqual(server.posted, [], 'nothing is read until it is asked for');
});

test('the Android build has no bar and no Read now: its tab is as it was, and asks the server nothing more', async () => {
  const reading = { ...arPayload().reading, state: 'old', read_day: '2026-12-13', statement_as_of: '2026-12-12' };
  serve({ ar: arPayload({ reading, badge: null }) });
  const r = await openTab(false);
  assert.equal(r.q('dashboard-ar-read-bar'), null);
  assert.equal(r.q('dashboard-ar-read-now-web'), null);
  assert.equal(r.q('dashboard-ar-read-settings'), null);
  // Its own "Read AR now" opens the tablet's live AR screen, as before.
  assert.match(r.text('dashboard-ar-untrusted'), /^AR not read since Sun, Dec 13Read AR now$/);
  assert.equal(r.q('dashboard-ar-read-now').getAttribute('href'), '/incoming');
  assert.equal(server.asked.includes('/partnerkonnect/daily'), false, 'the tab does not ask about the server\'s readings');
  assert.deepEqual(server.posted, []);
});

test('Read now: asked once, "Reading…" while it runs, then the tab shows the new reading', async () => {
  const r = await openTab(true);
  await r.click('dashboard-ar-read-now-web');
  await settle();
  assert.deepEqual(server.posted, [['/partnerkonnect/daily/read', {}]]);
  assert.equal(r.text('dashboard-ar-read-line'), 'Reading…');
  assert.equal(r.q('dashboard-ar-read-now-web').disabled, true);
  // A second press while it runs asks nothing.
  await r.click('dashboard-ar-read-now-web');
  assert.equal(server.posted.length, 1);

  // The server finishes: the AR now shows nothing off.
  const before = server.asked.filter((p) => p === '/dashboard/ar').length;
  server.ar = arPayload({
    reading: { ...arPayload().reading, read_at: NEW_READ_AT, read_day: '2026-12-17', statement_as_of: '2026-12-16' },
    lines: [], badge: null,
  });
  await act(async () => { setArDailyStatus(ended('read')); });
  await settle();
  assert.equal(server.asked.filter((p) => p === '/dashboard/ar').length, before + 1, 'the tab was read again');
  assert.equal(r.text('dashboard-ar-read-line'), 'Read Thu, Dec 17, 2:05 PM');
  assert.equal(r.q('dashboard-ar-read-now-web').disabled, false);
  assert.equal(r.all('dashboard-ar-line').length, 0);
  assert.equal(r.text('dashboard-ar-clear'), '✓All 24 SIVs match · AR as of Wed, Dec 16');
  assert.equal(r.q('dashboard-tab-ar-count'), null, 'and the badge follows');
});

test('while a reading runs the bar asks the server again until it ends, then says so once', async () => {
  let ends = 0;
  const r = await openBar({ onRead: () => { ends += 1; } });
  await r.click('dashboard-ar-read-now-web');
  await settle();
  assert.equal(r.text('dashboard-ar-read-line'), 'Reading…');
  const asked = server.asked.filter((p) => p === '/partnerkonnect/daily').length;
  await settle(60);
  assert.ok(server.asked.filter((p) => p === '/partnerkonnect/daily').length > asked, 'it keeps asking');
  assert.equal(ends, 0);
  server.daily = ended('read');
  await settle(60);
  assert.equal(ends, 1);
  const done = server.asked.length;
  await settle(60);
  assert.equal(server.asked.length, done, 'and stops asking');
  assert.equal(ends, 1);
});

test('a reading someone else started (the day\'s own) shows as "Reading…", and the tab loads when it ends', async () => {
  let ends = 0;
  serve({ daily: running('schedule') });
  const r = await openBar({ onRead: () => { ends += 1; } });
  assert.equal(r.text('dashboard-ar-read-line'), 'Reading…');
  assert.equal(r.q('dashboard-ar-read-now-web').disabled, true);
  server.daily = daily({ latest: { ...ended('read').latest, started_by: 'schedule' } });
  await settle(60);
  assert.equal(ends, 1);
  assert.deepEqual(server.posted, []);
});

// ── A reading that fails says why ────────────────────────────────────────────

test('the sign-in was refused: the tab says so, and offers Settings where the login is typed again', async () => {
  const r = await openBar();
  await r.click('dashboard-ar-read-now-web');
  server.daily = ended('refused', { login: null, stopped: 'refused', failure: { day: '2026-12-17', kind: 'refused' } });
  await settle(60);
  assert.equal(r.text('dashboard-ar-read-line'), 'The AR refused the login. Type it again in Settings.');
  assert.equal(r.q('dashboard-ar-read-now-web'), null, 'no reading can start until it is typed again');
  assert.equal(r.q('dashboard-ar-read-settings').getAttribute('href'), '/settings');
});

test('the AR did not answer: one line, and Read now stays', async () => {
  const r = await openBar();
  await r.click('dashboard-ar-read-now-web');
  server.daily = ended('no_connection', { failure: { day: '2026-12-17', kind: 'no_connection' } });
  await settle(60);
  assert.equal(r.text('dashboard-ar-read-line'), 'Not read: the AR did not answer.');
  assert.equal(r.q('dashboard-ar-read-now-web').disabled, false);
});

test('no login is kept: said without pressing, with Settings; a request refused for it says the same', async () => {
  serve({ daily: daily({ login: null, latest: null }) });
  let r = await openBar();
  assert.equal(r.text('dashboard-ar-read-line'), 'No AR login saved.');
  assert.equal(r.q('dashboard-ar-read-now-web'), null);
  assert.ok(r.q('dashboard-ar-read-settings'));
  r.unmount();
  views.pop();

  // The login was removed on another device after this tab was opened.
  __resetArDailyForTest();
  serve({ read: () => { throw refused('No AR login is saved. Type it in Settings.', 'no_login', daily({ login: null, latest: null })); } });
  r = await openBar();
  await r.click('dashboard-ar-read-now-web');
  await settle();
  assert.equal(r.text('dashboard-ar-read-line'), 'No AR login saved.');
  assert.equal(r.q('dashboard-ar-read-now-web'), null);
});

test('a reading is already running: the request starts nothing, and the bar shows it running', async () => {
  serve({ read: () => { throw refused('A reading is running.', 'reading_running', running('schedule')); } });
  const r = await openBar();
  await r.click('dashboard-ar-read-now-web');
  server.daily = running('schedule');
  await settle();
  assert.equal(r.text('dashboard-ar-read-line'), 'Reading…');
  assert.equal(r.q('dashboard-ar-read-now-web').disabled, true);
});

test('the request did not reach the server: "No connection.", and nothing is left running', async () => {
  serve({ read: () => { throw new TypeError('Failed to fetch'); } });
  const r = await openBar();
  await r.click('dashboard-ar-read-now-web');
  await settle();
  assert.equal(r.text('dashboard-ar-read-line'), 'No connection.');
  assert.equal(r.q('dashboard-ar-read-now-web').disabled, false);

  // No answer in time: it may have started.
  server.read = () => { throw Object.assign(new Error('aborted'), { timedOut: true }); };
  await r.click('dashboard-ar-read-now-web');
  await settle();
  assert.equal(r.text('dashboard-ar-read-line'), 'No answer from the server. Try again.');

  // A reading that runs and ends after it leaves no old failure behind.
  await act(async () => { setArDailyStatus(running()); });
  assert.equal(r.text('dashboard-ar-read-line'), 'Reading…');
  server.daily = ended('read');
  await settle(60);
  assert.equal(r.text('dashboard-ar-read-line'), 'Read Wed, Dec 16, 9:13 AM');
});

// ── Where the login is typed ─────────────────────────────────────────────────

// React's own onChange, called with the value set (as in ar-daily-reading.test.mjs).
function type(el, value) {
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value);
    const key = Object.keys(el).find((k) => k.startsWith('__reactProps'));
    if (key && el[key]?.onChange) el[key].onChange({ target: { value } });
  });
}

test('Settings on the website has the AR daily reading row, and the login typed there is sent to the server once', async () => {
  serve({ daily: daily({ login: null, latest: null }) });
  const puts = [];
  api.put = async (path, body) => {
    puts.push([path, body]);
    server.daily = running('save');
    return server.daily;
  };
  const r = mount(h(ToastProvider, null, h(SettingsList, { userName: 'Person', website: true, native: false })));
  await settle();
  assert.equal(r.text('settings-ar-daily-state'), 'No login saved');
  type(r.q('settings-ar-daily-user'), 'MADEUP-STORE-7');
  type(r.q('settings-ar-daily-password'), 'made-up-pass-1234');
  await act(async () => {
    r.q('settings-ar-daily-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  });
  await settle();
  assert.deepEqual(puts, [['/partnerkonnect/daily/login', { user: 'MADEUP-STORE-7', password: 'made-up-pass-1234' }]]);
  assert.equal(r.text('settings-ar-daily-state'), 'Reading the AR…');
  assert.equal(r.q('settings-ar-daily-form'), null, 'what was typed is gone from the screen');
});
