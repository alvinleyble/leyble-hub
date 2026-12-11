// The PartnerKonnect check on screen: the bar (pages/incoming/partnerkonnect/
// PartnerKonnectCheckBar.jsx), the full list behind it (PartnerKonnectCheckList.jsx) and
// each SIV's outcome in List by SIV (SivListScreen.jsx). The check itself is worked out
// by the server's own rule on an invented statement (fixtures/partnerKonnectCheck.mjs).
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { render, React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { __resetMemoryBackend } from '../src/offline/nativeStore.js';
import {
  CHECK, CHECK_NOTHING_ENTERED, DOCUMENTS, READINGS, SIVS, checkOf, doc, siv, sivOutcomesOf,
} from './fixtures/partnerKonnectCheck.mjs';

const require = createRequire(import.meta.url);
const { compactCheck } = require('../../server/src/lib/partnerKonnectCheck.js');

const PartnerKonnectCheckBar = (await import('../src/pages/incoming/partnerkonnect/PartnerKonnectCheckBar.jsx')).default;
const PartnerKonnectCheckList = (await import('../src/pages/incoming/partnerkonnect/PartnerKonnectCheckList.jsx')).default;
const SivListScreen = (await import('../src/pages/incoming/SivListScreen.jsx')).default;

const $ = (root, id) => root.querySelector(`[data-testid="${id}"]`);
const $$ = (root, id) => [...root.querySelectorAll(`[data-testid="${id}"]`)];
const settle = (n = 40) => act(async () => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); });
const WARNING = /amber|red|rose/;

let savedApi;
beforeEach(() => {
  savedApi = { get: api.get, request: api.request };
  __resetMemoryBackend();
});
afterEach(() => { Object.assign(api, savedApi); });

// ── The bar ───────────────────────────────────────────────────────────────────

test('the bar: the checked bills, their pesos, the other counts and the time of the reading', () => {
  const r = render(React.createElement(PartnerKonnectCheckBar, {
    check: CHECK, readingLine: 'Read 2:41 PM · 13 lines', onOpen: () => {},
  }));
  assert.equal($(r.container, 'pk-check-counts').textContent, 'Checked 5 of 8 bills: 2 match, 3 differ');
  const pesos = $(r.container, 'pk-check-pesos').textContent;
  assert.match(pesos, /PartnerKonnect asks ₱87,336\.37/);
  assert.match(pesos, /PartnerKonnect should ask ₱82,786\.37/);
  assert.equal($(r.container, 'pk-check-gap').textContent, '₱4,550.00 more than it should');
  assert.deepEqual([...$(r.container, 'pk-check-others').children].map((c) => c.textContent),
    ['2 not entered', '1 not seen', "1 can't compare yet", '2 others']);
  const [notEntered, notSeen, cant, others] = [...$(r.container, 'pk-check-others').children];
  assert.match(notSeen.className, WARNING, 'not seen may use the warning colour');
  for (const quiet of [notEntered, cant, others]) assert.doesNotMatch(quiet.className, WARNING, `${quiet.textContent} is plain`);
  assert.equal($(r.container, 'pk-reading-line').textContent, 'Read 2:41 PM · 13 lines');
  assert.equal($(r.container, 'pk-check-waiting'), null);
  r.unmount();
});

test('the bar with nothing checked: "Checked 0 of 8 bills" and no peso line', () => {
  const r = render(React.createElement(PartnerKonnectCheckBar, { check: CHECK_NOTHING_ENTERED, onOpen: () => {} }));
  assert.equal($(r.container, 'pk-check-counts').textContent, 'Checked 0 of 8 bills');
  assert.equal($(r.container, 'pk-check-pesos'), null);
  assert.deepEqual([...$(r.container, 'pk-check-others').children].map((c) => c.textContent), ['8 not entered', '2 others']);
  r.unmount();
});

test('the bar while this reading waits to reach the server: it says so and names the held check\'s time', () => {
  const r = render(React.createElement(PartnerKonnectCheckBar, {
    check: CHECK, fromCache: true, cachedAt: '2026-12-11T06:42:00.000Z', waiting: true, onOpen: () => {},
  }));
  assert.match($(r.container, 'pk-check-waiting').textContent,
    /^This reading is waiting to be sent to Leyble Hub\. Showing the last check held, from the reading of Dec 11, \d{1,2}:41 [AP]M\.$/);
  assert.ok($(r.container, 'pk-check-counts'), 'and the last outcomes held');
  r.unmount();
});

