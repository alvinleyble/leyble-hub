// Papers by photo — the second reader: each read page goes to the server, which keeps its
// photo and reads an SIV page a second time; the two readings are put together on the
// paper. Covers the three outcomes of putting two readings together, waiting with no
// connection and finishing when it is back, the reader off (and an older server), a
// reading that stopped, and the photo ids each SIV carries at Confirm.
// No real reader and no real server: stand-ins only. Every number is invented.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { __resetMemoryBackend, nativeStore } from '../src/offline/nativeStore.js';
import { SECOND_READER_OFF_KEY } from '../src/offline/keys.js';
import { saveSession } from '../src/offline/paperPhotos.js';
import {
  __setSecondReadingIo, discardServerPhotos, loadSeconds, retrySecondReadings, runSecondReadings,
} from '../src/offline/secondReadings.js';
import { buildReviewPapers, joinSivPages } from '../src/pages/incoming/photo/truckloadRead.js';
import { mergeJoined, sameKey, secondFor, sumsAddUp } from '../src/pages/incoming/photo/secondRead.js';
import { chooseValue, sivMarks } from '../src/pages/incoming/photo/reviewMarks.js';
import {
  applyAnswers, confirmSession, newSession, placePage, rebuild, reviewState,
} from '../src/pages/incoming/photo/photoSession.js';
import { TRUCK, manifestPage, paperRead, sivPages } from './fixtures/syntheticPapers.mjs';

const PhotoFillScreen = (await import('../src/pages/incoming/photo/PhotoFillScreen.jsx')).default;

let n = 0;
const PHOTO_URL = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
function page(doc, over = {}) {
  n += 1;
  return { id: `sr-${n}`, photo: { id: `p${n}`, path: `/photos/${n}.jpg`, url: PHOTO_URL, w: 1800, h: 2600 }, ...placePage(doc), ...over };
}
const sivDocs = (spec) => sivPages(spec).map((p) => paperRead(p));
const clone = (o) => JSON.parse(JSON.stringify(o));
// The second reader's reading of a page: the device's own, changed where it read otherwise.
const secondOf = (pg, change = (p) => p) => change(clone(pg.placed));
const done = (pg, reading, photoId) => ({ page_id: pg.id, page_kind: pg.kind, state: 'done', reading, photo_id: photoId, at: `t${photoId}` });
const seconds = (records, serverOff = false) => ({ records: new Map(records.map((r) => [r.page_id, r])), serverOff });
const paperWith = (pages, recs) => buildReviewPapers(pages, [], seconds(recs)).papers[0];
const open = (marks) => marks.filter((m) => !m.resolved);
// The truck came the day before the SIVs' printed date: no day question.
const newSet = () => ({ ...newSession(), day: '2026-12-02' });

beforeEach(async () => { await __resetMemoryBackend(); });
afterEach(() => { __setSecondReadingIo(null); });

// ── Putting two readings together ──────────────────────────────────────────────

test('the same value read by both is filled with no mark — compared as values, 641 and 641.00 alike', () => {
  assert.equal(sameKey('unit_price', '641'), sameKey('unit_price', '641.00'));
  assert.equal(sameKey('discount_per_case', '-5.00'), sameKey('discount_per_case', '5'));
  assert.equal(sameKey('load_no', '0005550001'), sameKey('load_no', '5550001'));
  assert.notEqual(sameKey('unit_price', '641.00'), sameKey('unit_price', '614.00'));

  const [pg] = sivDocs(TRUCK.sivB).map((d) => page(d));
  const paper = paperWith([pg], [done(pg, secondOf(pg), 1)]);
  assert.equal(paper.second.state, 'both');
  assert.deepEqual(paper.differ, {});
  assert.deepEqual(open(sivMarks(paper)), []);
  assert.equal(paper.form.printed_total, '3500.00');
});

