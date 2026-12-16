// ADR 0027 #15 — the website downloads nothing at a start, so a browser holds no product,
// customer or staff list until a screen has read one. A list read that fails with no copy
// held says one short line where the list would be, worded as the website words a read
// (config/website.js): never that the list is empty, never the tablet's "connect once to
// set it up". With a copy held, the copy and its banner stay. Each screen is driven
// through its explicit `website` argument, and its tablet side is pinned unchanged.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { nativeStore, __resetMemoryBackend } from '../src/offline/nativeStore.js';
import { PRODUCTS_KEY, CUSTOMERS_KEY } from '../src/offline/keys.js';
import { __clearOutbox } from '../src/offline/outbox.js';
import { __clearBackOfficeCache } from '../src/offline/backOfficeCache.js';
import {
  websiteNetworkFailure, WEBSITE_NO_CONNECTION_READ_MESSAGE, WEBSITE_NO_ANSWER_MESSAGE,
} from '../src/config/website.js';

const InventoryPage = (await import('../src/pages/inventory/InventoryPage.jsx')).default;
const CustomersPage = (await import('../src/pages/customers/CustomersPage.jsx')).default;
const OrderCreateModal = (await import('../src/pages/orders/OrderCreateModal.jsx')).default;
const DeliveryFormModal = (await import('../src/pages/incoming/DeliveryFormModal.jsx')).default;
const { WEBSITE_OFFLINE_BANNER } = await import('../src/components/ui/OfflineBanner.jsx');

const settle = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const $ = (id) => document.body.querySelector(`[data-testid="${id}"]`);

const PRODUCT = { id: 1, name: 'Cola 200ml', sku: 'C-8', category: 'Softdrinks', unit: 'cs',
  base_wholesale_price: 300, current_stock: 10, units_per_case: 24, is_active: true };
const CUSTOMER = { id: 5, name: 'Corner Store', customer_type: 'regular', is_active: true };
const DRAFT = { id: 501, status: 'draft', customer_id: 5, customer_name: 'Corner Store', order_type: 'delivery',
  notes: '', receipt_number: null, adjustment: 0, items: [], personnel: [] };
const PENDING = { ...DRAFT, id: 502, status: 'pending', receipt_number: '1A-00010', revision: '4' };

// The three ways a read fails, as the website's client hands each to a screen.
const FAILURES = [
  ['not reached', () => websiteNetworkFailure(new TypeError('Failed to fetch'), { write: false }),
    WEBSITE_NO_CONNECTION_READ_MESSAGE],
  ['no answer in time', () => websiteNetworkFailure(Object.assign(new Error('aborted'), { timedOut: true }), { write: false }),
    WEBSITE_NO_ANSWER_MESSAGE],
  ['a server error', () => websiteNetworkFailure(
    Object.assign(new Error('Database busy'), { status: 500, data: { error: 'Database busy' } }), { write: false },
  ), 'Database busy'],
];

const TABLET_WORDING = /connect once to set it up/;
const SAYS_EMPTY = /No products yet|No customers yet|No products available/;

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

test('Customers on the website with a copy held: the copy stays', async () => {
  await nativeStore.setJson(CUSTOMERS_KEY, [CUSTOMER]);
  failingWith(FAILURES[0][1]);
  const view = page(CustomersPage, true);
  await settle();
  assert.match(view.text(), /Corner Store/);
  assert.equal($('customers-load-error'), null);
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

test('a draft on the website with a copy held shows the held products', async () => {
  await nativeStore.setJson(PRODUCTS_KEY, [PRODUCT]);
  await nativeStore.setJson(CUSTOMERS_KEY, [CUSTOMER]);
  failingWith(FAILURES[0][1]);
  const view = orderForm(DRAFT, true);
  await settle(80);
  assert.match(view.text(), /Cola 200ml/);
  assert.equal($('order-catalogue-error'), null);
  view.unmount();
});

test('the order form outside the website keeps the tablet\'s wording (Android unchanged)', async () => {
  api.get = async () => { throw new TypeError('Failed to fetch'); };
  const view = orderForm(DRAFT, false);
  await settle(80);
  assert.match(document.body.textContent, /this device has no catalogue yet — connect once to set it up/);
  assert.equal($('order-catalogue-error'), null);
  view.unmount();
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

test('the SIV form outside the website keeps the tablet\'s wording (Android unchanged)', async () => {
  api.get = async () => { throw new TypeError('Failed to fetch'); };
  const view = sivForm(false);
  await settle(80);
  assert.match(document.body.textContent, /this device has no product list yet — connect once to set it up/);
  assert.equal($('siv-products-error'), null);
  view.unmount();
});