test('the gap in words: the same, or less than it should', () => {
  const same = { ...CHECK, pesos: { pk_asks: 100, should_ask: 100, gap: 0 } };
  let r = render(React.createElement(PartnerKonnectCheckBar, { check: same, onOpen: () => {} }));
  assert.equal($(r.container, 'pk-check-gap').textContent, 'The same as it should');
  r.unmount();
  const less = { ...CHECK, pesos: { pk_asks: 100, should_ask: 25100, gap: -25000 } };
  r = render(React.createElement(PartnerKonnectCheckBar, { check: less, onOpen: () => {} }));
  assert.equal($(r.container, 'pk-check-gap').textContent, '₱250.00 less than it should');
  r.unmount();
});

// ── The full list ─────────────────────────────────────────────────────────────

test('the full list: Differs, Not seen, Can\'t compare yet, Matches, then Not entered and Others folded', async () => {
  const opened = [];
  let shown = 0;
  const r = render(React.createElement(PartnerKonnectCheckList, {
    check: CHECK, onBack: () => {}, onShowLines: () => { shown += 1; }, onOpenSiv: (b) => opened.push(b),
  }));
  const order = $$(r.container, 'pk-check-list')[0].querySelectorAll('section');
  assert.deepEqual([...order].map((s) => s.dataset.testid), [
    'pk-check-differs', 'pk-check-not-seen', 'pk-check-cant-compare', 'pk-check-matches',
    'pk-check-not-entered', 'pk-check-others-group',
  ]);
  const dns = (id) => $$($(r.container, id), 'pk-check-bill').map((b) => b.dataset.deliveryNo);
  assert.deepEqual(dns('pk-check-differs'), ['819000199', '819000144', '819000122']);
  assert.deepEqual(dns('pk-check-not-seen'), ['819000156']);
  assert.deepEqual(dns('pk-check-cant-compare'), ['819000188']);
  assert.deepEqual(dns('pk-check-matches'), ['819000133', '819000111']);
  assert.equal(r.container.textContent.includes('819000200'), false, '"Not checked" shows only in List by SIV');

  // A bill's row: Delivery No., the truck's day, both figures and the outcome in words.
  const due = $$(r.container, 'pk-check-bill').find((b) => b.dataset.deliveryNo === '819000144');
  assert.match(due.textContent, /Truck came.*Dec 6, 2026/);
  assert.match(due.textContent, /PartnerKonnect should ask₱8,450\.00/);
  assert.match(due.textContent, /PartnerKonnect asks₱8,450\.00/);
  assert.equal($(due, 'pk-check-outcome').textContent, 'Differs');
  assert.match(due.textContent, /Due 8 days earlier on PartnerKonnect\./);

  const notSeen = $$(r.container, 'pk-check-bill').find((b) => b.dataset.deliveryNo === '819000156');
  assert.match(notSeen.textContent, /PartnerKonnect asksNot on it/);
  assert.equal($(notSeen, 'pk-check-detail').textContent, 'If this bill was already paid, PartnerKonnect has cleared it.');
  assert.match(notSeen.textContent, /The Delivery No\. may have been typed wrong: PartnerKonnect has 819000165 on the same day for the same amount\./);

  // The folded groups are closed, quiet, and open on a tap.
  assert.equal($(r.container, 'pk-check-not-entered-rows'), null);
  assert.equal($(r.container, 'pk-check-not-entered-toggle').textContent, 'Not entered · 2');
  assert.doesNotMatch($(r.container, 'pk-check-not-entered-toggle').className, WARNING);
  r.click($(r.container, 'pk-check-not-entered-toggle'));
  const rows = $$(r.container, 'pk-check-not-entered-row');
  assert.equal(rows.length, 2);
  assert.match(rows[0].textContent, /819000165.*₱9,840\.00/);
  assert.match($(rows[0], 'pk-check-maybe').textContent, /May be SIV 819000156/);
  assert.match(rows[1].textContent, /819000177.*₱6,000\.00.*2 lines/);

  assert.equal($(r.container, 'pk-check-others-group-rows'), null);
  r.click($(r.container, 'pk-check-others-group-toggle'));
  assert.deepEqual($$(r.container, 'pk-check-other-row').map((x) => x.textContent.replace(/Doc\. Date.*?(?=₱|−)/, ' ')),
    ['LPP_26P11_GT ₱1,250.00', '26P12 VIP −₱6,552.76']);

  r.click($(r.container, 'pk-check-show-lines'));
  assert.equal(shown, 1, 'the lines as read are one link away');
  r.unmount();
});

