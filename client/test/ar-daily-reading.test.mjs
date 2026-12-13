// The AR daily reading on the device (offline/arDaily.js): Settings' "AR daily reading"
// row in each of its states, the typed login sent once and kept nowhere, the failed
// day's line in the Needs Attention details (and the status light), all hidden while
// "Show everything" is off — and the reading body the server saves, the phone's own.
// Every login and value here is made up.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { render as rawRender, React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { nativeStore, __resetMemoryBackend } from '../src/offline/nativeStore.js';
import { __clearOutbox, listRecords } from '../src/offline/outbox.js';
import { markOnline, stopReachabilityWatcher, __resetStatusState } from '../src/offline/status.js';
import { setShowEverything, __resetShowEverythingForTest } from '../src/config/showEverything.js';
import {
  __resetArDailyForTest, refreshArDaily, NOT_OFFERED,
} from '../src/offline/arDaily.js';
import { __clearBackOfficeCache } from '../src/offline/backOfficeCache.js';
import { buildReading } from '../src/offline/partnerKonnectReadings.js';
import { parseStatement, parseOffsetting, READER_SPECS } from '../src/utils/partnerKonnect.js';
import { readerScript } from '../src/pages/incoming/partnerkonnect/pageReader.js';
import { JSDOM } from 'jsdom';
import { paymentPage, offsettingPage, SAMPLE_ROWS, SAMPLE_TOTALS, SAMPLE_OFFSETS } from './fixtures/partnerKonnectPages.mjs';

const require = createRequire(import.meta.url);
const ArDailyReadingRow = (await import('../src/pages/settings/ArDailyReadingRow.jsx')).default;
const SettingsList = (await import('../src/pages/settings/SettingsList.jsx')).default;
const NeedsAttentionModal = (await import('../src/components/pos/NeedsAttentionModal.jsx')).default;
const { StatusLightButton, lightStatus } = await import('../src/components/layout/StatusLight.jsx');

const h = React.createElement;
const settle = () => act(async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0)); });

const USER = 'MADEUP-STORE-7';
const PASSWORD = 'made-up-pass-1234';

const mounted = [];
function render(element) {
  const view = rawRender(h(ToastProvider, null, element));
  let live = true;
  const unmount = () => { if (live) { live = false; view.unmount(); } };
  mounted.push(unmount);
  return { ...view, unmount };
}
const q = (view, id) => view.container.querySelector(`[data-testid="${id}"]`);

// React's own onChange, called with the value set: jsdom's input event does not reach
// React's change plugin here (same as siv-entry.test.mjs).
function type(el, value) {
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value);
    const key = Object.keys(el).find((k) => k.startsWith('__reactProps'));
    if (key && el[key]?.onChange) el[key].onChange({ target: { value } });
  });
}

const SAVED_AT = '2026-12-14T02:10:00.000Z';
const status = (over = {}) => ({
  available: true, reason: null, login: null, stopped: null, latest: null, failure: null, ...over,
});
const saved = (over = {}) => status({
  login: { saved_at: SAVED_AT, saved_by_name: 'Josie' },
  latest: { started_by: 'save', day: '2026-12-14', result: 'read', running: false, read_at: '2026-12-14T02:10:05.000Z', document_count: 9 },
  ...over,
});

let saved_;
let answers;
let calls;
beforeEach(async () => {
  __resetMemoryBackend();
  await __clearOutbox();
  await __clearBackOfficeCache();
  __resetStatusState();
  markOnline();
  __resetShowEverythingForTest();
  __resetArDailyForTest();
  await setShowEverything(true);
  saved_ = { get: api.get, put: api.put, del: api.del };
  calls = [];
  answers = { daily: () => status() };
  api.get = async (path) => {
    calls.push(['GET', path]);
    if (path === '/partnerkonnect/daily') return answers.daily();
    return [];
  };
  api.put = async (path, body) => {
    calls.push(['PUT', path, body]);
    return answers.put ? answers.put(body) : saved({ latest: { started_by: 'save', day: '2026-12-14', result: null, running: true } });
  };
  api.del = async (path) => { calls.push(['DELETE', path]); return status(); };
});
const setOnLine = (value) => Object.defineProperty(navigator, 'onLine', { value, configurable: true });

afterEach(() => {
  while (mounted.length) mounted.pop()();
  setOnLine(true);
  Object.assign(api, saved_);
  stopReachabilityWatcher();
  __resetStatusState();
});

