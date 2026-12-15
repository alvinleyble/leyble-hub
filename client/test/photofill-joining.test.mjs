// Papers by photo — joining an SIV's pages by both readers, and a set that can always be
// finished. From a real case: the tablet read page 1 of a two-page SIV's label as
// "Delivery Wo", so that page had no Delivery No and stood as its own paper beside page 2;
// the second reader read the same Delivery No on both, with "1 of 2" and "2 of 2", but was
// only used after the pages were joined. And a set holding only an SIV already entered
// sat on "Nothing left to enter." beside a dead Confirm.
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
import { listSessions, loadSession, saveSession } from '../src/offline/paperPhotos.js';
import { __setTextReader } from '../src/pages/incoming/photo/textReader.js';
import { buildReviewPapers, groupPages } from '../src/pages/incoming/photo/truckloadRead.js';
import { sivMarks } from '../src/pages/incoming/photo/reviewMarks.js';
import {
  canFinish, confirmSession, confirmWaitsOn, newSession, placePage, rebuild, resumeSession, reviewState, setTally,
} from '../src/pages/incoming/photo/photoSession.js';
import { TRUCK, paperRead, sivPages } from './fixtures/syntheticPapers.mjs';

const PhotoFillScreen = (await import('../src/pages/incoming/photo/PhotoFillScreen.jsx')).default;

let n = 0;
const PHOTO_URL = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
function page(doc, over = {}) {
  n += 1;
  return { id: `jn-${n}`, photo: { id: `p${n}`, path: `/photos/${n}.jpg`, url: PHOTO_URL, w: 1800, h: 2600 }, ...placePage(doc), ...over };
}
const sivDocs = (spec) => sivPages(spec).map((p) => paperRead(p));
const clone = (o) => JSON.parse(JSON.stringify(o));
const done = (pg, reading, photoId) => ({ page_id: pg.id, page_kind: 'siv', state: 'done', reading, photo_id: photoId, at: `t${photoId}` });
const seconds = (records, serverOff = false) => ({ records: new Map(records.map((r) => [r.page_id, r])), serverOff });
// The truck came the day before the SIVs' printed date: no day question.
const newSet = (pages) => ({ ...newSession(), day: '2026-12-02', pages });
const sivPapers = (s) => s.papers.filter((p) => p.kind === 'siv');

// SIV A over two pages, as the tablet read them, and what the second reader read: the
// same pages, each read right.
function twoPages() {
  const [p1, p2] = sivDocs(TRUCK.sivA).map((d) => page(d));
  return { p1, p2, r1: clone(p1.placed), r2: clone(p2.placed) };
}

beforeEach(async () => { await __resetMemoryBackend(); });

// ── Joining by both readers ────────────────────────────────────────────────────

test('the tablet read no Delivery No on page 1 and the second reader read it on both: one SIV, and it can be confirmed', async () => {
  const { p1, p2, r1, r2 } = twoPages();
  assert.deepEqual(p1.placed.header.page, { n: 1, of: 2 });
  p1.placed.header.delivery_no = null; // "Delivery Wo:" — the label misread, the number with it

  // Before the second reading: as today, two papers (page 1 has no number to join by).
  let s = rebuild(newSet([p1, p2]));
  assert.equal(sivPapers(s).length, 2);

  // The second reading in: one SIV, both pages, its Delivery No, nothing kept apart.
  s = rebuild(s, seconds([done(p1, r1, 1), done(p2, r2, 2)]));
  const papers = sivPapers(s);
  assert.equal(papers.length, 1, 'one SIV');
  assert.deepEqual(papers[0].pageIds, [p1.id, p2.id]);
  assert.deepEqual(papers[0].pages.map((x) => `${x.n} of ${x.of}`), ['1 of 2', '2 of 2']);
  assert.equal(papers[0].form.delivery_no, '800000101');
  assert.equal(papers[0].apart, null);

  const st = reviewState(s, { truckloads: [] });
  assert.equal(st.clean.length, 1, 'clean');
  assert.ok(st.canConfirm, 'Confirm can enter it');
  const logged = [];
  const out = await confirmSession(s, st, {
    profileKey: 'josie@leyblestore.com',
    logSiv: async (payload) => { logged.push(payload); return { synced: true, truckloadFields: { truckload_id: 7 } }; },
    save: async (next) => next,
    keepPhotos: async () => {},
  });
  assert.equal(out.entered.length, 1);
  assert.equal(logged.length, 1, 'entered once');
  assert.equal(logged[0].delivery_no, '800000101');
  assert.equal(logged[0].items.length, 3, 'every item of page 1');
});

