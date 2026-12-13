// The photo review screen: an item's Amount and Discount amount, shown when the SIV's
// printed Total does not add up, are worked out from its cases, price and discount —
// labels, never boxes — with the paper's own figure beside them only when it was read
// and differs. Every number here is made up.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React, act } from './render.mjs';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { __resetMemoryBackend } from '../src/offline/nativeStore.js';
import { sivToFormState } from '../src/pages/incoming/sivForm.js';
import { blocking, lineWorkedOut, sivMarks } from '../src/pages/incoming/photo/reviewMarks.js';

const { SivReviewCard } = await import('../src/pages/incoming/photo/ReviewPaperCard.jsx');

const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const input = (el, value) => act(() => {
  const proto = Object.getPrototypeOf(el);
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  const key = Object.keys(el).find((k) => k.startsWith('__reactProps'));
  if (key && el[key]?.onChange) el[key].onChange({ target: { value } });
});
const $ = (root, id) => root.querySelector(`[data-testid="${id}"]`);
const $$ = (root, id) => [...root.querySelectorAll(`[data-testid="${id}"]`)];

// Item 1: 10 × ₱250.00 = ₱2,500.00 (the paper agrees), discount 10 × ₱12.50 = ₱125.00
// (the paper reads ₱130.00). Item 2: 4 × ₱480.00 = ₱1,920.00 (the paper reads ₱2,800.00),
// discount 4 × ₱20.00 = ₱80.00 (the paper's discount amount was not read). The printed
// Total does not add up, so the printed sums show.
const PAPER = {
  delivery_no: '800000901', load_no: '0007001', received_at: '2026-12-10', payment_terms_days: 7,
  printed_total: '9,999.99', containers_amount: '0.00',
  lines: [
    { article_no: '910001', description: 'Test Cola 1L x12', cases: 10, unit_price: '250.00', discount_per_case: '12.50' },
    { article_no: '910002', description: 'Test Lemon 2L x6', cases: 4, unit_price: '480.00', discount_per_case: '20.00' },
  ],
  empties: [],
};

function makePaper() {
  const form = sivToFormState(PAPER);
  const [k1, k2] = form.lines.map((l) => l._key);
  return {
    id: 'p1', kind: 'siv', form, pages: [{ n: 1, of: 1 }], pageIds: ['pg-1'], accepted: {}, hasSummary: true,
    printed: { lines: { [k1]: { amount: '2500.00', disc_amount: '130.00' }, [k2]: { amount: '2800.00', disc_amount: '' } } },
  };
}

function mount() {
  let setter;
  function Harness() {
    const [paper, setPaper] = React.useState(makePaper);
    setter = setPaper;
    const marks = sivMarks(paper, {});
    return React.createElement(SivReviewCard, {
      view: { paper, marks, leftOut: false, blocking: blocking(marks) },
      onPaper: (fn) => setPaper((p) => fn(p)), onAccept: () => {}, productById: new Map(),
      onAnswer: () => {}, onChangeMatch: () => {}, onPhotos: () => {}, actions: null, truckDay: '2026-12-10',
    });
  }
  const r = render(React.createElement(ToastProvider, null, React.createElement(Harness)));
  return { ...r, lines: () => $$(r.container, 'review-line'), setPaper: (fn) => act(() => setter(fn)) };
}

let saved = {};
beforeEach(async () => {
  saved = { get: api.get, request: api.request };
  await __resetMemoryBackend();
  api.get = async () => [];
});
afterEach(() => {
  Object.assign(api, saved);
  localStorage.clear();
});

const text = (root, id) => $(root, id)?.textContent ?? null;

test('worked out: an item\'s Amount is cases × price, its Discount amount cases × discount, as a minus', () => {
  const w = lineWorkedOut({ cases: '10', unit_price: '250.00', discount_per_case: '12.50' }, { amount: '2500.00', disc_amount: '130.00' });
  assert.equal(w.amount, 250000);
  assert.equal(w.discAmount, 12500);
  assert.equal(w.amountDiffers, false, 'the paper agrees');
  assert.equal(w.discAmountDiffers, true);
  assert.equal(w.paperDiscAmount, 13000);
  const blank = lineWorkedOut({ cases: '', unit_price: '250.00', discount_per_case: '12.50' }, {});
  assert.equal(blank.amount, null);
  assert.equal(blank.discAmount, null);
  assert.equal(lineWorkedOut({ cases: '3', unit_price: 'abc' }).amount, null, 'a price that is not a number');
  assert.equal(lineWorkedOut({ cases: '3', unit_price: '10.00' }, { amount: '' }).amountDiffers, false, 'not read: nothing to differ');
});

