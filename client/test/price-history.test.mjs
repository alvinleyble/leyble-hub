// Coca-Cola's price history: the points, "last time", Our price over time, the list of
// articles with its pairs, a product's Price history, and the up or down mark beside an
// SIV item. Every number, article and SIV here is invented.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { __resetMemoryBackend } from '../src/offline/nativeStore.js';
import { __clearOutbox, enqueue } from '../src/offline/outbox.js';
import { __clearBackOfficeCache } from '../src/offline/backOfficeCache.js';
import { forgetMarkHistory } from '../src/offline/priceHistory.js';
import { setShowEverything, __resetShowEverythingForTest } from '../src/config/showEverything.js';
import { showEverythingFor } from './show-everything.mjs';
import {
  sivPoints, lastTimeBefore, compareWithLast, articleRows, searchArticles, lineMark,
  ourPriceSteps, productHistory, articleHistory, valueOn, changeWords,
} from '../src/utils/priceHistory.js';
import { sivToFormState } from '../src/pages/incoming/sivForm.js';

const ArticlesPage = (await import('../src/pages/incoming/ArticlesPage.jsx')).default;
const { PAIR_WARNING } = await import('../src/pages/incoming/ArticlesPage.jsx');
const ProductDetailPanel = (await import('../src/pages/inventory/ProductDetailPanel.jsx')).default;
const DeliveryFormModal = (await import('../src/pages/incoming/DeliveryFormModal.jsx')).default;
const { SivReviewCard } = await import('../src/pages/incoming/photo/ReviewPaperCard.jsx');

const settle = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

// React's own onChange, called with the value set (as siv-entry.test.mjs does): jsdom's
// input event does not reach React's change plugin here.
function typeInto(el, value) {
  act(() => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(el, value);
    const key = Object.keys(el).find((k) => k.startsWith('__reactProps'));
    if (key && el[key]?.onChange) el[key].onChange({ target: { value } });
  });
}

// ── Invented SIV items, as GET /incoming/articles returns them ───────────────────

let itemSeq = 0;
function item(over) {
  itemSeq += 1;
  return {
    item_id: itemSeq, delivery_id: 1, delivery_no: '800000001', received_at: '2026-11-02',
    article_no: '910001', article_key: '910001', description: 'TEST COLA 1.5L x12',
    product_id: 1, product_name: 'Test Cola 1.5L', sku: 'TC-1.5',
    cases: 10, unit_cost: '500.00', discount_per_case: '20.00', ...over,
  };
}

// Three SIVs of one article: up, then the same MSRP with a smaller discount.
const A_ITEMS = () => [
  item({ delivery_id: 1, delivery_no: '800000001', received_at: '2026-11-02', unit_cost: '500.00', discount_per_case: '20.00' }),
  item({ delivery_id: 2, delivery_no: '800000002', received_at: '2026-11-16', unit_cost: '512.00', discount_per_case: '20.00' }),
  item({ delivery_id: 3, delivery_no: '800000003', received_at: '2026-11-30', unit_cost: '512.00', discount_per_case: '12.00' }),
  // Free goods on the third SIV: never a price point.
  item({ delivery_id: 3, delivery_no: '800000003', received_at: '2026-11-30', unit_cost: '0.00', discount_per_case: '0.00', cases: 2 }),
];

// ── Points ────────────────────────────────────────────────────────────────────

test('every paid SIV item is one dated point with MSRP and Discounted MSRP', () => {
  const { points } = sivPoints(A_ITEMS());
  assert.deepEqual(points.map((p) => [p.day, p.msrp, p.discounted]), [
    ['2026-11-02', 50000, 48000],
    ['2026-11-16', 51200, 49200],
    ['2026-11-30', 51200, 50000],
  ]);
});

test('a free-goods item is never a point; it is kept on its date as N cases', () => {
  const { points, frees } = sivPoints([
    item({ delivery_id: 5, received_at: '2026-12-01', unit_cost: '0.00', cases: 3 }),
    item({ delivery_id: 5, received_at: '2026-12-01', unit_cost: '0.00', cases: 1 }),
  ]);
  assert.equal(points.length, 0, 'the price did not fall to zero');
  assert.deepEqual(frees.map((f) => [f.day, f.cases]), [['2026-12-01', 4]]);
});

