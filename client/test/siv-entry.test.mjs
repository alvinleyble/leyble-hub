// SIV entry — the client half: form state and its one prefill point, the worked-out
// Total on screen, the match question, SIVs of one truck together, and an SIV entered
// blind. Every number is invented.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { __resetMemoryBackend, nativeStore } from '../src/offline/nativeStore.js';
import { STATION_KEY } from '../src/offline/keys.js';
import { __clearOutbox, listRecords } from '../src/offline/outbox.js';
import { __resetIssuance, ensureStationRegistered } from '../src/offline/station.js';
import { __clearBackOfficeCache } from '../src/offline/backOfficeCache.js';
import { applyCatalogueDelta, getCachedProducts } from '../src/offline/catalogue.js';
import { formatPeso } from '../src/utils/money.js';
import { logDeliveryLocalFirst, queuedDeliveriesFromOutbox } from '../src/offline/deliveries.js';
import { loadArticleMatches, matchFor } from '../src/offline/articleMatches.js';
import {
  sivToFormState, formToPayload, validateSivForm, stockedCases, formTotals,
  deliveryToSiv, unmatchedLines, hasHalfCases, unitLabel,
} from '../src/pages/incoming/sivForm.js';
import { groupByTruck, filterDeliveries } from '../src/pages/incoming/IncomingPage.jsx';

const DeliveryFormModal = (await import('../src/pages/incoming/DeliveryFormModal.jsx')).default;

const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const offline = () => new Error('Failed to fetch');

const PRODUCTS = [
  { id: 1, name: 'Test Cola 1L', sku: 'TC-1L', category: 'Softdrinks', unit: 'case', current_stock: 20, is_active: true },
  { id: 2, name: 'Test Lemon 1L', sku: 'TL-1L', category: 'Softdrinks', unit: 'case', current_stock: 5, is_active: true },
];

let saved = {};
beforeEach(async () => {
  saved = { get: api.get, post: api.post, patch: api.patch, put: api.put, del: api.del, request: api.request };
  await __resetMemoryBackend();
  __resetIssuance();
  await __clearOutbox();
  await __clearBackOfficeCache();
  localStorage.setItem('activeProfile', 'josie');
});
afterEach(() => {
  Object.assign(api, saved);
  localStorage.clear();
});

async function registerStation(number = 1) {
  await nativeStore.setJson(STATION_KEY, { device_key: 'test-device', station_number: number });
  api.post = async () => ({ registered_at: '2026-12-01T00:00:00.000Z' });
  await ensureStationRegistered();
}

const PAPER = {
  delivery_no: '0042001',
  order_no: '55001',
  load_no: '0009001',
  invoice_date: '2026-12-08',
  received_at: '2026-12-09',
  payment_terms_days: 7,
  printed_total: '11,415.18',
  containers_amount: '2000.00',
  lines: [
    { article_no: '700001', description: 'Test Cola 1L x12', cases: 100, unit_price: '100.00', discount_per_case: '-5.00' },
  ],
  empties: [{ code: 'E1', description: 'Test shell', delivered: 20, returned: 0, net: 20, deposit_per_case: '100.00', amount: '2000.00' }],
};

// ── Form state ────────────────────────────────────────────────────────────────

test('a plain SIV object prefills the form — the one place a photo will fill it', () => {
  const form = sivToFormState(PAPER);
  assert.equal(form.supplier_name, 'Coca-Cola', 'supplier defaults to Coca-Cola');
  assert.equal(form.delivery_no, '0042001');
  assert.equal(form.payment_terms_days, '7');
  assert.equal(form.lines[0].discount_per_case, '5.00', 'the printed minus is shown beside the field, not in it');
  assert.equal(form.empties.length, 1);

  const t = formTotals(form);
  assert.equal(t.plain, 1150000);
  assert.equal(t.withDeduction, 1141518);
  assert.equal(t.rule, 'one_percent');
});

test('the day the truck came defaults to today and is kept apart from the date printed', () => {
  const form = sivToFormState({ invoice_date: '2026-12-08' });
  assert.equal(form.received_at, new Date().toLocaleDateString('en-CA'));
  assert.equal(form.invoice_date, '2026-12-08');
});

