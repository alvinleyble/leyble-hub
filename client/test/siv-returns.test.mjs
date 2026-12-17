// What went back on the truck and what the AR should ask — the client half:
// form state, entering and changing what went back on the SIV form, Correct SIV and the
// photo review screen, asking once for a new size, the amount and its parts following
// the typing, and the sheet on Incoming Supplies' first screen with its find box. Every
// number is invented.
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
import { loadEmptySizes } from '../src/offline/emptySizes.js';
import { mergeSivRows } from '../src/offline/sivList.js';
import { logDeliveryLocalFirst, queuedDeliveriesFromOutbox } from '../src/offline/deliveries.js';
import {
  sivToFormState, formToPayload, validateSivForm, formAmount, emptyReturnedRow, emptyFullRow, deliveryToSiv,
} from '../src/pages/incoming/sivForm.js';

const DeliveryFormModal = (await import('../src/pages/incoming/DeliveryFormModal.jsx')).default;
const IncomingPage = (await import('../src/pages/incoming/IncomingPage.jsx')).default;
const { sheetLines, filterLines } = await import('../src/pages/incoming/SivSheet.jsx');
const { SivReviewCard } = await import('../src/pages/incoming/photo/ReviewPaperCard.jsx');
const { SivDetail } = await import('../src/pages/incoming/SivDetail.jsx');

const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

const PRODUCTS = [
  { id: 1, name: 'Test Cola 1L', sku: 'TC-1L', unit: 'case', current_stock: 20, is_active: true },
  { id: 2, name: 'Test Lemon 2L', sku: 'TL-2L', unit: 'case', current_stock: 5, is_active: true },
];
const MATCHES = [
  { article_key: '900001', article_no: '900001', product_id: 1 },
  { article_key: '900002', article_no: '900002', product_id: 2 },
];

// Item 1 glass (EMPTIES line DEL 40 at 150.00), item 2 plastic. Printed Total by the 1%
// rule: 22,253.57.
const PAPER = {
  delivery_no: '0042001',
  load_no: '0009001',
  received_at: '2026-12-28',
  payment_terms_days: 7,
  printed_total: '22,253.57',
  containers_amount: '6,000.00',
  lines: [
    { article_no: '900001', description: 'Glass 1L x12', cases: 40, unit_price: '300.00', discount_per_case: '10.00' },
    { article_no: '900002', description: 'Plastic 2L x6', cases: 10, unit_price: '500.00', discount_per_case: '20.00' },
  ],
  empties: [{ code: '901', description: 'GLASS SHELL', delivered: 40, returned: 0, net: 40, deposit_per_case: '150.00', amount: '6000.00' }],
};

let saved = {};
beforeEach(async () => {
  saved = { get: api.get, post: api.post, patch: api.patch, put: api.put, del: api.del, request: api.request };
  await __resetMemoryBackend();
  __resetIssuance();
  await __clearOutbox();
  await __clearBackOfficeCache();
  localStorage.setItem('activeProfile', 'josie');
  api.get = async (path) => {
    if (path === '/products') return PRODUCTS;
    if (path === '/incoming/article-matches') return MATCHES;
    return [];
  };
});
afterEach(() => {
  Object.assign(api, saved);
  localStorage.clear();
});

async function registerStation() {
  await nativeStore.setJson(STATION_KEY, { device_key: 'test-device', station_number: 1 });
  api.post = async () => ({ registered_at: '2026-12-01T00:00:00.000Z' });
  await ensureStationRegistered();
}

// React's own onChange, called with the value set (jsdom's events do not reach it).
const input = (el, value) => act(() => {
  const proto = Object.getPrototypeOf(el);
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  const key = Object.keys(el).find((k) => k.startsWith('__reactProps'));
  if (key && el[key]?.onChange) el[key].onChange({ target: { value } });
});
const $ = (root, id) => root.querySelector(`[data-testid="${id}"]`);
const $$ = (root, id) => [...root.querySelectorAll(`[data-testid="${id}"]`)];
const mountForm = (props = {}) => render(React.createElement(ToastProvider, null,
  React.createElement(DeliveryFormModal, { onClose: () => {}, onSaved: () => {}, ...props })));

