// Papers by photo — the review screen on screen: photos in, read with progress, refusals,
// each kind of mark, fixing and accepting, the match question, Confirm allowed only when
// nothing is left unresolved, what Confirm enters, and coming back to an unfinished
// session. The reader is a stand-in returning synthetic reads (fixtures/syntheticPapers);
// every number is invented.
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
import { listKeptPhotos, listSessions, saveSession } from '../src/offline/paperPhotos.js';
import { __setTextReader } from '../src/pages/incoming/photo/textReader.js';
import { TRUCK, manifestPage, notAPaper, paperRead, sivPages } from './fixtures/syntheticPapers.mjs';

const PhotoFillScreen = (await import('../src/pages/incoming/photo/PhotoFillScreen.jsx')).default;
const { NOT_ON_THIS_DEVICE } = await import('../src/pages/incoming/photo/PaperPhotos.jsx');
const TruckloadPanel = (await import('../src/pages/incoming/TruckloadPanel.jsx')).default;

const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
async function until(pred, tries = 60) {
  for (let i = 0; i < tries; i += 1) {
    if (pred()) return;
    await settle(20);
  }
  throw new Error('waited too long');
}

const PRODUCTS = [
  { id: 1, name: 'Test Cola 8oz', sku: 'TC-8', unit: 'case', current_stock: 10, is_active: true },
  { id: 2, name: 'Test Orange 8oz', sku: 'TO-8', unit: 'case', current_stock: 10, is_active: true },
  { id: 3, name: 'Test Lemon 1.5L', sku: 'TL-15', unit: 'case', current_stock: 10, is_active: true },
  { id: 4, name: 'Test Water 500ml', sku: 'TW-5', unit: 'case', current_stock: 10, is_active: true },
];
// Three articles remembered; the fourth (water) is asked about.
const MATCHES = [
  { article_no: '900101', article_key: '900101', product_id: 1, product_name: 'Test Cola 8oz', sku: 'TC-8' },
  { article_no: '900102', article_key: '900102', product_id: 2, product_name: 'Test Orange 8oz', sku: 'TO-8' },
  { article_no: '900103', article_key: '900103', product_id: 3, product_name: 'Test Lemon 1.5L', sku: 'TL-15' },
];

// Photos on "the device": path → what the reader reads there.
let reads = {};
let picked = [];
let removed = [];
let sent = [];
let saved = {};

function photo(name, doc, { w = 1800, h = 2600 } = {}) {
  const path = `/data/files/photos/${name}.jpg`;
  if (doc) reads[path] = doc;
  return { id: name, path, url: `data:image/gif;base64,R0lGODlhAQABAAAAACw=`, thumbUrl: null, w, h };
}
const sivDocs = (spec, opts) => sivPages(spec).map((p) => paperRead(p, opts));

beforeEach(async () => {
  saved = { get: api.get, post: api.post, request: api.request };
  await __resetMemoryBackend();
  __resetIssuance();
  await __clearOutbox();
  await __clearBackOfficeCache();
  localStorage.setItem('activeProfile', 'josie@leyblestore.com');
  reads = {}; picked = []; removed = []; sent = [];
  __setTextReader({
    takePhoto: async () => ({ photo: picked.shift() }),
    pickPhotos: async () => { const out = picked; picked = []; return { photos: out }; },
    read: async ({ path }) => { await new Promise((r) => setTimeout(r, 5)); return reads[path]; },
    removePhoto: async ({ path }) => { removed.push(path); },
  });
  await nativeStore.setJson(STATION_KEY, { device_key: 'test-device', station_number: 1 });
  api.post = async () => ({ registered_at: '2026-12-01T00:00:00.000Z' });
  await ensureStationRegistered();

  let nextId = 500;
  api.get = async (path) => {
    if (path === '/products') return PRODUCTS;
    if (path === '/incoming/article-matches') return MATCHES;
    if (path === '/incoming/truckloads') return [{ id: 41, status: 'incomplete', client_keys: [], sivs: [] }];
    if (path === '/incoming/truckloads/41') return { id: 41, received_at: '2026-12-03', status: 'incomplete', manifest: null, sivs: [], voided_sivs: [], history: [], client_keys: [] };
    return [];
  };
  api.request = async (path, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : null;
    sent.push({ path, method: opts.method, body });
    nextId += 1;
    if (path === '/incoming/manifests') return { id: nextId, ...body, truckload_id: body.truckload_id ?? 41 };
    return { id: nextId, ...body, truckload_id: body?.truckload_id ?? 41 };
  };
  api.post = async (path, body) => { sent.push({ path, method: 'POST', body }); return { id: 41, status: 'complete' }; };
});
afterEach(() => {
  Object.assign(api, saved);
  __setTextReader(null);
  localStorage.clear();
});