test('a differing bill opened: the working, the reason that fits, and a way to open the SIV', () => {
  const opened = [];
  const r = render(React.createElement(PartnerKonnectCheckList, { check: CHECK, onBack: () => {}, onOpenSiv: (b) => opened.push(b) }));
  const bill = $$(r.container, 'pk-check-bill').find((b) => b.dataset.deliveryNo === '819000122');
  assert.equal($(bill, 'pk-check-working'), null, 'closed until tapped');
  r.click($(bill, 'pk-check-bill-toggle'));
  const w = $(bill, 'pk-check-working');
  assert.match(w.textContent, /Total as printed₱22,253\.57/);
  assert.match(w.textContent, /Empties that went back−₱4,500\.00/);
  assert.match(w.textContent, /BO and cancelled goods−₱287\.41/);
  assert.match(w.textContent, /Their deposits−₱150\.00/);
  assert.equal($(w, 'pk-check-working-should').textContent, '₱17,316.16');
  assert.equal($(w, 'pk-check-working-asks').textContent, '₱21,816.16');
  assert.equal($(w, 'pk-check-working-gap').textContent, '₱4,500.00 more than it should');
  assert.equal($(w, 'pk-check-reason').textContent,
    'The gap equals the empties written on this SIV. PartnerKonnect has not taken them off so far.');
  r.click($(w, 'pk-check-open-siv'));
  assert.equal(opened.length, 1);
  assert.equal(opened[0].siv_id, 2);
  assert.equal(opened[0].truckload_id, 902);

  // A gap that equals no part: only the gap.
  const other = $$(r.container, 'pk-check-bill').find((b) => b.dataset.deliveryNo === '819000199');
  r.click($(other, 'pk-check-bill-toggle'));
  assert.equal($(other, 'pk-check-reason'), null);
  assert.equal($(other, 'pk-check-working-gap').textContent, '₱50.00 more than it should');
  r.unmount();
});

// Everything taken off: the sentence names the parts this SIV has, and no other.
// Printed ₱22,253.57; PartnerKonnect asks exactly that, with nothing taken off.
const TAKEN_OFF = [
  ['a BO case and no empties', { goods: 28741, deposits: 15000 },
    'the BO and cancelled goods and their deposits'],
  ['empties and BO goods with no deposit', { empties: 450000, goods: 28741 },
    'the empties and the BO and cancelled goods'],
  ['empties and deposits', { empties: 450000, deposits: 15000 },
    'the empties and the deposits of the BO and cancelled cases'],
  ['all three', { empties: 450000, goods: 28741, deposits: 15000 },
    'the empties, the BO and cancelled goods, and their deposits'],
];
for (const [name, parts, named] of TAKEN_OFF) {
  test(`the gap equals everything taken off (${name}): only the parts written on the SIV are named`, () => {
    const takenOff = (parts.empties || 0) + (parts.goods || 0) + (parts.deposits || 0);
    const check = checkOf({
      sivs: [siv(31, { dn: '819000301', printed: 2225357, ...parts, amount: 2225357 - takenOff })],
      documents: [doc('5900000301', { dn: '819000301', amt: '22253.57' })],
    });
    const r = render(React.createElement(PartnerKonnectCheckList, { check, onBack: () => {} }));
    const bill = $(r.container, 'pk-check-bill');
    r.click($(bill, 'pk-check-bill-toggle'));
    assert.equal($(bill, 'pk-check-working-asks').textContent, '₱22,253.57', 'PartnerKonnect asks the printed Total');
    assert.equal($(bill, 'pk-check-reason').textContent,
      `The gap equals everything written on this SIV: ${named}. PartnerKonnect has not taken them off so far.`);
    r.unmount();
  });
}

test('"Can\'t compare yet" opened: what is missing, and what PartnerKonnect asks', () => {
  const r = render(React.createElement(PartnerKonnectCheckList, { check: CHECK, onBack: () => {} }));
  const bill = $$(r.container, 'pk-check-bill').find((b) => b.dataset.deliveryNo === '819000188');
  assert.match($(bill, 'pk-check-outcome').className, /slate/);
  assert.match(bill.textContent, /Needs the printed Total/);
  r.click($(bill, 'pk-check-bill-toggle'));
  const w = $(bill, 'pk-check-working');
  assert.match(w.textContent, /Total as printedNot entered/);
  assert.equal($(w, 'pk-check-working-should').textContent, '—');
  assert.equal($(w, 'pk-check-working-asks').textContent, '₱12,480.00');
  assert.equal($(w, 'pk-check-open-siv'), null, 'no way to open an SIV where none is offered');
  r.unmount();
});

