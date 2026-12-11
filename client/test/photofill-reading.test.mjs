// Papers by photo — the reading half, as pure functions: what the on-device reader
// returned → the fields of an SIV or a load manifest → papers joined by number → the
// marks the review screen shows → what Confirm enters. Every paper here is synthetic
// (test/fixtures/syntheticPapers.mjs): invented numbers on the real layout.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  TRUCK, manifestPage, notAPaper, paperRead, sivFigures, sivPages,
} from './fixtures/syntheticPapers.mjs';
import { fixDigits, parseCount, parseMoney, readPageCounter } from '../src/pages/incoming/photo/readText.js';
import { placeSivPage, sivDateToIso, sivHeader } from '../src/pages/incoming/photo/sivRead.js';
import { manifestSubtotalCheck, pageKind, placeManifestPage } from '../src/pages/incoming/photo/manifestRead.js';
import {
  buildReviewPapers, groupPages, joinSivPages, missingPages,
} from '../src/pages/incoming/photo/truckloadRead.js';
import { DELIVERY_NO_SHAPE, blocking, manifestMarks, sivMarks } from '../src/pages/incoming/photo/reviewMarks.js';
import {
  addPhotos, applyAnswers, confirmSession, finished, matchQuestions, newSession, pagesToDiscard, placePage,
  readWaiting, rebuild, resumeSession, reviewState,
} from '../src/pages/incoming/photo/photoSession.js';
import { SMALL_LONG_SIDE, isSmallPhoto } from '../src/pages/incoming/photo/textReader.js';
import { formToPayload } from '../src/pages/incoming/sivForm.js';

const c = (s) => Math.round(Number(s) * 100);

// Pages as the session holds them once read.
let n = 0;
function page(doc, over = {}) {
  n += 1;
  return { id: `pg-${n}`, photo: { path: `/photos/${n}.jpg`, w: 1800, h: 2600 }, ...placePage(doc), ...over };
}
const sivDocs = (spec, opts) => sivPages(spec).map((p) => paperRead(p, opts));
const manifestDoc = (spec = TRUCK.manifest, opts) => paperRead(manifestPage(spec), opts);

// ── Reading values ───────────────────────────────────────────────────────────

test('amounts are read into whole centavos, never floats, tolerating what the reader gets wrong', () => {
  assert.equal(parseMoney('7,500.00'), 750000);
  assert.equal(parseMoney('-150.00'), -15000);
  assert.equal(parseMoney('25O.0o'), 25000, 'O and o where the paper has 0');
  assert.equal(parseMoney('1 250.00'), 125000, 'a space inside the number');
  assert.equal(parseMoney('124-00'), 12400, 'a dash where the paper has the point');
  assert.equal(parseMoney('>1,200.00<'), 120000);
  assert.equal(parseMoney('250'), null, 'no centavos — not an amount');
  assert.equal(parseMoney('2S0.00'), null, 'a value spoiled by a pen mark is not read');
  assert.equal(parseCount('3O'), 30);
  assert.equal(parseCount('>>48<<'), 48);
  assert.equal(parseCount('123456'), null, 'an article number is not a count');
  assert.equal(fixDigits('8OOOOOl0l'), '800000101');
  assert.deepEqual(readPageCounter('foo\nPage:2 of 3'), { n: 2, of: 3 });
  assert.equal(sivDateToIso('12/03/2026'), '2026-12-03', 'the SIV prints month first');
  assert.equal(sivDateToIso('13/08/2026'), null);
  assert.equal(sivHeader([{ text: 'Date:12/03/2 026', x: 0, y: 0 }]).date, '12/03/2026', 'a space the reader put inside the year');
  assert.equal(sivHeader([{ text: 'Date:12/O3/2026', x: 0, y: 0 }]).date, '12/03/2026');
  assert.equal(sivHeader([{ text: 'Date:12/03/20261', x: 0, y: 0 }]).date, null, 'five digits is not a year');
});

