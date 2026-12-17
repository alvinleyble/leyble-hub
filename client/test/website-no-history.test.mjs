// ADR 0027 #15 — the website has no first setup and keeps no order history: it opens at
// once after sign-in, every order screen shows the server's answer, nothing about an
// order is written to the browser, nothing is downloaded at a start or on a reconnect,
// and what an earlier build left there is removed. Each website path is driven through its explicit `website` argument (the
// switch reads off under the test loader), and each has its Android side pinned unchanged:
// first setup still gates, the history still downloads, deltas still run.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { AuthProvider } from '../src/context/AuthContext.jsx';
import { nativeStore, __resetMemoryBackend, removeWebsiteCopies } from '../src/offline/nativeStore.js';
import {
  SYNC_STATE_KEY, RECEIPT_PREFIX, ORDER_INDEX_PREFIX, PRODUCTS_KEY, CUSTOMERS_KEY, PERSONNEL_KEY,
  DRAFTS_KEY, SESSION_KEY, REMEMBERED_ACCOUNTS_KEY, WHATS_NEW_SEEN_KEY,
} from '../src/offline/keys.js';
import { __resetIssuance } from '../src/offline/station.js';
import { __clearOutbox } from '../src/offline/outbox.js';
import {
  runSync, pollOrderDelta, isFirstSetup, getSyncState, getSyncSnapshot,
  __resetSyncState,
} from '../src/offline/sync.js';
import {
  putReceipt, putOrderSnapshot, getReceipt, listReceipts, __clearReceipts,
} from '../src/offline/receiptHistory.js';
import { startOfflineCore, stopOfflineCore } from '../src/offline/index.js';
import { refreshApp } from '../src/offline/refresh.js';
import { handleStaleOrderWrite } from '../src/pages/orders/orderConcurrency.js';
import { websiteNetworkFailure, WEBSITE_NO_CONNECTION_READ_MESSAGE } from '../src/config/website.js';
import { formatConnectionError } from '../src/utils/errors.js';

const { MemoryRouter, Routes, Route } = await import('react-router-dom');
const { createRoot } = await import('react-dom/client');
const { AppRoutes } = await import('../src/App.jsx');
const OrdersPage = (await import('../src/pages/orders/OrdersPage.jsx')).default;
const OrderDetailPage = (await import('../src/pages/orders/OrderDetailPage.jsx')).default;
const OrderCreateModal = (await import('../src/pages/orders/OrderCreateModal.jsx')).default;
const FirstSetupGateScreen = (await import('../src/components/setup/FirstSetupGateScreen.jsx')).default;
// The held-copy line, as the website once worded it and as the shared banner does.
const SAYS_HELD_COPY = /last copy held|Viewing offline data|Last updated/;

const settle = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

const ANA = { id: 41, email: 'ana@example.com', full_name: 'Ana', role: 'admin' };
const PRODUCTS = [
  { id: 1, name: 'Cola 200ml', sku: 'C-8', category: 'Softdrinks', unit: 'cs',
    base_wholesale_price: 300, units_per_case: 24, is_active: true, updated_at: '2026-08-20T00:00:00.000Z' },
  // On no order below: a screen showing it can only have it from the product list.
  { id: 2, name: 'Lemon Soda 1.5L', sku: 'L-15', category: 'Softdrinks', unit: 'cs',
    base_wholesale_price: 420, units_per_case: 12, is_active: true, updated_at: '2026-08-20T00:00:00.000Z' },
];
const CUSTOMERS = [{ id: 5, name: 'Corner Store', customer_type: 'regular', is_active: true,
  updated_at: '2026-08-20T00:00:00.000Z' }];

const order = (id, overrides = {}) => ({
  id,
  receipt_number: null,
  revision: '1',
  created_at: `2026-08-${String(10 + (id % 18)).padStart(2, '0')}T02:00:00.000Z`,
  updated_at: `2026-08-${String(10 + (id % 18)).padStart(2, '0')}T02:00:00.000Z`,
  status: 'pending',
  customer_id: 5,
  customer_name: `Customer ${id}`,
  order_type: 'delivery',
  total_amount: 300,
  adjustment: 0,
  items: [{ id: id * 10, product_id: 1, product_name: 'Cola 200ml', sku: 'C-8', unit: 'cs',
    quantity: 1, unit_price: 300, unit_deposit_fee: 0, units_per_case: 24,
    requires_bottle_return: false, bottles_returned: 0 }],
  personnel: [],
  ...overrides,
});

// A failed read as api/client.js hands it to a screen on the website: the tablet's
// wording in `friendlyMessage`, then the website's own (config/website.js).
const failure = (err) => {
  err.friendlyMessage = formatConnectionError(err);
  return websiteNetworkFailure(err, { write: false });
};
// A read that never reached the server.
const noConnection = () => failure(new TypeError('Failed to fetch'));
// A read the server answered with its own reason.
const answered = (status, reason) => () => failure(Object.assign(new Error(reason), { status, data: { error: reason } }));

