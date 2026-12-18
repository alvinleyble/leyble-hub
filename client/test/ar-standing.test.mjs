// Papers by photo — no review when all three agree (photo/arStanding.js): each SIV of a
// set says where it stands against the AR as this device last read it — agrees, differs
// (by how much, which way), not on the AR yet — or keeps its marks when something is open
// on it. Returns read from the paper are used by the app when they make the AR match;
// never ones worked out from the AR. The cards are ordered, the agreeing ones gathered
// under one heading, the summary counts them and Confirm's result says how many went in
// matching the AR. With no AR on the device, nothing of this shows.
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
import { buildReviewPapers } from '../src/pages/incoming/photo/truckloadRead.js';
import {
  applyAnswers, confirmSession, newSession, placePage, rebuild, reviewState,
} from '../src/pages/incoming/photo/photoSession.js';
import {
  arStanding, byStanding, enteredMatchingAr, returnsToUse, takeMatchingReturns,
} from '../src/pages/incoming/photo/arStanding.js';
import { suggestReturns, takeSuggestedReturns } from '../src/pages/incoming/photo/returnsSuggest.js';
import { checkWords, chosenCheck } from '../src/pages/incoming/photo/photoCheck.js';
import { standingWords } from '../src/pages/incoming/photo/ArStandingLine.jsx';
import { emptyReturnedRow, formAmount, withFullRows } from '../src/pages/incoming/sivForm.js';
import { TRUCK, paperRead, sivPages } from './fixtures/syntheticPapers.mjs';

const PhotoFillScreen = (await import('../src/pages/incoming/photo/PhotoFillScreen.jsx')).default;

// Every SIV here is TRUCK.sivB under its own invented Delivery No: one page, Total
// 3,500.00 on the plain rule, no containers; lemon (900103) and water (900104) items.
const BARE = 350000;
const size = (name, deposit) => [name.toLowerCase(), { name_key: name.toLowerCase(), name, deposit_per_case: deposit }];
const SIZES = new Map([size('Testsize', '100.00')]);
const PHOTO_URL = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
const clone = (o) => JSON.parse(JSON.stringify(o));

let n = 0;
function page(no) {
  n += 1;
  const [doc] = sivPages({ ...TRUCK.sivB, delivery_no: no }).map((p) => paperRead(p));
  return { id: `ar-${n}`, photo: { id: `p${n}`, path: `/photos/ar-${n}.jpg`, url: PHOTO_URL, w: 1800, h: 2600 }, ...placePage(doc) };
}
const done = (pg, reading, photoId) => ({ page_id: pg.id, page_kind: 'siv', state: 'done', reading, photo_id: photoId, at: `t${photoId}` });
const seconds = (records, serverOff = false) => ({ records: new Map(records.map((r) => [r.page_id, r])), serverOff });
// The second reader read each page as the tablet did, changed where `change` says.
const readingOf = (pg, change = () => {}) => { const r = clone(pg.placed); change(r); return r; };
const matched = (s) => applyAnswers(s, { '900103': 3, '900104': 4 });
const AR = (bills) => ({
  statement: { reading_id: 1, read_at: '2026-12-05T01:00:00Z' },
  bills: { not_entered: Object.entries(bills).map(([delivery_no, total]) => ({ delivery_no, total, only_remainder: false, maybe_remainder: false })) },
});

/**
 * A set of SIV papers, each `[deliveryNo, change]`: `change` alters the second reader's
 * reading of it. `off`: the second reader is off. Every article matched unless `unmatched`.
 */
function setOf(specs, { off = false, unmatched = false } = {}) {
  const pages = specs.map(([no]) => page(no));
  const recs = off ? [] : pages.map((pg, i) => done(pg, readingOf(pg, specs[i][1]), 100 + i));
  const s = rebuild({ ...newSession(), pages }, seconds(recs, off));
  return unmatched ? s : matched(s);
}
const viewOf = (st, no) => st.view.find((v) => v.paper.form.delivery_no === no);
const standingOf = (s, arCheck, no) => viewOf(reviewState(s, { arCheck }), no).ar;

beforeEach(async () => { await __resetMemoryBackend(); });

// ── Where each SIV stands ───────────────────────────────────────────────────────