test('BO and Cancelled stay out of stock; a free-goods line is valid', () => {
  const form = sivToFormState({
    delivery_no: '1',
    lines: [
      { article_no: 'A', cases: 10, unit_price: '50', bo_cases: 2, cancelled_cases: 3, cancel_reason: 'sotex', product_id: 1 },
      { article_no: 'B', cases: 2, unit_price: '0.00', product_id: 2 },
    ],
  });
  assert.equal(stockedCases(form.lines[0]), 5);
  assert.deepEqual(validateSivForm(form), {});
  const payload = formToPayload(form);
  assert.equal(payload.items[0].quantity_received, 5);
  assert.equal(payload.items[1].unit_price, '0.00');
  assert.equal(payload.containers_amount, '0.00', 'Containers defaults to 0.00');
});

test('validation: whole cases, BO + Cancelled within the cases, a reason for Cancelled', () => {
  const form = sivToFormState({
    delivery_no: '1',
    lines: [
      { article_no: 'A', cases: 2.5, unit_price: '50' },
      { article_no: 'B', cases: 3, unit_price: '50', bo_cases: 2, cancelled_cases: 2, cancel_reason: 'other' },
      { article_no: 'C', cases: 3, unit_price: '50', cancelled_cases: 1 },
      { article_no: 'D', cases: 3, unit_price: '' },
    ],
  });
  const e = validateSivForm(form);
  const errs = form.lines.map((l) => e.lineErrors[l._key]);
  assert.match(errs[0].cases, /Whole cases/);
  assert.match(errs[1].bo_cases, /cannot be more than the 3 cases/);
  assert.match(errs[2].cancel_reason, /why/i);
  assert.match(errs[3].unit_price, /0\.00 for free goods/);
});

test('the Delivery No is required and checked against SIVs already entered, ignoring leading zeros', () => {
  const blank = validateSivForm(sivToFormState({ lines: [{ article_no: 'A', cases: 1, unit_price: '1' }] }));
  assert.match(blank.delivery_no, /required/);

  const existing = { id: 9, delivery_no: '42001', delivery_no_key: '42001' };
  const e = validateSivForm(sivToFormState(PAPER), {
    findDuplicate: (key) => (key === existing.delivery_no_key ? existing : null),
  });
  assert.match(e.delivery_no, /already entered/);
});

test('a line whose article has no product is what the match question asks about', () => {
  const form = sivToFormState(PAPER);
  assert.equal(unmatchedLines(form).length, 1);
});

test('an entry from before SIV entry opens for correction; half cases are flagged', () => {
  const legacy = { supplier_name: 'Other', received_at: '2026-11-01T00:00:00Z',
                   items: [{ product_id: 1, quantity_received: '3.00', unit_cost: '90.00' }] };
  const form = sivToFormState(deliveryToSiv(legacy));
  assert.equal(form.lines[0].cases, '3.00');
  assert.equal(hasHalfCases(legacy), false);
  assert.equal(hasHalfCases({ items: [{ quantity_received: '2.50' }] }), true);
  assert.deepEqual(validateSivForm(form, { deliveryNoRequired: false }).delivery_no, undefined);
  assert.equal('delivery_no' in formToPayload(form), false, 'a blank Delivery No is left as it was');
});

// ── The list ──────────────────────────────────────────────────────────────────

test('the stock unit reads naturally for one and for many', () => {
  assert.equal(unitLabel(1, 'case'), 'case');
  assert.equal(unitLabel(-1, 'case'), 'case');
  assert.equal(unitLabel(75, 'case'), 'cases');
  assert.equal(unitLabel('5.00', 'case'), 'cases');
  assert.equal(unitLabel(2.5, 'case'), 'cases');
  assert.equal(unitLabel(0, 'case'), 'cases');
  assert.equal(unitLabel(3, null), 'cases');
  assert.equal(unitLabel(3, 'box'), 'boxes');
  assert.equal(unitLabel(3, 'pcs'), 'pcs');
});

test('SIVs with the same Load No sit together under one truck; one without stands alone', () => {
  const rows = [
    { id: 3, delivery_no: '30', load_no: '9001', load_no_key: '9001', received_at: '2026-12-09T08:00:00Z' },
    { id: 2, delivery_no: '20', received_at: '2026-12-09T07:00:00Z' },
    { id: 1, delivery_no: '10', load_no: '0009001', received_at: '2026-12-09T06:00:00Z' },
  ];
  const groups = groupByTruck(rows);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].load_no, '9001');
  assert.deepEqual(groups[0].sivs.map((d) => d.id), [3, 1]);
  assert.equal(groups[0].received_at, '2026-12-09T06:00:00Z', 'the truck came at the earliest');
  assert.equal(groups[1].load_no, null);
});

