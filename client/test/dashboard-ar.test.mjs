// The Dashboard's AR tab (grill.md Q1–Q12, call A): the fourth chip and its past-due
// badge, the tab's cards in each state, the weekly history's pager, and the held copy of
// an earlier day losing its day-dependent words. The server works out every figure
// (server/src/lib/arDashboard.js); every amount here is invented, in centavos.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { React, act } from './render.mjs';
import { MemoryRouter } from 'react-router-dom';
import { api } from '../src/api/client.js';
import { __resetMemoryBackend } from '../src/offline/nativeStore.js';
import { writeBackOfficeCache, __clearBackOfficeCache, DASHBOARD_CACHE, DASHBOARD_AR_CACHE } from '../src/offline/backOfficeCache.js';
import {
  arForToday, closedLine, isArPayload, manilaToday, weekLabel, weekPage,
} from '../src/utils/arDashboard.js';
import { salesDashboardPayload } from './dashboard-fixture.mjs';

const { createRoot } = await import('react-dom/client');
const DashboardPage = (await import('../src/pages/DashboardPage.jsx')).default;

const norm = (t) => t.replace(/[\u00a0\u202f]/g, " ");
const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const TODAY = manilaToday();

function arPayload(o = {}) {
  return {
    today: TODAY,
    reading: { read_at: '2026-12-15T10:30:00.000Z', statement_as_of: '2026-12-14', old: false, why: null },
    known: true,
    still_to_pay: { count: 9, total: 4567800 },
    not_in_hub: { count: 1, total: 12300 },
    week: { pay_by: '2026-12-18', due_to: '2026-12-22', closed: [], count: 5, total: 2345600 },
    next_week: { pay_by: '2026-12-23', count: 2, total: 456700 },
    past_due: { count: 2, total: 34500, tone: 'red' },
    unapplied: false,
    badge: { count: 2, tone: 'red' },
    last_payment: { amount: 1111100, doc_date: '2026-12-11' },
    weeks: [
      { week: '2026-12-07', billed: 3000000, paid: 1111100, current: false },
      { week: '2026-12-14', billed: 800000, paid: 0, current: true },
    ],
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

test('the AR chip carries a red "past due" badge when a bill has gone late', async () => {
  serve(arPayload());
  const r = renderPage();
  await settle();
  const badge = r.q('dashboard-tab-ar-count');
  assert.equal(norm(badge.textContent), '2 past due');
  assert.equal(badge.dataset.tone, 'red');
  assert.match(badge.className, /red/);
  r.unmount();
});

test('the tab: still to pay, to pay by the week\'s last banking day, past due, next week, last payment', async () => {
  serve(arPayload());
  const r = renderPage();
  await settle();
  await openAr(r);
  assert.equal(r.q('dashboard-panel-ar').hidden, false);
  assert.match(r.text('dashboard-ar-owed'), /Still to pay9 bills on the ARAR as of Mon, Dec 14₱45,678\.00/);
  assert.match(r.text('dashboard-ar-not-in-hub'), /1 not in Hub₱123\.00/);
  const week = r.text('dashboard-ar-week');
  assert.match(week, /To pay by Fri, Dec 18/);
  assert.match(week, /Due up to Tue, Dec 22/);
  assert.match(week, /₱23,456\.00/);
  assert.match(r.text('dashboard-ar-past-due'), /2 past due₱345\.00/);
  assert.equal(r.q('dashboard-ar-past-due').dataset.tone, 'red');
  assert.equal(r.text('dashboard-ar-next-week'), 'Next week · by Wed, Dec 23 · ₱4,567.00 · 2 bills');
  assert.equal(r.text('dashboard-ar-last-payment'), 'Last payment ₱11,111.00 · Fri, Dec 11 · already deducted');
  assert.equal(r.q('dashboard-ar-read-now'), null, 'no Read AR now while the reading is fresh');
  // The page's own "as of" line does not claim the AR figures are from this morning.
  assert.match(norm(r.container.textContent), /Sales and products · as of/);
  r.unmount();
});

test('amber with "payment not applied yet" while the AR holds a payment it has not applied (Q7b)', async () => {
  serve(arPayload({ unapplied: true, past_due: { count: 1, total: 500, tone: 'amber' }, badge: { count: 1, tone: 'amber' } }));
  const r = renderPage();
  await settle();
  assert.match(r.q('dashboard-tab-ar-count').className, /amber/);
  await openAr(r);
  assert.match(r.text('dashboard-ar-past-due'), /1 past due₱5\.00payment not applied yet/);
  r.unmount();
});

test('an old reading: the pill says "old", a Read AR now link, past due not red, no badge (call A)', async () => {
  serve(arPayload({
    reading: { read_at: '2026-12-15T10:30:00.000Z', statement_as_of: '2026-12-14', old: true, why: 'late' },
    past_due: { count: 6, total: 99900, tone: 'grey' },
    badge: null,
  }));
  const r = renderPage();
  await settle();
  assert.equal(r.q('dashboard-tab-ar-count'), null);
  await openAr(r);
  assert.equal(r.text('dashboard-ar-as-of'), 'AR as of Mon, Dec 14 · old');
  assert.match(r.q('dashboard-ar-as-of').className, /amber/);
  const link = r.q('dashboard-ar-read-now');
  assert.equal(link.textContent, 'Read AR now');
  assert.equal(link.getAttribute('href'), '/incoming');
  assert.equal(r.q('dashboard-ar-past-due').dataset.tone, 'grey');
  assert.doesNotMatch(r.q('dashboard-ar-past-due').innerHTML, /red/);
  r.unmount();
});

test('a closed day this week gets its one line', async () => {
  serve(arPayload({ week: { pay_by: '2026-12-23', due_to: '2026-12-28', count: 1, total: 100,
    closed: [{ day: '2026-12-24', name: 'Christmas Eve' }, { day: '2026-12-25', name: 'Christmas Day' }] } }));
  const r = renderPage();
  await settle();
  await openAr(r);
  assert.equal(r.text('dashboard-ar-closed'), 'Banks closed Thu, Dec 24 and Fri, Dec 25');
  assert.match(r.text('dashboard-ar-week'), /To pay by Wed, Dec 23/);
  r.unmount();
});

test('checkboxes not read yet, and before the first reading', async () => {
  serve(arPayload({ known: false, still_to_pay: null, not_in_hub: null, week: null, next_week: null, past_due: null, badge: null }));
  let r = renderPage();
  await settle();
  await openAr(r);
  assert.match(r.text('dashboard-ar-not-known'), /Which bills are still to pay shows from the next reading of the AR/);
  assert.equal(r.q('dashboard-ar-week'), null);
  r.unmount();

  serve(arPayload({ reading: null, known: false, still_to_pay: null, week: null, past_due: null, badge: null, last_payment: null, weeks: [] }));
  r = renderPage();
  await settle();
  await openAr(r);
  assert.match(r.text('dashboard-ar-none'), /No reading of the AR yet\.Read AR now/);
  r.unmount();
});

test('no past due: no line, no badge', async () => {
  serve(arPayload({ past_due: { count: 0, total: 0, tone: 'red' }, badge: null }));
  const r = renderPage();
  await settle();
  assert.equal(r.q('dashboard-tab-ar-count'), null);
  await openAr(r);
  assert.equal(r.q('dashboard-ar-past-due'), null);
  r.unmount();
});

test('a held copy from an earlier day keeps its amounts but never its "by" or past due', async () => {
  await writeBackOfficeCache(DASHBOARD_CACHE, salesDashboardPayload());
  await writeBackOfficeCache(DASHBOARD_AR_CACHE, arPayload({ today: '2020-01-01' }));
  api.get = async () => { throw new TypeError('Failed to fetch'); };
  const r = renderPage();
  await settle();
  assert.equal(r.q('dashboard-tab-ar-count'), null, 'no badge from yesterday\'s past due');
  await openAr(r);
  assert.match(r.text('dashboard-ar-owed-total'), /₱45,678\.00/);
  assert.match(r.text('dashboard-ar-week'), /Shows when online/);
  assert.equal(r.q('dashboard-ar-past-due'), null);
  r.unmount();
});

test('billed and paid by week: this week amber and still counting, eight weeks a page', async () => {
  const weeks = Array.from({ length: 10 }, (_, i) => {
    const d = new Date(Date.UTC(2026, 9, 5 + 7 * i)).toISOString().slice(0, 10);
    return { week: d, billed: 100000 * (i + 1), paid: i === 9 ? 0 : 50000, current: i === 9 };
  });
  serve(arPayload({ weeks }));
  const r = renderPage();
  await settle();
  await openAr(r);
  const bars = r.container.querySelectorAll('[data-testid="dashboard-ar-week-bar"]');
  assert.equal(bars.length, 8);
  assert.equal(bars[7].dataset.current, 'true');
  const rows = r.container.querySelectorAll('[data-testid="dashboard-ar-week-row"]');
  assert.match(norm(rows[0].textContent), /Still counting/);
  assert.match(norm(rows[0].textContent), /Paid—/);
  assert.equal(r.q('dashboard-ar-weeks-next').disabled, true);
  await act(async () => { r.q('dashboard-ar-weeks-prev').click(); });
  assert.equal(r.container.querySelectorAll('[data-testid="dashboard-ar-week-bar"]').length, 2);
  assert.equal(r.q('dashboard-ar-weeks-prev').disabled, true);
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

test('helpers: paging, week labels, the closed-day line, a copy of an earlier day', () => {
  const ws = Array.from({ length: 10 }, (_, i) => ({ week: String(i) }));
  assert.deepEqual(weekPage(ws, 0).weeks.map((w) => w.week), ['2', '3', '4', '5', '6', '7', '8', '9']);
  assert.deepEqual(weekPage(ws, 1).weeks.map((w) => w.week), ['0', '1']);
  assert.equal(weekPage(ws, 5).page, 1);
  assert.equal(weekPage([], 0).pages, 1);
  assert.equal(weekLabel('2026-12-07'), 'Dec 7 – 13');
  assert.equal(weekLabel('2026-12-28'), 'Dec 28 – Jan 3');
  assert.equal(closedLine([{ day: '2026-12-25', name: 'Christmas Day' }]), 'Fri, Dec 25 · Christmas Day · banks closed');
  assert.equal(closedLine([]), '');
  const old = arForToday(arPayload({ today: '2026-12-15' }), '2026-12-16');
  assert.equal(old.stale, true);
  assert.equal(old.week, null);
  assert.equal(old.badge, null);
  assert.equal(arForToday(arPayload({ today: '2026-12-16' }), '2026-12-16').stale, false);
  assert.equal(isArPayload(salesDashboardPayload()), false);
  assert.equal(arForToday(salesDashboardPayload(), '2026-12-16'), null);
});