// Adds one empties row on the form, picking (or asking for) a size.
async function addEmpties(r, { name, deposit, cases, known = false }) {
  r.click($(r.container, 'returned-add'));
  await settle();
  const row = $$(r.container, 'returned-row').at(-1);
  const select = $(row, 'returned-size');
  if (known) {
    const opt = [...select.options].find((o) => o.textContent === name);
    input(select, opt.value);
  } else {
    input(select, '__new__');
    await settle();
    const dialog = document.querySelector('[data-testid="size-new-dialog"]');
    assert.ok(dialog, 'a size not used before is asked');
    input(dialog.querySelector('[data-testid="size-new-name"]'), name);
    await settle();
    const dep = dialog.querySelector('[data-testid="size-new-deposit"]');
    if (dep) input(dep, deposit);
    r.click(dialog.querySelector('[data-testid="size-new-save"]'));
  }
  await settle();
  input($(row, 'returned-cases'), String(cases));
  await settle();
  return row;
}

// Adds one Full row under Returns: an item of this SIV, its cases, BO unless Cancelled.
async function addFull(r, { item, cases, cancelled = false }) {
  r.click($(r.container, 'returns-full-add'));
  await settle();
  const row = $$(r.container, 'returns-full-row').at(-1);
  const select = $(row, 'returns-full-item');
  input(select, [...select.options].find((o) => o.textContent.includes(item)).value);
  await settle();
  input($(row, 'returns-full-cases'), String(cases));
  if (cancelled) r.click($(row, 'returns-full-cancelled'));
  await settle();
  return row;
}

// ── Form state ────────────────────────────────────────────────────────────────

test('what went back rides the form state and the payload; blank rows are dropped', () => {
  const form = sivToFormState({
    ...PAPER,
    lines: [{ ...PAPER.lines[0], bo_cases: 1, return_deposit_per_case: '150.00' }, PAPER.lines[1]],
    returned_empties: [{ size_name: 'Test Kasalo', cases: 30, deposit_per_case: '150.00' }],
  });
  form.returned_empties.push(emptyReturnedRow());
  const p = formToPayload(form);
  assert.deepEqual(p.returned_empties, [{ size_name: 'Test Kasalo', cases: 30, deposit_per_case: '150.00' }]);
  assert.equal(p.items[0].return_deposit_per_case, '150.00');
  assert.equal(p.items[1].return_deposit_per_case, null, 'nothing went back on that item');
});

test('an Empties row needs a size, whole cases and a deposit', () => {
  const form = sivToFormState(PAPER);
  form.returned_empties = [emptyReturnedRow({ size_name: 'Test 8z', cases: '1.5', deposit_per_case: '' })];
  const e = validateSivForm(form);
  const re = Object.values(e.returnedErrors)[0];
  assert.match(re.cases, /Whole cases/);
  assert.match(re.deposit_per_case, /deposit per case/);
});

test('the amount follows the form: nothing back, then empties, then a BO', () => {
  const form = sivToFormState(PAPER);
  let a = formAmount(form);
  assert.equal(a.amount, 2225357);
  assert.equal(a.due, '2027-01-04', 'truck day + 7, across the year end');
  form.returned_empties = [emptyReturnedRow({ size_name: 'Test Kasalo', cases: '30', deposit_per_case: '150.00' })];
  a = formAmount(form);
  assert.equal(a.amount, 2225357 - 450000);
  form.full_rows = [emptyFullRow({ line_key: form.lines[0]._key, cases: '1' })];
  a = formAmount(form);
  assert.equal(a.amount, 2225357 - 450000 - (29000 - 259) - 15000);
});

// ── The SIV form ──────────────────────────────────────────────────────────────