test('a page is told apart: SIV, load manifest, or neither', () => {
  assert.equal(pageKind(sivDocs(TRUCK.sivB)[0]).kind, 'siv');
  assert.equal(pageKind(manifestDoc()).kind, 'manifest');
  assert.equal(pageKind(paperRead(notAPaper())).kind, 'unknown');
  assert.equal(placePage(paperRead(notAPaper())).refusal, 'not-paper');
});

test('every photo is read whatever its size; one under 1,200 px on its long side is marked small', () => {
  assert.equal(SMALL_LONG_SIDE, 1200);
  assert.equal(isSmallPhoto({ w: 1080, h: 1388 }), false, 'a photo a chat app shrank to 1,080 wide');
  assert.equal(isSmallPhoto({ w: 1388, h: 1080 }), false, 'the same photo sideways');
  assert.equal(isSmallPhoto({ w: 900, h: 1199 }), true);
  assert.equal(isSmallPhoto({ w: 620, h: 845 }), true);
  assert.equal(isSmallPhoto({ w: 900, h: 1200 }), false, 'the line itself is not small');
  assert.equal(isSmallPhoto({}), false, 'a photo with no size given is not called small');
  const s = addPhotos(newSession(), [
    { id: 'a', path: '/a', w: 620, h: 845 },
    { id: 'b', path: '/b', w: 1080, h: 1388 },
    { id: 'c', path: '/c', w: 2296, h: 4080 },
  ], 'pick');
  assert.deepEqual(s.pages.map((p) => [p.state, p.refusal]), [['waiting', null], ['waiting', null], ['waiting', null]]);
});

test('a saved session holding a page refused for its size reads it again', () => {
  const s = addPhotos(newSession(), [{ id: 'a', path: '/a', w: 1080, h: 1388 }, { id: 'b', path: '/b', w: 3000, h: 4000 }], 'pick');
  const held = { ...s, pages: [
    { ...s.pages[0], state: 'refused', refusal: 'small' },
    { ...s.pages[1], state: 'refused', refusal: 'not-paper' },
  ] };
  assert.deepEqual(resumeSession(held).pages.map((p) => [p.state, p.refusal]), [['waiting', null], ['refused', 'not-paper']]);
});

// ── Placing an SIV ──────────────────────────────────────────────────────────

test('an SIV page is placed into its fields: header, items with their discounts, Sub Total, EMPTIES, summary', () => {
  const [p1, p2] = sivDocs(TRUCK.sivA);
  const a = placeSivPage(p1);
  assert.deepEqual(a.header, {
    delivery_no: '800000101', order_no: '4400101', load_no: '5550001', date: '12/03/2026', terms_days: 7, page: { n: 1, of: 2 },
  });
  assert.deepEqual(a.items.map((i) => [i.article_no, i.cases, i.unit_price, i.amount, i.disc_case, i.disc_amount]), [
    ['900101', 30, 25000, 750000, 500, 15000],
    ['900102', 12, 25000, 300000, 500, 6000],
  ]);
  assert.equal(a.items[0].description, 'SAMPLE COLA 8OZ RGB X24');
  assert.equal(a.found.summary, false, 'page 1 of 2 has no summary');
  const b = placeSivPage(p2);
  const f = sivFigures(TRUCK.sivA);
  assert.equal(b.sub_total_cases, 48);
  assert.deepEqual(b.empties.rows, [{ code: '501', del: 42, ret: 40, net: 2, deposit: 6000, amount: 12000, ret_worked_out: false }]);
  assert.deepEqual(b.empties.total_count, 2);
  assert.deepEqual(b.summary, { products: f.products, discount: f.discount, containers: f.containers, total: f.total });
});

test('a page photographed sideways or upside-down is read the right way round', () => {
  for (const turn of [90, 180, 270]) {
    const placed = placeSivPage(sivDocs(TRUCK.sivB, { turn })[0]);
    assert.equal(placed.header.delivery_no, '800000102', `turned ${turn}`);
    assert.deepEqual(placed.items.map((i) => [i.article_no, i.cases, i.amount]), [['900103', 4, 192000], ['900104', 8, 160000]], `turned ${turn}`);
    assert.equal(placed.summary.total, sivFigures(TRUCK.sivB).total, `turned ${turn}`);
  }
});

