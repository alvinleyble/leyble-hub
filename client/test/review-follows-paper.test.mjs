// The SIV screens follow the paper: the header, Items and Empties (pastel yellow), the
// Transaction summary (green), Returns (red) and What the AR should ask, on the photo
// review card and the SIV form alike. Every printed sum is worked out — an EMPTIES row's
// NET and Amount, Total Empties, Products, Discount, Containers, the Total — the deposit
// of an EMPTIES code is remembered (migration 066), and a figure cut off at the form's
// right edge ("6,40") is never read as a decimal. Every number here is made up.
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
import { loadEmptiesDeposits } from '../src/offline/emptiesDeposits.js';
import { agreeingFigure, cutOffAgrees, cutOffText, isCutOff } from '../src/utils/paperFigures.js';
import { parseCutOff, parseMoney, readFigure } from '../src/pages/incoming/photo/readText.js';
import { placeSivPage } from '../src/pages/incoming/photo/sivRead.js';
import { groupPages, sivReviewPaper } from '../src/pages/incoming/photo/truckloadRead.js';
import { blocking, sivMarks } from '../src/pages/incoming/photo/reviewMarks.js';
import {
  applyEmptiesDeposits, containersOf, emptiesWorkedOut, emptyEmptiesLine, formAmount, formToPayload, formTotals,
  setEmptiesField, sivToFormState, validateSivForm,
} from '../src/pages/incoming/sivForm.js';
import { paperRead, sivPages } from './fixtures/syntheticPapers.mjs';

const DeliveryFormModal = (await import('../src/pages/incoming/DeliveryFormModal.jsx')).default;
const { SivReviewCard } = await import('../src/pages/incoming/photo/ReviewPaperCard.jsx');
const { PAPER_TONES } = await import('../src/pages/incoming/PaperSections.jsx');

const settle = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const input = (el, value) => act(() => {
  const proto = Object.getPrototypeOf(el);
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  const key = Object.keys(el).find((k) => k.startsWith('__reactProps'));
  if (key && el[key]?.onChange) el[key].onChange({ target: { value } });
});
const $ = (root, id) => root.querySelector(`[data-testid="${id}"]`);
const $$ = (root, id) => [...root.querySelectorAll(`[data-testid="${id}"]`)];
const text = (root, id) => $(root, id)?.textContent ?? null;
const sections = (root) => [...root.querySelectorAll('[data-tone]')].map((el) => `${el.dataset.testid}:${el.dataset.tone}`);

// The SIV in the owner's example, in made-up figures of the same shape: one item, 400
// cases at 280.00 less 16.00 a case; an EMPTIES row, code 304, DEL 400, RET 0, at 124.00.
//   Products 112,000.00 · Discount 6,400.00 · Containers 49,600.00 · Total 155,200.00
const SPEC = {
  delivery_no: '800000777', order_no: '4477', load_no: '0007777', date: '12/12/2026', terms: 7,
  items: [{ article: '910304', desc: 'TEST COLA 1L X12', cases: 400, price: '280.00', disc: '16.00' }],
  empties: [{ code: '304', desc: '750 CASE FULL TEST', del: 400, ret: 0, net: 400, deposit: '124.00' }],
  rule: 'plain',
};

// The paper as read, with every figure at the right edge cut off where the paper ran out.
function cutAtTheEdge(doc, cuts) {
  const fix = (t) => cuts[t] ?? t;
  return {
    ...doc,
    lines: doc.lines.map((l) => ({ ...l, text: fix(l.text), elements: (l.elements || []).map((e) => ({ ...e, text: fix(e.text) })) })),
  };
}
const EDGE = { '112,000.00': '112,00', '-6,400.00': '-6,40', '49,600.00': '49,60', '>49,600.00<': '>49,60', '155,200.00': '155,20' };

function readPaper(spec = SPEC, cuts = EDGE) {
  const placed = sivPages(spec).map((p) => placeSivPage(cutAtTheEdge(paperRead(p), cuts)));
  const { sivs } = groupPages(placed.map((pl, i) => ({ id: `pg${i}`, kind: 'siv', placed: pl })));
  return sivReviewPaper(sivs[0], { id: 'p1' });
}

