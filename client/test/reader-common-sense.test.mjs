// Papers by photo — common sense from what the app already knows:
//   1. the tablet's reader takes a printed label with a camera's slips in it ("Delivery
//      Wo", "Load N0"), and never takes one label for another
//   2. a Delivery No or Load No read one slip from a number the app already holds (the
//      AR, a load manifest in the set, a truckload) is put right, or asked about
//   3. a truck whose SIV dates were not read, or disagree, is dated from its load manifest
// The tablet's reader runs on Android only: these read text and boxes laid out like the
// real papers (test/fixtures/syntheticPapers.mjs). Every number here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TRUCK, manifestPage, paperRead, sivPages } from './fixtures/syntheticPapers.mjs';
import {
  hasPhrase, labelLetters, readPageCounter, whichLabel,
} from '../src/pages/incoming/photo/readText.js';
import { SIV_HEADER_LABELS, placeSivPage, sivHeader } from '../src/pages/incoming/photo/sivRead.js';
import { pageKind, placeManifestPage } from '../src/pages/incoming/photo/manifestRead.js';
import { buildReviewPapers, groupPages } from '../src/pages/incoming/photo/truckloadRead.js';
import {
  arNumbers, knownLoadNos, likelyDeliveryNo, oneSlip, withKnownNumbers,
} from '../src/pages/incoming/photo/knownNumbers.js';
import { chooseValue, readerNotes, sivMarks } from '../src/pages/incoming/photo/reviewMarks.js';
import {
  answerDay, applyAnswers, confirmSession, manifestDays, newSession, placePage, rebuild, reviewState,
} from '../src/pages/incoming/photo/photoSession.js';

let n = 0;
function page(doc, over = {}) {
  n += 1;
  return { id: `cs-${n}`, photo: { path: `/photos/${n}.jpg`, w: 1800, h: 2600 }, ...placePage(doc), ...over };
}
// A paper with some of its printed text read otherwise: [as printed, as read] pairs.
const misread = (paper, pairs) => ({
  ...paper,
  texts: paper.texts.map((t) => {
    let text = t.text;
    for (const [from, to] of pairs) text = text.replace(from, to);
    return { ...t, text };
  }),
});
const sivDocs = (spec, pairs = []) => sivPages(spec).map((p) => paperRead(misread(p, pairs)));
const manifestDoc = (spec = TRUCK.manifest, pairs = []) => paperRead(misread(manifestPage(spec), pairs));
const headerOf = (text) => sivHeader(text.split('\n').map((t) => ({ text: t })));

function sessionOf(docs) {
  let s = { ...newSession(), day: '2026-12-02' };
  for (const d of docs) s = { ...s, pages: [...s.pages, page(d)] };
  return applyAnswers(rebuild(s), { '900101': 1, '900102': 2, '900103': 3, '900104': 4 });
}
const view = (st, deliveryNo) => st.view.find((v) => v.paper.form.delivery_no === deliveryNo);
const open = (marks) => marks.filter((m) => !m.resolved);
// The AR as the device holds it: the bills with no SIV yet, and some that have one.
const ar = (notEntered, withSiv = []) => ({
  statement: { reading_id: 1, read_at: '2026-12-04T01:00:00Z', statement_as_of: '2026-12-04' },
  bills: {
    differs: [], cant_compare: [], matches: withSiv.map((d) => ({ delivery_no: d })),
    not_entered: notEntered.map((d) => (typeof d === 'string' ? { delivery_no: d } : d)),
  },
});

// ── 1. Labels read with a camera's slips ─────────────────────────────────────

test('each header label is read through one or two slips, a missing or extra space, and look-alike characters', () => {
  const cases = [
    ['Delivery Wo:812345670', 'delivery_no', '812345670'],
    ['Dellvery No: 812345670', 'delivery_no', '812345670'],
    ['Dellvery Wo: 812345670', 'delivery_no', '812345670'],
    ['DeliveryNo:812345670', 'delivery_no', '812345670'],
    ['Delivery  No : 812345670', 'delivery_no', '812345670'],
    ['Delivery No812345670', 'delivery_no', '812345670'],
    ['Load N0 : 0004440001', 'load_no', '0004440001'],
    ['Loab No: 0004440001', 'load_no', '0004440001'],
    ['LoadNo:0004440001', 'load_no', '0004440001'],
    ['0rd.No: 7770001234', 'order_no', '7770001234'],
    ['Ord. N0: 7770001234', 'order_no', '7770001234'],
  ];
  for (const [text, field, value] of cases) assert.equal(headerOf(text)[field], value, text);
  assert.equal(headerOf('Dato:12/03/2026').date, '12/03/2026');
  assert.equal(headerOf('Payment terms: 7 dav fron billing day').terms_days, 7);
  assert.deepEqual(headerOf('Paqe:1 0f 2').page, { n: 1, of: 2 });
  assert.deepEqual(readPageCounter('Page l of 2'), { n: 1, of: 2 });
  assert.equal(readPageCounter('Page 3 of 2'), null, 'a page past the count is not a counter');
});