const httpError = (code) => Object.assign(new Error(`Request failed (${code})`), { status: code });

// What the server answers once the daily reading has stopped itself (lib/arDaily/job.js
// dailyStatus): a refused or unreadable login is forgotten (login: null); after an
// unclear answer or no answer the login is kept. The failure is the stopping attempt's.
const finished = (result) => ({ started_by: 'schedule', day: '2026-12-14', result, running: false, read_at: null, document_count: null });
const STOPPED = {
  refused: () => status({ stopped: 'refused', latest: finished('refused'), failure: { day: '2026-12-14', kind: 'refused' } }),
  unclear: () => saved({ stopped: 'unclear', latest: finished('unclear'), failure: { day: '2026-12-14', kind: 'page' } }),
  no_answer: () => saved({ stopped: 'no_answer', latest: finished('no_connection'), failure: { day: '2026-12-14', kind: 'no_connection' } }),
  unreadable: () => status({ stopped: 'unreadable', latest: finished('login_unreadable'), failure: { day: '2026-12-14', kind: 'login_unreadable' } }),
};
const STOPPED_LINES = {
  refused: 'Mon, Dec 14: the daily reading has stopped (the AR refused the password). Type the AR login again in Settings, AR daily reading',
  unclear: 'Mon, Dec 14: the daily reading has stopped (the AR gave no clear answer to the sign-in). Type the AR login again in Settings, AR daily reading',
  no_answer: 'Mon, Dec 14: the daily reading has stopped (the AR did not answer the sign-in). Type the AR login again in Settings, AR daily reading',
  unreadable: 'Mon, Dec 14: the daily reading has stopped (the saved AR login can no longer be read). Type the AR login again in Settings, AR daily reading',
};

// ── Settings: the row in each state ──────────────────────────────────────────

test('not available: an older server, and a server with no secret', async () => {
  answers.daily = () => { throw httpError(404); };
  let view = render(h(ArDailyReadingRow));
  await settle();
  assert.equal(q(view, 'settings-ar-daily-state').textContent, 'Not available on this server');
  assert.equal(q(view, 'settings-ar-daily-form'), null);
  view.unmount();

  __resetArDailyForTest();
  answers.daily = () => status({ available: false, reason: 'no_secret' });
  view = render(h(ArDailyReadingRow));
  await settle();
  assert.equal(q(view, 'settings-ar-daily-state').textContent, 'Not available on this server');
  assert.equal(q(view, 'settings-ar-daily-form'), null);
  assert.equal(q(view, 'settings-ar-daily-replace'), null);
});

test('none saved: labelled User ID and Password; saving sends once, drops what was typed, and keeps it nowhere', async () => {
  const view = render(h(ArDailyReadingRow, { pollMs: 10 }));
  await settle();
  assert.equal(q(view, 'settings-ar-daily-state').textContent, 'No login saved');
  const form = q(view, 'settings-ar-daily-form');
  assert.match(form.textContent, /User ID/);
  assert.match(form.textContent, /Password/);
  assert.equal(q(view, 'settings-ar-daily-password').type, 'password');
  assert.equal(q(view, 'settings-ar-daily-save').disabled, true);

  type(q(view, 'settings-ar-daily-user'), USER);
  type(q(view, 'settings-ar-daily-password'), PASSWORD);
  assert.equal(q(view, 'settings-ar-daily-save').disabled, false);

  let reads = 0;
  answers.daily = () => {
    reads += 1;
    return reads < 2
      ? saved({ latest: { started_by: 'save', day: '2026-12-14', result: null, running: true } })
      : saved();
  };
  view.click(q(view, 'settings-ar-daily-save'));
  await settle();

  const puts = calls.filter((c) => c[0] === 'PUT');
  assert.equal(puts.length, 1, 'sent once');
  assert.equal(puts[0][1], '/partnerkonnect/daily/login');
  assert.deepEqual(puts[0][2], { user: USER, password: PASSWORD });

  // While the server reads, the row says so and asks again until it is done.
  for (let i = 0; i < 20 && /Reading/.test(q(view, 'settings-ar-daily-state').textContent); i++) {
    await act(() => new Promise((r) => setTimeout(r, 15)));
    await settle();
  }
  assert.match(q(view, 'settings-ar-daily-state').textContent, /^Login saved .+ by Josie$/);
  assert.match(q(view, 'settings-ar-daily-latest').textContent, /^Read /);
  assert.ok(q(view, 'settings-ar-daily-replace'));
  assert.ok(q(view, 'settings-ar-daily-remove'));
  assert.equal(q(view, 'settings-ar-daily-form'), null, 'the form is gone, and what was typed with it');

  // Never in the outbox, never in device storage, never on screen.
  assert.deepEqual(await listRecords(), []);
  const stored = JSON.stringify(await Promise.all((await nativeStore.keysWithPrefix('')).map((k) => nativeStore.getString(k))));
  assert.equal(stored.includes(PASSWORD), false);
  assert.equal(stored.includes(USER), false);
  assert.equal(view.container.innerHTML.includes(PASSWORD), false);
  assert.equal(view.container.innerHTML.includes(USER), false);
});

