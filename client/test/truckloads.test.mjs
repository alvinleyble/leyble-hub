// The truckload is the Incoming entry — the client half: the load manifest form and its
// one prefill point, papers entered blind into a truckload started on this device, the
// list merging waiting papers, and the opened truckload on screen. Every number is
// invented.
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
import { applyCatalogueDelta } from '../src/offline/catalogue.js';
import {
  logManifestLocalFirst, logSivIntoTruckload, mergeTruckloads, newTruckloadKey, papersFor, queuedPapers,
  heldTruckloadDetail, rememberTruckloadDetail,
} from '../src/offline/truckloads.js';
import {
  manifestToFormState, manifestFormToPayload, manifestRowsTotal, validateManifestForm,
} from '../src/pages/incoming/manifestForm.js';
import { sivToFormState, formToPayload } from '../src/pages/incoming/sivForm.js';
import { statusLabel, truckloadNumber, TRUCKLOAD_STATUS } from '../src/pages/incoming/truckloadStatus.js';

const TruckloadPanel = (await import('../src/pages/incoming/TruckloadPanel.jsx')).default;
const DeliveryFormModal = (await import('../src/pages/incoming/DeliveryFormModal.jsx')).default;

const settle = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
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

const sivPayload = (over = {}) => formToPayload(sivToFormState({
  delivery_no: '0061001', received_at: '2026-12-09', printed_total: '1,000.00',
  lines: [{ article_no: '900001', cases: 10, unit_price: '100.00', product_id: 1 }],
  ...over,
}));

// ── The load manifest form ────────────────────────────────────────────────────

test('a plain load manifest object prefills the form — the one place a photo will fill it', () => {
  const form = manifestToFormState({
    shipment_no: '51001',
    delivery_date: '08.12.2026',
    printed_total_cases: 160,
    lines: [{ article_no: '900001', description: 'Test cola', cases: 120 }, { article_no: '900002', cases: 40 }],
  });
  assert.equal(form.shipment_no, '51001');
  assert.equal(form.delivery_date, '2026-12-08', 'the date as printed (DD.MM.YYYY) becomes a date');
  assert.equal(form.lines.length, 2);
  assert.deepEqual(validateManifestForm(form), {});
  assert.deepEqual(manifestRowsTotal(form), { sum: 160, printed: 160, matches: true });
  const payload = manifestFormToPayload(form);
  assert.deepEqual(payload.lines[1], { article_no: '900002', description: null, cases: 40 });
  assert.equal(payload.printed_total_cases, 160);
});

test('manifest validation: Shipment Number required, whole cases above 0, printed total checked', () => {
  const form = manifestToFormState({
    printed_total_cases: 50,
    lines: [{ article_no: '900001', cases: 2.5 }, { article_no: '', cases: 3 }],
  });
  const e = validateManifestForm(form);
  assert.match(e.shipment_no, /required/);
  const errs = form.lines.map((l) => e.lineErrors[l._key]);
  assert.match(errs[0].cases, /Whole cases/);
  assert.match(errs[1].article_no, /required/);
  assert.equal(manifestRowsTotal(form).matches, false);
  assert.match(validateManifestForm(manifestToFormState({ shipment_no: '1' })).lines, /at least one/);
});

test('the status words live in one place', () => {
  assert.deepEqual(Object.keys(TRUCKLOAD_STATUS), ['incomplete', 'complete', 'voided']);
  assert.equal(statusLabel('incomplete'), 'Papers incomplete');
  assert.equal(statusLabel('complete'), 'Complete');
  assert.equal(statusLabel('voided'), 'Voided');
  assert.equal(truckloadNumber({ shipment_no: '51001', sivs: [{ load_no: '0051001' }] }), 'Shipment 51001');
  assert.equal(truckloadNumber({ sivs: [{ load_no: null }, { load_no: '0051001' }] }), 'Load No 0051001');
  assert.equal(truckloadNumber({ sivs: [] }), 'No number yet');
});

// ── Entered without a connection ──────────────────────────────────────────────