test('the list search finds a Delivery No or Load No as well as the supplier', () => {
  const rows = [
    { id: 1, supplier_name: 'Coca-Cola', delivery_no: '0042001', load_no: '77', received_at: '2026-12-09' },
    { id: 2, supplier_name: 'Other', delivery_no: '5', received_at: '2026-12-09' },
  ];
  assert.deepEqual(filterDeliveries(rows, { supplierFilter: '42001' }).map((d) => d.id), [1]);
  assert.deepEqual(filterDeliveries(rows, { supplierFilter: '0077' }).map((d) => d.id), [1]);
  assert.deepEqual(filterDeliveries(rows, { supplierFilter: 'other' }).map((d) => d.id), [2]);
});

// ── Offline ───────────────────────────────────────────────────────────────────

test('an SIV entered blind is queued, bumps held stock by cases − BO − Cancelled, and shows its Total check', async () => {
  await registerStation(1);
  await applyCatalogueDelta('products', PRODUCTS);
  api.request = async () => { throw offline(); };

  const form = sivToFormState({
    ...PAPER,
    lines: [{ ...PAPER.lines[0], product_id: 1, match_source: 'asked', bo_cases: 4 }],
  });
  const { synced, deliveryRef } = await logDeliveryLocalFirst(formToPayload(form), { profileKey: 'josie' });
  assert.equal(synced, false);
  assert.equal(deliveryRef, '1-DEL-00001');

  const [record] = await listRecords();
  assert.equal(record.payload.delivery_no, '0042001');
  assert.equal(record.payload.items[0].match_source, 'asked');

  const held = (await getCachedProducts()).find((p) => p.id === 1);
  assert.equal(Number(held.current_stock), 20 + 96, 'BO does not go into stock');

  const [row] = await queuedDeliveriesFromOutbox();
  assert.equal(row.delivery_no, '0042001');
  assert.equal(row.load_no_key, '9001');
  assert.equal(row.total_rule, 'one_percent');
  assert.equal(row.bo_total, 4);

  // The blind answer is applied to the next SIV on this device without asking.
  const matches = await loadArticleMatches();
  assert.equal(matchFor(matches, '0700001').product_id, 1);
});

test('a waiting SIV shows its money as typed — commas and all — not ₱0.00', async () => {
  await registerStation(1);
  await applyCatalogueDelta('products', PRODUCTS);
  api.request = async () => { throw offline(); };

  // Typed the way the form invites: "e.g. 12,345.67".
  const form = sivToFormState({
    delivery_no: '0042077',
    received_at: '2026-12-09',
    printed_total: '13,750.00',
    containers_amount: '1,500.00',
    lines: [{ article_no: '700001', product_id: 1, match_source: 'asked', cases: 10, unit_price: '1,250.00', discount_per_case: '-25.00' }],
    empties: [{ code: 'E1', delivered: 10, returned: 0, net: 10, deposit_per_case: '150.00', amount: '1,500.00' }],
  });
  await logDeliveryLocalFirst(formToPayload(form), { profileKey: 'josie' });

  const [row] = await queuedDeliveriesFromOutbox();
  assert.equal(formatPeso(row.printed_total), '₱13,750.00');
  assert.equal(formatPeso(row.containers_amount), '₱1,500.00');
  assert.equal(formatPeso(row.items[0].unit_price), '₱1,250.00');
  assert.equal(formatPeso(row.items[0].unit_cost), '₱1,250.00');
  assert.equal(formatPeso(row.items[0].discount_per_case), '₱25.00');
  assert.equal(formatPeso(row.empties[0].amount), '₱1,500.00');
  assert.equal(formatPeso(row.empties[0].deposit_per_case), '₱150.00');
  assert.equal(row.total_rule, 'plain');

  // The record still goes to the server exactly as typed; only the screen copy is tidied.
  const [record] = await listRecords();
  assert.equal(record.payload.printed_total, '13,750.00');
});

