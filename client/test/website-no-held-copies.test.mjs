// ADR 0027 — the website keeps no copies. The owner, asked whether a website page whose
// read fails should show the last copy it held, marked as old, or nothing: "for your
// question, just no connection." So on the website nothing read from the server is
// written to browser storage, what an earlier build left there is removed at the start,
// and a read that fails says its line where the data would be. The sign-in keys and a
// few of the browser's own settings stay. Each website path is driven through its
// explicit `website` argument (the build switch reads off under the test loader), and
// each has its Android side pinned unchanged: a tablet still writes its copies, falls
// back to them, and shows what it showed.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import {
  nativeStore, __resetMemoryBackend, __setWebsiteStore, removeWebsiteCopies, WEBSITE_KEPT_KEYS,
} from '../src/offline/nativeStore.js';
import {
  PRODUCTS_KEY, CUSTOMERS_KEY, PERSONNEL_KEY, DRAFTS_KEY, SESSION_KEY, LAST_IDENTITY_KEY,
  REMEMBERED_ACCOUNTS_KEY, WHATS_NEW_SEEN_KEY, customerPricesKey,
} from '../src/offline/keys.js';
import { __clearOutbox } from '../src/offline/outbox.js';
import {
  __clearBackOfficeCache, writeBackOfficeCache, readBackOfficeCache, loadWithCache,
  DASHBOARD_CACHE, TICKETS_CACHE, AR_DAILY_CACHE,
} from '../src/offline/backOfficeCache.js';
import { loadCatalogue, loadCustomerPrices } from '../src/offline/catalogue.js';
import { loadParkedOrders } from '../src/offline/parkedOrders.js';
import { refreshArDaily, useArDaily } from '../src/offline/arDaily.js';
import { refreshApp } from '../src/offline/refresh.js';
import { WEBSITE_NO_CONNECTION_READ_MESSAGE } from '../src/config/website.js';
import { salesDashboardPayload } from './dashboard-fixture.mjs';

const InventoryPage = (await import('../src/pages/inventory/InventoryPage.jsx')).default;
const CustomersPage = (await import('../src/pages/customers/CustomersPage.jsx')).default;
const DashboardPage = (await import('../src/pages/DashboardPage.jsx')).default;
const TicketsPage = (await import('../src/pages/tickets/TicketsPage.jsx')).default;
const AuditPage = (await import('../src/pages/audit/AuditPage.jsx')).default;
const ArticlesPage = (await import('../src/pages/incoming/ArticlesPage.jsx')).default;
const IncomingPage = (await import('../src/pages/incoming/IncomingPage.jsx')).default;
const OrdersPage = (await import('../src/pages/orders/OrdersPage.jsx')).default;
const OrderCreateModal = (await import('../src/pages/orders/OrderCreateModal.jsx')).default;
const TicketDetailPanel = (await import('../src/pages/tickets/TicketDetailPanel.jsx')).default;
const TruckloadPanel = (await import('../src/pages/incoming/TruckloadPanel.jsx')).default;
const ArticleMatchModal = (await import('../src/pages/incoming/ArticleMatchModal.jsx')).default;
const { PairDialog } = await import('../src/pages/incoming/ArticlesPage.jsx');

const settle = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const $ = (id) => document.body.querySelector(`[data-testid="${id}"]`);
const SAYS_HELD_COPY = /last copy held|Viewing offline data|Last updated/;

const PRODUCT = { id: 1, name: 'Cola 200ml', sku: 'C-8', category: 'Softdrinks', unit: 'cs',
  base_wholesale_price: 300, deposit_fee: 0, current_stock: 10, units_per_case: 24, is_active: true };
const CUSTOMER = { id: 5, name: 'Corner Store', customer_type: 'regular', is_active: true };
const TICKET = { id: 3, title: 'Shelf is loose', status: 'open', description: 'Fix it', created_at: '2026-12-10T02:00:00.000Z' };
const noConnection = () => Object.assign(new Error(WEBSITE_NO_CONNECTION_READ_MESSAGE), { websiteRead: true });
const down = () => { api.get = async () => { throw noConnection(); }; };