test('the held copy without a connection names its time', () => {
  const r = render(React.createElement(PartnerKonnectCheckList, {
    check: CHECK, fromCache: true, cachedAt: '2026-12-11T07:00:00.000Z', onBack: () => {},
  }));
  assert.match(r.container.textContent, /Viewing offline data/);
  assert.match(r.container.textContent, /Last updated Dec 11, \d{1,2}:00 [AP]M/);
  assert.match($(r.container, 'pk-check-when').textContent, /^Reading of Dec 11, \d{1,2}:41 [AP]M · Statement of Account as of Dec 11, 2026$/);
  r.unmount();
});

// An SIV whose bill shows on PartnerKonnect with no total to compare: only what an offset
// left of it (819000210), or only a credit under it (819000220).
const NO_TOTAL_INPUTS = {
  sivs: [
    ...SIVS,
    siv(9, { dn: '819000210', truck: '2026-12-01', amount: 2000000 }),
    siv(10, { dn: '819000220', truck: '2026-12-01', amount: 700000 }),
  ],
  documents: [
    ...DOCUMENTS,
    doc('5900000210', { dn: '819000210', date: '2026-12-09', amt: '4500.00' }),
    doc('1400000220', { dn: '819000220', ref: '', date: '2026-12-05', amt: '-250.00' }),
  ],
  offsetting: [{ adjustment_no: 'ADJ0210', clearing_document_no: '1900000210', ara_remarks: '5900000210' }],
};

test('a bill PartnerKonnect shows with no total to compare is listed under "Can\'t compare yet", so every bill counted is a row', () => {
  const r = render(React.createElement(PartnerKonnectCheckList, { check: checkOf(NO_TOTAL_INPUTS), onBack: () => {} }));
  const group = $(r.container, 'pk-check-cant-compare');
  const bill = (dn) => $$(group, 'pk-check-bill').find((b) => b.dataset.deliveryNo === dn);
  assert.equal($(bill('819000210'), 'pk-check-outcome').textContent, "Can't compare yet");
  assert.equal($(bill('819000210'), 'pk-check-detail').textContent,
    'PartnerKonnect shows only what is left of this bill after an offset.');
  assert.match(bill('819000210').textContent, /PartnerKonnect asks—/, 'no total is offered');
  assert.equal($(bill('819000220'), 'pk-check-detail').textContent,
    'PartnerKonnect shows no line of its own for this bill.');
  r.click($(bill('819000210'), 'pk-check-bill-toggle'));
  assert.match($(bill('819000210'), 'pk-check-lines').textContent, /5900000210.*left after an offset, not added in/);

  // "Checked 5 of 10 bills": ten rows, each Delivery No. once.
  const counted = Number(r.container.textContent.match(/Checked \d+ of (\d+) bills/)[1]);
  r.click($(r.container, 'pk-check-not-entered-toggle'));
  const listed = [
    ...['pk-check-differs', 'pk-check-cant-compare', 'pk-check-matches']
      .flatMap((id) => $$($(r.container, id), 'pk-check-bill').map((b) => b.dataset.deliveryNo)),
    ...$$(r.container, 'pk-check-not-entered-row').map((row) => row.textContent.match(/^\d+/)[0]),
  ];
  assert.equal(counted, 10);
  assert.equal(listed.length, counted, 'every bill counted is listed');
  assert.equal(new Set(listed).size, listed.length, 'and listed once');
  r.unmount();
});

// Bill lines no offsetting record names, on a statement read with only the first page
// of the Offsetting Summary: one may be what an offset left.
const MAYBE_REMAINDER_INPUTS = {
  readings: [{ ...READINGS[0], offsetting_outcome: 'first_page' }],
  sivs: [
    siv(21, { dn: '819000410', amount: 2000000 }), // its ₱20,000.00 bill and a second bill line
    siv(22, { dn: '819000420', amount: 2000000 }), // one line, asking less
    siv(23, { dn: '819000430', amount: 1456000 }), // one line, the same amount
  ],
  documents: [
    doc('5900000410', { dn: '819000410', amt: '20000.00' }),
    doc('5900000411', { dn: '819000410', date: '2026-12-09', due: '2026-12-16', amt: '4500.00' }),
    doc('5900000420', { dn: '819000420', date: '2026-12-09', amt: '4500.00' }),
    doc('5900000430', { dn: '819000430', amt: '14560.00' }),
    doc('5900000440', { dn: '819000440', date: '2026-12-02', amt: '20000.00' }), // no SIV in the app
    doc('5900000441', { dn: '819000440', date: '2026-12-09', amt: '4500.00' }),
  ],
};