let saved = {};
let asked;
// Requests a test left unanswered. Let go at the end, so a tablet-style download one test
// started is not still "running" in the next.
let hung = [];
const letGo = (error = () => new Error('Failed to fetch')) => { for (const reject of hung.splice(0)) reject(error()); };

/**
 * A stand-in server. Records every path asked for; `orders` is what it holds. The
 * history endpoint pages newest-first (back) or oldest-first (forward), as the real one.
 * `down` fails every read and `failing` the reads under those paths, each with `error()`.
 */
function stubServer({ orders = [], hang = [], down = false, failing = [], error = noConnection } = {}) {
  asked = [];
  api.post = async (path) => {
    asked.push(`POST ${path}`);
    if (path === '/stations/register') throw new Error('not in this test');
    return {};
  };
  api.patch = async (path) => { asked.push(`PATCH ${path}`); return {}; };
  api.get = async (path) => {
    asked.push(path);
    if (path === '/auth/me') return ANA;
    if (path === '/version') return { min_version: null };
    if (hang.some((h) => path.startsWith(h))) return new Promise((_, reject) => { hung.push(reject); });
    if (down || failing.some((f) => path.startsWith(f))) throw error();
    if (path.startsWith('/orders/sync')) {
      const params = new URLSearchParams(path.split('?')[1] || '');
      const forward = params.get('direction') === 'forward';
      const cursor = params.get('cursor');
      const cursorFor = (o) => (o ? `${o.updated_at}|${o.id}` : null);
      let pool = [...orders].sort((a, b) => String(a.updated_at).localeCompare(String(b.updated_at)) || a.id - b.id);
      if (!forward) pool.reverse();
      if (cursor) {
        const at = cursor.slice(0, cursor.lastIndexOf('|'));
        const id = Number(cursor.slice(cursor.lastIndexOf('|') + 1));
        pool = pool.filter((o) => {
          const cmp = String(o.updated_at).localeCompare(at) || (o.id - id);
          return forward ? cmp > 0 : cmp < 0;
        });
      }
      return { orders: pool, has_more: false, first_cursor: cursorFor(pool[0]), next_cursor: cursorFor(pool[pool.length - 1]) };
    }
    if (path.startsWith('/orders?')) {
      const params = new URLSearchParams(path.split('?')[1]);
      if (params.get('status') === 'draft') return orders.filter((o) => o.status === 'draft');
      const search = (params.get('search') || '').toLowerCase();
      const all = orders.filter((o) => o.status !== 'draft')
        .filter((o) => !search || o.customer_name.toLowerCase().includes(search));
      const page = Number(params.get('page') || 1);
      const limit = Number(params.get('limit') || 50);
      return {
        orders: all.slice((page - 1) * limit, page * limit),
        pagination: { total: all.length, totalPages: Math.max(1, Math.ceil(all.length / limit)) },
      };
    }
    const one = path.match(/^\/orders\/(\d+)$/);
    if (one) {
      const found = orders.find((o) => o.id === Number(one[1]));
      if (found) return found;
      throw Object.assign(new Error('Order not found'), { status: 404 });
    }
    if (path.startsWith('/products')) return PRODUCTS;
    if (/^\/customers(\?|$)/.test(path)) return CUSTOMERS;
    return [];
  };
}

beforeEach(async () => {
  saved = { get: api.get, post: api.post, patch: api.patch, del: api.del, request: api.request };
  await __resetMemoryBackend();
  __resetIssuance();
  await __clearOutbox();
  await __clearReceipts();
  await __resetSyncState();
  stubServer();
});

afterEach(async () => {
  letGo();
  await settle(10);
  stopOfflineCore();
  Object.assign(api, saved);
  await __resetSyncState();
});

const historyKeys = async () => [
  ...await nativeStore.keysWithPrefix(RECEIPT_PREFIX),
  ...await nativeStore.keysWithPrefix(ORDER_INDEX_PREFIX),
];

// The three whole lists a tablet's sync downloads. A screen's read of one product, or of
// one customer's prices, is not one of them.
const listsAsked = () => asked.filter((p) => /^\/(products|customers|personnel)(\?|$)/.test(p));
const LIST_KEYS = [PRODUCTS_KEY, CUSTOMERS_KEY, PERSONNEL_KEY];

function mountAt(at, element) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(React.createElement(AuthProvider, null,
      React.createElement(ToastProvider, null,
        React.createElement(MemoryRouter, { initialEntries: [at] }, element))));
  });
  return { container, unmount: () => { act(() => root.unmount()); container.remove(); } };
}

