// Papers by photo — the review asks less. Three things a real run asked that it should
// not have:
//   1. a second reading that STOPPED held its SIV forever: now the person can go on
//      without it, on the tablet's own reading, and the choice is kept with the set
//   2. Containers on a paper with no empties (an EMPTIES block with no row and a zero
//      total) was asked as "could not be read"; and a figure on the Total line could be
//      placed in a blank line above it
//   3. a value the second reader read right was still asked when its reading made every
//      printed sum agree
// No real reader and no real server: stand-ins only. Every number is invented.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { __resetMemoryBackend, nativeStore } from '../src/offline/nativeStore.js';
import { SECOND_READER_OFF_KEY, SECOND_READING_PREFIX, STATION_KEY } from '../src/offline/keys.js';
import { __clearOutbox } from '../src/offline/outbox.js';
import { __resetIssuance, ensureStationRegistered } from '../src/offline/station.js';
import { __clearBackOfficeCache } from '../src/offline/backOfficeCache.js';
import { markOnline } from '../src/offline/status.js';
import { __setSecondReadingIo } from '../src/offline/secondReadings.js';
import { loadSession, saveSession } from '../src/offline/paperPhotos.js';
import { placeSivPage } from '../src/pages/incoming/photo/sivRead.js';
import { buildReviewPapers, emptiesSay, joinSivPages } from '../src/pages/incoming/photo/truckloadRead.js';
import { mergeJoined, printedSumsAgree, secondFor } from '../src/pages/incoming/photo/secondRead.js';
import { readerNotes, sivMarks } from '../src/pages/incoming/photo/reviewMarks.js';
import {
  applyAnswers, confirmWaitsOn, goOnWithoutSecond, newSession, placePage, rebuild, reviewState, wentOnWithout,
} from '../src/pages/incoming/photo/photoSession.js';
import { formTotals } from '../src/pages/incoming/sivForm.js';
import { SummaryBlock } from '../src/pages/incoming/PaperSections.jsx';
import { TRUCK, paperRead, sivPages } from './fixtures/syntheticPapers.mjs';

const PhotoFillScreen = (await import('../src/pages/incoming/photo/PhotoFillScreen.jsx')).default;

let n = 0;
const PHOTO_URL = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
function page(doc, over = {}) {
  n += 1;
  return { id: `al-${n}`, photo: { id: `p${n}`, path: `/photos/${n}.jpg`, url: PHOTO_URL, w: 1800, h: 2600 }, ...placePage(doc), ...over };
}
const sivDocs = (spec, opts) => sivPages(spec).map((p) => paperRead(p, opts));
const clone = (o) => JSON.parse(JSON.stringify(o));
const done = (pg, reading, photoId) => ({ page_id: pg.id, page_kind: 'siv', state: 'done', reading, photo_id: photoId, at: `t${photoId}` });
const stopped = (pg, why = 'unusable') => ({ page_id: pg.id, page_kind: 'siv', state: 'stopped', why, photo_id: 70, at: 'ts' });
const seconds = (records, serverOff = false) => ({ records: new Map(records.map((r) => [r.page_id, r])), serverOff });
const newSet = (pages) => ({ ...newSession(), day: '2026-12-02', pages });
const matchedAll = (s) => applyAnswers(s, { '900101': 1, '900102': 2, '900103': 3, '900104': 4 });
const open = (marks) => marks.filter((m) => !m.resolved);
const paperWith = (pages, recs) => buildReviewPapers(pages, [], seconds(recs)).papers[0];

// An SIV with an EMPTIES row and a cash discount, on one page (invented).
const SIV_E = {
  delivery_no: '800000301', order_no: '4400301', load_no: '5550003', date: '12/03/2026', terms: 7, pages: 1, rule: 'plain',
  items: [
    { article: '900101', desc: 'SAMPLE COLA 8OZ RGB X24', cases: 20, price: '250.00', disc: '5.00' },
    { article: '900103', desc: 'SAMPLE LEMON 1.5L PET X12', cases: 6, price: '480.00' },
  ],
  empties: [{ code: '501', desc: 'EMPTY SHELL 8OZ', del: 20, ret: 0, net: 20, deposit: '60.00' }],
};
// An SIV with no empties: the paper still prints its EMPTIES block, with no row, a
// TOTAL EMPTIES of >>0<< and >0.00<, and Containers blank.
const NO_EMPTIES = { ...TRUCK.sivB, emptiesBlock: true, printed: { containers: null } };