test('the Offsetting Summary not read whole: a bill that may hold what an offset left says so, with no difference stated', () => {
  const r = render(React.createElement(PartnerKonnectCheckList, { check: checkOf(MAYBE_REMAINDER_INPUTS), onBack: () => {} }));
  assert.equal($(r.container, 'pk-check-differs'), null, 'nothing is called a difference');
  const bill = (dn) => $$($(r.container, 'pk-check-cant-compare'), 'pk-check-bill').find((b) => b.dataset.deliveryNo === dn);
  assert.equal($(bill('819000410'), 'pk-check-detail').textContent,
    "PartnerKonnect shows more than one bill line under this Delivery No. One may be what an offset left, and the Offsetting Summary wasn't read whole.");
  assert.match(bill('819000410').textContent, /PartnerKonnect asks—/, 'no total is offered');
  assert.equal($(bill('819000420'), 'pk-check-detail').textContent,
    "This may be only what is left of the bill after an offset. The Offsetting Summary wasn't read whole.");
  assert.match(bill('819000420').textContent, /PartnerKonnect asks—/);
  r.click($(bill('819000410'), 'pk-check-bill-toggle'));
  assert.match($(bill('819000410'), 'pk-check-lines').textContent, /5900000410.*₱20,000\.00.*5900000411.*₱4,500\.00/, 'both lines still show');

  // One line asking the same is judged, and only it is in the pesos.
  assert.deepEqual($$($(r.container, 'pk-check-matches'), 'pk-check-bill').map((b) => b.dataset.deliveryNo), ['819000430']);
  assert.match(r.container.textContent, /Checked 1 of 4 bills: 1 matches/);
  assert.match(r.container.textContent, /PartnerKonnect asks ₱14,560\.00/);

  r.click($(r.container, 'pk-check-not-entered-toggle'));
  const notEntered = $(r.container, 'pk-check-not-entered-row');
  assert.match(notEntered.textContent, /819000440.*2 lines/);
  assert.equal($(notEntered, 'pk-check-maybe-remainder').textContent,
    "One of these lines may be what an offset left of the bill. The Offsetting Summary wasn't read whole.");
  r.unmount();
});

test('the same lines with the Offsetting Summary read whole are bills: judged, and no such words', () => {
  const r = render(React.createElement(PartnerKonnectCheckList, {
    check: checkOf({ ...MAYBE_REMAINDER_INPUTS, readings: READINGS }), onBack: () => {},
  }));
  const differs = $$($(r.container, 'pk-check-differs'), 'pk-check-bill');
  assert.deepEqual(differs.map((b) => b.dataset.deliveryNo).sort(), ['819000410', '819000420']);
  const text = (dn) => differs.find((b) => b.dataset.deliveryNo === dn).textContent;
  assert.match(text('819000410'), /PartnerKonnect asks ₱4,500\.00 more\./);
  assert.match(text('819000420'), /PartnerKonnect asks ₱15,500\.00 less\./);
  assert.equal($(r.container, 'pk-check-cant-compare'), null);
  r.click($(r.container, 'pk-check-not-entered-toggle'));
  assert.equal($(r.container, 'pk-check-maybe-remainder'), null);
  r.unmount();
});

