// Voided records on Incoming Supplies — the client half: the sheet leaves a voided
// truckload's line out until "Show voided" is on, a voided truckload or a voided SIV in a
// live one can be deleted for good (after a plain question, with a connection), and the
// truckloads a device holds opened lose what another device deleted. Every number here is
// invented.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { __resetMemoryBackend } from '../src/offline/nativeStore.js';
import { __clearOutbox } from '../src/offline/outbox.js';
import { __resetIssuance } from '../src/offline/station.js';
import {
  __clearBackOfficeCache, readBackOfficeCache, TRUCKLOAD_DETAILS_CACHE,
} from '../src/offline/backOfficeCache.js';
import { forgetDeletedTruckloads, heldTruckloadDetail, rememberTruckloadDetail } from '../src/offline/truckloads.js';

const TruckloadPanel = (await import('../src/pages/incoming/TruckloadPanel.jsx')).default;
const IncomingPage = (await import('../src/pages/incoming/IncomingPage.jsx')).default;
const { sheetLines, filterLines } = await import('../src/pages/incoming/SivSheet.jsx');

const settle = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const $ = (root, id) => root.querySelector(`[data-testid="${id}"]`);
const $$ = (root, id) => [...root.querySelectorAll(`[data-testid="${id}"]`)];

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

const voidedSiv = (id, dn) => ({
  id, delivery_no: dn, load_no: '0052001', supplier_name: 'Coca-Cola', voided_at: '2026-12-10T03:00:00Z',
  voided_by_name: 'Josie', items: [], history: [],
});
const VOIDED_TRUCKLOAD = {
  id: 60, received_at: '2026-12-09T00:00:00Z', status: 'voided', number_key: '52001', client_keys: [],
  voided_at: '2026-12-10T03:05:00Z', voided_by_name: 'Josie', day_source: 'person',
  manifest: { id: 5, shipment_no: '52001', lines: [] },
  sivs: [], voided_sivs: [voidedSiv(80, '62001'), voidedSiv(81, '62002')],
  history: [{ action: 'voided', summary: 'Truckload voided', at: '2026-12-10T03:05:00Z', by: 'Josie' }],
};
const LIVE_TRUCKLOAD = {
  id: 61, received_at: '2026-12-11T00:00:00Z', status: 'incomplete', number_key: '52002', client_keys: [],
  day_source: 'person', manifest: null,
  sivs: [{ id: 82, delivery_no: '62003', load_no: '0052002', supplier_name: 'Coca-Cola', printed_total: '1000.00',
    total_rule: 'plain', items: [], history: [] }],
  voided_sivs: [voidedSiv(83, '62004')],
  history: [],
};

function mountPanel(detail, { del, onClose = () => {}, fail = false } = {}) {
  const calls = { del: [], closed: 0 };
  api.get = async (path) => {
    if (fail) throw new Error('Failed to fetch');
    if (path === `/incoming/truckloads/${detail.id}`) return detail;
    return [];
  };
  api.del = async (path) => { calls.del.push(path); return del ? del(path) : { deleted: true }; };
  const row = { id: detail.id, received_at: detail.received_at, status: detail.status, sivs: [], client_keys: [] };
  const view = render(React.createElement(ToastProvider, null, React.createElement(TruckloadPanel, {
    target: row, truckloads: [row], queued: { sivs: [], manifests: [] },
    findDuplicate: () => () => null, onClose: () => { calls.closed += 1; onClose(); }, onChanged: async () => {},
  })));
  return { view, calls };
}

// ── The sheet ────────────────────────────────────────────────────────────────