test('on the SIV form: a new size is asked once, the amount and its parts follow the typing, and it is saved', async () => {
  await registerStation();
  const sent = [];
  api.request = async (path, opts) => { sent.push({ path, body: JSON.parse(opts.body) }); return { id: 7 }; };
  const r = mountForm({ prefill: PAPER });
  await settle();

  const amount = () => $(r.container, 'siv-form-amount');
  assert.match($(amount(), 'amount-result').textContent, /₱22,253\.57/);
  assert.ok($(amount(), 'amount-nothing-back'));
  assert.match($(amount(), 'amount-due').textContent, /Jan 4, 2027/);

  await addEmpties(r, { name: 'Test Kasalo', deposit: '150.00', cases: 30 });
  assert.match($(amount(), 'amount-result').textContent, /₱17,753\.57/, 'empties back come off at once');
  assert.ok($$(amount(), 'amount-part').some((p) => /Empties back: Test Kasalo 30 cases × ₱150\.00/.test(p.textContent)));

  // A BO typed under Returns comes off with its container.
  assert.equal($(r.container, 'siv-bo'), null, 'no BO box on the item');
  await addFull(r, { item: '900001', cases: 1 });
  assert.match($(r.container, 'returns-deposit-known').textContent, /₱150\.00 a case/);
  assert.match($(amount(), 'amount-result').textContent, /₱17,316\.16/);

  r.click($(r.container, 'siv-confirm'));
  await settle(80);
  const post = sent.find((s) => s.path === '/incoming');
  assert.ok(post, 'the SIV was sent');
  assert.deepEqual(post.body.returned_empties, [{ size_name: 'Test Kasalo', cases: 30, deposit_per_case: '150.00' }]);
  assert.equal(post.body.items[0].bo_cases, 1);
  r.unmount();
});

test('a size used once is offered on the next SIV without asking — remembered from the waiting SIV too', async () => {
  await registerStation();
  // Blind: the SIV waits in the outbox carrying the size it asked for.
  api.request = async () => { throw new Error('Failed to fetch'); };
  const payload = formToPayload({ ...sivToFormState(PAPER), returned_empties: [emptyReturnedRow({ size_name: 'Test 8z', cases: '5', deposit_per_case: '75.00' })] });
  payload.items.forEach((it, i) => { it.product_id = i + 1; });
  await logDeliveryLocalFirst(payload, { profileKey: 'josie' });
  const sizes = await loadEmptySizes();
  assert.equal(sizes.get('test 8z').name, 'Test 8z');

  const r = mountForm({ prefill: { ...PAPER, delivery_no: '0042002' } });
  await settle();
  r.click($(r.container, 'returned-add'));
  await settle();
  const options = [...$(r.container, 'returned-size').options].map((o) => o.textContent);
  assert.ok(options.includes('Test 8z'));
  await addEmpties(r, { name: 'Test 8z', cases: 2, known: true });
  assert.equal(document.querySelector('[data-testid="size-new-dialog"]'), null, 'not asked again');
  assert.match($(r.container, 'returned-deposit').textContent, /₱75\.00 a case/);
  r.unmount();
});

test('a deposit the EMPTIES block cannot tell is asked for; a missing printed Total is said', async () => {
  const r = mountForm({ prefill: { ...PAPER, empties: [], printed_total: '' } });
  await settle();
  assert.equal($(r.container, 'returns-deposit-input'), null, 'nothing asked while nothing went back full');
  await addFull(r, { item: '900001', cases: 1 });
  const amount = $(r.container, 'siv-form-amount');
  assert.equal($(amount, 'amount-result').textContent, '—');
  const missing = $$(amount, 'amount-missing-item').map((m) => m.dataset.missing);
  assert.deepEqual(missing, ['printed', 'deposit']);
  assert.match($(amount, 'amount-missing').textContent, /printed Total is needed/);

  input($(r.container, 'siv-printed-total'), '22253.57');
  input($(r.container, 'returns-deposit-input'), '150.00');
  await settle();
  assert.match($(amount, 'amount-result').textContent, /₱21,816\.16/);
  r.unmount();
});

