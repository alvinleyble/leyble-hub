// ADR 0027 — the website's limits (piece 2): no new orders and no draft made into one,
// no photo taking or adding, and every save needs a connection — nothing is queued in
// the browser. Each limit is driven through its explicit `website` argument (the switch
// reads off under the test loader), and each has its Android side pinned unchanged.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { nativeStore, __resetMemoryBackend } from '../src/offline/nativeStore.js';
import { OUTBOX_PREFIX } from '../src/offline/keys.js';
import { __resetIssuance } from '../src/offline/station.js';
import { enqueue, ref, listRecords, __clearOutbox } from '../src/offline/outbox.js';
import { __clearBackOfficeCache } from '../src/offline/backOfficeCache.js';
import {
  websiteNetworkFailure, WEBSITE_NO_CONNECTION_MESSAGE, WEBSITE_NO_CONNECTION_READ_MESSAGE,
  WEBSITE_NO_ANSWER_MESSAGE,
} from '../src/config/website.js';

const OrderCreateModal = (await import('../src/pages/orders/OrderCreateModal.jsx')).default;
const IncomingPage = (await import('../src/pages/incoming/IncomingPage.jsx')).default;
const OfflineBanner = (await import('../src/components/ui/OfflineBanner.jsx')).default;
const { WEBSITE_OFFLINE_BANNER } = await import('../src/components/ui/OfflineBanner.jsx');
const StatusLight = (await import('../src/components/layout/StatusLight.jsx')).default;
const ProfileSection = (await import('../src/pages/settings/ProfileSection.jsx')).default;
const DeviceSection = (await import('../src/pages/settings/DeviceSection.jsx')).default;
const { WebSerialTestPanel } = await import('../src/pages/settings/PrinterSection.jsx');
const { AuthProvider } = await import('../src/context/AuthContext.jsx');

const settle = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const $ = (root, id) => root.querySelector(`[data-testid="${id}"]`);

// A fetch that never reached the server, as the browser reports it.
const noConnection = () => Object.assign(new TypeError('Failed to fetch'));

let saved = {};
let calls;

beforeEach(async () => {
  saved = { get: api.get, post: api.post, patch: api.patch, put: api.put, del: api.del, request: api.request };
  await __resetMemoryBackend();
  __resetIssuance();
  await __clearOutbox();
  await __clearBackOfficeCache();
  localStorage.setItem('activeProfile', 'josie');
  calls = [];
});

afterEach(() => {
  Object.assign(api, saved);
  localStorage.clear();
});

async function storedOutboxKeys() {
  return nativeStore.keysWithPrefix(OUTBOX_PREFIX);
}

// ── Saving needs a connection: nothing is queued ─────────────────────────────

test('on the website a write is sent at once and nothing is kept in the browser', async () => {
  api.request = async (path, opts) => {
    calls.push({ path, method: opts.method, body: JSON.parse(opts.body) });
    return { id: 77, name: 'Tindahan' };
  };
  const rec = await enqueue({
    entityType: 'customer', endpoint: '/customers', method: 'POST',
    payload: { name: 'Tindahan' }, profileKey: 'josie', website: true,
  });
  assert.equal(rec.sent, true);
  assert.deepEqual(rec.response, { id: 77, name: 'Tindahan' });
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), ['POST /customers']);
  assert.ok(calls[0].body.request_key, 'the retry key rides on it, as on a drained create');
  assert.deepEqual(await listRecords(), []);
  assert.deepEqual(await storedOutboxKeys(), [], 'not even the id counter is written');
});

test('on the website, no connection: the save throws "No connection. Nothing was saved." and nothing is kept', async () => {
  api.request = async () => { throw noConnection(); };
  await assert.rejects(
    () => enqueue({
      entityType: 'customer_update', endpoint: '/customers/5', method: 'PATCH',
      payload: { phone: '0917' }, profileKey: 'josie', website: true,
    }),
    { message: WEBSITE_NO_CONNECTION_MESSAGE },
  );
  assert.deepEqual(await listRecords(), []);
  assert.deepEqual(await storedOutboxKeys(), []);
});

test('on the website, a refusal says the server\'s own words and nothing is kept', async () => {
  api.request = async () => { throw Object.assign(new Error('Delivery No already entered'), { status: 409 }); };
  await assert.rejects(
    () => enqueue({
      entityType: 'customer', endpoint: '/customers', payload: { name: 'X' }, profileKey: 'josie', website: true,
    }),
    { message: 'Delivery No already entered', status: 409 },
  );
  assert.deepEqual(await listRecords(), []);
});

