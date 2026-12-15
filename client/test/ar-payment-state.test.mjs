// Paying, as the AR's locked checkboxes show it, on screen: the label on each SIV of
// Incoming Supplies' list and on each bill of the AR check, the summary on the bar and at
// the top of the check, the filter, and the list grouped and paged by it (SivSheet.jsx,
// IncomingPage.jsx). The states are worked out by the server's own rule
// (server/src/lib/partnerKonnectPayment.js). Every number here is invented.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { __resetMemoryBackend } from '../src/offline/nativeStore.js';
import { __clearOutbox } from '../src/offline/outbox.js';
import { __resetIssuance } from '../src/offline/station.js';
import { __clearBackOfficeCache } from '../src/offline/backOfficeCache.js';
import { manilaDay } from '../src/utils/sivArchive.js';
import { DOCUMENTS, SIVS, checkOf, sivOutcomesOf } from './fixtures/partnerKonnectCheck.mjs';

const IncomingPage = (await import('../src/pages/incoming/IncomingPage.jsx')).default;
const { sheetLines, filterLines, paginateSheet, PAID_PER_PAGE } = await import('../src/pages/incoming/SivSheet.jsx');
const PartnerKonnectCheckBar = (await import('../src/pages/incoming/partnerkonnect/PartnerKonnectCheckBar.jsx')).default;
const PartnerKonnectCheckList = (await import('../src/pages/incoming/partnerkonnect/PartnerKonnectCheckList.jsx')).default;

const settle = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const $ = (root, id) => root.querySelector(`[data-testid="${id}"]`);
const $$ = (root, id) => [...root.querySelectorAll(`[data-testid="${id}"]`)];
const choose = (el, value) => act(() => {
  const proto = Object.getPrototypeOf(el);
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  const key = Object.keys(el).find((k) => k.startsWith('__reactProps'));
  if (key && el[key]?.onChange) el[key].onChange({ target: { value } });
});

const NOW = new Date();
const ago = (n) => new Date(Date.parse(`${manilaDay(NOW)}T00:00:00Z`) - n * 86400000).toISOString().slice(0, 10);

/** A row of GET /incoming/sivs, its check carrying a payment state (or none). */
const row = (id, state, day, over = {}) => ({
  id, delivery_no: `7020${String(id).padStart(5, '0')}`, delivery_no_key: `7020${String(id).padStart(5, '0')}`,
  load_no: `0059${id}`, truckload_id: 500 + id, supplier_name: 'Coca-Cola',
  received_at: `${day}T00:00:00+08:00`, truck_day: day, archive_day: day, payment_terms_days: 7,
  printed_total: '1000.00', total_rule: 'plain', amount: 100000 + id, due_date: day, missing: [],
  pk_check: state === undefined
    ? null
    : { outcome: 'matches', pk_total: 100000 + id, should_ask: 100000 + id, on_statement: true,
      payment: state ? { state, amount: state === 'paid' ? null : 100000 + id } : null },
  ...over,
});

const linesOf = (rows) => filterLines(sheetLines(rows, []), { now: NOW });
const ids = (lines) => lines.map((l) => l.row.id);

// ── Grouping, pages and totals ────────────────────────────────────────────────

// 30 still to pay, 3 not on the AR yet, 5 previously ticked and 45 paid, their
// trucks spread over the last 50 days.
const MANY = [
  ...Array.from({ length: 30 }, (_, i) => row(i + 1, 'to_pay', ago(1 + (i % 50)))),
  ...Array.from({ length: 3 }, (_, i) => row(31 + i, undefined, ago(2 + i))),
  ...Array.from({ length: 5 }, (_, i) => row(41 + i, 'on_way', ago(10 + i))),
  ...Array.from({ length: 45 }, (_, i) => row(101 + i, 'paid', ago(1 + i))),
];