test('the tablet read a Delivery No that cannot be real, or another real one, on page 1: it joins the SIV page 2 names', () => {
  for (const misread of ['80000010', '800000999']) {
    const { p1, p2, r1, r2 } = twoPages();
    p1.placed.header.delivery_no = misread;
    const s = rebuild(newSet([p1, p2]), seconds([done(p1, r1, 1), done(p2, r2, 2)]));
    assert.equal(sivPapers(s).length, 1, `${misread}: one SIV`);
    assert.equal(sivPapers(s)[0].form.delivery_no, '800000101');
  }
});

test('order and timing do not matter: page 2 first, and the second reading arriving late or one page at a time', () => {
  const { p1, p2, r1, r2 } = twoPages();
  p1.placed.header.delivery_no = null;
  // Waiting for the second reading: two papers.
  let s = rebuild(newSet([p2, p1]), seconds([{ page_id: p1.id, page_kind: 'siv', state: 'waiting' }, { page_id: p2.id, page_kind: 'siv', state: 'waiting' }]));
  assert.equal(sivPapers(s).length, 2);
  // Only page 1's reading in: page 2's own number names the SIV, page 1 joins it.
  s = rebuild(s, seconds([done(p1, r1, 1), { page_id: p2.id, page_kind: 'siv', state: 'waiting' }]));
  assert.equal(sivPapers(s).length, 1);
  assert.equal(sivPapers(s)[0].second.state, 'waiting', 'the SIV still waits for page 2\'s reading');
  // Both in, hours later.
  s = rebuild(s, seconds([done(p1, r1, 1), done(p2, r2, 2)]));
  assert.equal(sivPapers(s).length, 1);
  assert.ok(reviewState(s, { truckloads: [] }).canConfirm);
});

test('pages that do not fit stay apart, and the card says why', () => {
  // Page 1 photographed twice, one copy with no Delivery No read: never two "1 of 2" in one SIV.
  const { p1, p2, r1, r2 } = twoPages();
  const again = page(sivDocs(TRUCK.sivA)[0]);
  const rAgain = clone(again.placed);
  again.placed.header.delivery_no = null;
  let s = rebuild(newSet([p1, p2, again]), seconds([done(p1, r1, 1), done(p2, r2, 2), done(again, rAgain, 3)]));
  let papers = sivPapers(s);
  assert.equal(papers.length, 2);
  const lone = papers.find((p) => p.pageIds.includes(again.id));
  assert.deepEqual(lone.pageIds, [again.id]);
  assert.deepEqual(lone.apart, { number: '800000101', n: 1, of: 2, why: 'page-here' });
  const mark = sivMarks(lone).find((m) => m.type === 'apart');
  assert.match(mark.text, /The second reader read Delivery No 800000101 on this photo, but it is not put with SIV 800000101: SIV 800000101 already has its page 1 of 2 here\./);

  // A page that says "1 of 3" does not join an SIV of two pages.
  const { p1: q1, p2: q2, r1: s1, r2: s2 } = twoPages();
  q1.placed.header.delivery_no = null;
  q1.placed.header.page = { n: 1, of: 3 };
  s1.header.page = { n: 1, of: 3 };
  s = rebuild(newSet([q1, q2]), seconds([done(q1, s1, 1), done(q2, s2, 2)]));
  papers = sivPapers(s);
  assert.equal(papers.length, 2);
  assert.equal(papers.find((p) => p.pageIds.includes(q1.id)).apart.why, 'of-differs');
});