test('a voided SIV is left out by the server; a corrected one counts with its corrected values', () => {
  // The server only hands over live SIVs, holding what a correction rewrote; the client
  // takes what it is given. Here SIV 2 was corrected from 540.00 to 512.00 and SIV 4 was
  // voided — so 540.00 and SIV 4 are simply not in the rows.
  const rows = A_ITEMS();
  const { points } = sivPoints(rows);
  assert.ok(!points.some((p) => p.msrp === 54000));
  assert.ok(!points.some((p) => p.deliveryId === 4));
  assert.equal(points[1].msrp, 51200);
});

// ── Last time, up and down ─────────────────────────────────────────────────────

test('up, down and unchanged — like with like', () => {
  const { points } = sivPoints(A_ITEMS());
  const second = compareWithLast(lastTimeBefore(points, points[1].day), points[1]);
  assert.equal(second.first, false);
  assert.deepEqual(second.msrp, { dir: 'up', by: 1200 });
  assert.deepEqual(second.discounted, { dir: 'up', by: 1200 });
  assert.equal(second.since, '2026-11-02');

  const third = compareWithLast(lastTimeBefore(points, points[2].day), points[2]);
  assert.deepEqual(third.msrp, { dir: 'same', by: 0 }, 'MSRP compared with MSRP');
  assert.deepEqual(third.discounted, { dir: 'up', by: 800 }, 'Discounted compared with Discounted');

  const down = compareWithLast({ msrp: 51200, discounted: 50000, day: '2026-11-30' }, { msrp: 50500, discounted: 50000 });
  assert.deepEqual(down.msrp, { dir: 'down', by: 700 });
  assert.equal(changeWords(down.msrp), 'down ₱7.00');
  assert.equal(changeWords(down.discounted), 'unchanged');
});

test('an article seen for the first time says so', () => {
  const { points } = sivPoints([A_ITEMS()[0]]);
  assert.deepEqual(compareWithLast(lastTimeBefore(points, points[0].day), points[0]), { first: true });
});

test('two SIVs on one day are the same time: both compare with the last earlier day', () => {
  const rows = [
    item({ delivery_id: 1, received_at: '2026-11-02', unit_cost: '500.00', discount_per_case: '0' }),
    item({ delivery_id: 7, received_at: '2026-11-20', unit_cost: '520.00', discount_per_case: '0' }),
    item({ delivery_id: 8, received_at: '2026-11-20', unit_cost: '480.00', discount_per_case: '0' }),
  ];
  const { points } = sivPoints(rows);
  for (const p of points.slice(1)) {
    assert.equal(lastTimeBefore(points, p.day).day, '2026-11-02');
  }
  const [row] = articleRows({ items: rows });
  assert.equal(row.latest.deliveryId, 8, 'within a day, the later-entered SIV is the latest');
  assert.deepEqual(row.change.msrp, { dir: 'down', by: 2000 });
});

test('a free-goods line between two paid ones does not become "last time"', () => {
  const rows = [
    item({ delivery_id: 1, received_at: '2026-11-02', unit_cost: '500.00' }),
    item({ delivery_id: 2, received_at: '2026-11-10', unit_cost: '0.00', cases: 2 }),
    item({ delivery_id: 3, received_at: '2026-11-20', unit_cost: '505.00' }),
  ];
  const [row] = articleRows({ items: rows });
  assert.equal(row.change.since, '2026-11-02');
  assert.deepEqual(row.change.msrp, { dir: 'up', by: 500 });
});

// ── The list of articles ───────────────────────────────────────────────────────

const MATCHES = [
  { article_key: '910001', article_no: '910001', description: 'TEST COLA 1.5L x12', product_id: 1, product_name: 'Test Cola 1.5L', sku: 'TC-1.5' },
  { article_key: '910099', article_no: '910099', description: 'TEST GRAPE 1L', product_id: 3, product_name: 'Test Grape 1L', sku: 'TG-1L' },
];
const B_ITEMS = () => [
  item({ delivery_id: 2, received_at: '2026-11-16', article_no: '0910002', article_key: '910002', description: 'TEST LEMON 1L', unit_cost: '300.00', discount_per_case: '0.00', product_id: 2 }),
];