test('page 1: everything not paid yet, then everything previously ticked, in date order, never cut', () => {
  const lines = linesOf(MANY);
  const p1 = paginateSheet(lines, 1);
  assert.equal(p1.lines.length, 38, 'all 33 not paid yet and all 5 on their way, though more than a page of 20');
  const states = p1.lines.map((l) => l.row.pk_check?.payment?.state || null);
  assert.ok(states.slice(0, 33).every((s) => s !== 'on_way' && s !== 'paid'), 'not paid yet first');
  assert.ok(states.slice(33).every((s) => s === 'on_way'), 'then on its way');
  const days = (ls) => ls.map((l) => l.day);
  assert.deepEqual(days(p1.lines.slice(0, 33)), days(p1.lines.slice(0, 33)).slice().sort(), 'oldest first, as today');
  assert.deepEqual(days(p1.lines.slice(33)), days(p1.lines.slice(33)).slice().sort());
  assert.equal(p1.pageCount, 4, '45 paid make pages 2 to 4');
});

test('45 paid SIVs make pages 2 to 4, 20 to a page, newest first', () => {
  const lines = linesOf(MANY);
  const pages = [2, 3, 4].map((n) => paginateSheet(lines, n));
  assert.equal(PAID_PER_PAGE, 20);
  assert.deepEqual(pages.map((p) => p.lines.length), [20, 20, 5]);
  const all = pages.flatMap((p) => p.lines);
  assert.ok(all.every((l) => l.row.pk_check.payment.state === 'paid'));
  assert.deepEqual(all.map((l) => l.day), all.map((l) => l.day).slice().sort().reverse(), 'newest first');
  assert.equal(new Set(ids(all)).size, 45, 'each paid SIV once');
  assert.equal(paginateSheet(lines, 99).page, 4, 'a page past the end is the last one');
});

test('each total covers its whole group, whichever page is shown', () => {
  const lines = linesOf(MANY);
  const p1 = paginateSheet(lines, 1);
  assert.deepEqual(p1.totals.map((t) => t.label), [
    'Total still to pay, the 30 SIVs on the AR', 'Total previously ticked, the 5 SIVs on the AR',
  ], 'the 3 not on the AR yet have no figure on the AR, so they are not counted, as today');
  const sum = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => 100000 + from + i).reduce((a, b) => a + b, 0);
  assert.equal(p1.totals[0].total.ours, sum(1, 30));
  assert.equal(p1.totals[1].total.ar, sum(41, 45));
  const paidTotals = [2, 3, 4].map((n) => paginateSheet(lines, n).totals);
  for (const t of paidTotals) {
    assert.equal(t.length, 1);
    assert.equal(t[0].label, 'Total paid, the 45 SIVs on the AR');
    assert.equal(t[0].total.ours, sum(101, 145));
  }
});

test('Total still to pay adds what the AR still has open, as the Check AR bar does, not each SIV\'s whole total', () => {
  // SIV 1: the AR took ₱3,800.00 off its ₱5,000.00 by offsetting and asks only ₱1,200.00.
  // SIV 2: nothing taken off yet, and our papers ask ₱10.00 less than the AR.
  const offset = row(1, 'to_pay', ago(3), {
    amount: 500000,
    pk_check: { outcome: 'matches', pk_total: 500000, should_ask: 500000, on_statement: true, payment: { state: 'to_pay', amount: 120000 } },
  });
  const whole = row(2, 'to_pay', ago(2), {
    amount: 299000,
    pk_check: { outcome: 'differs', pk_total: 300000, should_ask: 299000, on_statement: true, payment: { state: 'to_pay', amount: 300000 } },
  });
  const ticked = row(3, 'on_way', ago(1));
  const p1 = paginateSheet(linesOf([offset, whole, ticked]), 1);
  const unpaid = p1.totals.find((t) => t.key === 'unpaid');
  assert.equal(unpaid.label, 'Total still to pay, the 2 SIVs on the AR');
  const bar = [offset, whole].reduce((s, r) => s + r.pk_check.payment.amount, 0);
  assert.equal(unpaid.total.ar, bar, 'the AR column is the Check AR bar\'s Still to pay for the same SIVs');
  assert.equal(unpaid.total.ar, 420000);
  assert.equal(unpaid.total.ours, 419000, 'By our papers: what our papers ask, less what the AR already took off');
  assert.equal(unpaid.total.gap, 1000, 'the gap is only where our papers and the AR differ');
  const onWay = p1.totals.find((t) => t.key === 'on_way');
  assert.equal(onWay.total.ar, 100003, 'Previously ticked is unchanged: each SIV\'s whole total');
});

