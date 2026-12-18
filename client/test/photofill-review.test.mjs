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
import { SECOND_READER_OFF_KEY, STATION_KEY } from '../src/offline/keys.js';
import { __clearOutbox, listRecords } from '../src/offline/outbox.js';
import { __resetIssuance, ensureStationRegistered } from '../src/offline/station.js';
import { __clearBackOfficeCache } from '../src/offline/backOfficeCache.js';
import { markOffline, markOnline } from '../src/offline/status.js';
import { listKeptPhotos, listSessions, saveSession } from '../src/offline/paperPhotos.js';
import { __setTextReader } from '../src/pages/incoming/photo/textReader.js';
import { TRUCK, manifestPage, notAPaper, paperRead, sivPages } from './fixtures/syntheticPapers.mjs';
import { manilaDay } from '../src/utils/sivArchive.js';

const PhotoFillScreen = (await import('../src/pages/incoming/photo/PhotoFillScreen.jsx')).default;
const { ResultView } = await import('../src/pages/incoming/photo/PhotoFillScreen.jsx');
const { NOT_ON_THIS_DEVICE, NO_PHOTOS } = await import('../src/pages/incoming/photo/PaperPhotos.jsx');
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
  // The server's second reader is off here: every paper stands on the device's own reading,
  // exactly as before there was one (photofill-second-reader.test.mjs covers it on).
  await nativeStore.setJson(SECOND_READER_OFF_KEY, true);
  api.post = async () => ({ registered_at: '2026-12-01T00:00:00.000Z' });
  await ensureStationRegistered();

  let nextId = 500;
  api.get = async (path) => {
    if (path === '/products') return PRODUCTS;
    if (path === '/incoming/article-matches') return MATCHES;
    if (path === '/incoming/truckloads') return [{ id: 41, received_at: '2026-12-02', status: 'incomplete', client_keys: [], siv_count: 1, sivs: [{ id: 69, delivery_no: '800000100', load_no: '5550001' }] }];
    if (path === '/incoming/truckloads/41') return { id: 41, received_at: '2026-12-02', status: 'incomplete', manifest: null, sivs: [], voided_sivs: [], history: [], client_keys: [] };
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
  markOnline();
  Object.assign(api, saved);
  __setTextReader(null);
  localStorage.clear();
});