const mountApp = (at, website) => mountAt(at, React.createElement(AppRoutes, { website }));
const mountList = (website) => mountAt('/orders', React.createElement(OrdersPage, { website }));
const mountOrder = (id, website) => mountAt(`/orders/${id}`,
  React.createElement(Routes, null,
    React.createElement(Route, { path: '/orders/:id', element: React.createElement(OrderDetailPage, { website }) })));

// What a tablet-style first setup leaves on a device, for the tests that start from one.
async function runFirstSetupAsATablet(orders) {
  stubServer({ orders });
  await runSync({ trigger: 'login', waitForOrders: true, website: false });
  assert.equal((await getSyncState()).orders_backfill_complete, true);
}

// ── 1. No first setup ────────────────────────────────────────────────────────

test('the website opens its first screen at once after sign-in: no setup screen, no history download', async () => {
  // The history endpoint never answers. A tablet would sit on its setup screen.
  stubServer({ orders: [order(1), order(2)], hang: ['/orders/sync'] });
  const view = mountApp('/orders', true);
  await settle(80);
  assert.doesNotMatch(document.body.textContent, /Setting up/);
  assert.match(view.container.textContent, /Outgoing Orders/);
  assert.match(view.container.textContent, /Customer 1/, 'the list is the server\'s');
  assert.equal(asked.filter((p) => p.startsWith('/orders/sync')).length, 0, 'the history is never asked for');
  view.unmount();
});

test('the website opens even when every read fails: nothing waits on a download', async () => {
  stubServer({ down: true });
  const view = mountApp('/orders', true);
  await settle(80);
  assert.doesNotMatch(document.body.textContent, /Setting up/);
  assert.match(view.container.textContent, /Outgoing Orders/);
  view.unmount();
});

test('on the website the sync asks nothing and stores nothing, on a start and on a reconnect', async () => {
  stubServer({ orders: [order(1)] });
  assert.deepEqual(await runSync({ trigger: 'login', website: true }), { skipped: true, reason: 'website' });
  assert.deepEqual(await runSync({ trigger: 'reconnect', website: true }), { skipped: true, reason: 'website' });
  assert.deepEqual(asked, []);
  assert.equal(await nativeStore.getString(SYNC_STATE_KEY), null, 'no watermark, no cursor');
  assert.deepEqual(await historyKeys(), []);
  assert.equal(getSyncSnapshot().firstSetupPending, false);
});

test('the website is never "in first setup", whatever the stored state says', async () => {
  assert.equal(await isFirstSetup({ website: true }), false, 'nothing stored');
  await nativeStore.setJson(SYNC_STATE_KEY, { setup_complete: true, orders_backfill_complete: false });
  assert.equal(await isFirstSetup({ website: true }), false, 'a download cut short');
  assert.equal(await isFirstSetup({ website: false }), true, 'a tablet in that state is still in first setup');
});

test('the setup screen carries no website wording', () => {
  const view = mountAt('/', React.createElement(FirstSetupGateScreen, { website: true }));
  assert.match(view.container.textContent, /Setting up this tablet/, 'it is the tablet\'s screen only');
  view.unmount();
});

// ── 2. Order screens read from the server ────────────────────────────────────

test('the website\'s Outgoing list is the server\'s, page by page, and finds an old order by search', async () => {
  const orders = Array.from({ length: 120 }, (_, i) => order(i + 1));
  stubServer({ orders });
  const view = mountList(true);
  await settle(60);
  assert.equal(view.container.querySelectorAll('tbody [data-testid="orders-row"]').length, 50, 'one page of 50');
  assert.doesNotMatch(view.container.textContent, /Customer 120/, 'the oldest is beyond the newest page');

  const search = view.container.querySelector('[data-testid="orders-search-input"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(search, 'Customer 120');
    const props = Object.keys(search).find((k) => k.startsWith('__reactProps'));
    search[props].onChange({ target: { value: 'Customer 120' } });
  });
  await settle(400);
  assert.ok(asked.some((p) => p.startsWith('/orders?') && p.includes('search=Customer+120')), 'the server is asked');
  assert.match(view.container.textContent, /Customer 120/);
  assert.deepEqual(await historyKeys(), [], 'and none of it is stored');
  view.unmount();
});

test('the website opens an order from the server and stores no copy of it', async () => {
  stubServer({ orders: [order(1240, { customer_name: 'Old Order Store' })] });
  const view = mountOrder(1240, true);
  await settle(60);
  assert.match(view.container.textContent, /Old Order Store/);
  assert.match(view.container.textContent, /C-8/, 'with its lines');
  assert.deepEqual(await historyKeys(), []);
  view.unmount();
});