function mount(props = {}) {
  const truckloads = [{ id: 41, received_at: '2026-12-03', status: 'incomplete', sivs: [], client_keys: [] }];
  const closed = { n: 0 };
  const view = render(React.createElement(ToastProvider, null, React.createElement(PhotoFillScreen, {
    truckloads, queued: { sivs: [], manifests: [] }, findDuplicate: () => () => null,
    onClose: () => { closed.n += 1; }, onChanged: async () => {}, ...props,
  })));
  view.closed = closed;
  view.$ = (id) => view.container.querySelector(`[data-testid="${id}"]`);
  view.$$ = (id) => view.all(`[data-testid="${id}"]`);
  return view;
}
// React's own onChange, called with the value set: jsdom's input event does not reach
// React's change plugin here (same as siv-entry.test.mjs).
const input = (el, value) => act(() => {
  const proto = Object.getPrototypeOf(el);
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  const key = Object.keys(el).find((k) => k.startsWith('__reactProps'));
  if (key && el[key]?.onChange) el[key].onChange({ target: { value } });
});

async function pick(view, photos) {
  picked = photos;
  view.click(view.$('photofill-pick'));
  await settle();
}
const readingDone = (view) => () => view.$$('photofill-page').every((p) => !['waiting', 'reading'].includes(p.dataset.state));