test('the three standings: agrees, differs (by how much and which way), not on the AR yet', () => {
  const s = setOf([['800000501'], ['800000502'], ['800000503'], ['800000504']]);
  const ar = AR({ 800000501: BARE, 800000502: BARE - 10000, 800000503: BARE + 2550 });
  const st = reviewState(s, { arCheck: ar });
  assert.deepEqual(viewOf(st, '800000501').ar, { kind: 'agrees', ar: BARE, would: BARE, gap: 0 });
  assert.deepEqual(viewOf(st, '800000502').ar, { kind: 'differs', ar: BARE - 10000, would: BARE, gap: -10000 });
  assert.deepEqual(viewOf(st, '800000503').ar, { kind: 'differs', ar: BARE + 2550, would: BARE, gap: 2550 });
  assert.deepEqual(viewOf(st, '800000504').ar, { kind: 'absent' });
  assert.equal(st.clean.length, 4, 'differing from the AR never stops Confirm');

  assert.equal(standingWords(viewOf(st, '800000501').ar).text, 'Matches the AR (₱3,500.00).');
  const less = standingWords(viewOf(st, '800000502').ar);
  assert.equal(less.text, 'Differs from the AR by ₱100.00: the AR asks ₱3,400.00, less than this works out (₱3,500.00).');
  assert.match(less.note, /Confirm still enters it/);
  assert.match(standingWords(viewOf(st, '800000503').ar).text, /by ₱25\.50: the AR asks ₱3,525\.50, more than/);
  assert.equal(standingWords(viewOf(st, '800000504').ar).text, 'Not in AR yet.');
  assert.equal(standingWords(viewOf(st, '800000504').ar).tone, 'slate', 'not a fault');
});

test('under 1.00 peso apart agrees, as the AR check calls it Matches; 1.00 peso apart differs', () => {
  const s = setOf([['800000505'], ['800000506'], ['800000507']]);
  const st = reviewState(s, { arCheck: AR({ 800000505: BARE - 1, 800000506: BARE + 99, 800000507: BARE - 100 }) });
  assert.deepEqual(viewOf(st, '800000505').ar, { kind: 'agrees', ar: BARE - 1, would: BARE, gap: -1 });
  assert.equal(viewOf(st, '800000506').ar.kind, 'agrees');
  assert.equal(standingWords(viewOf(st, '800000505').ar).text, 'Matches the AR (₱3,499.99).');
  assert.deepEqual(viewOf(st, '800000507').ar, { kind: 'differs', ar: BARE - 100, would: BARE, gap: -100 });
});

test('a paper with something to check keeps its marks, whatever the AR says', () => {
  const s = setOf([['800000511', (r) => { r.header.terms_days = 9; }]]);
  const st = reviewState(s, { arCheck: AR({ 800000511: BARE }) });
  const v = viewOf(st, '800000511');
  assert.equal(v.clean, false);
  assert.ok(v.blocking.some((m) => m.type === 'differ'), 'the mark is there');
  assert.deepEqual(v.ar, { kind: 'check' });
  assert.equal(standingWords(v.ar), null, 'the card says nothing about the AR');
});

test('the second reader off: a paper matching the AR\'s amount still does not agree', () => {
  const s = setOf([['800000521']], { off: true });
  const v = viewOf(reviewState(s, { arCheck: AR({ 800000521: BARE }) }), '800000521');
  assert.equal(v.paper.second.state, 'off');
  assert.equal(v.clean, true);
  assert.deepEqual(v.ar, { kind: 'matchesOnly', why: 'second', ar: BARE, would: BARE, gap: 0 });
  assert.match(standingWords(v.ar).text, /without the second reading/);
});

test('a paper that went on without its second reading never agrees', () => {
  // Whatever marks such a paper as going on, its second reading is not in and used.
  const [view] = reviewState(setOf([['800000531']]), {}).view;
  const went = { ...view, clean: true, paper: { ...view.paper, second: { state: 'stopped', why: 'limit', goneOn: true } } };
  assert.equal(arStanding(went, { arCheck: AR({ 800000531: BARE }) }).kind, 'matchesOnly');
  assert.equal(arStanding({ ...went, paper: view.paper }, { arCheck: AR({ 800000531: BARE }) }).kind, 'agrees');
  // One page of a two-reading SIV gone on without: still one reading there.
  const onePage = { ...view, clean: true, paper: { ...view.paper, second: { ...view.paper.second, state: 'both', one: true } } };
  assert.equal(arStanding(onePage, { arCheck: AR({ 800000531: BARE }) }).kind, 'matchesOnly');
});

