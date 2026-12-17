// ADR 0027 #15 — the website downloads nothing at a start, so a browser holds no product,
// customer or staff list until a screen has read one. On the website a read that failed
// always says so, and never says or implies that there is nothing: with no copy held it
// says one short line where the list would be, worded as the website words a read
// (config/website.js), never the tablet's "connect once to set it up", and no count
// beside it. The website keeps no copies ("just no connection", the owner, 2026-12-17):
// a copy left in the browser from before is never shown either. Each screen is driven
// through its explicit `website` argument, and its tablet side is pinned unchanged.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { nativeStore, __resetMemoryBackend } from '../src/offline/nativeStore.js';
import { PRODUCTS_KEY, CUSTOMERS_KEY, customerPricesKey } from '../src/offline/keys.js';
import { __clearOutbox } from '../src/offline/outbox.js';
import {
  __clearBackOfficeCache, writeBackOfficeCache, AUDIT_INVENTORY_CACHE, PK_CHECK_CACHE, PHOTO_SETS_CACHE,
} from '../src/offline/backOfficeCache.js';
import { formatConnectionError } from '../src/utils/errors.js';
import { refreshApp } from '../src/offline/refresh.js';
import {
  websiteNetworkFailure, WEBSITE_NO_CONNECTION_READ_MESSAGE, WEBSITE_NO_ANSWER_MESSAGE,
} from '../src/config/website.js';

const InventoryPage = (await import('../src/pages/inventory/InventoryPage.jsx')).default;
const CustomersPage = (await import('../src/pages/customers/CustomersPage.jsx')).default;
const CustomerDetailPanel = (await import('../src/pages/customers/CustomerDetailPanel.jsx')).default;
const OrderCreateModal = (await import('../src/pages/orders/OrderCreateModal.jsx')).default;
const DeliveryFormModal = (await import('../src/pages/incoming/DeliveryFormModal.jsx')).default;
const TicketsPage = (await import('../src/pages/tickets/TicketsPage.jsx')).default;
const AuditPage = (await import('../src/pages/audit/AuditPage.jsx')).default;
const ArticlesPage = (await import('../src/pages/incoming/ArticlesPage.jsx')).default;
const IncomingPage = (await import('../src/pages/incoming/IncomingPage.jsx')).default;
const ToEnterPage = (await import('../src/pages/incoming/ToEnterPage.jsx')).default;
// The held-copy line, as the website once worded it and as the shared banner does.
const SAYS_HELD_COPY = /last copy held|Viewing offline data|Last updated/;

const settle = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const $ = (id) => document.body.querySelector(`[data-testid="${id}"]`);

const PRODUCT = { id: 1, name: 'Cola 200ml', sku: 'C-8', category: 'Softdrinks', unit: 'cs',
  base_wholesale_price: 300, current_stock: 10, units_per_case: 24, is_active: true };
const CUSTOMER = { id: 5, name: 'Corner Store', customer_type: 'regular', is_active: true };
const DRAFT = { id: 501, status: 'draft', customer_id: 5, customer_name: 'Corner Store', order_type: 'delivery',
  notes: '', receipt_number: null, adjustment: 0, items: [], personnel: [] };
const PENDING = { ...DRAFT, id: 502, status: 'pending', receipt_number: '1A-00010', revision: '4' };
const OTHER = { id: 6, name: 'Other Store', customer_type: 'regular', is_active: true };
// Corner Store's agreed price for the product: ₱280.00, against the standard ₱300.00.
const AGREED = { id: 9, product_id: 1, custom_unit_price: '280.00', product_name: 'Cola 200ml', sku: 'C-8' };
// A line saved on an order at that agreed price.
const LINE = { id: 71, product_id: 1, product_name: 'Cola 200ml', sku: 'C-8', unit: 'cs', quantity: 2,
  unit_price: 280, unit_deposit_fee: 0, units_per_case: 24, requires_bottle_return: false, bottles_returned: 0 };