test('photos are taken or chosen and every one is read, whatever its size; a page that is not a paper is refused plainly', async () => {
  const view = mount({ target: { id: 41, received_at: '2026-12-03' } });
  await settle();
  assert.match(view.text(), /Photograph every page of this truck's papers/);
  assert.ok(view.$('photofill-take'), 'take a photo with the camera');
  assert.equal(view.$('photofill-confirm'), null, 'nothing to confirm yet');

  const [a1, a2] = sivDocs(TRUCK.sivA);
  await pick(view, [
    // The size a chat app shrinks a photo to: read like any other.
    photo('chat', sivDocs(TRUCK.sivB)[0], { w: 1080, h: 1388 }),
    photo('note', paperRead(notAPaper())),
    // Under the small-photo line: read too, and its paper says to check the figures.
    photo('tiny', a1, { w: 760, h: 1000 }),
    photo('a2', a2, { w: 1080, h: 1350 }),
  ]);
  assert.ok(view.$('photofill-progress'), 'progress while reading');
  assert.match(view.$('photofill-progress').textContent, /Reading photo \d of 4/);
  await until(readingDone(view));
  await settle();
  const states = view.$$('photofill-page').map((p) => [p.dataset.state, p.dataset.refusal]);
  assert.deepEqual(states, [['read', ''], ['refused', 'not-paper'], ['read', ''], ['read', '']]);
  assert.ok(['chat', 'tiny', 'a2'].every((n) => reads[`/data/files/photos/${n}.jpg`] !== undefined));
  const captions = view.$$('photofill-page-caption').map((c) => c.textContent);
  assert.match(captions[0], /SIV 800000102/);
  assert.match(captions[1], /This is not an SIV or a load manifest\. Take it again/);
  assert.match(captions[2], /SIV 800000101/);
  assert.doesNotMatch(view.text(), /Too small/, 'no photo is refused for its size');

  // The check-the-figures line: on the SIV with the small photo, and only there.
  const card = (no) => view.$$('review-siv').find((c) => c.dataset.deliveryNo === no);
  const note = card('800000101').querySelector('[data-testid="review-small-photo"]');
  assert.ok(note, 'the small photo’s SIV says to check its figures');
  assert.equal(note.textContent, 'The photo is small. Check the figures against the paper.');
  assert.equal(card('800000102').querySelector('[data-testid="review-small-photo"]'), null, 'a 1,080-wide photo carries no note');
  assert.equal(view.$$('review-small-photo').length, 1);
  // The camera path returns one photo the same way.
  picked = [photo('cam', paperRead(manifestPage(TRUCK.manifest)))];
  view.click(view.$('photofill-take'));
  await until(() => view.$$('photofill-page').length === 5);
  await until(readingDone(view));
  assert.equal(view.$$('photofill-page').length, 5);
  assert.match(view.text(), /Load manifest/);
  view.unmount();
});

test('the review: each SIV’s Delivery No large, a clean paper ready, the papers check on the same screen', async () => {
  const view = mount({ target: { id: 41, received_at: '2026-12-03' } });
  await settle();
  await pick(view, [
    photo('m', paperRead(manifestPage(TRUCK.manifest))),
    ...sivDocs(TRUCK.sivA).map((d, i) => photo(`a${i}`, d)),
    photo('b', sivDocs(TRUCK.sivB)[0]),
  ]);
  await until(readingDone(view));
  await settle();
  const sivs = view.$$('review-siv');
  assert.equal(sivs.length, 2);
  assert.deepEqual(view.$$('review-delivery-no').map((i) => i.value).sort(), ['800000101', '800000102']);
  assert.ok(view.$$('review-delivery-no').every((i) => /text-3xl/.test(i.className)), 'shown large');
  assert.ok(view.$('review-manifest'));
  assert.ok(view.$('photofill-check-agree'), 'the load manifest and the SIVs agree');
  assert.deepEqual(view.$$('review-paper-status').map((s) => s.textContent), ['Ready', 'Ready', 'Ready']);
  assert.match(view.$('photofill-summary').textContent, /2 SIVs and the load manifest ready · 1 product question first/);
  assert.equal(view.$('photofill-confirm').disabled, false);
  view.unmount();
});

test('each kind of mark is shown in plain words; Confirm waits until each is fixed or accepted', async () => {
  const view = mount({ target: { id: 41, received_at: '2026-12-03' } });
  await settle();
  await pick(view, [
    photo('m', paperRead(manifestPage(TRUCK.manifest))),
    // Page 2 of SIV A only: page 1 is missing.
    photo('a2', sivDocs(TRUCK.sivA)[1]),
    // SIV B with a total that does not add up and a cases value spoiled by a pen mark.
    photo('b', sivDocs({ ...TRUCK.sivB, printed: { total: 999999 } }, { spoil: { 'cases:900104': '8?' } })[0]),
    // Another truck's SIV.
    photo('o', sivDocs(TRUCK.sivOther)[0]),
    // A Delivery No not shaped like the others.
    photo('w', sivDocs({ ...TRUCK.sivB, delivery_no: '700000103', items: [TRUCK.sivB.items[1]] })[0]),
  ]);
  await until(readingDone(view));
  await settle();
  const marks = () => view.$$('review-mark').map((m) => `${m.dataset.mark}/${m.dataset.level}/${m.dataset.resolved}`);
  const text = view.text();
  assert.match(text, /Page 1 of 2 is not here\. Add a photo of it, or enter this SIV without it\. Its sums are checked once every page is here\./);
  assert.ok(!/Sub Total reads/.test(text), 'with a page missing, the paper’s own sums wait for it');
  assert.match(text, /Could not be read: cases, item 2\. Type it from the paper\./);
  assert.match(text, /Load No 5550009 differs from this truckload's number/);
  assert.match(text, /Delivery No 700000103 is not 9 digits starting with 80/);
  assert.ok(view.$('photofill-apart'), 'the SIV of another truck is shown apart');
  assert.match(view.$('photofill-apart').textContent, /Load No differs/);
  assert.ok(marks().includes('shape/warn/yes'), 'the shape warning never blocks');
  assert.equal(view.$('photofill-confirm').disabled, true);
  assert.match(view.$('photofill-summary').textContent, /things? to check before Confirm/);

  // Fix: type the spoiled cases.
  const bCard = view.$$('review-siv').find((c) => c.dataset.deliveryNo === '800000102');
  if (!bCard.querySelector('[data-testid="review-cases"]')) view.click(bCard.querySelector('[data-testid="review-siv-toggle"]'));
  const cases = bCard.querySelectorAll('[data-testid="review-cases"]')[1];
  assert.equal(cases.value, '');
  input(cases, '8');
  await settle();
  assert.ok(!/Could not be read: cases, item 2/.test(view.text()), 'the mark goes as it is typed');
  assert.match(view.text(), /The Total does not add up: printed ₱9,999\.99; worked out ₱3,500\.00/,
    'with every value in, the Total is checked — and rechecked as it is typed');

  // Accept the rest: the Total (Total differs), the missing page, keep the other truck's SIV.
  const acceptAll = async () => {
    for (;;) {
      const btn = view.$$('review-mark-accept').find((b) => !/Undo/.test(b.textContent));
      if (!btn) break;
      view.click(btn);
      await settle();
    }
  };
  await acceptAll();
  assert.ok(marks().every((m) => m.endsWith('/yes')), marks().join(' '));
  assert.equal(view.$('photofill-confirm').disabled, false);
  view.unmount();
});

test('the match question is asked on this screen before Confirm; then Confirm enters everything and the truckload is Complete', async () => {
  const view = mount({ target: { id: 41, received_at: '2026-12-03' } });
  await settle();
  await pick(view, [
    photo('m', paperRead(manifestPage(TRUCK.manifest))),
    ...sivDocs(TRUCK.sivA).map((d, i) => photo(`a${i}`, d)),
    photo('b', sivDocs(TRUCK.sivB)[0]),
  ]);
  await until(readingDone(view));
  await settle();
  // Type a BO on the water line: 2 cases went back.
  const bCard = view.$$('review-siv').find((c) => c.dataset.deliveryNo === '800000102');
  view.click(bCard.querySelector('[data-testid="review-siv-toggle"]'));
  await settle();
  input(bCard.querySelectorAll('[data-testid="review-bo"]')[1], '2');
  await settle();

  view.click(view.$('photofill-confirm'));
  await settle();
  const q = view.$('siv-match-question');
  assert.ok(q, 'the match question opens');
  assert.match(q.textContent, /Article 900104/);
  assert.equal(sent.filter((s) => s.path === '/incoming').length, 0, 'nothing is entered before it is answered');
  // Answer: pick the water product.
  const box = q.querySelector('input[role="combobox"]');
  act(() => { box.focus(); });
  input(box, 'TW-5');
  await settle();
  const option = [...q.querySelectorAll('li[role="option"] button')].find((o) => /TW-5/.test(o.textContent));
  act(() => { option.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true })); });
  await settle();
  const go = [...q.querySelectorAll('button')].find((b) => /Remember and confirm/.test(b.textContent));
  view.click(go);
  await until(() => view.$('photofill-result'));

  const posts = sent.filter((s) => s.method === 'POST');
  const order = posts.map((s) => s.path);
  assert.equal(order[0], '/incoming/manifests', 'the load manifest first');
  assert.deepEqual(order.slice(1, 3), ['/incoming', '/incoming']);
  assert.equal(order[3], '/incoming/truckloads/41/confirm');
  assert.deepEqual(posts[3].body, { accept_gaps: false });
  const b = posts.find((s) => s.path === '/incoming' && s.body.delivery_no === '800000102').body;
  assert.equal(b.truckload_id, 41);
  assert.deepEqual(b.items.map((i) => [i.product_id, i.cases, i.bo_cases, i.quantity_received, i.match_source]),
    [[3, 4, 0, 4, null], [4, 8, 2, 6, 'asked']]);
  assert.match(view.$('photofill-result').textContent, /Entered: 2 SIVs and the load manifest\./);
  assert.match(view.$('photofill-result').textContent, /Stock is up\./);
  assert.ok(view.$('photofill-result-complete'));
  // The photos are kept, tied to their papers; the session is gone.
  const kept = await listKeptPhotos();
  assert.equal(kept.length, 4);
  assert.deepEqual(kept.filter((k) => k.paper.kind === 'siv' && k.paper.number === '800000101').map((k) => k.page.n).sort(), [1, 2]);
  assert.equal((await listSessions()).length, 0);
  assert.equal((await listRecords()).length, 0);
  view.unmount();
});