beforeEach(async () => { await __resetMemoryBackend(); });

// ── 1. A stopped second reading does not hold an SIV forever ──────────────────

test('a stopped reading waits until the person goes on without it; then the SIV stands on the tablet\'s reading', () => {
  const [pg] = sivDocs(TRUCK.sivB).map((d) => page(d));
  const g = { pageIds: [pg.id], placed: [pg.placed] };
  const recs = new Map([[pg.id, stopped(pg)]]);
  assert.equal(secondFor(g, recs).state, 'stopped');
  assert.deepEqual(secondFor(g, recs, { oneReading: new Set([pg.id]) }), { state: 'one', why: 'unusable', placed: null, one: true });
  // Asked again (Try again) while gone on without it: it does not wait again.
  const asked = new Map([[pg.id, { ...stopped(pg), state: 'waiting', why: null }]]);
  assert.deepEqual(secondFor(g, asked, { oneReading: new Set([pg.id]) }),
    { state: 'one', why: null, placed: null, one: true, retrying: true });
  // A page never stopped is not affected by the choice: it waits as before.
  const [other] = sivDocs(TRUCK.sivB).map((d) => page(d));
  assert.equal(secondFor({ pageIds: [other.id], placed: [other.placed] }, new Map(), { oneReading: new Set([pg.id]) }).state, 'waiting');

  let s = matchedAll(rebuild(newSet([pg]), seconds([stopped(pg)])));
  let st = reviewState(s, {});
  assert.equal(st.canConfirm, false, 'stopped: Confirm waits');
  assert.deepEqual(confirmWaitsOn(st), ['SIV 800000102: its second reading stopped. Tap “Try again”, or “Go on without the second reading”.']);

  s = matchedAll(rebuild(goOnWithoutSecond(s, [pg.id], seconds([stopped(pg)]).records), seconds([stopped(pg)])));
  assert.deepEqual(s.oneReading, [pg.id], 'the choice is kept with the set');
  const [paper] = s.papers;
  assert.equal(paper.second.state, 'one');
  assert.equal(paper.second.one, true);
  assert.equal(paper.form.delivery_no, '800000102', 'the tablet\'s reading');
  st = reviewState(s, {});
  assert.equal(st.waitingSecond.length, 0);
  assert.equal(st.view[0].clean, true, 'its own marks only: none here, so it is clean');
  assert.equal(st.canConfirm, true);
  assert.deepEqual(confirmWaitsOn(st), []);
});

test('gone on without it, the tablet\'s own marks still stand: a figure it could not read is asked', () => {
  const [pg] = sivDocs(TRUCK.sivB, { spoil: { 'cases:900104': null } }).map((d) => page(d));
  const recs = seconds([stopped(pg)]);
  const s = matchedAll(rebuild(goOnWithoutSecond(newSet([pg]), [pg.id], recs.records), recs));
  const marks = open(sivMarks(s.papers[0]));
  assert.ok(marks.some((m) => m.id.startsWith('unread:line:') && m.id.endsWith(':cases')), 'its cases are asked');
  assert.equal(reviewState(s, {}).canConfirm, false);
});

test('a later Try again that brings a usable reading puts the paper back on two readings, keeping what was typed', () => {
  const [pg] = sivDocs(TRUCK.sivB).map((d) => page(d));
  const recs = seconds([stopped(pg)]);
  let s = rebuild(goOnWithoutSecond(newSet([pg]), [pg.id], recs.records), recs);
  // The person typed a Load No while on one reading.
  s = { ...s, papers: s.papers.map((p) => ({ ...p, form: { ...p.form, load_no: '5550004' } })) };
  const right = clone(pg.placed);
  right.header.load_no = '5550007';
  s = rebuild(s, seconds([done(pg, right, 71)]));
  const [paper] = s.papers;
  assert.equal(paper.second.state, 'both');
  assert.equal(paper.second.one, undefined);
  assert.equal(paper.form.load_no, '5550004', 'typed stays typed');
  assert.equal(paper.differ.load_no, undefined, 'and is no longer in doubt');
});