// A server whose lists answer; `prices(customerId)` answers one customer's prices.
const serving = (prices = async () => []) => async (path) => {
  const asked = path.match(/^\/customers\/(\d+)\/prices/);
  if (asked) return prices(Number(asked[1]));
  if (path.startsWith('/products')) return [PRODUCT];
  if (/^\/customers(\?|$)/.test(path)) return [CUSTOMER, OTHER];
  return [];
};
// Types into the form's customer box and picks the row that comes up.
async function pickCustomer(view, name) {
  const input = view.byLabel('Customer');
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, name);
    const props = Object.keys(input).find((k) => k.startsWith('__reactProps'));
    input[props].onChange({ target: { value: name, type: 'text' } });
  });
  await settle();
  const row = view.all('[role="option"] button').find((b) => b.textContent.includes(name));
  await act(async () => { row.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true })); });
}
// The product card: the one way a line is added to the form.
const addCard = () => [...document.body.querySelectorAll('button')]
  .find((b) => (b.getAttribute('aria-label') || '').startsWith('Add half a case of'));
const linePrice = () => document.body.querySelector('input[id^="price-"]')?.value;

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
  saved = { get: api.get, post: api.post, patch: api.patch, del: api.del, request: api.request };
  await __resetMemoryBackend();
  await __clearOutbox();
  await __clearBackOfficeCache();
  localStorage.setItem('activeProfile', 'josie');
  api.post = async () => ({});
  api.patch = async () => ({});
  api.del = async () => ({});
});

// Every page a test mounted is taken down after it, so a test that fails half-way
// leaves nothing on the page for the next one to read.
const mounted = [];

afterEach(() => {
  for (const view of mounted.splice(0)) { try { view.unmount(); } catch { /* already down */ } }
  document.body.innerHTML = '';
  Object.assign(api, saved);
  localStorage.clear();
});

const failingWith = (make) => { api.get = async () => { throw make(); }; };
const mount = (element) => {
  const view = render(React.createElement(ToastProvider, null, element));
  mounted.push(view);
  return view;
};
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