test('a value that cannot be read is left blank — never guessed, never zero', () => {
  const [doc] = sivDocs(TRUCK.sivB, { spoil: { 'cases:900104': '8?', 'price:900103': null, total: '1 3S1.50' } });
  const placed = placeSivPage(doc);
  assert.equal(placed.items[1].cases, null);
  assert.equal(placed.items[0].unit_price, null);
  assert.equal(placed.summary.total, null);
});

test('a blank RET in EMPTIES is worked out as DEL − NET', () => {
  const [, p2] = sivPages(TRUCK.sivA);
  const doc = paperRead(p2);
  // The reader missed the lone RET value.
  const retLine = doc.lines.findIndex((l) => l.text === '40');
  doc.lines.splice(retLine, 1);
  const row = placeSivPage(doc).empties.rows[0];
  assert.equal(row.ret, 40);
  assert.equal(row.ret_worked_out, true);
});

// ── Placing a load manifest ─────────────────────────────────────────────────

test('a load manifest page is placed: Shipment Number, date, product rows, Sub-Totals, the total', () => {
  const m = placeManifestPage(manifestDoc());
  assert.equal(m.shipment_no, '5550001');
  assert.equal(m.delivery_date, '03.12.2026');
  assert.deepEqual(m.products.map((r) => [r.article_no, r.cases]), [['900101', 30], ['900102', 12], ['900103', 10], ['900104', 8]]);
  assert.equal(m.products[3].description, 'SAMPLE WATER 500ML X24');
  assert.deepEqual(m.subtotals, [42, 18]);
  assert.equal(m.total_delivered, 60);
  assert.deepEqual(manifestSubtotalCheck(m.seq), { bad: 0, unread: false });
});

// ── Joining pages ───────────────────────────────────────────────────────────

test('pages in any order join into papers by number; a page photographed twice counts once', () => {
  const [a1, a2] = sivDocs(TRUCK.sivA);
  const pages = [page(a2), page(manifestDoc()), page(sivDocs(TRUCK.sivB)[0]), page(a1), page(a2)];
  const g = groupPages(pages);
  assert.equal(g.sivs.length, 2);
  assert.equal(g.manifests.length, 1);
  const a = g.sivs.find((s) => s.number === '800000101');
  assert.deepEqual(a.pages.map((p) => p.n), [1, 2], 'joined in page order');
  assert.equal(g.repeats.length, 1, 'the second copy of page 2 is dropped');
  assert.equal(g.repeats[0].n, 2);
  const joined = joinSivPages(a);
  assert.equal(joined.siv.lines.length, 3);
  assert.equal(joined.siv.printed_total, '13172.41');
  assert.equal(joined.siv.invoice_date, '2026-12-03');
  assert.deepEqual(joined.siv.lines.map((l) => l.discount_per_case), ['5.00', '5.00', null]);
  assert.deepEqual(missingPages(a.pages), { known: true, of: 2, missing: [] });
  assert.deepEqual(missingPages([{ n: 2, of: 2 }]), { known: true, of: 2, missing: [1] });
});

test('the review paper goes through sivToFormState; BO and Cancelled are never filled from a photo', () => {
  const pages = sivDocs(TRUCK.sivA).map((d) => page(d));
  const { papers } = buildReviewPapers(pages);
  const [p] = papers;
  assert.equal(p.kind, 'siv');
  assert.equal(p.form.delivery_no, '800000101');
  assert.deepEqual(p.form.lines.map((l) => [l.article_no, l.cases, l.unit_price, l.bo_cases, l.cancelled_cases]), [
    ['900101', '30', '250.00', '0', '0'],
    ['900102', '12', '250.00', '0', '0'],
    ['900103', '6', '480.00', '0', '0'],
  ]);
  assert.equal(p.form.containers_amount, '120.00');
  assert.equal(p.form.empties[0].returned, '40');
  assert.deepEqual(p.unread, []);
});

// ── Marks ───────────────────────────────────────────────────────────────────

