// Article pairs: a known pair is never asked again, and a new article's question comes
// with an answer ready — the owner's suggested pair (migration 069) and the products
// whose name fits the printed description, each one tap.
//
// Every article number, description and product here is invented.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { __resetMemoryBackend, nativeStore } from '../src/offline/nativeStore.js';
import { STATION_KEY } from '../src/offline/keys.js';
import { __clearOutbox } from '../src/offline/outbox.js';
import { __resetIssuance, ensureStationRegistered } from '../src/offline/station.js';
import { __clearBackOfficeCache } from '../src/offline/backOfficeCache.js';
import { logDeliveryLocalFirst } from '../src/offline/deliveries.js';
import {
  loadArticleMatches, loadArticleSuggestions, matchFor, suggestionFor,
} from '../src/offline/articleMatches.js';
import { sivToFormState, formToPayload, unmatchedLines } from '../src/pages/incoming/sivForm.js';
import { matchQuestions } from '../src/pages/incoming/photo/photoSession.js';
import { articleKey } from '../src/utils/sivTotals.js';
import {
  readName, nameFit, nameCandidates, candidatesFor,
} from '../src/pages/incoming/articleCandidates.js';

const DeliveryFormModal = (await import('../src/pages/incoming/DeliveryFormModal.jsx')).default;
const { applyMatches } = await import('../src/pages/incoming/DeliveryFormModal.jsx');
const ArticleMatchModal = (await import('../src/pages/incoming/ArticleMatchModal.jsx')).default;

const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const offline = () => new Error('Failed to fetch');

// A made-up store: no real brand, no real article number.
const PRODUCTS = [
  { id: 1, name: 'Zesta 750ml', sku: 'ZS-750', units_per_case: 12, is_active: true },
  { id: 2, name: 'Zesta 1.5L', sku: 'ZS-15', units_per_case: 12, is_active: true },
  { id: 3, name: 'Zesta Lite 1.5L', sku: 'ZL-15', units_per_case: 12, is_active: true },
  { id: 4, name: 'Brisa Lemon 1.5L', sku: 'BL-15', units_per_case: 12, is_active: true },
  { id: 5, name: 'Brisa Lemon 8oz (Glass)', sku: 'BL-8', units_per_case: 24, is_active: true },
  { id: 6, name: 'Kalma Water 500ml', sku: 'KW-500', units_per_case: 24, is_active: true },
];

let saved = {};
beforeEach(async () => {
  saved = { get: api.get, post: api.post, patch: api.patch, put: api.put, del: api.del, request: api.request };
  await __resetMemoryBackend();
  __resetIssuance();
  await __clearOutbox();
  await __clearBackOfficeCache();
  localStorage.setItem('activeProfile', 'josie');
});
afterEach(() => {
  Object.assign(api, saved);
  localStorage.clear();
});

async function registerStation(number = 1) {
  await nativeStore.setJson(STATION_KEY, { device_key: 'test-device', station_number: number });
  api.post = async () => ({ registered_at: '2026-12-01T00:00:00.000Z' });
  await ensureStationRegistered();
}

const line = (over = {}) => ({ article_no: '700001', description: '1.5LPET1X12 ZESTA', cases: 10, unit_price: '100.00', ...over });
const paper = (lines) => ({
  delivery_no: '0042001', load_no: '0009001', invoice_date: '2026-12-08', received_at: '2026-12-09',
  payment_terms_days: 7, printed_total: '1,000.00', lines,
});

// ── The name score ──────────────────────────────────────────────────────────

test('a packed description reads as size, container, case size and name', () => {
  assert.deepEqual(readName('750MLGLBTR1X12 Zesta'), {
    size: { ml: 750, text: '750 ml' }, container: 'glass', pack: 12, words: ['ZESTA'],
  });
  const spaced = readName('BRISA LEMON 1.5L PET X12');
  assert.equal(spaced.size.ml, 1500);
  assert.equal(spaced.container, 'plastic');
  assert.equal(spaced.pack, 12);
  assert.deepEqual(spaced.words, ['BRISA', 'LEMON']);
  assert.equal(Math.round(readName('8OZRGB1X24 BRISA LEMON').size.ml), 237);
});