let saved = {};
let remembered = [];
beforeEach(async () => {
  saved = { get: api.get, post: api.post, patch: api.patch, put: api.put, del: api.del, request: api.request };
  await __resetMemoryBackend();
  __resetIssuance();
  await __clearOutbox();
  await __clearBackOfficeCache();
  localStorage.setItem('activeProfile', 'josie');
  remembered = [];
  api.get = async (path) => {
    if (path === '/products') return [{ id: 1, name: 'Test Cola 1L', sku: 'TC-1L', unit: 'case', current_stock: 0, is_active: true }];
    if (path === '/incoming/article-matches') return [{ article_key: '910304', article_no: '910304', product_id: 1 }];
    if (path === '/incoming/empties-deposits') return remembered;
    return [];
  };
});
afterEach(() => {
  Object.assign(api, saved);
  localStorage.clear();
});

// ── Cut-off figures ───────────────────────────────────────────────────────────

test('a figure cut off at the edge is never a decimal: 6,40 is not 6.40', () => {
  assert.equal(parseMoney('6,40'), null);
  assert.equal(parseMoney('-6,40'), null);
  assert.equal(parseMoney('112,00'), null);
  assert.equal(parseMoney('112,000'), null);
  assert.equal(parseMoney('6,400.00'), 640000, 'a whole figure still reads');
  assert.equal(parseMoney('124-00'), 12400, 'a dash read for the point still reads');
  assert.equal(parseCutOff('6,40'), '6,40…');
  assert.equal(parseCutOff('-6,40'), '-6,40…');
  assert.equal(parseCutOff('155,20'), '155,20…');
  assert.equal(parseCutOff('112,000'), '112,000…', 'no decimals: cut off');
  assert.equal(parseCutOff('155,200.'), '155,200.…');
  assert.equal(parseCutOff('6,400.00'), null, 'a whole figure is not cut off');
  assert.equal(parseCutOff('400'), null, 'a count is not an amount');
  assert.equal(readFigure('49,60'), '49,60…');
  assert.equal(readFigure('49,600.00'), 4960000);
  assert.ok(isCutOff('6,40…'));
  assert.ok(!isCutOff('112,000'), 'typed by a person, 112,000 means ₱112,000.00');
});

test('a cut-off figure agrees when its digits are the start of the worked-out figure', () => {
  assert.equal(cutOffAgrees('6,40…', 640000), true, '6,40 against 6,400.00 agrees');
  assert.equal(cutOffAgrees('6,40…', 64000), false, '6,40 against 640.00 does not: the comma says thousands');
  assert.equal(cutOffAgrees('-6,40…', 640000), true, 'a discount printed negative is compared by its size');
  assert.equal(cutOffAgrees('155,20…', 15520000), true, '155,20 against 155,200.00 agrees');
  assert.equal(cutOffAgrees('155,20…', 15590000), false);
  assert.equal(cutOffAgrees('112,000…', 11200000), true);
  assert.equal(cutOffAgrees('112,000…', 112000000), false);
  assert.equal(cutOffText('-6,40…'), '−6,40… (cut off)');
  assert.equal(agreeingFigure('155,20…', [15520000, 15506143]), 15520000);
  assert.equal(agreeingFigure('155,90…', [15520000, 15506143]), null);
});

// ── The reader and the review, on the owner's example ─────────────────────────

test('the reader keeps each cut-off figure as a check, never as 6.40', () => {
  const pl = placeSivPage(cutAtTheEdge(paperRead(sivPages(SPEC)[0]), EDGE));
  assert.deepEqual(pl.summary, { products: '112,00…', discount: '6,40…', containers: '49,60…', total: '155,20…' });
  assert.equal(pl.items[0].unit_price, 28000);
  assert.equal(pl.items[0].disc_case, 1600);
  assert.equal(pl.items[0].amount, '112,00…');
  assert.equal(pl.items[0].disc_amount, '6,40…');
  assert.equal(pl.empties.rows[0].deposit, 12400);
  assert.equal(pl.empties.rows[0].amount, '49,60…');
});

