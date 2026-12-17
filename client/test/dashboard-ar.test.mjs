// The Dashboard's AR tab: one list of what is off, worst first, in the wording standard
// (utils/arDashboard.js); the "N to check" badge; the status sentences; a held copy whose
// reading has turned old. The server works out every line and its order
// (server/src/lib/arDashboard.js); every Delivery No. and amount here is invented, in
// centavos.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { React, act } from './render.mjs';
import { MemoryRouter } from 'react-router-dom';
import { api } from '../src/api/client.js';
import { __resetMemoryBackend } from '../src/offline/nativeStore.js';
import { writeBackOfficeCache, __clearBackOfficeCache, DASHBOARD_CACHE, DASHBOARD_AR_CACHE } from '../src/offline/backOfficeCache.js';
import {
  arForNow, badgeWords, isArPayload, lineWords, manilaToday, notInHubWords, shownLines, showMore, statusLine, SHOW,
} from '../src/utils/arDashboard.js';
import { salesDashboardPayload } from './dashboard-fixture.mjs';

const { createRoot } = await import('react-dom/client');
const DashboardPage = (await import('../src/pages/DashboardPage.jsx')).default;

const norm = (t) => t.replace(/[  ]/g, ' ');
const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const TODAY = manilaToday();
const LATER = new Date(Date.now() + 7 * 86400000).toISOString();

const LINES = [
  { kind: 'more', day: '2026-12-11', delivery_no: '900000001', amount: 1873400, reason: 'empties' },
  { kind: 'more', day: '2026-12-12', delivery_no: '900000002', amount: 318000, reason: null },
  { kind: 'not_in_ar', day: '2026-12-10', delivery_no: '900000003', amount: 4417250 },
  { kind: 'charge', day: '2026-12-15', label: 'Late Payment Charge', amount: 150000 },
  { kind: 'not_in_hub', day: '2026-12-08', delivery_no: '900000004', amount: 19736815 },
  { kind: 'not_in_hub', day: '2026-12-11', delivery_no: '900000005', amount: 5381429 },
  { kind: 'less', day: '2026-12-12', delivery_no: '900000006', amount: 125000 },
  { kind: 'due', day: '2026-12-14', delivery_no: '900000007', ar_due: '2026-12-24', siv_due: '2026-12-21' },
];

function arPayload(o = {}) {
  return {
    today: TODAY,
    reading: {
      read_at: '2026-12-16T01:13:00.000Z', read_day: '2026-12-16', statement_as_of: '2026-12-15',
      state: 'ok', failed_on: null, old_from: LATER,
    },
    lines: LINES,
    matches: 24,
    badge: LINES.length,
    ...o,
  };
}

function renderPage() {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => { root.render(React.createElement(MemoryRouter, null, React.createElement(DashboardPage))); });
  return {
    container,
    q: (id) => container.querySelector(`[data-testid="${id}"]`),
    all: (id) => [...container.querySelectorAll(`[data-testid="${id}"]`)],
    text: (id) => norm(container.querySelector(`[data-testid="${id}"]`)?.textContent || ''),
    unmount: () => act(() => { root.unmount(); container.remove(); }),
  };
}

function serve(ar) {
  api.get = async (path) => {
    if (path === '/dashboard/ar') {
      if (ar instanceof Error) throw ar;
      return ar;
    }
    return salesDashboardPayload();
  };
}

async function openAr(r) {
  await act(async () => { r.q('dashboard-tab-ar').click(); });
  await settle();
}

let saved;
beforeEach(async () => {
  saved = { get: api.get };
  await __resetMemoryBackend();
  await __clearBackOfficeCache();
});
afterEach(() => { Object.assign(api, saved); });

