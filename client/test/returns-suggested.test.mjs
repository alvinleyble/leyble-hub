// Returns suggested from the photo (photo/returnsSuggest.js, SuggestedReturns.jsx): the
// rows the second reader read in the handwritten RETURNS box become suggested Returns,
// one tap uses them, and — with the AR's bill for the Delivery No on the device — they
// are checked against what the AR asks. With nothing read, the one size that makes the
// AR's difference is suggested, marked as worked out from the AR.
// No real reader, no real server, no real paper: every number and name is invented.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React } from './render.mjs';
import { __resetMemoryBackend } from '../src/offline/nativeStore.js';
import { buildReviewPapers } from '../src/pages/incoming/photo/truckloadRead.js';
import { placePage } from '../src/pages/incoming/photo/photoSession.js';
import {
  answerSuggestedRow, arBillFor, fitsFromSizes, returnsReadFrom, suggestReturns, takeSuggestedReturns,
} from '../src/pages/incoming/photo/returnsSuggest.js';
import { emptyReturnedRow, formAmount, validateReturned, withFullRows } from '../src/pages/incoming/sivForm.js';
import { TRUCK, paperRead, sivPages } from './fixtures/syntheticPapers.mjs';

const { SivReviewCard } = await import('../src/pages/incoming/photo/ReviewPaperCard.jsx');
const { default: SuggestedReturns } = await import('../src/pages/incoming/photo/SuggestedReturns.jsx');

// TRUCK.sivB (invented): Delivery No 800000102, Total 3,500.00 on the plain rule, no
// containers. Item 1 is 900103 SAMPLE LEMON 1.5L PET X12, 4 cases at 480.00; item 2 is
// 900104 SAMPLE WATER 500ML X24, 8 cases at 200.00 less 2.50.
const DELIVERY_NO = '800000102';
const size = (name, deposit) => [name.toLowerCase(), { name_key: name.toLowerCase(), name, deposit_per_case: deposit }];
const SIZES = new Map([size('Testsize', '100.00'), size('Other Size', '50.00')]);

let n = 0;
const clone = (o) => JSON.parse(JSON.stringify(o));
function page() {
  n += 1;
  const [doc] = sivPages(TRUCK.sivB).map((p) => paperRead(p));
  return { id: `rs-${n}`, photo: { id: `p${n}`, path: `/photos/${n}.jpg`, url: 'x', w: 1800, h: 2600 }, ...placePage(doc) };
}
const done = (pg, reading, at = 't1') => ({ page_id: pg.id, page_kind: 'siv', state: 'done', reading, photo_id: n, at });
const secondsOf = (recs) => ({ records: new Map(recs.map((r) => [r.page_id, r])), serverOff: false });
// The second reader read the page as the tablet did, and the RETURNS box as `returns`
// (left out: a reading kept before the box was read).
function paperWith(returns, { pg = page(), previous = [], at = 't1' } = {}) {
  const reading = clone(pg.placed);
  if (returns !== undefined) reading.returns = returns;
  const built = buildReviewPapers([pg], previous, secondsOf([done(pg, reading, at)]));
  return { paper: built.papers[0], pg };
}
const AR = (total) => ({
  statement: { reading_id: 1, read_at: '2026-12-05T01:00:00Z' },
  bills: { not_entered: [{ delivery_no: DELIVERY_NO, total, only_remainder: false, maybe_remainder: false }] },
});
// A stand-in RETURNS box: one full row and two empties rows.
const BOX = [
  { article_no: null, description: 'Lemon 1.5', full: 1, empties: null, reason: 'BO' },
  { article_no: null, description: 'testsize', full: null, empties: 10, reason: null },
  { article_no: null, description: 'Other  size', full: null, empties: 4, reason: null },
];
const lemonKey = (paper) => paper.form.lines.find((l) => l.article_no === '900103')._key;

beforeEach(async () => { await __resetMemoryBackend(); });