test('a cut-off Transaction summary that agrees raises no mark, and the SIV is entered with the Total worked out', () => {
  const paper = readPaper();
  const marks = sivMarks(paper, {});
  assert.equal(marks.find((m) => m.id === 'sum:total'), undefined, 'no "Total does not add up"');
  assert.deepEqual(blocking(marks), []);
  const t = formTotals(paper.form);
  assert.equal(t.products, 11200000);
  assert.equal(t.discount, 640000);
  assert.equal(t.containers, 4960000);
  assert.equal(t.containersWorkedOut, true);
  assert.equal(t.plain, 15520000);
  assert.deepEqual(t.printedCut, { text: '155,20… (cut off)', agrees: true });
  assert.equal(t.rule, 'plain', 'Total matches');
  const body = formToPayload(paper.form);
  assert.equal(body.printed_total, '155200.00');
  assert.equal(body.containers_amount, '49600.00');
  assert.deepEqual(body.empties, [{
    code: '304', description: null, delivered: 400, returned: 0, net: 400, deposit_per_case: '124.00', amount: '49600.00', deposit_source: 'paper',
  }]);
  // The amount the AR should ask uses the Total worked out, never a cut-off figure.
  assert.equal(formAmount(paper.form).amount, 15520000);
});

test('a cut-off Total that does not agree is marked, shows as cut off, and is entered with no printed Total', () => {
  const paper = readPaper(SPEC, { ...EDGE, '155,200.00': '155,90' });
  const marks = sivMarks(paper, {});
  const total = marks.find((m) => m.id === 'sum:total');
  assert.ok(total, 'marked');
  assert.match(total.text, /printed 155,90… \(cut off\); worked out ₱155,200\.00/);
  assert.equal(total.accept, 'Enter it without the printed Total');
  assert.equal(formTotals(paper.form).printed, null, 'never a number');
  assert.equal(formToPayload(paper.form).printed_total, null);
  assert.deepEqual(validateSivForm(paper.form, { deliveryNoRequired: false }).printed_total, undefined, 'not an error to type over');
});

// ── The EMPTIES block worked out, and its remembered deposit ──────────────────

test('an EMPTIES row: NET = DEL − RET and Amount = NET × deposit; the paper\'s figures only check them', () => {
  const w = emptiesWorkedOut({ delivered: '400', returned: '0', deposit_per_case: '124.00', net: '400', amount: '49600.00' });
  assert.equal(w.net, 400);
  assert.equal(w.amount, 4960000);
  assert.equal(w.netDiffers, false);
  assert.equal(w.amountDiffers, false);
  const off = emptiesWorkedOut({ delivered: '400', returned: '', deposit_per_case: '124.00', net: '40', amount: '4,960.00' });
  assert.equal(off.net, 400, 'a blank RET is 0');
  assert.equal(off.netDiffers, true);
  assert.equal(off.paperNet, 40);
  assert.equal(off.amountDiffers, true);
  assert.equal(off.paperAmount, 496000);
  const cut = emptiesWorkedOut({ delivered: '400', returned: '0', deposit_per_case: '124.00', amount: '49,60…' });
  assert.equal(cut.amountDiffers, false, '49,60… agrees with 49,600.00');
  assert.equal(emptiesWorkedOut({ delivered: '400', deposit_per_case: '' }).amount, null);
  // Containers is Total Empties whenever the block holds a row; with none, as typed.
  const form = sivToFormState({ containers_amount: '1,000.00', empties: [{ code: '304', delivered: 10, returned: 2, deposit_per_case: '124.00' }] });
  assert.deepEqual(containersOf(form), { workedOut: true, cents: 99200 });
  assert.deepEqual(containersOf(sivToFormState({ containers_amount: '1,000.00' })), { workedOut: false, cents: 100000 });
});