test('the choice survives the set being saved and opened again', async () => {
  const [pg] = sivDocs(TRUCK.sivB).map((d) => page(d));
  const recs = seconds([stopped(pg)]);
  const s = rebuild(goOnWithoutSecond(newSet([pg]), [pg.id], recs.records), recs);
  await saveSession(s);
  const back = await loadSession(s.id);
  assert.deepEqual([...wentOnWithout(back)], [pg.id]);
  // Rebuilt from scratch (no papers held) with the stopped reading: still one reading.
  assert.equal(rebuild({ ...back, papers: [] }, recs).papers[0].second.state, 'one');
});

// The screen.
const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
async function until(pred, tries = 100) {
  for (let i = 0; i < tries; i += 1) {
    if (pred()) return;
    await settle(20);
  }
  throw new Error('waited too long');
}
let saved = {};
async function screenSetup() {
  saved = { get: api.get, post: api.post, request: api.request };
  __resetIssuance();
  await __clearOutbox();
  await __clearBackOfficeCache();
  localStorage.setItem('activeProfile', 'josie@leyblestore.com');
  await nativeStore.setJson(STATION_KEY, { device_key: 'test-device', station_number: 1 });
  api.post = async () => ({ registered_at: '2026-12-01T00:00:00.000Z' });
  await ensureStationRegistered();
  api.get = async () => [];
  api.request = async (path, opts = {}) => ({ id: 900, ...(opts.body ? JSON.parse(opts.body) : {}), truckload_id: 41 });
  await nativeStore.setJson(SECOND_READER_OFF_KEY, false);
}
afterEach(() => {
  markOnline();
  __setSecondReadingIo(null);
  if (saved.get) Object.assign(api, saved);
  saved = {};
});
function mount(props) {
  const view = render(React.createElement(ToastProvider, null, React.createElement(PhotoFillScreen, {
    truckloads: [], findDuplicate: () => () => null, onClose: () => {}, onChanged: async () => {}, ...props,
  })));
  view.$ = (id) => view.container.querySelector(`[data-testid="${id}"]`);
  return view;
}
function readerAnswering(answer) {
  const calls = [];
  __setSecondReadingIo({
    online: () => true, readBytes: async () => new Blob(['x']),
    request: async (path) => { calls.push(path); return path.endsWith('/reading') ? answer() : { id: 77 }; },
  });
  return calls;
}

test('on screen: a stopped reading shows why and both actions; going on says "one reading only" and opens Confirm', async () => {
  await screenSetup();
  readerAnswering(() => ({ no_reading: 'unusable' }));
  const [pg] = sivDocs(TRUCK.sivB).map((d) => page(d));
  const s = rebuild(newSet([pg]));
  await saveSession(s);
  await nativeStore.setJson(`${SECOND_READING_PREFIX}${pg.id}`, { ...stopped(pg), session_id: s.id });
  const view = mount({ sessionId: s.id });
  await until(() => view.$('review-second-waiting')?.dataset.state === 'stopped' && view.$('review-second-go-on'));
  assert.equal(view.$('review-second-waiting').querySelector('p').textContent,
    'The second reading stopped: the second reader could not read this photo.');
  assert.equal(view.$('review-second-retry').textContent, 'Try again');
  assert.equal(view.$('review-second-go-on').textContent, 'Go on without the second reading');
  assert.ok(view.$('photofill-confirm').disabled);
  assert.equal(view.$('review-paper-status').textContent, 'Second reading stopped', 'stopped is not shown as waiting');

  view.click(view.$('review-second-go-on'));
  await until(() => Boolean(view.$('review-second-one')));
  assert.equal(view.$('review-second-waiting'), null);
  assert.match(view.$('review-second-one').textContent, /This SIV has one reading only: the second reader could not read it\./);
  assert.ok(view.$('review-second-one').querySelector('[data-testid="review-second-retry"]'), 'Try again stays');
  assert.equal(view.$('review-paper-status').textContent, 'Clean');
  assert.equal(view.$('photofill-confirm').disabled, false);
  let held = null;
  await until(() => { loadSession(s.id).then((x) => { held = x; }); return held?.oneReading?.length === 1; });
  assert.deepEqual(held.oneReading, [pg.id], 'kept with the set');
  view.unmount();
});