test('an article waiting for a product: matches the amount, but does not agree', () => {
  const s = setOf([['800000541']], { unmatched: true });
  const v = viewOf(reviewState(s, { arCheck: AR({ 800000541: BARE }) }), '800000541');
  assert.deepEqual([v.ar.kind, v.ar.why], ['matchesOnly', 'product']);
});

test('no AR on the device at all: no standing, nothing reordered, no AR words', () => {
  const s = setOf([['800000551', (r) => { r.header.terms_days = 9; }], ['800000552']]);
  const st = reviewState(s, {});
  assert.deepEqual(st.view.map((v) => v.ar), [null, null]);
  assert.equal(standingWords(null), null);
  assert.equal(takeMatchingReturns(s, st, { sizes: SIZES }), s);
  const ready = chosenCheck(s, st).find((i) => i.kind === 'ready');
  assert.equal(checkWords(ready).text, 'Read and ready to review: 2 SIVs.');
  // An AR read with no bill for either: "not on the AR yet" is still an AR word.
  assert.equal(standingOf(s, AR({ 899999999: 100 }), '800000552').kind, 'absent');
  assert.equal(standingOf(s, { statement: null, bills: { not_entered: [] } }, '800000552'), null);
});

// ── Returns read from the paper, used when they make the AR match ─────────────────────

const BOX = [{ article_no: null, description: 'testsize', full: null, empties: 10, reason: null }];
const withBox = (box = BOX) => (r) => { r.returns = box; };
const WITH_BOX = BARE - 100000; // ten cases of Testsize at ₱100.00 back

test('Returns read from the paper that make the AR match are used by the app, saying so', () => {
  const s = setOf([['800000561', withBox()]]);
  const arCheck = AR({ 800000561: WITH_BOX });
  let st = reviewState(s, { arCheck });
  assert.equal(viewOf(st, '800000561').ar.kind, 'differs', 'before: without its Returns it never matches');
  const used = takeMatchingReturns(s, st, { sizes: SIZES, arCheck });
  const p = used.papers[0];
  assert.deepEqual(p.returnsTaken, { source: 'paper', by: 'app' }, 'taken by the app, not tapped by a person');
  assert.deepEqual(p.form.returned_empties.map((r) => [r.size_name, r.cases, r.suggested, r.taken_by]),
    [['Testsize', '10', 'paper', 'app']]);
  st = reviewState(used, { arCheck });
  assert.deepEqual(viewOf(st, '800000561').ar, { kind: 'agrees', ar: WITH_BOX, would: WITH_BOX, gap: 0 });
  assert.equal(takeMatchingReturns(used, st, { sizes: SIZES, arCheck }), used, 'once: nothing more to use');

  // A person's tap keeps its own mark.
  const tapped = takeSuggestedReturns(s.papers[0], suggestReturns(s.papers[0], { sizes: SIZES }));
  assert.deepEqual(tapped.returnsTaken, { source: 'paper' });
});

test('used on a paper that is not clean: something else open on it (a mark, a new article) does not hold its read Returns back', () => {
  const s = setOf([['800000574', (r) => { withBox()(r); r.header.terms_days = 9; }]], { unmatched: true });
  const arCheck = AR({ 800000574: WITH_BOX });
  const st = reviewState(s, { arCheck });
  const v = viewOf(st, '800000574');
  assert.equal(v.clean, false, 'a mark is open on it');
  assert.ok(v.paper.form.lines.some((l) => l.article_no && !l.product_id), 'and an article waits for Answer');
  assert.equal(suggestReturns(v.paper, { sizes: SIZES, arCheck }).check.state, 'matches');
  const used = takeMatchingReturns(s, st, { sizes: SIZES, arCheck });
  assert.deepEqual(used.papers[0].returnsTaken, { source: 'paper', by: 'app' });
  assert.deepEqual(used.papers[0].form.returned_empties.map((r) => [r.size_name, r.cases, r.taken_by]), [['Testsize', '10', 'app']]);
  assert.equal(suggestReturns(used.papers[0], { sizes: SIZES, arCheck }), null, 'nothing left to tap');
  assert.equal(viewOf(reviewState(used, { arCheck }), '800000574').clean, false, 'still not clean: what makes it clean is unchanged');
  assert.equal(takeMatchingReturns(used, reviewState(used, { arCheck }), { sizes: SIZES, arCheck }), used, 'once');
});