let saved;
const mounted = [];
beforeEach(async () => {
  saved = { get: api.get, post: api.post, patch: api.patch, put: api.put, del: api.del, request: api.request };
  await __resetMemoryBackend();
  await __clearOutbox();
  await __clearBackOfficeCache();
  localStorage.setItem('activeProfile', 'tester');
});
afterEach(() => {
  for (const view of mounted.splice(0)) { try { view.unmount(); } catch { /* already down */ } }
  document.body.innerHTML = '';
  Object.assign(api, saved);
  localStorage.clear();
});
const mount = (element) => {
  const view = render(React.createElement(ToastProvider, null, element));
  mounted.push(view);
  return view;
};

// ── 1. Nothing is written; what is kept ──────────────────────────────────────

test('the website\'s store writes no copy and reads none back; the sign-in keys and the browser\'s own settings still work', async () => {
  await nativeStore.setJson(PRODUCTS_KEY, [PRODUCT]); // left by an earlier build
  __setWebsiteStore(true);
  assert.equal(await nativeStore.getJson(PRODUCTS_KEY), null, 'a copy left in the browser is not read');
  assert.deepEqual(await nativeStore.keys(), [], 'nor listed');

  await nativeStore.setJson(CUSTOMERS_KEY, [CUSTOMER]);
  await nativeStore.setString(customerPricesKey(5, 'delivery'), '[]');
  assert.equal(await nativeStore.getJson(CUSTOMERS_KEY), null, 'nothing read from the server is written');

  for (const key of WEBSITE_KEPT_KEYS) {
    await nativeStore.setString(key, 'kept');
    assert.equal(await nativeStore.getString(key), 'kept', `${key} is kept`);
  }
  assert.deepEqual((await nativeStore.keys()).sort(), [...WEBSITE_KEPT_KEYS].sort());
  for (const key of [SESSION_KEY, LAST_IDENTITY_KEY, REMEMBERED_ACCOUNTS_KEY, WHATS_NEW_SEEN_KEY]) {
    assert.ok(WEBSITE_KEPT_KEYS.includes(key), `${key} is on the kept list`);
  }
});

test('the tablet\'s store writes and reads every key as before (Android unchanged)', async () => {
  await nativeStore.setJson(PRODUCTS_KEY, [PRODUCT]);
  await nativeStore.setJson(DRAFTS_KEY, [{ id: 9 }]);
  assert.deepEqual(await nativeStore.getJson(PRODUCTS_KEY), [PRODUCT]);
  assert.deepEqual((await nativeStore.keys()).sort(), [DRAFTS_KEY, PRODUCTS_KEY].sort());
});

test('a website visit to every screen leaves nothing in the browser but the kept keys', async () => {
  __setWebsiteStore(true);
  api.get = async (path) => {
    if (path.startsWith('/dashboard')) return salesDashboardPayload();
    if (path.startsWith('/products')) return [PRODUCT];
    if (/^\/customers(\?|$)/.test(path)) return [CUSTOMER];
    if (path.startsWith('/tickets')) return [TICKET];
    if (path.startsWith('/incoming/articles')) return { items: [], matches: [] };
    if (path.startsWith('/incoming/photo-sets')) return { sets: [], kept_for_years: true };
    if (path.startsWith('/orders')) return { orders: [], total: 0, page: 1, pageSize: 25, totalPages: 1 };
    return [];
  };
  for (const Page of [DashboardPage, InventoryPage, CustomersPage, OrdersPage, TicketsPage, AuditPage, ArticlesPage, IncomingPage]) {
    const view = mount(React.createElement(Page, { website: true }));
    await settle(60);
    view.unmount();
  }
  const form = mount(React.createElement(OrderCreateModal, {
    editOrder: { id: 501, status: 'draft', customer_id: 5, customer_name: 'Corner Store', order_type: 'delivery', items: [] },
    website: true, onClose: () => {}, onSaved: () => {},
  }));
  await settle(80);
  form.unmount();

  __setWebsiteStore(false);
  const left = (await nativeStore.keys()).filter((k) => !WEBSITE_KEPT_KEYS.includes(k));
  assert.deepEqual(left, [], 'no copy was written');
  assert.deepEqual(Object.keys(localStorage).sort(), ['activeProfile']);
});

// ── 2. Old copies are removed at the start ───────────────────────────────────

