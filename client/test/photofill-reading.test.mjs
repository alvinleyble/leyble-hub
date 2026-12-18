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
import { manifestDate, manifestSubtotalCheck, pageKind, placeManifestPage } from '../src/pages/incoming/photo/manifestRead.js';
import {
  buildReviewPapers, groupPages, joinSivPages, missingPages,
} from '../src/pages/incoming/photo/truckloadRead.js';
import { DELIVERY_NO_SHAPE, blocking, chooseValue, sivMarks } from '../src/pages/incoming/photo/reviewMarks.js';
import {
  PRINTED_DATE_DAYS_AFTER_TRUCK, addPhotos, answerDay, applyAnswers, confirmSession, enteredWhere, finished, isClean, matchQuestions,
  newSession, pagesToDiscard, placePage, readWaiting, rebuild, resumeSession, reviewState,
} from '../src/pages/incoming/photo/photoSession.js';
import { SMALL_LONG_SIDE, isSmallPhoto } from '../src/pages/incoming/photo/textReader.js';
import { formToPayload } from '../src/pages/incoming/sivForm.js';
import { dueDate } from '../src/utils/sivReturns.js';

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

test('a Delivery Date printed with slashes is month first and kept in the dotted form', () => {
  assert.equal(manifestDate('03.12.2026'), '03.12.2026', 'the dotted form is unchanged');
  assert.equal(manifestDate('12/13/2026'), '13.12.2026');
  assert.equal(manifestDate('1/5/2026'), '05.01.2026', 'single digits, as the SIV header allows');
  assert.equal(manifestDate('01/05/2026'), '05.01.2026');
  assert.equal(manifestDate('02/29/2028'), '29.02.2028');
  for (const bad of ['13/01/2026', '01/32/2026', '02/30/2026', '02/29/2027', '00/10/2026', '12/13/26', '', null]) {
    assert.equal(manifestDate(bad), null, `${bad} is nothing read`);
  }
});

test('the device reads a slash Delivery Date on the label line and beside the label; nothing else changes', () => {
  const dotted = placeManifestPage(manifestDoc());
  const same = (m, date, why) => assert.deepEqual(m, { ...dotted, delivery_date: date }, why);
  same(placeManifestPage(manifestDoc({ ...TRUCK.manifest, date: '12/03/2026' })), '03.12.2026', 'on the label line');
  same(placeManifestPage(manifestDoc({ ...TRUCK.manifest, date: '1 2/ 3 /2026' })), '03.12.2026', 'stray spaces, as the dotted form allows');
  same(placeManifestPage(manifestDoc({ ...TRUCK.manifest, date: '12/3/2026' })), '03.12.2026', 'a single-digit day');
  same(placeManifestPage(manifestDoc({ ...TRUCK.manifest, date: '02/30/2026' })), null, 'an impossible date is nothing read');
  same(placeManifestPage(manifestDoc({ ...TRUCK.manifest, date: '13/12/2026' })), null, 'month 13 is nothing read');

  // The date read as its own line beside the label, with a letter where a digit is.
  const beside = (printed) => {
    const doc = manifestDoc();
    const lab = doc.lines.find((l) => l.text.startsWith('Delivery Date'));
    const [, t, , b] = lab.box;
    lab.text = 'Delivery Date';
    lab.elements = lab.elements.slice(0, 2);
    const r = lab.elements[1].box[2];
    const box = [r + 40, t, r + 340, b];
    doc.lines.push({ text: printed, box, angle: 0, elements: [{ text: printed, box }] });
    return placeManifestPage(doc);
  };
  same(beside('O3.12.2026'), '03.12.2026', 'the dotted form beside the label is unchanged');
  same(beside('l2/O3/2026'), '03.12.2026', 'a slash date beside the label');
  same(beside('02/30/2026'), null, 'an impossible date beside the label is nothing read');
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
  assert.equal(p.form.empties[0].returned, '40', 'the printed Empties block is still read and kept');
  assert.deepEqual(p.form.full_rows, [], 'nothing went back until it is typed under Returns');
  assert.deepEqual(p.unread, []);
});