test('the typed values leave the screen the moment Save is tapped', async () => {
  let release;
  answers.put = () => new Promise((resolve) => { release = () => resolve(saved()); });
  const view = render(h(ArDailyReadingRow));
  await settle();
  type(q(view, 'settings-ar-daily-user'), USER);
  type(q(view, 'settings-ar-daily-password'), PASSWORD);
  view.click(q(view, 'settings-ar-daily-save'));
  await settle();
  assert.equal(q(view, 'settings-ar-daily-state').textContent, 'Saving…');
  assert.equal(view.container.innerHTML.includes(PASSWORD), false, 'gone while the answer is still coming');
  assert.equal(view.container.innerHTML.includes(USER), false);
  release();
  await settle();
  assert.match(q(view, 'settings-ar-daily-state').textContent, /^Login saved/);
});

test('refused: says the AR refused it, to check it on the AR\'s own page, and asks again', async () => {
  answers.daily = STOPPED.refused;
  const view = render(h(ArDailyReadingRow));
  await settle();
  assert.equal(q(view, 'settings-ar-daily-state').textContent,
    "The AR refused this login. Check it on the AR's own page, then type it again.");
  assert.ok(q(view, 'settings-ar-daily-form'), 'a form to type it again');
});

test('a changed secret asks for the login again; an unclear answer or none says it stopped', async () => {
  answers.daily = STOPPED.unreadable;
  let view = render(h(ArDailyReadingRow));
  await settle();
  assert.equal(q(view, 'settings-ar-daily-state').textContent, 'Type the AR login again.');
  assert.ok(q(view, 'settings-ar-daily-form'));
  view.unmount();

  for (const cause of ['unclear', 'no_answer']) {
    __resetArDailyForTest();
    answers.daily = STOPPED[cause];
    view = render(h(ArDailyReadingRow));
    await settle();
    assert.equal(q(view, 'settings-ar-daily-latest').textContent, STOPPED_LINES[cause]);
    assert.ok(q(view, 'settings-ar-daily-replace'));
    view.unmount();
  }
});

test('saved: Replace opens the form with Cancel; Remove takes the login off the server', async () => {
  answers.daily = () => saved();
  const view = render(h(ArDailyReadingRow));
  await settle();
  view.click(q(view, 'settings-ar-daily-replace'));
  assert.ok(q(view, 'settings-ar-daily-form'));
  view.click(q(view, 'settings-ar-daily-cancel'));
  assert.equal(q(view, 'settings-ar-daily-form'), null);
  view.click(q(view, 'settings-ar-daily-remove'));
  await settle();
  assert.deepEqual(calls.filter((c) => c[0] === 'DELETE'), [['DELETE', '/partnerkonnect/daily/login']]);
  assert.equal(q(view, 'settings-ar-daily-state').textContent, 'No login saved');
});

test('after a refused stop, Settings offers Remove, and Remove clears the Needs Attention line', async () => {
  answers.daily = STOPPED.refused;
  const row = render(h(ArDailyReadingRow));
  const light = render(h(StatusLightButton));
  await settle();
  assert.equal(q(row, 'settings-ar-daily-replace'), null, 'nothing kept to replace');
  assert.ok(q(row, 'settings-ar-daily-form'), 'still a form to type it again');
  assert.equal(q(light, 'status-light').dataset.tone, 'red');

  row.click(q(row, 'settings-ar-daily-remove'));
  await settle();
  assert.deepEqual(calls.filter((c) => c[0] === 'DELETE'), [['DELETE', '/partnerkonnect/daily/login']]);
  assert.equal(q(row, 'settings-ar-daily-state').textContent, 'No login saved');
  assert.equal(q(row, 'settings-ar-daily-remove'), null);
  assert.equal(q(light, 'status-light').dataset.tone, 'green', 'the line is gone');
});

