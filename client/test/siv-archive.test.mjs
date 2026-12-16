// Archived SIVs (ADR 0022) — the client half: an SIV sixty days after its truck came is
// off Incoming Supplies' first screen, listed through the filter newest truck first, and
// opens as any SIV does, with the photo the server kept. The device's rule is the
// server's, from the same facts. Every number here is invented.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { render, React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { __resetMemoryBackend } from '../src/offline/nativeStore.js';
import { __clearOutbox } from '../src/offline/outbox.js';
import { __resetIssuance } from '../src/offline/station.js';
import { __clearBackOfficeCache } from '../src/offline/backOfficeCache.js';
import * as device from '../src/utils/sivArchive.js';

const server = createRequire(import.meta.url)('../../server/src/lib/sivArchive.js');
const IncomingPage = (await import('../src/pages/incoming/IncomingPage.jsx')).default;
const { sheetLines, filterLines } = await import('../src/pages/incoming/SivSheet.jsx');

const settle = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const $ = (root, id) => root.querySelector(`[data-testid="${id}"]`);
const $$ = (root, id) => [...root.querySelectorAll(`[data-testid="${id}"]`)];
// React's own onChange, called with the value set (jsdom's events do not reach it).
const choose = (el, value) => act(() => {
  const proto = Object.getPrototypeOf(el);
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  const key = Object.keys(el).find((k) => k.startsWith('__reactProps'));
  if (key && el[key]?.onChange) el[key].onChange({ target: { value } });
});

// Today, by the real clock: the copy this device holds of the list is trimmed by it
// (backOfficeCache.js, 90 days), so the days here are counted back from it.
const NOW = new Date();
const ago = (n) => new Date(Date.parse(`${device.manilaDay(NOW)}T00:00:00Z`) - n * 86400000).toISOString().slice(0, 10);

const row = (id, dn, day, over = {}) => ({
  id, delivery_no: dn, delivery_no_key: dn, load_no: `00590${id}`, truckload_id: 400 + id, supplier_name: 'Coca-Cola',
  received_at: `${day}T00:00:00+08:00`, truck_day: day, archive_day: day, payment_terms_days: 7,
  printed_total: '1000.00', total_rule: 'plain', amount: 100000, due_date: day, missing: [], ...over,
});
const ROWS = [
  row(1, '701000001', ago(84)),
  row(2, '701000002', ago(61)),
  row(3, '701000003', ago(60)),
  row(4, '701000004', ago(12)),
  // From an older server: no archive_day, so never archived whatever its day.
  (() => { const r = row(5, '701000005', ago(130)); delete r.archive_day; return r; })(),
];

const DETAIL = (id) => {
  const r = ROWS.find((x) => x.truckload_id === id);
  return {
    id, received_at: r.received_at, status: 'incomplete', client_keys: [], manifest: null, voided_sivs: [], history: [],
    day_source: 'person',
    sivs: [{
      id: r.id, delivery_no: r.delivery_no, load_no: r.load_no, supplier_name: 'Coca-Cola', printed_total: '1000.00',
      total_rule: 'plain', payment_terms_days: 7,
      items: [{ id: 1, article_no: '900001', cases: 10, unit_cost: '100.00', quantity_received: '10', product_name: 'Test Cola 1L', unit: 'case' }],
      history: [],
    }],
  };
};

let saved = {};
let calls = [];
beforeEach(async () => {
  saved = { get: api.get, post: api.post, patch: api.patch, put: api.put, del: api.del, request: api.request };
  await __resetMemoryBackend();
  __resetIssuance();
  await __clearOutbox();
  await __clearBackOfficeCache();
  localStorage.setItem('activeProfile', 'josie');
  calls = [];
  api.get = async (path) => {
    calls.push(path);
    if (path === '/incoming/sivs') return ROWS;
    if (path === '/incoming/truckloads') return [];
    const t = /^\/incoming\/truckloads\/(\d+)$/.exec(path);
    if (t) return DETAIL(Number(t[1]));
    if (path === '/incoming/photos?delivery_id=1') return [{ id: 901, page_n: 1, page_of: 1 }];
    if (path.startsWith('/incoming/photos?')) return [];
    if (path === '/partnerkonnect/check') throw Object.assign(new Error('not found'), { status: 404 });
    return [];
  };
  api.request = async (path, opts = {}) => {
    calls.push(path);
    if (path === '/incoming/photos/901' && opts.binary) return new Blob(['jpeg'], { type: 'image/jpeg' });
    return {};
  };
});
afterEach(() => {
  Object.assign(api, saved);
  localStorage.clear();
});

const mount = () => render(React.createElement(ToastProvider, null, React.createElement(IncomingPage, { now: NOW })));
const shownNumbers = (r) => $$(r.container, 'siv-list-row').filter((x) => x.tagName === 'TR').map((x) => x.dataset.deliveryNo);