test('a full row and two empties rows read from the box become the right suggestions', () => {
  const { paper } = paperWith(BOX);
  assert.deepEqual(paper.returnsRead.map((r) => [r.description, r.full, r.empties]),
    [['Lemon 1.5', 1, null], ['testsize', null, 10], ['Other  size', null, 4]]);
  const s = suggestReturns(paper, { sizes: SIZES });
  assert.equal(s.source, 'paper');
  assert.equal(s.check, null, 'no AR bill on the device: no check line');
  assert.deepEqual(s.rows.map((r) => [r.kind, r.cases, r.ask]), [['full', 1, null], ['empties', 10, null], ['empties', 4, null]]);
  assert.equal(s.rows[0].line_key, lemonKey(paper), 'the item its words name');
  assert.equal(s.rows[0].full_kind, 'bo');
  assert.equal(s.rows[1].size.name, 'Testsize');
  assert.equal(s.rows[2].size.name, 'Other Size', 'spacing and case do not matter');
});

test('a FULL row by article number, Cancelled when the reason says so', () => {
  const { paper } = paperWith([{ article_no: '900104', description: 'whatever', full: 2, empties: null, reason: 'cancelled' }]);
  const [row] = suggestReturns(paper, { sizes: SIZES }).rows;
  assert.equal(row.line_key, paper.form.lines.find((l) => l.article_no === '900104')._key);
  assert.equal(row.full_kind, 'cancelled');
});

test('nothing is entered until the one tap; the tap puts every row under Returns, marked as read from the paper', () => {
  const { paper } = paperWith(BOX);
  assert.deepEqual(withFullRows(paper.form).full_rows, [], 'a suggestion is only shown');
  assert.deepEqual(paper.form.returned_empties, []);
  const s = suggestReturns(paper, { sizes: SIZES });
  const used = takeSuggestedReturns(paper, s);
  assert.deepEqual(used.returnsTaken, { source: 'paper' });
  const form = withFullRows(used.form);
  assert.deepEqual(form.full_rows.map((r) => [r.line_key, r.cases, r.kind, r.suggested]), [[lemonKey(paper), '1', 'bo', 'paper']]);
  assert.deepEqual(form.returned_empties.map((r) => [r.size_name, r.cases, r.deposit_per_case, r.suggested]),
    [['Testsize', '10', '100.00', 'paper'], ['Other Size', '4', '50.00', 'paper']]);
  assert.equal(form.lines.find((l) => l.article_no === '900103').bo_cases, '1');
  // 3,500.00 − 480.00 (one lemon case, no container deposit on this paper) − 10 × 100.00 − 4 × 50.00
  assert.equal(formAmount(form).amount, 182000);
  assert.equal(suggestReturns(used, { sizes: SIZES }), null, 'nothing more is suggested once used');
});

test('the check against the AR: agreeing, disagreeing, and no bill on the device', () => {
  const { paper } = paperWith(BOX);
  const agree = suggestReturns(paper, { sizes: SIZES, arCheck: AR(182000) });
  assert.deepEqual(agree.check, { state: 'matches', ar: 182000, would: 182000, gap: 0 });
  const differ = suggestReturns(paper, { sizes: SIZES, arCheck: AR(190000) });
  assert.deepEqual(differ.check, { state: 'differs', ar: 190000, would: 182000, gap: 8000 });
  assert.equal(differ.source, 'paper', 'still a suggestion');
  assert.equal(suggestReturns(paper, { sizes: SIZES, arCheck: null }).check, null);
  // Only a bill with no SIV yet, never what an offset left of one.
  const left = AR(182000);
  left.bills.not_entered[0].only_remainder = true;
  assert.equal(arBillFor(left, DELIVERY_NO), null);
  assert.equal(arBillFor(AR(182000), '0800000102').total, 182000, 'leading zeros ignored');
});