test('the website\'s list, with no connection, says one line and shows no stored order', async () => {
  // A copy an earlier build left in this browser, not yet removed.
  await putOrderSnapshot(order(7, { customer_name: 'Left Behind Store' }), { website: false });
  stubServer({ down: true });
  const view = mountList(true);
  await settle(60);
  const line = view.container.querySelector('[data-testid="orders-load-error"]');
  assert.equal(line?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  assert.doesNotMatch(view.container.textContent, /Left Behind Store/);
  assert.doesNotMatch(view.container.textContent, SAYS_HELD_COPY, 'no "last copy held": none is held');
  assert.equal(view.container.querySelectorAll('[data-testid="orders-row"]').length, 0);
  view.unmount();
});

test('the website\'s order screen, with no connection, says one line and shows no stored copy', async () => {
  await putOrderSnapshot(order(7, { customer_name: 'Left Behind Store' }), { website: false });
  stubServer({ down: true });
  const view = mountOrder(7, true);
  await settle(60);
  const card = view.container.querySelector('[data-testid="order-recovery-card"]');
  assert.ok(card, 'the could-not-load card');
  assert.equal(card.querySelector('h2').textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  assert.equal(card.querySelectorAll('p').length, 0, 'no explaining sentence');
  assert.doesNotMatch(document.body.textContent, /Left Behind Store/);
  assert.equal(document.body.textContent.split(WEBSITE_NO_CONNECTION_READ_MESSAGE).length - 1, 1, 'said once: no toast beside it');
  view.unmount();
});

for (const [status, friendly] of [[500, 'Operation failed.'], [504, 'Server is temporarily restarting or updating. Please try again in a few moments.']]) {
  test(`the website's order screen says the server's own reason for a ${status}, not the tablet's wording`, async () => {
    stubServer({ down: true, error: answered(status, 'Database busy') });
    const view = mountOrder(7, true);
    await settle(60);
    const card = view.container.querySelector('[data-testid="order-recovery-card"]');
    assert.equal(card?.querySelector('h2').textContent, 'Database busy');
    assert.equal(document.body.textContent.includes(friendly), false);
    view.unmount();
  });
}

test('on the website a re-read that fails behind an open Edit leaves the form, and reads again once it is closed', async () => {
  const orders = [order(7, { customer_name: 'Open Order Store' })];
  stubServer({ orders });
  const view = mountOrder(7, true);
  await settle(60);

  // The re-read is under way when Edit is opened, and fails only after.
  stubServer({ orders, hang: ['/orders/7'] });
  await act(async () => { await refreshApp({ waitCapMs: 10 }); });
  const click = (el) => act(async () => { el.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); });
  await click(view.container.querySelector('[data-testid="order-edit-button"]'));
  await settle(60);
  const form = () => document.body.querySelector('[aria-labelledby="order-modal-title"]');
  assert.ok(form(), 'the form is open');
  letGo();
  await settle(40);
  assert.ok(form(), 'the form is still open');
  assert.equal(view.container.querySelector('[data-testid="order-recovery-card"]'), null);

  stubServer({ down: true });
  await click(form().querySelector('[aria-label="Close"]'));
  await settle(60);
  assert.equal(form(), null);
  const card = view.container.querySelector('[data-testid="order-recovery-card"]');
  assert.equal(card?.querySelector('h2').textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE, 'read again once the form closed');
  view.unmount();
});

// A number of rows or pages, as the list's own bars state it.
const STATES_A_COUNT = /Showing \d|Page \d+ of|parked draft|\d+ selected/;

test('on the website nothing beside the list\'s failed-read line states a number of rows or pages', async () => {
  const orders = [order(1), order(2), order(601, { status: 'draft' })];
  stubServer({ orders });
  const view = mountList(true);
  await settle(60);
  assert.match(view.container.textContent, /Showing 1–2 of 2 orders/);
  assert.match(view.container.textContent, /Page 1 of 1/);
  assert.match(view.container.textContent, /1 parked draft/);

  stubServer({ down: true });
  await refresh();
  await settle(20);
  assert.equal(view.container.querySelector('[data-testid="orders-load-error"]')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  assert.doesNotMatch(view.container.textContent, STATES_A_COUNT);
  view.unmount();
});

test('on the website the Drafts tab, with no connection and no draft held, says one line and no count', async () => {
  stubServer({ down: true });
  const view = mountList(true);
  await settle(60);
  const tab = [...view.container.querySelectorAll('button')].find((b) => /^Drafts?$/.test(b.textContent.trim()));
  await act(async () => { tab.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); });
  await settle(60);
  assert.equal(view.container.querySelector('[data-testid="orders-load-error"]')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  assert.doesNotMatch(view.container.textContent, STATES_A_COUNT);
  assert.doesNotMatch(view.container.textContent, SAYS_HELD_COPY, 'no "last copy held": none is held');
  view.unmount();
});

test('on the website drafts are never shown from a copy when their read fails', async () => {
  const orders = [order(1), order(601, { status: 'draft' })];
  stubServer({ orders });
  const view = mountList(true);
  await settle(60);
  assert.match(view.container.textContent, /1 parked draft/);
  assert.doesNotMatch(view.container.textContent, SAYS_HELD_COPY, 'read from the server: no line');
  assert.equal(await nativeStore.getString(DRAFTS_KEY), null, 'the drafts read are not kept');

  stubServer({ orders, failing: ['/orders?status=draft'] });
  await refresh();
  await settle(20);
  assert.doesNotMatch(view.container.textContent, /parked draft/);
  assert.doesNotMatch(view.container.textContent, SAYS_HELD_COPY);
  view.unmount();
});

test('the website\'s order screen recovers on Try Again', async () => {
  stubServer({ down: true });
  const view = mountOrder(7, true);
  await settle(60);
  stubServer({ orders: [order(7, { customer_name: 'Back Again Store' })] });
  const retry = [...view.container.querySelectorAll('button')].find((b) => /Try Again/.test(b.textContent));
  await act(async () => { retry.dispatchEvent(new window.MouseEvent('click', { bubbles: true })); });
  await settle(60);
  assert.match(view.container.textContent, /Back Again Store/);
  view.unmount();
});

// Pull-down, or tapping the open page's tab: the app's one refresh routine.
const refresh = () => act(async () => { await refreshApp(); });

test('on the website a refresh that cannot reach the server says the list\'s one line, not the rows that were up', async () => {
  const orders = [order(1), order(2)];
  stubServer({ orders });
  const view = mountList(true);
  await settle(60);
  assert.match(view.container.textContent, /Customer 1/);

  stubServer({ down: true });
  await refresh();
  await settle(20);
  assert.equal(view.container.querySelector('[data-testid="orders-load-error"]')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  assert.equal(view.container.querySelectorAll('[data-testid="orders-row"]').length, 0, 'the old rows are not passed off as current');
  assert.doesNotMatch(document.body.textContent, /saved on this tablet/);

  stubServer({ orders });
  await refresh();
  await settle(20);
  assert.equal(view.container.querySelector('[data-testid="orders-load-error"]'), null);
  assert.match(view.container.textContent, /Customer 1/, 'a refresh that works shows the list again');
  view.unmount();
});

test('on the website a refresh that cannot reach the server says the order screen\'s one line, not the order that was up', async () => {
  const orders = [order(7, { customer_name: 'Open Order Store' })];
  stubServer({ orders });
  const view = mountOrder(7, true);
  await settle(60);
  assert.match(view.container.textContent, /Open Order Store/);

  stubServer({ down: true });
  await refresh();
  await settle(20);
  const card = view.container.querySelector('[data-testid="order-recovery-card"]');
  assert.equal(card?.querySelector('h2').textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  assert.doesNotMatch(view.container.textContent, /Open Order Store/, 'the order is not passed off as current');
  assert.equal(document.body.textContent.split(WEBSITE_NO_CONNECTION_READ_MESSAGE).length - 1, 1, 'said once: no toast beside it');

  stubServer({ orders });
  await refresh();
  await settle(20);
  assert.match(view.container.textContent, /Open Order Store/, 'a refresh that works shows the order again');
  view.unmount();
});

// A read still waiting when a newer read of the same list answered, then failing.
const failLate = () => act(async () => { letGo(noConnection); });
const tapTab = (view, tab) => act(async () => {
  view.container.querySelector(`[data-testid="orders-tab-${tab}"]`).dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
});

test('on the website the All tab\'s read failing late leaves the Pending tab\'s rows', async () => {
  stubServer({ orders: [order(1), order(2)], hang: ['/orders?page='] });
  const view = mountList(true);
  await settle(60);
  await tapTab(view, 'pending');
  await settle(60);
  assert.match(view.container.textContent, /Customer 1/);

  await failLate();
  await settle(60);
  assert.match(view.container.textContent, /Customer 1/, 'the rows the newer read returned stay');
  assert.equal(view.container.querySelector('[data-testid="orders-load-error"]'), null);
  view.unmount();
});

test('on the website the Drafts tab\'s read failing late leaves the Pending tab\'s rows', async () => {
  stubServer({ orders: [order(1), order(2)], hang: ['/orders?status=draft'] });
  const view = mountList(true);
  await settle(60);
  await tapTab(view, 'draft');
  await tapTab(view, 'pending');
  await settle(60);
  assert.match(view.container.textContent, /Customer 1/);

  await failLate();
  await settle(60);
  assert.match(view.container.textContent, /Customer 1/, 'the rows the newer read returned stay');
  assert.equal(view.container.querySelector('[data-testid="orders-load-error"]'), null);
  view.unmount();
});

test('on the website a read of the parked drafts failing late puts no held copy over the newer ones', async () => {
  const one = [order(1), order(601, { status: 'draft' })];
  stubServer({ orders: one });
  const earlier = mountList(true);
  await settle(60);
  assert.match(earlier.container.textContent, /1 parked draft/);
  earlier.unmount();

  stubServer({ orders: one, hang: ['/orders?status=draft'] });
  const view = mountList(true);
  await settle(60);
  stubServer({ orders: [...one, order(602, { status: 'draft' })] });
  await refresh();
  await settle(20);
  assert.match(view.container.textContent, /2 parked drafts/);

  await failLate();
  await settle(60);
  assert.match(view.container.textContent, /2 parked drafts/, 'the drafts the newer read returned stay');
  assert.doesNotMatch(view.container.textContent, SAYS_HELD_COPY, 'read from the server: no line');
  view.unmount();
});

test('on the website an order\'s read failing late leaves the order a newer read returned', async () => {
  const orders = [order(7, { customer_name: 'Open Order Store' })];
  stubServer({ orders, hang: ['/orders/7'] });
  const view = mountOrder(7, true);
  await settle(60);
  stubServer({ orders });
  await refresh();
  await settle(20);

  await failLate();
  await settle(60);
  assert.match(view.container.textContent, /Open Order Store/);
  assert.equal(view.container.querySelector('[data-testid="order-recovery-card"]'), null);
  view.unmount();
});

// The oldest read still waiting fails; the ones started after it go on waiting.
const failOldest = () => act(async () => { hung.shift()(noConnection()); });
const refreshWithoutWaiting = () => act(async () => { await refreshApp({ waitCapMs: 20 }); });

test('on the website the All tab\'s read failing while the Pending tab\'s still waits says nothing until that one is back', async () => {
  stubServer({ orders: [order(1)], hang: ['/orders?page=', '/orders?status=pending'] });
  const view = mountList(true);
  await settle(60);
  await tapTab(view, 'pending');
  await settle(60);

  await failOldest();
  await settle(60);
  assert.equal(view.container.querySelector('[data-testid="orders-load-error"]'), null, 'the newer read has not come back');
  assert.doesNotMatch(view.container.textContent, /No pending orders|No orders yet/);

  await failOldest();
  await settle(60);
  assert.equal(view.container.querySelector('[data-testid="orders-load-error"]')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  assert.doesNotMatch(view.container.textContent, /No pending orders|No orders yet/);
  view.unmount();
});

test('on the website the list\'s read failing while a refresh still waits says nothing until that one is back', async () => {
  stubServer({ orders: [order(1)], hang: ['/orders?page='] });
  const view = mountList(true);
  await settle(60);
  await refreshWithoutWaiting();
  await settle(20);

  await failOldest();
  await settle(60);
  assert.equal(view.container.querySelector('[data-testid="orders-load-error"]'), null, 'the newer read has not come back');
  assert.doesNotMatch(view.container.textContent, /No orders yet/);

  await failOldest();
  await settle(60);
  assert.equal(view.container.querySelector('[data-testid="orders-load-error"]')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  view.unmount();
});

test('on the website an order\'s read failing while a refresh still waits says nothing until that one is back', async () => {
  stubServer({ orders: [order(7)], hang: ['/orders/7'] });
  const view = mountOrder(7, true);
  await settle(60);
  await refreshWithoutWaiting();
  await settle(20);

  await failOldest();
  await settle(60);
  assert.equal(view.container.querySelector('[data-testid="order-recovery-card"]'), null, 'the newer read has not come back');

  await failOldest();
  await settle(60);
  const card = view.container.querySelector('[data-testid="order-recovery-card"]');
  assert.equal(card?.querySelector('h2').textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  view.unmount();
});

// ── 3. No stored order history ───────────────────────────────────────────────

test('on the website the order store writes nothing and reads nothing', async () => {
  await putOrderSnapshot(order(1), { website: true });
  await putReceipt(order(2, { receipt_number: '1A-00002' }), { website: true });
  assert.deepEqual(await historyKeys(), []);

  await putOrderSnapshot(order(3), { website: false });
  assert.equal(await getReceipt(3, { website: true }), null, 'a copy left in the browser is not read');
  assert.equal((await getReceipt(3, { website: false }))?.id, 3, 'a tablet reads it as before');
});

test('on the website a refused stale save shows the server\'s order and stores no copy', async () => {
  const err = Object.assign(new Error('stale'), { status: 409, data: { code: 'stale_write', order: order(9, { revision: '4' }) } });
  let shown = null;
  assert.equal(await handleStaleOrderWrite(err, { website: true, onCurrent: (o) => { shown = o; } }), true);
  assert.equal(shown.id, 9);
  assert.deepEqual(await historyKeys(), []);

  await handleStaleOrderWrite(err, { website: false });
  assert.equal((await historyKeys()).length, 2, 'a tablet keeps the server\'s copy (snapshot and index)');
});

test('a whole website visit leaves no order history and no sync state in the browser', async () => {
  const orders = [order(1), order(2), order(3, { status: 'draft' })];
  stubServer({ orders });
  await startOfflineCore({ website: true });
  const list = mountList(true);
  await settle(60);
  list.unmount();
  const one = mountOrder(2, true);
  await settle(60);
  one.unmount();
  await settle(20);
  assert.deepEqual(await historyKeys(), []);
  assert.equal(await nativeStore.getString(SYNC_STATE_KEY), null);
  assert.equal(asked.filter((p) => p.startsWith('/orders/sync')).length, 0);
});

// ── 3b. Nothing is downloaded at a start or on a reconnect ───────────────────

test('at sign-in and on a reconnect the website asks for no product, customer or staff list and stores none', async () => {
  // The reconnect listener is added once per page load, by the first start; in this file
  // that is a website start.
  await startOfflineCore({ website: true });
  await settle(40);
  assert.deepEqual(listsAsked(), [], 'none at sign-in');

  await act(async () => { window.dispatchEvent(new window.Event('online')); });
  await settle(40);
  assert.deepEqual(listsAsked(), [], 'none on a reconnect');
  assert.equal(asked.filter((p) => p.startsWith('/orders/sync')).length, 0);
  for (const key of LIST_KEYS) assert.equal(await nativeStore.getString(key), null, `${key} is not stored`);
});

for (const [what, editOrder] of [
  ['a draft', order(501, { status: 'draft' })],
  ['an order\'s Edit', order(502, { receipt_number: '1A-00010' })],
]) {
  test(`${what} on the website reads the lists from the server when it is opened, in a browser holding none`, async () => {
    await startOfflineCore({ website: true });
    await settle(40);
    assert.deepEqual(listsAsked(), [], 'nothing was downloaded ahead of the screen');

    const view = mountAt('/orders', React.createElement(OrderCreateModal, {
      editOrder, website: true, onClose: () => {}, onSaved: () => {},
    }));
    await settle(80);
    assert.deepEqual(listsAsked().sort(), [
      '/customers?include_inactive=true', '/personnel?include_inactive=true', '/products?include_inactive=true',
    ]);
    assert.ok(asked.includes('/customers/5/prices?order_type=delivery'), 'and the customer\'s prices');
    assert.match(view.container.textContent, /Lemon Soda 1\.5L/, 'the product list is the server\'s');
    assert.match(view.container.textContent, /Corner Store/, 'the customer is the server\'s');
    view.unmount();
  });
}

// ── 4. A browser that already ran first setup ────────────────────────────────

test('every copy an earlier build stored is removed at the website\'s start; the sign-in keys stay', async () => {
  await runFirstSetupAsATablet([order(1), order(2, { receipt_number: '1A-00002' })]);
  await nativeStore.setJson(DRAFTS_KEY, [{ id: 30, status: 'draft' }]);
  await nativeStore.setJson(SESSION_KEY, { user: ANA });
  await nativeStore.setJson(REMEMBERED_ACCOUNTS_KEY, [{ email: ANA.email }]);
  await nativeStore.setString(WHATS_NEW_SEEN_KEY, '2026-12-01');
  assert.equal((await historyKeys()).length, 4, 'two snapshots and their index');

  stubServer({ orders: [order(1)] });
  await startOfflineCore({ website: true });
  await settle(20);

  assert.deepEqual(await historyKeys(), []);
  assert.equal(await nativeStore.getString(SYNC_STATE_KEY), null);
  assert.equal(await nativeStore.getString(DRAFTS_KEY), null, 'the drafts copy is gone');
  for (const key of LIST_KEYS) assert.equal(await nativeStore.getString(key), null, `${key} is gone`);
  assert.deepEqual(await nativeStore.getJson(SESSION_KEY), { user: ANA });
  assert.deepEqual(await nativeStore.getJson(REMEMBERED_ACCOUNTS_KEY), [{ email: ANA.email }]);
  assert.equal(await nativeStore.getString(WHATS_NEW_SEEN_KEY), '2026-12-01');
});

test('a download that was cut short is removed the same way, and the website opens', async () => {
  // Reference data landed, some history stored, the backfill never finished.
  await putOrderSnapshot(order(5), { website: false });
  await nativeStore.setJson(SYNC_STATE_KEY, {
    setup_complete: true, orders_backfill_complete: false,
    orders_backfill_cursor: '2026-08-15T02:00:00.000Z|5', orders_delta_cursor: '2026-08-15T02:00:00.000Z|5',
  });
  stubServer({ orders: [order(1)], hang: ['/orders/sync'] });

  const view = mountApp('/orders', true);
  await settle(80);
  assert.doesNotMatch(document.body.textContent, /Setting up/);
  assert.match(view.container.textContent, /Customer 1/);
  assert.deepEqual(await historyKeys(), []);
  assert.equal(await nativeStore.getString(SYNC_STATE_KEY), null);
  assert.equal(asked.filter((p) => p.startsWith('/orders/sync')).length, 0, 'it is not resumed');
  view.unmount();
});

test('removeWebsiteCopies removes every stored copy and nothing the website keeps; outside the website it removes nothing', async () => {
  await runFirstSetupAsATablet([order(1)]);
  await nativeStore.setJson(SESSION_KEY, { user: ANA });
  assert.equal(await removeWebsiteCopies({ website: false }), 0, 'a tablet keeps everything');
  assert.deepEqual(await nativeStore.getJson(PRODUCTS_KEY), PRODUCTS);

  assert.ok(await removeWebsiteCopies({ website: true }) > 0);
  assert.deepEqual(await historyKeys(), []);
  assert.equal(await nativeStore.getString(SYNC_STATE_KEY), null);
  for (const key of LIST_KEYS) assert.equal(await nativeStore.getString(key), null, `${key} is gone`);
  assert.deepEqual(await nativeStore.getJson(SESSION_KEY), { user: ANA });
});

// ── Android unchanged ────────────────────────────────────────────────────────

test('outside the website, first setup still gates the app until the history is in (Android unchanged)', async () => {
  stubServer({ orders: [order(1)], hang: ['/orders/sync'] });
  const view = mountApp('/orders', false);
  await settle(80);
  assert.match(document.body.textContent, /Setting up this tablet/);
  assert.doesNotMatch(view.container.textContent, /Outgoing Orders/);
  assert.ok(asked.some((p) => p.startsWith('/orders/sync?direction=back')), 'the history is asked for');
  view.unmount();
});

test('outside the website, the start downloads the whole history and stores it (Android unchanged)', async () => {
  stubServer({ orders: [order(1), order(2), order(3)] });
  await startOfflineCore({ website: false });
  await settle(100);
  const state = await getSyncState();
  assert.equal(state.setup_complete, true);
  assert.equal(state.orders_backfill_complete, true);
  assert.equal((await listReceipts()).length, 3);
  assert.equal(await isFirstSetup({ website: false }), false);
});

test('outside the website, a start never removes the stored history (Android unchanged)', async () => {
  await runFirstSetupAsATablet([order(1), order(2)]);
  const before = await historyKeys();
  await startOfflineCore({ website: false });
  await settle(40);
  assert.deepEqual(await historyKeys(), before);
  assert.equal((await getSyncState()).orders_backfill_complete, true);
});

test('outside the website, the delta still runs and stores what changed elsewhere (Android unchanged)', async () => {
  const first = [order(1), order(2)];
  await runFirstSetupAsATablet(first);
  const changed = order(2, { status: 'in_transit', revision: '2', updated_at: '2026-09-01T02:00:00.000Z' });
  stubServer({ orders: [first[0], changed] });

  const result = await pollOrderDelta();
  assert.equal(result.ran, true);
  assert.equal(result.ordersSynced, 1);
  assert.ok(asked.some((p) => p.startsWith('/orders/sync?direction=forward')));
  assert.equal((await getReceipt(2, { website: false })).status, 'in_transit');
});

test('outside the website, the list and an order still fall back to the stored history (Android unchanged)', async () => {
  await putOrderSnapshot(order(7, { customer_name: 'Held On Device' }), { website: false });
  stubServer({ down: true });

  const list = mountList(false);
  await settle(60);
  assert.match(list.container.textContent, /showing this device's saved order history/);
  assert.match(list.container.textContent, /Held On Device/);
  assert.equal(list.container.querySelector('[data-testid="orders-load-error"]'), null);
  list.unmount();

  const one = mountOrder(7, false);
  await settle(60);
  assert.match(one.container.textContent, /Held On Device/);
  assert.match(one.container.textContent, /showing this device's saved copy/);
  one.unmount();
});

test('outside the website, a refresh that fails keeps the order up from its stored copy (Android unchanged)', async () => {
  stubServer({ orders: [order(7, { customer_name: 'Held On Device' })] });
  const view = mountOrder(7, false);
  await settle(60);
  stubServer({ down: true });
  await refresh();
  await settle(20);
  assert.match(view.container.textContent, /Held On Device/);
  assert.match(view.container.textContent, /showing this device's saved copy/);
  assert.equal(view.container.querySelector('[data-testid="order-recovery-card"]'), null);
  view.unmount();
});

test('outside the website, opening an order still stores its snapshot (Android unchanged)', async () => {
  stubServer({ orders: [order(8)] });
  const view = mountOrder(8, false);
  await settle(60);
  assert.equal((await getReceipt(8, { website: false }))?.id, 8);
  view.unmount();
});