test('each kind has one fixed phrase, the figure it names, and the Delivery No. under it', () => {
  const w = LINES.map(lineWords);
  assert.deepEqual(w.map((x) => norm(x.text)), [
    'Dec 11 · AR asks more · empties not taken off',
    'Dec 12 · AR asks more',
    'Dec 10 · Not in AR',
    'Dec 15 · Extra charge: Late Payment Charge',
    'Dec 8 · Not in Hub',
    'Dec 11 · Not in Hub',
    'Dec 12 · AR asks less',
    'Dec 14 · Due date differs',
  ]);
  assert.deepEqual(w.map((x) => norm(x.figure)), [
    '₱18,734.00', '₱3,180.00', '₱44,172.50', '₱1,500.00', '₱197,368.15', '₱53,814.29', '₱1,250.00',
    'AR Dec 24 · SIV Dec 21',
  ]);
  assert.equal(w[0].sub, 'Delivery No. 900000001');
  assert.equal(w[3].sub, '', 'an extra charge has no Delivery No.');
});

test('a reason tail only on "AR asks more": one tail per credit kind, never on "AR asks less"', () => {
  const tail = (reason, kind = 'more') => norm(lineWords({ kind, day: '2026-12-11', delivery_no: '1', amount: 100, reason }).text);
  assert.equal(tail('empties'), 'Dec 11 · AR asks more · empties not taken off');
  assert.equal(tail('bo'), 'Dec 11 · AR asks more · BO not taken off');
  assert.equal(tail('cancelled'), 'Dec 11 · AR asks more · Cancelled not taken off');
  assert.equal(tail('deposits'), 'Dec 11 · AR asks more · deposits not taken off');
  assert.equal(tail('returns'), 'Dec 11 · AR asks more · returns not taken off');
  assert.equal(tail(null), 'Dec 11 · AR asks more');
  assert.equal(tail('empties', 'less'), 'Dec 11 · AR asks less');
});

test('six lines, then "Show N more", which opens the rest in place', () => {
  assert.equal(SHOW, 6);
  assert.equal(shownLines(LINES).shown.length, 6);
  assert.equal(shownLines(LINES).more, 2);
  assert.equal(shownLines(LINES, true).shown.length, 8);
  assert.equal(shownLines(LINES, true).more, 0);
  assert.equal(shownLines(LINES.slice(0, 6)).more, 0);
  assert.equal(showMore(2), 'Show 2 more');
  assert.equal(badgeWords(8), '8 to check');
});

test('every status sentence, word for word', () => {
  const r = arPayload().reading;
  assert.equal(norm(statusLine(arPayload()).text), '24 SIVs match · AR as of Tue, Dec 15');
  assert.equal(statusLine(arPayload()).tone, 'ok');
  assert.equal(norm(statusLine(arPayload({ matches: 1 })).text), '1 SIV matches · AR as of Tue, Dec 15');
  assert.deepEqual(statusLine(arPayload({ lines: [], matches: 31 })), { tone: 'clear', text: norm('All 31 SIVs match · AR as of Tue, Dec 15') });
  assert.equal(norm(statusLine(arPayload({ lines: [], matches: 1 })).text), '1 SIV matches · AR as of Tue, Dec 15');
  assert.deepEqual(statusLine(arPayload({ lines: [], matches: 0 })), { tone: 'ok', text: norm('No SIVs checked yet · AR as of Tue, Dec 15') });
  assert.deepEqual(statusLine(arPayload({ reading: { ...r, state: 'old', read_day: '2026-12-13' } })),
    { tone: 'warn', text: norm('AR not read since Sun, Dec 13') });
  assert.deepEqual(statusLine(arPayload({ reading: { ...r, state: 'failed', failed_on: '2026-12-16', read_day: '2026-12-15' } })),
    { tone: 'warn', text: norm('AR reading failed on Wed, Dec 16 · last read Tue, Dec 15') });
  assert.deepEqual(statusLine(arPayload({ reading: null, lines: [], matches: 0 })), { tone: 'warn', text: 'No reading of the AR yet' });
  for (const s of [arPayload(), arPayload({ lines: [] }), arPayload({ reading: null })]) {
    assert.doesNotMatch(statusLine(s).text, /nothing/i);
  }
});

