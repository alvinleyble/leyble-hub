// Papers by photo — a card stays where it is while a person works on it
// (photo/arStanding.js placeByStanding, PhotoFillScreen.jsx). The review sorts its SIVs by
// where they stand against the AR and gathers the ones that agree under one closed
// heading. Choosing a size in an Empties dropdown could make an SIV agree, and its card
// went into that closed group: the screen, left where it was, showed another SIV. Now a
// person's change never moves a card; the list is sorted again only when something comes
// in (a photo read, a second reading, Confirm, the screen opened again).
// No real reader, no real server, no real paper: every number and name is invented.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { __resetMemoryBackend, nativeStore } from '../src/offline/nativeStore.js';
import { STATION_KEY } from '../src/offline/keys.js';
import { __clearOutbox } from '../src/offline/outbox.js';
import { __resetIssuance, ensureStationRegistered } from '../src/offline/station.js';
import { __clearBackOfficeCache } from '../src/offline/backOfficeCache.js';
import { markOnline } from '../src/offline/status.js';
import { saveSession } from '../src/offline/paperPhotos.js';
import { __setSecondReadingIo, runSecondReadings } from '../src/offline/secondReadings.js';
import { newSession, placePage, rebuild } from '../src/pages/incoming/photo/photoSession.js';
import { placeByStanding } from '../src/pages/incoming/photo/arStanding.js';
import { TRUCK, paperRead, sivPages } from './fixtures/syntheticPapers.mjs';

const PhotoFillScreen = (await import('../src/pages/incoming/photo/PhotoFillScreen.jsx')).default;

// Every SIV here is TRUCK.sivB under its own invented Delivery No: one page, Total
// 3,500.00 on the plain rule. "ksl 10" in its RETURNS box is ten cases of a size the app
// cannot place; Testsize (100.00 a case) makes it 1,000.00 back, so the AR asks 2,500.00.
const BARE = 350000;
const WITH_BOX = BARE - 100000;
const SIZES = [{ name_key: 'testsize', name: 'Testsize', deposit_per_case: '100.00' }];
const ASK_BOX = [{ article_no: null, description: 'ksl', full: null, empties: 10, reason: null }];
const PHOTO_URL = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
const clone = (o) => JSON.parse(JSON.stringify(o));
const AR = (bills) => ({
  statement: { reading_id: 1, read_at: '2026-12-05T01:00:00Z' },
  bills: { not_entered: Object.entries(bills).map(([delivery_no, total]) => ({ delivery_no, total, only_remainder: false, maybe_remainder: false })) },
});

// 401 differs from the AR, 402 has the box row and would match with Testsize, 403 is
// not on the AR yet, 404 agrees.
const SPECS = [['800000401'], ['800000402', ASK_BOX], ['800000403'], ['800000404']];
const SPECS_AR = AR({ 800000401: BARE + 5000, 800000402: WITH_BOX, 800000404: BARE });

let n = 0;
function page(no) {
  n += 1;
  const [doc] = sivPages({ ...TRUCK.sivB, delivery_no: no }).map((p) => paperRead(p));
  return { id: `hp-${n}`, photo: { id: `p${n}`, path: `/photos/hp-${n}.jpg`, url: PHOTO_URL, w: 1800, h: 2600 }, ...placePage(doc) };
}

const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
async function until(pred, tries = 120) {
  for (let i = 0; i < tries; i += 1) {
    if (pred()) return;
    await settle(20);
  }
  throw new Error('waited too long');
}
// React's own onChange, called with the value chosen (jsdom's events do not reach it).
const choose = (el, value) => act(() => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value);
  const key = Object.keys(el).find((k) => k.startsWith('__reactProps'));
  el[key].onChange({ target: { value } });
});