test('a truckload started blind: its SIV and manifest queue under one key, and share its number', async () => {
  await registerStation(1);
  await applyCatalogueDelta('products', PRODUCTS);
  api.request = async () => { throw offline(); };
  const target = { _local: true, id: 'local-x', client_key: newTruckloadKey(), received_at: '2026-12-09' };

  // The SIV first, with no Load No of its own — it cannot know the truck's number yet.
  const s = await logSivIntoTruckload(sivPayload({ load_no: '' }), target, { profileKey: 'josie' });
  assert.equal(s.synced, false);
  // Then the manifest, which names the truck.
  const m = await logManifestLocalFirst(manifestFormToPayload(manifestToFormState({
    shipment_no: '51001', lines: [{ article_no: '900001', cases: 10 }],
  })), target, { profileKey: 'josie' });
  assert.equal(m.synced, false);

  const records = await listRecords();
  assert.equal(records.length, 2);
  assert.ok(records.every((r) => r.payload.truckload_key === target.client_key));
  assert.ok(records.every((r) => r.payload.received_at === '2026-12-09'), 'the truckload day rides each paper');
  assert.ok(records.every((r) => r.payload.truckload_number === '51001'),
    'the SIV queued before the manifest was given the truck number, so it joins the same truck at sync');
  assert.ok(records.every((r) => r.request_key), 'each paper has its own retry key');
  assert.equal(records[1].endpoint, '/incoming/manifests');

  const merged = mergeTruckloads([], await queuedPapers());
  assert.equal(merged.length, 1, 'one truckload on the list, not two');
  assert.equal(merged[0]._local, true);
  assert.equal(merged[0].shipment_no, '51001');
  assert.equal(merged[0].siv_count, 1);
  assert.equal(merged[0]._waiting, 2);
});

test('waiting papers join their server truckload in the list; a synced copy drops out', async () => {
  const server = [
    { id: 7, received_at: '2026-12-09T00:00:00Z', status: 'complete', shipment_no: '51001', siv_count: 1,
      cases_total: 10, client_keys: ['tl-old'], sivs: [{ id: 70, delivery_no: '1', delivery_ref: '1A-DEL-00001' }] },
    { id: 8, received_at: '2026-12-08T00:00:00Z', status: 'incomplete', siv_count: 0, cases_total: 0, client_keys: [], sivs: [] },
  ];
  const queued = {
    sivs: [
      { id: 'local-1', _outboxId: 1, truckload_id: 8, delivery_no: '2', delivery_ref: '1A-DEL-00002', cases_total: 5, received_at: '2026-12-08' },
      { id: 'local-2', _outboxId: 2, truckload_key: 'tl-old', delivery_no: '3', delivery_ref: '1A-DEL-00003', cases_total: 4, received_at: '2026-12-09' },
      { id: 'local-3', _outboxId: 3, truckload_id: 7, delivery_no: '1', delivery_ref: '1A-DEL-00001', cases_total: 10 },
    ],
    manifests: [],
  };
  const merged = mergeTruckloads(server, queued);
  assert.equal(merged.length, 2);
  const t7 = merged.find((t) => t.id === 7);
  const t8 = merged.find((t) => t.id === 8);
  assert.equal(t8.siv_count, 1);
  assert.equal(t8._waiting, 1);
  assert.equal(t7.siv_count, 2, 'joined by this device key; the already-synced copy is not counted twice');
  assert.equal(t7._waiting, 1);
  assert.equal(papersFor(t7, queued).sivs.length, 2);
});

test('the line up and the truckload already has a load manifest: refused on the spot, nothing queued', async () => {
  api.request = async () => {
    const err = new Error('This truckload already has a load manifest (Shipment 51001). A truckload has one load manifest — this one was not added.');
    err.status = 409;
    err.data = { code: 'manifest_exists' };
    throw err;
  };
  const res = await logManifestLocalFirst({ shipment_no: '51001', lines: [{ article_no: '1', cases: 1 }] },
    { id: 7, received_at: '2026-12-09' }, { profileKey: 'josie' });
  assert.match(res.refused, /already has a load manifest/);
  assert.equal((await listRecords()).length, 0);
});