const sivPaper = (spec, opts) => buildReviewPapers(sivDocs(spec, opts).map((d) => page(d))).papers[0];
const types = (marks) => marks.map((m) => `${m.type}:${m.level}`);

test('a clean SIV has nothing to check', () => {
  const marks = sivMarks(sivPaper(TRUCK.sivA), { truckKey: '5550001' });
  assert.deepEqual(blocking(marks), []);
  assert.deepEqual(marks, []);
});

test('each sum that does not add up is marked in plain words, and re-checked as it is typed', () => {
  const spec = { ...TRUCK.sivB, printed: { total: c('9999.99'), products: c('3520.00') + 100 } };
  const p = sivPaper(spec);
  let marks = sivMarks(p, { truckKey: '5550001' });
  const ids = marks.map((m) => m.id);
  assert.ok(ids.includes('sum:products'));
  assert.ok(ids.includes('sum:total'));
  const total = marks.find((m) => m.id === 'sum:total');
  assert.match(total.text, /The Total does not add up: printed ₱9,999\.99/);
  assert.equal(total.accept, 'Enter it with “Total differs”');
  // The person types the printed Products right; that mark goes.
  p.printed.products = '3520.00';
  marks = sivMarks(p, { truckKey: '5550001' });
  assert.ok(!marks.some((m) => m.id === 'sum:products'));
  // A line amount that does not match cases × price.
  const k = p.form.lines[0]._key;
  p.printed.lines[k].amount = '1900.00';
  marks = sivMarks(p, { truckKey: '5550001' });
  assert.match(marks.find((m) => m.id === `sum:line:${k}:amount`).text, /Item 1 does not add up: 4 × ₱480\.00 = ₱1,920\.00/);
  // Sub Total.
  p.printed.sub_total_cases = '13';
  assert.ok(sivMarks(p, {}).some((m) => m.id === 'sum:subtotal'));
});

test('accepting the Total enters it as today’s “Total differs”; accepting clears only that mark', () => {
  const p = sivPaper({ ...TRUCK.sivB, printed: { total: c('9999.99') } });
  p.accepted = { 'sum:total': true };
  const marks = sivMarks(p, {});
  assert.equal(marks.find((m) => m.id === 'sum:total').resolved, true);
  assert.deepEqual(blocking(marks), []);
  assert.equal(formToPayload(p.form).printed_total, '9999.99', 'entered as printed');
});

test('a value not read: a required one must be typed; an optional one may be left blank', () => {
  const p = sivPaper(TRUCK.sivB, { spoil: { 'cases:900104': '8?', 'products': null } });
  const marks = sivMarks(p, {});
  const cases = marks.find((m) => m.id.startsWith('unread:') && m.id.endsWith(':cases'));
  assert.equal(cases.level, 'fix');
  assert.equal(cases.accept, null);
  assert.match(cases.text, /Could not be read: cases, item 2/);
  const products = marks.find((m) => m.id === 'unread:products');
  assert.equal(products.level, 'check');
  assert.equal(products.accept, 'Leave it blank');
  p.form.lines[1].cases = '8';
  assert.equal(sivMarks(p, {}).find((m) => m.id === cases.id).resolved, true, 'typing it fixes it');
});

test('a Delivery No not shaped like the others is a soft warning that never blocks', () => {
  assert.ok(DELIVERY_NO_SHAPE.test('800000101'));
  const p = sivPaper({ ...TRUCK.sivB, delivery_no: '900000102' });
  const marks = sivMarks(p, {});
  assert.deepEqual(types(marks), ['shape:warn']);
  assert.deepEqual(blocking(marks), []);
});

test('a missing page is marked by the page counter', () => {
  const [, p2] = sivDocs(TRUCK.sivA);
  const p = buildReviewPapers([page(p2)]).papers[0];
  const mark = sivMarks(p, {}).find((m) => m.id === 'pages:missing');
  assert.match(mark.text, /Page 1 of 2 is not here/);
  assert.equal(mark.accept, 'Enter it without that page');
});