test('accepting the gaps marks the truckload Complete and the result says the papers do not all agree', async () => {
  const view = mount({ target: { id: 41, received_at: '2026-12-03' } });
  await settle();
  // The load manifest and SIV A only: SIV B's lemon and water are missing against it.
  await pick(view, [photo('m', paperRead(manifestPage(TRUCK.manifest))), ...sivDocs(TRUCK.sivA).map((d, i) => photo(`a${i}`, d))]);
  await until(readingDone(view));
  await settle();
  assert.ok(!view.$('photofill-check-agree'));
  view.click(view.$('photofill-accept-gaps'));
  await settle();
  view.click(view.$('photofill-confirm'));
  await until(() => view.$('photofill-result'));
  const confirm = sent.find((x) => x.path === '/incoming/truckloads/41/confirm');
  assert.deepEqual(confirm.body, { accept_gaps: true });
  assert.match(view.$('photofill-result-complete').textContent, /Complete, as the truck really came: the papers do not all agree, and you accepted that\./);
  view.unmount();
});

test('remembered matches reach the lines a later page adds to an SIV already on screen', async () => {
  const view = mount({ target: { id: 41, received_at: '2026-12-03' } });
  await settle();
  const [p1, p2] = sivDocs(TRUCK.sivA);
  await pick(view, [photo('a2', p2)]);
  await until(readingDone(view));
  await settle();
  await pick(view, [photo('a1', p1)]);
  await until(readingDone(view));
  await settle();
  const summary = view.$('photofill-summary').textContent;
  assert.doesNotMatch(summary, /product question/, `every article on SIV A is remembered, so nothing is asked: ${summary}`);
  view.unmount();
});