test('not used: a row not placed, Returns that do not make the match', () => {
  const unplaced = setOf([['800000571', withBox([...BOX, { article_no: null, description: 'Mystery', full: 1, empties: null, reason: null }])]]);
  let arCheck = AR({ 800000571: WITH_BOX - 48000 });
  assert.equal(takeMatchingReturns(unplaced, reviewState(unplaced, { arCheck }), { sizes: SIZES, arCheck }), unplaced);

  const off = setOf([['800000572', withBox()]]);
  arCheck = AR({ 800000572: WITH_BOX + 100 });
  assert.equal(takeMatchingReturns(off, reviewState(off, { arCheck }), { sizes: SIZES, arCheck }), off);
  const v = viewOf(reviewState(off, { arCheck }), '800000572');
  assert.equal(v.ar.kind, 'differs');
  assert.equal(suggestReturns(v.paper, { sizes: SIZES, arCheck }).check.state, 'differs', 'its suggestion still shows');

  // Not clean and not matching: still not used.
  const marked = setOf([['800000573', (r) => { withBox()(r); r.header.terms_days = 9; }]]);
  arCheck = AR({ 800000573: WITH_BOX + 100 });
  assert.equal(returnsToUse(viewOf(reviewState(marked, { arCheck }), '800000573'), { sizes: SIZES, arCheck }), null);
});

test('Returns worked out from the AR are never used by the app, and never make a paper agree', () => {
  const s = setOf([['800000581', withBox([])]]);
  const arCheck = AR({ 800000581: WITH_BOX });
  const st = reviewState(s, { arCheck });
  const v = viewOf(st, '800000581');
  assert.equal(suggestReturns(v.paper, { sizes: SIZES, arCheck }).source, 'ar');
  assert.equal(takeMatchingReturns(s, st, { sizes: SIZES, arCheck }), s);
  assert.equal(v.ar.kind, 'differs', 'stays "differs", its suggestion showing, for a person to tap');

  // Tapped by a person: the amount comes out at what the AR asks, but it does not agree.
  const tapped = { ...s, papers: [takeSuggestedReturns(s.papers[0], suggestReturns(v.paper, { sizes: SIZES, arCheck }))] };
  const after = standingOf(tapped, arCheck, '800000581');
  assert.deepEqual([after.kind, after.why], ['matchesOnly', 'ar-returns']);
  assert.match(standingWords(after).text, /only with Returns worked out from the AR/);
});

test('a person\'s removal or change of the Returns the app used is not undone', () => {
  const s = setOf([['800000591', withBox()]]);
  const arCheck = AR({ 800000591: WITH_BOX });
  const used = takeMatchingReturns(s, reviewState(s, { arCheck }), { sizes: SIZES, arCheck });
  const removed = { ...used, papers: [{ ...used.papers[0], form: { ...used.papers[0].form, returned_empties: [] } }] };
  const st = reviewState(removed, { arCheck });
  assert.equal(takeMatchingReturns(removed, st, { sizes: SIZES, arCheck }), removed, 'not put back');
  assert.equal(viewOf(st, '800000591').ar.kind, 'differs');
  assert.equal(suggestReturns(removed.papers[0], { sizes: SIZES, arCheck }), null, 'and not suggested again');
});

test('typed Returns always win: the app never replaces them', () => {
  const s = setOf([['800006101', withBox()]]);
  const typed = { ...s, papers: [{ ...s.papers[0], form: { ...s.papers[0].form, returned_empties: [emptyReturnedRow({ size_name: 'Testsize', deposit_per_case: '100.00', cases: '3' })] } }] };
  const arCheck = AR({ 800006101: WITH_BOX });
  assert.equal(takeMatchingReturns(typed, reviewState(typed, { arCheck }), { sizes: SIZES, arCheck }), typed);
  assert.deepEqual(typed.papers[0].form.returned_empties.map((r) => r.cases), ['3']);
  // Typed Returns that make the match: it agrees on what was typed.
  const right = { ...typed, papers: [{ ...typed.papers[0], form: { ...typed.papers[0].form, returned_empties: [emptyReturnedRow({ size_name: 'Testsize', deposit_per_case: '100.00', cases: '10' })] } }] };
  assert.equal(formAmount(withFullRows(right.papers[0].form)).amount, WITH_BOX);
  assert.equal(standingOf(right, arCheck, '800006101').kind, 'agrees');
});

// ── The order, the summary, Confirm ───────────────────────────────────────────────────