test('a load manifest page among the photos is set aside in one line, never entered', () => {
  const pages = [page(manifestDoc()), ...sivDocs(TRUCK.sivB).map((d) => page(d))];
  const { papers, setAside } = buildReviewPapers(pages);
  assert.deepEqual(papers.map((p) => p.kind), ['siv']);
  assert.equal(setAside.length, 1);
  assert.equal(setAside[0].number, '5550001');
  assert.deepEqual(setAside[0].pageIds, [pages[0].id]);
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
  let marks = sivMarks(p, {});
  const ids = marks.map((m) => m.id);
  assert.ok(ids.includes('sum:products'));
  assert.ok(ids.includes('sum:total'));
  const total = marks.find((m) => m.id === 'sum:total');
  assert.match(total.text, /The Total does not add up: printed ₱9,999\.99/);
  assert.equal(total.accept, 'Enter it with “Total differs”');
  // The person types the printed Products right; that mark goes.
  p.printed.products = '3520.00';
  marks = sivMarks(p, {});
  assert.ok(!marks.some((m) => m.id === 'sum:products'));
  // A line amount that does not match cases × price.
  const k = p.form.lines[0]._key;
  p.printed.lines[k].amount = '1900.00';
  marks = sivMarks(p, {});
  assert.match(marks.find((m) => m.id === `sum:line:${k}:amount`).text, /Item 1 does not add up: 4 × ₱480\.00 = ₱1,920\.00/);
  // Sub Total.
  p.printed.sub_total_cases = '13';
  assert.ok(sivMarks(p, {}).some((m) => m.id === 'sum:subtotal'));
});

test('the extra sums stay silent while the printed Total adds up', () => {
  // Products, an item Amount and Sub Total all read wrong — but the Total adds up.
  const p = sivPaper({ ...TRUCK.sivB, printed: { products: c('3520.00') + 100 } });
  const k = p.form.lines[0]._key;
  p.printed.lines[k].amount = '1900.00';
  p.printed.sub_total_cases = '13';
  assert.deepEqual(sivMarks(p, {}), [], 'nothing to check, nothing to show');
  // The Total no longer adds up: now each sum that does not add up is shown under it.
  p.form.printed_total = '9999.99';
  const ids = sivMarks(p, {}).map((m) => m.id);
  assert.equal(ids[0], 'sum:total');
  assert.ok(ids.includes('sum:products'));
  assert.ok(ids.includes(`sum:line:${k}:amount`));
  assert.ok(ids.includes('sum:subtotal'));
});

test('a Total that was not read asks for the Total only', () => {
  const p = sivPaper({ ...TRUCK.sivB, printed: { products: c('3520.00') + 100 } }, { spoil: { total: null } });
  const marks = sivMarks(p, {});
  assert.deepEqual(marks.map((m) => m.id), ['unread:printed_total']);
  assert.match(marks[0].text, /Could not be read: Total/);
});

test('accepting the Total enters it as today’s “Total differs”; accepting clears only that mark', () => {
  const p = sivPaper({ ...TRUCK.sivB, printed: { total: c('9999.99') } });
  p.accepted = { 'sum:total': true };
  const marks = sivMarks(p, {});
  assert.equal(marks.find((m) => m.id === 'sum:total').resolved, true);
  assert.deepEqual(blocking(marks), []);
  assert.equal(formToPayload(p.form).printed_total, '9999.99', 'entered as printed');
});

test('a value not read is marked only for what is used: cases, price, discount, and the header figures', () => {
  const p = sivPaper(TRUCK.sivB, { spoil: { 'cases:900104': '8?', products: null } });
  const marks = sivMarks(p, {});
  const cases = marks.find((m) => m.id.startsWith('unread:') && m.id.endsWith(':cases'));
  assert.equal(cases.level, 'fix');
  assert.equal(cases.accept, null);
  assert.match(cases.text, /Could not be read: cases, item 2/);
  assert.ok(!marks.some((m) => m.id === 'unread:products'), 'Products is not asked for: nothing uses it');
  p.form.lines[1].cases = '8';
  assert.equal(sivMarks(p, {}).find((m) => m.id === cases.id).resolved, true, 'typing it fixes it');
});

test('values nothing uses raise no “Could not be read” mark', () => {
  const p = sivPaper(TRUCK.sivB);
  p.unread = ['order_no', 'invoice_date', 'products', 'sub_total_cases', `line:${p.form.lines[0]._key}:description`,
    `line:${p.form.lines[0]._key}:amount`, 'load_no', 'containers_amount'];
  p.form.load_no = '';
  p.form.containers_amount = '';
  const ids = sivMarks(p, {}).filter((m) => m.id.startsWith('unread:')).map((m) => m.id).sort();
  // Page 1 of 1 with no EMPTIES block: Containers is worked out as 0, never asked for.
  assert.equal(p.form.no_empties_block, true);
  assert.deepEqual(ids, ['unread:load_no']);
  delete p.form.no_empties_block;
  const asked = sivMarks(p, {}).filter((m) => m.id.startsWith('unread:')).map((m) => m.id).sort();
  assert.deepEqual(asked, ['unread:containers_amount', 'unread:load_no']);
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
  assert.match(dup.text, /^Already entered \(SIV 800000102\)\. Left out, so it is not entered twice\./);
  // When it was entered, and where, when the list knows.
  const dated = sivMarks(p, { findDuplicate: () => ({ delivery_no: '800000102', _entered: 'Dec 12, 2026', _where: 'on the truck of Dec 11, 2026' }) })
    .find((m) => m.type === 'duplicate');
  assert.match(dated.text, /^Already entered on Dec 12, 2026 \(SIV 800000102, on the truck of Dec 11, 2026\)\./);
  assert.equal(dup.level, 'info');
});