test('an SIV already entered is left out of Confirm and said so', async () => {
  const view = mount({
    target: { id: 41 },
    findDuplicate: () => (key) => (key === '800000102' ? { delivery_no: '800000102' } : null),
  });
  await settle();
  await pick(view, [photo('b', sivDocs(TRUCK.sivB)[0]), photo('a', sivDocs(TRUCK.sivOther)[0])]);
  await until(readingDone(view));
  await settle();
  assert.match(view.$('photofill-left-out').textContent, /SIV 800000102 is already entered\. This one will be left out/);
  view.unmount();
});

test('leaving the screen loses nothing: the photos, what was read and what was typed come back', async () => {
  const view = mount({ target: { id: 41 } });
  await settle();
  await pick(view, [photo('b', sivDocs(TRUCK.sivB)[0])]);
  await until(readingDone(view));
  await settle();
  const card = view.$$('review-siv')[0];
  view.click(card.querySelector('[data-testid="review-siv-toggle"]'));
  await settle();
  input(card.querySelectorAll('[data-testid="review-bo"]')[0], '1');
  await settle(400); // past the save debounce
  view.unmount();

  const [held] = await listSessions();
  assert.ok(held, 'the unfinished session is kept on the device');
  assert.equal(held.pages.length, 1);
  assert.equal(held.papers[0].form.lines[0].bo_cases, '1');

  // A page left mid-read by a closed app is read again on return.
  await saveSession({ ...held, pages: [...held.pages, { ...held.pages[0], id: 'pg-again', state: 'reading', photo: photo('b2', sivDocs(TRUCK.sivA)[0]) }] });
  const again = mount({ sessionId: held.id });
  await until(() => again.$$('photofill-page').length === 2);
  await until(readingDone(again));
  await settle();
  const bo = again.$$('review-siv').find((c) => c.dataset.deliveryNo === '800000102');
  again.click(bo.querySelector('[data-testid="review-siv-toggle"]'));
  await settle();
  assert.equal(bo.querySelectorAll('[data-testid="review-bo"]')[0].value, '1');
  assert.equal(again.$$('review-siv').length, 2);
  again.unmount();
});