test('without payment terms there is no due date, and the screen says the terms are needed', async () => {
  const r = mountForm({ prefill: { ...PAPER, payment_terms_days: '' } });
  await settle();
  assert.equal($(r.container, 'amount-due').textContent, '—');
  assert.match($(r.container, 'amount-due-missing').textContent, /payment terms are needed/);
  r.unmount();
});

test('Correct SIV: what went back is shown, changed, the deposit of a size corrected, and sent', async () => {
  const patched = [];
  api.patch = async (path, body) => { patched.push({ path, body }); return {}; };
  const delivery = {
    id: 31, supplier_name: 'Coca-Cola', ...PAPER, received_at: '2026-12-28',
    items: PAPER.lines.map((l, i) => ({ ...l, unit_cost: l.unit_price, product_id: i + 1, bo_cases: 0, cancelled_cases: 0 })),
    returned_empties: [{ id: 1, size_name: 'Test Kasalo', cases: 30, deposit_per_case: '150.00' }],
  };
  const r = mountForm({ delivery });
  await settle();
  const row = $(r.container, 'returned-row');
  assert.equal($(row, 'returned-cases').value, '30');
  input($(row, 'returned-cases'), '25');
  await settle();
  r.click($(row, 'returned-change-deposit'));
  await settle();
  const dialog = document.querySelector('[data-testid="size-change-dialog"]');
  input(dialog.querySelector('[data-testid="size-change-deposit"]'), '140.00');
  r.click(dialog.querySelector('[data-testid="size-change-save"]'));
  await settle();
  assert.match($(row, 'returned-deposit').textContent, /₱140\.00 a case \(changed\)/);
  r.click($(r.container, 'siv-confirm'));
  await settle(60);
  assert.equal(patched[0].path, '/incoming/31');
  assert.deepEqual(patched[0].body.returned_empties, [{ size_name: 'Test Kasalo', cases: 25, deposit_per_case: '140.00', size_source: 'changed' }]);
  r.unmount();
});

test('Correct SIV: an entry stored with BO and Cancelled cases shows them as their own rows, and sends them back unchanged', async () => {
  const patched = [];
  api.patch = async (path, body) => { patched.push({ path, body }); return {}; };
  const delivery = {
    id: 32, supplier_name: 'Coca-Cola', ...PAPER, received_at: '2026-12-28',
    items: PAPER.lines.map((l, i) => ({
      ...l, unit_cost: l.unit_price, product_id: i + 1,
      bo_cases: i === 0 ? 1 : 0, cancelled_cases: i === 0 ? 2 : 0, cancel_reason: i === 0 ? 'other' : null,
    })),
    returned_empties: [],
  };
  const r = mountForm({ delivery });
  await settle();
  const rows = $$(r.container, 'returns-full-row');
  assert.equal(rows.length, 2, 'one BO row and one Cancelled row');
  const kind = (row) => ($(row, 'returns-full-bo').getAttribute('aria-checked') === 'true' ? 'BO' : 'Cancelled');
  assert.deepEqual(rows.map((row) => [kind(row), $(row, 'returns-full-cases').value]), [['BO', '1'], ['Cancelled', '2']]);
  assert.match($(rows[0], 'returns-full-item').selectedOptions[0].textContent, /900001/);
  assert.equal($(r.container, 'siv-cancel-reason'), null, 'no reason is asked');
  r.click($(r.container, 'siv-confirm'));
  await settle(60);
  const item = patched[0].body.items[0];
  assert.deepEqual([item.bo_cases, item.cancelled_cases, item.cancel_reason], [1, 2, 'other'], 'the stored reason is kept');
  r.unmount();
});