test('what went back is typed under Returns, as rows: more than delivered is said plainly', () => {
  const p = sivPaper(TRUCK.sivB);
  const key = p.form.lines[0]._key;
  p.form.full_rows = [
    { _key: 'f1', line_key: key, cases: '3', kind: 'bo' },
    { _key: 'f2', line_key: key, cases: '2', kind: 'cancelled' },
  ];
  let form = sivMarks(p, {}).find((m) => m.type === 'form');
  assert.match(form.text, /More than the 4 cases delivered/);
  p.form.full_rows[0].cases = '1';
  assert.ok(!sivMarks(p, {}).some((m) => m.type === 'form'), 'no reason is asked for a Cancelled case');
  p.form.full_rows.push({ _key: 'f3', line_key: '', cases: '1', kind: 'bo' });
  form = sivMarks(p, {}).find((m) => m.type === 'form');
  assert.match(form.text, /Choose the item/);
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
  assert.equal(s.papers.length, 1, 'the SIV');
  assert.equal(s.setAside.length, 1, 'the load manifest, set aside');
  // An app closed mid-read: the page goes back to waiting.
  const resumed = resumeSession({ ...s, pages: [{ ...s.pages[0], state: 'reading' }] });
  assert.equal(resumed.pages[0].state, 'waiting');
});

// The day the truck came: the SIVs of this made-up truck are dated 12/03/2026.
const PRINTED = '2026-12-03';
const TRUCK_DAY = '2026-12-02';
const onDay = (s, day) => ({ ...s, day });

test('an SIV joins the live truckload with its Load No; with none on the list it starts one', () => {
  const s = onDay(matched(sessionOf([manifestDoc(), ...sivDocs(TRUCK.sivA), ...sivDocs(TRUCK.sivB)])), TRUCK_DAY);
  const listed = [
    { id: 40, status: 'voided', number_key: '5550001', sivs: [] },
    { id: 41, status: 'incomplete', received_at: '2026-12-02', sivs: [{ load_no: '0005550001' }] },
  ];
  let st = reviewState(s, { truckloads: listed });
  assert.equal(st.dests.size, 1);
  const [d] = st.dests.values();
  assert.deepEqual([d.kind, d.id], ['existing', 41], 'leading zeros ignored; a voided one is never joined');
  assert.equal(st.unresolved, 0);
  assert.equal(st.canConfirm, true);
  st = reviewState(s, { truckloads: [] });
  const [n] = st.dests.values();
  assert.deepEqual([n.kind, n.number, n.day], ['new', '5550001', TRUCK_DAY]);
});

test('two Load Nos in one photo set go to two truckloads; an SIV with no Load No gets its own', () => {
  let s = onDay(matched(sessionOf([...sivDocs(TRUCK.sivB), ...sivDocs(TRUCK.sivOther), ...sivDocs(TRUCK.sivA)])), TRUCK_DAY);
  let st = reviewState(s, { truckloads: [] });
  assert.deepEqual([...st.dests.values()].map((d) => [d.kind, d.number, d.paperIds.length]),
    [['new', '5550001', 2], ['new', '5550009', 1]]);
  const a = s.papers.find((p) => p.form.delivery_no === '800000101');
  s = { ...s, papers: s.papers.map((p) => (p.id === a.id ? { ...p, form: { ...p.form, load_no: '' } } : p)) };
  st = reviewState(s, { truckloads: [] });
  assert.equal(st.dests.size, 3);
  assert.equal(st.dests.get(st.destOf.get(a.id)).kind, 'new');
  assert.equal(st.dests.get(st.destOf.get(a.id)).number, null);
});

test('opened inside a truckload: no Load No stays on it; another Load No goes where that number goes', () => {
  let s = matched(sessionOf([...sivDocs(TRUCK.sivB), ...sivDocs(TRUCK.sivOther)], { id: 41, received_at: TRUCK_DAY }));
  const listed = [{ id: 41, status: 'incomplete', received_at: TRUCK_DAY, sivs: [{ load_no: '5550001' }] }];
  let st = reviewState(s, { truckloads: listed });
  const b = s.papers.find((p) => p.form.delivery_no === '800000102');
  const other = s.papers.find((p) => p.form.delivery_no === '800000199');
  assert.equal(st.dests.get(st.destOf.get(b.id)).id, 41);
  assert.equal(st.dests.get(st.destOf.get(other.id)).kind, 'new');
  s = { ...s, papers: s.papers.map((p) => (p.id === other.id ? { ...p, form: { ...p.form, load_no: '' } } : p)) };
  st = reviewState(s, { truckloads: listed });
  assert.equal(st.dests.size, 1, 'with no Load No it stays on the truckload it was opened from');
});

