// The truckload panel follows what changes while it is open, and shows what the server
// holds: Correct SIV and Void this SIV turn on when the connection comes back and off
// when it drops, without closing the panel; and "Photos of the papers" on a device that
// holds none of its own shows the photos the server kept, as an opened SIV does, instead
// of saying there are none. Every number here is invented.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { __resetMemoryBackend } from '../src/offline/nativeStore.js';
import { __clearOutbox } from '../src/offline/outbox.js';
import { __clearBackOfficeCache } from '../src/offline/backOfficeCache.js';
import { __resetStatusState } from '../src/offline/status.js';
import { rememberTruckloadDetail } from '../src/offline/truckloads.js';

const TruckloadPanel = (await import('../src/pages/incoming/TruckloadPanel.jsx')).default;

const settle = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const $ = (root, id) => root.querySelector(`[data-testid="${id}"]`);
const $$ = (root, id) => [...root.querySelectorAll(`[data-testid="${id}"]`)];

/** The line as the browser reports it, and its event, as a phone going offline and back. */
async function line(up) {
  Object.defineProperty(window.navigator, 'onLine', { value: up, configurable: true });
  await act(async () => { window.dispatchEvent(new window.Event(up ? 'online' : 'offline')); });
  await settle();
}

let saved = {};
let urls;
beforeEach(async () => {
  saved = { get: api.get, request: api.request, createObjectURL: URL.createObjectURL, revokeObjectURL: URL.revokeObjectURL };
  urls = 0;
  URL.createObjectURL = () => { urls += 1; return `blob:photo-${urls}`; };
  URL.revokeObjectURL = () => {};
  await __resetMemoryBackend();
  await __clearOutbox();
  await __clearBackOfficeCache();
  __resetStatusState();
  Object.defineProperty(window.navigator, 'onLine', { value: true, configurable: true });
});
afterEach(() => {
  Object.assign(api, { get: saved.get, request: saved.request });
  URL.createObjectURL = saved.createObjectURL;
  URL.revokeObjectURL = saved.revokeObjectURL;
  Object.defineProperty(window.navigator, 'onLine', { value: true, configurable: true });
  __resetStatusState();
});

const TRUCKLOAD = {
  id: 71, received_at: '2026-12-01T00:00:00Z', status: 'incomplete', number_key: '5564290', client_keys: [],
  day_source: 'guess', manifest: null, voided_sivs: [], history: [],
  sivs: [
    { id: 91, delivery_no: '806429001', load_no: '5564290', supplier_name: 'Coca-Cola', printed_total: '13172.41',
      total_rule: 'plain', items: [], history: [] },
    { id: 92, delivery_no: '806429002', load_no: '5564290', supplier_name: 'Coca-Cola', printed_total: '3500.00',
      total_rule: 'plain', items: [], history: [] },
  ],
};

/**
 * The panel on one truckload. `server`: { down } — while down, every read fails as with no
 * connection; `photos`: siv id → the photos the server kept with it.
 */
function mountPanel({ server = { down: false }, photos = {} } = {}) {
  const asked = [];
  api.get = async (path) => {
    asked.push(path);
    if (server.down) throw new TypeError('Failed to fetch');
    if (path === `/incoming/truckloads/${TRUCKLOAD.id}`) return TRUCKLOAD;
    const m = /^\/incoming\/photos\?delivery_id=(\d+)$/.exec(path);
    if (m) return photos[m[1]] || [];
    return [];
  };
  api.request = async (path) => {
    asked.push(path);
    if (server.down) throw new TypeError('Failed to fetch');
    return new Blob(['photo bytes'], { type: 'image/jpeg' });
  };
  const row = { id: TRUCKLOAD.id, received_at: TRUCKLOAD.received_at, status: TRUCKLOAD.status, sivs: [], client_keys: [] };
  const view = render(React.createElement(ToastProvider, null, React.createElement(TruckloadPanel, {
    target: row, truckloads: [row], queued: { sivs: [], manifests: [] },
    findDuplicate: () => () => null, onClose: () => {}, onChanged: async () => {},
  })));
  return { view, asked };
}

