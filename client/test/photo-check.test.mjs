// Papers by photo — what was picked, checked while the papers are still at hand: one
// summary at the top of the photo screen, as soon as the tablet has read the chosen
// photos. A page missing (with the button that adds it), a photo that is not a paper, a
// photo that read poorly, an SIV already entered, a page chosen twice, and one line for
// the rest. The reader is a stand-in returning synthetic reads (fixtures/syntheticPapers);
// every number is invented.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { __resetMemoryBackend, nativeStore } from '../src/offline/nativeStore.js';
import { SECOND_READER_OFF_KEY, STATION_KEY } from '../src/offline/keys.js';
import { __clearOutbox } from '../src/offline/outbox.js';
import { __resetIssuance, ensureStationRegistered } from '../src/offline/station.js';
import { __clearBackOfficeCache } from '../src/offline/backOfficeCache.js';
import { markOnline } from '../src/offline/status.js';
import { __setTextReader } from '../src/pages/incoming/photo/textReader.js';
import { newSession, placePage, rebuild, reviewState } from '../src/pages/incoming/photo/photoSession.js';
import {
  LAYOUT_LABELS_MIN, allWell, checkWords, chosenCheck, pageValuesAllRead, poorPhoto, readQuality,
} from '../src/pages/incoming/photo/photoCheck.js';
import { TRUCK, manifestPage, notAPaper, paperRead, sivPages } from './fixtures/syntheticPapers.mjs';

const PhotoFillScreen = (await import('../src/pages/incoming/photo/PhotoFillScreen.jsx')).default;

const sivDocs = (spec, opts) => sivPages(spec).map((p) => paperRead(p, opts));
const clone = (o) => JSON.parse(JSON.stringify(o));

/**
 * The same read as if the photo had been taken with less of the page in it: `cut` px gone
 * from each side of the photo as it was taken. A line wholly outside is not read; a line
 * the edge runs through keeps the part inside, its text cut short the same way.
 */
function crop(doc, { left = 0, top = 0, right = 0, bottom = 0 }) {
  const w = doc.w - left - right;
  const h = doc.h - top - bottom;
  const clip = (item) => {
    const [l, t, r, b] = item.box;
    const box = [Math.max(0, l - left), Math.max(0, t - top), Math.min(w, r - left), Math.min(h, b - top)];
    if (box[2] <= box[0] || box[3] <= box[1]) return null;
    // The share of the text left along the way it runs (its longer side), and across it:
    // letters cut through the middle are read as nothing a person would recognise.
    const wide = (r - l) >= (b - t);
    const along = wide ? (box[2] - box[0]) / (r - l) : (box[3] - box[1]) / (b - t);
    const across = wide ? (box[3] - box[1]) / (b - t) : (box[2] - box[0]) / (r - l);
    const text = item.text.slice(0, Math.max(1, Math.floor(item.text.length * along)));
    return { ...item, box, text: across < 0.6 ? text.replace(/[A-Za-z0-9]/g, '~') : text };
  };
  const lines = [];
  for (const l of doc.lines) {
    const line = clip(l);
    if (!line) continue;
    const elements = (l.elements || []).map(clip).filter(Boolean);
    lines.push({ ...line, text: elements.length ? elements.map((e) => e.text).join(' ') : line.text, elements });
  }
  return { ...doc, w, h, lines };
}
/** The read with only the lines `keep` says yes to: what a blurred photo gives back. */
const only = (doc, keep) => ({ ...doc, lines: doc.lines.filter((l) => keep(l.text)) });

let n = 0;
function page(doc, over = {}) {
  n += 1;
  return { id: `pc-${n}`, source: 'pick', photo: { id: `p${n}`, path: `/photos/${n}.jpg`, w: doc?.w || 1800, h: doc?.h || 2600 }, ...placePage(doc), ...over };
}
const newSet = (pages) => ({ ...newSession(), day: '2026-12-02', pages });
const kinds = (items) => items.map((i) => i.kind);
const words = (items, kind) => items.filter((i) => i.kind === kind).map((i) => checkWords(i).text);

// ── A poor photo, from what the reader gives ──────────────────────────────────