test('"Not entered": a Delivery No. showing only what an offset left says so, and is never the Delivery No. typed wrong', () => {
  // SIV 819000510 came on 8 Dec for ₱7,315.00 and is not on PartnerKonnect. Two Delivery
  // Nos. with no SIV show that day and amount: 819000520 only as what an offset left,
  // 819000530 as a bill.
  const check = checkOf({
    sivs: [siv(41, { dn: '819000510', truck: '2026-12-08', due: '2026-12-15', amount: 731500 })],
    documents: [
      doc('0590000520', { dn: '819000520', date: '2026-12-08', due: '2026-12-15', amt: '7315.00' }),
      doc('5900000530', { dn: '819000530', date: '2026-12-08', due: '2026-12-15', amt: '7315.00' }),
    ],
    offsetting: [{ adjustment_no: 'ADJ0520', clearing_document_no: '1900000520', ara_remarks: '590000520' }],
  });
  const r = render(React.createElement(PartnerKonnectCheckList, { check, onBack: () => {} }));
  assert.match(r.container.textContent, /Checked 0 of 2 bills/);
  const notSeen = $($(r.container, 'pk-check-not-seen'), 'pk-check-bill');
  assert.match(notSeen.textContent,
    /The Delivery No\. may have been typed wrong: PartnerKonnect has 819000530 on the same day for the same amount\./);
  assert.doesNotMatch(notSeen.textContent, /819000520/);

  r.click($(r.container, 'pk-check-not-entered-toggle'));
  const [left, bill] = $$(r.container, 'pk-check-not-entered-row');
  assert.match(left.textContent, /^819000520₱7,315\.00/);
  assert.equal($(left, 'pk-check-only-remainder').textContent,
    "This is what is left of a bill after an offset, not a bill to enter. The amount is what is left, not the bill's total.");
  assert.equal($(left, 'pk-check-maybe'), null, 'no suggestion on what an offset left');
  assert.match(bill.textContent, /^819000530₱7,315\.00/);
  assert.equal($(bill, 'pk-check-only-remainder'), null);
  assert.match($(bill, 'pk-check-maybe').textContent, /May be SIV 819000510/);
  r.unmount();
});

// ── List by SIV ───────────────────────────────────────────────────────────────

function sivRows(inputs) {
  return sivOutcomesOf(inputs).map((c, i) => ({
    id: c.siv_id, delivery_no: c.delivery_no, delivery_no_key: c.delivery_no, truck_day: c.truck_day,
    received_at: `${c.truck_day}T00:00:00Z`, due_date: c.due_date, printed: c.working.printed,
    taken_off: c.working.taken_off, amount: c.should_ask, missing: c.missing, bo_cases: 0, cancelled_cases: 0,
    empties_back: [], empties_back_cases: 0, delivery_ref: `1A-DEL-0000${i + 1}`, truckload_id: c.truckload_id,
    pk_check: compactCheck(c),
  }));
}

test('List by SIV: each SIV\'s outcome in words with the reading it rests on, on cards and in the table', async () => {
  api.get = async (path) => (path === '/incoming/sivs' ? sivRows() : []);
  const r = render(React.createElement(ToastProvider, null, React.createElement(SivListScreen, { truckloads: [], onClose: () => {} })));
  await settle(60);
  const cards = $$(r.container, 'siv-list-row');
  const card = (dn) => cards.find((c) => c.dataset.deliveryNo === dn);
  const outcome = (el) => $(el, 'siv-list-pk-outcome').textContent;
  assert.equal(outcome(card('819000111')), 'Matches');
  assert.equal(outcome(card('819000122')), 'Differs');
  assert.match($(card('819000122'), 'siv-list-pk').textContent, /PartnerKonnect asks ₱4,500\.00 more\./);
  assert.equal(outcome(card('819000156')), 'Not seen on PartnerKonnect');
  assert.match($(card('819000156'), 'siv-list-pk').textContent, /If this bill was already paid, PartnerKonnect has cleared it\./);
  assert.equal(outcome(card('819000188')), "Can't compare yet");
  assert.match($(card('819000188'), 'siv-list-pk').textContent, /PartnerKonnect asks ₱12,480\.00\./);
  assert.equal(outcome(card('819000200')), 'Not checked');
  assert.match($(card('819000200'), 'siv-list-pk').textContent, /Too early: a bill takes a few days to reach PartnerKonnect\./);
  assert.equal($(card('819000200'), 'siv-list-pk-when'), null, 'no reading to rest on');
  assert.doesNotMatch($(card('819000200'), 'siv-list-pk-outcome').className, WARNING, 'not checked is plain');
  assert.match($(card('819000111'), 'siv-list-pk-when').textContent, /^Reading of Dec 11, \d{1,2}:41 [AP]M$/);

  const table = r.container.querySelector('table');
  assert.match(table.querySelector('thead').textContent, /PartnerKonnect$/);
  const tableOutcomes = [...table.querySelectorAll('[data-testid="siv-list-pk-outcome"]')].map((x) => x.textContent);
  assert.equal(tableOutcomes.length, 8);
  assert.ok(tableOutcomes.includes('Not checked') && tableOutcomes.includes('Differs'));
  assert.equal(table.querySelectorAll('[data-testid="siv-list-pk-when"]').length, 7, 'all but "Not checked"');
  r.unmount();
});