test('one row per article ever entered or paired, with its latest prices and its pair', () => {
  const rows = articleRows({ items: [...A_ITEMS(), ...B_ITEMS()], matches: MATCHES });
  assert.deepEqual(rows.map((r) => r.key), ['910001', '910002', '910099'], 'most recently received first; pair-only last');
  const a = rows[0];
  assert.equal(a.latest.day, '2026-11-30');
  assert.equal(a.latest.msrp, 51200);
  assert.equal(a.match.product_id, 1);
  assert.equal(rows[1].match, null, 'not paired');
  assert.equal(rows[1].change.first, true);
  assert.equal(rows[2].latest, null, 'paired, never on an SIV');
});

test('find an article by its number (leading zeros ignored) or its description', () => {
  const rows = articleRows({ items: [...A_ITEMS(), ...B_ITEMS()], matches: MATCHES });
  assert.deepEqual(searchArticles(rows, '0910002').map((r) => r.key), ['910002']);
  assert.deepEqual(searchArticles(rows, 'lemon').map((r) => r.key), ['910002']);
  assert.deepEqual(searchArticles(rows, 'cola 1.5').map((r) => r.key), ['910001']);
  assert.equal(searchArticles(rows, '').length, 3);
});

// ── The mark beside an item being entered ──────────────────────────────────────

test('the mark compares with the last SIV before the day the truck came, and only that', () => {
  const history = { items: A_ITEMS() };
  const line = { article_no: '0910001', unit_price: '520.00', discount_per_case: '-10.00' };
  const mark = lineMark(history, line, '2026-12-05');
  assert.equal(mark.since, '2026-11-30');
  assert.deepEqual(mark.msrp, { dir: 'up', by: 800 });
  assert.deepEqual(mark.discounted, { dir: 'up', by: 1000 });
  // Correcting the SIV of 30 Nov itself: "last time" is 16 Nov, never itself.
  assert.equal(lineMark(history, line, '2026-11-30').since, '2026-11-16');
  // An SIV dated before every other: first time.
  assert.deepEqual(lineMark(history, line, '2026-10-01'), { first: true });
});

test('where the device cannot know the last price, no mark is shown — never a wrong one', () => {
  const line = { article_no: '910001', unit_price: '520.00', discount_per_case: '0' };
  assert.equal(lineMark(null, line, '2026-12-05'), null, 'history could not be read');
  assert.equal(lineMark({ items: A_ITEMS() }, line, '2026-12-05', new Set(['910001'])), null,
    'an SIV with this article waits to sync on this device');
  assert.equal(lineMark({ items: A_ITEMS() }, { ...line, unit_price: '0.00' }, '2026-12-05'), null, 'free goods: no mark');
  assert.equal(lineMark({ items: A_ITEMS() }, { ...line, unit_price: '' }, '2026-12-05'), null, 'no price typed yet');
  assert.equal(lineMark({ items: A_ITEMS() }, { ...line, unit_price: '5x' }, '2026-12-05'), null, 'not a price');
});

test('an article number with a gap is the same article everywhere: its pair, its search and its mark', () => {
  // A line kept with a gap before article numbers were kept without one, and its pair.
  const gapped = [item({ delivery_id: 4, received_at: '2026-11-20', article_no: '910 003', article_key: undefined })];
  const rows = articleRows({ items: gapped, matches: [{ article_key: '910003', article_no: '910003', product_id: 3 }] });
  assert.deepEqual(rows.map((r) => r.key), ['910003'], 'one row, not two');
  assert.equal(rows[0].match.product_id, 3);
  assert.deepEqual(searchArticles(rows, '910 003').map((r) => r.key), ['910003']);
  const mark = lineMark({ items: gapped }, { article_no: '910003', unit_price: '520.00', discount_per_case: '0' }, '2026-12-05');
  assert.equal(mark.since, '2026-11-20');
});

// ── Our price over time ────────────────────────────────────────────────────────

test('Our price, never changed: one flat line at today\'s price', () => {
  const our = ourPriceSteps([], '650.00');
  assert.deepEqual(our, { initial: 65000, steps: [] });
  const h = productHistory({ product: { id: 1, base_wholesale_price: '650.00' }, items: [], price_changes: [] }, { today: '2026-12-10' });
  assert.equal(h.hasSiv, false);
  assert.equal(valueOn(h.series.our, '2026-12-10'), 65000);
  assert.equal(h.events.length, 0);
});