test('with no payment state known: one page, one total, as today', () => {
  const rows = [row(1, null, ago(3)), row(2, null, ago(2)), row(3, undefined, ago(1))];
  const p = paginateSheet(linesOf(rows), 1);
  assert.equal(p.pageCount, 1);
  assert.deepEqual(ids(p.lines), [1, 2, 3]);
  assert.deepEqual(p.totals.map((t) => t.label), ['Total, the 2 SIVs on the AR']);
});

test('with nothing paid there is one page; with nothing unpaid page 1 says so and the pager leads on', () => {
  const unpaidOnly = paginateSheet(linesOf([row(1, 'to_pay', ago(2)), row(2, 'on_way', ago(1))]), 1);
  assert.equal(unpaidOnly.pageCount, 1);
  const paidOnly = paginateSheet(linesOf([row(1, 'paid', ago(2)), row(2, 'paid', ago(1))]), 1);
  assert.equal(paidOnly.nothingUnpaid, true);
  assert.deepEqual(paidOnly.lines, []);
  assert.equal(paidOnly.pageCount, 2);
  assert.deepEqual(ids(paginateSheet(linesOf([row(1, 'paid', ago(2)), row(2, 'paid', ago(1))]), 2).lines), [2, 1]);
});

test('the filter keeps only the state chosen; the find box reaches every page', () => {
  const lines = sheetLines(MANY, []);
  assert.equal(filterLines(lines, { now: NOW, payment: 'paid' }).length, 45);
  assert.equal(filterLines(lines, { now: NOW, payment: 'on_way' }).length, 5);
  assert.equal(filterLines(lines, { now: NOW, payment: 'to_pay' }).length, 30, 'still to pay: only the ones the AR says so');
  const found = filterLines(lines, { now: NOW, query: '702000145' });
  assert.deepEqual(ids(found), [145], 'a paid SIV that would sit on page 4');
});

// ── On screen ──────────────────────────────────────────────────────────────────

let saved = {};
let rows = [];
beforeEach(async () => {
  saved = { get: api.get, request: api.request };
  await __resetMemoryBackend();
  __resetIssuance();
  await __clearOutbox();
  await __clearBackOfficeCache();
  localStorage.setItem('activeProfile', 'josie');
  api.get = async (path) => {
    if (path === '/incoming/sivs') return rows;
    if (path === '/incoming/truckloads') return [];
    const t = /^\/incoming\/truckloads\/(\d+)$/.exec(path);
    if (t) {
      const r = rows.find((x) => x.truckload_id === Number(t[1]));
      return {
        id: r.truckload_id, received_at: r.received_at, status: 'incomplete', client_keys: [], manifest: null,
        voided_sivs: [], history: [], day_source: 'person',
        sivs: [{ id: r.id, delivery_no: r.delivery_no, load_no: r.load_no, supplier_name: 'Coca-Cola', printed_total: '1000.00',
          total_rule: 'plain', payment_terms_days: 7, items: [], history: [] }],
      };
    }
    if (path === '/partnerkonnect/check') throw Object.assign(new Error('not found'), { status: 404 });
    return [];
  };
  api.request = async () => ({});
});
afterEach(() => {
  Object.assign(api, saved);
  localStorage.clear();
});

const mount = () => render(React.createElement(ToastProvider, null, React.createElement(IncomingPage, { now: NOW })));
const tableRows = (r) => $$(r.container, 'siv-list-row').filter((x) => x.tagName === 'TR');
const labelsOf = (r) => tableRows(r).map((tr) => tr.querySelector('[data-testid="siv-list-payment"]')?.textContent || null);