test('a held copy turns old at its old_from: it says so and loses its badge', () => {
  const at = new Date('2026-12-17T10:00:00.000Z');
  const copy = arPayload({ reading: { ...arPayload().reading, old_from: '2026-12-17T10:00:00.000Z' } });
  const now = arForNow(copy, at);
  assert.equal(now.reading.state, 'old');
  assert.equal(now.badge, null);
  assert.equal(arForNow(copy, new Date('2026-12-17T09:59:59.000Z')).badge, LINES.length);
  assert.equal(arForNow({ today: TODAY, weeks: [] }), null, 'a copy from the old money view draws no tab');
  assert.equal(isArPayload(arPayload()), true);
});

test('the AR chip carries "N to check" in amber', async () => {
  serve(arPayload());
  const r = renderPage();
  await settle();
  const badge = r.q('dashboard-tab-ar-count');
  assert.equal(norm(badge.textContent), '8 to check');
  assert.match(badge.className, /amber/);
  r.unmount();
});

test('the tab: the lines worst first, six shown, the rest opened in place, the match line under', async () => {
  serve(arPayload());
  const r = renderPage();
  await settle();
  await openAr(r);
  let rows = r.all('dashboard-ar-line');
  assert.equal(rows.length, 6);
  assert.match(norm(rows[0].textContent), /^Dec 11 · AR asks more · empties not taken offDelivery No\. 900000001₱18,734\.00$/);
  assert.equal(r.text('dashboard-ar-show-more'), 'Show 2 more');
  assert.equal(r.text('dashboard-ar-matches'), '24 SIVs match · AR as of Tue, Dec 15');
  assert.equal(r.q('dashboard-ar-untrusted'), null);
  await act(async () => { r.q('dashboard-ar-show-more').click(); });
  rows = r.all('dashboard-ar-line');
  assert.deepEqual(rows.map((x) => x.dataset.kind), LINES.map((l) => l.kind));
  assert.equal(r.q('dashboard-ar-show-more'), null);
  r.unmount();
});

test('nothing listed: the all-match line, never "Nothing wrong", and no badge', async () => {
  serve(arPayload({ lines: [], matches: 31, badge: null }));
  const r = renderPage();
  await settle();
  await openAr(r);
  assert.equal(r.text('dashboard-ar-clear'), '✓All 31 SIVs match · AR as of Tue, Dec 15');
  assert.equal(r.q('dashboard-tab-ar-count'), null);
  assert.equal(r.q('dashboard-ar-lines'), null);
  r.unmount();
});

test('a reading that cannot be trusted: said first in amber with Read AR now, no badge, no match line', async () => {
  const reading = { ...arPayload().reading, state: 'old', read_day: '2026-12-13', statement_as_of: '2026-12-12' };
  serve(arPayload({ reading, badge: null }));
  const r = renderPage();
  await settle();
  await openAr(r);
  assert.match(r.text('dashboard-ar-untrusted'), /^AR not read since Sun, Dec 13Read AR now$/);
  assert.equal(r.q('dashboard-ar-read-now').getAttribute('href'), '/incoming');
  assert.equal(r.q('dashboard-tab-ar-count'), null);
  assert.equal(r.q('dashboard-ar-matches'), null);
  assert.equal(r.q('dashboard-ar-clear'), null);
  assert.equal(r.all('dashboard-ar-line').length, 6, 'the last reading\'s lines stay under it');
  r.unmount();
});

test('never read: one amber line with Read AR now', async () => {
  serve(arPayload({ reading: null, lines: [], matches: 0, badge: null }));
  const r = renderPage();
  await settle();
  await openAr(r);
  assert.match(r.text('dashboard-ar-untrusted'), /^No reading of the AR yetRead AR now$/);
  assert.equal(r.q('dashboard-ar-clear'), null);
  r.unmount();
});