test('the strict spellings read exactly as before', () => {
  const h = headerOf('Delivery No: 812345670\nOrd.No: 7770001234\nLoad No : 0004440001\nDate:12/03/2026\nPayment terms: 7 day from billing day\nPage:2 of 2');
  assert.deepEqual(h, {
    delivery_no: '812345670', order_no: '7770001234', load_no: '0004440001',
    date: '12/03/2026', terms_days: 7, page: { n: 2, of: 2 },
  });
});

test('the "… No" labels are never taken for one another: Driver No and Outlet No are never the Delivery No', () => {
  // Made-up numbers of a Delivery No's length beside each of the other labels.
  const header = [
    'Driver No: 911111111  Load No : 0004440001',
    'Outlet No: 922222222  Bill to No: 933333333',
    'PO.No: 944444444  Tel.No: 955555555',
  ].join('\n');
  assert.equal(headerOf(header).delivery_no, null, 'no Delivery No printed: none is taken');
  assert.equal(headerOf(header).load_no, '0004440001');
  // With slips in them too.
  const slipped = 'Drlver Wo: 911111111\n0utlet Wo: 922222222\nBil to No: 933333333\nP0.No: 944444444';
  assert.equal(headerOf(slipped).delivery_no, null);
  assert.equal(headerOf(slipped).order_no, null, 'PO.No is not the Ord.No');
  // Beside the real one, each keeps its own.
  const both = `${header}\nDelivery Wo: 812345670\nOrd.No: 7770001234`;
  assert.deepEqual([headerOf(both).delivery_no, headerOf(both).order_no], ['812345670', '7770001234']);
  // Each other label is closer to itself than to the Delivery No.
  for (const printed of ['Driver No', 'Outlet No', 'Drlver No', 'Outiet Wo', 'Bill to No', 'PO.No', 'Tel.No']) {
    assert.notEqual(whichLabel(printed, SIV_HEADER_LABELS)?.name, 'delivery_no', printed);
  }
  // Equally close to two labels: neither is taken.
  assert.equal(whichLabel('Lord No', SIV_HEADER_LABELS), null, 'as close to Load No as to Ord.No');
  assert.equal(whichLabel('Bil to No', SIV_HEADER_LABELS), null, 'as close to Bill to No as to PO.No');
});

test('a value found through a misread Delivery No label must still be shaped like one', () => {
  assert.equal(headerOf('Delivery Wo: 1234567').delivery_no, null, 'seven digits after a misread label: not taken');
  assert.equal(headerOf('Delivery Wo: 81234567').delivery_no, '81234567', 'one digit short is still taken (it may be put right)');
  assert.equal(headerOf('Delivery No: 1234567').delivery_no, '1234567', 'the label read exactly: as before');
});

test('look-alikes are one letter: "Dellvery N0" is "Delivery No"', () => {
  assert.equal(labelLetters('Dellvery N0'), labelLetters('Delivery No'));
  assert.equal(labelLetters('Load No: 0004440001'), 'loadno', 'a number is not part of a label');
  assert.ok(hasPhrase('TRANSACTlON SUMMRY', 'TRANSACTION SUMMARY', 3));
});

test('a two-page SIV whose page 1 reads "Delivery Wo" joins its page 2 as one paper', () => {
  // Page 1's label read "Delivery Wo", page 2's read right.
  const [p1, p2] = sivPages(TRUCK.sivA);
  const docs = [paperRead(misread(p1, [['Delivery No:', 'Delivery Wo:']])), paperRead(p2)];
  assert.ok(docs[0].lines.some((l) => l.text.startsWith('Delivery Wo:')));
  assert.equal(pageKind(docs[0]).kind, 'siv', 'still an SIV page');
  const pages = [page(docs[1]), page(docs[0])]; // in either order
  assert.deepEqual(pages.map((p) => p.placed.header.delivery_no), ['800000101', '800000101']);
  const { sivs } = groupPages(pages);
  assert.equal(sivs.length, 1);
  assert.deepEqual(sivs[0].pages.map((p) => p.n), [1, 2]);
});