test('the remembered deposit is offered, the paper\'s wins, a correction is sent as one, and each SIV keeps its own', async () => {
  const deposits = new Map([['304', { code_key: '304', code: '304', deposit_per_case: '124.00' }]]);
  const [offered, paper, other] = applyEmptiesDeposits([
    emptyEmptiesLine({ code: '304', delivered: '10' }),
    emptyEmptiesLine({ code: '304', delivered: '10', deposit_per_case: '130.00', deposit_source: 'paper' }),
    emptyEmptiesLine({ code: '999', delivered: '10' }),
  ], deposits);
  assert.equal(offered.deposit_per_case, '124.00');
  assert.equal(offered.deposit_source, 'remembered');
  assert.equal(paper.deposit_per_case, '130.00', 'read off the paper: kept');
  assert.equal(other.deposit_per_case, '', 'nothing remembered for that code');
  // Typed over: differs → a correction; the same → offered.
  assert.equal(setEmptiesField(offered, 'deposit_per_case', '126.00', deposits).deposit_source, 'changed');
  assert.equal(setEmptiesField(offered, 'deposit_per_case', '124', deposits).deposit_source, 'remembered');
  // A new code takes its own remembered deposit when the deposit was only offered.
  const moved = setEmptiesField(offered, 'code', '999', deposits);
  assert.equal(moved.deposit_per_case, '');
  // The source rides the payload only where the server should remember it.
  const form = { ...sivToFormState({ delivery_no: '1', lines: [{ article_no: '1', cases: 1, unit_price: '1.00' }] }), empties: [offered, paper] };
  const body = formToPayload(form);
  assert.equal(body.empties[0].deposit_source, undefined);
  assert.equal(body.empties[1].deposit_source, 'paper');
  assert.equal(body.empties[0].deposit_per_case, '124.00', 'the SIV keeps the deposit it was entered with');

  // Learned blind: a waiting SIV's deposit is offered on the next one.
  await nativeStore.setJson(STATION_KEY, { device_key: 'test-device', station_number: 1 });
  api.post = async () => ({ registered_at: '2026-12-01T00:00:00.000Z' });
  await ensureStationRegistered();
  api.request = async () => { throw new Error('Failed to fetch'); };
  const blind = formToPayload({ ...form, empties: [emptyEmptiesLine({ code: '305', delivered: '5', deposit_per_case: '90.00' })] });
  blind.items[0].product_id = 1;
  await logDeliveryLocalFirst(blind, { profileKey: 'josie' });
  remembered = [{ code_key: '304', code: '304', deposit_per_case: '124.00' }];
  const held = await loadEmptiesDeposits();
  assert.equal(held.get('304').deposit_per_case, '124.00');
  assert.equal(held.get('305').deposit_per_case, '90.00', 'from the waiting SIV');
});

test('an EMPTIES row with no deposit asks for one, so Containers can be worked out', () => {
  const form = sivToFormState({ delivery_no: '1', lines: [{ article_no: '1', cases: 1, unit_price: '1.00' }], empties: [{ code: '304', delivered: 10 }] });
  const errs = validateSivForm(form);
  const key = form.empties[0]._key;
  assert.match(errs.emptiesErrors[key].deposit_per_case, /deposit per case/);
  const paper = { id: 'x', kind: 'siv', form, pages: [{ n: 1, of: 1 }], pageIds: ['a'], accepted: {}, hasSummary: true, printed: { lines: {} } };
  const mark = sivMarks(paper, {}).find((m) => m.type === 'form');
  assert.ok(mark.fields.includes(`empties:${key}:deposit_per_case`));
  assert.match(mark.text, /Empties row 1: Type the deposit per case/);
});

// ── The photo review card ─────────────────────────────────────────────────────

function mountCard(paper, { deposits = new Map() } = {}) {
  function Harness() {
    const [p, setP] = React.useState(paper);
    const marks = sivMarks(p, {});
    return React.createElement(SivReviewCard, {
      view: { paper: p, marks, leftOut: false, blocking: blocking(marks) },
      onPaper: (fn) => setP((x) => fn(x)), onAccept: () => {}, productById: new Map(),
      onAnswer: () => {}, onChangeMatch: () => {}, onPhotos: () => {}, actions: null, truckDay: '2026-12-11', deposits,
    });
  }
  return render(React.createElement(ToastProvider, null, React.createElement(Harness)));
}