test('a good photo of every synthetic SIV page reads the whole layout and runs off no edge, however it was turned', () => {
  for (const spec of [TRUCK.sivA, TRUCK.sivB, TRUCK.sivOther]) {
    for (const turn of [0, 90, 180, 270]) {
      for (const doc of sivDocs(spec, { turn })) {
        const q = readQuality(doc);
        assert.deepEqual(q.labels, { found: 12, of: 12 }, `${spec.delivery_no} turned ${turn}`);
        assert.deepEqual(q.cut, [], `${spec.delivery_no} turned ${turn}: no edge`);
        assert.ok(q.lines > 20 && q.chars > 300, 'how much text it found');
        assert.equal(poorPhoto(page(doc)), null);
      }
    }
  }
  // Through a pen mark, and with a camera's slip in a label: still the whole layout.
  const spoiled = sivDocs(TRUCK.sivB, { spoil: { 'cases:900104': '8?', total: null } })[0];
  assert.equal(readQuality(spoiled).labels.found, 12);
  const slipped = { ...sivDocs(TRUCK.sivB)[0] };
  slipped.lines = slipped.lines.map((l) => ({ ...l, text: l.text.replace('Delivery No', 'Delivery Wo').replace('Load No', 'Load N0') }));
  assert.equal(readQuality(slipped).labels.found, 12);
});

test('a photo the reader could hardly read is hard to read: it is an SIV, but little of the layout came back', () => {
  // A blurred photo: only a few lines were found, enough to tell an SIV.
  const doc = only(sivDocs(TRUCK.sivB)[0], (t) => /^(Delivery No|Ord\.No|Load No)|^9001|Containers/.test(t));
  const pg = page(doc);
  assert.equal(pg.kind, 'siv', 'still told as an SIV');
  assert.ok(pg.quality.labels.found < LAYOUT_LABELS_MIN, `${pg.quality.labels.found} of 12`);
  assert.equal(pageValuesAllRead(pg.placed), false);
  assert.deepEqual(poorPhoto(pg), { why: 'hard' });
  assert.equal(checkWords({ kind: 'poor', why: 'hard', photo: 2, name: 'SIV 800000102' }).text,
    'This photo is hard to read. Choose a sharper one.');
  assert.equal(checkWords({ kind: 'poor', why: 'hard', photo: 2, name: 'SIV 800000102', source: 'camera' }).text,
    'This photo is hard to read. Take a sharper one.');
});

test('a photo cut off at the top, the left or the bottom of the page is called out, whichever way it was turned', () => {
  const [doc] = sivDocs(TRUCK.sivB);
  // Through the header's third row: the Delivery No is gone, the Load No cut in half.
  let pg = page(crop(doc, { top: 300 }));
  assert.equal(pg.kind, 'siv');
  assert.deepEqual(pg.quality.cut, ['top']);
  assert.deepEqual(poorPhoto(pg), { why: 'cut', sides: ['top'] });
  // Through the article numbers.
  pg = page(crop(doc, { left: 140 }));
  assert.deepEqual(pg.quality.cut, ['left']);
  assert.equal(poorPhoto(pg)?.why, 'cut');
  // Through the TRANSACTION SUMMARY of the last page.
  const last = sivDocs(TRUCK.sivB)[0];
  const total = last.lines.find((l) => l.text === 'Total');
  pg = page(crop(last, { bottom: last.h - Math.round(total.box[1] + (total.box[3] - total.box[1]) * 0.4) }));
  assert.deepEqual(pg.quality.cut, ['bottom']);
  assert.equal(poorPhoto(pg)?.why, 'cut');
  assert.equal(checkWords({ kind: 'poor', why: 'cut', sides: ['top', 'left'], photo: 1, name: 'SIV 800000101' }).text,
    'This photo cuts off the top and the left side of the page. Choose one with the whole page.');

  // Turned a quarter (the page's top lies at the photo's right): cutting the photo's right
  // side cuts the page's top.
  const [turned] = sivDocs(TRUCK.sivB, { turn: 90 });
  pg = page(crop(turned, { right: 300 }));
  assert.deepEqual(pg.quality.cut, ['top']);
  assert.equal(poorPhoto(pg)?.why, 'cut');
});