const SIX = [
  ['800000201'],                                          // agrees
  ['800000202', (r) => { r.header.terms_days = 9; }],     // something to check
  ['800000203'],                                          // agrees
  ['800000204'],                                          // not on the AR yet
  ['800000205'],                                          // differs
  ['800000206'],                                          // agrees
];
const SIX_AR = AR({ 800000201: BARE, 800000202: BARE, 800000203: BARE, 800000205: BARE + 5000, 800000206: BARE });

test('the order: something to check, differs, not on the AR yet, agrees', () => {
  const st = reviewState(setOf(SIX), { arCheck: SIX_AR });
  assert.deepEqual(byStanding(st.toEnter).map((v) => [v.paper.form.delivery_no, v.ar.kind]), [
    ['800000202', 'check'], ['800000205', 'differs'], ['800000204', 'absent'],
    ['800000201', 'agrees'], ['800000203', 'agrees'], ['800000206', 'agrees'],
  ]);
});

test('the summary at the top says how many agree with the AR and need no look', () => {
  const s = setOf(SIX);
  const ready = chosenCheck(s, reviewState(s, { arCheck: SIX_AR })).find((i) => i.kind === 'ready');
  assert.equal(ready.agree, 3);
  assert.equal(checkWords(ready).text, 'Read and ready to review: 6 SIVs. 3 match the AR and need no look.');
  assert.equal(checkWords({ ...ready, sivs: 1, agree: 1 }).text, 'Read and ready to review: 1 SIV. It matches the AR and needs no look.');
  assert.equal(checkWords({ ...ready, sivs: 2, agree: 2 }).text, 'Read and ready to review: 2 SIVs. All of them match the AR and need no look.');
  assert.equal(checkWords({ ...ready, sivs: 3, agree: 1 }).text, 'Read and ready to review: 3 SIVs. 1 matches the AR and needs no look.');
});

test('Confirm enters the clean SIVs as before, and keeps which went in matching the AR', async () => {
  const s = setOf(SIX);
  const st = reviewState(s, { arCheck: SIX_AR });
  const out = await confirmSession(s, st, {
    profileKey: 'x', logSiv: async () => ({ synced: true, truckloadFields: {} }), save: async (next) => next, keepPhotos: async () => {},
  });
  assert.equal(out.entered.length, 5, 'every clean SIV, agreeing or not');
  assert.equal(enteredMatchingAr(out.session.papers), 3);
  // With no AR on the device nothing is kept about it.
  const plain = await confirmSession(s, reviewState(s, {}), {
    profileKey: 'x', logSiv: async () => ({ synced: true, truckloadFields: {} }), save: async (next) => next, keepPhotos: async () => {},
  });
  assert.equal(enteredMatchingAr(plain.session.papers), 0);
});

// ── On screen ────────────────────────────────────────────────────────────────────

const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
async function until(pred, tries = 120) {
  for (let i = 0; i < tries; i += 1) {
    if (pred()) return;
    await settle(20);
  }
  throw new Error('waited too long');
}

let saved;
beforeEach(async () => {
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
    if (path === '/incoming/empty-sizes') return [...SIZES.values()];
    return [];
  };
  let nextId = 700;
  api.request = async (path, opts = {}) => {
    nextId += 1;
    const body = opts.body ? JSON.parse(opts.body) : null;
    return { id: nextId, ...body, truckload_id: body?.truckload_id ?? 41 };
  };
});
afterEach(() => {
  markOnline();
  Object.assign(api, saved);
  __setSecondReadingIo(null);
  localStorage.clear();
});

/** A set saved on the device, its second readings in from a stand-in server, then shown. */
async function shown(specs, arCheck) {
  const pages = specs.map(([no]) => page(no));
  const readings = new Map(pages.map((pg, i) => [pg.id, readingOf(pg, specs[i][1])]));
  const session = rebuild({ ...newSession(), pages });
  await saveSession(session);
  // Each photo is read from the device just before it is sent: that says which page it is.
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
  const view = render(React.createElement(ToastProvider, null, React.createElement(PhotoFillScreen, {
    sessionId: session.id, truckloads: [], findDuplicate: () => () => null, arCheck,
    onClose: () => {}, onChanged: async () => {},
  })));
  view.$ = (tid) => view.container.querySelector(`[data-testid="${tid}"]`);
  view.$$ = (tid) => view.all(`[data-testid="${tid}"]`);
  return view;
}

