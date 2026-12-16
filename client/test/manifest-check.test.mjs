// The load manifest's papers check, silent (migration 063) — the client half: a manifest
// page in a dump goes to the second reader carrying the device's own reading, never asks
// anything and never holds Confirm; and the truckload's one line, "All papers in" or the
// article and the cases short, worked out again here with the SIVs this device sees.
// No real reader and no real server: stand-ins only. Every number is invented.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { __resetMemoryBackend, nativeStore } from '../src/offline/nativeStore.js';
import { __clearBackOfficeCache } from '../src/offline/backOfficeCache.js';
import { rememberTruckloadDetail } from '../src/offline/truckloads.js';
import {
  __setSecondReadingIo, loadSeconds, manifestDeviceReading, runSecondReadings, settleSecondReadings,
} from '../src/offline/secondReadings.js';
import { applyAnswers, newSession, placePage, rebuild, reviewState } from '../src/pages/incoming/photo/photoSession.js';
import { manifestLine } from '../src/utils/truckloadCheck.js';
import { manifestLineWords } from '../src/pages/incoming/truckloadStatus.js';
import { TRUCK, manifestPage, paperRead, sivPages } from './fixtures/syntheticPapers.mjs';
import { showEverythingFor } from './show-everything.mjs';

const panelModule = await import('../src/pages/incoming/TruckloadPanel.jsx');
const TruckloadPanel = panelModule.default;

let n = 0;
const PHOTO_URL = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
function page(doc) {
  n += 1;
  return { id: `mc-${n}`, photo: { id: `p${n}`, path: `/photos/${n}.jpg`, url: PHOTO_URL, w: 1800, h: 2600 }, ...placePage(doc) };
}
const sivDocs = (spec) => sivPages(spec).map((p) => paperRead(p));
const clone = (o) => JSON.parse(JSON.stringify(o));
const newSet = () => ({ ...newSession(), day: '2026-12-02' });
const matchedAll = (s) => applyAnswers(s, { '900101': 1, '900102': 2, '900103': 3, '900104': 4 });
const settle = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

let saved;
beforeEach(async () => {
  saved = { get: api.get, request: api.request };
  await __resetMemoryBackend();
  await __clearBackOfficeCache();
});
afterEach(() => {
  __setSecondReadingIo(null);
  Object.assign(api, saved);
});

/** A server that keeps photos and answers readings; `manifest` decides a manifest page's answer. */
function fakeServer({ manifest = () => ({ reading: { kind: 'manifest' } }) } = {}) {
  const calls = [];
  const kinds = new Map();
  let id = 100;
  return {
    calls,
    request: async (path, opts = {}) => {
      const body = typeof opts.body === 'string' ? JSON.parse(opts.body) : null;
      calls.push({ path, body });
      if (path.startsWith('/incoming/photos?')) {
        id += 1;
        kinds.set(id, new URLSearchParams(path.split('?')[1]).get('kind'));
        return { id };
      }
      const m = /^\/incoming\/photos\/(\d+)\/reading$/.exec(path);
      if (m) {
        if (kinds.get(Number(m[1])) === 'manifest') return manifest(body);
        return { photo_id: Number(m[1]), reading: null, no_reading: 'off', error: 'off' };
      }
      return {};
    },
  };
}

// ── The dump ───────────────────────────────────────────────────────────────────

test('a manifest page in a dump: its photo first, its reading after the SIVs\', carrying the device\'s own; nothing is asked', async () => {
  const manifest = page(paperRead(manifestPage(TRUCK.manifest)));
  const sivs = [...sivDocs(TRUCK.sivA), ...sivDocs(TRUCK.sivB)].map((d) => page(d));
  assert.equal(manifest.kind, 'manifest');
  const session = rebuild({ ...newSet(), pages: [...sivs, manifest] });
  const server = fakeServer();
  __setSecondReadingIo({ online: () => true, sessions: async () => [session], request: server.request, readBytes: async () => new Blob(['x'], { type: 'image/jpeg' }) });
  await runSecondReadings();

  const order = server.calls.map((c) => (c.path.startsWith('/incoming/photos?') ? `up:${new URLSearchParams(c.path.split('?')[1]).get('kind')}` : 'read'));
  assert.equal(order[0], 'up:manifest', 'the manifest\'s photo goes first, so Confirm can take it with an SIV');
  const manifestRead = server.calls.find((c) => c.body?.device_reading);
  assert.equal(server.calls.indexOf(manifestRead), server.calls.length - 1, 'its reading is asked for last');
  assert.deepEqual(manifestRead.body.device_reading.products.map((p) => [p.article_no, p.cases]),
    [['900101', 30], ['900102', 12], ['900103', 10], ['900104', 8]]);
  assert.equal(manifestRead.body.device_reading.shipment_no, '5550001');
  const rec = (await loadSeconds()).records.get(manifest.id);
  assert.deepEqual([rec.state, rec.photo_id], ['done', 101]);

  // The review: the manifest is set aside and asks nothing, so it adds no mark and
  // takes nothing from Confirm.
  const withIt = reviewState(matchedAll(rebuild(session, await loadSeconds())), {});
  const without = reviewState(matchedAll(rebuild({ ...newSet(), pages: sivs.map(clone) }, await loadSeconds())), {});
  assert.equal(withIt.setAside.length, 1);
  assert.equal(withIt.unresolved, without.unresolved);
  assert.equal(withIt.canConfirm, true);
  assert.equal(withIt.clean.length, 2);
});