// ── The day the truck came: never asked ──────────────────────────────────────

const setForm = (s, deliveryNo, patch) => ({
  ...s, papers: s.papers.map((p) => (p.form.delivery_no === deliveryNo ? { ...p, form: { ...p.form, ...patch } } : p)),
});
const paperOf = (s, deliveryNo) => s.papers.find((p) => p.form.delivery_no === deliveryNo);
const destOfPaper = (st, s, deliveryNo) => st.dests.get(st.destOf.get(paperOf(s, deliveryNo).id));

test('the printed date is one day after the truck came', () => {
  assert.equal(PRINTED_DATE_DAYS_AFTER_TRUCK, 1);
});

test('a new truck’s day is its SIVs’ printed date minus one, a first guess: nothing is asked, whatever day it is now', async () => {
  // Entered a week late: the day taken is still the printed date minus one.
  const s = onDay(matched(sessionOf(sivDocs(TRUCK.sivB))), '2026-12-10');
  const st = reviewState(s, {});
  assert.deepEqual(st.dayMarks, []);
  const [d] = st.dests.values();
  assert.deepEqual([d.kind, d.day, d.daySource, d.dayWaiting], ['new', TRUCK_DAY, 'guess', false]);
  assert.equal(st.canConfirm, true);
  assert.equal(st.clean.length, 1);
  const io = fakeIo();
  await confirmSession(s, st, io);
  const [, payload, target] = io.calls.find((x) => x[0] === 'siv');
  assert.equal(target.received_at, TRUCK_DAY, 'the new truckload starts on the guess');
  assert.equal(payload.received_at, TRUCK_DAY);
  assert.equal(payload.day_source, 'guess', 'and says it is a guess, so the AR may replace it');
  // The due date is worked out from the truckload's day: 7 days from it.
  assert.equal(dueDate(target.received_at, payload.payment_terms_days), '2026-12-09');
});

test('a dump of several trucks: each new truck dated by its own SIVs, none asked', () => {
  let s = matched(sessionOf([...sivDocs(TRUCK.sivA), ...sivDocs(TRUCK.sivB), ...sivDocs(TRUCK.sivOther)]));
  s = setForm(s, '800000199', { invoice_date: '2026-12-08' });
  const st = reviewState(s, { truckloads: [] });
  assert.deepEqual(st.dayMarks, []);
  assert.deepEqual([...st.dests.values()].map((d) => [d.number, d.day, d.daySource]),
    [['5550001', TRUCK_DAY, 'guess'], ['5550009', '2026-12-07', 'guess']]);
  assert.equal(st.clean.length, 3);
});

test('an SIV that joins a truckload that exists leaves its day alone, whatever the SIV prints', async () => {
  const s = matched(sessionOf(sivDocs(TRUCK.sivB)));
  const listed = [{ id: 41, received_at: '2026-11-30', sivs: [{ load_no: '5550001' }] }];
  const st = reviewState(s, { truckloads: listed });
  assert.deepEqual(st.dayMarks, []);
  const [d] = st.dests.values();
  assert.deepEqual([d.kind, d.day, d.daySource], ['existing', '2026-11-30', null]);
  const io = fakeIo();
  await confirmSession(s, st, io);
  const [, payload, target] = io.calls.find((x) => x[0] === 'siv');
  assert.deepEqual(target, { id: 41 });
  assert.equal(payload.day_source, undefined, 'nothing to say about a day it does not set');
  assert.ok(!io.calls.some((x) => x[0] === 'day'), 'no truckload’s day is changed');
});

test('a truck nobody could date is marked alone; its SIVs wait, every other truck goes through', () => {
  let s = matched(sessionOf([...sivDocs(TRUCK.sivA), ...sivDocs(TRUCK.sivB), ...sivDocs(TRUCK.sivOther)]));
  s = setForm(s, '800000199', { invoice_date: '' });
  const st = reviewState(s, { truckloads: [] });
  assert.equal(st.dayMarks.length, 1);
  assert.deepEqual([st.dayMarks[0].number, st.dayMarks[0].dayMark.reason], ['5550009', 'unread']);
  const other = st.view.find((v) => v.paper.form.delivery_no === '800000199');
  assert.deepEqual([other.dayWaiting, other.clean], [true, false]);
  assert.deepEqual(st.clean.map((v) => v.paper.form.delivery_no).sort(), ['800000101', '800000102']);
  assert.equal(st.unresolved, 1, 'one thing to do for the whole truck');
  assert.equal(st.canConfirm, true, 'the clean ones do not wait for it');

  // One SIV of a truck with no date read beside one that has it: the truck takes that date.
  const half = setForm(matched(sessionOf([...sivDocs(TRUCK.sivA), ...sivDocs(TRUCK.sivB)])), '800000101', { invoice_date: '' });
  assert.deepEqual(reviewState(half, {}).dayMarks, []);
});