test('they differ, and the paper\'s own sums say which: taken with no mark, whichever reader had it right', () => {
  // The device read item 2's price wrong; the second reader read it right.
  const [pg] = sivDocs(TRUCK.sivB).map((d) => page(d));
  const right = secondOf(pg);
  pg.placed.items[1].unit_price = 26000;
  pg.placed.items[1].amount = null;
  let paper = paperWith([pg], [done(pg, right, 2)]);
  assert.equal(paper.form.lines[1].unit_price, '200.00', 'the value that makes the Total add up');
  assert.deepEqual(paper.differ, {});
  assert.deepEqual(open(sivMarks(paper)), []);

  // The other way round: the second reader misread a case count.
  const [pg2] = sivDocs(TRUCK.sivB).map((d) => page(d));
  paper = paperWith([pg2], [done(pg2, secondOf(pg2, (p) => { p.items[0].cases = 7; p.items[0].amount = null; return p; }), 3)]);
  assert.equal(paper.form.lines[0].cases, '4');
  assert.deepEqual(open(sivMarks(paper)), []);

  // Only one of them read it, and the sums settle it.
  const [pg3] = sivDocs(TRUCK.sivB).map((d) => page(d));
  const full = secondOf(pg3);
  pg3.placed.items[0].unit_price = null;
  pg3.placed.items[0].amount = null;
  paper = paperWith([pg3], [done(pg3, full, 4)]);
  assert.equal(paper.form.lines[0].unit_price, '480.00');
  assert.deepEqual(open(sivMarks(paper)), [], 'no "could not be read" mark either');

  assert.equal(sumsAddUp({ printed_total: '3500.00', containers_amount: null, lines: [
    { cases: '4', unit_price: '480.00', discount_per_case: null }, { cases: '8', unit_price: '200.00', discount_per_case: '2.50' },
  ] }), true);
});

test('they differ and nothing settles it: one check mark on that box, the two values to tap, or another typed', () => {
  const [pg] = sivDocs(TRUCK.sivB).map((d) => page(d));
  const paper = paperWith([pg], [done(pg, secondOf(pg, (p) => { p.header.load_no = '5550007'; return p; }), 5)]);
  const marks = open(sivMarks(paper));
  assert.equal(marks.length, 1);
  const [m] = marks;
  assert.equal(m.type, 'differ');
  assert.equal(m.level, 'check');
  assert.deepEqual(m.fields, ['load_no']);
  assert.deepEqual(m.choices, ['5550001', '5550007']);
  assert.equal(m.text, 'Load No: check it on the paper.');
  assert.doesNotMatch(m.text, /claude|anthropic|gemini|gpt|model/i);

  // Tapping the value already in the box settles it.
  assert.deepEqual(open(sivMarks(chooseValue(paper, 'load_no', '5550001'))), []);
  // Tapping the other puts it in the box.
  const other = chooseValue(paper, 'load_no', '5550007');
  assert.equal(other.form.load_no, '5550007');
  assert.deepEqual(open(sivMarks(other)), []);
  // Typing another value settles it too.
  assert.deepEqual(open(sivMarks({ ...paper, form: { ...paper.form, load_no: '5550002' } })), []);

  // Only the second reader read the payment terms: one value to tap.
  const [pg2] = sivDocs(TRUCK.sivB).map((d) => page(d));
  const terms = secondOf(pg2);
  pg2.placed.header.terms_days = null;
  const p2 = paperWith([pg2], [done(pg2, terms, 6)]);
  const [t] = open(sivMarks(p2));
  assert.deepEqual([t.type, t.choices], ['differ', ['7']]);
  assert.equal(p2.form.payment_terms_days, '7');

  // A price both read differently with no printed sum read that it feeds (the item's
  // Amount, Products, the Total): the sums cannot say which.
  const [pg3] = sivDocs(TRUCK.sivB).map((d) => page(d));
  const unreadSums = (p) => { p.items[0].amount = null; p.summary.total = null; p.summary.products = null; return p; };
  unreadSums(pg3.placed);
  const p3 = paperWith([pg3], [done(pg3, secondOf(pg3, (p) => { p.items[0].unit_price = 48500; return p; }), 7)]);
  assert.ok(open(sivMarks(p3)).some((mk) => mk.type === 'differ' && mk.choices.join() === '480.00,485.00'));
});

test('what the person typed before the second reading came in stays as typed', () => {
  const [pg] = sivDocs(TRUCK.sivB).map((d) => page(d));
  const waiting = buildReviewPapers([pg], [], seconds([])).papers;
  assert.equal(waiting[0].second.state, 'waiting');
  const typed = [{ ...waiting[0], form: { ...waiting[0].form, load_no: '5550003' }, accepted: { 'x': true } }];
  const after = buildReviewPapers([pg], typed, seconds([done(pg, secondOf(pg, (p) => { p.header.load_no = '5550007'; return p; }), 8)])).papers[0];
  assert.equal(after.second.state, 'both');
  assert.equal(after.form.load_no, '5550003');
  assert.equal(after.differ.load_no, undefined);
  assert.deepEqual(after.accepted, { x: true });
});