test('a row it cannot place is shown as read and asks; picked, it is checked; unpicked, the form asks for it', () => {
  const { paper } = paperWith([
    { article_no: null, description: 'Mystery', full: 2, empties: null, reason: null },
    { article_no: null, description: 'Litro', full: null, empties: 3, reason: null },
  ]);
  const s = suggestReturns(paper, { sizes: SIZES, arCheck: AR(100000) });
  assert.deepEqual(s.rows.map((r) => r.ask), ['item', 'size']);
  assert.equal(s.check.state, 'ask');
  let p = answerSuggestedRow(paper, s.rows[0].id, lemonKey(paper));
  p = answerSuggestedRow(p, s.rows[1].id, 'testsize');
  const picked = suggestReturns(p, { sizes: SIZES, arCheck: AR(100000) });
  assert.deepEqual(picked.rows.map((r) => r.ask), [null, null]);
  // 3,500.00 − 2 × 480.00 − 3 × 100.00 = 2,240.00
  assert.deepEqual(picked.check, { state: 'differs', ar: 100000, would: 224000, gap: -124000 });
  const used = takeSuggestedReturns(paper, s);
  const errs = validateReturned(used.form, {});
  assert.equal(Object.values(errs.fullErrors)[0].line_key, 'Choose the item.');
  assert.equal(Object.values(errs.returnedErrors)[0].size_name, 'Choose the size.');
  assert.equal(used.form.returned_empties[0].read_as, 'Litro', 'the words as read stay beside it');
});

test('nothing read, the AR asking less: one size that fits is suggested, marked as worked out from the AR', () => {
  const sizes = new Map([size('Testsize', '100.00'), size('Odd Size', '300.00')]);
  const { paper } = paperWith([]);
  const s = suggestReturns(paper, { sizes, arCheck: AR(250000) });
  assert.equal(s.source, 'ar');
  assert.deepEqual(s.rows.map((r) => [r.kind, r.size.name, r.cases]), [['empties', 'Testsize', 10]]);
  assert.deepEqual(s.arGap, { gap: 100000, fits: 1 });
  assert.equal(s.check.state, 'matches');
  const used = takeSuggestedReturns(paper, s);
  assert.deepEqual(used.returnsTaken, { source: 'ar' }, 'the paper keeps where its Returns came from');
  assert.equal(used.form.returned_empties[0].suggested, 'ar');
  assert.equal(formAmount(used.form).amount, 250000, 'the yardstick itself comes out at what the AR asks');
});

test('nothing read and several sizes fit: the difference only, no suggestion', () => {
  const { paper } = paperWith([]);
  assert.equal(fitsFromSizes(paper.form, 250000, SIZES).length, 2);
  const s = suggestReturns(paper, { sizes: SIZES, arCheck: AR(250000) });
  assert.equal(s.source, null);
  assert.deepEqual(s.rows, []);
  assert.deepEqual(s.arGap, { gap: 100000, fits: 2 });
  assert.equal(takeSuggestedReturns(paper, s), paper, 'nothing to use');
  // The AR asking the paper's own Total, or more: nothing to say.
  assert.equal(suggestReturns(paper, { sizes: SIZES, arCheck: AR(350000) }), null);
});

test('typed Returns always win: nothing is suggested over them, and a stale tap changes nothing', () => {
  const { paper } = paperWith(BOX);
  const s = suggestReturns(paper, { sizes: SIZES, arCheck: AR(182000) });
  const typed = { ...paper, form: { ...paper.form, returned_empties: [emptyReturnedRow({ size_name: 'Testsize', deposit_per_case: '100.00', cases: '2' })] } };
  assert.equal(suggestReturns(typed, { sizes: SIZES, arCheck: AR(182000) }), null);
  assert.equal(takeSuggestedReturns(typed, s), typed);
  assert.deepEqual(typed.form.returned_empties.map((r) => r.cases), ['2']);
});

test('a paper rebuilt when its second reading arrives keeps typed and used Returns', () => {
  // Typed before the second reading came in.
  const pg = page();
  const first = buildReviewPapers([pg], [], { records: new Map(), serverOff: false }).papers[0];
  assert.equal(first.returnsRead, null);
  const typed = { ...first, form: { ...first.form, returned_empties: [emptyReturnedRow({ size_name: 'Testsize', deposit_per_case: '100.00', cases: '3' })] } };
  const { paper: rebuilt } = paperWith(BOX, { pg, previous: [typed] });
  assert.equal(rebuilt.returnsRead.length, 3, 'the box was read');
  assert.deepEqual(rebuilt.form.returned_empties.map((r) => [r.size_name, r.cases]), [['Testsize', '3']]);
  assert.equal(suggestReturns(rebuilt, { sizes: SIZES }), null, 'what was typed stands');

  // Used, then the reading comes in again.
  const { paper, pg: pg2 } = paperWith(BOX);
  const used = takeSuggestedReturns(paper, suggestReturns(paper, { sizes: SIZES }));
  const { paper: again } = paperWith(BOX, { pg: pg2, previous: [used], at: 't2' });
  assert.deepEqual(again.returnsTaken, { source: 'paper' });
  assert.equal(withFullRows(again.form).full_rows.length, 1);
  assert.equal(again.form.returned_empties.length, 2);
});