test('the sheet leaves a voided truckload out by default and shows it with "Show voided"', () => {
  const rows = [{ id: 1, delivery_no: '801000111', delivery_no_key: '801000111', truck_day: '2026-12-03', amount: 100, missing: [] }];
  const truckloads = [
    { id: 41, received_at: '2026-12-03', status: 'incomplete', sivs: [{ id: 1, delivery_no: '801000111' }] },
    { id: 40, received_at: '2026-11-30', status: 'voided', number_key: '9100', sivs: [] },
  ];
  const lines = sheetLines(rows, truckloads);
  assert.deepEqual(filterLines(lines).map((l) => l.key), ['siv-1']);
  assert.deepEqual(filterLines(lines, { voided: true }).map((l) => l.key), ['voided-40', 'siv-1']);
  assert.deepEqual(filterLines(lines, { voided: true, archived: true }), [], 'a voided line is never an archived one');
});

test('the first screen: voided lines hidden, the switch counts them, and the chip takes them away again', async () => {
  api.get = async (path) => {
    if (path === '/incoming/sivs') {
      return [{ id: 1, delivery_no: '801000111', delivery_no_key: '801000111', truck_day: '2026-12-03',
        received_at: '2026-12-03T00:00:00Z', truckload_id: 41, amount: 1000, missing: [], due_date: '2026-12-10' }];
    }
    if (path === '/incoming/truckloads') {
      return [
        { id: 41, received_at: '2026-12-03', status: 'incomplete', client_keys: [], sivs: [{ id: 1, delivery_no: '801000111' }] },
        { id: 40, received_at: '2026-11-30', status: 'voided', number_key: '9100', client_keys: [], sivs: [] },
        { id: 39, received_at: '2026-11-29', status: 'voided', number_key: '9099', client_keys: [], sivs: [] },
      ];
    }
    if (path === '/partnerkonnect/check') throw Object.assign(new Error('not found'), { status: 404 });
    return [];
  };
  const r = render(React.createElement(ToastProvider, null, React.createElement(IncomingPage)));
  await settle(80);
  const rows = () => $$(r.container, 'siv-list-row').filter((x) => x.tagName === 'TR');
  assert.equal(rows().length, 1);
  assert.equal($(r.container, 'siv-list-voided'), null, 'no grey Voided line');
  const toggle = $(r.container, 'siv-list-voided-filter');
  assert.equal(toggle.closest('label').textContent, 'Show voided (2)');
  await act(async () => { toggle.click(); });
  await settle();
  assert.equal(rows().length, 3);
  assert.equal(rows().filter((x) => $(x, 'siv-list-voided')).length, 2, 'each marked Voided, as before');
  const chip = r.container.querySelector('[aria-label="Remove filter: Showing voided"]');
  assert.ok(chip, 'an active-filter chip, like Archived');
  await act(async () => { chip.click(); });
  await settle();
  assert.equal(rows().length, 1);
  r.unmount();
});

// ── Deleting for good ───────────────────────────────────────────────────────

test('a voided truckload: Delete for good asks first, naming it, then deletes it and closes', async () => {
  const { view, calls } = mountPanel(VOIDED_TRUCKLOAD);
  await settle();
  assert.equal($(view.container, 'truckload-void'), null, 'no Void on a voided truckload');
  const button = $(view.container, 'truckload-delete');
  assert.ok(button && !button.disabled);
  view.click(button);
  await settle();
  const dialog = $(view.container, 'delete-for-good-dialog');
  assert.ok(dialog);
  assert.equal(dialog.getAttribute('aria-label'), 'Delete Load No 52001 for good?');
  assert.match(dialog.textContent, /its 2 voided SIVs \(SIV 62001, SIV 62002\)/);
  assert.match(dialog.textContent, /its load manifest \(Shipment 52001\)/);
  assert.match(dialog.textContent, /This cannot be undone\./);
  assert.match(dialog.textContent, /Stock does not change/);
  assert.equal(calls.del.length, 0, 'nothing deleted by the first tap');

  view.click($(view.container, 'delete-for-good-confirm'));
  await settle();
  assert.deepEqual(calls.del, ['/incoming/truckloads/60']);
  assert.equal(calls.closed, 1, 'the panel closes onto the sheet');
  view.unmount();
});

