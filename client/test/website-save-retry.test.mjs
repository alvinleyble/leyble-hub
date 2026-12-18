// A website save tried again after "No answer from the server. Try again." (ADR 0027 #9).
//
// The website sends each save at once with a retry key and keeps nothing. A save that
// gets no answer may still have landed, so its key is held until the server answers:
// Save pressed again goes under the same key, and the server (which answers a spent key
// with what it made, server/test/website-save-retry-key.test.js) saves it once. A success
// or a refusal (4xx) forgets the key; a 5xx says nothing about the earlier try, so it keeps
// it. The tablets' outbox is untouched: each record keeps the key it was given, and nothing
// held for the website reaches it.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../src/api/client.js';
import { __resetMemoryBackend } from '../src/offline/nativeStore.js';
import { enqueue, ref, listRecords, drainOutbox, __clearOutbox } from '../src/offline/outbox.js';
import { __resetMutationKeys } from '../src/offline/intentKeys.js';
import { logDeliveryLocalFirst } from '../src/offline/deliveries.js';
import { WEBSITE_NO_ANSWER_MESSAGE, WEBSITE_NO_CONNECTION_MESSAGE } from '../src/config/website.js';

// A stand-in for the Hub's server: it saves a create and answers a key it already spent
// with the row that key made, as the real routes do. `lose` makes the next answer get lost
// on the way back AFTER the save landed: the 5-second timeout the website reports as no
// answer. `down` makes requests never reach it.
function fakeHub() {
  const hub = {
    rows: [], byKey: new Map(), calls: [], lose: 0, down: false, refuse: null,
    async request(path, opts = {}) {
      const body = opts.body ? JSON.parse(opts.body) : null;
      hub.calls.push({ path, method: opts.method, body });
      if (hub.down) throw new TypeError('Failed to fetch');
      if (hub.refuse) { const r = hub.refuse; hub.refuse = null; throw Object.assign(new Error(r.error), r); }
      let row = body?.request_key ? hub.byKey.get(body.request_key) : null;
      if (!row) {
        row = { id: hub.rows.length + 1, path, ...body };
        hub.rows.push(row);
        if (body?.request_key) hub.byKey.set(body.request_key, row);
      }
      if (hub.lose > 0) {
        hub.lose -= 1;
        throw Object.assign(new Error('signal is aborted without reason'), { name: 'AbortError', timedOut: true });
      }
      return row;
    },
  };
  return hub;
}

let saved;
let hub;

beforeEach(async () => {
  saved = { request: api.request };
  await __resetMemoryBackend();
  await __clearOutbox();
  __resetMutationKeys();
  hub = fakeHub();
  api.request = (path, opts) => hub.request(path, opts);
});

afterEach(() => {
  Object.assign(api, saved);
});

const addCustomer = (name = 'Tindahan ni Aling Nena') => enqueue({
  entityType: 'customer', endpoint: '/customers', method: 'POST',
  payload: { name, customer_type: 'regular', phone: null, address: null, notes: null },
  profileKey: 'owner@example.test', website: true,
});

test('a customer saved, no answer, Save again: the same key goes, and the server keeps one customer', async () => {
  hub.lose = 1;
  await assert.rejects(addCustomer, { message: WEBSITE_NO_ANSWER_MESSAGE });
  assert.equal(hub.rows.length, 1, 'the first try landed');
  const rec = await addCustomer();
  assert.equal(rec.sent, true);
  const [first, second] = hub.calls;
  assert.equal(second.body.request_key, first.body.request_key, 'tried again under the same key');
  assert.equal(rec.request_key, first.body.request_key);
  assert.equal(hub.rows.length, 1, 'one customer, not two');
  assert.equal(rec.response.id, hub.rows[0].id);
  assert.deepEqual(await listRecords(), [], 'still nothing kept in the browser');
});

test('no answer twice, then an answer: every try goes under the first key', async () => {
  hub.lose = 2;
  await assert.rejects(addCustomer);
  await assert.rejects(addCustomer);
  await addCustomer();
  assert.equal(new Set(hub.calls.map((c) => c.body.request_key)).size, 1);
  assert.equal(hub.rows.length, 1);
});

test('no connection at all, then Save again: the same key (harmless: nothing had landed)', async () => {
  hub.down = true;
  await assert.rejects(addCustomer, { message: WEBSITE_NO_CONNECTION_MESSAGE });
  hub.down = false;
  await addCustomer();
  assert.equal(hub.calls[0].body.request_key, hub.calls[1].body.request_key);
  assert.equal(hub.rows.length, 1);
});