test('each SIV on the AR wears one label, beside its check; none when not known or not on the AR', async () => {
  rows = [row(1, 'to_pay', ago(5)), row(2, 'on_way', ago(4)), row(3, null, ago(3)), row(4, undefined, ago(2)), row(5, 'paid', ago(1))];
  const r = mount();
  await settle(80);
  assert.deepEqual(labelsOf(r), ['Still to pay', null, null, 'Previously ticked'], 'page 1: not paid yet, then previously ticked');
  assert.equal(tableRows(r)[0].querySelector('[data-testid="siv-list-pk-outcome"]').textContent, 'Matches', 'the check is still there');
  const pill = tableRows(r)[0].querySelector('[data-testid="siv-list-payment"]');
  assert.match(pill.className, /blue/);
  assert.deepEqual($$(r.container, 'siv-list-total-label').map((x) => x.textContent).slice(0, 2), [
    'Total still to pay, the 2 SIVs on the AR', 'Total previously ticked, the 1 SIV on the AR',
  ], 'not paid yet counts the SIV on the AR whose state is not known, by today\'s rule');
  assert.equal($(r.container, 'siv-list-page').textContent, 'Page 1 of 2');
  await act(async () => { $(r.container, 'siv-list-next').click(); });
  await settle();
  assert.deepEqual(labelsOf(r), ['Paid']);
  assert.match(tableRows(r)[0].querySelector('[data-testid="siv-list-payment"]').className, /green/);
  assert.equal($(r.container, 'siv-list-total-label').textContent, 'Total paid, the 1 SIV on the AR');

  // Opening it: the SIV inside its truckload wears the same label.
  await act(async () => { tableRows(r)[0].click(); });
  await settle(80);
  assert.equal($(r.container, 'truckload-siv-payment').textContent, 'Paid');
  await act(async () => { $(r.container, 'truckload-siv-toggle').click(); });
  await settle(40);
  assert.equal($(r.container, 'siv-detail-payment').textContent, 'Paid');
  r.unmount();
});

test('the filter: Still to pay, Previously ticked, Paid, beside the others; the default view is unchanged', async () => {
  rows = [row(1, 'to_pay', ago(5)), row(2, 'on_way', ago(4)), row(3, 'paid', ago(3)), row(4, undefined, ago(2))];
  const r = mount();
  await settle(80);
  const filter = $(r.container, 'siv-list-payment-filter');
  assert.deepEqual([...filter.options].map((o) => o.textContent), ['All SIVs', 'Still to pay', 'Previously ticked', 'Paid']);
  assert.equal(filter.value, '');
  assert.deepEqual(tableRows(r).map((x) => Number(x.dataset.deliveryNo.slice(-2))), [1, 4, 2], 'every SIV but the paid one, on page 1');
  await choose(filter, 'on_way');
  await settle();
  assert.deepEqual(tableRows(r).map((x) => x.dataset.deliveryNo), ['702000002']);
  const chips = [...r.container.querySelectorAll('[aria-label="Active filters"] button')].map((b) => b.textContent);
  assert.deepEqual(chips, ['Previously ticked']);
  r.unmount();
});

test('the pager: Previous, Page n of N, Next; back to page 1 when a filter changes; search reaches a paid SIV', async () => {
  rows = [row(1, 'to_pay', ago(40)), ...Array.from({ length: 25 }, (_, i) => row(101 + i, 'paid', ago(1 + i)))];
  const r = mount();
  await settle(80);
  assert.equal(tableRows(r).length, 1);
  assert.equal($(r.container, 'siv-list-page').textContent, 'Page 1 of 3');
  assert.equal($(r.container, 'siv-list-prev').disabled, true);
  await act(async () => { $(r.container, 'siv-list-next').click(); });
  await settle();
  assert.equal(tableRows(r).length, 20);
  assert.equal($(r.container, 'siv-list-page').textContent, 'Page 2 of 3');
  await choose($(r.container, 'siv-list-payment-filter'), 'paid');
  await settle();
  assert.equal($(r.container, 'siv-list-page').textContent, 'Page 1 of 3', 'back to page 1');
  assert.ok($(r.container, 'siv-list-nothing-unpaid'), 'nothing unpaid under this filter: one plain line');
  await choose($(r.container, 'siv-list-payment-filter'), '');
  await settle();

  // From page 1, the find box finds a paid SIV that sat on page 3.
  const input = r.container.querySelector('[data-testid="siv-list-search"] input') || $(r.container, 'siv-list-search');
  await choose(input, '702000125');
  await settle();
  assert.equal($(r.container, 'siv-list-page').textContent, 'Page 1 of 2');
  await act(async () => { $(r.container, 'siv-list-next').click(); });
  await settle();
  assert.deepEqual(tableRows(r).map((x) => x.dataset.deliveryNo), ['702000125']);
  r.unmount();
});