test('an SIV already entered is said plainly and left out of Confirm', () => {
  const p = sivPaper(TRUCK.sivB);
  const marks = sivMarks(p, { findDuplicate: (k) => (k === '800000102' ? { delivery_no: '800000102' } : null) });
  const dup = marks.find((m) => m.type === 'duplicate');
  assert.match(dup.text, /SIV 800000102 is already entered/);
  assert.equal(dup.level, 'info');
});

test('an SIV of another truck is marked “Load No differs” and can be kept or moved', () => {
  const p = sivPaper(TRUCK.sivOther);
  let marks = sivMarks(p, { truckKey: '5550001' });
  const m = marks.find((x) => x.id === 'load-no');
  assert.match(m.text, /Load No 5550009 differs/);
  assert.equal(m.accept, 'Keep it on this truckload');
  p.target = { truckload_id: 7, label: 'Truckload 5550009' };
  marks = sivMarks(p, { truckKey: '5550001' });
  assert.equal(marks.find((x) => x.id === 'load-no').resolved, true, 'moving it resolves it');
});

test('BO and Cancelled typed on the review keep today’s rules: not over the cases, a reason for Cancelled', () => {
  const p = sivPaper(TRUCK.sivB);
  p.form.lines[0].bo_cases = '3';
  p.form.lines[0].cancelled_cases = '2';
  let marks = sivMarks(p, {});
  const form = marks.find((m) => m.type === 'form');
  assert.match(form.text, /BO plus Cancelled cannot be more than the 4 cases/);
  assert.match(form.text, /Choose why these were cancelled/);
  p.form.lines[0].bo_cases = '1';
  p.form.lines[0].cancel_reason = 'not_ordered';
  marks = sivMarks(p, {});
  assert.ok(!marks.some((m) => m.type === 'form'));
});

test('the load manifest’s rows are checked against its printed total', () => {
  const doc = manifestDoc({ ...TRUCK.manifest, printed: { total: 61 } });
  const p = buildReviewPapers([page(doc)]).papers[0];
  const marks = manifestMarks(p, {});
  assert.match(marks.find((m) => m.id === 'sum:manifest-total').text, /The rows add up to 60 cases, but Total For Delivered Products reads 61/);
});

// ── The session: reading, the review state, Confirm ─────────────────────────

function sessionOf(docs, target = null) {
  let s = newSession(target);
  for (const d of docs) s = { ...s, pages: [...s.pages, page(d)] };
  return rebuild(s);
}

const matched = (s) => applyAnswers(s, { '900101': 1, '900102': 2, '900103': 3, '900104': 4 });

test('photos are read one at a time, the session saved after each, refused pages told apart', async () => {
  let s = addPhotos(newSession(), [
    { id: 'a', path: '/a', w: 1800, h: 2600 }, { id: 'b', path: '/b', w: 1800, h: 2600 }, { id: 'c', path: '/c', w: 1800, h: 2600 },
  ], 'pick');
  const reads = { '/a': manifestDoc(), '/b': paperRead(notAPaper()), '/c': sivDocs(TRUCK.sivB)[0] };
  const saves = [];
  const io = { get: () => s, update: async (fn) => { s = fn(s); saves.push(s.pages.map((p) => p.state).join(',')); return s; } };
  await readWaiting(io, { read: async (path) => reads[path] });
  assert.deepEqual(s.pages.map((p) => [p.state, p.kind, p.refusal]), [
    ['read', 'manifest', null], ['refused', null, 'not-paper'], ['read', 'siv', null],
  ]);
  assert.ok(saves.includes('reading,waiting,waiting'), 'the page reading now is shown as reading');
  assert.equal(s.papers.length, 2);
  // An app closed mid-read: the page goes back to waiting.
  const resumed = resumeSession({ ...s, pages: [{ ...s.pages[0], state: 'reading' }] });
  assert.equal(resumed.pages[0].state, 'waiting');
});