test('Settings shows the row only with Show everything on, apart from the one-tap row', async () => {
  await setShowEverything(false);
  let view = render(h(SettingsList, { userName: 'Josie', userId: 2, native: false }));
  await settle();
  assert.equal(q(view, 'settings-ar-daily'), null);
  assert.equal(calls.filter((c) => c[1] === '/partnerkonnect/daily').length, 0, 'nothing asked of the server');
  view.unmount();

  await setShowEverything(true);
  view = render(h(SettingsList, { userName: 'Josie', userId: 2, native: false }));
  await settle();
  assert.ok(q(view, 'settings-ar-daily'));
  assert.match(q(view, 'settings-ar-daily').textContent, /^AR daily reading/);
});

// ── Needs Attention: the failed day ──────────────────────────────────────────

const LINES = {
  no_connection: 'Mon, Dec 14: no connection to the AR',
  refused: 'Mon, Dec 14: the AR refused the password',
  page: "Mon, Dec 14: the AR's page was not as expected",
  did_not_run: 'Mon, Dec 14: the daily reading did not run',
  login_unreadable: 'Mon, Dec 14: the saved AR login could not be read',
};

for (const [kind, line] of Object.entries(LINES)) {
  test(`Needs Attention names the day and the kind: ${kind}`, async () => {
    answers.daily = () => saved({ failure: { day: '2026-12-14', kind } });
    const view = render(h(NeedsAttentionModal, { onClose: () => {} }));
    await settle();
    assert.equal(q(view, 'attention-ar-daily-line').textContent, line);
    assert.equal(view.container.querySelector('#attention-list-title').textContent.trim(), 'Needs Attention (1)');
    assert.equal(/No receipts need attention/.test(view.text()), false);
    assert.equal(/₱/.test(q(view, 'attention-ar-daily').textContent), false, 'no amounts');
  });
}

for (const cause of Object.keys(STOPPED)) {
  test(`stopped (${cause}): Needs Attention and the light say it has stopped and the login must be typed again`, async () => {
    answers.daily = STOPPED[cause];
    const light = render(h(StatusLightButton));
    await settle();
    assert.equal(q(light, 'status-light').dataset.tone, 'red');
    light.click(q(light, 'status-light'));
    await settle();
    const line = q(light, 'attention-ar-daily-line').textContent;
    assert.equal(line, STOPPED_LINES[cause]);
    assert.equal(/no connection|page was not as expected/.test(line), false, 'never a plain failure while nothing will run again');
  });
}

test('stopped with no failed day on record: still said, and the light still red', async () => {
  answers.daily = () => saved({ stopped: 'no_answer' });
  const light = render(h(StatusLightButton));
  await settle();
  assert.equal(q(light, 'status-light').dataset.tone, 'red');
  light.click(q(light, 'status-light'));
  await settle();
  assert.equal(q(light, 'attention-ar-daily-line').textContent,
    'The daily reading has stopped (the AR did not answer the sign-in). Type the AR login again in Settings, AR daily reading');
});

test('the line is hidden, and the light unchanged, with Show everything off', async () => {
  await setShowEverything(false);
  answers.daily = () => saved({ failure: { day: '2026-12-14', kind: 'no_connection' } });
  const modal = render(h(NeedsAttentionModal, { onClose: () => {} }));
  const light = render(h(StatusLightButton));
  await settle();
  assert.equal(q(modal, 'attention-ar-daily'), null);
  assert.equal(q(light, 'status-light').dataset.tone, 'green');
  assert.equal(calls.filter((c) => c[1] === '/partnerkonnect/daily').length, 0);
});

test('the light turns red for a failed day, and goes back once a later reading is in', async () => {
  answers.daily = () => saved({ failure: { day: '2026-12-14', kind: 'did_not_run' } });
  const light = render(h(StatusLightButton));
  await settle();
  assert.equal(q(light, 'status-light').dataset.tone, 'red');
  light.click(q(light, 'status-light'));
  await settle();
  assert.equal(q(light, 'attention-ar-daily-line').textContent, LINES.did_not_run);

  answers.daily = () => saved();
  await act(() => refreshArDaily());
  await settle();
  assert.equal(q(light, 'attention-ar-daily'), null, 'gone after a later reading');
  assert.equal(q(light, 'status-light').dataset.tone, 'green');
});