// ── The AR check ──────────────────────────────────────────────────────────────

// The made-up statement, each line's checkbox read: SIV 819000111 still to pay; 819000122
// ticked for a payment (0.00 open, nothing applied); 819000133 paid (offset); 819000165
// not entered, still to pay; the store's own payment still open.
const LOCKS = {
  5900000122: { open_amount: '0.00', checkbox_locked: true },
  5900000133: { open_amount: '0.00', offsetting_amount: '15153.48', checkbox_locked: true },
  1400000133: { open_amount: '0.00', offsetting_amount: '-3893.27', checkbox_locked: true },
};
const PAYING_DOCS = DOCUMENTS.map((d) => ({
  ...d, open_amount: d.invoice_amount, checkbox_locked: false, ...(LOCKS[d.document_no] || {}),
}));
const PAYING = checkOf({ documents: PAYING_DOCS });

test('the summary on the bar and atop the check: bills still to pay and on their way, as of the statement date', () => {
  const bar = render(React.createElement(PartnerKonnectCheckBar, { check: PAYING, onOpen: () => {} }));
  const toPay = $(bar.container, 'pk-payments-to-pay').textContent;
  // Still to pay: 819000111 (₱14,560.00), 819000144 (₱8,450.00), 819000165 (₱9,840.00),
  // 819000177 (₱6,240.00, its credit left out), 819000188 (₱12,480.00), 819000199 (₱31,250.00).
  assert.equal(toPay, 'Still to pay6 bills · ₱82,820.00');
  assert.equal($(bar.container, 'pk-payments-on-way').textContent, 'Previously ticked1 bill · ₱21,816.16');
  assert.match($(bar.container, 'pk-payments-as-of').textContent, /On the statement as of Dec 11, 2026/);
  assert.equal($(bar.container, 'pk-payments-document'), null, 'the bar stays short');
  bar.unmount();

  const list = render(React.createElement(PartnerKonnectCheckList, { check: PAYING, onBack: () => {} }));
  assert.ok($(list.container, 'pk-payments'));
  const doc = $(list.container, 'pk-payments-document').textContent;
  assert.match(doc, /^Payment 1900000903 of ₱50,000\.00, dated Dec 5, 2026: Previously ticked$/,
    'the store\'s payment, still open, never in either total');
  list.unmount();
});

test('the check list: the same label per Delivery No., not-entered bills included', async () => {
  const r = render(React.createElement(PartnerKonnectCheckList, { check: PAYING, onBack: () => {} }));
  const label = (dn) => r.container.querySelector(`[data-testid="pk-check-bill"][data-delivery-no="${dn}"] [data-testid="pk-check-payment"]`)?.textContent || null;
  assert.equal(label('819000111'), 'Still to pay');
  assert.equal(label('819000122'), 'Previously ticked');
  assert.equal(label('819000133'), 'Paid');
  await act(async () => { $(r.container, 'pk-check-not-entered-toggle').click(); });
  const notEntered = $$(r.container, 'pk-check-not-entered-row').map((x) => x.querySelector('[data-testid="pk-check-payment"]')?.textContent);
  assert.ok(notEntered.includes('Still to pay'));
  r.unmount();
});

test('before the checkboxes were read: no labels, and the check says when they will show', () => {
  const r = render(React.createElement(PartnerKonnectCheckList, { check: checkOf(), onBack: () => {} }));
  assert.deepEqual($$(r.container, 'pk-check-payment'), []);
  assert.ok($(r.container, 'pk-payments-unknown'));
  r.unmount();
  const bar = render(React.createElement(PartnerKonnectCheckBar, { check: checkOf(), onOpen: () => {} }));
  assert.equal($(bar.container, 'pk-payments'), null);
  bar.unmount();
  assert.ok(sivOutcomesOf().every((s) => s.payment === null));
  assert.equal(SIVS.length > 0, true);
});