test('the tablet read a real number and the second reader another, with no page of that SIV here: it stays where the tablet put it', () => {
  const [pg] = sivDocs(TRUCK.sivB).map((d) => page(d));
  const r = clone(pg.placed);
  r.header.delivery_no = '800000777';
  const g = groupPages([pg], { [pg.id]: { delivery_no: '800000777', page: { n: 1, of: 1 } } });
  assert.equal(g.sivs.length, 1);
  assert.equal(g.sivs[0].key, 'siv:800000102');
  assert.equal(g.sivs[0].apart, undefined);
});

test('with the second reader off, joining is as today', () => {
  const { p1, p2 } = twoPages();
  p1.placed.header.delivery_no = null;
  const off = (pg) => ({ page_id: pg.id, page_kind: 'siv', state: 'off' });
  const s = rebuild(newSet([p1, p2]), seconds([off(p1), off(p2)], true));
  assert.equal(sivPapers(s).length, 2);
  assert.deepEqual(groupPages([p1, p2].map((p) => ({ id: p.id, kind: 'siv', placed: p.placed }))).sivs.length, 2);
});

test('the person\'s work on the page that held the items is carried onto the joined SIV', () => {
  const { p1, p2, r1, r2 } = twoPages();
  p1.placed.header.delivery_no = null;
  const waiting = (pg) => ({ page_id: pg.id, page_kind: 'siv', state: 'waiting' });
  let s = rebuild(newSet([p1, p2]), seconds([waiting(p1), waiting(p2)]));
  const items = sivPapers(s).find((p) => p.pageIds.includes(p1.id));
  // 2 cases of the first item typed as BO under Returns, before the second reading came in.
  s = {
    ...s,
    papers: s.papers.map((p) => (p.id !== items.id ? p : {
      ...p, form: { ...p.form, full_rows: [{ _key: 'f1', line_key: p.form.lines[0]._key, cases: '2', kind: 'bo' }] },
    })),
  };
  s = rebuild(s, seconds([done(p1, r1, 1), done(p2, r2, 2)]));
  const joined = sivPapers(s)[0];
  assert.equal(sivPapers(s).length, 1);
  assert.equal(joined.form.lines.find((l) => l.article_no === '900101').bo_cases, '2');
});

test('a second reading that stops, or is asked again, keeps every value the person typed: empties rows and added rows too', () => {
  const pgs = sivDocs(TRUCK.sivA).map((d) => page(d));
  const at = (state, n) => seconds(pgs.map((pg) => ({ page_id: pg.id, page_kind: 'siv', state, why: state === 'stopped' ? 'unusable' : null, at: `t${n}` })));
  let s = rebuild(newSet(pgs), at('stopped', 1));
  const p0 = sivPapers(s)[0];
  assert.ok(p0.form.empties.length > 0, 'the made-up SIV has an empties block');
  const typed = {
    ...p0,
    form: {
      ...p0.form,
      empties: [{ ...p0.form.empties[0], delivered: '77' }, ...p0.form.empties.slice(1),
        { ...p0.form.empties[0], _key: 'added-row', code: '999', delivered: '5', returned: '0' }],
      lines: [...p0.form.lines, { ...p0.form.lines[0], _key: 'added-line', article_no: '900104', cases: '3' }],
    },
  };
  s = { ...s, papers: s.papers.map((p) => (p.id === p0.id ? typed : p)) };
  // "Try again": waiting, then stopped again — each a rebuild.
  s = rebuild(s, at('waiting', 2));
  s = rebuild(s, at('stopped', 3));
  const after = sivPapers(s)[0];
  assert.equal(after.form.empties[0].delivered, '77');
  assert.equal(after.form.empties.at(-1).code, '999');
  assert.equal(after.form.empties.length, p0.form.empties.length + 1);
  assert.equal(after.form.lines.at(-1).article_no, '900104');
  assert.equal(after.form.lines.length, p0.form.lines.length + 1);
});