test('a product is offered only when its size and every printed name word fit', () => {
  const names = (d) => nameCandidates(d, PRODUCTS).map((c) => c.product.sku);
  assert.deepEqual(names('750MLGLBTR1X12 Zesta'), ['ZS-750']);
  // Plain Zesta before Zesta Lite: the one with no word the paper does not print.
  assert.deepEqual(names('1.5LPET1X12 ZESTA'), ['ZS-15']);
  assert.deepEqual(names('1.5LPET1X12 ZESTA LITE'), ['ZL-15']);
  assert.deepEqual(names('8OZRGB1X24 BRISA LEMON'), ['BL-8']);
  // A word cut short (four letters or more) or with an S still fits; a misspelt one does not.
  assert.deepEqual(names('BRIS LEMO 1.5L PET X12'), ['BL-15']);
  assert.deepEqual(names('BRISA LEMONS 1.5L PET X12'), ['BL-15']);
  assert.deepEqual(names('BRISA LEMN 1.5L PET X12'), []);
  const fit = nameFit('1.5LPET1X12 ZESTA', PRODUCTS[1]);
  assert.equal(fit.why, '1.5 L · 12 to a case · Zesta');
});

test('a description nothing in the store fits offers nothing', () => {
  // A brand the store does not carry.
  assert.deepEqual(nameCandidates('1.5LPET1X12 FIZZO', PRODUCTS), []);
  // The store's brand, but a size it does not sell.
  assert.deepEqual(nameCandidates('330MLCAN1X24 ZESTA', PRODUCTS), []);
  // Water of another brand at the same size: "water" alone is no fit.
  assert.deepEqual(nameCandidates('500MLPET1X24 CLARO WATER', PRODUCTS), []);
  // Glass on the paper, plastic in the name.
  assert.deepEqual(nameCandidates('1.5LGL1X12 ZESTA', [{ id: 9, name: 'Zesta 1.5L PET' }]), []);
  // No size printed: never a clear fit.
  assert.deepEqual(nameCandidates('ZESTA', PRODUCTS), []);
  assert.deepEqual(nameCandidates('', PRODUCTS), []);
});

test('the suggested pair comes first, then the name fits, at most three, each once', () => {
  const q = { article_no: '700001', description: '1.5LPET1X12 ZESTA' };
  const out = candidatesFor(q, { suggestion: { product_id: 4, note: 'From the list' }, products: PRODUCTS });
  assert.deepEqual(out.map((c) => [c.source, c.product.sku]), [['suggested', 'BL-15'], ['name', 'ZS-15']]);
  // The suggestion that also fits by name is offered once, as the suggestion.
  const same = candidatesFor(q, { suggestion: { product_id: 2 }, products: PRODUCTS });
  assert.deepEqual(same.map((c) => [c.source, c.product.sku]), [['suggested', 'ZS-15']]);
  // A suggestion for a product no longer sold (not in the list) is not offered.
  assert.deepEqual(candidatesFor(q, { suggestion: { product_id: 99 }, products: PRODUCTS }).map((c) => c.source), ['name']);
  const many = Array.from({ length: 5 }, (_, i) => ({ id: 20 + i, name: `Zesta 1.5L` }));
  assert.equal(candidatesFor(q, { suggestion: { product_id: 2 }, products: [...PRODUCTS, ...many] }).length, 3);
});

// ── A known pair is never asked again ─────────────────────────────────────────

const PAIRED = [{ article_key: '700001', article_no: '700001', product_id: 2 }];

test('never asked: an article written with spaces or leading zeros finds its pair', () => {
  const matches = new Map([['700001', PAIRED[0]]]);
  for (const written of ['700001', '0700001', '  700001 ', '00 700 001', '700 001']) {
    assert.equal(articleKey(written), '700001', written);
    assert.equal(matchFor(matches, written)?.product_id, 2, written);
  }
  // On the manual SIV form.
  const form = sivToFormState(paper([line({ article_no: ' 00700 001 ' })]));
  const lines = applyMatches(form.lines, matches);
  assert.equal(lines[0].product_id, '2');
  assert.equal(unmatchedLines({ ...form, lines }).length, 0);
  // Saved with no spaces in it, as the server keeps it.
  assert.equal(formToPayload({ ...form, lines }).items[0].article_no, '00700001');
});