test('Confirm never waits on a manifest: its reading out of reach, every SIV is still clean', async () => {
  const manifest = page(paperRead(manifestPage(TRUCK.manifest)));
  const sivs = sivDocs(TRUCK.sivB).map((d) => page(d));
  const session = rebuild({ ...newSet(), pages: [manifest, ...sivs] });
  const server = fakeServer({ manifest: () => ({ reading: null, no_reading: 'unreachable', error: 'x' }) });
  __setSecondReadingIo({ online: () => true, sessions: async () => [session], request: server.request, readBytes: async () => new Blob(['x']) });
  await runSecondReadings();
  await runSecondReadings();
  const sec = await loadSeconds();
  assert.equal(sec.records.get(manifest.id).state, 'waiting');
  assert.equal(server.calls.filter((c) => c.body?.device_reading).length, 1, 'out of reach: tried again later, not in a loop');
  const st = reviewState(matchedAll(rebuild(session, sec)), {});
  assert.equal(st.canConfirm, true);
  assert.equal(st.waitingSecond.length, 0);
});

test('an older server that reads no manifest page: the photo is kept as before, asked once, nothing loops', async () => {
  const manifest = page(paperRead(manifestPage(TRUCK.manifest)));
  const session = rebuild({ ...newSet(), pages: [manifest] });
  const server = fakeServer({ manifest: () => { throw Object.assign(new Error('Only an SIV page is read.'), { status: 400 }); } });
  __setSecondReadingIo({ online: () => true, sessions: async () => [session], request: server.request, readBytes: async () => new Blob(['x']) });
  await runSecondReadings();
  await runSecondReadings();
  assert.equal((await loadSeconds()).records.get(manifest.id).state, 'done');
  assert.equal(server.calls.filter((c) => c.path.endsWith('/reading')).length, 1);
});

test('a set entered before its manifest\'s reading: the reading is still asked for, then the record goes', async () => {
  const manifest = page(paperRead(manifestPage(TRUCK.manifest)));
  const [siv] = sivDocs(TRUCK.sivB).map((d) => page(d));
  const device = manifestDeviceReading(manifest.placed);
  await nativeStore.setJson(`v25.secondread.${manifest.id}`, { page_id: manifest.id, session_id: 's1', page_kind: 'manifest', state: 'waiting', photo_id: 7, device_reading: device });
  await nativeStore.setJson(`v25.secondread.${siv.id}`, { page_id: siv.id, session_id: 's1', page_kind: 'siv', state: 'done', photo_id: 8 });
  await settleSecondReadings({ pages: [manifest, siv], keptPages: [manifest.id] });
  let sec = await loadSeconds();
  assert.equal(sec.records.has(siv.id), false, 'the SIV page\'s record goes with the set');
  assert.equal(sec.records.get(manifest.id).orphan, true);

  const server = fakeServer();
  server.request = (orig => async (path, opts) => { const out = await orig(path, opts); return path === '/incoming/photos/7/reading' ? { reading: { kind: 'manifest' } } : out; })(server.request);
  __setSecondReadingIo({ online: () => true, sessions: async () => [], request: server.request });
  await runSecondReadings();
  assert.deepEqual(server.calls.map((c) => c.path), ['/incoming/photos/7/reading']);
  assert.deepEqual(server.calls[0].body.device_reading, device);
  sec = await loadSeconds();
  assert.equal(sec.records.has(manifest.id), false);
});

// ── The line ───────────────────────────────────────────────────────────────────

test('the line in words: all papers in; one short; several short, each named', () => {
  assert.equal(manifestLineWords({ all_in: true, short: [], over: [] }), 'All papers in');
  assert.equal(manifestLineWords({ all_in: false, short: [{ article_no: '900102', cases: 1 }], over: [] }), '900102 · 1 case short');
  assert.equal(manifestLineWords({ all_in: false, short: [{ article_no: '900103', cases: 4 }, { article_no: '900104', cases: 8 }], over: [] }),
    '900103 · 4 cases short, 900104 · 8 cases short');
  assert.equal(manifestLineWords({ all_in: false, short: [], over: [{ article_no: '900101', cases: 2 }] }), '900101 · 2 cases over');
  assert.equal(manifestLineWords(null), null);
});