test('the review card reads like the paper: header, Items, Empties, Transaction summary, Returns, What the AR should ask', async () => {
  const r = mountCard(readPaper());
  await settle();
  // Closed: the marks, then Returns and the amount.
  assert.deepEqual(sections(r.container), ['review-returns:returns', 'review-amount:neutral']);
  r.click($(r.container, 'review-siv-toggle'));
  await settle();
  assert.deepEqual(sections(r.container), [
    'review-section-header:neutral', 'review-section-items:goods', 'review-section-empties:goods',
    'review-section-summary:summary', 'review-returns:returns', 'review-amount:neutral',
  ]);
  // Every worked-out figure is a label; the cut-off paper agrees everywhere, so no "Paper:".
  assert.equal(text(r.container, 'review-line-amount'), '₱112,000.00');
  assert.equal(text(r.container, 'review-line-disc-amount'), '−₱6,400.00');
  assert.equal(text(r.container, 'review-empties-net'), '400');
  assert.equal(text(r.container, 'review-empties-amount'), '₱49,600.00');
  assert.equal(text(r.container, 'review-empties-total-amount'), '₱49,600.00');
  assert.equal(text(r.container, 'review-summary-cases'), '400');
  assert.equal(text(r.container, 'review-summary-products'), '₱112,000.00');
  assert.equal(text(r.container, 'review-summary-discount'), '−₱6,400.00');
  assert.equal(text(r.container, 'review-summary-containers'), '₱49,600.00');
  assert.equal(text(r.container, 'review-summary-total'), '₱155,200.00');
  assert.equal(r.container.querySelectorAll('[data-testid$="-paper"]').length, 0);
  assert.equal($(r.container, 'review-containers'), null, 'no Containers box beside an EMPTIES block');
  assert.equal($(r.container, 'review-printed-total').value, '155,20…');
  assert.ok($(r.container, 'review-total-cut-agrees'));
  assert.ok($(r.container, 'siv-total-match'), 'Total matches');
  // Only what is read off the paper is a box.
  const boxes = [...$(r.container, 'review-section-empties').querySelectorAll('input')].map((el) => el.dataset.testid);
  assert.deepEqual(boxes, ['review-empties-code', 'review-empties-del', 'review-empties-ret', 'review-empties-deposit']);
  assert.match($(r.container, 'review-section-empties').textContent, /From the paper/);
  r.unmount();
});

test('the paper\'s figure shows under a label only when it was read in full and differs, or cut off and does not agree', async () => {
  const paper = readPaper(SPEC, { ...EDGE, '112,000.00': '111,000.00', '49,600.00': '4,960.00', '>49,600.00<': '>49,70' });
  const r = mountCard(paper);
  await settle();
  r.click($(r.container, 'review-siv-toggle'));
  await settle();
  assert.equal(text(r.container, 'review-summary-products-paper'), 'Paper: ₱111,000.00');
  assert.equal(text(r.container, 'review-line-amount-paper'), 'Paper: ₱111,000.00');
  assert.equal(text(r.container, 'review-empties-amount-paper'), 'Paper: ₱4,960.00');
  assert.equal(text(r.container, 'review-empties-total-amount-paper'), 'Paper: 49,70… (cut off)');
  assert.equal($(r.container, 'review-summary-discount-paper'), null, '-6,40 agrees with 6,400.00');
  // Correcting DEL follows through NET, Amount, Total Empties, Containers and the Total.
  input($(r.container, 'review-empties-del'), '300');
  await settle();
  assert.equal(text(r.container, 'review-empties-net'), '300');
  assert.equal(text(r.container, 'review-empties-amount'), '₱37,200.00');
  assert.equal(text(r.container, 'review-summary-containers'), '₱37,200.00');
  assert.equal(text(r.container, 'review-empties-net-paper'), 'Paper: 400');
  r.unmount();
});