test('offline, the light stays orange Offline over a failed day, and a tap opens the connection popup', async () => {
  setOnLine(false);
  answers.daily = () => saved({ failure: { day: '2026-12-14', kind: 'page' } });
  const light = render(h(StatusLightButton));
  await settle();
  assert.equal(q(light, 'status-light').dataset.tone, 'orange');
  assert.equal(q(light, 'status-light').getAttribute('aria-label'), 'Connection status: Offline');
  light.click(q(light, 'status-light'));
  await settle();
  assert.ok(q(light, 'status-light-popup'), 'the same connection and sync popup as before');
  assert.equal(q(light, 'attention-ar-daily'), null);
});

test('the light: the daily reading counts only while online; receipts needing attention outrank offline as before', () => {
  assert.deepEqual(lightStatus({ isOnline: true, arAttention: true }), { tone: 'red', label: '1 needs attention' });
  assert.deepEqual(lightStatus({ isOnline: true, needsAttentionCount: 1, arAttention: true }), { tone: 'red', label: '2 need attention' });
  assert.deepEqual(lightStatus({ isOnline: false, arAttention: true, waitingCount: 2 }), { tone: 'orange', label: 'Offline · 2 waiting' });
  assert.deepEqual(lightStatus({ isOnline: false, needsAttentionCount: 2 }), { tone: 'red', label: '2 need attention' });
  assert.deepEqual(lightStatus({ isOnline: false, needsAttentionCount: 2, arAttention: true }), { tone: 'red', label: '2 need attention' },
    'offline, only the receipts count, exactly as before');
});

test('offline, the last answer held on this device is shown', async () => {
  answers.daily = () => saved({ failure: { day: '2026-12-14', kind: 'page' } });
  await refreshArDaily();
  __resetArDailyForTest();
  answers.daily = () => { throw new TypeError('Failed to fetch'); };
  const view = render(h(NeedsAttentionModal, { onClose: () => {} }));
  await settle();
  assert.equal(q(view, 'attention-ar-daily-line').textContent, "Mon, Dec 14: the AR's page was not as expected");
});

test('an older server answers 404: not available, and no line', async () => {
  answers.daily = () => { throw httpError(404); };
  await refreshArDaily();
  const view = render(h(NeedsAttentionModal, { onClose: () => {} }));
  await settle();
  assert.equal(q(view, 'attention-ar-daily'), null);
  assert.deepEqual(NOT_OFFERED.failure, null);
});

// ── The body the server saves is the phone's ─────────────────────────────────

test('the server builds the same reading body from a reading as the phone does', () => {
  const { readingBody } = require('../../server/src/lib/arDaily/readingBody.js');
  const read = (html, url, specs) => JSON.parse(new JSDOM(html, { url, runScripts: 'outside-only' }).window.eval(readerScript(specs)));
  const statement = parseStatement(read(
    paymentPage({ asOf: '12/01/26', rows: SAMPLE_ROWS, totals: SAMPLE_TOTALS }),
    'https://partnerkonnect.ccbp.com.ph/arssc_new/meps_ar_payment.aspx', { statement: READER_SPECS.statement },
  ));
  const offsetting = parseOffsetting(read(
    offsettingPage({ records: SAMPLE_OFFSETS }),
    'https://partnerkonnect.ccbp.com.ph/arssc_new/meps_ar_offsetting_summ.aspx', { offsetting: READER_SPECS.offsetting },
  ));
  assert.equal(statement.ok, true);
  const readAt = new Date('2026-12-14T08:30:00Z');
  for (const off of [offsetting, null, { outcome: 'failed', failure_reason: 'The AR took too long', records: [] }]) {
    const phone = buildReading({ statement, offsetting: off, readAt, deviceKey: null });
    const server = readingBody({ statement, offsetting: off, readAt, requestKey: phone.request_key });
    assert.deepEqual(server, phone);
  }
  const failed = { ok: false, reason: 'The statement has more than one page' };
  const phone = buildReading({ statement: failed, readAt, deviceKey: null });
  assert.deepEqual(readingBody({ statement: failed, readAt, requestKey: phone.request_key }), phone);
});