test('the block titles are read through a slip, and one is never taken for another', () => {
  const docs = sivDocs(TRUCK.sivA, [
    ['EMPTIES', 'ENPTIES'], ['TOTAL ENPTIES', 'TOTAL EMPTlES'], ['TRANSACTION SUMMARY', 'TRANSACTlON SUMMRY'],
    [/^Total$/, 'Tota1'], ['Page:', 'Paqe:'],
  ]);
  const last = placeSivPage(docs[1]);
  assert.equal(last.found.empties, true);
  assert.equal(last.empties.rows.length, 1);
  assert.equal(last.empties.total_count, 2);
  assert.equal(last.found.summary, true);
  assert.notEqual(last.summary.total, null, 'the Total read beside its slipped label');
  assert.deepEqual(last.header.page, { n: 2, of: 2 });
  // A Grand Total or a Sub Total line is never the summary's Total.
  const grand = sivDocs(TRUCK.sivB, [[/^Total$/, 'Grand Total']]);
  assert.equal(placeSivPage(grand[0]).summary.total, null);
});

test('the load manifest’s labels are read through a slip', () => {
  const doc = manifestDoc(TRUCK.manifest, [
    ['Shipment Number:', 'Shlpment Numbor:'], ['Delivery Date', 'Dellvery Dato'],
    ['Total For Delivered Products', 'Total For Dellvered Products'], ['Page 1 of 1', 'Paqe 1 0f 1'],
  ]);
  assert.equal(pageKind(doc).kind, 'manifest');
  const m = placeManifestPage(doc);
  assert.equal(m.shipment_no, '5550001');
  assert.equal(m.delivery_date, '03.12.2026');
  assert.deepEqual(m.page, { n: 1, of: 1 });
  assert.equal(m.total_delivered, 60);
  // "Lic. Number" is never the Shipment Number; "Delivery Plant" never the Delivery Date.
  const lic = paperRead({
    kind: 'manifest', w: 1800, h: 2600,
    texts: [{ text: 'Lic. Number: 6660001', x: 90, y: 220, size: 34, anchor: 'start' },
      { text: 'Shipment Number: 5550001', x: 90, y: 270, size: 34, anchor: 'start' }],
  });
  assert.equal(placeManifestPage(lic).shipment_no, '5550001');
});

// ── 2. A number one slip from a known one ────────────────────────────────────

test('one slip: one digit different, or one missing or extra — nothing further', () => {
  assert.equal(oneSlip('800000101', '800000107'), 'digit');
  assert.equal(oneSlip('80000101', '800000101'), 'length');
  assert.equal(oneSlip('8000001011', '800000101'), 'length');
  assert.equal(oneSlip('800000101', '800000101'), null);
  assert.equal(oneSlip('800000101', '800000177'), null);
  assert.equal(oneSlip('800000101', '80000177'), null);
});

test('the AR: what is on it, and which bills could be one read wrong (never an offset’s remainder)', () => {
  const nums = arNumbers(ar([{ delivery_no: '800000107' }, { delivery_no: '800000108', only_remainder: true },
    { delivery_no: '800000109', maybe_remainder: true }], ['800000201']));
  assert.deepEqual([...nums.on].sort(), ['800000107', '800000108', '800000109', '800000201']);
  assert.deepEqual(nums.open, ['800000107']);
  assert.equal(arNumbers(null), null, 'no AR held: nothing');
});

// sivB as read, with its Delivery No read as `read` (and the second reader's reading).
function sivBRead(read, { second = null } = {}) {
  const s = sessionOf(sivDocs(TRUCK.sivB, [['800000102', read]]));
  if (!second) return s;
  return { ...s, papers: s.papers.map((p) => ({ ...p, differ: { delivery_no: { choices: [read, second], filled: read } } })) };
}