test('the review state: a new truckload joins one on the list with the same number', () => {
  const s = matched(sessionOf([manifestDoc(), ...sivDocs(TRUCK.sivA), ...sivDocs(TRUCK.sivB)]));
  const listed = [{ id: 41, status: 'incomplete', shipment_no: '0005550001', sivs: [] }];
  const st = reviewState(s, { truckloads: listed });
  assert.equal(st.target.kind, 'existing');
  assert.equal(st.target.id, 41, 'leading zeros ignored');
  assert.ok(st.joined);
  assert.equal(st.check.allAgree, true);
  assert.equal(st.unresolved, 0);
  assert.equal(st.canConfirm, true);
});

test('Confirm waits on every unresolved mark, and on the reading', () => {
  let s = matched(sessionOf([manifestDoc(), ...sivDocs({ ...TRUCK.sivB, printed: { total: c('1.00') } })]));
  let st = reviewState(s, {});
  assert.equal(st.unresolved, 1);
  assert.equal(st.canConfirm, false);
  const id = s.papers.find((p) => p.kind === 'siv').id;
  s = { ...s, papers: s.papers.map((p) => (p.id === id ? { ...p, accepted: { 'sum:total': true } } : p)) };
  st = reviewState(s, {});
  assert.equal(st.canConfirm, true);
  s = { ...s, pages: [...s.pages, { id: 'x', state: 'waiting', photo: { path: '/x' } }] };
  assert.equal(reviewState(s, {}).canConfirm, false, 'not while a photo is still being read');
});

test('the match question is asked once per article across every SIV, and the answers go on every line', () => {
  const s = sessionOf([...sivDocs(TRUCK.sivA), ...sivDocs(TRUCK.sivB)]);
  const qs = matchQuestions(reviewState(s, {}));
  assert.deepEqual(qs.map((q) => q.article_no).sort(), ['900101', '900102', '900103', '900104']);
  const answered = matched(s);
  assert.deepEqual(matchQuestions(reviewState(answered, {})), []);
  const lemon = answered.papers.flatMap((p) => p.form.lines).filter((l) => l.article_no === '900103');
  assert.deepEqual(lemon.map((l) => [l.product_id, l.match_source]), [['3', 'asked'], ['3', 'asked']]);
});

function fakeIo({ online = true } = {}) {
  const calls = [];
  return {
    calls,
    profileKey: 'josie@leyblestore.com',
    logManifest: async (payload, target) => { calls.push(['manifest', payload, target]); return { synced: online, truckloadFields: { truckload_id: target.id } }; },
    logSiv: async (payload, target) => { calls.push(['siv', payload, target]); return { synced: online, deliveryRef: null, truckloadFields: { truckload_id: target.id } }; },
    save: async (s) => s,
    keepPhotos: async (records) => { calls.push(['photos', records]); },
    complete: async (here, opts) => { calls.push(['complete', here, opts]); return online ? { complete: true } : { complete: false, reason: 'offline' }; },
  };
}

test('one Confirm enters the load manifest first, then every SIV, keeps the photos, and marks the truckload Complete', async () => {
  const s = matched(sessionOf([...sivDocs(TRUCK.sivB), manifestDoc(), ...sivDocs(TRUCK.sivA)], { id: 41, received_at: '2026-12-03' }));
  const st = reviewState(s, { truckloads: [{ id: 41, status: 'incomplete', sivs: [] }] });
  const io = fakeIo();
  const out = await confirmSession(s, st, io);
  const kinds = io.calls.map((x) => x[0]);
  assert.deepEqual(kinds, ['manifest', 'photos', 'siv', 'photos', 'siv', 'photos', 'complete']);
  const sivs = io.calls.filter((x) => x[0] === 'siv').map((x) => x[1]);
  assert.deepEqual(sivs.map((p) => p.delivery_no).sort(), ['800000101', '800000102']);
  const a = sivs.find((p) => p.delivery_no === '800000101');
  assert.equal(a.received_at, '2026-12-03');
  assert.deepEqual(a.items.map((i) => [i.product_id, i.cases, i.unit_price, i.bo_cases, i.quantity_received]),
    [[1, 30, '250.00', 0, 30], [2, 12, '250.00', 0, 12], [3, 6, '480.00', 0, 6]]);
  assert.equal(a.printed_total, '13172.41');
  assert.deepEqual(io.calls.filter((x) => x[0] === 'manifest')[0][2], { id: 41 });
  assert.equal(out.complete, true);
  assert.equal(out.entered.length, 3);
  assert.ok(out.session.papers.every((p) => p.entered));
  const photos = io.calls.filter((x) => x[0] === 'photos').flatMap((x) => x[1]);
  assert.equal(photos.length, 4, 'every page of every entered paper');
  assert.ok(photos.some((r) => r.paper.kind === 'siv' && r.paper.number === '800000101' && r.page.n === 2));
  assert.equal(finished(out.session, reviewState(out.session, {})), true);
  assert.deepEqual(pagesToDiscard(out.session), []);
});