test('the truckload shows its photos on the device that took them, and says so plainly elsewhere', async () => {
  const DETAIL = {
    id: 41, received_at: '2026-12-03', status: 'complete', client_keys: [], history: [], voided_sivs: [],
    manifest: { id: 9, shipment_no: '5550001', delivery_date: '2026-12-03', printed_total_cases: 12, lines: [{ id: 1, article_no: '900104', cases: 12 }] },
    sivs: [{ id: 70, delivery_no: '800000102', load_no: '5550001', supplier_name: 'Coca-Cola', items: [{ id: 1, article_no: '900104', cases: 12, quantity_received: '12' }], history: [] }],
  };
  api.get = async (path) => (path === '/incoming/truckloads/41' ? DETAIL : []);
  const row = { id: 41, received_at: '2026-12-03', status: 'complete', shipment_no: '5550001', sivs: [], client_keys: [] };
  const panel = () => render(React.createElement(ToastProvider, null, React.createElement(TruckloadPanel, {
    target: row, truckloads: [row], queued: { sivs: [], manifests: [] }, findDuplicate: () => () => null,
    onClose: () => {}, onChanged: async () => {}, onPhotos: () => {},
  })));
  // Another device: no photos.
  let view = panel();
  await settle(60);
  assert.equal(view.container.querySelector('[data-testid="truckload-photos-none"]').textContent, NOT_ON_THIS_DEVICE);
  assert.match(NOT_ON_THIS_DEVICE, /kept on the device that took them/);
  assert.doesNotMatch(NOT_ON_THIS_DEVICE, /tablet|phone/i);
  assert.ok(view.container.querySelector('[data-testid="truckload-add-photo"]'), 'add papers by photo, inside the truckload');
  view.unmount();

  // This device kept them.
  const { keepPhotos } = await import('../src/offline/paperPhotos.js');
  await keepPhotos([
    { id: 'p1', photo: photo('m1'), page: { n: 1, of: 1 }, paper: { kind: 'manifest', number: '0005550001' }, truckload: { id: 41 } },
    { id: 'p2', photo: photo('s1'), page: { n: 1, of: 1 }, paper: { kind: 'siv', number: '800000102' }, truckload: { id: 41 } },
  ]);
  view = panel();
  await settle(60);
  assert.equal(view.container.querySelector('[data-testid="truckload-photos-none"]'), null);
  assert.ok(view.container.querySelector('[data-testid="manifest-photos"]'), 'the load manifest’s photo, by its Shipment Number');
  view.click(view.container.querySelector('[data-testid="truckload-siv-toggle"]'));
  await settle();
  const thumb = view.container.querySelector('[data-testid="siv-photos"] [data-testid="paper-photo-thumb"]');
  assert.ok(thumb, 'the SIV’s photo, by its Delivery No');
  view.click(thumb);
  await settle();
  const viewer = document.querySelector('[data-testid="photo-viewer"]');
  assert.ok(viewer, 'opens full screen');
  view.click(viewer.querySelector('[data-testid="photo-viewer-zoom-in"]'));
  await settle();
  assert.match(viewer.textContent, /150%/);
  view.unmount();
});

// ── Opened from inside a truckload, and throwing a set away ───────────────────

test('inside an open truckload, Add papers by photo lies on top of it, and closing it goes back to the same truckload, read again', async () => {
  const IncomingPage = (await import('../src/pages/incoming/IncomingPage.jsx')).default;
  const base = api.get;
  let detailReads = 0;
  api.get = async (path) => {
    if (path === '/incoming/truckloads/41') detailReads += 1;
    return base(path);
  };
  const view = render(React.createElement(ToastProvider, null, React.createElement(IncomingPage)));
  const $ = (id) => document.querySelector(`[data-testid="${id}"]`);
  await until(() => view.all('[data-testid="truckload-row"]').length > 0);
  view.click(view.all('[data-testid="truckload-row"]')[0]);
  await until(() => $('truckload-add-photo'));
  const readsBefore = detailReads;

  view.click($('truckload-add-photo'));
  await until(() => $('photofill-take'));
  const panel = $('truckload-panel');
  const screen = $('photofill-screen');
  assert.ok(panel, 'the truckload stays open underneath');
  // Both are z-50 in one stacking context, so the one later in the document is painted on
  // top and is what a tap reaches.
  const layer = (el) => el.className.split(/\s+/).find((c) => /^z-/.test(c));
  assert.equal(layer(screen), layer(panel), 'the same layer');
  assert.ok(panel.compareDocumentPosition(screen) & Node.DOCUMENT_POSITION_FOLLOWING, 'the photo screen comes after the truckload, so it is on top');
  assert.equal(screen.parentElement, panel.parentElement.parentElement, 'and not inside a wrapper that sets its own layer');

  view.click($('photofill-close'));
  await settle(60);
  assert.equal($('photofill-screen'), null, 'the photo screen is closed');
  assert.ok($('truckload-panel'), 'the same truckload is still open');
  assert.match($('truckload-panel').textContent, /Add papers by photo/);
  assert.ok(detailReads > readsBefore, 'and it reads its papers again, to show the ones just added');
  view.unmount();
});