test('an opened truckload is held so it can be read blind', async () => {
  await rememberTruckloadDetail({ id: 7, manifest: null, sivs: [] });
  await rememberTruckloadDetail({ id: 8, manifest: null, sivs: [] });
  assert.equal((await heldTruckloadDetail(7)).value.id, 7);
  assert.equal(await heldTruckloadDetail(9), null);
});

// ── On screen ─────────────────────────────────────────────────────────────────

const DETAIL = {
  id: 7, received_at: '2026-12-09T00:00:00Z', status: 'incomplete', client_keys: [],
  manifest: {
    id: 3, shipment_no: '51001', delivery_date: '2026-12-08', printed_total_cases: 160,
    lines: [
      { id: 31, article_no: '900001', description: 'Test cola 1L', cases: 120, match: { product_id: 1, product_name: 'Test Cola 1L', sku: 'TC-1L' } },
      { id: 32, article_no: '900002', description: 'Test lemon 1L', cases: 40, match: null },
    ],
  },
  sivs: [
    { id: 70, delivery_no: '61001', load_no: '0051001', supplier_name: 'Coca-Cola', printed_total: '12000.00', total_rule: 'plain',
      items: [{ id: 1, article_no: '900001', cases: 120, unit_cost: '100.00', quantity_received: '120', product_name: 'Test Cola 1L', unit: 'case' }],
      history: [{ kind: 'change', action: 'created', summary: 'SIV 61001 entered', at: '2026-12-09T01:00:00Z', by: 'Josie' }] },
    { id: 71, delivery_no: '61002', load_no: '0059999', supplier_name: 'Coca-Cola', printed_total: '2000.00', total_rule: null,
      items: [{ id: 2, article_no: '900002', cases: 30, unit_cost: '90.00', quantity_received: '30', product_name: 'Test Lemon 1L', unit: 'case' }],
      history: [] },
  ],
  voided_sivs: [],
  history: [
    { action: 'created', summary: 'Truckload started with its load manifest (shipment 51001)', at: '2026-12-09T00:30:00Z', by: 'Josie' },
    { action: 'siv_added', summary: 'SIV 61001 added.', at: '2026-12-09T01:00:00Z', by: 'Josie' },
  ],
};

function mountPanel(detail = DETAIL, props = {}) {
  api.get = async (path) => {
    if (path === `/incoming/truckloads/${detail.id}`) return detail;
    if (path === '/incoming/article-matches') return [];
    return [];
  };
  const row = { id: detail.id, received_at: detail.received_at, status: detail.status, shipment_no: '51001', sivs: [], client_keys: [] };
  return render(React.createElement(ToastProvider, null, React.createElement(TruckloadPanel, {
    target: row, truckloads: [row], queued: { sivs: [], manifests: [] },
    findDuplicate: () => () => null, onClose: () => {}, onChanged: async () => {}, ...props,
  })));
}

test('an opened truckload shows its manifest, one product agreeing and one short, and marks', async () => {
  const view = mountPanel();
  await settle();
  const text = view.text();
  assert.match(text, /Shipment 51001/);
  assert.match(text, /Papers incomplete/);
  const rows = view.all('[data-testid="check-row"]');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].dataset.state, 'agree');
  assert.match(rows[0].textContent, /Manifest 120 · SIVs 120/);
  assert.equal(rows[1].dataset.state, 'short');
  assert.match(rows[1].textContent, /Manifest 40 · SIVs 30 · 10 short/);
  assert.match(text, /Total differs/, 'an SIV that matched neither Total rule marks the truckload');
  assert.equal(view.all('[data-testid="siv-load-differs"]').length, 1, 'the SIV whose Load No differs is marked');
  assert.match(text, /Our product: TC-1L · Test Cola 1L/, 'a remembered match is shown beside its manifest row');
  view.unmount();
});

