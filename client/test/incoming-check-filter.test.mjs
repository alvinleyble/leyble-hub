// Incoming Supplies' first screen after the owner's words of 2026-12-15: "+ New SIV"
// (Camera, Gallery, Type), "Check AR", the Check filter beside Paying (both starting at
// "All SIVs"), an amount under 1.00 peso apart counted as matching, and an SIV the AR was
// never read for while its bill could be open listed with the paid ones. The AR screen's
// "Not in Hub" and "Nothing to pay" folded lists. Every number here is invented.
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
import { SMALL_GAP, gapDiffers } from '../src/pages/incoming/partnerkonnect/checkWords.js';
import { checkOf, doc } from './fixtures/partnerKonnectCheck.mjs';

const IncomingPage = (await import('../src/pages/incoming/IncomingPage.jsx')).default;
const { default: SivSheet, sheetLines, filterLines, paginateSheet } = await import('../src/pages/incoming/SivSheet.jsx');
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

/** A row of GET /incoming/sivs with its check. */
const row = (id, check, day, over = {}) => ({
  id, delivery_no: `7030${String(id).padStart(5, '0')}`, delivery_no_key: `7030${String(id).padStart(5, '0')}`,
  load_no: `0069${id}`, truckload_id: 600 + id, supplier_name: 'Coca-Cola',
  received_at: `${day}T00:00:00+08:00`, truck_day: day, archive_day: day, payment_terms_days: 15,
  printed_total: '1000.00', total_rule: 'plain', amount: 100000 + id, due_date: day, missing: [],
  pk_check: check, ...over,
});
const matches = (id, gap = 0, payment = 'to_pay') => ({
  outcome: 'matches', pk_total: 100000 + id + gap, should_ask: 100000 + id, gap, amount_differs: false,
  on_statement: true, payment: { state: payment, amount: 100000 + id + gap },
});
const differs = (id) => ({ outcome: 'differs', pk_total: 100000 + id + 500, should_ask: 100000 + id, gap: 500,
  amount_differs: true, on_statement: true, payment: { state: 'to_pay', amount: 100500 + id } });
const notSeen = { outcome: 'not_seen', on_statement: false, payment: null };
const beforeFirst = { outcome: 'not_checked', why: 'not_read_while_open', before_first_reading: true, on_statement: false, payment: null };
const notChecked = { outcome: 'not_checked', why: 'too_early', on_statement: false, payment: null };

const ids = (lines) => lines.map((l) => l.row.id);

// ── The one threshold ─────────────────────────────────────────────────────────

test('the client\'s threshold is the server\'s: under 1.00 peso either way is no difference', async () => {
  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const server = require('../../server/src/lib/partnerKonnectCheck.js');
  assert.equal(SMALL_GAP, server.SMALL_GAP, 'keep the two in step');
  for (const gap of [0, 1, -1, 99, -99, 100, -100, 250]) assert.equal(gapDiffers(gap), server.amountGapDiffers(gap), String(gap));
  assert.equal(gapDiffers(-1), false);
  assert.equal(gapDiffers(100), true);
});

// ── Grouping and the Check filter, as pure functions ─────────────────────────

test('an SIV from before the first reading goes with the paid SIVs, after page 1', () => {
  const lines = filterLines(sheetLines([
    row(1, matches(1), ago(3)),
    row(2, beforeFirst, ago(20)),
    row(3, notSeen, ago(4)),
    row(4, matches(4, 0, 'paid'), ago(10)),
  ], []), { now: NOW });
  const first = paginateSheet(lines, 1);
  assert.deepEqual(ids(first.lines), [3, 1], 'page 1: not paid yet, "Not in AR" among them');
  const second = paginateSheet(lines, 2);
  assert.deepEqual(ids(second.lines), [4, 2], 'page 2: paid and before the first reading, newest first');
  assert.equal(second.totals[0].total.count, 1, 'only the paid SIV has figures to add');
});

