// ADR 0027 #15 — the website downloads nothing at a start, so a browser holds no product,
// customer or staff list until a screen has read one. On the website a read that failed
// always says so, and never says or implies that there is nothing: with no copy held it
// says one short line where the list would be, worded as the website words a read
// (config/website.js), never the tablet's "connect once to set it up", and no count
// beside it; with a copy held, the copy shows under "No connection · Showing the last
// copy held". Each screen is driven through its explicit `website` argument, and its
// tablet side is pinned unchanged.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { nativeStore, __resetMemoryBackend } from '../src/offline/nativeStore.js';
import { PRODUCTS_KEY, CUSTOMERS_KEY } from '../src/offline/keys.js';
import { __clearOutbox } from '../src/offline/outbox.js';
import { __clearBackOfficeCache } from '../src/offline/backOfficeCache.js';
import { formatConnectionError } from '../src/utils/errors.js';
import { refreshApp } from '../src/offline/refresh.js';
import {
  websiteNetworkFailure, WEBSITE_NO_CONNECTION_READ_MESSAGE, WEBSITE_NO_ANSWER_MESSAGE,
} from '../src/config/website.js';

const InventoryPage = (await import('../src/pages/inventory/InventoryPage.jsx')).default;
const CustomersPage = (await import('../src/pages/customers/CustomersPage.jsx')).default;
const OrderCreateModal = (await import('../src/pages/orders/OrderCreateModal.jsx')).default;
const DeliveryFormModal = (await import('../src/pages/incoming/DeliveryFormModal.jsx')).default;
const TicketsPage = (await import('../src/pages/tickets/TicketsPage.jsx')).default;
const AuditPage = (await import('../src/pages/audit/AuditPage.jsx')).default;
const ArticlesPage = (await import('../src/pages/incoming/ArticlesPage.jsx')).default;
const IncomingPage = (await import('../src/pages/incoming/IncomingPage.jsx')).default;
const ToEnterPage = (await import('../src/pages/incoming/ToEnterPage.jsx')).default;
const { WEBSITE_OFFLINE_BANNER } = await import('../src/components/ui/OfflineBanner.jsx');

const settle = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const $ = (id) => document.body.querySelector(`[data-testid="${id}"]`);

const PRODUCT = { id: 1, name: 'Cola 200ml', sku: 'C-8', category: 'Softdrinks', unit: 'cs',
  base_wholesale_price: 300, current_stock: 10, units_per_case: 24, is_active: true };
const CUSTOMER = { id: 5, name: 'Corner Store', customer_type: 'regular', is_active: true };
const DRAFT = { id: 501, status: 'draft', customer_id: 5, customer_name: 'Corner Store', order_type: 'delivery',
  notes: '', receipt_number: null, adjustment: 0, items: [], personnel: [] };
const PENDING = { ...DRAFT, id: 502, status: 'pending', receipt_number: '1A-00010', revision: '4' };

// A failed read as api/client.js hands it to a screen on the website: the tablet's
// wording in `friendlyMessage`, then the website's own (config/website.js).
const failure = (err) => {
  err.friendlyMessage = formatConnectionError(err);
  return websiteNetworkFailure(err, { write: false });
};

// The three ways a read fails.
const FAILURES = [
  ['not reached', () => failure(new TypeError('Failed to fetch')), WEBSITE_NO_CONNECTION_READ_MESSAGE],
  ['no answer in time', () => failure(Object.assign(new Error('aborted'), { timedOut: true })), WEBSITE_NO_ANSWER_MESSAGE],
  ['a server error', () => failure(Object.assign(new Error('Database busy'), { status: 500, data: { error: 'Database busy' } })),
    'Database busy'],
];

const TABLET_WORDING = /connect once|Operation failed|Connection timed out|offline mode/;
const SAYS_EMPTY = new RegExp([
  'No products yet', 'No customers yet', 'No products available', 'No open tickets', 'No audit entries yet',
  'No activity recorded yet', 'No Coca-Cola articles yet', 'No SIVs entered yet', 'Nothing to enter',
  'No orders yet', 'No custom prices set yet',
].join('|'));
// A number of rows or pages stated beside the line.
const STATES_A_COUNT = /\(0\)|Showing \d|Page \d+ of|\d+ (products?|entr(y|ies)) /;

let saved = {};

beforeEach(async () => {
  saved = { get: api.get, post: api.post, patch: api.patch, del: api.del };
  await __resetMemoryBackend();
  await __clearOutbox();
  await __clearBackOfficeCache();
  localStorage.setItem('activeProfile', 'josie');
  api.post = async () => ({});
  api.patch = async () => ({});
  api.del = async () => ({});
});

afterEach(() => {
  Object.assign(api, saved);
  localStorage.clear();
});