test('Correct SIV: the toast says stock was updated only for an SIV delivered from Dec 7, 2026 on (ADR 0028)', async () => {
  api.patch = async () => ({});
  const correct = async (receivedAt) => {
    const delivery = {
      id: 33, supplier_name: 'Coca-Cola', ...PAPER, received_at: receivedAt,
      items: PAPER.lines.map((l, i) => ({ ...l, unit_cost: l.unit_price, product_id: i + 1, bo_cases: 0, cancelled_cases: 0 })),
      returned_empties: [],
    };
    const r = mountForm({ delivery });
    await settle();
    r.click($(r.container, 'siv-confirm'));
    await settle(60);
    const text = r.container.textContent;
    r.unmount();
    return text;
  };
  const before = await correct('2026-11-27');
  assert.match(before, /SIV 0042001 corrected\. Stock not changed\./);
  assert.doesNotMatch(before, /stock updated/);
  const first = await correct('2026-12-07');
  assert.match(first, /SIV 0042001 corrected; stock updated\./);
});

test('Correct SIV with the truck\'s day changed: stock updated when either day is Dec 7, 2026 or later (ADR 0028)', async () => {
  const patched = [];
  api.patch = async (url, body) => { patched.push([url, body.received_at]); return {}; };
  const correct = async (receivedAt, newDay) => {
    const delivery = {
      id: 35, truckload_id: 8, supplier_name: 'Coca-Cola', ...PAPER, received_at: receivedAt,
      items: PAPER.lines.map((l, i) => ({ ...l, unit_cost: l.unit_price, product_id: i + 1, bo_cases: 0, cancelled_cases: 0 })),
      returned_empties: [],
    };
    const r = mountForm({ delivery });
    await settle();
    r.click($(r.container, 'siv-change-day'));
    await settle();
    input(document.querySelector('[data-testid="truckload-day"] input[type="date"]'), newDay);
    await settle();
    r.click(document.querySelector('[data-testid="truckload-day-save"]'));
    await settle();
    r.click($(r.container, 'siv-confirm'));
    await settle(60);
    const text = r.container.textContent;
    r.unmount();
    return text;
  };
  const added = await correct('2026-12-06', '2026-12-07');
  assert.match(added, /SIV 0042001 corrected; stock updated\./);
  const takenBack = await correct('2026-12-08', '2026-12-06');
  assert.match(takenBack, /SIV 0042001 corrected; stock updated\./);
  const neither = await correct('2026-12-05', '2026-12-06');
  assert.match(neither, /SIV 0042001 corrected\. Stock not changed\./);
  assert.deepEqual(patched.filter(([url]) => url === '/incoming/truckloads/8'), [
    ['/incoming/truckloads/8', '2026-12-07'], ['/incoming/truckloads/8', '2026-12-06'], ['/incoming/truckloads/8', '2026-12-06'],
  ]);
});