test('after an answer the next identical save is a NEW save, with a new key', async () => {
  await addCustomer('Sari-sari');
  await addCustomer('Sari-sari');
  assert.notEqual(hub.calls[0].body.request_key, hub.calls[1].body.request_key);
  assert.equal(hub.rows.length, 2, 'two customers on purpose are two customers');
});

test('a refusal is an answer: the key is forgotten, and the next try is a new save', async () => {
  hub.lose = 1;
  await assert.rejects(addCustomer);
  hub.refuse = { status: 400, error: 'name is required' };
  await assert.rejects(addCustomer, { message: 'name is required', status: 400 });
  await addCustomer();
  const keys = hub.calls.map((c) => c.body.request_key);
  assert.equal(keys[1], keys[0], 'the try after no answer kept the key');
  assert.notEqual(keys[2], keys[1], 'the try after the refusal did not');
});

test('a 5xx is no proof the first try did not land: the key is kept, and the next try still answers with it', async () => {
  hub.lose = 1;
  await assert.rejects(addCustomer, { message: WEBSITE_NO_ANSWER_MESSAGE });
  hub.refuse = { status: 500, error: 'Database busy', data: { error: 'Database busy' } };
  await assert.rejects(addCustomer, { message: 'Database busy', status: 500 });
  const rec = await addCustomer();
  assert.equal(new Set(hub.calls.map((c) => c.body.request_key)).size, 1, 'every try under the first key');
  assert.equal(hub.rows.length, 1, 'one customer, not two');
  assert.equal(rec.response.id, hub.rows[0].id);
});

test('a different save made after no answer is not mistaken for the first', async () => {
  hub.lose = 1;
  await assert.rejects(() => addCustomer('Unang Tindahan'));
  await addCustomer('Ikalawang Tindahan');
  assert.notEqual(hub.calls[0].body.request_key, hub.calls[1].body.request_key);
  assert.equal(hub.rows.length, 2);
});

test('a custom price saved from the order form, no answer, Save again: the same key, one row in the history', async () => {
  const save = () => enqueue({
    entityType: 'customer_price', endpoint: '/customers/7/prices',
    payload: { product_id: 3, custom_unit_price: 95, order_type: 'delivery' },
    profileKey: 'owner@example.test', website: true,
  });
  hub.lose = 1;
  await assert.rejects(save);
  await save();
  assert.equal(hub.calls[1].body.request_key, hub.calls[0].body.request_key);
  assert.equal(hub.rows.length, 1, 'one price row in the history');
});

// A custom price is a history whose newest row is the price in force (GET /customers/:id/prices
// answers DISTINCT ON product, newest first).
const setPrice = (price, { product = 3, orderType = 'delivery' } = {}) => enqueue({
  entityType: 'customer_price', endpoint: '/customers/7/prices',
  payload: { product_id: product, custom_unit_price: price, order_type: orderType },
  profileKey: 'owner@example.test', website: true,
});
const priceInForce = (product = 3, orderType = 'delivery') => hub.rows
  .filter((r) => r.path === '/customers/7/prices' && r.product_id === product && r.order_type === orderType)
  .at(-1)?.custom_unit_price;

test('₱100 with no answer, then ₱110 saved, then ₱100 again: a new save, and ₱100 is the price in force', async () => {
  hub.lose = 1;
  await assert.rejects(() => setPrice(100));
  await setPrice(110);
  const again = await setPrice(100);
  const keys = hub.calls.map((c) => c.body.request_key);
  assert.notEqual(keys[2], keys[0], 'the held ₱100 key is not replayed over the later ₱110');
  assert.equal(hub.rows.length, 3, 'three rows in the history');
  assert.equal(again.response.id, 3);
  assert.equal(priceInForce(), 100);
});

test('₱100 with no answer, then ₱110 with no answer, then ₱100 again: ₱100 is still the price in force', async () => {
  hub.lose = 2;
  await assert.rejects(() => setPrice(100));
  await assert.rejects(() => setPrice(110));
  await setPrice(100);
  const keys = hub.calls.map((c) => c.body.request_key);
  assert.equal(new Set(keys).size, 3, 'each price sent under its own key');
  assert.equal(priceInForce(), 100);
});

test('another product\'s or order type\'s price saved meanwhile leaves a held price key alone', async () => {
  hub.lose = 1;
  await assert.rejects(() => setPrice(100));
  await setPrice(90, { product: 4 });
  await setPrice(80, { orderType: 'pickup' });
  await setPrice(100);
  const keys = hub.calls.map((c) => c.body.request_key);
  assert.equal(keys[3], keys[0], 'the same ₱100 save, tried again');
  assert.equal(hub.rows.length, 3, 'the ₱100 row is not made twice');
  assert.equal(priceInForce(), 100);
});