test('Our price changed several times: starts at the old value of the first change', () => {
  const changes = [
    { id: 11, previous_value: '650.00', new_value: '665.00', created_at: '2026-11-10T03:00:00Z', performed_by_name: 'Josie' },
    { id: 12, previous_value: '665.00', new_value: '660', created_at: '2026-11-25T03:00:00Z', performed_by_name: 'Luis' },
  ];
  const our = ourPriceSteps(changes, '660.00');
  assert.equal(our.initial, 65000);
  assert.deepEqual(our.steps.map((s) => [s.day, s.cents]), [['2026-11-10', 66500], ['2026-11-25', 66000]]);
  const h = productHistory({ product: { id: 1, base_wholesale_price: '660.00' }, items: A_ITEMS(), price_changes: changes }, { today: '2026-12-10' });
  assert.equal(valueOn(h.series.our, '2026-11-01'), 65000);
  assert.equal(valueOn(h.series.our, '2026-11-12'), 66500);
  assert.equal(valueOn(h.series.our, '2026-12-10'), 66000);
  assert.equal(valueOn(h.series.msrp, '2026-11-01'), null, 'no MSRP before the first SIV');
  assert.equal(valueOn(h.series.msrp, '2026-11-20'), 51200, 'a price holds until it changes');
  const our2 = h.events.find((e) => e.kind === 'our' && e.day === '2026-11-25');
  assert.deepEqual(our2.change, { dir: 'down', by: 500 });
  assert.equal(h.events[0].day, '2026-11-30', 'newest first');
  assert.ok(h.domain.start < '2026-11-02' && h.domain.end === '2026-12-10');
});

test('a product\'s history keeps items under the product they were entered with, whatever article', () => {
  // Two articles entered under one product (a pair changed between them).
  const rows = [
    item({ delivery_id: 1, received_at: '2026-11-02', article_no: '910001', unit_cost: '500.00' }),
    item({ delivery_id: 2, received_at: '2026-11-16', article_no: '910777', article_key: '910777', unit_cost: '505.00' }),
  ];
  const h = productHistory({ product: { id: 1, base_wholesale_price: '600' }, items: rows, price_changes: [] }, { today: '2026-12-10' });
  assert.equal(h.points.length, 2);
  const latest = h.events.find((e) => e.kind === 'siv' && e.day === '2026-11-16');
  assert.deepEqual(latest.change.msrp, { dir: 'up', by: 500 });
});

// ── Screens ────────────────────────────────────────────────────────────────────

let saved = {};
beforeEach(async () => {
  saved = { get: api.get, post: api.post, patch: api.patch, put: api.put, del: api.del, request: api.request };
  await __resetMemoryBackend();
  await __clearOutbox();
  await __clearBackOfficeCache();
  forgetMarkHistory();
  localStorage.setItem('activeProfile', 'josie');
});
afterEach(() => {
  Object.assign(api, saved);
  localStorage.clear();
  __resetShowEverythingForTest();
});

const PRODUCTS = [
  { id: 1, name: 'Test Cola 1.5L', sku: 'TC-1.5', category: 'Softdrinks', unit: 'case', is_active: true, base_wholesale_price: '600.00', deposit_fee: '0', current_stock: 5, units_per_case: 12 },
  { id: 2, name: 'Test Lemon 1L', sku: 'TL-1L', category: 'Softdrinks', unit: 'case', is_active: true, base_wholesale_price: '350.00', deposit_fee: '0', current_stock: 5, units_per_case: 12 },
  { id: 3, name: 'Test Grape 1L', sku: 'TG-1L', category: 'Softdrinks', unit: 'case', is_active: true, base_wholesale_price: '340.00', deposit_fee: '0', current_stock: 5, units_per_case: 12 },
];

// Our price of the product an article is paired with: listed at 650.00, 665.00 from 10 Nov.
const PAIRED_HISTORY = {
  product: { id: 1, name: 'Test Cola 1.5L', sku: 'TC-1.5', unit: 'case', base_wholesale_price: '665.00' },
  items: [],
  price_changes: [{ id: 11, previous_value: '650.00', new_value: '665.00', created_at: '2026-11-10T03:00:00Z', performed_by_name: 'Josie' }],
};