let saved;
beforeEach(async () => {
  await __resetMemoryBackend();
  saved = { get: api.get, post: api.post, request: api.request };
  __resetIssuance();
  await __clearOutbox();
  await __clearBackOfficeCache();
  localStorage.setItem('activeProfile', 'josie@leyblestore.com');
  await nativeStore.setJson(STATION_KEY, { device_key: 'test-device', station_number: 1 });
  api.post = async () => ({ registered_at: '2026-12-01T00:00:00.000Z' });
  await ensureStationRegistered();
  api.get = async (path) => {
    if (path === '/products') return [3, 4].map((id) => ({ id, name: `Test item ${id}`, sku: `T-${id}`, unit: 'case', current_stock: 1, is_active: true }));
    if (path === '/incoming/article-matches') return [['900103', 3], ['900104', 4]].map(([a, id]) => ({ article_no: a, article_key: a, product_id: id }));
    if (path === '/incoming/empty-sizes') return SIZES;
    return [];
  };
  api.request = async () => ({});
});
afterEach(() => {
  markOnline();
  Object.assign(api, saved);
  __setSecondReadingIo(null);
  localStorage.clear();
});

/** The set saved on the device, its second readings in from a stand-in server. */
async function savedSet() {
  const pages = SPECS.map(([no]) => page(no));
  const readings = new Map(pages.map((pg, i) => {
    const r = clone(pg.placed);
    if (SPECS[i][1]) r.returns = SPECS[i][1];
    return [pg.id, r];
  }));
  const session = rebuild({ ...newSession(), pages });
  await saveSession(session);
  let id = 300;
  let last = null;
  const photoPage = new Map();
  __setSecondReadingIo({
    online: () => true, sessions: async () => [session],
    readBytes: async (photo) => { last = pages.find((pg) => pg.photo.path === photo.path)?.id; return new Blob(['x']); },
    request: async (path) => {
      if (path.startsWith('/incoming/photos?')) { id += 1; photoPage.set(id, last); return { id }; }
      const m = /^\/incoming\/photos\/(\d+)\/reading$/.exec(path);
      if (m) return { photo_id: Number(m[1]), reading: readings.get(photoPage.get(Number(m[1]))) };
      return {};
    },
  });
  await runSecondReadings();
  return session;
}

async function open(session, { asking = 1 } = {}) {
  const view = render(React.createElement(ToastProvider, null, React.createElement(PhotoFillScreen, {
    sessionId: session.id, truckloads: [], findDuplicate: () => () => null, arCheck: SPECS_AR,
    onClose: () => {}, onChanged: async () => {},
  })));
  view.$ = (tid, root = view.container) => root.querySelector(`[data-testid="${tid}"]`);
  view.$$ = (tid, root = view.container) => [...root.querySelectorAll(`[data-testid="${tid}"]`)];
  // The cards of the list, in order (not the ones opened inside the "Match the AR" group).
  view.list = () => view.$$('review-siv', view.$('photofill-papers')).map((c) => c.dataset.deliveryNo);
  view.agreedRows = () => view.$$('photofill-agreed-row').map((r) => r.dataset.deliveryNo);
  view.card = (no) => view.$$('review-siv').find((c) => c.dataset.deliveryNo === no);
  await until(() => view.$$('suggested-returns-size').length === asking && view.$('photofill-agreed') && !view.$('review-second-waiting'));
  await settle(60);
  return view;
}

test('opened: sorted by standing, the one that agrees under its heading', async () => {
  const view = await open(await savedSet());
  assert.deepEqual(view.list(), ['800000401', '800000402', '800000403']);
  assert.deepEqual(view.agreedRows(), ['800000404']);
  view.unmount();
});

test('"Which size is it?": the card stays where it was, the size filled in, though the SIV now matches the AR', async () => {
  const session = await savedSet();
  const view = await open(session);
  choose(view.$('suggested-returns-size', view.card('800000402')), 'testsize');
  await settle(120);
  // Before: the card left the list for the closed "Match the AR" group, and the screen,
  // left where it was, showed 403 in its place.
  assert.deepEqual(view.list(), ['800000401', '800000402', '800000403'], 'no card moved');
  assert.deepEqual(view.agreedRows(), ['800000404']);
  const card = view.card('800000402');
  assert.equal(view.$('returned-size', card).value, 'testsize', 'the choice is there, used by the app');
  assert.equal(view.$('review-ar-standing', card).dataset.standing, 'agrees', 'its card says it now matches');

  // Opened again (a new sort): it goes under the heading with the other one that agrees.
  view.unmount();
  const again = await open(session, { asking: 0 });
  assert.deepEqual(again.list(), ['800000401', '800000403']);
  assert.deepEqual(again.agreedRows(), ['800000402', '800000404']);
  again.unmount();
});