function mount(props = {}) {
  const truckloads = props.truckloads || [{ id: 41, received_at: '2026-12-02', status: 'incomplete', sivs: [], client_keys: [] }];
  const closed = { n: 0 };
  const view = render(React.createElement(ToastProvider, null, React.createElement(PhotoFillScreen, {
    findDuplicate: () => () => null, ...props, truckloads,
    onClose: () => { closed.n += 1; }, onChanged: async () => {},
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

// Under Returns: one Full row for an item of the SIV, its cases, BO or Cancelled.
async function addFull(view, card, { item, cases, cancelled = false }) {
  view.click(card.querySelector('[data-testid="returns-full-add"]'));
  await settle();
  const rows = card.querySelectorAll('[data-testid="returns-full-row"]');
  const row = rows[rows.length - 1];
  const select = row.querySelector('[data-testid="returns-full-item"]');
  const option = [...select.options].find((o) => o.textContent.includes(item));
  input(select, option.value);
  await settle();
  input(row.querySelector('[data-testid="returns-full-cases"]'), String(cases));
  if (cancelled) view.click(row.querySelector('[data-testid="returns-full-cancelled"]'));
  await settle();
  return row;
}
const openCard = async (view, card) => {
  if (!card.querySelector('[data-testid="review-cases"]')) view.click(card.querySelector('[data-testid="review-siv-toggle"]'));
  await settle();
};

test('photos are taken or chosen and every one is read, whatever its size; a page that is not a paper is refused plainly', async () => {
  const view = mount({ target: { id: 41, received_at: '2026-12-02' } });
  await settle();
  assert.doesNotMatch(view.text(), /Photograph every page|Hold the device close/, 'no explaining text');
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
  assert.match(view.$$('photofill-page-caption')[4].textContent, /Load manifest — set aside/);
  assert.match(view.$('photofill-set-aside').textContent, /Load manifest set aside — not entered\./);
  view.unmount();
});

test('the review: each SIV’s Delivery No large, a clean paper ready, the load manifest set aside in one line', async () => {
  const view = mount({ target: { id: 41, received_at: '2026-12-02' } });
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
  assert.equal(view.$('review-manifest'), null, 'no load manifest card');
  assert.equal(view.$('photofill-check'), null, 'no “Are all the papers in?”');
  assert.equal(view.$$('photofill-set-aside').length, 1);
  assert.deepEqual(view.$$('review-paper-status').map((s) => s.textContent), ['Clean', 'Clean']);
  assert.equal(view.$$('review-mark').length, 0, 'a clean read raises nothing');
  assert.match(view.$('photofill-summary').textContent, /^2 SIVs clean · 1 product question first$/);
  assert.equal(view.$('photofill-confirm').disabled, false);
  // Closed, a card shows no box; opened, no box for what nothing uses.
  for (const id of ['review-order-no', 'review-invoice-date', 'review-supplier', 'review-notes', 'review-bo', 'review-cancelled', 'review-cancel-reason', 'review-empties']) {
    assert.equal(view.$(id), null, id);
  }
  view.click(sivs[0].querySelector('[data-testid="review-siv-toggle"]'));
  await settle();
  for (const id of ['review-order-no', 'review-invoice-date', 'review-supplier', 'review-notes', 'review-bo', 'review-cancelled', 'review-cancel-reason']) {
    assert.equal(sivs[0].querySelector(`[data-testid="${id}"]`), null, `${id} when open`);
  }
  // Opened, the paper reads in its own order, its sums worked out as labels: each item's
  // Amount, the EMPTIES block, the Transaction summary — and a clean read differs nowhere.
  const order = [...sivs[0].querySelectorAll('[data-tone]')].map((el) => el.dataset.testid);
  assert.deepEqual(order, ['review-section-header', 'review-section-items', 'review-section-empties', 'review-section-summary', 'review-returns', 'review-amount']);
  assert.ok(sivs[0].querySelector('[data-testid="review-line-amount"]').tagName === 'P', 'an item\'s Amount is a label');
  assert.ok(sivs[0].querySelector('[data-testid="review-summary-products"]'));
  assert.equal(sivs[0].querySelectorAll('[data-testid$="-paper"]').length, 0, 'a clean read: no "Paper:" anywhere');
  assert.ok(sivs[0].querySelector('[data-testid="review-description"]').tagName !== 'INPUT', 'the description is plain text');
  view.unmount();
});

test('an SIV photographed twice is counted once, and the screen says so', async () => {
  const view = mount({ target: { id: 41, received_at: '2026-12-02' } });
  await settle();
  assert.equal(view.$('photofill-repeats'), null, 'nothing to say before a repeat');
  const b = sivDocs(TRUCK.sivB)[0];
  await pick(view, [photo('b1', b), photo('b2', b)]);
  await until(readingDone(view));
  await settle();
  assert.equal(view.$$('review-siv').length, 1, 'counted once');
  assert.match(view.$('photofill-repeats').textContent,
    /^SIV 800000102(, page \d+,)? was chosen twice\. It is counted once\.$/);
  view.unmount();
});

test('each kind of mark is shown in plain words; a marked SIV waits until it is fixed or accepted, the clean ones do not', async () => {
  const view = mount({ target: { id: 41, received_at: '2026-12-02' } });
  await settle();
  await pick(view, [
    photo('m', paperRead(manifestPage(TRUCK.manifest))),
    // Page 2 of SIV A only: page 1 is missing.
    photo('a2', sivDocs(TRUCK.sivA)[1]),
    // SIV B with a total that does not add up and a cases value spoiled by a pen mark.
    photo('b', sivDocs({ ...TRUCK.sivB, printed: { total: 999999 } }, { spoil: { 'cases:900104': '8?' } })[0]),
    // Another truck's SIV: it goes to its own truckload, with no mark.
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
  assert.doesNotMatch(text, /Load No differs|another truck/);
  assert.match(text, /Delivery No 700000103 is not 9 digits starting with 80/);
  assert.equal(view.$('photofill-apart'), null);
  assert.equal(view.$('review-move'), null, 'no “Move to another truckload”');
  assert.ok(marks().includes('shape/warn/yes'), 'the shape warning never blocks');
  // The other truck's SIV and the oddly numbered one are clean: Confirm is on for them.
  assert.equal(view.$('photofill-confirm').disabled, false);
  assert.match(view.$('photofill-summary').textContent, /^2 SIVs clean · 2 not yet/);
  const status = (no) => view.$$('review-siv').find((c) => c.dataset.deliveryNo === no)
    .querySelector('[data-testid="review-paper-status"]').textContent;
  assert.equal(status('800000199'), 'Clean');
  assert.match(status('800000102'), /to check/);

  // Fix: type the spoiled cases.
  const bCard = view.$$('review-siv').find((c) => c.dataset.deliveryNo === '800000102');
  await openCard(view, bCard);
  const cases = bCard.querySelectorAll('[data-testid="review-cases"]')[1];
  assert.equal(cases.value, '');
  input(cases, '8');
  await settle();
  assert.ok(!/Could not be read: cases, item 2/.test(view.text()), 'the mark goes as it is typed');
  assert.match(view.text(), /The Total does not add up: printed ₱9,999\.99; worked out ₱3,500\.00/,
    'with every value in, the Total is checked — and rechecked as it is typed');
  assert.ok(bCard.querySelector('[data-testid="review-line-amount"]'), 'the Total does not add up: the extra sums show');

  // Accept the rest: the Total (Total differs), the missing page.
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
  // The other truck's SIV starts a truckload of its own: its day is never asked.
  assert.equal(view.$('photofill-day-mark'), null);
  assert.match(view.$('photofill-summary').textContent, /^4 SIVs clean/);
  assert.equal(view.$('photofill-confirm').disabled, false);
  view.unmount();
});

test('the match question is asked on this screen before Confirm; then Confirm enters every SIV, and what went back with it', async () => {
  const view = mount({ target: { id: 41, received_at: '2026-12-02' } });
  await settle();
  await pick(view, [
    photo('m', paperRead(manifestPage(TRUCK.manifest))),
    ...sivDocs(TRUCK.sivA).map((d, i) => photo(`a${i}`, d)),
    photo('b', sivDocs(TRUCK.sivB)[0]),
  ]);
  await until(readingDone(view));
  await settle();
  // Under Returns: 2 cases of water back as BO, 1 of lemon Cancelled.
  const bCard = view.$$('review-siv').find((c) => c.dataset.deliveryNo === '800000102');
  await openCard(view, bCard);
  await addFull(view, bCard, { item: '900104', cases: 2 });
  await addFull(view, bCard, { item: '900103', cases: 1, cancelled: true });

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

  // The set itself goes to "To enter" too (offline/photoSets.js), held by this device.
  const posts = sent.filter((s) => s.method === 'POST' && !s.path.startsWith('/incoming/photo-sets'));
  assert.deepEqual(posts.map((s) => s.path), ['/incoming', '/incoming'], 'two SIVs; no load manifest, no confirming of papers');
  const b = posts.find((s) => s.body.delivery_no === '800000102').body;
  assert.equal(b.truckload_id, 41);
  assert.equal(b.supplier_name, 'Coca-Cola');
  assert.deepEqual(b.items.map((i) => [i.product_id, i.cases, i.bo_cases, i.cancelled_cases, i.cancel_reason ?? null, i.quantity_received, i.match_source]),
    [[3, 4, 0, 1, null, 3, null], [4, 8, 2, 0, null, 6, 'asked']]);
  assert.match(view.$('photofill-result').textContent, /Entered: 2 SIVs\./);
  assert.match(view.$('photofill-result').textContent, /Stock not changed\./, 'the truck came Dec 2, 2026, before the start');
  assert.equal(view.$('photofill-result-complete'), null);
  // The photos are kept, tied to their papers — the set-aside load manifest’s too; the session is gone.
  const kept = await listKeptPhotos();
  assert.equal(kept.length, 4);
  assert.deepEqual(kept.filter((k) => k.paper.kind === 'siv' && k.paper.number === '800000101').map((k) => k.page.n).sort(), [1, 2]);
  assert.deepEqual(kept.filter((k) => k.paper.kind === 'manifest').map((k) => k.truckload.id), [41]);
  assert.equal((await listSessions()).length, 0);
  assert.equal((await listRecords()).length, 0);
  view.unmount();
});

test('one photo set with two Load Nos goes to two truckloads, and the result says where each went', async () => {
  // From the list: nothing on it has either Load No, so each starts a truckload dated the
  // day before its SIVs' printed date, with nothing asked.
  const view = mount({ truckloads: [] });
  await settle();
  assert.equal(view.$('photofill-target'), null, 'no day for the whole set');
  assert.equal(view.$('photofill-change-day'), null);
  await pick(view, [photo('b', sivDocs(TRUCK.sivB)[0]), photo('o', sivDocs({ ...TRUCK.sivOther, items: [TRUCK.sivB.items[1]] })[0])]);
  await until(readingDone(view));
  await settle();
  assert.equal(view.$('photofill-day-mark'), null, 'nothing asked');
  view.click(view.$('photofill-confirm'));
  await settle();
  const q = view.$('siv-match-question');
  if (q) {
    const box = q.querySelector('input[role="combobox"]');
    act(() => { box.focus(); });
    input(box, 'TW-5');
    await settle();
    const option = [...q.querySelectorAll('li[role="option"] button')].find((o) => /TW-5/.test(o.textContent));
    act(() => { option.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true })); });
    await settle();
    view.click([...q.querySelectorAll('button')].find((b) => /Remember and confirm/.test(b.textContent)));
  }
  await until(() => view.$('photofill-result'));
  const where = view.$$('photofill-result-truckload').map((li) => li.textContent);
  assert.equal(where.length, 2);
  assert.match(where[0], /SIV 800000102 → a new truckload, Load No 5550001, came .*2, 2026/);
  assert.match(where[1], /SIV 800000199 → a new truckload, Load No 5550009, came .*2, 2026/);
  const posts = sent.filter((s) => s.path === '/incoming');
  assert.equal(posts.length, 2);
  assert.notEqual(posts[0].body.truckload_key, posts[1].body.truckload_key, 'two truckloads');
  assert.deepEqual(posts.map((p) => p.body.truckload_number).sort(), ['5550001', '5550009']);
  assert.deepEqual(posts.map((p) => [p.body.received_at, p.body.day_source]),
    [['2026-12-02', 'guess'], ['2026-12-02', 'guess']], 'each a first guess the AR may replace');
  view.unmount();
});

// A dump: several trucks' papers photographed in one go, after the fact. Every number is invented.
const W1 = { ...TRUCK.sivA, delivery_no: '800000301', load_no: '5550031', date: '12/08/2026', pages: 1, items: [TRUCK.sivB.items[0]] };
const W2 = { ...TRUCK.sivB, delivery_no: '800000302', load_no: '5550031', date: '12/08/2026' };
const W3 = { ...TRUCK.sivB, delivery_no: '800000303', load_no: '5550032', date: '12/10/2026' };
const W4 = { ...TRUCK.sivB, delivery_no: '800000304', load_no: '5550033', date: '12/11/2026' };
const dumpDocs = () => [W1, W2, W3, W4].map((spec) => sivDocs(spec)[0]);

async function answerMatches(view) {
  const q = view.$('siv-match-question');
  if (!q) return;
  const box = q.querySelector('input[role="combobox"]');
  act(() => { box.focus(); });
  input(box, 'TW-5');
  await settle();
  const option = [...q.querySelectorAll('li[role="option"] button')].find((o) => /TW-5/.test(o.textContent));
  act(() => { option.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true })); });
  await settle();
  view.click([...q.querySelectorAll('button')].find((b) => /Remember and confirm/.test(b.textContent)));
}

test('a dump of several trucks asks no day: each is dated by its own SIVs, and the result says so', async () => {
  const view = mount({ truckloads: [] });
  await settle();
  await pick(view, dumpDocs().map((d, i) => photo(`w${i}`, d)));
  await until(readingDone(view));
  await settle();
  assert.equal(view.$$('review-siv').length, 4);
  assert.equal(view.$('photofill-day-mark'), null, 'no truck is asked its day');
  assert.match(view.$('photofill-summary').textContent, /^4 SIVs clean/);
  view.click(view.$('photofill-confirm'));
  await settle();
  await answerMatches(view);
  await until(() => view.$('photofill-result'));
  const where = view.$$('photofill-result-truckload').map((li) => li.textContent);
  assert.equal(where.length, 3, 'three trucks');
  assert.match(where[0], /SIV 800000301, 800000302 → a new truckload, Load No 5550031, came .*7, 2026/);
  assert.match(where[1], /Load No 5550032, came .*9, 2026/);
  assert.match(where[2], /Load No 5550033, came .*10, 2026/);
  view.unmount();
});

test('a truck nobody could date is marked alone; Confirm enters the clean ones and leaves it; its day picked, Confirm enters it', async () => {
  const view = mount({ truckloads: [] });
  await settle();
  // W3's date did not read on either reader: the second reader is off here, so the device's is the only reading.
  const docs = dumpDocs();
  docs[2] = sivDocs({ ...W3, date: '' })[0];
  await pick(view, docs.map((d, i) => photo(`w${i}`, d)));
  await until(readingDone(view));
  await settle();
  const marked = view.$$('photofill-day-mark');
  assert.equal(marked.length, 1, 'that truck alone');
  assert.equal(marked[0].dataset.reason, 'unread');
  assert.match(marked[0].textContent, /^Load No 5550032: the date on the SIV could not be read\. When did the truck come\?/);
  const status = (no) => view.$$('review-siv').find((c) => c.dataset.deliveryNo === no)
    .querySelector('[data-testid="review-paper-status"]').textContent;
  assert.equal(status('800000303'), 'Day to pick');
  assert.equal(status('800000304'), 'Clean');
  assert.match(view.$('photofill-summary').textContent, /^3 SIVs clean · 1 not yet/);
  assert.equal(view.$('photofill-confirm').disabled, false);

  // The first Confirm: the three clean SIVs, the marked one stays on screen.
  view.click(view.$('photofill-confirm'));
  await settle();
  await answerMatches(view);
  await until(() => view.$('photofill-entered-some'));
  assert.equal(view.$('photofill-result'), null, 'the set is not done');
  assert.match(view.$('photofill-entered-some').textContent, /^Entered: 3 SIVs\. 1 SIV still to enter\./);
  assert.deepEqual(sent.filter((s) => s.path === '/incoming').map((s) => s.body.delivery_no).sort(),
    ['800000301', '800000302', '800000304']);
  assert.equal(view.$$('photofill-day-mark').length, 1, 'still marked');
  assert.equal(view.$('photofill-confirm').disabled, true, 'nothing clean is left');
  assert.equal(view.$('photofill-entered').querySelectorAll('[data-testid="review-siv"]').length, 3, 'the entered ones, under it');
  assert.equal((await listSessions()).length, 1, 'the set is kept until nothing remains');

  // Its day picked: clean, and the same Confirm enters it.
  view.click(view.$('photofill-day-pick'));
  await settle();
  input(document.querySelector('[data-testid="truckload-day"] input[type="date"]'), '2026-12-09');
  view.click(document.querySelector('[data-testid="truckload-day-save"]'));
  await settle();
  assert.equal(view.$('photofill-day-mark'), null);
  assert.equal(status('800000303'), 'Clean');
  view.click(view.$('photofill-confirm'));
  await until(() => view.$('photofill-result'));
  const posts = sent.filter((s) => s.path === '/incoming');
  assert.equal(posts.length, 4, 'each SIV entered once');
  const w3 = posts.find((s) => s.body.delivery_no === '800000303').body;
  assert.deepEqual([w3.received_at, w3.day_source], ['2026-12-09', 'person']);
  assert.match(view.$('photofill-result').textContent, /Entered: 4 SIVs\./, 'the whole set, whichever Confirm entered it');
  assert.equal((await listSessions()).length, 0, 'done when nothing remains');
  view.unmount();
});

test('with no connection, Confirm enters the clean SIVs on the device; the one entered later joins the same truckload', async () => {
  // What the real client does on a network failure: the device is marked offline.
  api.request = async () => { markOffline(); throw new TypeError('Failed to fetch'); };
  const view = mount({ truckloads: [] });
  await settle();
  const docs = dumpDocs();
  docs[1] = sivDocs({ ...W2, printed: { total: 999999 } })[0];
  await pick(view, docs.map((d, i) => photo(`w${i}`, d)));
  await until(readingDone(view));
  await settle();
  assert.match(view.$('photofill-summary').textContent, /^3 SIVs clean · 1 not yet/);
  view.click(view.$('photofill-confirm'));
  await settle();
  await answerMatches(view);
  await until(() => view.$('photofill-entered-some'), 300);
  assert.match(view.$('photofill-entered-some').textContent, /^Entered: 3 SIVs\. 1 SIV still to enter\.Saved on this device\./);
  let records = (await listRecords()).filter((r) => r.endpoint === '/incoming');
  assert.deepEqual(records.map((r) => r.payload.delivery_no).sort(), ['800000301', '800000303', '800000304']);

  // The marked one accepted, the same Confirm enters it, into W1's truckload.
  const card = view.$$('review-siv').find((c) => c.dataset.deliveryNo === '800000302');
  view.click(card.querySelector('[data-testid="review-mark-accept"]'));
  await settle();
  assert.equal(view.$('photofill-confirm').disabled, false);
  view.click(view.$('photofill-confirm'));
  await until(() => view.$('photofill-result'), 300);
  records = (await listRecords()).filter((r) => r.endpoint === '/incoming');
  assert.equal(records.length, 4, 'each SIV once');
  const key = (no) => records.find((r) => r.payload.delivery_no === no).payload.truckload_key;
  assert.equal(key('800000302'), key('800000301'), 'one truck, one truckload, whichever tap');
  assert.notEqual(key('800000303'), key('800000301'));
  assert.ok(records.every((r) => r.payload.day_source === 'guess'));
  assert.match(view.$('photofill-result').textContent, /Saved on this device/);
  view.unmount();
});

test('remembered matches reach the lines a later page adds to an SIV already on screen', async () => {
  const view = mount({ target: { id: 41, received_at: '2026-12-02' } });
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
  assert.match(view.$('photofill-left-out').textContent, /Already entered \(SIV 800000102\)\. Left out, so it is not entered twice/);
  view.unmount();
});

test('leaving the screen loses nothing: the photos, what was read and what was typed come back', async () => {
  const view = mount({ target: { id: 41 } });
  await settle();
  await pick(view, [photo('b', sivDocs(TRUCK.sivB)[0])]);
  await until(readingDone(view));
  await settle();
  const card = view.$$('review-siv')[0];
  await openCard(view, card);
  await addFull(view, card, { item: '900103', cases: 1 });
  await settle(400); // past the save debounce
  view.unmount();

  const [held] = await listSessions();
  assert.ok(held, 'the unfinished session is kept on the device');
  assert.equal(held.pages.length, 1);
  assert.equal(held.papers[0].form.full_rows[0].cases, '1');

  // A page left mid-read by a closed app is read again on return.
  await saveSession({ ...held, pages: [...held.pages, { ...held.pages[0], id: 'pg-again', state: 'reading', photo: photo('b2', sivDocs(TRUCK.sivA)[0]) }] });
  const again = mount({ sessionId: held.id });
  await until(() => again.$$('photofill-page').length === 2);
  await until(readingDone(again));
  await settle();
  const bo = again.$$('review-siv').find((c) => c.dataset.deliveryNo === '800000102');
  await openCard(again, bo);
  assert.equal(bo.querySelector('[data-testid="returns-full-cases"]').value, '1');
  assert.equal(again.$$('review-siv').length, 2);
  again.unmount();
});

test('the truckload shows its photos on the device that took them, and says so plainly elsewhere', async () => {
  const DETAIL = {
    id: 41, received_at: '2026-12-02', status: 'complete', client_keys: [], history: [], voided_sivs: [],
    manifest: { id: 9, shipment_no: '5550001', delivery_date: '2026-12-03', printed_total_cases: 12, lines: [{ id: 1, article_no: '900104', cases: 12 }] },
    sivs: [{ id: 70, delivery_no: '800000102', load_no: '5550001', supplier_name: 'Coca-Cola', items: [{ id: 1, article_no: '900104', cases: 12, quantity_received: '12' }], history: [] }],
  };
  api.get = async (path) => (path === '/incoming/truckloads/41' ? DETAIL : []);
  const row = { id: 41, received_at: '2026-12-02', status: 'complete', shipment_no: '5550001', sivs: [], client_keys: [] };
  const panel = () => render(React.createElement(ToastProvider, null, React.createElement(TruckloadPanel, {
    target: row, truckloads: [row], queued: { sivs: [], manifests: [] }, findDuplicate: () => () => null,
    onClose: () => {}, onChanged: async () => {}, onPhotos: () => {},
  })));
  // Another device, and the server kept none either.
  let view = panel();
  await settle(60);
  assert.equal(view.container.querySelector('[data-testid="truckload-photos-none"]').textContent, NO_PHOTOS);
  assert.match(NOT_ON_THIS_DEVICE, /on this device/, 'what it says with no connection to ask the server');
  assert.doesNotMatch(NO_PHOTOS, /tablet|phone/i);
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
  const strip = view.container.querySelector('[data-testid="truckload-photo-strip"]');
  assert.ok(strip, 'the photos kept with this truckload');
  assert.ok([...strip.querySelectorAll('[data-testid="paper-photo-thumb"]')].some((b) => /Load manifest/.test(b.getAttribute('aria-label'))),
    'the set-aside load manifest’s photo stays with the truckload');
  assert.equal(view.container.querySelector('[data-testid="manifest-photos"]'), null, 'no load manifest section');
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
    if (path === '/incoming/sivs') {
      return [{ id: 69, delivery_no: '800000100', load_no: '5550001', truckload_id: 41, truck_day: '2026-12-02', amount: 100000, missing: [] }];
    }
    return base(path);
  };
  const view = render(React.createElement(ToastProvider, null, React.createElement(IncomingPage)));
  const $ = (id) => document.querySelector(`[data-testid="${id}"]`);
  await until(() => view.all('[data-testid="siv-list-row"]').length > 0);
  view.click(view.all('[data-testid="siv-list-row"]')[0]);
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
  // Dated today: a fixed date ages past the 14 days a photo is kept (ADR 0023) and the
  // set is thrown away before it can be opened.
  const now = new Date();
  await saveSession({
    id: 'photofill-left', created_at: now.toISOString(), day: manilaDay(now), target: { kind: 'new', client_key: 'tl-left' },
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

test('the result says "Stock not changed." when every SIV entered came before 12am Dec 7, 2026 (ADR 0028)', () => {
  const entered = (no, day) => ({ id: `p-${no}`, kind: 'siv', form: { delivery_no: no }, entered: { dest: { key: `d-${day}`, kind: 'new', number: '9001', day } } });
  const shown = (papers, waiting = false) => {
    const view = render(React.createElement(ResultView, {
      result: { entered: papers, where: [], refused: [], waiting, done: true, matchedAr: null },
      onClose: () => {}, onBack: () => {},
    }));
    const text = view.container.querySelector('[data-testid="photofill-result"]').textContent;
    view.unmount();
    return text;
  };
  const before = shown([entered('800000201', '2026-11-27'), entered('800000202', '2026-12-06')]);
  assert.match(before, /Stock not changed\./);
  assert.doesNotMatch(before, /Stock is up/);
  assert.doesNotMatch(shown([entered('800000201', '2026-11-27')], true), /stock will go up/);
  assert.match(shown([entered('800000201', '2026-11-27'), entered('800000203', '2026-12-07')]), /Stock is up\./);
  assert.match(shown([entered('800000203', '2026-12-07')], true), /stock will go up on every device/);
});

test('Answer on an SIV that is not ready to Confirm opens the question for its new article, and the answer pairs the line', async () => {
  // SIV B's printed Total does not add up, so it is not clean and Confirm stays greyed out;
  // its water article (900104) is one nobody has matched yet.
  const view = mount({ target: { id: 41, received_at: '2026-12-02' } });
  await settle();
  await pick(view, [photo('b', sivDocs({ ...TRUCK.sivB, printed: { total: 999999 } })[0])]);
  await until(readingDone(view));
  await settle();
  assert.equal(view.$('photofill-confirm').disabled, true, 'not ready to Confirm');
  const card = view.$$('review-siv')[0];
  await openCard(view, card);
  const answer = card.querySelector('[data-testid="review-answer-match"]');
  assert.ok(answer, 'the new article offers Answer');
  view.click(answer);
  await settle();
  const q = view.$('siv-match-question');
  assert.ok(q, 'Answer opens the question');
  assert.match(q.textContent, /Article 900104/);
  const box = q.querySelector('input[role="combobox"]');
  act(() => { box.focus(); });
  input(box, 'TW-5');
  await settle();
  const option = [...q.querySelectorAll('li[role="option"] button')].find((o) => /TW-5/.test(o.textContent));
  act(() => { option.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true })); });
  await settle();
  view.click([...q.querySelectorAll('button')].find((b) => /^Remember$/.test(b.textContent.trim())));
  await settle();
  assert.equal(view.$('siv-match-question'), null);
  const after = view.$$('review-siv')[0];
  assert.match(after.textContent, /Our product: TW-5 · Test Water 500ml/);
  assert.equal(after.querySelector('[data-testid="review-answer-match"]'), null);
  assert.equal(sent.filter((s) => s.path === '/incoming').length, 0, 'nothing is entered');
  view.unmount();
});