test('a customer and her price in one save: the price resolves the customer from its answer and is keyed alone', async () => {
  const customer = await addCustomer('Bago');
  hub.lose = 1;
  const price = () => enqueue({
    entityType: 'customer_price', endpoint: '/customers/:customerId/prices',
    endpointParams: { customerId: ref(customer.id, 'id') },
    payload: { product_id: 3, custom_unit_price: 95, order_type: 'delivery' },
    profileKey: 'owner@example.test', dependsOn: [customer.id], website: true,
  });
  await assert.rejects(price);
  await price();
  const prices = hub.calls.filter((c) => c.path.endsWith('/prices'));
  assert.deepEqual(prices.map((c) => c.path), [`/customers/${customer.response.id}/prices`, `/customers/${customer.response.id}/prices`]);
  assert.equal(prices[1].body.request_key, prices[0].body.request_key);
  assert.equal(hub.rows.filter((r) => r.path.endsWith('/prices')).length, 1);
});

test('an SIV with no answer, entered again into a truckload it starts: the same key, though the truckload key is new', async () => {
  const payload = (truckloadKey) => ({
    supplier_name: 'Coca-Cola', delivery_no: '0081234567', load_no: '55501', received_at: '2026-12-16',
    items: [{ product_id: 3, quantity_received: 40 }], truckload_key: truckloadKey, truckload_number: '55501',
  });
  // An SIV's save asks once more by itself when its answer is lost (deliveries.js), so
  // two lost answers are what reach the person as "No answer".
  hub.lose = 2;
  await assert.rejects(() => logDeliveryLocalFirst(payload('tl-first'), { profileKey: 'owner@example.test', website: true }));
  const out = await logDeliveryLocalFirst(payload('tl-second'), { profileKey: 'owner@example.test', website: true });
  assert.equal(out.refused, undefined, 'not refused as a Delivery No already entered');
  assert.equal(out.synced, true);
  assert.equal(hub.calls.length, 3);
  assert.equal(new Set(hub.calls.map((c) => c.body.request_key)).size, 1);
  assert.equal(hub.rows.length, 1);
  // Once the list shows that truckload as the server's, the try names it by id: still the same save.
  hub.calls.length = 0;
  hub.lose = 2;
  const second = { ...payload('tl-x'), delivery_no: '0081234568' };
  await assert.rejects(() => logDeliveryLocalFirst(second, { profileKey: 'owner@example.test', website: true }));
  const { truckload_key: _k, truckload_number: _n, ...byId } = second;
  await logDeliveryLocalFirst({ ...byId, truckload_id: 900 }, { profileKey: 'owner@example.test', website: true });
  assert.equal(hub.calls.length, 3);
  assert.equal(new Set(hub.calls.map((c) => c.body.request_key)).size, 1);
});

test('a PATCH carries no key and holds none (unchanged)', async () => {
  hub.lose = 1;
  const patch = () => enqueue({
    entityType: 'customer_update', endpoint: '/customers/5', method: 'PATCH',
    payload: { phone: '09000000000' }, profileKey: 'owner@example.test', website: true,
  });
  await assert.rejects(patch);
  await patch();
  assert.deepEqual(hub.calls.map((c) => c.body.request_key), [undefined, undefined]);
});

// ── The tablets: unchanged ──────────────────────────────────────────────────

test('on a tablet each record keeps its own key; a held website key never reaches the outbox', async () => {
  // A website save left without an answer holds its key...
  hub.lose = 1;
  await assert.rejects(addCustomer);
  const websiteKey = hub.calls[0].body.request_key;
  hub.calls.length = 0;
  // ...and a tablet record of the very same customer is queued with a key of its own.
  const queue = () => enqueue({
    entityType: 'customer', endpoint: '/customers', method: 'POST',
    payload: { name: 'Tindahan ni Aling Nena', customer_type: 'regular', phone: null, address: null, notes: null },
    profileKey: 'owner@example.test', website: false,
  });
  const a = await queue();
  const b = await queue();
  assert.equal(a.sent, undefined, 'queued, not sent by enqueue');
  assert.ok(a.request_key && b.request_key);
  assert.notEqual(a.request_key, websiteKey);
  assert.notEqual(a.request_key, b.request_key, 'two records, two keys, as before');

  // The drain resends a record that got no answer under the record's own key.
  hub.lose = 1;
  await drainOutbox();
  await drainOutbox();
  const sentKeys = hub.calls.map((c) => c.body.request_key);
  assert.ok(sentKeys.every((k) => k === a.request_key || k === b.request_key), 'only the records\' own keys');
  assert.ok(!sentKeys.includes(websiteKey));
  assert.equal(sentKeys.filter((k) => k === a.request_key).length, 2, 'the record with no answer went again, same key');
  assert.deepEqual(await listRecords(), []);
});