test('a set an older build saved, split in two, joins by itself once opened with its second readings', async () => {
  const { p1, p2, r1, r2 } = twoPages();
  p1.placed.header.delivery_no = null;
  // As the older build saved it: papers joined by the tablet alone, no second heads.
  const old = { ...newSet([p1, p2]), papers: buildReviewPapers([p1, p2]).papers };
  delete old.secondHeads;
  assert.equal(old.papers.length, 2);
  await saveSession(old);

  // Opened: resumed with nothing at hand (still two), then rebuilt as the screen does once
  // the second readings load.
  let s = resumeSession(await loadSession(old.id));
  assert.equal(sivPapers(s).length, 2);
  s = rebuild(s, seconds([done(p1, r1, 1), done(p2, r2, 2)]));
  assert.equal(sivPapers(s).length, 1);
  assert.ok(reviewState(s, { truckloads: [] }).canConfirm);
  // What the second reader read at the top of each page stays with the set: a rebuild
  // without the readings at hand (a page removed, a reading finished) keeps them joined.
  await saveSession(s);
  s = rebuild(resumeSession(await loadSession(old.id)));
  assert.equal(sivPapers(s).length, 1);
});

test('an entered SIV never moves, whatever the second reading says afterwards', () => {
  const { p1, p2, r1, r2 } = twoPages();
  p1.placed.header.delivery_no = null;
  let s = rebuild(newSet([p1, p2]));
  const two = sivPapers(s).find((p) => p.pageIds.includes(p2.id));
  s = { ...s, papers: s.papers.map((p) => (p.id === two.id ? { ...p, entered: { at: 'x', dest: {} } } : p)) };
  s = rebuild(s, seconds([done(p1, r1, 1), done(p2, r2, 2)]));
  const after = sivPapers(s).find((p) => p.pageIds.includes(p2.id));
  assert.deepEqual(after.pageIds, [p2.id], 'the entered SIV keeps its pages');
  assert.ok(after.entered);
});

// ── Why Confirm waits, and what a set holds when it closes ─────────────────────

test('a blocked Confirm says what it waits on; a half SIV names its missing page', () => {
  const [half] = sivDocs(TRUCK.sivA).map((d) => page(d));
  const s = rebuild(newSet([half]));
  const st = reviewState(s, { truckloads: [] });
  assert.equal(st.canConfirm, false);
  assert.deepEqual(confirmWaitsOn(st), ['SIV 800000101: page 2 of 2 is not here.']);

  const waitingSecond = rebuild(newSet([half]), seconds([{ page_id: half.id, page_kind: 'siv', state: 'waiting' }]));
  assert.deepEqual(confirmWaitsOn(reviewState(waitingSecond, { truckloads: [] })), ['SIV 800000101: waiting for its second reading.']);
  const stopped = rebuild(newSet([half]), seconds([{ page_id: half.id, page_kind: 'siv', state: 'stopped', why: 'limit' }]));
  assert.deepEqual(confirmWaitsOn(reviewState(stopped, { truckloads: [] })), ['SIV 800000101: its second reading stopped. Tap “Try again”, or “Go on without the second reading”.']);

  // Several waiting: the stopped reading first, then the missing page, then the rest.
  const b1 = page(sivDocs(TRUCK.sivB)[0]);
  const b2 = page(sivDocs(TRUCK.sivOther)[0]);
  const mixed = rebuild(newSet([half, b1, b2]), seconds([
    done(half, clone(half.placed), 1),
    { page_id: b1.id, page_kind: 'siv', state: 'waiting' },
    { page_id: b2.id, page_kind: 'siv', state: 'stopped', why: 'limit' },
  ]));
  const lines = confirmWaitsOn(reviewState(mixed, { truckloads: [] }));
  assert.match(lines[0], /^SIV 800000199: its second reading stopped/);
  assert.match(lines[1], /^SIV 800000101: page 2 of 2 is not here/);
  assert.match(lines[2], /^SIV 800000102: waiting for its second reading/);
});