test('the device\'s rule is the server\'s, on the same facts', () => {
  const days = [null, undefined, '', 'nope', '2026-09-20', '2026-10-12', '2026-10-13', '2026-10-14', '2026-12-13', ago(61), ago(60)];
  const clocks = [NOW, new Date('2026-12-12T15:59:59Z'), new Date('2026-12-12T16:00:00Z'), new Date('2027-01-01T00:00:00Z')];
  for (const day of days) {
    for (const now of clocks) assert.equal(device.isArchived(day, now), server.isArchived(day, now), `${day} at ${now.toISOString()}`);
  }
  for (const f of [{}, { printedDate: '2026-09-20' }, { truckloadReceivedAt: '2026-10-12T16:00:00Z', printedDate: '2026-01-01' }]) {
    assert.equal(device.archiveDayOf(f), server.archiveDayOf(f));
  }
  assert.equal(device.isArchived(ago(61), NOW), true, 'day 61');
  assert.equal(device.isArchived(ago(60), NOW), false, 'day 60');
});

test('the sheet\'s filter: archived lines only through it, newest truck first', () => {
  const lines = sheetLines(ROWS, []);
  assert.deepEqual(filterLines(lines, { now: NOW }).map((l) => l.row.id), [5, 3, 4], 'the first screen: oldest first, as ever');
  assert.deepEqual(filterLines(lines, { now: NOW, archived: true }).map((l) => l.row.id), [2, 1], 'archived, newest truck first');
  assert.deepEqual(filterLines(lines, { now: NOW, archived: true, query: '0701000001' }).map((l) => l.row.id), [1], 'the find box too');
});

test('the first screen leaves archived SIVs out; the filter lists them; one opens with its photo', async () => {
  const r = mount();
  await settle(80);
  assert.deepEqual(shownNumbers(r), ['701000005', '701000003', '701000004'],
    'day 60 still shows, day 61 does not; a row from an older server always shows');

  const filter = $(r.container, 'siv-list-archived-filter');
  assert.ok(filter, 'in the Filters panel');
  assert.deepEqual([...filter.options].map((o) => o.textContent), ['Last 60 days', 'Archived (2)']);
  await choose(filter, 'archived');
  await settle();
  assert.deepEqual(shownNumbers(r), ['701000002', '701000001'], 'only the archived ones, newest truck first');
  const chip = [...r.container.querySelectorAll('[aria-label="Active filters"] button')].map((b) => b.textContent);
  assert.deepEqual(chip, ['Archived']);

  // Opens exactly as any SIV does: its truckload, the SIV, and the photo the server kept.
  const oldest = $$(r.container, 'siv-list-row').find((x) => x.tagName === 'TR' && x.dataset.deliveryNo === '701000001');
  await act(async () => { oldest.click(); });
  await settle(80);
  assert.ok(calls.includes('/incoming/truckloads/401'));
  await act(async () => { $(r.container, 'truckload-siv-toggle').click(); });
  await settle(80);
  assert.ok($(r.container, 'siv-detail'), 'the SIV opens');
  assert.ok($(r.container, 'siv-server-photo'), 'with its photo');
  assert.ok(calls.includes('/incoming/photos/901'), 'fetched by the same address as ever');
  assert.ok($(r.container, 'siv-server-photo-thumb').querySelector('img'));
  r.unmount();
});

test('removing the filter brings the first screen back; nothing archived is a plain line', async () => {
  const r = mount();
  await settle(80);
  await choose($(r.container, 'siv-list-archived-filter'), 'archived');
  await settle();
  const remove = r.container.querySelector('[aria-label="Remove filter: Archived"]');
  await act(async () => { remove.click(); });
  await settle();
  assert.deepEqual(shownNumbers(r), ['701000005', '701000003', '701000004']);
  r.unmount();

  api.get = async (path) => (path === '/incoming/sivs' ? ROWS.slice(2) : (path === '/partnerkonnect/check' ? Promise.reject(Object.assign(new Error('x'), { status: 404 })) : []));
  const empty = mount();
  await settle(80);
  await choose($(empty.container, 'siv-list-archived-filter'), 'archived');
  await settle();
  assert.equal($(empty.container, 'siv-list-empty').textContent, 'No archived SIVs.');
  empty.unmount();
});

test('without a connection the archived SIVs are still found, from the copy held last', async () => {
  const r = mount();
  await settle(80);
  r.unmount();
  api.get = async () => { throw new Error('Failed to fetch'); };
  const blind = mount();
  await settle(80);
  assert.ok($(blind.container, 'siv-list-search'));
  // The copy held is the last 90 days of the list, as before: the 130-day-old row is not
  // in it.
  assert.deepEqual(shownNumbers(blind), ['701000003', '701000004']);
  await choose($(blind.container, 'siv-list-archived-filter'), 'archived');
  await settle();
  assert.deepEqual(shownNumbers(blind), ['701000002', '701000001']);
  blind.unmount();
});