test('on screen: a set opened again does not ask the second reader again for a reading gone on without', async () => {
  await screenSetup();
  const calls = readerAnswering(() => ({ no_reading: 'unusable' }));
  const [pg] = sivDocs(TRUCK.sivB).map((d) => page(d));
  const recs = seconds([stopped(pg)]);
  const s = rebuild(goOnWithoutSecond(newSet([pg]), [pg.id], recs.records), recs);
  await saveSession(s);
  await nativeStore.setJson(`${SECOND_READING_PREFIX}${pg.id}`, { ...stopped(pg), session_id: s.id });
  const view = mount({ sessionId: s.id });
  await until(() => Boolean(view.$('review-second-one')));
  await settle(120);
  assert.equal(calls.filter((c) => c.endsWith('/reading')).length, 0, 'not asked again by itself');
  assert.equal(view.$('review-second-waiting'), null);
  // Try again still asks.
  view.click(view.$('review-second-one').querySelector('[data-testid="review-second-retry"]'));
  await until(() => calls.some((c) => c.endsWith('/reading')));
  view.unmount();
});

// ── 2. Containers on a paper with no empties ──────────────────────────────────

test('an EMPTIES block with no row and a zero total: Containers is ₱0.00, settled with a note, never asked', () => {
  const [pg] = sivDocs(NO_EMPTIES).map((d) => page(d));
  assert.deepEqual(pg.placed.empties.rows, []);
  assert.equal(pg.placed.found.empties, true, 'the block is on the paper');
  assert.equal(pg.placed.summary.containers, null, 'Containers is printed blank');
  // The tablet alone (the reader off), and with a second reading that read no row and 0.00.
  const second = clone(pg.placed);
  second.found.empties = false; // the second reader does not tell "no row" from "no block"
  for (const paper of [
    buildReviewPapers([pg], [], seconds([], true)).papers[0],
    paperWith([pg], [done(pg, second, 81)]),
  ]) {
    assert.equal(paper.form.no_empties_block, 'empty');
    assert.equal(formTotals(paper.form).containers, 0);
    const marks = open(sivMarks(paper));
    assert.deepEqual(marks, [], 'nothing asked');
    const note = readerNotes(paper).find((x) => x.type === 'no-empties');
    assert.match(note.text, /^Containers: ₱0\.00\. Every page of this SIV is here and its EMPTIES block has no row and nothing in its total/);
  }
});

test('a block that prints nothing at all in its total counts as empty; one with a total that is not zero does not', () => {
  const [blankTotals] = sivDocs({ ...NO_EMPTIES, printed: { containers: null, empties_count: null, empties_amount: null } }).map((d) => page(d));
  assert.equal(blankTotals.placed.empties.shown_empty, true);
  assert.equal(emptiesSay(joinSivPages({ pageIds: [blankTotals.id], pages: [{ n: 1, of: 1 }], placed: [blankTotals.placed] })), 'empty');
  assert.equal(buildReviewPapers([blankTotals], [], seconds([], true)).papers[0].form.no_empties_block, 'empty');

  // The rows were missed but the total says something was charged: nothing is concluded.
  const [missed] = sivDocs({ ...NO_EMPTIES, printed: { containers: null, empties_count: 4, empties_amount: 24000 } }).map((d) => page(d));
  const paper = buildReviewPapers([missed], [], seconds([], true)).papers[0];
  assert.equal(paper.form.no_empties_block, undefined);
  assert.ok(open(sivMarks(paper)).some((m) => m.id === 'unread:containers_amount'));
});