test('the labels show cases × price and cases × discount, and the paper\'s figure only where it was read and differs', async () => {
  const r = mount();
  await settle();
  const [one, two] = r.lines();
  assert.equal(text(one, 'review-line-amount'), '₱2,500.00');
  assert.equal(text(one, 'review-line-disc-amount'), '−₱125.00');
  assert.equal(text(two, 'review-line-amount'), '₱1,920.00');
  assert.equal(text(two, 'review-line-disc-amount'), '−₱80.00');
  assert.equal($(one, 'review-line-amount-paper'), null, 'the paper agrees: nothing extra');
  assert.equal(text(one, 'review-line-disc-amount-paper'), 'Paper: −₱130.00');
  assert.equal(text(two, 'review-line-amount-paper'), 'Paper: ₱2,800.00');
  assert.equal($(two, 'review-line-disc-amount-paper'), null, 'the paper\'s figure was not read: nothing extra');
  r.unmount();
});

test('no box is left for an item\'s Amount or Discount amount', async () => {
  const r = mount();
  await settle();
  for (const line of r.lines()) {
    assert.equal($(line, 'review-line-amount').tagName, 'P');
    assert.equal($(line, 'review-line-disc-amount').tagName, 'P');
    const boxes = [...line.querySelectorAll('input')].map((el) => el.dataset.testid);
    assert.deepEqual(boxes, ['review-article-no', 'review-cases', 'review-unit-price', 'review-discount']);
  }
  r.unmount();
});

test('the labels follow the cases, price and discount as they are corrected', async () => {
  const r = mount();
  await settle();
  input($(r.lines()[1], 'review-cases'), '5');
  await settle();
  let two = r.lines()[1];
  assert.equal(text(two, 'review-line-amount'), '₱2,400.00');
  assert.equal(text(two, 'review-line-disc-amount'), '−₱100.00');
  assert.equal(text(two, 'review-line-amount-paper'), 'Paper: ₱2,800.00', 'still differs');
  input($(two, 'review-cases'), '4');
  input($(two, 'review-unit-price'), '700.00');
  await settle();
  two = r.lines()[1];
  assert.equal(text(two, 'review-line-amount'), '₱2,800.00');
  assert.equal($(two, 'review-line-amount-paper'), null, 'it agrees now: the paper\'s figure goes');
  assert.doesNotMatch(r.container.textContent, /Item 2 does not add up/, 'and so does its mark');
  r.unmount();
});

test('"—" while what a label is worked out from is blank', async () => {
  const r = mount();
  await settle();
  // A blank item added while the sums show (the Total is checked on the filled items only).
  const add = [...r.container.querySelectorAll('button')].find((b) => b.textContent === '+ Add item');
  await act(() => add.click());
  await settle();
  const third = r.lines()[2];
  assert.equal(text(third, 'review-line-amount'), '—');
  assert.equal(text(third, 'review-line-disc-amount'), '—');
  // (A filled item with its cases or price blank or not a number stops the Total being
  // checked, and the sums hide with it; lineWorkedOut gives null for it, tested above.)
  // A blank discount on a filled item.
  input($(r.lines()[0], 'review-discount'), '');
  await settle();
  assert.equal(text(r.lines()[0], 'review-line-disc-amount'), '—');
  assert.equal(text(r.lines()[0], 'review-line-amount'), '₱2,500.00');
  r.unmount();
});

test('a line mark highlights only boxes there are — cases, price, discount — and says which to check', async () => {
  const p = makePaper();
  const [k1, k2] = p.form.lines.map((l) => l._key);
  const marks = sivMarks(p, {});
  const amount = marks.find((m) => m.id === `sum:line:${k2}:amount`);
  const discount = marks.find((m) => m.id === `sum:line:${k1}:discount`);
  assert.deepEqual(amount.fields, [`line:${k2}:cases`, `line:${k2}:unit_price`]);
  assert.deepEqual(discount.fields, [`line:${k1}:cases`, `line:${k1}:discount_per_case`]);
  assert.match(amount.text, /Item 2 does not add up: 4 × ₱480\.00 = ₱1,920\.00, but the paper's amount reads ₱2,800\.00\. Check the cases and the price against the paper\./);
  assert.match(discount.text, /Item 1's discount does not add up: 10 × ₱12\.50 = ₱125\.00, but the paper's discount amount reads ₱130\.00\. Check the cases and the discount a case against the paper\./);
  for (const m of marks) {
    assert.ok(!m.fields.some((f) => /:(amount|disc_amount)$/.test(f) && f.startsWith('line:')), `${m.id} points at no box that is gone`);
  }

  const r = mount();
  await settle();
  const [one, two] = r.lines();
  // The Total's own mark flags every price as well; nothing else is ever flagged.
  const flagged = (line) => [...line.querySelectorAll('input[aria-invalid="true"]')].map((el) => el.dataset.testid).sort();
  assert.deepEqual(flagged(one), ['review-cases', 'review-discount', 'review-unit-price']);
  assert.deepEqual(flagged(two), ['review-cases', 'review-unit-price']);
  assert.equal(r.container.querySelectorAll('[aria-invalid="true"]:not(input)').length, 0);
  r.unmount();
});