test('before the first reading alone still makes the paid pages', () => {
  const lines = filterLines(sheetLines([row(1, notChecked, ago(1)), row(2, beforeFirst, ago(20))], []), { now: NOW });
  const first = paginateSheet(lines, 1);
  assert.equal(first.pageCount, 2);
  assert.deepEqual(ids(first.lines), [1]);
});

test('the Check filter keeps only the outcome chosen', () => {
  const lines = sheetLines([
    row(1, matches(1), ago(5)), row(2, differs(2), ago(4)), row(3, notSeen, ago(3)), row(4, beforeFirst, ago(30)),
  ], []);
  const by = (outcome) => ids(filterLines(lines, { now: NOW, outcome }));
  assert.deepEqual(by('matches'), [1]);
  assert.deepEqual(by('differs'), [2]);
  assert.deepEqual(by('not_seen'), [3]);
  assert.deepEqual(by('not_checked'), [4]);
  assert.equal(by('').length, 4);
});

// ── The sheet: a centavo is "Matches" in plain colour ─────────────────────────

test('a centavo apart: the row says plain "Matches", both figures stay, the Total gap is not amber', () => {
  const lines = sheetLines([row(1, matches(1, -1), ago(2))], []);
  const r = render(React.createElement(SivSheet, { lines, onOpen: () => {} }));
  const tr = $$(r.container, 'siv-list-row').find((x) => x.tagName === 'TR');
  assert.equal($(tr, 'siv-list-pk-outcome').textContent, 'Matches');
  assert.equal($(tr, 'siv-list-amount').textContent, '1,000.01');
  assert.equal($(tr, 'siv-list-ar-amount').textContent, '1,000.00');
  assert.equal($(tr, 'siv-list-pk'), null, 'no line under it');
  const gap = $$(r.container, 'siv-list-total-gap')[0];
  assert.equal(gap.textContent, '0.01 less than it should');
  assert.doesNotMatch(gap.className, /amber/);
  r.unmount();
  const big = render(React.createElement(SivSheet, { lines: sheetLines([row(2, differs(2), ago(2))], []), onOpen: () => {} }));
  assert.match($$(big.container, 'siv-list-total-gap')[0].className, /amber/, '1.00 peso or more keeps the warning colour');
  big.unmount();
});

// ── The AR screen: "Not in Hub" and "Nothing to pay" ─────────────────────────

test('the AR check: bills still to pay with no SIV fold under "Not in Hub"; ticked, paid and credits under "Nothing to pay"', () => {
  const pay = (o, p) => ({ ...doc(`59${o.dn.slice(-8)}`, o), ...p });
  const check = checkOf({
    sivs: [],
    documents: [
      pay({ dn: '819000811', amt: '38295.00' }, { checkbox_locked: false, open_amount: '38295.00' }),
      pay({ dn: '819000812', amt: '20000.00' }, { checkbox_locked: true, open_amount: '0.00' }),
      pay({ dn: '819000814', amt: '-173.44' }, { checkbox_locked: false, open_amount: '-173.44' }),
    ],
  });
  assert.equal(check.counts.not_entered, 1);
  const r = render(React.createElement(PartnerKonnectCheckList, { check, onBack: () => {} }));
  assert.equal($(r.container, 'pk-check-not-entered-toggle').textContent, 'Not in Hub · 1');
  assert.equal($(r.container, 'pk-check-nothing-to-pay-toggle').textContent, 'Nothing to pay · 2');
  r.click($(r.container, 'pk-check-nothing-to-pay-toggle'));
  assert.deepEqual($$(r.container, 'pk-check-not-entered-row').map((x) => x.textContent.slice(0, 9)), ['819000812', '819000814']);
  r.unmount();
});

// ── On screen: "+ New SIV", "Check AR", the Check filter ─────────────────────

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