test('Void SIV: the toast says "Stock not changed." for an SIV delivered before Dec 7, 2026 (ADR 0028)', async () => {
  const voidIt = async (receivedAt) => {
    api.del = async () => ({});
    const d = {
      id: 34, supplier_name: 'Coca-Cola', ...PAPER, received_at: receivedAt,
      items: PAPER.lines.map((l, i) => ({ ...l, unit_cost: l.unit_price, product_id: i + 1, bo_cases: 0, cancelled_cases: 0, quantity_received: l.cases })),
      returned_empties: [],
    };
    const r = render(React.createElement(ToastProvider, null, React.createElement(SivDetail, { delivery: d })));
    r.click($(r.container, 'siv-void'));
    await settle();
    r.click([...r.container.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Yes, void it'));
    await settle(60);
    const text = r.container.textContent;
    r.unmount();
    return text;
  };
  const before = await voidIt('2026-11-27T00:00:00.000Z');
  assert.match(before, /SIV 0042001 voided\. Stock not changed\./);
  assert.doesNotMatch(before, /delivered before/);
  assert.match(await voidIt('2026-12-07T00:00:00.000Z'), /SIV 0042001 voided; its stock was taken back\./);
});

// ── The SIV in its truckload ──────────────────────────────────────────────────

test('an opened SIV shows what went back, the amount with its parts, and the due date', async () => {
  const d = {
    id: 9, supplier_name: 'Coca-Cola', ...PAPER, received_at: '2026-12-28T00:00:00.000Z',
    items: PAPER.lines.map((l, i) => ({ ...l, unit_cost: l.unit_price, product_id: i + 1, bo_cases: i === 0 ? 1 : 0, cancelled_cases: 0, quantity_received: l.cases - (i === 0 ? 1 : 0) })),
    returned_empties: [{ id: 1, size_name: 'Test Kasalo', cases: 30, deposit_per_case: '150.00' }],
  };
  const r = render(React.createElement(ToastProvider, null, React.createElement(SivDetail, { delivery: d })));
  assert.match($(r.container, 'siv-returns').textContent, /Test Kasalo.*30 cases/);
  assert.match($(r.container, 'amount-result').textContent, /₱17,316\.16/);
  const parts = $$(r.container, 'amount-part').map((p) => p.dataset.part);
  assert.deepEqual(parts, ['empties', 'goods', 'one-percent', 'deposit']);
  assert.match($(r.container, 'amount-due').textContent, /Jan 4, 2027/);
  r.unmount();

  const none = render(React.createElement(ToastProvider, null, React.createElement(SivDetail, {
    delivery: { ...d, items: d.items.map((it) => ({ ...it, bo_cases: 0 })), returned_empties: [] },
  })));
  assert.ok($(none.container, 'siv-returns-none'));
  assert.match($(none.container, 'amount-result').textContent, /₱22,253\.57/);
  none.unmount();
});

// ── The photo review screen ───────────────────────────────────────────────────

test('on the photo review screen what went back is typed and the amount follows it', async () => {
  const form = sivToFormState(PAPER);
  function Harness() {
    const [paper, setPaper] = React.useState({
      id: 'p1', kind: 'siv', form, printed: { lines: {} }, pages: [], pageIds: [], accepted: {},
    });
    const [sizes, setSizes] = React.useState(new Map([['test kasalo', { name_key: 'test kasalo', name: 'Test Kasalo', deposit_per_case: '150.00' }]]));
    return React.createElement(SivReviewCard, {
      view: { paper, marks: [], leftOut: false, blocking: [] },
      onPaper: (fn) => setPaper((p) => fn(p)), onAccept: () => {}, productById: new Map(),
      onAnswer: () => {}, onChangeMatch: () => {}, onPhotos: () => {}, actions: null,
      sizes, onSizes: setSizes, truckDay: '2026-12-28',
    });
  }
  const r = render(React.createElement(ToastProvider, null, React.createElement(Harness)));
  await settle();
  const amount = $(r.container, 'review-amount');
  assert.match($(amount, 'amount-result').textContent, /₱22,253\.57/);
  await addEmpties(r, { name: 'Test Kasalo', cases: 30, known: true });
  assert.match($(amount, 'amount-result').textContent, /₱17,753\.57/);
  input($(r.container, 'returned-cases'), '20');
  await settle();
  assert.match($(amount, 'amount-result').textContent, /₱19,253\.57/, 'changing it changes the amount at once');
  r.unmount();
});

// ── The sheet: Incoming Supplies' first screen, one line per SIV ──────────────

const ROWS = [
  { id: 1, delivery_no: '801000111', delivery_no_key: '801000111', load_no: '0009001', load_no_key: '9001',
    truck_day: '2026-12-03', received_at: '2026-12-03T00:00:00Z', truckload_id: 41,
    due_date: '2026-12-10', printed: 2225357, taken_off: 493741, amount: 1731616, missing: [], bo_cases: 1,
    printed_total: '22253.57', total_rule: null,
    cancelled_cases: 0, empties_back: [{ size_name: 'Test Kasalo', cases: 30 }], empties_back_cases: 30, delivery_ref: '1A-DEL-00001' },
  { id: 2, delivery_no: '801000222', delivery_no_key: '801000222', load_no: '0009002', load_no_key: '9002',
    truck_day: '2026-12-02', received_at: '2026-12-02T00:00:00Z', truckload_id: 41,
    due_date: null, printed: null, taken_off: 0, amount: null, missing: ['printed_total'], bo_cases: 0,
    cancelled_cases: 0, empties_back: [], empties_back_cases: 0, delivery_ref: '1A-DEL-00002' },
];
// The truckload list: the SIVs' own, and a voided one, which has no SIV line of its own.
const TRUCKLOADS = [
  { id: 41, received_at: '2026-12-28', status: 'incomplete', client_keys: [], siv_count: 2,
    sivs: [{ id: 1, delivery_no: '801000111', load_no: '0009001' }, { id: 2, delivery_no: '801000222', load_no: '0009002' }] },
  { id: 40, received_at: '2026-11-30T02:00:00Z', status: 'voided', number_key: '9100', client_keys: [], siv_count: 0, sivs: [] },
];

test('the sheet\'s find box: a Delivery No with or without the AR\'s leading zero, part of it, or a Load No', () => {
  const lines = sheetLines(ROWS, TRUCKLOADS);
  // "Show voided" on, so the voided truckload's line is there to be found.
  const found = (query) => filterLines(lines, { query, voided: true }).map((l) => l.row?.id ?? l.key);
  assert.deepEqual(found('0801000111'), [1], 'the leading zero the AR shows');
  assert.deepEqual(found('801000111'), [1]);
  assert.deepEqual(found('000222'), [2], 'part of it');
  assert.deepEqual(found('0009002'), [2], 'a Load No');
  assert.deepEqual(found('9100'), ['voided-40'], 'a voided truckload by its number');
  assert.equal(found('').length, 3);
  assert.deepEqual(filterLines(lines, { fromDate: '2026-12-03' }).map((l) => l.row?.id), [1], 'the From filter, on Doc. Date');
  assert.deepEqual(filterLines(lines, { toDate: '2026-12-02', voided: true }).map((l) => l.key), ['voided-40', 'siv-2'], 'the To filter');
  // Without "Show voided", the voided truckload's line is left out, even when searched for.
  assert.deepEqual(filterLines(lines).map((l) => l.key), ['siv-2', 'siv-1']);
  assert.deepEqual(filterLines(lines, { query: '9100' }), []);
});

test('the first screen is the sheet: every SIV and a waiting one, oldest first, the old marks small on the line', async () => {
  await registerStation();
  api.request = async () => { throw new Error('Failed to fetch'); };
  const payload = formToPayload({ ...sivToFormState({ ...PAPER, delivery_no: '801000333' }),
    returned_empties: [emptyReturnedRow({ size_name: 'Test 8z', cases: '4', deposit_per_case: '75.00' })] });
  payload.items.forEach((it, i) => { it.product_id = i + 1; });
  await logDeliveryLocalFirst({ ...payload, truckload_id: 41 }, { profileKey: 'josie' });
  api.get = async (path) => {
    if (path === '/incoming/sivs') return ROWS;
    if (path === '/incoming/truckloads') return TRUCKLOADS;
    return [];
  };

  const r = render(React.createElement(ToastProvider, null, React.createElement(IncomingPage)));
  await settle(80);
  assert.equal($(r.container, 'siv-list-open'), null, 'no List by SIV button: the sheet is the first screen');
  assert.equal($(r.container, 'truckload-row'), null, 'and no list of truckloads');
  assert.equal($(r.container, 'partnerkonnect-open').textContent.trim(), 'Check AR');
  assert.ok($(r.container, 'new-siv') && $(r.container, 'incoming-articles'));

  const rows = () => $$(r.container, 'siv-list-row').filter((x) => x.tagName === 'TR');
  assert.deepEqual(rows().map((x) => x.dataset.deliveryNo), ['801000222', '801000111', '801000333'],
    'the voided truckload is left out by default');
  const showVoided = $(r.container, 'siv-list-voided-filter');
  assert.equal(showVoided.checked, false);
  assert.equal(showVoided.closest('label').textContent, 'Show voided (1)');
  await act(async () => { showVoided.click(); });
  await settle();
  assert.equal(rows().length, 4);
  assert.equal(rows()[0].dataset.deliveryNo, undefined, 'the voided truckload first: the oldest');
  assert.equal($(rows()[0], 'siv-list-voided').textContent, 'Voided');
  assert.match(rows()[0].textContent, /^11\/30\/26Load No 9100/);
  assert.deepEqual(rows().slice(1).map((x) => x.dataset.deliveryNo), ['801000222', '801000111', '801000333']);

  const [, noTotal, back, waiting] = rows();
  assert.match($(waiting, 'siv-list-amount').textContent, /^21,953\.57$/, 'worked out on the device by the same rule');
  assert.equal($(waiting, 'siv-list-due').textContent, '01/04/27', 'from its truckload\'s day');
  assert.equal($(waiting, 'siv-list-assignment').textContent, '0801000333');
  assert.match(waiting.textContent, /Waiting to sync/);
  assert.equal($(back, 'siv-list-amount').textContent, '17,316.16');
  assert.equal($(back, 'siv-list-due').textContent, '12/10/26');
  assert.equal($(back, 'siv-list-total-differs').textContent, 'Total differs');
  assert.equal($(back, 'siv-list-back'), null, 'what went back stays on the SIV page');
  assert.doesNotMatch(r.container.textContent, /Total as printed|What went back/);
  assert.match($(noTotal, 'siv-list-amount').textContent, /Needs the printed Total/);
  assert.equal($(noTotal, 'siv-list-due').textContent, 'Needs the payment terms');

  input($(r.container, 'siv-list-search'), '0801000111');
  await settle();
  assert.deepEqual(rows().map((x) => x.dataset.deliveryNo), ['801000111']);
  input($(r.container, 'siv-list-search'), '9001');
  await settle();
  assert.deepEqual(rows().map((x) => x.dataset.deliveryNo), ['801000111', '801000333'], 'by Load No, the waiting SIV too');
  r.unmount();
});

test('without a connection the sheet reads the copy held last, and says so', async () => {
  api.get = async (path) => {
    if (path === '/incoming/sivs') return ROWS;
    if (path === '/incoming/truckloads') return TRUCKLOADS;
    return [];
  };
  let r = render(React.createElement(ToastProvider, null, React.createElement(IncomingPage)));
  await settle(60);
  r.unmount();
  api.get = async () => { throw new Error('Failed to fetch'); };
  r = render(React.createElement(ToastProvider, null, React.createElement(IncomingPage)));
  await settle(60);
  assert.match(r.container.textContent, /Viewing offline data/);
  const shown = () => $$(r.container, 'siv-list-row').filter((x) => x.tagName === 'TR').map((x) => x.dataset.deliveryNo);
  assert.deepEqual(shown(), ['801000222', '801000111']);
  await act(async () => { $(r.container, 'siv-list-voided-filter').click(); });
  await settle();
  assert.deepEqual(shown(), [undefined, '801000222', '801000111'], 'the voided one too, from the copy held');
  r.unmount();
});

test('a waiting SIV row and the merge drop it once its server copy is in', async () => {
  const merged = mergeSivRows(ROWS, [{ delivery_no: '801000111', delivery_ref: '1A-DEL-00001', items: [] }]);
  assert.equal(merged.length, 2);
  assert.equal((await queuedDeliveriesFromOutbox()).length, 0);
  assert.equal((await listRecords()).length, 0);
  assert.ok(deliveryToSiv({ items: [], returned_empties: [{ size_name: 'X', cases: 1 }] }).returned_empties.length);
});