test('List by SIV: a bill with no total to compare reads "Can\'t compare yet" with the same words as the list', async () => {
  api.get = async (path) => (path === '/incoming/sivs' ? sivRows(NO_TOTAL_INPUTS) : []);
  const r = render(React.createElement(ToastProvider, null, React.createElement(SivListScreen, { truckloads: [], onClose: () => {} })));
  await settle(60);
  const card = (dn) => $$(r.container, 'siv-list-row').find((c) => c.dataset.deliveryNo === dn);
  assert.equal($(card('819000210'), 'siv-list-pk-outcome').textContent, "Can't compare yet");
  assert.match($(card('819000210'), 'siv-list-pk').textContent,
    /PartnerKonnect shows only what is left of this bill after an offset\./);
  assert.doesNotMatch($(card('819000210'), 'siv-list-pk').textContent, /PartnerKonnect asks/, 'no total is offered');
  assert.match($(card('819000210'), 'siv-list-pk-when').textContent, /^Reading of Dec 11, \d{1,2}:41 [AP]M$/);
  assert.equal($(card('819000220'), 'siv-list-pk-outcome').textContent, "Can't compare yet");
  assert.match($(card('819000220'), 'siv-list-pk').textContent, /PartnerKonnect shows no line of its own for this bill\./);
  r.unmount();
});