test('a set holding only an SIV already entered can be finished; the tally says what stays and what goes', () => {
  const [pg] = sivDocs(TRUCK.sivB).map((d) => page(d));
  const s = rebuild(newSet([pg]));
  const st = reviewState(s, { truckloads: [], findDuplicate: (k) => (k === '800000102' ? { delivery_no: '800000102' } : null) });
  assert.equal(st.toEnter.length, 0);
  assert.equal(st.canConfirm, false);
  assert.ok(canFinish(s, st));
  const t = setTally(s, st);
  assert.equal(t.entered.length, 0);
  assert.equal(t.leftOut.length, 1);
  assert.deepEqual(t.discard.map((x) => x.id), [pg.id]);
});

// ── On screen ─────────────────────────────────────────────────────────────────

let reads = {};
let picked = [];
let removed = [];
let saved = {};
const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
async function until(pred, tries = 80) {
  for (let i = 0; i < tries; i += 1) {
    if (pred()) return;
    await settle(20);
  }
  throw new Error('waited too long');
}
function photo(name, doc) {
  const path = `/data/files/photos/${name}.jpg`;
  if (doc) reads[path] = doc;
  return { id: name, path, url: PHOTO_URL, thumbUrl: null, w: 1800, h: 2600 };
}

async function screenSetup() {
  saved = { get: api.get, post: api.post, request: api.request };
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
  api.request = async (path, opts = {}) => ({ id: 900, ...(opts.body ? JSON.parse(opts.body) : {}), truckload_id: 41 });
}
afterEach(() => {
  markOnline();
  __setSecondReadingIo(null);
  if (saved.get) Object.assign(api, saved);
  saved = {};
  __setTextReader(null);
  localStorage.clear();
});

function mount(props) {
  const closed = { n: 0 };
  const view = render(React.createElement(ToastProvider, null, React.createElement(PhotoFillScreen, {
    truckloads: [{ id: 41, received_at: '2026-12-02', status: 'incomplete', sivs: [], client_keys: [] }],
    onClose: () => { closed.n += 1; }, onChanged: async () => {}, ...props,
  })));
  view.closed = closed;
  view.$ = (id) => view.container.querySelector(`[data-testid="${id}"]`);
  view.$$ = (id) => view.all(`[data-testid="${id}"]`);
  return view;
}
const readingDone = (view) => () => view.$$('photofill-page').length > 0
  && view.$$('photofill-page').every((p) => !['waiting', 'reading'].includes(p.dataset.state));

test('on screen: an SIV already entered says when, and Finish closes the set in place of a dead Confirm', async () => {
  await screenSetup();
  const view = mount({
    findDuplicate: () => (k) => (k === '800000102'
      ? { delivery_no: '800000102', _entered: 'Dec 12, 2026', _where: 'on the truck of Dec 11, 2026' } : null),
  });
  await settle();
  picked = [photo('dup', sivDocs(TRUCK.sivB)[0])];
  view.click(view.$('photofill-pick'));
  await until(readingDone(view));
  await settle();
  assert.match(view.$('photofill-left-out').textContent, /Already entered on Dec 12, 2026 \(SIV 800000102, on the truck of Dec 11, 2026\)\. Left out, so it is not entered twice/);
  assert.equal(view.$('photofill-confirm'), null, 'no dead Confirm');
  assert.ok(view.$('photofill-finish'), 'Finish in its place');
  assert.match(view.$('photofill-summary').textContent, /Nothing left to enter\. 1 SIV left out\. Finish closes this set: 1 photo kept with no SIV is thrown away\./);
  assert.equal((await listSessions()).length, 1);

  view.click(view.$('photofill-finish'));
  await until(() => Boolean(view.$('photofill-result')));
  assert.match(view.$('photofill-result').textContent, /This set is finished\./);
  assert.match(view.$('photofill-result-finished').textContent, /It entered no SIV\. 1 photo kept with no SIV was thrown away\./);
  assert.equal(view.$('photofill-result-left-out').textContent,
    'Left out — not enteredSIV 800000102: already entered on Dec 12, 2026, on the truck of Dec 11, 2026. Not entered twice.');
  assert.equal((await listSessions()).length, 0, 'the set is gone from the device');
  assert.deepEqual(removed, ['/data/files/photos/dup.jpg']);
  view.unmount();
});