// ── Waiting, off, stopped ─────────────────────────────────────────────────────

function fakeServer({ reading = (pg) => secondOf(pg), uploadStatus = null, noReading = null } = {}) {
  const calls = [];
  let id = 100;
  return {
    calls,
    request: async (path, opts = {}) => {
      calls.push({ path, method: opts.method || 'GET', binary: opts.body instanceof Blob });
      if (path.startsWith('/incoming/photos?')) {
        if (uploadStatus) throw Object.assign(new Error('refused'), { status: uploadStatus });
        id += 1;
        return { id };
      }
      const m = /^\/incoming\/photos\/(\d+)\/reading$/.exec(path);
      if (m) {
        if (noReading) return { photo_id: Number(m[1]), reading: null, no_reading: noReading, error: 'words' };
        return { photo_id: Number(m[1]), reading: reading() };
      }
      return {};
    },
  };
}

test('no connection: the device\'s reading shows at once, the paper waits, and it finishes by itself when the line is back', async () => {
  const [pg] = sivDocs(TRUCK.sivB).map((d) => page(d));
  const session = rebuild({ ...newSet(),pages: [pg] });
  let online = false;
  const server = fakeServer({ reading: () => secondOf(pg) });
  __setSecondReadingIo({
    online: () => online, sessions: async () => [session], request: server.request,
    readBytes: async () => new Blob(['jpeg'], { type: 'image/jpeg' }),
  });

  await runSecondReadings();
  assert.equal(server.calls.length, 0, 'nothing is tried with no connection');
  let s = rebuild(session, await loadSeconds());
  assert.equal(s.papers[0].second.state, 'waiting');
  assert.equal(s.papers[0].form.delivery_no, '800000102', 'the device\'s reading is there');
  let st = reviewState(matchedAll(s), {});
  assert.equal(st.waitingSecond.length, 1);
  assert.equal(st.canConfirm, false, 'Confirm waits');

  // The line drops mid-send: the photo kept so far is remembered and nothing is lost.
  online = true;
  const flaky = server.request;
  let dropped = false;
  __setSecondReadingIo({ request: async (path, opts) => {
    if (path.endsWith('/reading') && !dropped) { dropped = true; throw new TypeError('Failed to fetch'); }
    return flaky(path, opts);
  } });
  await runSecondReadings();
  let rec = (await loadSeconds()).records.get(pg.id);
  assert.equal(rec.state, 'waiting');
  assert.equal(rec.photo_id, 101);

  // Back: sent again by itself (the drain loop and the `online` event call this).
  await runSecondReadings();
  rec = (await loadSeconds()).records.get(pg.id);
  assert.equal(rec.state, 'done');
  assert.equal(server.calls.filter((c) => c.path.startsWith('/incoming/photos?')).length, 1, 'the photo is sent once');
  assert.ok(server.calls[0].binary, 'the photo goes as it is');
  s = rebuild(s, await loadSeconds());
  st = reviewState(matchedAll(s), {});
  assert.equal(st.waitingSecond.length, 0);
  assert.equal(st.canConfirm, true);
});

test('reader off on the server — or an older server with no such route — the papers stand on the device\'s reading as today', async () => {
  for (const setup of [{ noReading: 'off' }, { uploadStatus: 404 }]) {
    await __resetMemoryBackend();
    const [pg] = sivDocs(TRUCK.sivB).map((d) => page(d));
    const session = rebuild({ ...newSet(),pages: [pg] });
    const server = fakeServer(setup);
    __setSecondReadingIo({ online: () => true, sessions: async () => [session], request: server.request, readBytes: async () => new Blob(['x']) });
    await runSecondReadings();
    const sec = await loadSeconds();
    assert.equal(sec.records.get(pg.id).state, 'off');
    assert.equal(sec.serverOff, true);
    const s = rebuild(session, sec);
    assert.equal(s.papers[0].second.state, 'off');
    assert.deepEqual(s.papers[0].differ, {});
    assert.equal(reviewState(matchedAll(s), {}).canConfirm, true);
  }
  // Once the server has said so, a new set does not wait for it, connection or none.
  const [pg] = sivDocs(TRUCK.sivA).map((d) => page(d));
  const s = rebuild({ ...newSet(),pages: [pg] }, await loadSeconds());
  assert.equal(s.papers[0].second.state, 'off');
});