test('the website\'s start removes every copy an earlier build left, and keeps the kept keys', async () => {
  await nativeStore.setJson(PRODUCTS_KEY, [PRODUCT]);
  await nativeStore.setJson(PERSONNEL_KEY, []);
  await nativeStore.setJson(DRAFTS_KEY, [{ id: 9 }]);
  await writeBackOfficeCache(DASHBOARD_CACHE, salesDashboardPayload());
  await nativeStore.setJson(SESSION_KEY, { user: { id: 1 } });
  await nativeStore.setString(WHATS_NEW_SEEN_KEY, '1');

  assert.equal(await removeWebsiteCopies({ website: true }), 4);
  assert.deepEqual((await nativeStore.keys()).sort(), [SESSION_KEY, WHATS_NEW_SEEN_KEY].sort());
  assert.equal(await removeWebsiteCopies({ website: true }), 0, 'once removed, nothing is left to remove');
});

// ── 3. The read helpers: live, or the line ───────────────────────────────────

test('on the website the read helpers write nothing and never answer from a copy', async () => {
  await nativeStore.setJson(PRODUCTS_KEY, [PRODUCT]);
  await nativeStore.setJson(customerPricesKey(5, 'delivery'), [{ product_id: 1, custom_unit_price: '280.00' }]);
  await nativeStore.setJson(DRAFTS_KEY, [{ id: 9, status: 'draft' }]);
  await writeBackOfficeCache(TICKETS_CACHE, [TICKET]);
  down();

  const cat = await loadCatalogue({ website: true });
  assert.deepEqual(cat.products, [], 'no product from the old copy');
  assert.equal(cat.error?.message, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  const prices = await loadCustomerPrices(5, 'delivery', { website: true });
  assert.deepEqual(prices.prices, [], 'no old price stands in');
  assert.equal(prices.held, false);
  const drafts = await loadParkedOrders({ website: true });
  assert.deepEqual(drafts.drafts, []);
  await assert.rejects(loadWithCache(TICKETS_CACHE, () => api.get('/tickets'), { website: true }), /No connection/);

  api.get = async (path) => (path.startsWith('/products') ? [{ ...PRODUCT, name: 'New Cola' }] : path.startsWith('/tickets') ? [] : []);
  await loadCatalogue({ website: true });
  await loadWithCache(TICKETS_CACHE, () => api.get('/tickets'), { website: true });
  assert.deepEqual(await nativeStore.getJson(PRODUCTS_KEY), [PRODUCT], 'the live read wrote nothing over it');
  assert.deepEqual((await readBackOfficeCache(TICKETS_CACHE)).value, [TICKET]);
});

test('on the tablet the read helpers still write their copies and fall back to them (Android unchanged)', async () => {
  api.get = async (path) => (path.startsWith('/products') ? [PRODUCT] : path.startsWith('/tickets') ? [TICKET] : []);
  await loadCatalogue({ website: false });
  await loadWithCache(TICKETS_CACHE, () => api.get('/tickets'), { website: false });
  assert.deepEqual(await nativeStore.getJson(PRODUCTS_KEY), [PRODUCT]);

  api.get = async () => { throw new TypeError('Failed to fetch'); };
  assert.deepEqual((await loadCatalogue({ website: false })).products, [PRODUCT]);
  const tickets = await loadWithCache(TICKETS_CACHE, () => api.get('/tickets'), { website: false });
  assert.equal(tickets.fromCache, true);
  assert.deepEqual(tickets.data, [TICKET]);
});

test('the AR daily reading on the website: a failed read leaves no status, only its line; the tablet keeps its copy', async () => {
  let snapshot = null;
  const Probe = () => { snapshot = useArDaily({ enabled: false }); return null; };
  mount(React.createElement(Probe));
  await writeBackOfficeCache(AR_DAILY_CACHE, { available: true, login: { saved_at: '2026-12-01T00:00:00.000Z' } });
  down();
  await act(async () => { await refreshArDaily({ website: true }); });
  assert.equal(snapshot.status, null);
  assert.equal(snapshot.error, WEBSITE_NO_CONNECTION_READ_MESSAGE);

  api.get = async () => { throw new TypeError('Failed to fetch'); };
  await act(async () => { await refreshArDaily({ website: false }); });
  assert.equal(snapshot.status?.available, true, 'a tablet shows its held copy');
  assert.equal(snapshot.fromCache, true);
});

// ── 4. Screens say their line and nothing old ────────────────────────────────

test('the Dashboard on the website, server down, with old figures left in the browser: the line, no figures', async () => {
  await writeBackOfficeCache(DASHBOARD_CACHE, salesDashboardPayload());
  down();
  const view = mount(React.createElement(DashboardPage, { website: true }));
  await settle(60);
  assert.equal($('dashboard-load-error')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  assert.doesNotMatch(view.text(), /52,345|Red Horse/);
  assert.doesNotMatch(view.text(), SAYS_HELD_COPY);

  api.get = async (path) => (path.startsWith('/dashboard') && !path.includes('/ar') ? salesDashboardPayload() : []);
  await view.click([...view.container.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Try again'));
  await settle(60);
  assert.equal($('dashboard-load-error'), null);
  assert.match(view.text(), /52,345/);
});

test('the Dashboard on the tablet still paints its held figures when the server is down (Android unchanged)', async () => {
  await writeBackOfficeCache(DASHBOARD_CACHE, salesDashboardPayload());
  api.get = async () => { throw new TypeError('Failed to fetch'); };
  const view = mount(React.createElement(DashboardPage, { website: false }));
  await settle(60);
  assert.match(view.text(), /52,345/);
  assert.equal($('dashboard-load-error'), null);
});

test('a ticket on the website whose read fails says its line, not the row the list held', async () => {
  down();
  mount(React.createElement(TicketDetailPanel, {
    ticketId: 3, cachedTicket: TICKET, website: true, onClose: () => {}, onResolved: () => {},
  }));
  await settle();
  assert.equal($('ticket-load-error')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  assert.doesNotMatch(document.body.textContent, /Shelf is loose/);
});

test('a ticket on the tablet still shows the row the list held (Android unchanged)', async () => {
  api.get = async () => { throw new TypeError('Failed to fetch'); };
  mount(React.createElement(TicketDetailPanel, {
    ticketId: 3, cachedTicket: TICKET, website: false, onClose: () => {}, onResolved: () => {},
  }));
  await settle();
  assert.match(document.body.textContent, /Shelf is loose/);
  assert.equal($('ticket-load-error'), null);
});

const TRUCK = { id: 7, load_no: 'L-1', received_at: '2026-12-10', status: 'open', sivs_count: 0, client_keys: [] };
const truckloadPanel = (website) => mount(React.createElement(TruckloadPanel, {
  target: TRUCK, truckloads: [TRUCK], queued: { sivs: [], manifests: [] },
  findDuplicate: () => () => null, onClose: () => {}, onChanged: () => {}, website,
}));

test('a truckload on the website whose read fails says its line in place of the truckload', async () => {
  down();
  truckloadPanel(true);
  await settle();
  assert.equal($('truckload-load-error')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  assert.doesNotMatch(document.body.textContent, SAYS_HELD_COPY);
});

test('a truckload on the tablet still opens on what it holds when the read fails (Android unchanged)', async () => {
  api.get = async () => { throw new TypeError('Failed to fetch'); };
  truckloadPanel(false);
  await settle();
  assert.equal($('truckload-load-error'), null);
  assert.match(document.body.textContent, /Viewing offline data/);
});

// ── 5. The three silent places ───────────────────────────────────────────────

const ROW = { key: '910002', article_no: '910002', description: 'TEST LEMON 1L', match: null };

test('the article panel\'s product picker on the website reads the products itself, and says the line when it cannot', async () => {
  await nativeStore.setJson(PRODUCTS_KEY, [PRODUCT]);
  down();
  mount(React.createElement(PairDialog, { row: ROW, products: [PRODUCT], website: true, onClose: () => {}, onSaved: () => {} }));
  await settle();
  assert.equal($('pair-products-error')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  assert.equal(document.body.querySelector('input[role="combobox"]'), null, 'no list to pick from');
  assert.doesNotMatch(document.body.textContent, /C-8|Cola 200ml/, 'no product from a copy');
  assert.equal($('pair-save').disabled, true);
});

test('the article panel\'s product picker on the tablet still uses the products it was given (Android unchanged)', async () => {
  down();
  mount(React.createElement(PairDialog, { row: ROW, products: [PRODUCT], website: false, onClose: () => {}, onSaved: () => {} }));
  await settle();
  assert.equal($('pair-products-error'), null);
  assert.ok(document.body.querySelector('input[role="combobox"]'));
});

test('the product question of an SIV says the line in place of asking, and nothing can be answered', async () => {
  const questions = [{ key: '900199', article_no: '900199', description: 'TEST NEW 1L', product_id: null }];
  mount(React.createElement(ArticleMatchModal, {
    questions, products: [], listError: WEBSITE_NO_CONNECTION_READ_MESSAGE, onAnswer: () => {}, onClose: () => {},
  }));
  await settle();
  assert.equal($('siv-match-list-error')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  assert.equal($('siv-match-item'), null, 'no question over an empty list');
  assert.equal($('siv-match-remember').disabled, true);
});

test('the product question with its list read still asks (Android unchanged)', async () => {
  const questions = [{ key: '900199', article_no: '900199', description: 'TEST NEW 1L', product_id: null }];
  mount(React.createElement(ArticleMatchModal, { questions, products: [PRODUCT], onAnswer: () => {}, onClose: () => {} }));
  await settle();
  assert.equal($('siv-match-list-error'), null);
  assert.ok($('siv-match-item'));
});

// ── 6. An open form is not thrown away ───────────────────────────────────────

function typeInto(input, value) {
  Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, value);
  const props = Object.keys(input).find((k) => k.startsWith('__reactProps'));
  input[props].onChange({ target: { value, type: 'text' } });
}

test('Inventory on the website: a quiet re-read that fails under an open product panel leaves the panel and its form, and is read again once it closes', async () => {
  api.get = async (path) => (path === '/products/1' ? { ...PRODUCT, audit_log: [] } : path.startsWith('/products') ? [PRODUCT] : []);
  const view = mount(React.createElement(InventoryPage, { website: true }));
  await settle();
  await view.click(view.container.querySelector('[data-testid="inventory-row"]'));
  await settle();
  await view.click($('product-edit-details'));
  const name = [...document.body.querySelectorAll('[data-testid="product-detail"] input[type="text"]')]
    .find((i) => i.value === 'Cola 200ml');
  await act(async () => { typeInto(name, 'Cola 200ml Sale'); });

  down();
  await act(async () => { await refreshApp(); });
  await settle();
  assert.ok($('product-detail'), 'the panel stays open');
  assert.ok([...document.body.querySelectorAll('[data-testid="product-detail"] input')].some((i) => i.value === 'Cola 200ml Sale'),
    'what was typed is still there');
  assert.equal($('inventory-load-error'), null, 'the list waits while the panel is open');
  assert.equal($('product-load-error'), null);

  await view.click(view.byLabel('Close panel') || document.body.querySelector('[aria-label="Close panel"]'));
  await settle();
  assert.equal($('inventory-load-error')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
});

test('Inventory on the website: a product panel whose first read fails says its line', async () => {
  api.get = async (path) => {
    if (path === '/products/1') throw noConnection();
    return path.startsWith('/products') ? [PRODUCT] : [];
  };
  const view = mount(React.createElement(InventoryPage, { website: true }));
  await settle();
  await view.click(view.container.querySelector('[data-testid="inventory-row"]'));
  await settle();
  assert.equal($('product-load-error')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
});

test('Inventory on the tablet: a failed re-read under an open panel still falls back to the held copy (Android unchanged)', async () => {
  await nativeStore.setJson(PRODUCTS_KEY, [PRODUCT]);
  api.get = async (path) => (path === '/products/1' ? { ...PRODUCT, audit_log: [] } : path.startsWith('/products') ? [PRODUCT] : []);
  const view = mount(React.createElement(InventoryPage, { website: false }));
  await settle();
  await view.click(view.container.querySelector('[data-testid="inventory-row"]'));
  await settle();
  api.get = async () => { throw new TypeError('Failed to fetch'); };
  await act(async () => { await refreshApp(); });
  await settle();
  assert.match(view.text(), /Cola 200ml/, 'the list shows its held copy');
  assert.equal($('inventory-load-error'), null);
});