test('the question can be declined: nothing is deleted', async () => {
  const { view, calls } = mountPanel(VOIDED_TRUCKLOAD);
  await settle();
  view.click($(view.container, 'truckload-delete'));
  await settle();
  const keep = [...view.container.querySelectorAll('[data-testid="delete-for-good-dialog"] button')]
    .find((b) => b.textContent === 'Keep it');
  view.click(keep);
  await settle();
  assert.equal($(view.container, 'delete-for-good-dialog'), null);
  assert.deepEqual(calls.del, []);
  view.unmount();
});

test('a voided SIV in a live truckload is deleted alone, from the truckload; a live truckload offers no delete', async () => {
  const { view, calls } = mountPanel(LIVE_TRUCKLOAD);
  await settle();
  assert.equal($(view.container, 'truckload-delete'), null, 'a live truckload is voided first');
  const show = [...view.container.querySelectorAll('button')].find((b) => /Show voided SIVs \(1\)/.test(b.textContent));
  view.click(show);
  await settle();
  const del = $$(view.container, 'voided-siv-delete');
  assert.equal(del.length, 1, 'only on the voided SIV');
  view.click(del[0]);
  await settle();
  const dialog = $(view.container, 'delete-for-good-dialog');
  assert.equal(dialog.getAttribute('aria-label'), 'Delete SIV 62004 for good?');
  view.click($(view.container, 'delete-for-good-confirm'));
  await settle();
  assert.deepEqual(calls.del, ['/incoming/sivs/83']);
  assert.equal(calls.closed, 0, 'the truckload stays open');
  view.unmount();
});

test('without a connection Delete for good is shown, disabled, with the words void uses', async () => {
  await rememberTruckloadDetail(VOIDED_TRUCKLOAD);
  const { view } = mountPanel(VOIDED_TRUCKLOAD, { fail: true });
  await settle();
  assert.equal($(view.container, 'truckload-delete').disabled, true);
  assert.match(view.text(), /Deleting needs a connection\./);
  view.unmount();
});

// ── Other devices: the copy held offline ────────────────────────────────────

test('a truckload deleted on another device leaves the ones held opened; so does a deleted voided SIV', async () => {
  await rememberTruckloadDetail(VOIDED_TRUCKLOAD);
  await rememberTruckloadDetail(LIVE_TRUCKLOAD);
  const old = { ...LIVE_TRUCKLOAD, id: 62, voided_sivs: [voidedSiv(84, '62005')] };
  await rememberTruckloadDetail(old);

  await forgetDeletedTruckloads([
    { id: 61, voided_siv_ids: [] },
    { id: 62 }, // from an older server: no voided_siv_ids, held as it is
  ]);
  assert.equal(await heldTruckloadDetail(60), null, 'the deleted truckload is gone');
  assert.deepEqual((await heldTruckloadDetail(61)).value.voided_sivs, [], 'the deleted voided SIV is gone');
  assert.equal((await heldTruckloadDetail(61)).value.sivs.length, 1, 'its live SIV stays');
  assert.equal((await heldTruckloadDetail(62)).value.voided_sivs.length, 1);
});

test('the first screen read live is what drops them, and a read from the held copy drops nothing', async () => {
  await rememberTruckloadDetail(VOIDED_TRUCKLOAD);
  let online = true;
  api.get = async (path) => {
    if (!online) throw new Error('Failed to fetch');
    if (path === '/incoming/truckloads') return [];
    if (path === '/partnerkonnect/check') throw Object.assign(new Error('not found'), { status: 404 });
    return [];
  };
  online = false;
  let r = render(React.createElement(ToastProvider, null, React.createElement(IncomingPage)));
  await settle(80);
  r.unmount();
  assert.ok(await heldTruckloadDetail(60), 'offline: nothing to judge by, nothing dropped');

  online = true;
  r = render(React.createElement(ToastProvider, null, React.createElement(IncomingPage)));
  await settle(80);
  r.unmount();
  assert.equal(await heldTruckloadDetail(60), null);
  assert.deepEqual((await readBackOfficeCache(TRUCKLOAD_DETAILS_CACHE)).value, []);
});