function stubArticles({ items = [...A_ITEMS(), ...B_ITEMS()], matches = MATCHES } = {}) {
  const calls = [];
  api.get = async (path) => {
    calls.push(['GET', path]);
    if (path === '/incoming/articles') return { items, matches };
    if (path === '/incoming/price-history/products/1') return PAIRED_HISTORY;
    if (path === '/products') return PRODUCTS;
    if (path === '/incoming/article-matches') return matches;
    throw new Error(`unexpected GET ${path}`);
  };
  return calls;
}

const page = () => render(React.createElement(ToastProvider, null, React.createElement(ArticlesPage)));

test('the list of articles: latest prices, up or down, paired or not, and finding one', async (t) => {
  await showEverythingFor(t);
  stubArticles();
  const r = page();
  await settle();
  const rows = r.all('[data-testid="article-row"]');
  assert.equal(rows.length, 3);
  assert.match(rows[0].textContent, /910001/);
  assert.match(rows[0].textContent, /₱512\.00/);
  assert.match(rows[0].textContent, /MSRP unchanged/);
  assert.match(rows[0].textContent, /Discounted MSRP up ₱8\.00/);
  assert.match(rows[0].textContent, /TC-1\.5/);
  assert.match(rows[1].textContent, /Not paired/);
  assert.match(rows[1].textContent, /First time/);
  assert.doesNotMatch(r.container.textContent, /On the SIV of/, 'no "On the SIV of" line on the cards');

  const search = r.container.querySelector('[data-testid="articles-search"]');
  typeInto(search, 'lemon');
  assert.deepEqual(r.all('[data-testid="article-row"]').map((el) => el.dataset.article), ['0910002']);
  r.unmount();
});

test('opening an article shows its graph and dated list, free goods marked', async (t) => {
  await showEverythingFor(t);
  stubArticles();
  const r = page();
  await settle();
  r.click(r.all('[data-testid="article-row"]')[0]);
  await settle();
  const panel = r.container.querySelector('[data-testid="article-panel"]');
  assert.ok(panel);
  const points = [...panel.querySelectorAll('[data-testid="price-chart-point"]')];
  assert.deepEqual(points.filter((p) => p.dataset.series === 'msrp').map((p) => [p.dataset.day, p.dataset.cents]),
    [['2026-11-02', '50000'], ['2026-11-16', '51200'], ['2026-11-30', '51200']]);
  assert.deepEqual(points.filter((p) => p.dataset.series === 'our').map((p) => [p.dataset.day, p.dataset.cents]),
    [['2026-11-10', '66500']], 'Our price: the paired product\'s listed price, stepping on the day it changed');
  assert.deepEqual([...new Set([...panel.querySelectorAll('[data-testid="price-chart-line"]')].map((l) => l.dataset.series))].sort(),
    ['discounted', 'msrp', 'our'], 'three lines');
  const free = panel.querySelectorAll('[data-testid="price-chart-free"]');
  assert.equal(free.length, 1);
  assert.equal(free[0].dataset.cases, '2');
  const entries = [...panel.querySelectorAll('[data-testid="price-history-entry"]')];
  assert.deepEqual(entries.slice(0, 2).map((e) => e.dataset.kind), ['siv', 'free'], 'newest first; the SIV, then its free goods');
  assert.match(panel.textContent, /Free goods, 2 cases/);
  assert.match(panel.textContent, /First time this article was entered/);
  r.unmount();
});

test('an article not paired: two lines, and no product is read for Our price', async (t) => {
  await showEverythingFor(t);
  const calls = stubArticles();
  const r = page();
  await settle();
  const lemon = r.all('[data-testid="article-row"]').find((el) => el.dataset.article === '0910002');
  r.click(lemon);
  await settle();
  const panel = r.container.querySelector('[data-testid="article-panel"]');
  assert.deepEqual([...new Set([...panel.querySelectorAll('[data-testid="price-chart-line"]')].map((l) => l.dataset.series))].sort(),
    ['discounted', 'msrp']);
  assert.equal(calls.some(([, path]) => path.startsWith('/incoming/price-history/')), false);
  r.unmount();
});