test('a Delivery No one digit off the only such bill on the AR, read so by the second reader too: put right, with a note', async () => {
  const s = sivBRead('800000182', { second: '800000102' });
  const st = reviewState(s, { arCheck: ar(['800000102']) });
  const v = st.view[0];
  assert.equal(v.paper.form.delivery_no, '800000102');
  assert.deepEqual(open(v.marks), [], 'nothing to check: the two readers’ difference is settled');
  const [note] = readerNotes(v.paper).filter((x) => x.type === 'known');
  assert.equal(note.type, 'known');
  assert.equal(note.text, 'Delivery No: 800000102. Read as 800000182; the AR has 800000102 with no SIV yet, one digit from it, and the second reader read 800000102.');
  assert.equal(st.canConfirm, true);
  // Confirm enters the number put right, and keeps it on the paper.
  const calls = [];
  const out = await confirmSession(s, st, {
    profileKey: 'a', save: async (x) => x, keepPhotos: async () => {},
    logSiv: async (payload, target) => { calls.push(payload); return { synced: true, truckloadFields: { truckload_key: target.client_key } }; },
  });
  assert.equal(calls[0].delivery_no, '800000102');
  assert.equal(out.session.papers[0].form.delivery_no, '800000102');
  // The session itself still holds the paper as read until then: nothing is stored early.
  assert.equal(s.papers[0].form.delivery_no, '800000182');
});

test('a Delivery No that cannot be one (a digit missing or extra), one slip from the only such bill: put right', () => {
  for (const read of ['80000102', '8000001022']) {
    const st = reviewState(sivBRead(read), { arCheck: ar(['800000102']) });
    assert.equal(st.view[0].paper.form.delivery_no, '800000102', read);
    assert.match(readerNotes(st.view[0].paper).find((x) => x.type === 'known').text, /cannot be a Delivery No \(not 9 digits\)/);
  }
});

test('a real-looking Delivery No one digit off a bill, with no second source: asked, the AR’s number offered first', () => {
  const s = sivBRead('800000182');
  let st = reviewState(s, { arCheck: ar(['800000102']) });
  const v = st.view[0];
  assert.equal(v.paper.form.delivery_no, '800000182', 'the box keeps what was read');
  const mark = v.marks.find((m) => m.id === 'differ:delivery_no');
  assert.deepEqual(mark.choices, ['800000102', '800000182']);
  assert.equal(mark.text, 'Delivery No: check it on the paper. 800000102 is on the AR with no SIV yet, one digit from 800000182 as read.');
  assert.equal(mark.resolved, false);
  assert.equal(st.canConfirm, false);
  // Tapping what was read settles it, and it is never asked again.
  const tapped = { ...s, papers: s.papers.map((p) => chooseValue(p, 'delivery_no', '800000182')) };
  st = reviewState(tapped, { arCheck: ar(['800000102']) });
  assert.equal(st.view[0].paper.form.delivery_no, '800000182');
  assert.deepEqual(open(st.view[0].marks), []);
});

test('a Delivery No is left alone: on the AR, two bills equally close, a bill already entered or held here, no AR, or typed by the person', () => {
  const alone = (s, ctx, why) => {
    const st = reviewState(s, ctx);
    const v = st.view[0];
    assert.equal(v.paper.form.delivery_no, s.papers[0].form.delivery_no, why);
    assert.equal(v.marks.some((m) => m.id === 'differ:delivery_no'), false, why);
    assert.deepEqual(readerNotes(v.paper).filter((x) => x.type === 'known'), [], why);
  };
  const s = sivBRead('800000182');
  alone(s, { arCheck: ar(['800000102'], ['800000182']) }, 'the number read is on the AR');
  alone(s, { arCheck: ar(['800000102', '800000172']) }, 'two bills equally close');
  alone(sivBRead('80000018'), { arCheck: ar(['800000183', '800000184']) }, 'equally close, even when it cannot be real');
  alone(s, { arCheck: ar(['800000102']), findDuplicate: (k) => (k === '800000102' ? { delivery_no: k } : null) },
    'the bill is already entered');
  alone(s, { arCheck: null }, 'no AR on the device');
  alone(s, {}, 'no AR on the device');
  const typed = { ...s, papers: s.papers.map((p) => ({ ...p, form: { ...p.form, delivery_no: '800000189' } })) };
  alone(typed, { arCheck: ar(['800000199']) }, 'typed by the person');
  // Held by another SIV in the set: not taken a second time.
  const two = sessionOf([...sivDocs(TRUCK.sivB, [['800000102', '800000182']]), ...sivDocs(TRUCK.sivOther, [['800000199', '800000102']])]);
  const st = reviewState(two, { arCheck: ar(['800000102']) });
  assert.deepEqual(st.view.map((v) => v.paper.form.delivery_no).sort(), ['800000102', '800000182']);
  assert.equal(view(st, '800000182').marks.some((m) => m.id === 'differ:delivery_no'), false);
});