test('never asked: on the photo review card, a paired article is no product question', () => {
  const matches = new Map([['700001', PAIRED[0]]]);
  const form = sivToFormState(paper([line({ article_no: '0700001' }), line({ article_no: '700 002', description: '' })]));
  const sivPaper = { id: 'p1', kind: 'siv', form: { ...form, lines: applyMatches(form.lines, matches) } };
  const qs = matchQuestions({ clean: [{ paper: sivPaper }] });
  assert.deepEqual(qs.map((q) => q.key), ['700002'], 'only the unpaired article is asked');
});

test('never asked: a pair made on another device, and the same pair read offline from the cache', async () => {
  // Another device paired it: this device reads it from the server.
  api.get = async (path) => (path === '/incoming/article-matches' ? PAIRED : []);
  let matches = await loadArticleMatches();
  assert.equal(matchFor(matches, '0700001').product_id, 2);

  // Now offline: the copy read last still answers.
  api.get = async () => { throw offline(); };
  matches = await loadArticleMatches();
  assert.equal(matchFor(matches, ' 700001').product_id, 2);
  const form = sivToFormState(paper([line()]));
  assert.equal(unmatchedLines({ ...form, lines: applyMatches(form.lines, matches) }).length, 0);
});

function mountForm(props = {}) {
  return render(React.createElement(ToastProvider, null,
    React.createElement(DeliveryFormModal, { onClose: () => {}, onSaved: () => {}, ...props })));
}

test('never asked: the SIV form confirms a paired article (with leading zeros) without the question', async () => {
  await registerStation(1);
  api.get = async (path) => {
    if (path === '/products') return PRODUCTS;
    if (path === '/incoming/article-matches') return PAIRED;
    return [];
  };
  const sent = [];
  api.request = async (path, opts) => { sent.push({ path, body: JSON.parse(opts.body) }); return { id: 7 }; };
  const r = mountForm({ prefill: paper([line({ article_no: '00700001' })]) });
  await settle();
  assert.match(r.container.querySelector('[data-testid="siv-line-product"]').textContent, /remembered/);
  r.click(r.container.querySelector('[data-testid="siv-confirm"]'));
  await settle(80);
  assert.equal(document.querySelector('[data-testid="siv-match-question"]'), null, 'no question');
  const post = sent.find((s) => s.path === '/incoming');
  assert.equal(post.body.items[0].product_id, 2);
  assert.equal(post.body.items[0].match_source, null, 'a remembered pair writes nothing');
  r.unmount();
});

// ── Suggested pairs ────────────────────────────────────────────────────────────

const SUGGESTED = [{ article_key: '700001', article_no: '700001', product_id: 4, note: 'From the list', product_name: 'Brisa Lemon 1.5L', sku: 'BL-15' }];

test('suggestions are read live, then from the cache offline, and never used as a pair', async () => {
  api.get = async (path) => (path === '/incoming/article-suggestions' ? SUGGESTED : []);
  let suggestions = await loadArticleSuggestions();
  assert.equal(suggestionFor(suggestions, '0700001').product_id, 4);
  assert.equal(matchFor(await loadArticleMatches(), '700001'), null, 'a suggestion is not a pair');

  api.get = async () => { throw offline(); };
  suggestions = await loadArticleSuggestions();
  assert.equal(suggestionFor(suggestions, '700001').product_id, 4, 'held for offline');

  // A server that does not know suggestions yet: simply none.
  await __clearBackOfficeCache();
  api.get = async () => { throw Object.assign(new Error('Not found'), { status: 404 }); };
  assert.equal((await loadArticleSuggestions()).size, 0);
});

test('an article answered blind is no longer offered as a suggestion on this device', async () => {
  await registerStation(1);
  api.request = async () => { throw offline(); };
  api.get = async (path) => (path === '/incoming/article-suggestions' ? SUGGESTED : []);
  const form = sivToFormState(paper([line({ product_id: 2, match_source: 'asked' })]));
  await logDeliveryLocalFirst(formToPayload(form), { profileKey: 'josie' });
  const suggestions = await loadArticleSuggestions();
  assert.equal(suggestionFor(suggestions, '700001'), null);
});