const failingWith = (make) => { api.get = async () => { throw make(); }; };
const mount = (element) => render(React.createElement(ToastProvider, null, element));
const page = (Page, website) => mount(React.createElement(Page, { website }));
const orderForm = (editOrder, website) => mount(React.createElement(OrderCreateModal, {
  editOrder, website, onClose: () => {}, onSaved: () => {},
}));
const sivForm = (website) => mount(React.createElement(DeliveryFormModal, {
  website, onClose: () => {}, onSaved: () => {},
}));

// ── Inventory and Customers ──────────────────────────────────────────────────

for (const [how, make, line] of FAILURES) {
  test(`Inventory on the website, no copy held, ${how}: one line where the list would be`, async () => {
    failingWith(make);
    const view = page(InventoryPage, true);
    await settle();
    assert.equal($('inventory-load-error')?.textContent, line);
    assert.equal(document.body.textContent.split(line).length - 1, 1, 'said once: no toast beside it');
    assert.doesNotMatch(document.body.textContent, SAYS_EMPTY);
    assert.doesNotMatch(document.body.textContent, TABLET_WORDING);
    view.unmount();
  });

  test(`Customers on the website, no copy held, ${how}: one line where the list would be`, async () => {
    failingWith(make);
    const view = page(CustomersPage, true);
    await settle();
    assert.equal($('customers-load-error')?.textContent, line);
    assert.equal(document.body.textContent.split(line).length - 1, 1, 'said once: no toast beside it');
    assert.doesNotMatch(document.body.textContent, SAYS_EMPTY);
    assert.doesNotMatch(document.body.textContent, TABLET_WORDING);
    view.unmount();
  });
}