test('the line up and the Delivery No already entered: refused on the spot, nothing queued, no stock', async () => {
  await registerStation(1);
  await applyCatalogueDelta('products', PRODUCTS);
  api.request = async () => {
    const err = new Error('SIV with Delivery No 0042001 is already entered. Open that one to correct it — this copy was not added to stock.');
    err.status = 409;
    err.data = { code: 'duplicate_delivery_no' };
    throw err;
  };
  const form = sivToFormState({ ...PAPER, lines: [{ ...PAPER.lines[0], product_id: 1 }] });
  const res = await logDeliveryLocalFirst(formToPayload(form), { profileKey: 'josie' });
  assert.match(res.refused, /already entered/);
  assert.equal((await listRecords()).length, 0);
  const held = (await getCachedProducts()).find((p) => p.id === 1);
  assert.equal(Number(held.current_stock), 20);
});

// ── The form on screen ───────────────────────────────────────────────────────

function mountForm(props = {}) {
  return render(React.createElement(ToastProvider, null,
    React.createElement(DeliveryFormModal, { onClose: () => {}, onSaved: () => {}, ...props })));
}

// Same as combined-customer-defaults-prompt.test.mjs: React's own onChange, called with
// the value set, because jsdom's input event does not reach React's change plugin here.
function typeInto(el, value) {
  act(() => {
    const descriptor = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
    descriptor.set.call(el, value);
    const key = Object.keys(el).find((k) => k.startsWith('__reactProps'));
    if (key && el[key]?.onChange) el[key].onChange({ target: { value } });
  });
}

test('the form shows the worked-out Total and a clear warning when the printed one differs', async () => {
  api.get = async (path) => (path === '/products' ? PRODUCTS : []);
  const r = mountForm({ prefill: { ...PAPER, printed_total: '11,400.00' } });
  await settle();
  const mismatch = r.container.querySelector('[data-testid="siv-total-mismatch"]');
  assert.ok(mismatch, 'warning shown');
  assert.match(mismatch.textContent, /₱15\.18 less/);
  assert.ok(r.text().includes('₱11,500.00'));
  assert.ok(r.text().includes('₱11,415.18'));

  typeInto(r.container.querySelector('[data-testid="siv-printed-total"]'), '11415.18');
  await settle();
  assert.ok(r.container.querySelector('[data-testid="siv-total-match"]'));
  r.unmount();
});

test('confirming an SIV with a new article asks which product it is, then saves the answer with it', async () => {
  await registerStation(1);
  api.get = async (path) => (path === '/products' ? PRODUCTS : []);
  const sent = [];
  api.request = async (path, opts) => { sent.push({ path, body: JSON.parse(opts.body) }); return { id: 7 }; };
  let saved_ = false;
  const r = mountForm({ prefill: PAPER, onSaved: () => { saved_ = true; } });
  await settle();
  assert.match(r.text(), /New article — you will be asked/);

  r.click(r.container.querySelector('[data-testid="siv-confirm"]'));
  await settle();
  const q = document.querySelector('[data-testid="siv-match-question"]');
  assert.ok(q, 'the match question is open');
  assert.match(q.textContent, /Article 700001/);

  // Pick our product in the question's search.
  const input = q.querySelector('input[role="combobox"]');
  act(() => { input.focus(); });
  typeInto(input, 'TC-1L');
  await settle();
  const option = [...q.querySelectorAll('li[role="option"] button')].find((b) => b.textContent.includes('TC-1L'));
  act(() => { option.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true })); });
  await settle();
  const remember = [...q.querySelectorAll('button')].find((b) => b.textContent.includes('Remember and confirm'));
  r.click(remember);
  await settle(80);

  assert.equal(saved_, true);
  const post = sent.find((s) => s.path === '/incoming');
  assert.ok(post, 'the SIV was sent');
  assert.equal(post.body.items[0].product_id, 1);
  assert.equal(post.body.items[0].match_source, 'asked');
  assert.equal(post.body.delivery_no, '0042001');
  r.unmount();
});

test('a remembered article is applied without asking', async () => {
  api.get = async (path) => {
    if (path === '/products') return PRODUCTS;
    if (path === '/incoming/article-matches') return [{ article_key: '700001', article_no: '700001', product_id: 2 }];
    return [];
  };
  const r = mountForm({ prefill: PAPER });
  await settle();
  const line = r.container.querySelector('[data-testid="siv-line-product"]');
  assert.match(line.textContent, /TL-1L/);
  assert.match(line.textContent, /remembered/);
  r.unmount();
});