test('SIVs of one new truck that disagree on the date mark that truck, with a day to tap for each', () => {
  const s = setForm(matched(sessionOf([...sivDocs(TRUCK.sivA), ...sivDocs(TRUCK.sivB)])), '800000101', { invoice_date: '2026-12-05' });
  const st = reviewState(s, {});
  assert.equal(st.dayMarks.length, 1);
  assert.deepEqual(st.dayMarks[0].dayMark, {
    reason: 'disagree', printed: [PRINTED, '2026-12-05'], choices: [TRUCK_DAY, '2026-12-04'],
  });
  assert.equal(st.clean.length, 0);
  assert.equal(st.canConfirm, false);
});

test('the day a person picks for a marked truck is theirs, and goes with its SIVs', async () => {
  let s = setForm(matched(sessionOf(sivDocs(TRUCK.sivB))), '800000102', { invoice_date: '' });
  let st = reviewState(s, {});
  s = answerDay(s, st.dayMarks[0].key, '2026-12-01');
  st = reviewState(s, {});
  assert.deepEqual(st.dayMarks, []);
  const [d] = st.dests.values();
  assert.deepEqual([d.day, d.daySource], ['2026-12-01', 'person']);
  const io = fakeIo();
  await confirmSession(s, st, io);
  const [, payload, target] = io.calls.find((x) => x[0] === 'siv');
  assert.deepEqual([payload.received_at, payload.day_source, target.received_at], ['2026-12-01', 'person', '2026-12-01']);
});

test('a date the two readers read differently waits on that paper’s own mark, never on a truck mark', () => {
  let s = matched(sessionOf(sivDocs(TRUCK.sivB)));
  s = { ...s, papers: s.papers.map((p) => ({ ...p, differ: { invoice_date: { choices: [PRINTED, '2026-12-08'], filled: PRINTED } } })) };
  let st = reviewState(s, {});
  assert.deepEqual(st.dayMarks, []);
  assert.ok(st.view[0].blocking.some((m) => m.id === 'differ:invoice_date'));
  assert.equal(st.clean.length, 0);
  s = { ...s, papers: s.papers.map((p) => chooseValue(p, 'invoice_date', '2026-12-08')) };
  st = reviewState(s, {});
  assert.equal([...st.dests.values()][0].day, '2026-12-07');
  assert.equal(st.clean.length, 1);
});