const openFirstSiv = async (view) => {
  await act(async () => { $$(view.container, 'truckload-siv-toggle')[0].click(); });
  await settle();
};

// ── Correct SIV and Void follow the connection ─────────────────────────────

test('Correct SIV and Void this SIV turn off when the connection drops and on when it comes back, the panel left open', async () => {
  const { view } = mountPanel();
  await settle();
  await openFirstSiv(view);
  assert.equal($(view.container, 'siv-correct').disabled, false);
  assert.equal($(view.container, 'siv-void').disabled, false);

  await line(false);
  assert.equal($(view.container, 'siv-correct').disabled, true, 'off with no connection');
  assert.equal($(view.container, 'siv-void').disabled, true);
  assert.match(view.container.textContent, /Correcting or voiding an SIV needs a connection\./);

  await line(true);
  assert.equal($(view.container, 'siv-correct').disabled, false, 'on again, without reopening the panel');
  assert.equal($(view.container, 'siv-void').disabled, false);
  assert.doesNotMatch(view.container.textContent, /needs a connection/);
  view.unmount();
});

test('a panel opened with no connection reads the truckload again when the line is back, and turns Correct and Void on', async () => {
  const server = { down: true };
  Object.defineProperty(window.navigator, 'onLine', { value: false, configurable: true });
  const { view } = mountPanel({ server });
  await settle();
  assert.match(view.container.textContent, /The SIVs need a connection to open\./, 'nothing held: no SIVs offline');

  server.down = false;
  await line(true);
  await openFirstSiv(view);
  assert.equal($(view.container, 'siv-correct').disabled, false);
  assert.equal($(view.container, 'siv-void').disabled, false);
  assert.doesNotMatch(view.container.textContent, /Viewing offline data/);
  view.unmount();
});

// ── Photos of the papers: the server's when this device has none ─────────────

test('with no photos of its own, the truckload shows the photos the server kept for each SIV, as the SIV does', async () => {
  const { view } = mountPanel({
    photos: {
      91: [{ id: 501, page_n: 1, page_of: 2, added_at: '2026-12-16T03:58:00Z', removed_at: null },
        { id: 502, page_n: 2, page_of: 2, added_at: '2026-12-16T03:58:00Z', removed_at: null }],
      92: [{ id: 503, page_n: 1, page_of: 1, added_at: '2026-12-16T03:58:00Z', removed_at: null }],
    },
  });
  await settle(80);
  const section = $(view.container, 'truckload-photos');
  assert.doesNotMatch(section.textContent, /on this device/, 'never "none on this device" while the server has them');
  assert.equal($(section, 'truckload-photos-none'), null);
  const shown = $$(section, 'siv-server-photo');
  assert.equal(shown.length, 2, 'each SIV with photos');
  const names = $$(section, 'truckload-server-siv-photos').filter((d) => !d.hidden).map((d) => d.querySelector('p').textContent);
  assert.deepEqual(names, ['SIV 806429001', 'SIV 806429002']);
  assert.equal($$(shown[0], 'siv-server-photo-thumb').length, 1, 'one page at a time, as in the SIV');
  assert.deepEqual([...shown[0].querySelectorAll('button[aria-pressed]')].map((b) => b.textContent), ['1', '2']);
  view.unmount();
});

test('the server kept none either: one plain line; with no connection, the line about this device', async () => {
  const empty = mountPanel();
  await settle(80);
  assert.equal($(empty.view.container, 'truckload-photos-none').textContent, 'No photos of these papers.');
  assert.equal($$(empty.view.container, 'siv-server-photo').length, 0);
  empty.view.unmount();

  // The truckload held from an earlier visit, opened with no connection.
  await rememberTruckloadDetail(TRUCKLOAD);
  const server = { down: true };
  Object.defineProperty(window.navigator, 'onLine', { value: false, configurable: true });
  const offline = mountPanel({ server });
  await settle(80);
  assert.equal($(offline.view.container, 'truckload-photos-none').textContent, 'No photos of these papers on this device.');
  assert.equal($(offline.view.container, 'truckload-server-photos'), null);
  assert.ok(!offline.asked.some((p) => p.startsWith('/incoming/photos')), 'the server is not asked with no connection');
  offline.view.unmount();
});