test('on screen: the cards in order, the agreeing ones under one heading, the summary, and Confirm\'s result', async () => {
  const specs = [...SIX, ['800000207', withBox()]];
  const view = await shown(specs, AR({ ...Object.fromEntries(SIX_AR.bills.not_entered.map((b) => [b.delivery_no, b.total])), 800000207: WITH_BOX }));
  await until(() => view.$$('photofill-agreed-row').length === 4);
  // The cards still open: to check, then differs, then not on the AR yet.
  assert.deepEqual(view.$$('review-siv').map((c) => c.dataset.deliveryNo), ['800000202', '800000205', '800000204']);
  const faces = view.$$('review-ar-standing');
  assert.deepEqual(faces.map((f) => f.dataset.standing), ['differs', 'absent'], 'a card to check keeps only its marks');
  assert.match(faces[0].textContent, /Differs from the AR by ₱50\.00: the AR asks ₱3,550\.00, more than this works out/);
  assert.match(faces[1].textContent, /Not in AR yet\./);
  // The agreeing ones, the one whose Returns the app used among them.
  assert.match(view.$('photofill-agreed').textContent, /Match the AR · 4 SIVs/);
  assert.match(view.$('photofill-agreed-count').textContent, /All 4 match the AR, read by both readers\. Nothing to check on them\./);
  const rows = view.$$('photofill-agreed-row');
  assert.deepEqual(rows.map((r) => r.dataset.deliveryNo), ['800000201', '800000203', '800000206', '800000207']);
  assert.match(rows[0].textContent, /SIV 800000201.*came Dec 2, 2026.*₱3,500\.00.*Matches the AR/);
  assert.match(rows[3].textContent, /₱2,500\.00/);
  assert.match(view.$('photofill-picked-ready').textContent, /Read and ready to review: 7 SIVs\. 4 match the AR and need no look\./);

  // Opened: its card, with the Returns the app used saying why.
  view.click(rows[3].querySelector('[data-testid="photofill-agreed-open"]'));
  await until(() => rows[3].querySelector('[data-testid="review-siv"]'));
  const source = rows[3].querySelector('[data-testid="returns-row-source"]');
  assert.equal(source.dataset.by, 'app');
  assert.match(source.textContent, /Read from the paper — written as “testsize”\. Used because, with them, this matches what the AR asks\./);
  assert.equal(rows[3].querySelector('[data-testid="suggested-returns"]'), null, 'no suggestion left to tap');

  // Confirm: one tap for the set; the one to check stays.
  assert.equal(view.$('photofill-confirm').disabled, false);
  view.click(view.$('photofill-confirm'));
  await until(() => view.$('photofill-entered-some'));
  assert.match(view.$('photofill-entered-some').textContent, /Entered: 6 SIVs\. 4 of them went in matching the AR\. 1 SIV still to enter\./);
  view.unmount();
});

test('on screen: an SIV with something still open gets its matching read Returns used, with no button to tap', async () => {
  const view = await shown([['800000321', (r) => { withBox()(r); r.header.terms_days = 9; }]], AR({ 800000321: WITH_BOX }));
  await until(() => view.$('review-siv') && view.$('photofill-confirm') && !view.$('review-second-waiting'));
  assert.equal(view.$('photofill-confirm').disabled, true, 'not clean: a mark is open');
  const card = view.$('review-siv');
  if (!card.querySelector('[data-testid="review-cases"]')) view.click(card.querySelector('[data-testid="review-siv-toggle"]'));
  await until(() => card.querySelector('[data-testid="returns-row-source"]'));
  const source = card.querySelector('[data-testid="returns-row-source"]');
  assert.equal(source.dataset.by, 'app');
  assert.match(source.textContent, /Used because, with them, this matches what the AR asks\./);
  assert.equal(card.querySelector('[data-testid="suggested-returns"]'), null, 'no "Use these returns" left');
  view.unmount();
});

test('on screen with no AR on the device: as before, no AR words and no heading', async () => {
  const view = await shown([['800000301'], ['800000302']], null);
  await until(() => view.$('photofill-picked-ready') && view.$('photofill-confirm') && !view.$('review-second-waiting'));
  assert.equal(view.$('photofill-agreed'), null);
  assert.equal(view.$('review-ar-standing'), null);
  assert.doesNotMatch(view.container.textContent, /match(es)? the AR|on the AR|from the AR/i);
  assert.deepEqual(view.$$('review-siv').map((c) => c.dataset.deliveryNo), ['800000301', '800000302']);
  view.unmount();
});