test('likelyDeliveryNo stands on the paper as read only', () => {
  const [p] = sivBRead('800000182').papers;
  const nums = arNumbers(ar(['800000102']));
  assert.deepEqual(likelyDeliveryNo(p, { ar: nums }), { value: '800000102', read: '800000182', settled: false, why: null });
  assert.equal(likelyDeliveryNo({ ...p, entered: { at: 'x' } }, { ar: nums }), null, 'an entered SIV is never changed');
});

// sivB (Load No 5550001) with its Load No read as `read`.
function loadRead(read, { second = null, docs = [] } = {}) {
  const s = sessionOf([...docs, ...sivDocs(TRUCK.sivB, [['Load No : 5550001', `Load No : ${read}`]])]);
  if (!second) return s;
  return { ...s, papers: s.papers.map((p) => ({ ...p, differ: { load_no: { choices: [read, second], filled: read } } })) };
}
const loadOf = (st) => st.view[0].paper.form.load_no;

test('a Load No one digit off a load manifest in the set, read so by the second reader: put right, and the SIV goes with that truck', () => {
  const s = loadRead('5550007', { second: '0005550001', docs: [manifestDoc()] });
  const st = reviewState(s, {});
  assert.equal(loadOf(st), '0005550001', 'as the second reader read it');
  assert.deepEqual(open(st.view[0].marks), []);
  assert.equal(readerNotes(st.view[0].paper).find((x) => x.type === 'known').text,
    'Load No: 0005550001. Read as 5550007; the load manifest here has 5550001, one digit from it, and the second reader read 0005550001.');
  assert.deepEqual([...st.dests.values()].map((d) => d.number), ['0005550001']);
});

test('a Load No with a digit missing or extra against a live truckload: put right without a second source', () => {
  const listed = [{ id: 41, received_at: '2026-12-02', sivs: [{ load_no: '0005550001' }] }];
  for (const read of ['555001', '55500011']) {
    const st = reviewState(loadRead(read), { truckloads: listed });
    assert.equal(loadOf(st), '5550001', read);
    assert.match(readerNotes(st.view[0].paper).find((x) => x.type === 'known').text, new RegExp(`a truckload on the list has 5550001, the same with one digit ${read.length < 7 ? 'missing' : 'extra'}`));
    assert.equal([...st.dests.values()][0].id, 41, 'it joins that truckload');
  }
});

test('a Load No one digit off a known one, with no second source, is left alone with no mark: Load Nos follow one another', () => {
  const listed = [{ id: 41, received_at: '2026-12-02', sivs: [{ load_no: '5550001' }] }];
  const st = reviewState(loadRead('5550002'), { truckloads: listed });
  assert.equal(loadOf(st), '5550002');
  assert.deepEqual(open(st.view[0].marks), []);
  assert.deepEqual(readerNotes(st.view[0].paper).filter((x) => x.type === 'known'), []);
  assert.equal([...st.dests.values()][0].kind, 'new', 'a truck of its own');
  // Two known Load Nos equally close: left alone even with a digit missing.
  const two = [...listed, { id: 42, received_at: '2026-12-02', sivs: [{ load_no: '5550011' }] }];
  assert.equal(loadOf(reviewState(loadRead('555001'), { truckloads: two })), '555001');
});

test('the known Load Nos: manifests read in the set and live truckloads, leading zeros ignored', () => {
  const s = sessionOf([manifestDoc({ ...TRUCK.manifest, shipment_no: '0005550003' })]);
  const known = knownLoadNos(s, [{ id: 1, sivs: [{ load_no: '005550004' }] }, { id: 2, status: 'voided', sivs: [{ load_no: '5550005' }] }]);
  assert.deepEqual([...known].map(([k, v]) => [k, v.source]), [['5550003', 'manifest'], ['5550004', 'truckload']]);
  assert.deepEqual(withKnownNumbers([], { knownLoads: known }), []);
});

// ── 3. The truck’s day from its load manifest ────────────────────────────────