test('List by SIV: a bill held back for the Offsetting Summary reads "Can\'t compare yet" with the same words as the list', async () => {
  api.get = async (path) => (path === '/incoming/sivs' ? sivRows(MAYBE_REMAINDER_INPUTS) : []);
  const r = render(React.createElement(ToastProvider, null, React.createElement(SivListScreen, { truckloads: [], onClose: () => {} })));
  await settle(60);
  const card = (dn) => $$(r.container, 'siv-list-row').find((c) => c.dataset.deliveryNo === dn);
  assert.equal($(card('819000410'), 'siv-list-pk-outcome').textContent, "Can't compare yet");
  assert.match($(card('819000410'), 'siv-list-pk').textContent,
    /PartnerKonnect shows more than one bill line under this Delivery No\. One may be what an offset left, and the Offsetting Summary wasn't read whole\./);
  assert.doesNotMatch($(card('819000410'), 'siv-list-pk').textContent, /PartnerKonnect asks/, 'no total and no difference');
  assert.equal($(card('819000420'), 'siv-list-pk-outcome').textContent, "Can't compare yet");
  assert.match($(card('819000420'), 'siv-list-pk').textContent,
    /This may be only what is left of the bill after an offset\. The Offsetting Summary wasn't read whole\./);
  assert.equal($(card('819000430'), 'siv-list-pk-outcome').textContent, 'Matches');
  r.unmount();
});

// PartnerKonnect read every day from 3 to 11 Dec, each reading with lines: nothing here
// went unread.
const DAILY_READINGS = [3, 4, 5, 6, 7, 8, 9, 10, 11].map((day, i) => ({
  ...READINGS[0], id: 20 + i, read_at: `2026-12-${String(day).padStart(2, '0')}T02:00:00.000Z`, document_count: 3,
}));
const NO_OPEN_TIME_INPUTS = {
  readings: DAILY_READINGS,
  documents: [],
  sivs: [
    siv(51, { dn: '819000610', truck: '2026-12-01', due: null, amount: 500000 }), // no payment terms
    siv(52, { dn: '819000620', truck: '2026-12-01', due: '2026-12-03', amount: 500000 }), // due before a bill reaches PartnerKonnect
    siv(53, { dn: '819000630', truck: '2026-12-01', due: '2026-12-15', amount: 500000 }), // open from 4 Dec, and read then
  ],
};

test('List by SIV: "Not checked" says what is in the way, and never "wasn\'t read" when PartnerKonnect was read every day', async () => {
  api.get = async (path) => (path === '/incoming/sivs' ? sivRows(NO_OPEN_TIME_INPUTS) : []);
  const r = render(React.createElement(ToastProvider, null, React.createElement(SivListScreen, { truckloads: [], onClose: () => {} })));
  await settle(60);
  const pk = (dn) => $($$(r.container, 'siv-list-row').find((c) => c.dataset.deliveryNo === dn), 'siv-list-pk');
  assert.equal($(pk('819000610'), 'siv-list-pk-outcome').textContent, 'Not checked');
  assert.match(pk('819000610').textContent,
    /Needs the payment terms: without a due date, the app cannot tell when this bill should be on PartnerKonnect\./);
  assert.equal($(pk('819000620'), 'siv-list-pk-outcome').textContent, 'Not checked');
  assert.match(pk('819000620').textContent,
    /This bill was due before a bill usually reaches PartnerKonnect, so the app cannot tell whether it was missing\./);
  for (const dn of ['819000610', '819000620']) {
    assert.doesNotMatch(pk(dn).textContent, /wasn't read/);
    assert.doesNotMatch($(pk(dn), 'siv-list-pk-outcome').className, WARNING, 'shown plainly, not as a problem');
  }
  assert.equal($(pk('819000630'), 'siv-list-pk-outcome').textContent, 'Not seen on PartnerKonnect');
  r.unmount();
});

test('the full list leaves out an SIV that is "Not checked", whatever is in the way', () => {
  const r = render(React.createElement(PartnerKonnectCheckList, { check: checkOf(NO_OPEN_TIME_INPUTS), onBack: () => {} }));
  assert.deepEqual($$(r.container, 'pk-check-bill').map((b) => b.dataset.deliveryNo), ['819000630']);
  assert.equal(r.container.textContent.includes('819000610'), false);
  assert.equal(r.container.textContent.includes('819000620'), false);
  r.unmount();
});

// Two SIVs PartnerKonnect never showed, though it was read every day from 3 to 11 Dec:
// 819000710 was due on 8 Dec, 819000720 is due on 15 Dec. Today is 11 Dec.
const NOT_SEEN_INPUTS = {
  readings: DAILY_READINGS,
  documents: [],
  sivs: [
    siv(61, { dn: '819000710', truck: '2026-12-01', due: '2026-12-08', amount: 500000 }),
    siv(62, { dn: '819000720', truck: '2026-12-01', due: '2026-12-15', amount: 500000 }),
  ],
};

test('"Not seen on PartnerKonnect" past its due date leaves the bar\'s count and the full list', () => {
  const check = checkOf(NOT_SEEN_INPUTS);
  const bar = render(React.createElement(PartnerKonnectCheckBar, { check, onOpen: () => {} }));
  assert.deepEqual([...$(bar.container, 'pk-check-others').children].map((c) => c.textContent), ['1 not seen']);
  bar.unmount();
  const list = render(React.createElement(PartnerKonnectCheckList, { check, onBack: () => {} }));
  const group = $(list.container, 'pk-check-not-seen');
  assert.deepEqual($$(group, 'pk-check-bill').map((b) => b.dataset.deliveryNo), ['819000720']);
  assert.match(group.textContent, /If this bill was already paid, PartnerKonnect has cleared it\./);
  assert.equal(list.container.textContent.includes('819000710'), false);
  list.unmount();
});

test('List by SIV goes on showing "Not seen on PartnerKonnect" past the due date, with its reading and the line about a paid bill', async () => {
  api.get = async (path) => (path === '/incoming/sivs' ? sivRows(NOT_SEEN_INPUTS) : []);
  const r = render(React.createElement(ToastProvider, null, React.createElement(SivListScreen, { truckloads: [], onClose: () => {} })));
  await settle(60);
  for (const dn of ['819000710', '819000720']) {
    const pk = $($$(r.container, 'siv-list-row').find((c) => c.dataset.deliveryNo === dn), 'siv-list-pk');
    assert.equal($(pk, 'siv-list-pk-outcome').textContent, 'Not seen on PartnerKonnect', dn);
    assert.match(pk.textContent, /If this bill was already paid, PartnerKonnect has cleared it\./, dn);
    assert.match($(pk, 'siv-list-pk-when').textContent, /^Reading of Dec \d{1,2}, \d{1,2}:\d{2} [AP]M$/, dn);
  }
  r.unmount();
});

test('List by SIV: an SIV with no outcome (waiting to sync, or an older server) shows none', async () => {
  api.get = async (path) => (path === '/incoming/sivs' ? sivRows().map((x) => ({ ...x, pk_check: undefined })) : []);
  const r = render(React.createElement(ToastProvider, null, React.createElement(SivListScreen, { truckloads: [], onClose: () => {} })));
  await settle(60);
  assert.equal($$(r.container, 'siv-list-row').length, 8);
  assert.equal($$(r.container, 'siv-list-pk').length, 0);
  r.unmount();
});