test('a held copy is painted first; one from the old money view is not', async () => {
  await writeBackOfficeCache(DASHBOARD_CACHE, salesDashboardPayload());
  await writeBackOfficeCache(DASHBOARD_AR_CACHE, { today: '2026-12-15', weeks: [], badge: { count: 2, tone: 'red' } });
  serve(new Error('offline'));
  let r = renderPage();
  await settle();
  assert.equal(r.q('dashboard-tab-ar-count'), null);
  await openAr(r);
  assert.ok(r.q('dashboard-ar-unavailable'));
  r.unmount();

  await writeBackOfficeCache(DASHBOARD_AR_CACHE, arPayload());
  r = renderPage();
  await settle();
  assert.equal(r.text('dashboard-tab-ar-count'), '8 to check');
  r.unmount();
});

test('on a phone the four chips sit two by two, so the AR chip is never off the edge', async () => {
  serve(arPayload());
  const r = renderPage();
  await settle();
  const list = r.container.querySelector('[role="tablist"]');
  assert.match(list.className, /grid-cols-2/);
  assert.match(list.className, /sm:flex/);
  r.unmount();
});

test('AR bills not in Hub yet: the count, one bill or many, none or an older answer without it', () => {
  assert.equal(notInHubWords(arPayload({ not_in_hub: 3 })), '3 AR bills not in Hub yet');
  assert.equal(notInHubWords(arPayload({ not_in_hub: 1 })), '1 AR bill not in Hub yet');
  assert.equal(notInHubWords(arPayload({ not_in_hub: 0 })), null);
  assert.equal(notInHubWords(arPayload()), null, 'an older answer has no count');
  assert.equal(notInHubWords(null), null);
});

test('the tab opens with the AR bills not in Hub yet, in amber, and To enter beside them', async () => {
  serve(arPayload({ not_in_hub: 3 }));
  const r = renderPage();
  await settle();
  await openAr(r);
  assert.equal(r.text('dashboard-ar-not-in-hub'), '3 AR bills not in Hub yetTo enter');
  assert.equal(r.q('dashboard-ar-to-enter').getAttribute('href'), '/incoming/to-enter');
  assert.match(r.q('dashboard-ar-not-in-hub').className, /amber/, 'in amber: look at this');
  const tab = r.q('dashboard-ar');
  const first = [...tab.children][0];
  assert.equal(first.dataset.testid, 'dashboard-ar-not-in-hub', 'at the top of the tab');
  assert.equal(r.all('dashboard-ar-line').length, 6, 'the lines are unchanged under it');
  assert.equal(r.text('dashboard-tab-ar-count'), '8 to check', 'the badge is unchanged');
  r.unmount();
});

test('no AR bills waiting, or an older copy without the count: no line', async () => {
  for (const ar of [arPayload({ not_in_hub: 0 }), arPayload()]) {
    serve(ar);
    const r = renderPage();
    await settle();
    await openAr(r);
    assert.equal(r.q('dashboard-ar-not-in-hub'), null);
    r.unmount();
  }
});

test('on the website: the same line and the same To enter link', async () => {
  const { default: ArPanel } = await import('../src/pages/dashboard/ArPanel.jsx');
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(React.createElement(MemoryRouter, null,
      React.createElement(ArPanel, { ar: arPayload({ not_in_hub: 2 }), website: true, onRead: () => {} })));
  });
  const line = container.querySelector('[data-testid="dashboard-ar-not-in-hub"]');
  assert.equal(norm(line.textContent), '2 AR bills not in Hub yetTo enter');
  assert.equal(container.querySelector('[data-testid="dashboard-ar-to-enter"]').getAttribute('href'), '/incoming/to-enter');
  act(() => { root.unmount(); container.remove(); });
});