test('Inventory on the website with an old copy left in the browser: the line, never the copy', async () => {
  await nativeStore.setJson(PRODUCTS_KEY, [PRODUCT]);
  failingWith(FAILURES[0][1]);
  const view = page(InventoryPage, true);
  await settle();
  assert.equal($('inventory-load-error')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  assert.doesNotMatch(view.text(), /Cola 200ml/);
  assert.doesNotMatch(document.body.textContent, SAYS_HELD_COPY);
  view.unmount();
});

test('Customers on the website with an old copy left in the browser: the line, then the rows once a read works', async () => {
  await nativeStore.setJson(CUSTOMERS_KEY, [CUSTOMER]);
  failingWith(FAILURES[0][1]);
  const view = page(CustomersPage, true);
  await settle();
  assert.equal($('customers-load-error')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  assert.doesNotMatch(view.text(), /Corner Store/);
  assert.doesNotMatch(document.body.textContent, SAYS_HELD_COPY);

  api.get = async () => [CUSTOMER];
  await act(async () => { await refreshApp(); });
  await settle();
  assert.match(view.text(), /Corner Store/);
  assert.equal($('customers-load-error'), null);
  view.unmount();
});

test('the customer panel on the website with an old copy left in the browser: one line in place of the customer', async () => {
  await nativeStore.setJson(CUSTOMERS_KEY, [{ ...CUSTOMER, address: 'Old Road' }]);
  failingWith(FAILURES[0][1]);
  const view = mount(React.createElement(CustomerDetailPanel, {
    customerId: 5, website: true, onClose: () => {}, onSaved: () => {},
  }));
  await settle();
  assert.equal($('customer-load-error')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  assert.doesNotMatch(document.body.textContent, /Old Road|Order History/);
  assert.doesNotMatch(document.body.textContent, SAYS_EMPTY);
  assert.doesNotMatch(document.body.textContent, SAYS_HELD_COPY);
  view.unmount();
});

test('the customer panel outside the website keeps its offline sections (Android unchanged)', async () => {
  await nativeStore.setJson(CUSTOMERS_KEY, [CUSTOMER]);
  api.get = async () => { throw new TypeError('Failed to fetch'); };
  const view = page(CustomersPage, false);
  await settle();
  await view.click(view.container.querySelector('[data-testid="customers-row"]'));
  await settle();
  assert.match(document.body.textContent, /Order History \(0\)/);
  assert.match(document.body.textContent, /0 orders/);
  assert.match(document.body.textContent, /No orders yet\./);
  assert.equal($('customer-orders-error'), null);
  assert.equal($('customer-prices-error'), null);
  view.unmount();
});

for (const [how, make, line] of FAILURES) {
  test(`the customer panel on the website, no copy held, ${how}: one line where the customer would be`, async () => {
    api.get = async () => [CUSTOMER];
    const view = page(CustomersPage, true);
    await settle();
    failingWith(make);
    await view.click(view.container.querySelector('[data-testid="customers-row"]'));
    await settle();
    assert.equal($('customer-load-error')?.textContent, line);
    assert.equal(document.body.textContent.split(line).length - 1, 1, 'said once: no toast beside it');
    assert.doesNotMatch(document.body.textContent, /not available offline|Failed to load customer/);
    assert.doesNotMatch(document.body.textContent, TABLET_WORDING);
    view.unmount();
  });
}

test('the customer panel on the website: a re-read that fails after a save, no copy held, says its one line in place of the customer', async () => {
  api.get = async (path) => (path === '/customers/5' ? { ...CUSTOMER, address: 'Old Road', orders: [] } : []);
  api.request = async (path, options) => {
    if (options?.method === 'PATCH' && path === '/customers/5') failingWith(FAILURES[0][1]);
    return {};
  };
  const view = mount(React.createElement(CustomerDetailPanel, {
    customerId: 5, website: true, onClose: () => {}, onSaved: () => {},
  }));
  await settle();
  assert.match(view.text(), /Old Road/);
  await view.click($('customer-edit-details'));
  const address = view.container.querySelector('input[value="Old Road"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(address, 'New Road');
    const props = Object.keys(address).find((k) => k.startsWith('__reactProps'));
    address[props].onChange({ target: { value: 'New Road', type: 'text' } });
  });
  await view.click(view.all('button').find((b) => b.textContent.includes('Save Changes')));
  await settle(80);
  assert.equal($('customer-load-error')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  assert.equal(document.body.textContent.split(WEBSITE_NO_CONNECTION_READ_MESSAGE).length - 1, 1, 'said once: no toast beside it');
  assert.doesNotMatch(document.body.textContent, /Old Road/, 'the details from before the save are not passed off as current');
  view.unmount();
});

// The panel opened on a held copy after a read that failed; then the address is changed
// and saved, and both the save and the re-read after it work.
async function panelSavedOnceTheServerAnswers(website) {
  await nativeStore.setJson(CUSTOMERS_KEY, [{ ...CUSTOMER, address: 'Old Road' }]);
  failingWith(FAILURES[0][1]);
  api.request = async (path, options) => {
    if (options?.method === 'PATCH' && path === '/customers/5') {
      api.get = async (asked) => (asked === '/customers/5' ? { ...CUSTOMER, address: 'New Road', orders: [] } : []);
    }
    return {};
  };
  const view = mount(React.createElement(CustomerDetailPanel, {
    customerId: 5, website, onClose: () => {}, onSaved: () => {},
  }));
  await settle();
  const setPrice = () => view.all('button').find((b) => b.textContent.trim() === '+ Set Price');
  assert.match(view.text(), SAYS_HELD_COPY, 'the held profile shows under its line');
  assert.equal(setPrice().disabled, true);

  await view.click($('customer-edit-details'));
  const address = view.container.querySelector('input[value="Old Road"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(address, 'New Road');
    const props = Object.keys(address).find((k) => k.startsWith('__reactProps'));
    address[props].onChange({ target: { value: 'New Road', type: 'text' } });
  });
  await view.click(view.all('button').find((b) => b.textContent.includes('Save Changes')));
  await settle(80);
  assert.match(view.text(), /New Road/, 'the re-read after the save worked');
  return { view, setPrice };
}

test('the customer panel outside the website keeps its offline line after a read works (Android unchanged)', async () => {
  const { view, setPrice } = await panelSavedOnceTheServerAnswers(false);
  assert.match(view.text(), SAYS_HELD_COPY);
  assert.equal(setPrice().disabled, true);
  view.unmount();
});

test('the customer panel outside the website, no copy held, keeps what the tablet says (Android unchanged)', async () => {
  api.get = async () => [CUSTOMER];
  const view = page(CustomersPage, false);
  await settle();
  api.get = async () => { throw new TypeError('Failed to fetch'); };
  await view.click(view.container.querySelector('[data-testid="customers-row"]'));
  await settle();
  assert.match(document.body.textContent, /Customer details not available offline\./);
  assert.match(document.body.textContent, /Failed to load customer\./);
  assert.equal($('customer-load-error'), null);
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
  test(`${what} on the website with old copies left in the browser: the line, and nothing from them`, async () => {
    await nativeStore.setJson(PRODUCTS_KEY, [PRODUCT]);
    await nativeStore.setJson(CUSTOMERS_KEY, [CUSTOMER]);
    await nativeStore.setJson(customerPricesKey(5, 'delivery'), [AGREED]);
    failingWith(FAILURES[0][1]);
    const view = orderForm(editOrder, true);
    await settle(80);
    assert.equal($('order-catalogue-error')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
    assert.equal(addCard(), undefined, 'no product from the old copy to add');
    assert.doesNotMatch(document.body.textContent, /₱280\.00|₱300\.00/);
    assert.doesNotMatch(document.body.textContent, SAYS_HELD_COPY);
    view.unmount();
  });

  for (const [how, make, line] of FAILURES) {
    test(`${what} on the website, the customer's prices not read and none held, ${how}: one line, and no line can be added`, async () => {
      api.get = serving(async () => { throw make(); });
      const view = orderForm(editOrder, true);
      await settle(80);
      assert.equal($('order-prices-error')?.textContent, line);
      assert.equal(addCard(), undefined, 'no product to add');
      assert.doesNotMatch(document.body.textContent, /₱300\.00/, 'the standard price does not stand in');
      assert.doesNotMatch(document.body.textContent, SAYS_HELD_COPY);
      assert.doesNotMatch(document.body.textContent, TABLET_WORDING);
      view.unmount();
    });
  }

  test(`${what} on the website with an old copy of the customer's prices left in the browser: still no line can be added`, async () => {
    await nativeStore.setJson(customerPricesKey(5, 'delivery'), [AGREED]);
    api.get = serving(async () => { throw FAILURES[0][1](); });
    const view = orderForm(editOrder, true);
    await settle(80);
    assert.equal($('order-prices-error')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
    assert.equal(addCard(), undefined, 'the old price is not used, and nor is the standard one');
    view.unmount();
  });
}

test('the order form on the website adds a line only once the customer\'s prices are read', async () => {
  const waiting = [];
  api.get = serving(() => new Promise((resolve) => { waiting.push(resolve); }));
  const view = orderForm(DRAFT, true);
  await settle(80);
  assert.equal(addCard(), undefined, 'still being read: nothing to add yet');
  assert.equal($('order-prices-error'), null);

  await act(async () => { waiting.forEach((answer) => answer([AGREED])); });
  await settle();
  assert.match(addCard()?.getAttribute('aria-label') || '', /₱280\.00 per case/);
  assert.equal($('order-prices-error'), null, 'every read worked: no line');
  view.unmount();
});

test('the order form on the website reads the prices again when it is opened again', async () => {
  api.get = serving(async () => { throw FAILURES[0][1](); });
  const failed = orderForm(DRAFT, true);
  await settle(80);
  assert.equal($('order-prices-error')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  failed.unmount();

  api.get = serving(async () => [AGREED]);
  const view = orderForm(DRAFT, true);
  await settle(80);
  assert.equal($('order-prices-error'), null);
  assert.match(addCard()?.getAttribute('aria-label') || '', /₱280\.00 per case/);
  view.unmount();
});

test('an order\'s Edit on the website with its prices unread: the lines on the order keep their prices and can be removed', async () => {
  api.get = serving(async () => { throw FAILURES[2][1](); });
  const view = orderForm({ ...PENDING, items: [LINE] }, true);
  await settle(80);
  assert.equal($('order-prices-error')?.textContent, 'Database busy');
  assert.equal(linePrice(), '280');
  await view.click(view.byLabel('Remove Cola 200ml'));
  assert.equal(linePrice(), undefined);
  view.unmount();
});

test('an order\'s Edit on the website offers no customer price to save while her prices are unread', async () => {
  const saves = [];
  api.patch = async (path, body) => { saves.push(body); return { ...PENDING, revision: '5' }; };
  const saveWith = async (prices) => {
    let done = 0;
    api.get = serving(prices);
    const view = mount(React.createElement(OrderCreateModal, {
      editOrder: { ...PENDING, items: [LINE] }, website: true, onClose: () => {}, onSaved: () => { done += 1; },
    }));
    await settle(80);
    await view.click($('order-edit-save'));
    await settle(250);
    const asks = /Save as Customer Defaults\?/.test(document.body.textContent);
    view.unmount();
    return { asks, done };
  };

  // Not read, and none held: whether ₱280.00 is already her price is not known.
  assert.deepEqual(await saveWith(async () => { throw FAILURES[2][1](); }), { asks: false, done: 1 });
  // Read, and she has none saved: ₱280.00 is not her standing price, so it is offered.
  assert.deepEqual(await saveWith(async () => []), { asks: true, done: 0 });
  assert.deepEqual(saves.map((body) => body.items[0].unit_price), [280, 280], 'the order itself saved both times');
});

test('a draft on the website is not saved under a customer whose prices are unread while it holds a line priced from the list', async () => {
  const saves = [];
  api.patch = async (path, body) => { saves.push(body); return {}; };
  api.get = serving(async (customerId) => { if (customerId === OTHER.id) throw FAILURES[0][1](); return [AGREED]; });
  const view = orderForm(DRAFT, true);
  await settle(80);
  await view.click(addCard());
  assert.equal(linePrice(), '280');
  await settle(900);
  assert.equal(saves.at(-1)?.items[0].unit_price, 280, 'saved at the price that was read');

  await pickCustomer(view, 'Other Store');
  await settle(80);
  assert.equal($('order-prices-error')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  assert.equal($('order-edit-save').disabled, true);
  assert.match($('order-draft-status').textContent, /No connection\./);

  await settle(1000);
  assert.deepEqual(saves.filter((body) => body.customer_id === OTHER.id), [], 'nothing saved under her');

  await view.click(view.byLabel('Remove Cola 200ml'));
  await settle(1000);
  assert.deepEqual(saves.at(-1), { ...saves.at(-1), customer_id: OTHER.id, items: [] }, 'without that line it saves');
  assert.equal($('order-edit-save').disabled, false);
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

  await __resetMemoryBackend();
  api.get = serving(async () => { throw new TypeError('Failed to fetch'); });
  const unread = orderForm(DRAFT, false);
  await settle(80);
  assert.match(addCard()?.getAttribute('aria-label') || '', /₱300\.00 per case/, 'a tablet still sells at the standard price');
  assert.equal($('order-prices-error'), null);
  unread.unmount();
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

test('the SIV form on the website with an old copy left in the browser says the line, and nothing when the read works', async () => {
  await nativeStore.setJson(PRODUCTS_KEY, [PRODUCT]);
  failingWith(FAILURES[0][1]);
  const view = sivForm(true);
  await settle(80);
  assert.equal($('siv-products-error')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  assert.doesNotMatch(document.body.textContent, SAYS_HELD_COPY);
  view.unmount();

  api.get = async (path) => (path.startsWith('/products') ? [PRODUCT] : []);
  const read = sivForm(true);
  await settle(80);
  assert.equal($('siv-products-error'), null);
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
      // The Audit Log's product filter reads the products on its own, and says its own line.
      const filterSays = $('audit-products-error')?.textContent === line ? 1 : 0;
      assert.equal(document.body.textContent.split(line).length - 1 - filterSays, 1, 'said once: no toast beside it');
      assert.doesNotMatch(document.body.textContent, SAYS_EMPTY);
      assert.doesNotMatch(document.body.textContent, STATES_A_COUNT);
      assert.doesNotMatch(document.body.textContent, TABLET_WORDING);
      assert.doesNotMatch(document.body.textContent, /offline/i, 'nothing beside it names an offline mode');
      assert.doesNotMatch(document.body.textContent, SAYS_HELD_COPY, 'no "last copy held": none is held');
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

test('the Audit Log\'s product filter on the website says its line when the products cannot be read, never an empty or old list', async () => {
  await nativeStore.setJson(PRODUCTS_KEY, [{ ...PRODUCT, sku: 'OLD-SKU' }]);
  api.get = async (path) => {
    if (path.startsWith('/products')) throw FAILURES[2][1]();
    if (path.startsWith('/audit?')) return [STOCK_ROW];
    return [];
  };
  const view = page(AuditPage, true);
  await settle(80);
  assert.equal($('audit-products-error')?.textContent, 'Database busy');
  assert.equal(view.byLabel('Filter by product'), null, 'no list to pick from');
  assert.doesNotMatch(document.body.textContent, /OLD-SKU/, 'no product from an old copy');
  assert.match(view.text(), /Recount of the shelf/, 'the log itself was read');

  api.get = async (path) => (path.startsWith('/products') ? [PRODUCT] : path.startsWith('/audit?') ? [STOCK_ROW] : []);
  await act(async () => { await refreshApp(); });
  await settle(80);
  assert.equal($('audit-products-error'), null);
  assert.match(view.byLabel('Filter by product')?.textContent || '', /C-8/);
  view.unmount();
});

test('the Audit Log\'s product filter outside the website keeps the held product list (Android unchanged)', async () => {
  await nativeStore.setJson(PRODUCTS_KEY, [PRODUCT]);
  api.get = async () => { throw new TypeError('Failed to fetch'); };
  const view = page(AuditPage, false);
  await settle(80);
  assert.equal($('audit-products-error'), null);
  assert.match(view.byLabel('Filter by product')?.textContent || '', /C-8/);
  view.unmount();
});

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

test('the Audit Log on the website with an old copy left in the browser: each list says its line, never the copy', async () => {
  await writeBackOfficeCache(AUDIT_INVENTORY_CACHE, [{ id: 30, product_name: 'Old Row', action_type: 'manual_adjustment',
    delta: 1, previous_value: 1, new_value: 2, reason: 'Old reason', created_at: '2026-12-01T02:00:00.000Z' }]);
  failingWith(FAILURES[0][1]);
  const view = page(AuditPage, true);
  await settle(80);
  assert.equal($('audit-load-error')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  assert.doesNotMatch(document.body.textContent, /Old reason/);
  assert.doesNotMatch(document.body.textContent, SAYS_HELD_COPY);

  await view.click($('audit-tab-activity'));
  await settle(80);
  assert.equal($('audit-activity-load-error')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  assert.doesNotMatch(document.body.textContent, SAYS_HELD_COPY);
  view.unmount();
});

// The Audit Log with one list's read left waiting: `settle(list)` ends it, here as a
// read that got no answer. The other list answers at once with its one row.
const STOCK_ROW = { id: 31, product_name: 'Cola 200ml', sku: 'C-8', action_type: 'manual_adjustment', delta: 2,
  previous_value: 8, new_value: 10, reason: 'Recount of the shelf', created_at: '2026-12-10T02:00:00.000Z' };
const ACTIVITY_ROW = { id: 41, entity_type: 'customer', entity_id: 5, action: 'updated',
  summary: 'Changed the phone number', created_at: '2026-12-10T02:00:00.000Z' };
function auditWithOneReadWaiting(waiting) {
  const fail = {};
  const answer = (list, row) => (list === waiting
    ? new Promise((_, reject) => { fail[list] = () => reject(FAILURES[1][1]()); })
    : [row]);
  api.get = async (path) => {
    if (path.startsWith('/audit/activity')) return answer('activity', ACTIVITY_ROW);
    if (path.startsWith('/audit')) return answer('stock', STOCK_ROW);
    return [];
  };
  return (list) => act(async () => { fail[list](); });
}

test('the Audit Log outside the website keeps one offline line for both lists (Android unchanged)', async () => {
  await writeBackOfficeCache(AUDIT_INVENTORY_CACHE, []);
  api.get = async () => { throw new TypeError('Failed to fetch'); };
  const view = page(AuditPage, false);
  await settle(80);
  assert.match(view.text(), /Viewing offline data/);
  assert.match(view.text(), /Last updated/);

  await view.click($('audit-tab-activity'));
  await settle(80);
  assert.match(document.body.textContent, /this device has no activity log saved yet/);
  assert.match(view.text(), /No activity recorded yet\./);
  assert.match(view.text(), /Viewing offline data/, 'the line stays up over the list with no copy held');
  assert.match(view.text(), /Last updated/);
  assert.equal($('audit-activity-load-error'), null);
  view.unmount();
});

test('the Audit Log on the website: the stock list\'s read failing late leaves the activity list as it was read', async () => {
  const failLate = auditWithOneReadWaiting('stock');
  const view = page(AuditPage, true);
  await settle();
  await view.click($('audit-tab-activity'));
  await settle(80);
  assert.match(view.text(), /Changed the phone number/);

  await failLate('stock');
  await settle(80);
  assert.match(view.text(), /Changed the phone number/, 'the list that was read stays');
  assert.equal($('audit-activity-load-error'), null);
  assert.doesNotMatch(document.body.textContent, new RegExp(WEBSITE_NO_ANSWER_MESSAGE));
  view.unmount();
});

test('the Audit Log on the website: the activity list\'s read failing late leaves the stock list as it was read', async () => {
  const failLate = auditWithOneReadWaiting('activity');
  const view = page(AuditPage, true);
  await settle(80);
  await view.click($('audit-tab-activity'));
  await view.click($('audit-tab-inventory'));
  await settle(80);
  assert.match(view.text(), /Recount of the shelf/);

  await failLate('activity');
  await settle(80);
  assert.match(view.text(), /Recount of the shelf/, 'the list that was read stays');
  assert.equal($('audit-load-error'), null);
  assert.doesNotMatch(document.body.textContent, new RegExp(WEBSITE_NO_ANSWER_MESSAGE));
  view.unmount();
});

test('the Audit Log on the website: an old copy of one list puts no held-copy line over the other when its read fails late', async () => {
  await writeBackOfficeCache(AUDIT_INVENTORY_CACHE, [STOCK_ROW]);
  const failLate = auditWithOneReadWaiting('stock');
  const view = page(AuditPage, true);
  await settle();
  await view.click($('audit-tab-activity'));
  await settle(80);

  await failLate('stock');
  await settle(80);
  assert.match(view.text(), /Changed the phone number/);
  assert.doesNotMatch(view.text(), /Last updated/, 'the activity list was read from the server, not from a copy');
  view.unmount();
});

test('Incoming Supplies shows no count from a held copy beside the failed-read line, on the website only', async () => {
  const hold = async () => {
    await writeBackOfficeCache(PK_CHECK_CACHE, { counts: { not_entered: 2 }, statement: { read_at: '2026-12-10T02:00:00.000Z' } });
    await writeBackOfficeCache(PHOTO_SETS_CACHE, {
      sets: [{ id: 1, client_key: 'set-1', taken_at: '2026-12-10T02:00:00.000Z', photos: [{ id: 11 }] }],
    });
  };
  await hold();
  failingWith(FAILURES[0][1]);
  const view = page(IncomingPage, true);
  await settle(80);
  assert.equal($('siv-list-load-error')?.textContent, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  assert.equal($('incoming-ar-not-entered'), null);
  assert.equal($('incoming-to-enter').textContent.trim(), 'To enter');
  view.unmount();

  await hold();
  api.get = async () => { throw new TypeError('Failed to fetch'); };
  const tablet = page(IncomingPage, false);
  await settle(80);
  assert.match($('incoming-ar-not-entered')?.textContent || '', /^2 bills on the AR not in Hub/);
  assert.equal($('incoming-to-enter').textContent.trim(), 'To enter (1)');
  tablet.unmount();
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

// ── A read that fails after a newer one was started ──────────────────────────

// A server whose first read under `path` gets no answer until the returned function ends
// it, as a read that got no answer in time. Every other read is answered at once.
function firstReadWaits(path, answer = served) {
  let fail = null;
  api.get = async (asked) => {
    if (!fail && asked.startsWith(path)) return new Promise((_, reject) => { fail = () => reject(FAILURES[1][1]()); });
    return answer(asked);
  };
  return () => act(async () => { fail(); });
}
function served(path) {
  if (path.startsWith('/products')) return [PRODUCT];
  if (/^\/customers(\?|$)/.test(path)) return [CUSTOMER];
  if (path.startsWith('/audit?')) return [STOCK_ROW];
  if (path.startsWith('/incoming/articles')) return { items: [], matches: [] };
  if (path.startsWith('/incoming/photo-sets')) return { sets: [] };
  return [];
}

// Each list, the read that waits, the line a failed read leaves, and what the server's
// answer puts on screen.
const LISTS = [
  ['Inventory', InventoryPage, '/products', 'inventory-load-error', /Cola 200ml/],
  ['Customers', CustomersPage, '/customers', 'customers-load-error', /Corner Store/],
  ['Tickets', TicketsPage, '/tickets', 'tickets-load-error', /No open tickets/],
  ['the Audit Log', AuditPage, '/audit?', 'audit-load-error', /Recount of the shelf/],
  ['Coca-Cola articles', ArticlesPage, '/incoming/articles', 'articles-load-error', /No Coca-Cola articles yet/],
  ['Incoming Supplies', IncomingPage, '/incoming/sivs', 'siv-list-load-error', /No SIVs entered yet/],
  ['To enter', ToEnterPage, '/incoming/photo-sets', 'toenter-load-error', /Nothing to enter/],
];

for (const [name, Page, path, lineId, shows] of LISTS) {
  test(`${name} on the website: a read that fails after a newer one answered leaves what the newer one read`, async () => {
    const failLate = firstReadWaits(path);
    const view = page(Page, true);
    await settle(80);
    await act(async () => { await refreshApp(); });
    await settle(80);

    await failLate();
    await settle(80);
    assert.match(view.text(), shows);
    assert.equal($(lineId), null);
    assert.doesNotMatch(view.text(), SAYS_HELD_COPY, 'the newer read came from the server, not from a copy');
    view.unmount();
  });
}

// A server whose every read under `path` gets no answer. The returned function ends the
// oldest one still waiting, as a read that got no answer in time.
function everyReadWaits(path) {
  const waiting = [];
  api.get = async (asked) => {
    if (asked.startsWith(path)) return new Promise((_, reject) => { waiting.push(() => reject(FAILURES[1][1]())); });
    return served(asked);
  };
  return () => act(async () => { waiting.shift()(); });
}

// A number of the list's own rows or pages. A filter's "(0)" is not one: Incoming
// Supplies shows its filters, counts and all, while its list is being read.
const STATES_ROWS = /Showing \d|Page \d+ of|\d+ (products?|entr(y|ies)) /;

for (const [name, Page, path, lineId] of LISTS) {
  test(`${name} on the website: a read that fails while a newer one still waits says nothing until that one is back`, async () => {
    const failOldest = everyReadWaits(path);
    const view = page(Page, true);
    await settle(80);
    await act(async () => { await refreshApp({ waitCapMs: 20 }); });
    await settle(80);

    await failOldest();
    await settle(80);
    assert.equal($(lineId), null, 'the newer read has not come back');
    assert.doesNotMatch(view.text(), SAYS_EMPTY);
    assert.doesNotMatch(view.text(), STATES_ROWS);

    await failOldest();
    await settle(80);
    assert.equal($(lineId)?.textContent, WEBSITE_NO_ANSWER_MESSAGE);
    assert.doesNotMatch(view.text(), SAYS_EMPTY);
    view.unmount();
  });
}

test('Customers on the website with a copy held: a read that fails late puts no held copy over the newer rows', async () => {
  await nativeStore.setJson(CUSTOMERS_KEY, [OTHER]);
  const failLate = firstReadWaits('/customers');
  const view = page(CustomersPage, true);
  await settle();
  await act(async () => { await refreshApp(); });
  await settle();

  await failLate();
  await settle();
  assert.match(view.text(), /Corner Store/);
  assert.doesNotMatch(view.text(), /Other Store/);
  assert.doesNotMatch(view.text(), SAYS_HELD_COPY);
  view.unmount();
});

test('Customers outside the website: a read that fails late still falls back to the held copy (Android unchanged)', async () => {
  await nativeStore.setJson(CUSTOMERS_KEY, [OTHER]);
  const failLate = firstReadWaits('/customers');
  const view = page(CustomersPage, false);
  await settle();
  await act(async () => { await refreshApp(); });
  await settle();

  await failLate();
  await settle();
  assert.match(view.text(), /Other Store/);
  assert.doesNotMatch(view.text(), /Corner Store/);
  view.unmount();
});

test('the customer panel on the website: one tab\'s prices failing late leave the other tab\'s prices as read', async () => {
  let failPickup = null;
  api.get = async (path) => {
    if (path === '/customers/5') return { ...CUSTOMER, orders: [] };
    if (path.includes('order_type=pickup')) return new Promise((_, reject) => { failPickup = () => reject(FAILURES[1][1]()); });
    if (path.includes('order_type=delivery')) return [AGREED];
    return [];
  };
  const view = mount(React.createElement(CustomerDetailPanel, {
    customerId: 5, website: true, onClose: () => {}, onSaved: () => {},
  }));
  await settle();
  const tab = (label) => view.all('button').find((b) => b.textContent.trim() === label);
  await view.click(tab('Pickup'));
  await view.click(tab('Delivery'));
  await settle();
  assert.match(view.text(), /280\.00/);

  await act(async () => { failPickup(); });
  await settle();
  assert.match(view.text(), /280\.00/, 'the Delivery prices that were read stay');
  assert.equal($('customer-prices-error'), null);
  view.unmount();
});