test('the tints keep every text at 4.5:1 and the inputs white', () => {
  const lum = (h) => {
    const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const ratio = (a, b) => { const x = lum(a); const y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  // The darkest text a tint may carry after index.css's .paper-tint step: slate-600 for
  // the lightest grey, red-700 for an error; the amber "Paper:" line; the section titles.
  const texts = { 'slate-600': '#475569', 'slate-700': '#334155', 'red-700': '#b91c1c', 'amber-900': '#78350f', 'yellow-900': '#713f12', 'green-900': '#14532d', 'red-900': '#7f1d1d', 'blue-800': '#1e40af' };
  for (const [tone, t] of Object.entries(PAPER_TONES)) {
    for (const [name, hex] of Object.entries(texts)) {
      assert.ok(ratio(hex, t.hex) >= 4.5, `${name} on ${tone} is ${ratio(hex, t.hex).toFixed(2)}:1`);
    }
  }
  assert.deepEqual(Object.keys(PAPER_TONES), ['neutral', 'goods', 'summary', 'returns']);
});

// ── The SIV form ──────────────────────────────────────────────────────────────

test('the SIV form reads the same way, and an EMPTIES code fills its remembered deposit', async () => {
  remembered = [{ code_key: '304', code: '304', deposit_per_case: '124.00' }];
  await nativeStore.setJson(STATION_KEY, { device_key: 'test-device', station_number: 1 });
  api.post = async () => ({ registered_at: '2026-12-01T00:00:00.000Z' });
  await ensureStationRegistered();
  const sent = [];
  api.request = async (path, opts) => { sent.push({ path, body: JSON.parse(opts.body) }); return { id: 7 }; };
  const r = render(React.createElement(ToastProvider, null, React.createElement(DeliveryFormModal, {
    onClose: () => {}, onSaved: () => {},
    prefill: {
      delivery_no: '800000778', load_no: '0007778', payment_terms_days: 7, printed_total: '155,200.00',
      lines: [{ article_no: '910304', description: 'TEST COLA 1L X12', cases: 400, unit_price: '280.00', discount_per_case: '16.00' }],
    },
  })));
  await settle();
  assert.deepEqual(sections(r.container), [
    'siv-section-header:neutral', 'siv-section-items:goods', 'siv-section-empties:goods',
    'siv-section-summary:summary', 'siv-section-returns:returns', 'siv-form-amount:neutral',
  ]);
  assert.ok($(r.container, 'siv-empties-none'));
  assert.ok($(r.container, 'siv-containers'), 'no EMPTIES row yet: Containers is typed');
  assert.ok($(r.container, 'siv-total-mismatch'), 'without the empties the Total differs');

  r.click($(r.container, 'siv-add-empties'));
  await settle();
  input($(r.container, 'siv-empties-code'), '304');
  await settle();
  assert.equal($(r.container, 'siv-empties-deposit').value, '124.00', 'remembered for code 304');
  assert.match($(r.container, 'siv-section-empties').textContent, /Remembered for this code/);
  input($(r.container, 'siv-empties-del'), '400');
  input($(r.container, 'siv-empties-ret'), '0');
  await settle();
  assert.equal(text(r.container, 'siv-empties-net'), '400');
  assert.equal(text(r.container, 'siv-empties-amount'), '₱49,600.00');
  assert.equal($(r.container, 'siv-containers'), null, 'Containers is worked out now');
  assert.equal(text(r.container, 'siv-summary-containers'), '₱49,600.00');
  assert.equal(text(r.container, 'siv-summary-products'), '₱112,000.00');
  assert.equal(text(r.container, 'siv-summary-discount'), '−₱6,400.00');
  assert.ok($(r.container, 'siv-total-match'));
  assert.equal(r.container.querySelectorAll('[data-testid$="-paper"]').length, 0, 'no paper read: no "Paper:"');

  r.click($(r.container, 'siv-confirm'));
  await settle(80);
  const post = sent.find((s) => s.path === '/incoming');
  assert.ok(post, 'the SIV was sent');
  assert.equal(post.body.containers_amount, '49600.00');
  assert.deepEqual(post.body.empties, [{
    code: '304', description: null, delivered: 400, returned: 0, net: 400, deposit_per_case: '124.00', amount: '49600.00',
  }]);
  r.unmount();
});