test('the Returns size dropdown: "Use these returns" and the size chosen move no card', async () => {
  const view = await open(await savedSet());
  view.click(view.$('suggested-returns-use', view.card('800000402')));
  await settle(120);
  // Before: its Empties row, still without a size, made it an SIV to check, and its card
  // went to the top of the list.
  assert.deepEqual(view.list(), ['800000401', '800000402', '800000403']);
  const size = view.$('returned-size', view.card('800000402'));
  assert.equal(size.value, '', 'the row asks for its size');
  choose(size, 'testsize');
  await settle(120);
  // Before: from the top of the list into the closed "Match the AR" group.
  assert.deepEqual(view.list(), ['800000401', '800000402', '800000403']);
  assert.deepEqual(view.agreedRows(), ['800000404']);
  assert.equal(view.$('returned-size', view.card('800000402')).value, 'testsize');
  assert.equal(view.$('review-ar-standing', view.card('800000402')).dataset.standing, 'agrees');
  view.unmount();
});

test('a card opened under "Match the AR" stays there when a change makes it differ, and says so', async () => {
  const view = await open(await savedSet());
  const row = view.$$('photofill-agreed-row')[0];
  view.click(view.$('photofill-agreed-open', row));
  await until(() => view.$('review-siv', row));
  view.click(view.$('returned-add', row));
  await settle(60);
  choose(view.$('returned-size', row), 'testsize');
  choose(view.$('returned-cases', row), '1');
  await settle(120);
  assert.deepEqual(view.agreedRows(), ['800000404'], 'still under the heading, open');
  assert.ok(view.$('review-siv', row), 'its card still open');
  assert.deepEqual(view.list(), ['800000401', '800000402', '800000403']);
  assert.match(view.$('photofill-agreed-changed', row).textContent, /No longer matches the AR/);
  assert.match(view.$('photofill-agreed').textContent, /Match the AR · 0 SIVs/);
  assert.match(view.$('photofill-agreed-count').textContent, /^One was changed and no longer matches: its card says why\.$/);
  view.unmount();
});

// ── placeByStanding ──────────────────────────────────────────────────────────────

const v = (id, kind) => ({ paper: { id }, ar: kind ? { kind } : null });

test('placeByStanding: sorted with nothing held; held places kept whatever the standing now', () => {
  const first = placeByStanding([v('a', 'agrees'), v('b', 'differs'), v('c', 'check'), v('d', 'absent')]);
  assert.deepEqual(first.waiting.map((x) => x.paper.id), ['c', 'b', 'd']);
  assert.deepEqual(first.agreed.map((x) => x.paper.id), ['a']);
  // b now agrees, a now differs, c is left out: nothing moves.
  const held = placeByStanding([v('a', 'differs'), v('b', 'agrees'), v('d', 'absent')], first.held);
  assert.deepEqual(held.waiting.map((x) => x.paper.id), ['b', 'd']);
  assert.deepEqual(held.agreed.map((x) => x.paper.id), ['a']);
  // c put back: in its old place. A paper never placed goes after those of its group.
  const back = placeByStanding([v('e', 'check'), v('a', 'differs'), v('b', 'agrees'), v('c', 'check'), v('d', 'absent')], held.held);
  assert.deepEqual(back.waiting.map((x) => x.paper.id), ['c', 'b', 'd', 'e']);
  // Sorted again: by standing as it is now.
  const again = placeByStanding([v('a', 'differs'), v('b', 'agrees'), v('c', 'check'), v('d', 'absent')]);
  assert.deepEqual(again.waiting.map((x) => x.paper.id), ['c', 'a', 'd']);
  assert.deepEqual(again.agreed.map((x) => x.paper.id), ['b']);
});