test('BO typed on the review goes into the SIV and keeps those cases out of stock', async () => {
  let s = matched(sessionOf(sivDocs(TRUCK.sivB), { id: 41 }));
  s = { ...s, papers: s.papers.map((p) => ({ ...p, form: { ...p.form, lines: p.form.lines.map((l, i) => (i === 1 ? { ...l, bo_cases: '2' } : l)) } })) };
  const io = fakeIo();
  await confirmSession(s, reviewState(s, {}), io);
  const item = io.calls.find((x) => x[0] === 'siv')[1].items[1];
  assert.deepEqual([item.cases, item.bo_cases, item.quantity_received], [8, 2, 6]);
});

test('papers that do not all agree: everything is still entered; Complete only when the gaps are accepted', async () => {
  const base = matched(sessionOf([manifestDoc(), ...sivDocs(TRUCK.sivB)], { id: 41 }));
  let st = reviewState(base, {});
  assert.ok(st.gaps.length > 0);
  let io = fakeIo();
  let out = await confirmSession(base, st, io);
  assert.equal(out.complete, false);
  assert.equal(out.reason, 'gaps');
  assert.ok(!io.calls.some((x) => x[0] === 'complete'));
  assert.equal(out.entered.length, 2);

  const accepted = { ...base, acceptGaps: true };
  st = reviewState(accepted, {});
  io = fakeIo();
  out = await confirmSession(accepted, st, io);
  assert.equal(out.complete, true);
  assert.deepEqual(io.calls.find((x) => x[0] === 'complete')[2].acceptGaps, true);
});

test('offline, Confirm still enters every paper to sync; marking Complete waits for the connection', async () => {
  const s = matched(sessionOf([manifestDoc(), ...sivDocs(TRUCK.sivA), ...sivDocs(TRUCK.sivB)], { id: 41 }));
  const out = await confirmSession(s, reviewState(s, {}), fakeIo({ online: false }));
  assert.equal(out.entered.length, 3);
  assert.ok(out.entered.every((p) => out.session.papers.find((x) => x.id === p.id).entered.synced === false));
  assert.equal(out.complete, false);
  assert.equal(out.reason, 'offline');
});

test('an SIV of another truck moved on the review goes to that truckload; a new one gets its own', async () => {
  let s = matched(sessionOf([manifestDoc(), ...sivDocs(TRUCK.sivOther)], { id: 41 }));
  const other = s.papers.find((p) => p.form.delivery_no === '800000199');
  s = { ...s, papers: s.papers.map((p) => (p.id === other.id ? { ...p, target: { new: true, label: 'A new truckload' } } : p)) };
  const io = fakeIo();
  await confirmSession(s, reviewState(s, {}), io);
  const target = io.calls.find((x) => x[0] === 'siv')[2];
  assert.equal(target._local, true);
  assert.equal(target.number_hint, '5550009');
});

test('a refused paper is kept with its reason; nothing else is lost', async () => {
  const s = matched(sessionOf([manifestDoc(), ...sivDocs(TRUCK.sivB)], { id: 41 }));
  const io = fakeIo();
  io.logManifest = async () => ({ refused: 'This truckload already has a load manifest.' });
  const out = await confirmSession(s, reviewState(s, {}), io);
  assert.equal(out.refused.length, 1);
  assert.equal(out.entered.length, 1);
  assert.match(out.session.papers.find((p) => p.kind === 'manifest').error, /already has a load manifest/);
  assert.equal(out.complete, false);
});