test('on the website a write that names an earlier one of the same save resolves from its answer', async () => {
  api.request = async (path, opts) => {
    calls.push({ path, method: opts.method });
    return path === '/customers' ? { id: 41 } : { ok: true };
  };
  const customer = await enqueue({
    entityType: 'customer', endpoint: '/customers', payload: { name: 'Bago' }, profileKey: 'josie', website: true,
  });
  await enqueue({
    entityType: 'customer_price', endpoint: '/customers/:customerId/prices',
    endpointParams: { customerId: ref(customer.id, 'id') }, payload: { product_id: 1, custom_unit_price: 90 },
    profileKey: 'josie', dependsOn: [customer.id], website: true,
  });
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), ['POST /customers', 'POST /customers/41/prices']);
});

test('outside the website a write is still queued first, sent by the drain (Android unchanged)', async () => {
  api.request = async (path) => { calls.push(path); return { id: 1 }; };
  const rec = await enqueue({
    entityType: 'customer', endpoint: '/customers', payload: { name: 'Tindahan' }, profileKey: 'josie', website: false,
  });
  assert.equal(rec.sent, undefined);
  assert.deepEqual(calls, [], 'enqueue itself sends nothing');
  assert.deepEqual((await listRecords()).map((r) => r.id), [rec.id]);
});

test('the website\'s words for a request that did not reach the server', () => {
  const write = websiteNetworkFailure(noConnection(), { write: true });
  assert.equal(write.message, WEBSITE_NO_CONNECTION_MESSAGE);
  assert.equal(write.websiteNotSaved, true);
  assert.equal(websiteNetworkFailure(noConnection(), { write: false }).message, WEBSITE_NO_CONNECTION_READ_MESSAGE);
  // Sent and not answered in time: it may have landed, so it does not claim nothing was saved.
  const timedOut = websiteNetworkFailure(Object.assign(new Error('aborted'), { timedOut: true }), { write: true });
  assert.equal(timedOut.message, WEBSITE_NO_ANSWER_MESSAGE);
  assert.equal(timedOut.websiteNotSaved, undefined);
  // The site's forwarder could not reach the Hub's server: no connection, as the page sees it.
  const forwarder = Object.assign(new Error('The Hub server did not answer. Try again in a minute.'),
    { status: 502, data: { code: 'hub_unreachable' } });
  assert.equal(websiteNetworkFailure(forwarder, { write: true }).message, WEBSITE_NO_CONNECTION_MESSAGE);
  // The host in front of the Hub answering for an app that is not running: no Hub JSON.
  const host = Object.assign(new Error('Request failed (503)'), { status: 503, data: null });
  assert.equal(websiteNetworkFailure(host, { write: true }).message, WEBSITE_NO_CONNECTION_MESSAGE);
  const hub503 = Object.assign(new Error('Database busy'), { status: 503, data: { error: 'Database busy' } });
  assert.equal(websiteNetworkFailure(hub503).message, 'Database busy', 'the Hub\'s own 503 keeps its words');
  const gatewayTimeout = Object.assign(new Error('Request failed (504)'), { status: 504, data: null });
  assert.equal(websiteNetworkFailure(gatewayTimeout).message, 'Request failed (504)', 'a 504 may have landed');
  const refused = Object.assign(new Error('Not allowed'), { status: 403 });
  assert.equal(websiteNetworkFailure(refused).message, 'Not allowed', 'a server answer keeps its own words');
});

// ── Orders: a draft is edited, saved and deleted, never made into an order ───

const products = [
  { id: 1, name: 'Coke Sakto 200ml', sku: 'C-8', category: 'Softdrinks', unit: 'cs', base_wholesale_price: 300, is_active: true },
];
const customers = [{ id: 1, name: 'Test Store', customer_type: 'wholesaler', is_active: true }];

const DRAFT = {
  id: 501, status: 'draft', customer_id: 1, customer_name: 'Test Store', order_type: 'delivery', notes: '',
  receipt_number: null, adjustment: 0, items: [
    { id: 9, product_id: 1, product_name: 'Coke Sakto 200ml', sku: 'C-8', unit: 'cs', quantity: 2, unit_price: 300 },
  ],
};
const PENDING = { ...DRAFT, id: 502, status: 'pending', receipt_number: '1A-00010', revision: '4' };

function stubOrderApi({ patch } = {}) {
  api.get = async (path) => {
    if (path.startsWith('/customers')) return customers;
    if (path.startsWith('/products')) return products;
    return [];
  };
  api.post = async (path, body) => { calls.push({ method: 'POST', path, body }); return { id: 999 }; };
  api.patch = async (path, body) => {
    calls.push({ method: 'PATCH', path, body });
    return patch ? patch(path, body) : { id: 501, revision: '5' };
  };
  api.del = async (path) => { calls.push({ method: 'DELETE', path }); return {}; };
}

function mountModal(props) {
  const out = { saved: [], closed: 0 };
  const view = render(React.createElement(ToastProvider, null, React.createElement(OrderCreateModal, {
    onClose: () => { out.closed += 1; }, onSaved: (id) => { out.saved.push(id ?? null); }, ...props,
  })));
  return { view, out };
}