test('the question offers the suggested pair first; one tap answers it and the pair is written', async () => {
  await registerStation(1);
  api.get = async (path) => {
    if (path === '/products') return PRODUCTS;
    if (path === '/incoming/article-suggestions') return SUGGESTED;
    return [];
  };
  const sent = [];
  api.request = async (path, opts) => { sent.push({ path, body: JSON.parse(opts.body) }); return { id: 7 }; };
  const r = mountForm({ prefill: paper([line()]) });
  await settle();
  r.click(r.container.querySelector('[data-testid="siv-confirm"]'));
  await settle();
  const q = document.querySelector('[data-testid="siv-match-question"]');
  const offered = [...q.querySelectorAll('[data-testid^="siv-match-"][aria-pressed]')];
  assert.deepEqual(offered.map((b) => b.dataset.testid), ['siv-match-suggested', 'siv-match-candidate']);
  assert.match(offered[0].textContent, /BL-15/);
  assert.match(offered[0].textContent, /Not yet confirmed/);
  assert.match(offered[1].textContent, /ZS-15/);
  assert.match(offered[1].textContent, /Fits the printed name/);
  // The search is behind one tap, not open over the offers.
  assert.equal(q.querySelector('input[role="combobox"]'), null);
  assert.ok(q.querySelector('[data-testid="siv-match-search-open"]'));

  const remember = q.querySelector('[data-testid="siv-match-remember"]');
  assert.equal(remember.disabled, true, 'nothing is accepted without a tap');
  r.click(offered[0]);
  await settle();
  assert.equal(offered[0].getAttribute('aria-pressed'), 'true');
  r.click(remember);
  await settle(80);

  const post = sent.find((s) => s.path === '/incoming');
  assert.equal(post.body.items[0].product_id, 4);
  assert.equal(post.body.items[0].match_source, 'asked', 'the tap confirms it: the pair is written');
  r.unmount();
});

test('the question can be answered with another product than the suggested one', async () => {
  await registerStation(1);
  api.get = async (path) => {
    if (path === '/products') return PRODUCTS;
    if (path === '/incoming/article-suggestions') return SUGGESTED;
    return [];
  };
  const sent = [];
  api.request = async (path, opts) => { sent.push({ path, body: JSON.parse(opts.body) }); return { id: 7 }; };
  const r = mountForm({ prefill: paper([line()]) });
  await settle();
  r.click(r.container.querySelector('[data-testid="siv-confirm"]'));
  await settle();
  const q = document.querySelector('[data-testid="siv-match-question"]');
  // The name fit, not the suggestion.
  r.click(q.querySelector('[data-testid="siv-match-candidate"]'));
  await settle();
  r.click(q.querySelector('[data-testid="siv-match-remember"]'));
  await settle(80);
  const post = sent.find((s) => s.path === '/incoming');
  assert.equal(post.body.items[0].product_id, 2);
  assert.equal(post.body.items[0].match_source, 'asked');
  r.unmount();
});

test('several new articles at once: each has its own offers, one tap each', async () => {
  const questions = [
    { key: '700001', article_no: '700001', description: '1.5LPET1X12 ZESTA' },
    { key: '700002', article_no: '700002', description: '750MLGLBTR1X12 Zesta' },
    { key: '700003', article_no: '700003', description: '8OZRGB1X24 BRISA LEMON' },
    { key: '700004', article_no: '700004', description: '500MLPET1X24 KALMA WATER' },
    { key: '700005', article_no: '700005', description: 'no fit at all' },
  ];
  const suggestions = new Map([['700005', { article_no: '700005', product_id: 3 }]]);
  let answered = null;
  const r = render(React.createElement(ArticleMatchModal, {
    questions, products: PRODUCTS, suggestions, onAnswer: (a) => { answered = a; }, onClose: () => {},
  }));
  const items = [...document.querySelectorAll('[data-testid="siv-match-item"]')];
  assert.equal(items.length, 5);
  for (const item of items) {
    const first = item.querySelector('button[aria-pressed]');
    assert.ok(first, 'every article has an offer');
    r.click(first);
  }
  await settle();
  const remember = document.querySelector('[data-testid="siv-match-remember"]');
  assert.equal(remember.disabled, false);
  r.click(remember);
  assert.deepEqual(answered, { 700001: '2', 700002: '1', 700003: '5', 700004: '6', 700005: '3' });
  r.unmount();
});