test('"+ New SIV" opens Camera, Gallery and Type; Type opens the typing form; the old buttons are gone', async () => {
  rows = [];
  const r = mount();
  await settle(80);
  assert.equal($(r.container, 'truckload-photo'), null, 'no "By photo"');
  assert.equal($(r.container, 'siv-type'), null, 'no separate "Type an SIV"');
  assert.equal($(r.container, 'partnerkonnect-open').textContent.trim(), 'Check AR');
  const button = $(r.container, 'new-siv');
  assert.equal(button.textContent.trim(), '+ New SIV');
  assert.equal($(r.container, 'new-siv-menu'), null, 'closed until tapped');
  await act(async () => { button.click(); });
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  assert.deepEqual($$(r.container, 'new-siv-menu')[0].querySelectorAll('[role="menuitem"]').length, 3);
  assert.deepEqual([...$(r.container, 'new-siv-menu').querySelectorAll('[role="menuitem"]')].map((b) => b.textContent.trim()),
    ['Camera', 'Gallery', 'Type']);
  await act(async () => { $(r.container, 'new-siv-type').click(); });
  await settle(80);
  assert.equal($(r.container, 'new-siv-menu'), null, 'the menu closes');
  assert.ok($(r.container, 'siv-form'), 'the typing form');
  r.unmount();
});

test('"+ New SIV" → Camera or Gallery opens the photo screen and goes straight to the camera or the chooser', async () => {
  rows = [];
  for (const [choice, button] of [['new-siv-camera', 'phototake-take'], ['new-siv-gallery', 'phototake-pick']]) {
    const r = mount();
    await settle(80);
    await act(async () => { $(r.container, 'new-siv').click(); });
    await act(async () => { $(r.container, choice).click(); });
    await settle(120);
    // Only taken here: the photos go to "To enter", read on whichever device opens them.
    assert.ok($(r.container, 'phototake-screen'), `${choice}: the photo screen`);
    assert.equal($(r.container, 'photofill-screen'), null, `${choice}: nothing is read here`);
    assert.ok($(r.container, button), `${choice}: its own button is there to use again`);
    // jsdom has no camera: the screen tried to start, and says photos are taken on a device.
    assert.match(r.container.textContent, /Photos are taken in the app on a device\./, `${choice}: it went straight in`);
    r.unmount();
  }
});

test('Escape closes the "+ New SIV" menu without choosing', async () => {
  rows = [];
  const r = mount();
  await settle(80);
  await act(async () => { $(r.container, 'new-siv').click(); });
  await act(async () => { window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' })); });
  assert.equal($(r.container, 'new-siv-menu'), null);
  assert.equal($(r.container, 'photofill-screen'), null);
  r.unmount();
});

test('the Check filter: All SIVs, then the outcomes; a chip names the one chosen', async () => {
  rows = [row(1, matches(1, 1), ago(5)), row(2, differs(2), ago(4)), row(3, notSeen, ago(3))];
  const r = mount();
  await settle(80);
  const filter = $(r.container, 'siv-list-check-filter');
  assert.deepEqual([...filter.options].map((o) => o.textContent),
    ['All SIVs', 'Differs', 'Matches', 'Not in AR', "Can't compare yet", 'Not checked']);
  assert.equal($(r.container, 'siv-list-payment-filter').options[0].textContent, 'All SIVs');
  assert.equal(tableRows(r).length, 3);
  await choose(filter, 'matches');
  await settle();
  assert.deepEqual(tableRows(r).map((x) => x.dataset.deliveryNo), ['703000001'], 'a centavo apart is under Matches');
  const chips = [...r.container.querySelectorAll('[aria-label="Active filters"] button')].map((b) => b.textContent);
  assert.deepEqual(chips, ['Matches']);
  await choose(filter, 'not_seen');
  await settle();
  assert.deepEqual(tableRows(r).map((x) => x.dataset.deliveryNo), ['703000003']);
  assert.equal(tableRows(r)[0].querySelector('[data-testid="siv-list-pk-outcome"]').textContent, 'Not in AR');
  r.unmount();
});