const saveButton = (view) => $(view.container, 'order-edit-save');

test('a draft on the website: its main button is Save draft, and it saves the draft, never an order', async () => {
  stubOrderApi();
  const { view, out } = mountModal({ editOrder: DRAFT, website: true });
  await settle();
  assert.equal(saveButton(view).textContent, 'Save draft');
  assert.doesNotMatch(view.container.textContent, /Create Order/);
  await act(async () => { saveButton(view).click(); });
  await settle();
  assert.ok(calls.some((c) => c.method === 'PATCH' && c.path === '/orders/501'), 'the draft is saved by PATCH');
  assert.equal(calls.filter((c) => c.method === 'POST').length, 0, 'no POST /orders, no finalize');
  assert.ok(!calls.some((c) => c.body?.status && c.body.status !== 'draft'), 'no status other than draft is sent');
  assert.deepEqual(out.saved, [null], 'closes back to the list, naming no order');
  view.unmount();
});

test('a draft on the website with no connection: Save draft says nothing was saved', async () => {
  stubOrderApi({ patch: () => { throw websiteNetworkFailure(noConnection()); } });
  const { view, out } = mountModal({ editOrder: DRAFT, website: true });
  await settle();
  await act(async () => { saveButton(view).click(); });
  await settle();
  assert.match(document.body.textContent, /No connection\. Nothing was saved\./, 'said on the spot');
  // The draft's own line says it too, once the autosave behind it has tried again.
  await settle(1000);
  assert.equal($(view.container, 'order-draft-status').textContent, `✕ ${WEBSITE_NO_CONNECTION_MESSAGE}`);
  assert.deepEqual(out.saved, [], 'the draft stays open');
  view.unmount();
});

test('a draft on the website can still be deleted', async () => {
  stubOrderApi();
  const { view } = mountModal({ editOrder: DRAFT, website: true });
  await settle();
  const discard = [...view.container.querySelectorAll('button')].find((b) => b.textContent === 'Discard');
  await act(async () => { discard.click(); });
  const confirm = [...view.container.querySelectorAll('button')].filter((b) => b.textContent === 'Discard').pop();
  await act(async () => { confirm.click(); });
  await settle();
  assert.ok(calls.some((c) => c.method === 'DELETE' && c.path === '/orders/501'));
  view.unmount();
});

test('a draft outside the website still offers Create Order (Android unchanged)', async () => {
  stubOrderApi();
  const { view } = mountModal({ editOrder: DRAFT, website: false });
  await settle();
  assert.equal(saveButton(view).textContent, 'Create Order');
  view.unmount();
});

test('an order on the website is edited with no receipt number from the browser', async () => {
  stubOrderApi({ patch: () => ({ ...PENDING, revision: '5' }) });
  const { view, out } = mountModal({ editOrder: PENDING, website: true });
  await settle();
  assert.equal(saveButton(view).textContent, 'Save Changes');
  await act(async () => { saveButton(view).click(); });
  await settle();
  const patch = calls.find((c) => c.method === 'PATCH');
  assert.equal(patch.path, '/orders/502');
  assert.equal(patch.body.revision, '4');
  assert.equal(calls.filter((c) => c.method === 'POST').length, 0);
  assert.deepEqual(out.saved, [502]);
  view.unmount();
});

// ── No photo taking or adding ────────────────────────────────────────────────

const SIV_ROW = {
  id: 1, delivery_no: '801000111', delivery_no_key: '801000111', truck_day: '2026-12-03',
  received_at: '2026-12-03T00:00:00Z', truckload_id: 41, amount: 1000, missing: [], due_date: '2026-12-10',
};
const TRUCKLOAD = {
  id: 41, received_at: '2026-12-03T00:00:00Z', status: 'incomplete', client_keys: [], number_key: '52002',
  day_source: 'person', manifest: null, voided_sivs: [], history: [],
  sivs: [{ id: 1, delivery_no: '801000111', load_no: '0052002', supplier_name: 'Coca-Cola', items: [], history: [] }],
};

function stubIncoming() {
  api.get = async (path) => {
    if (path === '/incoming/sivs') return [SIV_ROW];
    if (path === '/incoming/truckloads') return [{ ...TRUCKLOAD, sivs: [{ id: 1, delivery_no: '801000111' }] }];
    if (path === '/incoming/truckloads/41') return TRUCKLOAD;
    if (path === '/partnerkonnect/check') throw Object.assign(new Error('not found'), { status: 404 });
    return [];
  };
}