test('figures printed past the right edge are not a bad photo, and neither is a photo whose values were all read', () => {
  // The amounts run off the photo on the right, cut short ("7,50") or gone altogether.
  for (const right of [60, 150, 320]) {
    for (const doc of [...sivDocs(TRUCK.sivA), sivDocs(TRUCK.sivB)[0]]) {
      const pg = page(crop(doc, { right }));
      assert.equal(pg.kind, 'siv');
      assert.deepEqual(pg.quality.cut, [], `${right} px off the right: not cut`);
      assert.ok(pg.quality.labels.found >= LAYOUT_LABELS_MIN);
      assert.equal(poorPhoto(pg), null, `${right} px off the right: not a bad photo`);
    }
  }
  // Turned: the page's right side lies at the photo's bottom.
  const [turned] = sivDocs(TRUCK.sivA, { turn: 90 });
  const pg = page(crop(turned, { bottom: 320 }));
  assert.deepEqual(pg.quality.cut, []);
  assert.equal(poorPhoto(pg), null);

  // Every value read: never called out, whatever the layout count says.
  const good = page(sivDocs(TRUCK.sivB)[0]);
  assert.ok(pageValuesAllRead(good.placed));
  assert.equal(poorPhoto({ ...good, quality: { ...good.quality, labels: { found: 1, of: 12 }, cut: ['top', 'left'] } }), null);
  // A page read by an older build carries no quality: never called out.
  const hard = page(only(sivDocs(TRUCK.sivB)[0], (t) => /^(Delivery No|Ord\.No|Load No)/.test(t)));
  assert.equal(poorPhoto({ ...hard, quality: undefined }), null);
  // A load manifest or a refused photo is not an SIV photo.
  assert.equal(poorPhoto(page(paperRead(manifestPage(TRUCK.manifest)))), null);
  assert.equal(poorPhoto(page(paperRead(notAPaper()))), null);
});

// ── The summary, from the screen's own state ───────────────────────────────────

const ENTERED_B = (key) => (key === '800000102'
  ? { delivery_no: '800000102', _entered: 'Dec 12, 2026', _where: 'on the truck of Dec 11, 2026' } : null);

test('the summary says each thing in plain words, most useful first, and one line for the rest', () => {
  const [a1] = sivDocs(TRUCK.sivA);
  const other = sivDocs(TRUCK.sivOther)[0];
  const s = rebuild(newSet([
    page(paperRead(manifestPage(TRUCK.manifest))),
    page(a1),                                  // page 1 of 2 — page 2 not chosen
    page(paperRead(notAPaper())),              // photo 3: not a paper
    page(sivDocs(TRUCK.sivB)[0]),              // already entered
    page(other),
    page(other),                               // the same page chosen twice
  ]));
  const st = reviewState(s, { truckloads: [], findDuplicate: ENTERED_B });
  const items = chosenCheck(s, st);
  assert.deepEqual(kinds(items), ['missing', 'unread', 'entered', 'repeat', 'ready']);
  assert.deepEqual(words(items, 'missing'), ['SIV 800000101: page 1 of 2 is here, page 2 is missing.']);
  assert.equal(checkWords(items[0]).action, 'Add page 2');
  assert.equal(items[1].photo, 3, 'which photo');
  assert.deepEqual(checkWords(items[1]), {
    title: 'Photo 3', text: 'This photo could not be read as an SIV or a load manifest.', action: 'Choose it again',
  });
  assert.deepEqual(words(items, 'entered'), ['SIV 800000102 was already entered on Dec 12, 2026. It is left out.']);
  assert.deepEqual(words(items, 'repeat'), ['SIV 800000199, page 1, was chosen twice. It is counted once.']);
  // The rest: the SIV of the other truck and the load manifest; the half SIV is above.
  assert.deepEqual(words(items, 'ready'), ['Read and ready to review: 1 more SIV and 1 load manifest.']);
  assert.equal(allWell(items), false);

  // Two pages missing, none here yet to say so, and an SIV with no Delivery No.
  assert.equal(checkWords({ kind: 'missing', name: 'An SIV with no Delivery No', have: [2], missing: [1, 3], of: 3 }).text,
    'An SIV with no Delivery No: page 2 of 3 is here, pages 1 and 3 are missing.');
  assert.equal(checkWords({ kind: 'missing', name: 'An SIV with no Delivery No', have: [2], missing: [1, 3], of: 3 }).action,
    'Add pages 1 and 3');
  // A photo taken with the camera is taken again, not chosen.
  assert.equal(checkWords({ kind: 'unread', photo: 1, source: 'camera' }).action, 'Take it again');
  assert.equal(checkWords({ kind: 'repeat', number: '800000199', n: 1, source: 'camera' }).text,
    'SIV 800000199, page 1, was photographed twice. It is counted once.');
});

