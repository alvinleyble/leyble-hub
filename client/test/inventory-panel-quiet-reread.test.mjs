// A product's panel open on Inventory, a price being typed: a quiet re-read of the list
// behind it (the connection coming back, a background send finishing) used to hand the
// panel a new copy of its row, which made it read its product again — spinner, then the
// form filled back in from the server, dropping what was typed. Reproduced on the
// tablet and phone emulators, 2026-12-18.
//
// A quiet re-read still refreshes a panel nobody is typing in, and a deliberate reload
// (saving, closing and opening again) still reads fresh values.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { __resetMemoryBackend } from '../src/offline/nativeStore.js';
import { __clearOutbox } from '../src/offline/outbox.js';

const InventoryPage = (await import('../src/pages/inventory/InventoryPage.jsx')).default;

const PRODUCT = {
  id: 1, name: 'Coke 1.5L', sku: 'C-1.5', category: 'Soda', unit: 'case', current_stock: 10,
  base_wholesale_price: '300.00', deposit_fee: '0.00', units_per_case: 12, is_active: true,
  requires_bottle_return: false,
};

let saved = {};
let server;
let detailReads;

beforeEach(async () => {
  saved = { get: api.get, post: api.post, patch: api.patch, del: api.del, request: api.request };
  await __resetMemoryBackend();
  await __clearOutbox();
  localStorage.clear();
  localStorage.setItem('activeProfile', 'josie');
  server = { ...PRODUCT };
  detailReads = 0;
  api.get = async (path) => {
    if (path.startsWith('/products/')) { detailReads += 1; return { ...server, audit_log: [] }; }
    if (path.startsWith('/products')) return [{ ...server }];
    return [];
  };
});

afterEach(() => {
  Object.assign(api, saved);
});

const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

// React's own onChange, called with the value set (as price-history.test.mjs does):
// jsdom's input event does not reach React's change plugin here.
function type(el, value) {
  act(() => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(el, value);
    const key = Object.keys(el).find((k) => k.startsWith('__reactProps'));
    el[key].onChange({ target: { type: el.type, value } });
  });
}

const panel = (r) => r.container.querySelector('[data-testid="product-detail"]');
// The first ₱ field in the form is the wholesale price.
const priceInput = (r) => panel(r)?.querySelector('input[type="number"][step="0.01"]');

async function openEditing() {
  const r = render(React.createElement(ToastProvider, null, React.createElement(InventoryPage)));
  await settle();
  r.click(r.all('[data-testid="inventory-row"]')[0]);
  await settle();
  r.click(panel(r).querySelector('[data-testid="product-edit-details"]'));
  await settle();
  return r;
}

const QUIET_REREADS = [
  ['the connection coming back', () => window.dispatchEvent(new window.Event('online'))],
  ['a background send finishing', () => window.dispatchEvent(
    new window.CustomEvent('leyble:drain-complete', { detail: { sent: 1, waiting: 0 } }))],
];

for (const [name, fire] of QUIET_REREADS) {
  test(`Inventory panel: a quiet re-read of the list (${name}) keeps the price being typed`, async () => {
    const r = await openEditing();
    type(priceInput(r), '345');
    assert.equal(priceInput(r).value, '345');

    server.current_stock = 7; // the list behind it really did change
    await act(async () => { fire(); });
    await settle();

    assert.ok(priceInput(r), 'the form is still open');
    assert.equal(priceInput(r).value, '345', 'what was typed is still there');
    r.unmount();
  });
}

test('Inventory panel: a quiet re-read still refreshes a panel nobody is typing in', async () => {
  const r = render(React.createElement(ToastProvider, null, React.createElement(InventoryPage)));
  await settle();
  r.click(r.all('[data-testid="inventory-row"]')[0]);
  await settle();
  assert.match(panel(r).textContent, /300\.00/);
  const before = detailReads;

  server.base_wholesale_price = '320.00';
  await act(async () => { window.dispatchEvent(new window.Event('online')); });
  await settle();

  assert.ok(detailReads > before, 'the panel read its product again');
  assert.match(panel(r).textContent, /320\.00/, 'and shows what the server holds now');
  r.unmount();
});

test('Inventory panel: closing and opening again reads fresh values into the form', async () => {
  const r = await openEditing();
  type(priceInput(r), '345');
  r.click(panel(r).querySelector('[aria-label="Close panel"]'));
  await settle();

  server.base_wholesale_price = '320.00';
  r.click(r.all('[data-testid="inventory-row"]')[0]);
  await settle();
  r.click(panel(r).querySelector('[data-testid="product-edit-details"]'));
  await settle();

  assert.equal(priceInput(r).value, '320.00');
  r.unmount();
});