const setDate = (s, date) => ({ ...s, papers: s.papers.map((p) => ({ ...p, form: { ...p.form, invoice_date: date } })) });

test('a truck whose SIV dates were not read is dated from its load manifest: its Delivery Date minus one, a first guess, nobody asked', async () => {
  const s = setDate(sessionOf([manifestDoc(), ...sivDocs(TRUCK.sivB)]), '');
  assert.deepEqual([...manifestDays(s)], [['5550001', '2026-12-03']]);
  const st = reviewState(s, {});
  assert.deepEqual(st.dayMarks, []);
  const [d] = st.dests.values();
  assert.deepEqual([d.day, d.daySource, d.dayFrom, d.dayWaiting], ['2026-12-02', 'guess', 'manifest', false]);
  assert.equal(st.canConfirm, true);
  const calls = [];
  await confirmSession(s, st, {
    profileKey: 'a', save: async (x) => x, keepPhotos: async () => {},
    logSiv: async (payload, target) => { calls.push([payload, target]); return { synced: true, truckloadFields: {} }; },
  });
  assert.deepEqual([calls[0][0].received_at, calls[0][0].day_source, calls[0][1].received_at], ['2026-12-02', 'guess', '2026-12-02'],
    'still a first guess the AR replaces');
});

test('SIVs that disagree on the date are dated from their manifest instead of asking', () => {
  let s = sessionOf([manifestDoc(), ...sivDocs(TRUCK.sivA), ...sivDocs(TRUCK.sivB)]);
  s = { ...s, papers: s.papers.map((p) => (p.form.delivery_no === '800000101' ? { ...p, form: { ...p.form, invoice_date: '2026-12-05' } } : p)) };
  const st = reviewState(s, {});
  assert.deepEqual(st.dayMarks, []);
  assert.deepEqual([...st.dests.values()].map((d) => [d.day, d.dayFrom]), [['2026-12-02', 'manifest']]);
});

test('the manifest never shifts a day the SIVs already give, a person’s answer, or a truckload that exists; with none read, the person is asked as before', () => {
  // The SIVs give a day: it stands, whatever the manifest says.
  const later = manifestDoc({ ...TRUCK.manifest, date: '09.12.2026' });
  let st = reviewState(sessionOf([later, ...sivDocs(TRUCK.sivB)]), {});
  assert.deepEqual([...st.dests.values()].map((d) => [d.day, d.dayFrom]), [['2026-12-02', null]]);
  // A person’s answer stands.
  let s = setDate(sessionOf([manifestDoc(), ...sivDocs(TRUCK.sivB)]), '');
  st = reviewState(s, {});
  s = answerDay(s, [...st.dests.keys()][0], '2026-11-30');
  assert.deepEqual([...reviewState(s, {}).dests.values()].map((d) => [d.day, d.daySource]), [['2026-11-30', 'person']]);
  // A truckload that exists keeps its own day.
  const listed = [{ id: 41, received_at: '2026-11-28', sivs: [{ load_no: '5550001' }] }];
  st = reviewState(setDate(sessionOf([manifestDoc(), ...sivDocs(TRUCK.sivB)]), ''), { truckloads: listed });
  assert.deepEqual([...st.dests.values()].map((d) => [d.kind, d.day]), [['existing', '2026-11-28']]);
  // Another truck’s manifest, or one whose Delivery Date was not read: asked as before.
  const other = manifestDoc({ ...TRUCK.manifest, shipment_no: '5550009' });
  st = reviewState(setDate(sessionOf([other, ...sivDocs(TRUCK.sivB)]), ''), {});
  assert.equal(st.dayMarks[0].dayMark.reason, 'unread');
  const undated = manifestDoc(TRUCK.manifest, [['Delivery Date 03.12.2026', 'Delivery Date']]);
  st = reviewState(setDate(sessionOf([undated, ...sivDocs(TRUCK.sivB)]), ''), {});
  assert.equal(st.dayMarks[0].dayMark.reason, 'unread');
});

test('the review papers are built as before: none of this is stored on them', () => {
  const pages = sivDocs(TRUCK.sivB, [['800000102', '800000182']]).map((d) => page(d));
  const { papers } = buildReviewPapers(pages);
  assert.equal(papers[0].form.delivery_no, '800000182');
  assert.equal(papers[0].known, undefined);
  assert.deepEqual(open(sivMarks(papers[0])), []);
});