test('a photo that read poorly is called out with its photo number and its SIV; a clean SIV\'s photo is not', () => {
  const blurred = only(sivDocs(TRUCK.sivB)[0], (t) => /^(Delivery No|Ord\.No|Load No|Date|Page)|^9001/.test(t));
  const s = rebuild(newSet([page(sivDocs(TRUCK.sivOther)[0]), page(blurred)]));
  const st = reviewState(s, { truckloads: [] });
  const items = chosenCheck(s, st);
  assert.deepEqual(kinds(items), ['poor', 'ready']);
  assert.equal(items[0].photo, 2);
  assert.equal(items[0].pageId, s.pages[1].id);
  assert.deepEqual(checkWords(items[0]), {
    title: 'Photo 2 · SIV 800000102', text: 'This photo is hard to read. Choose a sharper one.', action: 'Choose it again',
  });
  assert.deepEqual(words(items, 'ready'), ['Read and ready to review: 1 more SIV.']);
  // The same reading on an SIV with nothing open to check (the second reader filled it
  // in): not called out.
  const fine = { ...st, toEnter: st.toEnter.map((v) => ({ ...v, blocking: [] })) };
  assert.deepEqual(kinds(chosenCheck(s, fine)), ['ready']);
});

test('when all is well, the summary is that one line', () => {
  const s = rebuild(newSet([...sivDocs(TRUCK.sivA).map((d) => page(d)), page(sivDocs(TRUCK.sivB)[0]), page(paperRead(manifestPage(TRUCK.manifest)))]));
  const items = chosenCheck(s, reviewState(s, { truckloads: [] }));
  assert.deepEqual(kinds(items), ['ready']);
  assert.ok(allWell(items));
  assert.deepEqual(words(items, 'ready'), ['Read and ready to review: 2 SIVs and 1 load manifest.']);
  // Only SIVs; and nothing read at all.
  const one = rebuild(newSet([page(sivDocs(TRUCK.sivB)[0])]));
  assert.deepEqual(words(chosenCheck(one, reviewState(one, { truckloads: [] })), 'ready'), ['Read and ready to review: 1 SIV.']);
  const none = rebuild(newSet([page(paperRead(notAPaper()))]));
  assert.deepEqual(words(chosenCheck(none, reviewState(none, { truckloads: [] })), 'ready'), ['No SIV or load manifest was read.']);
});

test('a page "missing" stops being missing when the second reading joins it to its SIV', () => {
  // The tablet missed page 1's Delivery No ("Delivery Wo"): two half SIVs, each missing a page.
  const [p1, p2] = sivDocs(TRUCK.sivA).map((d) => page(d));
  const r1 = clone(p1.placed);
  const r2 = clone(p2.placed);
  p1.placed.header.delivery_no = null;
  let s = rebuild(newSet([p1, p2]));
  let items = chosenCheck(s, reviewState(s, { truckloads: [] }));
  assert.deepEqual(kinds(items), ['missing', 'missing', 'ready']);
  assert.deepEqual(words(items, 'missing').sort(), [
    'An SIV with no Delivery No: page 1 of 2 is here, page 2 is missing.',
    'SIV 800000101: page 2 of 2 is here, page 1 is missing.',
  ]);
  // The second reading comes in: one SIV, both pages, nothing missing.
  const done = (pg, reading, id) => ({ page_id: pg.id, page_kind: 'siv', state: 'done', reading, photo_id: id, at: `t${id}` });
  s = rebuild(s, { records: new Map([[p1.id, done(p1, r1, 1)], [p2.id, done(p2, r2, 2)]]), serverOff: false });
  items = chosenCheck(s, reviewState(s, { truckloads: [] }));
  assert.deepEqual(kinds(items), ['ready']);
  assert.deepEqual(words(items, 'ready'), ['Read and ready to review: 1 SIV.']);
});

// ── On the screen ───────────────────────────────────────────────────────────────

const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
async function until(pred, tries = 80) {
  for (let i = 0; i < tries; i += 1) {
    if (pred()) return;
    await settle(20);
  }
  throw new Error('waited too long');
}