async function incoming(website) {
  stubIncoming();
  const r = render(React.createElement(ToastProvider, null, React.createElement(IncomingPage, { website })));
  await settle(80);
  await act(async () => { $(r.container, 'new-siv').click(); });
  const choices = [...r.container.querySelectorAll('[data-testid="new-siv-menu"] [role="menuitem"]')]
    .map((b) => b.textContent);
  await act(async () => { $(r.container, 'new-siv').click(); });
  const row = [...r.container.querySelectorAll('[data-testid="siv-list-row"]')].find((x) => x.tagName === 'TR');
  await act(async () => { row.click(); });
  await settle(80);
  return { r, choices };
}

test('Incoming on the website: "+ New SIV" offers Type alone, a truckload has no "Add papers by photo", no Check AR', async () => {
  const { r, choices } = await incoming(true);
  assert.deepEqual(choices, ['Type']);
  assert.equal($(r.container, 'truckload-add-photo'), null);
  assert.equal($(r.container, 'partnerkonnect-open'), null, 'nor Check AR, which opens only in the app');
  r.unmount();
});

test('Incoming outside the website keeps Camera, Gallery and Add papers by photo (Android unchanged)', async () => {
  const { r, choices } = await incoming(false);
  assert.deepEqual(choices, ['Camera', 'Gallery', 'Type']);
  assert.ok($(r.container, 'truckload-add-photo'), 'the truckload still offers papers by photo');
  assert.ok($(r.container, 'partnerkonnect-open'), 'and Check AR');
  r.unmount();
});

// ── What the website does not show or offer ─────────────────────────────────

test('the offline banner on the website promises no sync', () => {
  const site = render(React.createElement(OfflineBanner, { website: true, message: 'Viewing offline data · Changes sync when connected' }));
  assert.equal(site.container.querySelector('[role="status"] p').textContent, WEBSITE_OFFLINE_BANNER);
  site.unmount();
  const app = render(React.createElement(OfflineBanner, { website: false }));
  assert.match(app.text(), /Changes sync when connected/, 'the tablets keep theirs');
  app.unmount();
});

test('the status light, which counts what waits to sync, is never on the website', () => {
  const site = render(React.createElement(StatusLight, { website: true }));
  assert.equal(site.container.innerHTML, '');
  site.unmount();
});

test('Settings > Profile on the website: no Switch account and no receipt line; the app keeps both', async () => {
  const wrap = (website) => render(React.createElement(ToastProvider, null,
    React.createElement(AuthProvider, null, React.createElement(ProfileSection, { website }))));
  const site = wrap(true);
  await settle();
  assert.equal($(site.container, 'account-switcher-button'), null);
  assert.doesNotMatch(site.text(), /Receipts are numbered/);
  assert.ok($(site.container, 'profile-edit-button'));
  site.unmount();
  const app = wrap(false);
  await settle();
  assert.ok($(app.container, 'account-switcher-button'));
  assert.match(app.text(), /Receipts are numbered/);
  app.unmount();
});

// ── Words ───────────────────────────────────────────────────────────────────

test('the printer card on the website is short labels, with no explaining sentence', async () => {
  const view = render(React.createElement(WebSerialTestPanel, { serial: null }));
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  assert.equal(view.text(), 'No printer chosen.Choose printerTest print');
  view.unmount();
});

test('Settings > This device on the website: one short row', () => {
  const view = render(React.createElement(DeviceSection, { website: true, summary: null }));
  assert.equal($(view.container, 'settings-device-website').textContent, 'None');
  assert.match(view.text(), /^Receipt number\s*None$/);
  view.unmount();
});

test('the sign-in screen on the website offers no passwordless switch to a remembered account', async () => {
  const { rememberAccount } = await import('../src/offline/accounts.js');
  const LoginPage = (await import('../src/pages/LoginPage.jsx')).default;
  await rememberAccount({ id: 7, email: 'person@example.invalid', full_name: 'Someone', role: 'admin' }, null);
  const wrap = (website) => render(React.createElement(ToastProvider, null,
    React.createElement(AuthProvider, null, React.createElement(LoginPage, { website }))));
  const site = wrap(true);
  await settle();
  assert.doesNotMatch(site.text(), /Signed in before/);
  assert.equal(site.container.querySelector('[data-testid^="login-account-"]'), null);
  site.unmount();
  const app = wrap(false);
  await settle();
  assert.ok(app.container.querySelector('[data-testid="login-account-person@example.invalid"]'), 'the app keeps it');
  app.unmount();
});

test('the Dashboard\'s Read AR now is not on the website, where the live AR cannot open', async () => {
  const { ReadArNow } = await import('../src/pages/dashboard/ArPanel.jsx');
  const site = render(React.createElement(ReadArNow, { website: true }));
  assert.equal($(site.container, 'dashboard-ar-read-now'), null);
  site.unmount();
  const app = render(React.createElement(ReadArNow, { website: false }));
  assert.ok($(app.container, 'dashboard-ar-read-now'));
  app.unmount();
});