test('a set with photos and no paper read can be thrown away, and that takes it off the device', async () => {
  const view = mount({ target: { id: 41 } });
  await settle();
  await pick(view, [photo('note', paperRead(notAPaper()))]);
  await until(readingDone(view));
  await settle(400);
  assert.equal(view.$('photofill-papers'), null, 'no paper was read');
  assert.equal((await listSessions()).length, 1, 'the set is kept');
  const open = view.all('button').find((b) => b.textContent === 'Throw these photos away');
  assert.ok(open, '"Throw these photos away" is offered');
  view.click(open);
  await settle();
  assert.match(view.text(), /Throw away every photo and what was read\?/);
  assert.match(view.text(), /Nothing has been entered from them\. This can't be undone\./);
  view.click(view.all('button').find((b) => b.textContent === 'Yes, throw them away'));
  await settle(400);
  assert.equal(view.closed.n, 1, 'the screen closes');
  assert.equal((await listSessions()).length, 0, 'the kept set is gone');
  assert.deepEqual(removed, ['/data/files/photos/note.jpg'], 'and so is its photo');
  view.unmount();
});

test('throwing a set away while a photo is still being read: the read finishes into nothing and the set stays gone', async () => {
  let release;
  const held = new Promise((r) => { release = r; });
  __setTextReader({
    takePhoto: async () => ({ photo: picked.shift() }),
    pickPhotos: async () => { const out = picked; picked = []; return { photos: out }; },
    read: async ({ path }) => { await held; return reads[path]; },
    removePhoto: async ({ path }) => { removed.push(path); },
  });
  const view = mount({ target: { id: 41 } });
  await settle();
  await pick(view, [photo('b1', sivDocs(TRUCK.sivB)[0]), photo('b2', sivDocs(TRUCK.sivA)[0])]);
  await until(() => view.$$('photofill-page').some((p) => p.dataset.state === 'reading'));
  assert.equal((await listSessions()).length, 1);
  view.click(view.all('button').find((b) => b.textContent === 'Throw these photos away'));
  await settle();
  view.click(view.all('button').find((b) => b.textContent === 'Yes, throw them away'));
  await settle(60);
  assert.equal(view.closed.n, 1);
  release();
  await settle(400);
  assert.equal((await listSessions()).length, 0, 'the read that finished afterwards did not keep the set again');
  assert.deepEqual([...removed].sort(), ['/data/files/photos/b1.jpg', '/data/files/photos/b2.jpg']);
  view.unmount();
  await settle(400);
  assert.equal((await listSessions()).length, 0, 'nor did leaving the screen');
});

test('removing the last photo of a kept set takes the set off the device', async () => {
  const view = mount({ target: { id: 41 } });
  await settle();
  await pick(view, [photo('note', paperRead(notAPaper()))]);
  await until(readingDone(view));
  await settle(400);
  assert.equal((await listSessions()).length, 1, 'kept once it has a photo');
  view.click(view.$('photofill-page-remove'));
  await settle(60);
  assert.equal(view.$$('photofill-page').length, 0);
  assert.equal((await listSessions()).length, 0, 'no longer kept, so no card on the Incoming list');
  view.unmount();
  await settle(400);
  assert.equal((await listSessions()).length, 0, 'and leaving the screen does not bring it back');
});

test('a set left behind with its photo file already gone opens and can be thrown away', async () => {
  // What the old screen left: the stored copy still holds the last photo taken out.
  await saveSession({
    id: 'photofill-left', created_at: '2026-12-01T00:00:00.000Z', day: '2026-12-01', target: { kind: 'new', client_key: 'tl-left' },
    pages: [{ id: 'pg-gone', state: 'refused', refusal: 'not-paper', kind: null, placed: null, photo: photo('gone') }],
    papers: [], repeats: [],
  });
  const view = mount({ sessionId: 'photofill-left' });
  await until(() => view.$$('photofill-page').length === 1);
  view.click(view.all('button').find((b) => b.textContent === 'Throw these photos away'));
  await settle();
  view.click(view.all('button').find((b) => b.textContent === 'Yes, throw them away'));
  await settle(60);
  assert.equal((await listSessions()).length, 0);
  view.unmount();
});