let reads = {};
let picked = [];
let removed = [];
let saved = {};
function photo(name, doc) {
  const path = `/data/files/photos/${name}.jpg`;
  if (doc) reads[path] = doc;
  return { id: name, path, url: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=', thumbUrl: null, w: 1800, h: 2600 };
}

beforeEach(async () => {
  saved = { get: api.get, post: api.post, request: api.request };
  await __resetMemoryBackend();
  __resetIssuance();
  await __clearOutbox();
  await __clearBackOfficeCache();
  localStorage.setItem('activeProfile', 'josie@leyblestore.com');
  reads = {}; picked = []; removed = [];
  __setTextReader({
    takePhoto: async () => ({ photo: picked.shift() }),
    pickPhotos: async () => { const out = picked; picked = []; return { photos: out }; },
    read: async ({ path }) => { await new Promise((r) => setTimeout(r, 5)); return reads[path]; },
    removePhoto: async ({ path }) => { removed.push(path); },
  });
  await nativeStore.setJson(STATION_KEY, { device_key: 'test-device', station_number: 1 });
  await nativeStore.setJson(SECOND_READER_OFF_KEY, true);
  api.post = async () => ({ registered_at: '2026-12-01T00:00:00.000Z' });
  await ensureStationRegistered();
  api.get = async (path) => (path === '/products' ? [] : []);
  api.request = async (path, opts = {}) => ({ id: 900, ...(opts.body ? JSON.parse(opts.body) : {}) });
});
afterEach(() => {
  markOnline();
  Object.assign(api, saved);
  __setTextReader(null);
  localStorage.clear();
});

function mount(props = {}) {
  const view = render(React.createElement(ToastProvider, null, React.createElement(PhotoFillScreen, {
    findDuplicate: () => () => null, truckloads: [], onClose: () => {}, onChanged: async () => {}, ...props,
  })));
  view.$ = (id) => view.container.querySelector(`[data-testid="${id}"]`);
  view.$$ = (id) => view.all(`[data-testid="${id}"]`);
  return view;
}
const readingDone = (view) => () => view.$$('photofill-page').length > 0
  && view.$$('photofill-page').every((p) => !['waiting', 'reading'].includes(p.dataset.state));
async function choose(view, photos, button = 'photofill-pick') {
  picked = photos;
  view.click(view.$(button));
  await settle();
  await until(readingDone(view));
  await settle();
}
const lines = (view, kind) => view.$$(`photofill-picked-${kind}`).map((li) => li.querySelector('[data-testid="photofill-picked-text"]')?.textContent ?? li.textContent);

test('on the screen: the summary sits at the top once the photos are read, and the missing page is added from it', async () => {
  const view = mount({ findDuplicate: () => ENTERED_B });
  await settle();
  assert.equal(view.$('photofill-picked'), null, 'nothing to say before a photo');
  const [a1, a2] = sivDocs(TRUCK.sivA);
  picked = [photo('a1', a1), photo('note', paperRead(notAPaper())), photo('b', sivDocs(TRUCK.sivB)[0]), photo('m', paperRead(manifestPage(TRUCK.manifest)))];
  view.click(view.$('photofill-pick'));
  await settle();
  // Not while the tablet is still reading.
  if (view.$$('photofill-page').some((p) => ['waiting', 'reading'].includes(p.dataset.state))) {
    assert.equal(view.$('photofill-picked'), null, 'not while reading');
  }
  await until(readingDone(view));
  await settle();

  const summary = view.$('photofill-picked');
  assert.ok(summary, 'shown once read');
  assert.ok(summary.compareDocumentPosition(view.$('photofill-papers')) & Node.DOCUMENT_POSITION_FOLLOWING, 'before the cards');
  assert.ok(summary.compareDocumentPosition(view.$('photofill-photos')) & Node.DOCUMENT_POSITION_FOLLOWING, 'at the top');
  assert.deepEqual(lines(view, 'missing'), ['SIV 800000101: page 1 of 2 is here, page 2 is missing.']);
  assert.deepEqual(lines(view, 'unread'), ['This photo could not be read as an SIV or a load manifest.']);
  assert.match(view.$('photofill-picked-unread').textContent, /^Photo 2/);
  assert.ok(view.$('photofill-picked-unread').querySelector('[data-testid="photofill-picked-thumb"]'), 'a small photo to see');
  assert.deepEqual(lines(view, 'entered'), ['SIV 800000102 was already entered on Dec 12, 2026. It is left out.']);
  assert.equal(view.$('photofill-picked-ready').textContent, 'Read and ready to review: 1 load manifest.');
  // Each card keeps its own lines.
  assert.ok(view.text().includes('Page 2 of 2 is not here.'), 'the half SIV\'s card still names its page');
  // It never blocks: Confirm is as it was.
  assert.ok(view.$('photofill-confirm'));

  // The thumbnail opens the photo.
  view.click(view.$('photofill-picked-thumb'));
  await settle();
  assert.equal(view.$('photo-viewer').getAttribute('aria-label'), 'Photo 2');
  view.click(view.$('photo-viewer-close'));
  await settle();

  // "Add page 2" opens the picker; the page joins its SIV and the line goes.
  assert.equal(view.$('photofill-picked-add').textContent.trim(), 'Add page 2');
  await choose(view, [photo('a2', a2)], 'photofill-picked-add');
  assert.equal(view.$$('photofill-page').length, 5, 'added to this set');
  assert.deepEqual(lines(view, 'missing'), []);
  assert.equal(view.$('photofill-picked-ready').textContent, 'Read and ready to review: 1 SIV and 1 load manifest.');
  view.unmount();
});

test('on the screen: a photo that could not be read is chosen again or left out', async () => {
  const view = mount();
  await settle();
  await choose(view, [photo('b', sivDocs(TRUCK.sivB)[0]), photo('note', paperRead(notAPaper()))]);
  assert.equal(view.$$('photofill-picked-unread').length, 1);

  // Backing out of the picker keeps it.
  picked = [];
  view.click(view.$('photofill-picked-again'));
  await settle(60);
  assert.equal(view.$$('photofill-page').length, 2, 'nothing chosen, nothing taken away');

  // Chosen again: the new photo takes its place.
  await choose(view, [photo('other', sivDocs(TRUCK.sivOther)[0])], 'photofill-picked-again');
  assert.equal(view.$$('photofill-page').length, 2);
  assert.ok(removed.includes('/data/files/photos/note.jpg'), 'the unread one is gone');
  assert.equal(view.$('photofill-picked-unread'), null);
  assert.equal(view.$('photofill-picked-ready').textContent, 'Read and ready to review: 2 SIVs.');

  // Another one, left out.
  await choose(view, [photo('note2', paperRead(notAPaper()))]);
  assert.equal(view.$$('photofill-picked-unread').length, 1);
  view.click(view.$('photofill-picked-leave-out'));
  await settle(60);
  assert.equal(view.$$('photofill-page').length, 2);
  assert.equal(view.$('photofill-picked-unread'), null);
  view.unmount();
});

test('on the screen: a hard-to-read photo is called out; with nothing to do the summary is one line', async () => {
  const view = mount();
  await settle();
  const blurred = only(sivDocs(TRUCK.sivB)[0], (t) => /^(Delivery No|Ord\.No|Load No|Date|Page)|^9001/.test(t));
  await choose(view, [photo('blur', blurred)]);
  assert.deepEqual(lines(view, 'poor'), ['This photo is hard to read. Choose a sharper one.']);
  assert.match(view.$('photofill-picked-poor').textContent, /^Photo 1 · SIV 800000102/);

  // Chosen again, sharp: nothing left to say but the one line.
  await choose(view, [photo('sharp', sivDocs(TRUCK.sivB)[0])], 'photofill-picked-again');
  assert.equal(view.$$('photofill-page').length, 1);
  const summary = view.$('photofill-picked');
  assert.equal(summary.querySelectorAll('li').length, 0, 'no line but the one');
  assert.equal(view.$('photofill-picked-ready').textContent, 'Read and ready to review: 1 SIV.');
  view.unmount();
});

test('on the screen: a photo taken with the camera gets the same summary', async () => {
  const view = mount();
  await settle();
  await choose(view, [photo('cam', sivDocs(TRUCK.sivA)[0])], 'photofill-take');
  assert.deepEqual(lines(view, 'missing'), ['SIV 800000101: page 1 of 2 is here, page 2 is missing.']);
  await choose(view, [photo('cam2', paperRead(notAPaper()))], 'photofill-take');
  assert.equal(view.$('photofill-picked-again').textContent.trim(), 'Take it again');
  view.unmount();
});