test('SIVs open in place, more than one at once, with their items, Total check and history', async () => {
  const view = mountPanel();
  await settle();
  const toggles = view.all('[data-testid="truckload-siv-toggle"]');
  view.click(toggles[0]);
  view.click(toggles[1]);
  await settle();
  assert.equal(view.all('[data-testid="siv-detail"]').length, 2);
  assert.match(view.text(), /SIV 61001 entered/);
  assert.equal(view.all('[data-testid="siv-correct"]').length, 2, 'Correct SIV is reached from the opened SIV');
  assert.equal(view.all('[data-testid="siv-move"]').length, 2);
  view.click(toggles[0]);
  await settle();
  assert.equal(view.all('[data-testid="siv-detail"]').length, 1);
  view.unmount();
});

test('confirming with gaps shows them and asks once more; confirming anyway sends accept_gaps', async () => {
  const view = mountPanel();
  await settle();
  const sent = [];
  api.post = async (path, body) => { sent.push({ path, body }); return { ...DETAIL, status: 'complete' }; };
  view.click(view.container.querySelector('[data-testid="truckload-confirm"]'));
  await settle();
  const gaps = document.querySelector('[data-testid="confirm-papers-gaps"]');
  assert.ok(gaps, 'the gaps are listed');
  assert.match(gaps.textContent, /900002: Manifest 40 · SIVs 30 · 10 short/);
  assert.match(gaps.textContent, /SIV 61002: Load No 0059999 differs/);
  const yes = document.querySelector('[data-testid="confirm-papers-yes"]');
  assert.equal(yes.textContent, 'Confirm anyway');
  view.click(yes);
  await settle();
  assert.deepEqual(sent, [{ path: '/incoming/truckloads/7/confirm', body: { accept_gaps: true } }]);
  view.unmount();
});

test('only a truckload with no SIVs can be voided', async () => {
  const view = mountPanel();
  await settle();
  assert.equal(view.container.querySelector('[data-testid="truckload-void"]').disabled, true);
  assert.match(view.text(), /Only a truckload with no SIVs can be voided/);
  view.unmount();
});

test('moving an SIV picks another truckload from a searchable list, or a new one', async () => {
  const other = { id: 9, received_at: '2026-12-10T00:00:00Z', status: 'incomplete', shipment_no: null,
    sivs: [{ load_no: '0059999', delivery_no: '61009' }], siv_count: 1, cases_total: 5, client_keys: [] };
  const row = { id: 7, received_at: DETAIL.received_at, status: 'incomplete', shipment_no: '51001', sivs: [], client_keys: [] };
  const view = mountPanel(DETAIL, { truckloads: [row, other], target: row });
  await settle();
  view.click(view.all('[data-testid="truckload-siv-toggle"]')[1]);
  await settle();
  view.click(view.all('[data-testid="siv-move"]')[0]);
  await settle();
  const candidates = [...document.querySelectorAll('[data-testid="move-candidate"]')];
  assert.equal(candidates.length, 1, 'the truckload it is on is not offered');
  assert.match(candidates[0].textContent, /Load No 0059999/);
  const sent = [];
  api.post = async (path, body) => { sent.push({ path, body }); return {}; };
  view.click(candidates[0]);
  view.click(document.querySelector('[data-testid="move-confirm"]'));
  await settle();
  assert.deepEqual(sent, [{ path: '/incoming/71/move', body: { truckload_id: 9 } }]);
  view.unmount();
});

test('the SIV form inside a truckload shows the truckload day and does not let one SIV change it', async () => {
  api.get = async (path) => (path === '/products' ? PRODUCTS : []);
  const view = render(React.createElement(ToastProvider, null, React.createElement(DeliveryFormModal, {
    onClose: () => {}, onSaved: () => {}, truckload: { id: 7, received_at: '2026-12-05' },
  })));
  await settle();
  const day = view.container.querySelector('[data-testid="siv-received-at"]');
  assert.equal(day.value, '2026-12-05');
  assert.equal(day.disabled, true);
  assert.match(view.text(), /Change it on the truckload/);
  view.unmount();
});