test('articleHistory: Our price only with the paired product\'s history', () => {
  const [row] = articleRows({ items: A_ITEMS(), matches: MATCHES });
  assert.equal(articleHistory(row, { today: '2026-12-10' }).series.our, null);
  const h = articleHistory(row, { today: '2026-12-10', paired: PAIRED_HISTORY });
  assert.equal(valueOn(h.series.our, '2026-11-02'), 65000);
  assert.equal(valueOn(h.series.our, '2026-12-10'), 66500);
  assert.ok(h.events.some((e) => e.kind === 'our' && e.day === '2026-11-10'), 'the change is in the dated list too');
});

async function setCombobox(r, root, text) {
  const input = root.querySelector('input[role="combobox"]');
  typeInto(input, text);
  await settle(20);
  const option = [...root.querySelectorAll('li[role="option"] button')].find((el) => el.textContent.includes(text));
  act(() => { option.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true })); });
  await settle(20);
}

test('pairing an article that has no pair, with the plain warning before saving', async (t) => {
  await showEverythingFor(t);
  stubArticles();
  const puts = [];
  api.put = async (path, body) => { puts.push([path, body]); return { ...body, article_key: '910002' }; };
  const r = page();
  await settle();
  r.click(r.all('[data-testid="article-row"]')[1]);
  await settle();
  r.click(r.container.querySelector('[data-testid="article-pair-button"]'));
  await settle();
  const dialog = r.container.querySelector('[data-testid="pair-dialog"]');
  assert.match(dialog.textContent, /Which of our products is this\?/);
  assert.equal(dialog.querySelector('[data-testid="pair-warning"]').textContent, PAIR_WARNING);
  assert.match(PAIR_WARNING, /SIVs already entered keep the product their stock went to/);
  assert.equal(dialog.querySelector('[data-testid="pair-save"]').disabled, true, 'nothing chosen yet');
  await setCombobox(r, dialog, 'TL-1L');
  r.click(dialog.querySelector('[data-testid="pair-save"]'));
  await settle();
  assert.deepEqual(puts, [['/incoming/article-matches/0910002', { product_id: 2, description: 'TEST LEMON 1L' }]]);
  r.unmount();
});

test('changing a pair says what it does not change, and removing a pair asks first', async (t) => {
  await showEverythingFor(t);
  stubArticles();
  const puts = [];
  const dels = [];
  api.put = async (path, body) => { puts.push([path, body]); return {}; };
  api.del = async (path) => { dels.push(path); };
  const r = page();
  await settle();
  r.click(r.all('[data-testid="article-row"]')[0]);
  await settle();
  r.click(r.container.querySelector('[data-testid="article-pair-button"]'));
  await settle();
  let dialog = r.container.querySelector('[data-testid="pair-dialog"]');
  assert.match(dialog.textContent, /Change which product this is/);
  assert.match(dialog.textContent, /Now paired with TC-1\.5/);
  assert.equal(dialog.querySelector('[data-testid="pair-save"]').disabled, true, 'the same product is not a change');
  await setCombobox(r, dialog, 'TG-1L');
  r.click(dialog.querySelector('[data-testid="pair-save"]'));
  await settle();
  assert.deepEqual(puts.map(([p, b]) => [p, b.product_id]), [['/incoming/article-matches/910001', 3]]);

  r.click(r.container.querySelector('[data-testid="article-unpair-button"]'));
  await settle();
  assert.match(r.container.querySelector('[data-testid="unpair-warning"]').textContent, /SIVs already entered keep/);
  assert.equal(dels.length, 0, 'nothing removed before it is confirmed');
  const confirm = [...r.container.querySelectorAll('button')].find((b) => b.textContent === 'Remove pair' && b.closest('[role="dialog"][aria-labelledby="modal-title"]'));
  r.click(confirm);
  await settle();
  assert.deepEqual(dels, ['/incoming/article-matches/910001']);
  r.unmount();
});

test('pairing needs a connection: shown read-only from the held copy', async (t) => {
  await showEverythingFor(t);
  stubArticles();
  let r = page();
  await settle();
  r.unmount();
  api.get = async () => { throw new Error('Failed to fetch'); };
  r = page();
  await settle();
  assert.ok(r.container.textContent.includes('offline') || r.container.querySelector('[role="status"]'));
  r.click(r.all('[data-testid="article-row"]')[0]);
  await settle();
  assert.equal(r.container.querySelector('[data-testid="article-pair-button"]').disabled, true);
  assert.match(r.container.textContent, /Changing a pair needs a connection/);
  r.unmount();
});