test('a Containers printed in full that differs from ₱0.00 still shows as "Paper: …"', () => {
  const [pg] = sivDocs({ ...NO_EMPTIES, printed: { containers: 5000 } }).map((d) => page(d));
  const paper = buildReviewPapers([pg], [], seconds([], true)).papers[0];
  assert.equal(paper.form.no_empties_block, 'empty');
  assert.equal(paper.form.containers_amount, '50.00');
  const view = render(React.createElement(SummaryBlock, {
    form: paper.form, totals: formTotals(paper.form), onField: () => () => {}, printed: paper.printed, prefix: 'rv',
  }));
  assert.equal(view.container.querySelector('[data-testid="rv-summary-containers"]').textContent, '₱0.00');
  assert.match(view.container.querySelector('[data-testid="rv-summary-containers-paper"]').textContent, /Paper:\s*₱50\.00/);
  assert.equal(view.container.querySelector('[data-testid="rv-summary-containers-note"]').textContent, 'EMPTIES block has no row');
  view.unmount();
});

test('with a page missing, an empty-looking EMPTIES block concludes nothing: Containers is still asked', () => {
  const twoPage = { ...TRUCK.sivA, empties: [], emptiesBlock: true, printed: { containers: null } };
  const [, p2] = sivDocs(twoPage).map((d) => page(d));
  const paper = buildReviewPapers([p2], [], seconds([], true)).papers[0];
  assert.equal(paper.form.no_empties_block, undefined);
  assert.ok(open(sivMarks(paper)).some((m) => m.id === 'unread:containers_amount'));
});

test('a figure belongs to the label on its own line: a blank Containers never takes the Total (whole or cut off) or the Discount', () => {
  // The summary's lines set close together, as a photo taken from further away has them.
  for (const total of [null, '3,50']) {
    const spoil = total ? { total } : {};
    const placed = placeSivPage(sivDocs({ ...NO_EMPTIES, summaryRow: 30 }, { spoil })[0]);
    assert.equal(placed.summary.containers, null, `Containers stays blank (Total ${total || 'whole'})`);
    assert.equal(placed.summary.total, total ? '3,50…' : 350000);
    assert.equal(placed.summary.discount, 2000);
    assert.equal(placed.summary.products, 352000);
  }
  // A Containers that is printed is still read, on lines set close together.
  const full = placeSivPage(sivDocs({ ...SIV_E, summaryRow: 30 })[0]);
  assert.equal(full.summary.containers, 120000);
});

// ── 3. When one reading makes every printed sum agree ─────────────────────────