const LINES = TRUCK.manifest.groups.flat().map((r) => ({ article_no: r.article, cases: r.cases }));
const sivRow = (id, spec) => ({
  id, delivery_no: spec.delivery_no, load_no: spec.load_no, supplier_name: 'Coca-Cola', printed_total: null,
  items: spec.items.map((it, i) => ({ id: id * 10 + i, article_no: it.article, cases: it.cases, quantity_received: String(it.cases), product_name: it.desc, unit: 'case' })),
  history: [],
});
const detailWith = (sivs, over = {}) => {
  const d = {
    id: 90, received_at: '2026-12-02', status: 'incomplete', day_source: 'guess', number_key: '5550001',
    manifest: null, sivs, voided_sivs: [], history: [], client_keys: [], ...over,
  };
  if (!('manifest_check' in over)) {
    d.manifest_check = { lines: LINES, unread: 0, line: manifestLine({ lines: LINES, sivs }) };
  }
  return d;
};

function mountPanel(detail, { queued = { sivs: [], manifests: [] }, get } = {}) {
  api.get = get || (async (path) => {
    if (path === `/incoming/truckloads/${detail.id}`) return detail;
    return [];
  });
  const row = { id: detail.id, received_at: detail.received_at, status: detail.status, sivs: [], client_keys: [] };
  return render(React.createElement(ToastProvider, null, React.createElement(TruckloadPanel, {
    target: row, truckloads: [row], queued,
    findDuplicate: () => () => null, onClose: () => {}, onChanged: async () => {},
  })));
}
const lineEl = (view) => view.container.querySelector('[data-testid="truckload-manifest-line"]');

test('on the truckload: "All papers in" under the day, never a button, never a step', async (t) => {
  await showEverythingFor(t);
  const view = mountPanel(detailWith([sivRow(1, TRUCK.sivA), sivRow(2, TRUCK.sivB)]));
  await settle();
  const el = lineEl(view);
  assert.ok(el, 'the line shows');
  assert.equal(el.textContent, 'Load manifest · All papers in');
  assert.equal(el.getAttribute('data-state'), 'all-in');
  assert.equal(el.querySelector('button'), null);
  assert.equal(view.container.querySelector('[data-testid="truckload-confirm"]'), null, 'no Confirm all papers are in');
  assert.equal(view.container.querySelector('[data-testid="truckload-status"]'), null, 'no Complete / Papers incomplete');
  view.unmount();
});

test('an SIV missing: the articles short and by how many cases, each named', async (t) => {
  await showEverythingFor(t);
  const view = mountPanel(detailWith([sivRow(1, TRUCK.sivA)]));
  await settle();
  assert.equal(lineEl(view).textContent, 'Load manifest · 900103 · 4 cases short, 900104 · 8 cases short');
  assert.equal(lineEl(view).getAttribute('data-state'), 'gaps');
  view.unmount();
});

test('an SIV still waiting to sync on this device counts: the line is worked out here again', async (t) => {
  await showEverythingFor(t);
  const waiting = { ...sivRow(0, TRUCK.sivB), id: 'local-5', _outboxId: 5, truckload_id: 90, _unsynced: true };
  const view = mountPanel(detailWith([sivRow(1, TRUCK.sivA)]), { queued: { sivs: [waiting], manifests: [] } });
  await settle();
  assert.equal(lineEl(view).textContent, 'Load manifest · All papers in');
  view.unmount();
});

test('no manifest read, an older server, or a voided truckload: no line at all', async (t) => {
  await showEverythingFor(t);
  for (const over of [{ manifest_check: null }, { manifest_check: undefined }, { status: 'voided', voided_at: '2026-12-03T00:00:00Z' }]) {
    const d = detailWith([sivRow(1, TRUCK.sivA)], over);
    if (over.manifest_check === undefined && 'manifest_check' in over) delete d.manifest_check;
    const view = mountPanel(d);
    await settle();
    assert.equal(lineEl(view), null, JSON.stringify(over));
    view.unmount();
  }
});

test('shown with Settings > Show everything off too, like the rest of Incoming Supplies', async () => {
  const view = mountPanel(detailWith([sivRow(1, TRUCK.sivA)]));
  await settle();
  assert.equal(lineEl(view).textContent, 'Load manifest · 900103 · 4 cases short, 900104 · 8 cases short');
  view.unmount();
});

test('offline: from the truckload this device already holds', async (t) => {
  await showEverythingFor(t);
  const detail = detailWith([sivRow(1, TRUCK.sivA)]);
  await rememberTruckloadDetail(detail);
  const view = mountPanel(detail, { get: async () => { throw new Error('Failed to fetch'); } });
  await settle();
  assert.equal(lineEl(view).textContent, 'Load manifest · 900103 · 4 cases short, 900104 · 8 cases short');
  view.unmount();
});