// ── The product's Price history ────────────────────────────────────────────────

function stubProduct({ items = A_ITEMS(), priceChanges = [] } = {}) {
  api.get = async (path) => {
    if (path === '/products/1') return { ...PRODUCTS[0], audit_log: [] };
    if (path === '/incoming/price-history/products/1') {
      return { product: { id: 1, name: 'Test Cola 1.5L', sku: 'TC-1.5', base_wholesale_price: '600.00' }, items, price_changes: priceChanges };
    }
    throw new Error(`unexpected GET ${path}`);
  };
}
const panel = () => render(React.createElement(ToastProvider, null,
  React.createElement(ProductDetailPanel, { productId: 1, onClose: () => {}, onSaved: () => {}, stockShown: true })));

test('the product\'s Price history: three lines, free goods, and a point read by touching it', async (t) => {
  await showEverythingFor(t);
  stubProduct({ priceChanges: [
    { id: 1, previous_value: '590.00', new_value: '600.00', created_at: '2026-11-20T02:00:00Z', performed_by_name: 'Josie' },
  ] });
  const r = panel();
  await settle();
  const section = r.container.querySelector('[data-testid="product-price-history"]');
  assert.ok(section, 'shown with Show everything on');
  const lines = [...section.querySelectorAll('[data-testid="price-chart-line"]')].map((l) => l.dataset.series);
  assert.deepEqual(lines, ['msrp', 'discounted', 'our']);
  assert.equal(section.querySelectorAll('[data-testid="price-chart-free"]').length, 1);
  assert.match(section.textContent, /Our price ₱600\.00 · ▲ up ₱10\.00 \(was ₱590\.00\) · Josie/);
  assert.match(section.textContent, /SIV 800000003 · article 910001/);
  assert.equal(section.querySelector('[data-testid="price-history-no-siv"]'), null);

  // Touch: the arrow keys step through the days something happened, newest last.
  const svg = section.querySelector('[data-testid="price-chart-svg"]');
  await act(async () => { svg.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); });
  const readout = section.querySelector('[data-testid="price-chart-readout"]');
  assert.match(readout.textContent, /Nov 30, 2026/);
  assert.match(readout.textContent, /MSRP₱512\.00/);
  assert.match(readout.textContent, /Discounted MSRP₱500\.00/);
  assert.match(readout.textContent, /Our price₱600\.00/);
  assert.match(readout.textContent, /Free goods, 2 cases/);
  await act(async () => { svg.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); });
  assert.match(readout.textContent, /Nov 20, 2026/);
  assert.match(readout.textContent, /Our price₱600\.00/);
  r.unmount();
});

test('a product with no SIV entered shows Our price alone and says when Coca-Cola\'s appear', async (t) => {
  await showEverythingFor(t);
  stubProduct({ items: [] });
  const r = panel();
  await settle();
  const section = r.container.querySelector('[data-testid="product-price-history"]');
  assert.match(section.querySelector('[data-testid="price-history-no-siv"]').textContent,
    /appear here once an SIV with this product is entered/);
  assert.deepEqual([...section.querySelectorAll('[data-testid="price-chart-line"]')].map((l) => l.dataset.series), ['our']);
  r.unmount();
});

test('with Show everything off, the product panel still has its Price history, like the rest of Incoming', async () => {
  await setShowEverything(false);
  stubProduct({ items: [] });
  const r = panel();
  await settle();
  const section = r.container.querySelector('[data-testid="product-price-history"]');
  assert.ok(section, 'shown with Show everything off');
  assert.deepEqual([...section.querySelectorAll('[data-testid="price-chart-line"]')].map((l) => l.dataset.series), ['our']);
  r.unmount();
});

// ── The mark while an SIV is typed and while photos are reviewed ───────────────

function stubForm() {
  api.get = async (path) => {
    if (path === '/products') return PRODUCTS;
    if (path === '/incoming/article-matches') return MATCHES;
    if (path === '/incoming/articles') return { items: A_ITEMS(), matches: MATCHES };
    throw new Error(`unexpected GET ${path}`);
  };
}