test('limit reached, key refused or an answer that cannot be used: the paper keeps waiting, says why, and nothing loops', async () => {
  for (const why of ['limit', 'key_refused', 'unusable']) {
    await __resetMemoryBackend();
    const [pg] = sivDocs(TRUCK.sivB).map((d) => page(d));
    const session = rebuild({ ...newSet(),pages: [pg] });
    const server = fakeServer({ noReading: why });
    __setSecondReadingIo({ online: () => true, sessions: async () => [session], request: server.request, readBytes: async () => new Blob(['x']) });
    await runSecondReadings();
    await runSecondReadings();
    await runSecondReadings();
    assert.equal(server.calls.filter((c) => c.path.endsWith('/reading')).length, 1, `${why}: asked once`);
    const sec = await loadSeconds();
    const s = rebuild(session, sec);
    assert.deepEqual([s.papers[0].second.state, s.papers[0].second.why], ['stopped', why]);
    assert.equal(reviewState(matchedAll(s), {}).canConfirm, false);
    assert.equal(sec.serverOff, false);
    // Asked again only when the person taps Try again (or opens the screen again).
    await retrySecondReadings([pg.id]);
    await runSecondReadings();
    assert.equal(server.calls.filter((c) => c.path.endsWith('/reading')).length, 2);
  }
});

test('a set thrown away takes its photos off the server, except one another page still uses', async () => {
  const pages = sivDocs(TRUCK.sivA).map((d) => page(d));
  const deleted = [];
  api.del = async (path) => { deleted.push(path); return { discarded: true }; };
  for (const [pg, id] of [[pages[0], 11], [pages[1], 12]]) {
    await nativeStore.setJson(`v25.secondread.${pg.id}`, done(pg, secondOf(pg), id));
  }
  await discardServerPhotos([pages[0].id], [pages[1].id]);
  assert.deepEqual(deleted, ['/incoming/photos/11']);
  assert.equal((await loadSeconds()).records.has(pages[0].id), false);
});

// ── Confirm ───────────────────────────────────────────────────────────────────

const matchedAll = (s) => applyAnswers(s, { '900101': 1, '900102': 2, '900103': 3, '900104': 4 });

test('at Confirm each SIV carries the ids of its kept photos, and the load manifest\'s go with its SIV, on the local-first path', async () => {
  const manifest = page(paperRead(manifestPage(TRUCK.manifest)));
  const a = sivDocs(TRUCK.sivA).map((d) => page(d));
  const b = sivDocs(TRUCK.sivB).map((d) => page(d));
  const all = [manifest, ...a, ...b];
  const ids = new Map(all.map((pg, i) => [pg.id, 300 + i]));
  const recs = all.map((pg) => (pg.kind === 'siv' ? done(pg, secondOf(pg), ids.get(pg.id))
    : { page_id: pg.id, page_kind: 'manifest', state: 'done', photo_id: ids.get(pg.id), at: 'm' }));
  const s = matchedAll(rebuild({ ...newSet(),pages: all }, seconds(recs)));
  const st = reviewState(s, {});
  assert.equal(st.canConfirm, true);
  const payloads = [];
  await confirmSession(s, st, {
    profileKey: 'josie@leyblestore.com',
    logSiv: async (payload, target) => { payloads.push(payload); return { synced: false, deliveryRef: `1A-DEL-0000${payloads.length}`, truckloadFields: { truckload_key: target.client_key } }; },
    save: async (next) => next,
    keepPhotos: async () => {},
    photoIdOf: (id) => recs.find((r) => r.page_id === id)?.photo_id ?? null,
  });
  const byNo = new Map(payloads.map((p) => [p.delivery_no, p]));
  assert.deepEqual(byNo.get('800000101').photo_ids, a.map((pg) => ids.get(pg.id)));
  assert.deepEqual(byNo.get('800000102').photo_ids, b.map((pg) => ids.get(pg.id)));
  assert.deepEqual(byNo.get('800000101').manifest_photo_ids, [ids.get(manifest.id)]);
  assert.equal(byNo.get('800000102').manifest_photo_ids, undefined);

  // With nothing kept on the server (reader off, no connection) the SIV is entered as before.
  const plain = [];
  const s2 = matchedAll(rebuild({ ...newSet(),pages: sivDocs(TRUCK.sivB).map((d) => page(d)) }, seconds([], true)));
  await confirmSession(s2, reviewState(s2, {}), {
    profileKey: 'x', logSiv: async (p) => { plain.push(p); return { synced: true, truckloadFields: {} }; },
    save: async (next) => next, keepPhotos: async () => {},
  });
  assert.equal('photo_ids' in plain[0], false);
});