test('the tablet misread Products and one RET; the second reader read both right: taken, with one note, nothing asked', () => {
  const [pg] = sivDocs(SIV_E).map((d) => page(d));
  const right = clone(pg.placed);
  pg.placed.summary.products += 10000000; // one hundred thousand too high
  pg.placed.empties.rows[0].ret = 20; // the paper prints 0
  const paper = paperWith([pg], [done(pg, right, 91)]);
  assert.equal(paper.form.empties[0].returned, '0');
  assert.equal(String(paper.printed.products), '7880.00');
  assert.deepEqual(open(sivMarks(paper)), [], 'nothing to check');
  const note = readerNotes(paper).find((x) => x.type === 'agreed');
  assert.equal(note.text, 'Taken from the second reading: Products: ₱7,880.00; RET, empties row 1: 0. '
    + 'The two readings differed there, and every printed sum on the paper agrees with these.');
  // The note goes once the person types another value over one of them.
  const typed = { ...paper, form: { ...paper.form, empties: paper.form.empties.map((e) => ({ ...e, returned: '1' })) } };
  assert.equal(readerNotes(typed).find((x) => x.type === 'agreed'), undefined);

  // The tablet's reading is the right one: taken from it, and said so.
  const [pg2] = sivDocs(SIV_E).map((d) => page(d));
  const wrong = clone(pg2.placed);
  wrong.items[0].unit_price = 26000;
  wrong.items[0].amount = 520000;
  const p2 = paperWith([pg2], [done(pg2, wrong, 92)]);
  assert.equal(p2.form.lines[0].unit_price, '250.00');
  assert.deepEqual(open(sivMarks(p2)), []);
  assert.match(readerNotes(p2).find((x) => x.type === 'agreed').text,
    /^Taken from the tablet's reading: Price, item 1: ₱250\.00; Amount, item 1: ₱5,000\.00\./);
});

test('no way makes the sums agree, or more than one does: asked as before', () => {
  // None: the Total both read does not add up whichever price is taken.
  const [pg] = sivDocs(TRUCK.sivB).map((d) => page(d));
  pg.placed.summary.total = 360000;
  const other = clone(pg.placed);
  other.items[0].unit_price = 48500;
  other.items[0].amount = null;
  let paper = paperWith([pg], [done(pg, other, 93)]);
  assert.ok(open(sivMarks(paper)).some((m) => m.type === 'differ' && m.choices.join() === '480.00,485.00'));
  assert.equal(readerNotes(paper).some((x) => x.type === 'agreed'), false);

  // Several: 4 × ₱480.00 and 8 × ₱240.00 both make the printed ₱1,920.00 (no Sub Total read).
  const [pg2] = sivDocs(TRUCK.sivB).map((d) => page(d));
  pg2.placed.sub_total_cases = null;
  const two = clone(pg2.placed);
  two.items[0].cases = 8;
  two.items[0].unit_price = 24000;
  paper = paperWith([pg2], [done(pg2, two, 94)]);
  const asked = open(sivMarks(paper)).filter((m) => m.type === 'differ').map((m) => m.fields[0].split(':').pop()).sort();
  assert.deepEqual(asked, ['cases', 'unit_price']);
  assert.equal(readerNotes(paper).some((x) => x.type === 'agreed'), false);
});

test('a printed sum with no box (Products) is never a thing to check when either reader read it as worked out', () => {
  const [pg] = sivDocs(SIV_E).map((d) => page(d));
  const right = clone(pg.placed);
  pg.placed.summary.products += 10000000;
  // Both read the Total wrong: the sums do not agree whatever is taken, so the sums speak.
  pg.placed.summary.total = 100;
  right.summary.total = 100;
  const paper = paperWith([pg], [done(pg, right, 95)]);
  const marks = open(sivMarks(paper));
  assert.ok(marks.some((m) => m.id === 'sum:total'), 'the Total is still checked');
  assert.equal(marks.some((m) => m.id === 'sum:products'), false, 'Products is not');
  assert.equal(String(paper.printed.products), '7880.00', 'the reading that agrees is kept');
});

test('the sums are checked whole: an item amount, a NET, an EMPTIES total and a cut-off Total each count', () => {
  const v = {
    lines: [{ cases: 2, unit_price: '100.00', discount_per_case: null, amount: '200.00', disc_amount: null }],
    rows: [{ delivered: 3, returned: 1, net: 2, deposit_per_case: '10.00', amount: '20.00' }],
    printed_total: '22…', containers_amount: null, sub_total_cases: 2, products: '200.00', discount: null,
    empties_count: 2, empties_amount: '20.00',
  };
  assert.equal(printedSumsAgree(v).ok, true);
  assert.equal(printedSumsAgree({ ...v, rows: [{ ...v.rows[0], returned: 2 }] }).ok, false, 'NET disagrees');
  assert.equal(printedSumsAgree({ ...v, empties_amount: '30.00' }).ok, false);
  assert.equal(printedSumsAgree({ ...v, printed_total: '23…' }).ok, false, 'a cut-off Total by its digits');
  assert.ok(printedSumsAgree(v).involved.has('empties:0:returned'));
});

test('too many ways to try: nothing is settled by the sums, and it is asked', () => {
  const items = Array.from({ length: 11 }, (_, i) => ({ article: String(900200 + i), desc: 'SAMPLE ITEM', cases: 2, price: '100.00' }));
  const spec = { ...TRUCK.sivB, items, empties: [] };
  const [pg] = sivDocs(spec).map((d) => page(d));
  const other = clone(pg.placed);
  for (const it of other.items) { it.unit_price = 10100; it.amount = null; }
  const j1 = joinSivPages({ pageIds: [pg.id], pages: [{ n: 1, of: 1 }], placed: [pg.placed] });
  const j2 = joinSivPages({ pageIds: [pg.id], pages: [{ n: 1, of: 1 }], placed: [other] });
  const out = mergeJoined(j1, j2);
  assert.equal(out.settled, 0);
  assert.equal(out.differ.length, 11);
  assert.deepEqual(out.agreed, []);
});