const formWith = (lines) => render(React.createElement(ToastProvider, null,
  React.createElement(DeliveryFormModal, {
    onClose: () => {}, onSaved: () => {},
    prefill: { delivery_no: '800000009', received_at: '2026-12-07', lines },
  })));

test('the SIV form shows up, down and first time beside each item', async () => {
  stubForm();
  const r = formWith([
    { article_no: '910001', cases: 5, unit_price: '520.00', discount_per_case: '20.00' },
    { article_no: '910001', cases: 5, unit_price: '505.00', discount_per_case: '5.00' },
    { article_no: '910555', cases: 5, unit_price: '200.00' },
    { article_no: '910001', cases: 2, unit_price: '0.00' },
  ]);
  await settle(60);
  const lines = r.all('[data-testid="siv-line"]');
  const mark = (i) => lines[i].querySelector('[data-testid="siv-price-mark"]');
  assert.equal(mark(0).dataset.mark, 'up');
  assert.match(mark(0).textContent, /Since Nov 30, 2026:.*MSRP up ₱8\.00.*Discounted MSRP unchanged/);
  assert.equal(mark(1).dataset.mark, 'down');
  assert.equal(mark(1).dataset.markDiscounted, 'same');
  assert.equal(mark(2).dataset.mark, 'first');
  assert.match(mark(2).textContent, /First time this article is entered/);
  assert.equal(mark(3), null, 'free goods: no mark');
  r.unmount();
});

test('the SIV form never waits on the history, and shows no mark when it cannot be read', async () => {
  let release;
  api.get = async (path) => {
    if (path === '/products') return PRODUCTS;
    if (path === '/incoming/article-matches') return MATCHES;
    if (path === '/incoming/articles') { await new Promise((res) => { release = res; }); throw new Error('Failed to fetch'); }
    throw new Error(`unexpected GET ${path}`);
  };
  const r = formWith([{ article_no: '910001', cases: 5, unit_price: '520.00' }]);
  await settle(40);
  assert.ok(r.container.querySelector('[data-testid="siv-confirm"]'), 'the form is ready while the history is still out');
  assert.equal(r.container.querySelector('[data-testid="siv-price-mark"]'), null);
  release();
  await settle(40);
  assert.equal(r.container.querySelector('[data-testid="siv-price-mark"]'), null, 'unreadable: no mark, never a wrong one');
  r.unmount();
});

test('an article in an SIV still waiting to sync on this device gets no mark', async () => {
  stubForm();
  await enqueue({
    entityType: 'delivery', endpoint: '/incoming', method: 'POST', profileKey: 'josie',
    payload: { delivery_no: '800000008', items: [{ article_no: '910001', unit_price: '530.00', cases: 1, product_id: 1 }] },
  });
  const r = formWith([{ article_no: '910001', cases: 5, unit_price: '520.00' }]);
  await settle(60);
  assert.equal(r.container.querySelector('[data-testid="siv-price-mark"]'), null);
  r.unmount();
});

test('the photo review shows the mark beside each item, dated by the truckload\'s day', async () => {
  stubForm();
  const form = sivToFormState({
    delivery_no: '800000010', received_at: '2026-11-20',
    lines: [{ article_no: '910001', cases: 5, unit_price: '512.00', discount_per_case: '20.00', product_id: 1 }],
  });
  const view = {
    paper: { id: 'p1', kind: 'siv', form, printed: { lines: {} }, pages: [], pageIds: [] },
    marks: [], blocking: [], leftOut: false,
  };
  const productById = new Map(PRODUCTS.map((p) => [String(p.id), p]));
  const r = render(React.createElement(SivReviewCard, {
    view, onPaper: () => {}, onAccept: () => {}, productById, onAnswer: () => {}, onChangeMatch: () => {},
    onPhotos: () => {}, actions: null, truckDay: '2026-12-08',
  }));
  r.click(r.container.querySelector('[data-testid="review-siv-toggle"]'));
  await settle(60);
  const mark = r.container.querySelector('[data-testid="review-price-mark"]');
  assert.ok(mark, 'shown on the review');
  assert.equal(mark.dataset.mark, 'same', 'compared with 30 Nov (the truckload\'s day), not 20 Nov');
  assert.equal(mark.dataset.markDiscounted, 'down');
  r.unmount();
});