test('Inventory on the website: the line goes once a read works, and a refresh that fails puts it back', async () => {
  failingWith(FAILURES[0][1]);
  const view = page(InventoryPage, true);
  await settle();
  assert.equal($('inventory-load-error')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);

  api.get = async () => [PRODUCT];
  await act(async () => { window.dispatchEvent(new window.Event('online')); });
  await settle();
  assert.equal($('inventory-load-error'), null);
  assert.match(view.text(), /Cola 200ml/);

  failingWith(FAILURES[0][1]);
  await act(async () => { window.dispatchEvent(new window.Event('online')); });
  await settle();
  assert.equal($('inventory-load-error')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  assert.doesNotMatch(view.text(), /Cola 200ml/, 'the rows that were up are not passed off as current');
  view.unmount();
});

test('Inventory on the website with a copy held: the copy and its banner stay', async () => {
  await nativeStore.setJson(PRODUCTS_KEY, [PRODUCT]);
  failingWith(FAILURES[0][1]);
  const view = page(InventoryPage, true);
  await settle();
  assert.match(view.text(), /Cola 200ml/);
  assert.ok(view.text().includes(WEBSITE_OFFLINE_BANNER));
  assert.equal($('inventory-load-error'), null);
  view.unmount();
});

test('Customers on the website with a copy held: the copy shows under the held-copy line', async () => {
  await nativeStore.setJson(CUSTOMERS_KEY, [CUSTOMER]);
  failingWith(FAILURES[0][1]);
  const view = page(CustomersPage, true);
  await settle();
  assert.match(view.text(), /Corner Store/);
  assert.ok(view.text().includes(WEBSITE_OFFLINE_BANNER));
  assert.equal($('customers-load-error'), null);

  api.get = async () => [CUSTOMER];
  await act(async () => { await refreshApp(); });
  await settle();
  assert.match(view.text(), /Corner Store/);
  assert.equal(view.text().includes(WEBSITE_OFFLINE_BANNER), false, 'a read that works takes the line away');
  view.unmount();
});

test('the customer panel on the website: the order history and the prices it could not read say so', async () => {
  await nativeStore.setJson(CUSTOMERS_KEY, [CUSTOMER]);
  failingWith(FAILURES[0][1]);
  const view = page(CustomersPage, true);
  await settle();
  await view.click(view.container.querySelector('[data-testid="customers-row"]'));
  await settle();
  assert.equal($('customer-orders-error')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  assert.equal($('customer-prices-error')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  assert.doesNotMatch(document.body.textContent, SAYS_EMPTY);
  assert.doesNotMatch(document.body.textContent, /Order History \(/);
  view.unmount();
});

test('the customer panel outside the website keeps its offline sections (Android unchanged)', async () => {
  await nativeStore.setJson(CUSTOMERS_KEY, [CUSTOMER]);
  api.get = async () => { throw new TypeError('Failed to fetch'); };
  const view = page(CustomersPage, false);
  await settle();
  assert.equal(view.text().includes(WEBSITE_OFFLINE_BANNER), false);
  await view.click(view.container.querySelector('[data-testid="customers-row"]'));
  await settle();
  assert.match(document.body.textContent, /Order History \(0\)/);
  assert.match(document.body.textContent, /No orders yet\./);
  assert.equal($('customer-orders-error'), null);
  assert.equal($('customer-prices-error'), null);
  view.unmount();
});

test('Inventory on the website: a refresh that fails under the open batch form leaves its rows, and is read again once it closes', async () => {
  api.get = async () => [PRODUCT];
  const view = page(InventoryPage, true);
  await settle();
  const button = (label) => [...document.body.querySelectorAll('button')].find((b) => b.textContent.trim() === label);
  await view.click(button('Batch Edit Prices'));
  await view.click(view.byLabel('Select Cola 200ml'));
  assert.match(view.text(), /1 product selected/);
  await view.click(button('Edit Prices →'));
  const form = () => document.body.querySelector('[aria-labelledby="batch-price-title"]');
  assert.match(form().textContent, /Batch Edit Prices \(1 product\)/);

  failingWith(FAILURES[0][1]);
  await act(async () => { window.dispatchEvent(new window.Event('online')); });
  await settle();
  assert.match(form().textContent, /Batch Edit Prices \(1 product\)/, 'the form keeps the product it was opened on');
  assert.match(form().textContent, /Cola 200ml/);

  await view.click(form().querySelector('[aria-label="Close"]'));
  await settle();
  assert.equal($('inventory-load-error')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  assert.doesNotMatch(view.text(), /product selected/, 'no count beside the line');
  view.unmount();
});

test('Inventory and Customers outside the website keep the tablet\'s wording (Android unchanged)', async () => {
  api.get = async () => { throw new TypeError('Failed to fetch'); };
  const inventory = page(InventoryPage, false);
  await settle();
  assert.match(document.body.textContent, /this device has no product catalogue yet — connect once to set it up/);
  assert.equal($('inventory-load-error'), null);
  inventory.unmount();

  const customers = page(CustomersPage, false);
  await settle();
  assert.match(document.body.textContent, /this device has no customer directory yet — connect once to set it up/);
  assert.equal($('customers-load-error'), null);
  customers.unmount();
});

// ── The draft form and an order's Edit ───────────────────────────────────────

for (const [what, editOrder] of [['a draft', DRAFT], ['an order\'s Edit', PENDING]]) {
  for (const [how, make, line] of FAILURES) {
    test(`${what} on the website, no copy held, ${how}: one line where the product list would be`, async () => {
      failingWith(make);
      const view = orderForm(editOrder, true);
      await settle(80);
      assert.equal($('order-catalogue-error')?.textContent, line);
      assert.doesNotMatch(document.body.textContent, SAYS_EMPTY);
      assert.doesNotMatch(document.body.textContent, TABLET_WORDING);
      view.unmount();
    });
  }
}

for (const [what, editOrder] of [['a draft', DRAFT], ['an order\'s Edit', PENDING]]) {
  test(`${what} on the website with a copy held shows the held products under the held-copy line`, async () => {
    await nativeStore.setJson(PRODUCTS_KEY, [PRODUCT]);
    await nativeStore.setJson(CUSTOMERS_KEY, [CUSTOMER]);
    failingWith(FAILURES[0][1]);
    const view = orderForm(editOrder, true);
    await settle(80);
    assert.match(view.text(), /Cola 200ml/);
    assert.equal($('order-held-copy')?.textContent, WEBSITE_OFFLINE_BANNER);
    assert.equal($('order-catalogue-error'), null);
    view.unmount();
  });
}

test('the order form on the website: prices it could not read say so, and lists that were read say nothing', async () => {
  const lists = async (path) => (path.startsWith('/products') ? [PRODUCT] : path.startsWith('/customers') ? [CUSTOMER] : []);
  api.get = lists;
  const read = orderForm(DRAFT, true);
  await settle(80);
  assert.match(read.text(), /Cola 200ml/);
  assert.equal($('order-held-copy'), null, 'every read worked: no line');
  read.unmount();

  api.get = async (path) => { if (path.includes('/prices')) throw FAILURES[0][1](); return lists(path); };
  const view = orderForm(DRAFT, true);
  await settle(80);
  assert.equal($('order-held-copy')?.textContent, WEBSITE_OFFLINE_BANNER);
  view.unmount();
});

test('the order form outside the website keeps the tablet\'s wording (Android unchanged)', async () => {
  api.get = async () => { throw new TypeError('Failed to fetch'); };
  const view = orderForm(DRAFT, false);
  await settle(80);
  assert.match(document.body.textContent, /this device has no catalogue yet — connect once to set it up/);
  assert.equal($('order-catalogue-error'), null);
  view.unmount();

  await nativeStore.setJson(PRODUCTS_KEY, [PRODUCT]);
  await nativeStore.setJson(CUSTOMERS_KEY, [CUSTOMER]);
  const held = orderForm(DRAFT, false);
  await settle(80);
  assert.match(held.text(), /Cola 200ml/);
  assert.equal($('order-held-copy'), null, 'a tablet sells from its held copy with no line');
  held.unmount();
});

// ── The SIV form ─────────────────────────────────────────────────────────────

for (const [how, make, line] of FAILURES) {
  test(`the SIV form on the website, no copy held, ${how}: one line above the items`, async () => {
    failingWith(make);
    const view = sivForm(true);
    await settle(80);
    assert.equal($('siv-products-error')?.textContent, line);
    assert.doesNotMatch(document.body.textContent, TABLET_WORDING);
    view.unmount();
  });
}

test('the SIV form on the website with a copy held says the held-copy line, and nothing when the read works', async () => {
  await nativeStore.setJson(PRODUCTS_KEY, [PRODUCT]);
  failingWith(FAILURES[0][1]);
  const view = sivForm(true);
  await settle(80);
  assert.equal($('siv-held-copy')?.textContent, WEBSITE_OFFLINE_BANNER);
  assert.equal($('siv-products-error'), null);
  view.unmount();

  api.get = async (path) => (path.startsWith('/products') ? [PRODUCT] : []);
  const read = sivForm(true);
  await settle(80);
  assert.equal($('siv-held-copy'), null);
  read.unmount();
});

test('the SIV form outside the website keeps the tablet\'s wording (Android unchanged)', async () => {
  api.get = async () => { throw new TypeError('Failed to fetch'); };
  const view = sivForm(false);
  await settle(80);
  assert.match(document.body.textContent, /this device has no product list yet — connect once to set it up/);
  assert.equal($('siv-products-error'), null);
  view.unmount();

  await nativeStore.setJson(PRODUCTS_KEY, [PRODUCT]);
  const held = sivForm(false);
  await settle(80);
  assert.equal($('siv-held-copy'), null, 'a tablet enters from its held copy with no line');
  held.unmount();
});

// ── The back-office lists ────────────────────────────────────────────────────

const BACK_OFFICE = [
  ['Tickets', TicketsPage, 'tickets-load-error', /this device has no tickets saved yet/],
  ['the Audit Log', AuditPage, 'audit-load-error', /this device has no audit log saved yet/],
  ['Coca-Cola articles', ArticlesPage, 'articles-load-error', /this device has not read the Coca-Cola articles yet/],
  ['Incoming Supplies', IncomingPage, 'siv-list-load-error', /this device has no deliveries saved yet/],
  ['To enter', ToEnterPage, 'toenter-load-error', /Nothing to enter\./],
];

for (const [name, Page, lineId, tabletSays] of BACK_OFFICE) {
  for (const [how, make, line] of FAILURES) {
    test(`${name} on the website, no copy held, ${how}: one line where the list would be`, async () => {
      failingWith(make);
      const view = page(Page, true);
      await settle(80);
      assert.equal($(lineId)?.textContent, line);
      assert.equal(document.body.textContent.split(line).length - 1, 1, 'said once: no toast beside it');
      assert.doesNotMatch(document.body.textContent, SAYS_EMPTY);
      assert.doesNotMatch(document.body.textContent, STATES_A_COUNT);
      assert.doesNotMatch(document.body.textContent, TABLET_WORDING);
      assert.equal(document.body.textContent.includes(WEBSITE_OFFLINE_BANNER), false, 'no "last copy held": none is held');
      view.unmount();
    });
  }

  test(`${name} outside the website keeps what the tablet says (Android unchanged)`, async () => {
    api.get = async () => { throw new TypeError('Failed to fetch'); };
    const view = page(Page, false);
    await settle(80);
    assert.match(document.body.textContent, tabletSays);
    assert.equal($(lineId), null);
    view.unmount();
  });
}

test('the Audit Log\'s activity list on the website, no copy held: one line where the list would be', async () => {
  failingWith(FAILURES[0][1]);
  const view = page(AuditPage, true);
  await settle(80);
  await view.click($('audit-tab-activity'));
  await settle(80);
  assert.equal($('audit-activity-load-error')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  assert.doesNotMatch(document.body.textContent, SAYS_EMPTY);
  view.unmount();
});

test('a back-office list on the website shows its rows again once a read works', async () => {
  failingWith(FAILURES[0][1]);
  const view = page(TicketsPage, true);
  await settle(80);
  assert.equal($('tickets-load-error')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);

  api.get = async () => [];
  await act(async () => { await refreshApp(); });
  await settle();
  assert.equal($('tickets-load-error'), null);
  assert.match(view.text(), /No open tickets/, 'the server said there are none');
  view.unmount();
});