test('Confirm waits on every unresolved mark, and on the reading', () => {
  let s = onDay(matched(sessionOf([manifestDoc(), ...sivDocs({ ...TRUCK.sivB, printed: { total: c('1.00') } })])), TRUCK_DAY);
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
  let k = 0;
  return {
    calls,
    profileKey: 'josie@leyblestore.com',
    logSiv: async (payload, target) => {
      calls.push(['siv', payload, target]);
      k += 1;
      const truckloadFields = target.id ? { truckload_id: target.id }
        : { truckload_key: target.client_key, truckload_number: target.number_hint ?? null, received_at: target.received_at };
      return { synced: online, deliveryRef: online ? null : `1A-DEL-0000${k}`, truckloadFields };
    },
    save: async (s) => s,
    keepPhotos: async (records) => { calls.push(['photos', records]); },
  };
}

test('one Confirm enters every SIV into its truckload, keeps the photos, and says where each went', async () => {
  const s = onDay(matched(sessionOf([...sivDocs(TRUCK.sivB), manifestDoc(), ...sivDocs(TRUCK.sivA)])), TRUCK_DAY);
  const listed = [{ id: 41, status: 'incomplete', received_at: TRUCK_DAY, sivs: [{ load_no: '5550001' }] }];
  const st = reviewState(s, { truckloads: listed });
  const io = fakeIo();
  const out = await confirmSession(s, st, io);
  const kinds = io.calls.map((x) => x[0]);
  assert.deepEqual(kinds, ['siv', 'photos', 'siv', 'photos', 'photos'], 'no load manifest is entered; its photo is kept last');
  const sivs = io.calls.filter((x) => x[0] === 'siv');
  assert.deepEqual(sivs.map((x) => x[1].delivery_no).sort(), ['800000101', '800000102']);
  assert.ok(sivs.every((x) => x[2].id === 41), 'joined by Load No');
  const a = sivs.find((x) => x[1].delivery_no === '800000101')[1];
  assert.equal(a.received_at, TRUCK_DAY);
  assert.equal(a.supplier_name, 'Coca-Cola');
  assert.deepEqual(a.items.map((i) => [i.product_id, i.cases, i.unit_price, i.bo_cases, i.quantity_received]),
    [[1, 30, '250.00', 0, 30], [2, 12, '250.00', 0, 12], [3, 6, '480.00', 0, 6]]);
  assert.equal(a.printed_total, '13172.41');
  assert.equal(a.empties.length > 0, true, 'the printed Empties block still goes with it');
  assert.equal(out.entered.length, 2);
  assert.deepEqual(out.where.map((w) => [w.kind, w.number, w.sivs.length]), [['existing', '5550001', 2]]);
  assert.ok(out.session.papers.every((p) => p.entered));
  const photos = io.calls.filter((x) => x[0] === 'photos').flatMap((x) => x[1]);
  assert.equal(photos.length, 4, 'every page of every entered SIV, and the load manifest');
  assert.ok(photos.some((r) => r.paper.kind === 'siv' && r.paper.number === '800000101' && r.page.n === 2));
  const manifest = photos.find((r) => r.paper.kind === 'manifest');
  assert.deepEqual([manifest.paper.number, manifest.truckload.id], ['5550001', 41], 'kept with its truckload');
  assert.equal(finished(out.session, reviewState(out.session, {})), true);
  assert.deepEqual(pagesToDiscard(out.session), []);
});

test('two Load Nos in one set: two new truckloads, each dated the day taken, and the result names both', async () => {
  const s = onDay(matched(sessionOf([...sivDocs(TRUCK.sivB), ...sivDocs(TRUCK.sivOther), ...sivDocs(TRUCK.sivA)])), TRUCK_DAY);
  const io = fakeIo();
  const out = await confirmSession(s, reviewState(s, { truckloads: [] }), io);
  const targets = io.calls.filter((x) => x[0] === 'siv').map((x) => [x[1].delivery_no, x[2]]);
  const keyOf = (no) => targets.find(([d]) => d === no)[1].client_key;
  assert.equal(keyOf('800000101'), keyOf('800000102'), 'one Load No, one truckload');
  assert.notEqual(keyOf('800000101'), keyOf('800000199'));
  assert.ok(targets.every(([, t]) => t._local && t.received_at === TRUCK_DAY));
  assert.equal(targets.find(([d]) => d === '800000199')[1].number_hint, '5550009');
  assert.deepEqual(out.where.map((w) => [w.kind, w.number, w.sivs.sort()]), [
    ['new', '5550001', ['800000101', '800000102']], ['new', '5550009', ['800000199']],
  ]);
});

test('offline, Confirm still enters every SIV to sync, each carrying its Load No so it lands in the right truckload', async () => {
  const s = onDay(matched(sessionOf([...sivDocs(TRUCK.sivA), ...sivDocs(TRUCK.sivB)])), TRUCK_DAY);
  const out = await confirmSession(s, reviewState(s, {}), fakeIo({ online: false }));
  assert.equal(out.entered.length, 2);
  const entered = out.session.papers.map((p) => p.entered);
  assert.ok(entered.every((e) => e.synced === false));
  assert.ok(entered.every((e) => e.truckload.truckload_number === '5550001' && e.truckload.truckload_key === entered[0].truckload.truckload_key));
});

test('BO typed under Returns goes into the SIV and keeps those cases out of stock', async () => {
  let s = onDay(matched(sessionOf(sivDocs(TRUCK.sivB))), TRUCK_DAY);
  s = { ...s, papers: s.papers.map((p) => ({ ...p, form: { ...p.form, full_rows: [{ _key: 'r', line_key: p.form.lines[1]._key, cases: '2', kind: 'bo' }] } })) };
  const io = fakeIo();
  await confirmSession(s, reviewState(s, {}), io);
  const item = io.calls.find((x) => x[0] === 'siv')[1].items[1];
  assert.deepEqual([item.cases, item.bo_cases, item.cancelled_cases, item.quantity_received], [8, 2, 0, 6]);
});

test('a refused SIV is kept with its reason; nothing else is lost, and a second Confirm uses the same new truckload', async () => {
  const s = onDay(matched(sessionOf([...sivDocs(TRUCK.sivA), ...sivDocs(TRUCK.sivB)])), TRUCK_DAY);
  const io = fakeIo();
  const real = io.logSiv;
  io.logSiv = async (payload, target) => (payload.delivery_no === '800000102'
    ? { refused: 'That Delivery No is already entered.' } : real(payload, target));
  let saved = s;
  io.save = async (next) => { saved = next; return next; };
  const out = await confirmSession(s, reviewState(s, {}), io);
  assert.equal(out.refused.length, 1);
  assert.equal(out.entered.length, 1);
  assert.match(out.session.papers.find((p) => p.form.delivery_no === '800000102').error, /already entered/);
  const first = io.calls.find((x) => x[0] === 'siv')[2].client_key;
  const io2 = fakeIo();
  await confirmSession(saved, reviewState(saved, {}), io2);
  assert.equal(io2.calls.find((x) => x[0] === 'siv')[2].client_key, first);
});

// ── Confirm enters the clean papers ──────────────────────────────────────────

const markTotal = (s, deliveryNo) => ({
  ...s, papers: s.papers.map((p) => (p.form.delivery_no === deliveryNo ? { ...p, form: { ...p.form, printed_total: '1.00' } } : p)),
});

test('clean is one rule: no open mark, the second reading in (or off), and the truck’s day not waiting on a person', () => {
  const s = matched(sessionOf(sivDocs(TRUCK.sivB)));
  const st = reviewState(s, {});
  const [v] = st.view;
  const d = [...st.dests.values()][0];
  assert.equal(isClean(v, d), true);
  assert.equal(isClean({ ...v, blocking: [{ id: 'x' }] }, d), false, 'an open fix or check mark');
  for (const state of ['waiting', 'stopped']) {
    assert.equal(isClean({ ...v, paper: { ...v.paper, second: { state } } }, d), false, `second reading ${state}`);
  }
  for (const state of ['both', 'off']) {
    assert.equal(isClean({ ...v, paper: { ...v.paper, second: { state } } }, d), true, `second reading ${state}`);
  }
  assert.equal(isClean(v, { ...d, dayWaiting: true, day: null }), false, 'the truck’s day waits on a person');
  assert.equal(isClean({ ...v, leftOut: true }, d), false);
  assert.equal(isClean({ ...v, paper: { ...v.paper, entered: { at: 'x' } } }, d), false, 'never entered twice');
});

test('Confirm enters the clean SIVs and leaves the rest as they are; once fixed, the same Confirm enters them into the same truckload', async () => {
  let s = markTotal(matched(sessionOf([...sivDocs(TRUCK.sivA), ...sivDocs(TRUCK.sivB), ...sivDocs(TRUCK.sivOther)])), '800000102');
  let st = reviewState(s, { truckloads: [] });
  assert.deepEqual(st.clean.map((v) => v.paper.form.delivery_no).sort(), ['800000101', '800000199']);
  assert.equal(st.remain, 1);
  const io = fakeIo();
  io.save = async (next) => { s = next; return next; };
  const out = await confirmSession(s, st, io);
  assert.deepEqual(out.entered.map((p) => p.form.delivery_no).sort(), ['800000101', '800000199']);
  const left = paperOf(out.session, '800000102');
  assert.equal(left.entered, null, 'the marked one stays behind');
  assert.equal(left.form.printed_total, '1.00', 'as it was');
  st = reviewState(out.session, { truckloads: [] });
  assert.equal(finished(out.session, st), false, 'the set is not done');
  assert.deepEqual(st.toEnter.map((v) => v.paper.form.delivery_no), ['800000102']);
  assert.equal(st.canConfirm, false);

  // Fixed: the same Confirm enters it, into the truckload the first tap started.
  s = { ...out.session, papers: out.session.papers.map((p) => (p.form.delivery_no === '800000102' ? { ...p, accepted: { 'sum:total': true } } : p)) };
  st = reviewState(s, { truckloads: [] });
  assert.deepEqual(st.clean.map((v) => v.paper.form.delivery_no), ['800000102']);
  const io2 = fakeIo();
  const out2 = await confirmSession(s, st, io2);
  const sivs = io2.calls.filter((x) => x[0] === 'siv');
  assert.deepEqual(sivs.map((x) => x[1].delivery_no), ['800000102'], 'nothing is entered twice');
  const firstKey = io.calls.find((x) => x[0] === 'siv' && x[1].delivery_no === '800000101')[2].client_key;
  assert.equal(sivs[0][2].client_key, firstKey, 'the same truckload');
  assert.equal(sivs[0][2].received_at, TRUCK_DAY, 'on the day the truckload already has');
  assert.equal(finished(out2.session, reviewState(out2.session, {})), true, 'the set is done when nothing remains');
  assert.deepEqual(enteredWhere(out2.session).where.map((w) => [w.number, w.sivs.sort()]),
    [['5550001', ['800000101', '800000102']], ['5550009', ['800000199']]]);
});

test('a paper waiting for its second reading, or stopped, stays behind and no longer holds the others', async () => {
  for (const second of [{ state: 'waiting' }, { state: 'stopped', why: 'limit' }, { state: 'stopped', why: 'key_refused' }, { state: 'stopped', why: 'unusable' }]) {
    let s = matched(sessionOf([...sivDocs(TRUCK.sivA), ...sivDocs(TRUCK.sivB)]));
    s = { ...s, papers: s.papers.map((p) => (p.form.delivery_no === '800000102' ? { ...p, second } : p)) };
    const st = reviewState(s, {});
    assert.deepEqual(st.clean.map((v) => v.paper.form.delivery_no), ['800000101'], JSON.stringify(second));
    assert.equal(st.waitingSecond.length, 1);
    assert.equal(st.canConfirm, true);
    const io = fakeIo();
    await confirmSession(s, st, io);
    assert.deepEqual(io.calls.filter((x) => x[0] === 'siv').map((x) => x[1].delivery_no), ['800000101']);
  }
});

test('the match question asks only about the papers Confirm will enter', () => {
  const s = markTotal(applyAnswers(sessionOf([...sivDocs(TRUCK.sivA), ...sivDocs(TRUCK.sivB)]), { '900101': 1, '900102': 2, '900103': 3 }), '800000102');
  // 900104 is on SIV B only, which is not clean.
  assert.deepEqual(matchQuestions(reviewState(s, {})).map((q) => q.article_no), []);
});

test('Answer on an SIV that is not ready to Confirm asks about that SIV\'s own new articles', () => {
  const s = markTotal(applyAnswers(sessionOf([...sivDocs(TRUCK.sivA), ...sivDocs(TRUCK.sivB)]), { '900101': 1, '900102': 2, '900103': 3 }), '800000102');
  const st = reviewState(s, {});
  const b = st.view.find((v) => v.paper.form.delivery_no === '800000102');
  assert.equal(b.clean, false, 'SIV B is not ready to Confirm');
  assert.deepEqual(matchQuestions(st, b).map((q) => q.article_no), ['900104']);
  // And with nothing clean at all, or a photo still being read.
  const none = markTotal(s, '800000101');
  assert.deepEqual(reviewState(none, {}).clean, []);
  const bNone = reviewState(none, {}).view.find((v) => v.paper.form.delivery_no === '800000102');
  assert.deepEqual(matchQuestions(reviewState(none, {}), bNone).map((q) => q.article_no), ['900104']);
  const reading = { ...s, pages: [...s.pages, { id: 'x', state: 'waiting', photo: { path: '/x' } }] };
  const stR = reviewState(reading, {});
  assert.deepEqual(matchQuestions(stR, stR.view.find((v) => v.paper.form.delivery_no === '800000102')).map((q) => q.article_no), ['900104']);
  // Confirm still asks only about the papers it will enter.
  assert.deepEqual(matchQuestions(st).map((q) => q.article_no), []);
});

test('the load manifest’s photo goes with its own truckload, on whichever Confirm makes it', async () => {
  // Its truck's only SIV is marked; another truck's is clean.
  let s = markTotal(matched(sessionOf([manifestDoc(), ...sivDocs(TRUCK.sivB), ...sivDocs(TRUCK.sivOther)])), '800000102');
  let st = reviewState(s, { truckloads: [] });
  const io = fakeIo();
  io.photoIdOf = (pageId) => `photo-${pageId}`;
  const out = await confirmSession(s, st, io);
  const first = io.calls.filter((x) => x[0] === 'siv');
  assert.deepEqual(first.map((x) => x[1].delivery_no), ['800000199']);
  assert.equal(first[0][1].manifest_photo_ids, undefined, 'not given to another truck');
  assert.ok(!io.calls.some((x) => x[0] === 'photos' && x[1].some((r) => r.paper.kind === 'manifest')));

  s = { ...out.session, papers: out.session.papers.map((p) => (p.form.delivery_no === '800000102' ? { ...p, accepted: { 'sum:total': true } } : p)) };
  st = reviewState(s, { truckloads: [] });
  const io2 = fakeIo();
  io2.photoIdOf = (pageId) => `photo-${pageId}`;
  const out2 = await confirmSession(s, st, io2);
  const [[, payload, target]] = io2.calls.filter((x) => x[0] === 'siv');
  assert.equal(payload.delivery_no, '800000102');
  assert.equal(payload.manifest_photo_ids.length, 1, 'its own truck’s SIV carries it');
  const manifest = io2.calls.filter((x) => x[0] === 'photos').flatMap((x) => x[1]).find((r) => r.paper.kind === 'manifest');
  assert.equal(manifest.truckload.client_key, target.client_key, 'kept with that truckload');
  assert.equal(out2.session.keptPages.length, 1);
});
