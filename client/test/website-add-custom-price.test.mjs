// The Customers panel's Add Custom Price, tried again after "No answer from the server.
// Try again." (ADR 0027 #9).
//
// customer_product_prices is append-only, so a price saved twice is a second row in the
// history for good. On the website the save holds its retry key while its outcome is
// unknown, like every other website save: Save Price pressed again goes under the same
// key, and the server (which answers a spent key with the row it made,
// server/test/website-save-retry-key.test.js) appends one row. On a tablet the save is
// the bare post it always was: no key, nothing queued.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { __resetMemoryBackend } from '../src/offline/nativeStore.js';
import { listRecords, __clearOutbox } from '../src/offline/outbox.js';
import { __resetMutationKeys } from '../src/offline/intentKeys.js';
import { WEBSITE_NO_ANSWER_MESSAGE } from '../src/config/website.js';

const CustomerDetailPanel = (await import('../src/pages/customers/CustomerDetailPanel.jsx')).default;

const PRODUCT = { id: 1, name: 'Cola 200ml', sku: 'C-8', category: 'Softdrinks', unit: 'cs',
  base_wholesale_price: 300, current_stock: 10, units_per_case: 24, is_active: true };
const CUSTOMER = { id: 5, name: 'Corner Store', customer_type: 'regular', is_active: true, orders: [] };

const settle = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

// A stand-in for the Hub's server: a price POST appends a row, and a key it already spent
// is answered with the row that key made. `lose` loses the next answer on the way back
// AFTER the row was appended: the 5-second timeout. `refuse` answers the next request with
// that error before anything is appended.
function fakeHub() {
  const hub = {
    rows: [], byKey: new Map(), calls: [], lose: 0, refuse: null,
    async request(path, opts = {}) {
      const body = opts.body ? JSON.parse(opts.body) : null;
      hub.calls.push({ path, method: opts.method, body });
      if (hub.refuse) { const r = hub.refuse; hub.refuse = null; throw Object.assign(new Error(r.error), r); }
      let row = body?.request_key ? hub.byKey.get(body.request_key) : null;
      if (!row) {
        row = { id: hub.rows.length + 1, customer_id: 5, product_name: PRODUCT.name, sku: PRODUCT.sku, ...body };
        hub.rows.push(row);
        if (body?.request_key) hub.byKey.set(body.request_key, row);
      }
      if (hub.lose > 0) {
        hub.lose -= 1;
        throw Object.assign(new Error(WEBSITE_NO_ANSWER_MESSAGE), { name: 'AbortError', timedOut: true });
      }
      return row;
    },
  };
  return hub;
}

let saved;
let hub;
const mounted = [];

beforeEach(async () => {
  saved = { get: api.get, post: api.post, request: api.request };
  await __resetMemoryBackend();
  await __clearOutbox();
  __resetMutationKeys();
  localStorage.setItem('activeProfile', 'josie@leyblestore.com');
  hub = fakeHub();
  api.get = async (path) => {
    if (path === '/customers/5') return CUSTOMER;
    if (path.startsWith('/customers/5/prices')) return hub.rows;
    if (path.startsWith('/products')) return [PRODUCT];
    return [];
  };
  api.request = (path, opts) => hub.request(path, opts);
  api.post = (path, body) => hub.request(path, { method: 'POST', body: JSON.stringify(body) });
});

afterEach(() => {
  for (const view of mounted.splice(0)) { try { view.unmount(); } catch { /* already down */ } }
  document.body.innerHTML = '';
  Object.assign(api, saved);
  localStorage.clear();
});

// Opens the panel, then + Set Price, picks the product and types ₱280.00.
async function openPriceForm(website) {
  const view = render(React.createElement(ToastProvider, null, React.createElement(CustomerDetailPanel, {
    customerId: 5, website, onClose: () => {}, onSaved: () => {},
  })));
  mounted.push(view);
  await settle();
  await view.click(view.all('button').find((b) => b.textContent.trim() === '+ Set Price'));
  await settle();
  const picker = view.container.querySelector('input[role="combobox"]');
  await act(async () => {
    const props = Object.keys(picker).find((k) => k.startsWith('__reactProps'));
    picker[props].onChange({ target: { value: 'C-8', type: 'text' } });
  });
  const row = view.all('[role="option"] button').find((b) => b.textContent.includes('C-8'));
  await act(async () => { row.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true })); });
  const price = view.container.querySelector('input[type="number"]');
  await act(async () => {
    const props = Object.keys(price).find((k) => k.startsWith('__reactProps'));
    price[props].onChange({ target: { value: '280' } });
  });
  const save = async () => {
    await view.click(view.all('button').find((b) => b.textContent.trim() === 'Save Price'));
    await settle();
  };
  return { view, save };
}

const priceCalls = () => hub.calls.filter((c) => c.path === '/customers/5/prices' && c.method === 'POST');

test('website: Save Price, no answer, Save Price again: the same key goes, and the history gets one row', async () => {
  const { view, save } = await openPriceForm(true);
  hub.lose = 1;
  await save();
  assert.match(document.body.textContent, new RegExp(WEBSITE_NO_ANSWER_MESSAGE.replace('.', '\\.')));
  assert.equal(hub.rows.length, 1, 'the first try landed');

  await save();
  const [first, second] = priceCalls();
  assert.ok(first.body.request_key, 'the save carries a retry key');
  assert.equal(second.body.request_key, first.body.request_key, 'tried again under the same key');
  assert.deepEqual(
    { product_id: second.body.product_id, custom_unit_price: second.body.custom_unit_price, order_type: second.body.order_type },
    { product_id: 1, custom_unit_price: 280, order_type: 'delivery' },
  );
  assert.equal(hub.rows.length, 1, 'one price row, not two');
  assert.match(view.text(), /Custom price set\.|280/);
  assert.deepEqual(await listRecords(), [], 'nothing kept in the browser');
});

test('website: a 500 on the retry keeps the key, so the third try still answers with the first row', async () => {
  const { save } = await openPriceForm(true);
  hub.lose = 1;
  await save();
  hub.refuse = { status: 500, error: 'Database busy', data: { error: 'Database busy' } };
  await save();
  await save();
  const keys = priceCalls().map((c) => c.body.request_key);
  assert.equal(keys.length, 3);
  assert.equal(new Set(keys).size, 1, 'every try under the first key');
  assert.equal(hub.rows.length, 1, 'one price row, not two');
});

test('website: two prices saved on purpose, each answered, are two rows', async () => {
  const { save } = await openPriceForm(true);
  await save();
  const { save: saveAgain } = await openPriceForm(true);
  await saveAgain();
  const keys = priceCalls().map((c) => c.body.request_key);
  assert.notEqual(keys[0], keys[1]);
  assert.equal(hub.rows.length, 2);
});

test('tablet: Save Price is the bare post it was: no retry key, nothing queued', async () => {
  api.request = async () => { throw new Error('a tablet sends no website save'); };
  const { save } = await openPriceForm(false);
  hub.lose = 1;
  await save();
  await save();
  const calls = priceCalls();
  assert.equal(calls.length, 2);
  for (const call of calls) {
    assert.deepEqual(call.body, { product_id: 1, custom_unit_price: 280, notes: null, order_type: 'delivery' });
  }
  assert.deepEqual(await listRecords(), [], 'never put in the outbox');
});