test('on screen: a half SIV blocks Confirm and the bar names the missing page', async () => {
  await screenSetup();
  const view = mount({ findDuplicate: () => () => null });
  await settle();
  picked = [photo('half', sivDocs(TRUCK.sivA)[0])];
  view.click(view.$('photofill-pick'));
  await until(readingDone(view));
  await settle();
  assert.ok(view.$('photofill-confirm').disabled);
  assert.equal(view.$('photofill-finish'), null);
  assert.match(view.$('photofill-waits-on').textContent, /SIV 800000101: page 2 of 2 is not here\./);
  view.unmount();
});

test('on screen: "Throw these photos away" after an SIV was entered says it stays, and keeps its photo', async () => {
  await screenSetup();
  const view = mount({ findDuplicate: () => () => null });
  await settle();
  picked = [photo('b', sivDocs(TRUCK.sivB)[0]), photo('half', sivDocs(TRUCK.sivA)[0])];
  view.click(view.$('photofill-pick'));
  await until(readingDone(view));
  await settle();
  view.unmount();
  await settle(400); // past the save on leaving
  // Enter the clean one, as Confirm does; the half SIV stays behind.
  const held = (await listSessions())[0];
  const s = await loadSession(held.id);
  const b = s.papers.find((p) => p.form.delivery_no === '800000102');
  await saveSession({ ...s, papers: s.papers.map((p) => (p.id === b.id ? { ...p, entered: { at: 'x', dest: {} } } : p)) });

  const again = mount({ sessionId: held.id, findDuplicate: () => () => null });
  await until(() => Boolean(again.$('photofill-discard-open')));
  again.click(again.$('photofill-discard-open'));
  await settle();
  assert.match(again.$('photofill-discard-question').textContent, /Throw away the 1 photo not kept with an entered SIV\?/);
  assert.match(again.$('photofill-discard-words').textContent,
    /This set already entered 1 SIV \(800000102\)\. It stays entered, with its photos\. 1 SIV not entered goes with the photos\./);
  again.click(again.$('photofill-discard-yes'));
  await settle(80);
  assert.equal(again.closed.n, 1);
  assert.deepEqual(removed, ['/data/files/photos/half.jpg'], 'the entered SIV\'s photo is kept');
  assert.equal((await listSessions()).length, 0);
  again.unmount();
});

test('on screen: a second reading that stopped is named as stopped, not as waiting, with what to tap', async () => {
  await screenSetup();
  // Opening the screen asks once more; the second reader answers "unusable" again.
  __setSecondReadingIo({
    online: () => true, readBytes: async () => new Blob(['x']),
    request: async (path) => (path.endsWith('/reading') ? { no_reading: 'unusable' } : { id: 77 }),
  });
  const [pg] = sivDocs(TRUCK.sivB).map((d) => page(d));
  const s = rebuild(newSet([pg]));
  await saveSession(s);
  await nativeStore.setJson(SECOND_READER_OFF_KEY, false);
  await nativeStore.setJson(`${SECOND_READING_PREFIX}${pg.id}`, { page_id: pg.id, session_id: s.id, page_kind: 'siv', state: 'stopped', why: 'unusable', photo_id: 77, at: 't1' });
  const view = mount({ sessionId: s.id, findDuplicate: () => () => null });
  await until(() => view.$('review-second-waiting')?.dataset.state === 'stopped' && view.$('photofill-waits-on'));
  assert.equal(view.$('review-second-waiting').dataset.state, 'stopped');
  assert.match(view.$('photofill-summary').textContent, /The second reading of 1 SIV stopped\./);
  assert.doesNotMatch(view.$('photofill-summary').textContent, /Waiting/);
  assert.equal(view.$('photofill-waits-on').textContent, 'SIV 800000102: its second reading stopped. Tap “Try again”, or “Go on without the second reading”.');
  assert.ok(view.$('photofill-confirm').disabled);
  view.unmount();
});