test('an older reading with no returns is "not read", never "nothing went back"', () => {
  const { paper } = paperWith(undefined);
  assert.equal(paper.returnsRead, null);
  assert.equal(returnsReadFrom([{ items: [] }]), null);
  assert.deepEqual(returnsReadFrom([{ returns: [] }]), []);
  assert.equal(suggestReturns(paper, { sizes: SIZES }), null, 'no reading, no AR: nothing to show');
  // With the AR's bill it is still worked out from the AR.
  const sizes = new Map([size('Testsize', '100.00')]);
  assert.equal(suggestReturns(paper, { sizes, arCheck: AR(250000) }).source, 'ar');
});

test('the review card shows the suggestion, its check line, and uses it with one tap', () => {
  const { paper } = paperWith(BOX);
  let current = paper;
  const view = { paper, marks: [], blocking: [], leftOut: false };
  const r = render(React.createElement(SivReviewCard, {
    view, onPaper: (fn) => { current = fn(current); }, onAccept: () => {}, productById: new Map(), onAnswer: () => {},
    onChangeMatch: () => {}, onPhotos: () => {}, actions: null, sizes: SIZES, arCheck: AR(182000),
  }));
  const box = r.container.querySelector('[data-testid="suggested-returns"]');
  assert.ok(box);
  assert.equal(box.dataset.source, 'paper');
  assert.match(r.container.querySelector('[data-testid="suggested-returns-tag"]').textContent, /Suggested — not entered yet/);
  assert.equal(r.all('[data-testid="suggested-returns-row"]').length, 3);
  const check = r.container.querySelector('[data-testid="suggested-returns-check"]');
  assert.equal(check.dataset.state, 'matches');
  assert.match(check.textContent, /With these returns, this matches what the AR asks \(₱1,820\.00\)/);
  r.click(r.container.querySelector('[data-testid="suggested-returns-use"]'));
  assert.deepEqual(current.returnsTaken, { source: 'paper' });
  r.unmount();

  // Used: the rows sit under Returns, saying where they came from; no suggestion.
  const r2 = render(React.createElement(SivReviewCard, {
    view: { ...view, paper: current }, onPaper: () => {}, onAccept: () => {}, productById: new Map(), onAnswer: () => {},
    onChangeMatch: () => {}, onPhotos: () => {}, actions: null, sizes: SIZES, arCheck: AR(182000),
  }));
  assert.equal(r2.container.querySelector('[data-testid="suggested-returns"]'), null);
  const sources = r2.all('[data-testid="returns-row-source"]').map((e) => e.textContent);
  assert.deepEqual(sources, ['Read from the paper — written as “Lemon 1.5”', 'Read from the paper — written as “testsize”',
    'Read from the paper — written as “Other  size”']);
  r2.unmount();
});

test('the worked-out suggestion and the difference alone, as the card words them', () => {
  const sizes = new Map([size('Testsize', '100.00')]);
  const { paper } = paperWith([]);
  const one = render(React.createElement(SuggestedReturns, {
    suggestion: suggestReturns(paper, { sizes, arCheck: AR(250000) }), form: paper.form, sizes, onAnswer: () => {}, onUse: () => {},
  }));
  assert.match(one.text(), /Worked out from the AR, not read from the paper/);
  assert.match(one.text(), /₱1,000\.00 less than the paper/);
  one.unmount();
  const several = render(React.createElement(SuggestedReturns, {
    suggestion: suggestReturns(paper, { sizes: SIZES, arCheck: AR(250000) }), form: paper.form, sizes: SIZES, onAnswer: () => {}, onUse: () => {},
  }));
  assert.match(several.text(), /More than one size of empties makes that difference, so none is suggested/);
  assert.equal(several.container.querySelector('[data-testid="suggested-returns-use"]'), null);
  several.unmount();
});