// ── On screen ────────────────────────────────────────────────────────────────

const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
async function until(pred, tries = 80) {
  for (let i = 0; i < tries; i += 1) {
    if (pred()) return;
    await settle(20);
  }
  throw new Error('waited too long');
}

test('on screen: a paper waiting for its second reading says so, Confirm waits, and a value read two ways is tapped', async () => {
  const saved = { get: api.get };
  api.get = async (path) => (path === '/products' ? [] : []);
  try {
    const [pg] = sivDocs(TRUCK.sivB).map((d) => page(d));
    const session = { ...newSet(),pages: [pg] };
    await saveSession(rebuild(session));
    let online = false;
    const server = fakeServer({ reading: () => secondOf(pg, (p) => { p.header.load_no = '5550007'; return p; }) });
    __setSecondReadingIo({ online: () => online, request: server.request, readBytes: async () => new Blob(['x']) });

    const view = render(React.createElement(ToastProvider, null, React.createElement(PhotoFillScreen, {
      sessionId: session.id, truckloads: [], findDuplicate: () => () => null, onClose: () => {}, onChanged: async () => {},
    })));
    const $ = (id) => view.container.querySelector(`[data-testid="${id}"]`);
    await until(() => $('review-second-waiting'));
    assert.equal($('review-second-waiting').textContent, 'Waiting for the second reading.');
    assert.equal($('review-paper-status').textContent, 'Waiting');
    assert.match($('photofill-summary').textContent, /Waiting for the second reading of 1 SIV/);
    assert.equal($('photofill-confirm').disabled, true);

    online = true;
    await act(async () => { await runSecondReadings(); });
    await until(() => !$('review-second-waiting') && $('review-mark-choices'));
    const choices = [...view.container.querySelectorAll('[data-testid="review-mark-choice"]')];
    assert.deepEqual(choices.map((c) => c.textContent), ['5550001', '5550007']);
    assert.equal($('photofill-confirm').disabled, true, 'the mark stands in the way');
    view.click(choices[1]);
    await until(() => !$('review-mark-choices'));
    assert.equal($('photofill-confirm').disabled, false);
    assert.match(view.container.textContent, /Load No 5550007/);
    assert.doesNotMatch(view.container.textContent, /claude|anthropic|opus/i);
    view.unmount();
  } finally {
    Object.assign(api, saved);
  }
});

test('the reader known off: the screen shows no waiting at all', async () => {
  await nativeStore.setJson(SECOND_READER_OFF_KEY, true);
  const [pg] = sivDocs(TRUCK.sivB).map((d) => page(d));
  assert.equal(secondFor({ pageIds: [pg.id], placed: [pg.placed] }, new Map(), { serverOff: true }).state, 'off');
  const sec = await loadSeconds();
  assert.equal(sec.serverOff, true);
});

test('merging needs every page for the sums: with a page missing nothing is settled by them', () => {
  const [b] = sivDocs(TRUCK.sivB).map((d) => page(d));
  const g = { pageIds: [b.id], pages: [{ id: b.id, n: 1, of: 1 }], placed: [b.placed] };
  const other = clone(b.placed);
  other.items[0].unit_price += 1000;
  other.items[0].amount = null;
  const j1 = joinSivPages(g);
  const j2 = joinSivPages({ ...g, placed: [other] });
  assert.equal(mergeJoined(j1, j2, { allPages: true }).settled, 1, 'every page here: the Total settles it');
  const out = mergeJoined(j1, j2, { allPages: false });
  assert.equal(out.settled, 0);
  assert.deepEqual(out.differ.map((d) => d.field), ['unit_price']);
  // A paper built from one page of two knows a page is missing: the price stays marked.
  const a = sivDocs(TRUCK.sivA).map((d) => page(d));
  const second = clone(a[1].placed);
  second.items[0].unit_price += 1000;
  second.items[0].amount = null;
  const paper = paperWith([a[1]], [done(a[1], second, 9)]);
  assert.ok(open(sivMarks(paper)).some((m) => m.type === 'differ'));
});
