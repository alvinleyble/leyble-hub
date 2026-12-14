// The second reader understands the paper, and the app settles what cannot be real:
//   - a value only one reader read that the paper cannot print (an article number not
//     6 digits starting with 1, a Delivery No not 9 digits) gives way to the other
//     reader's, without asking, and the screen says why;
//   - two real-looking article numbers are still asked about; a known one fills the box;
//   - a value the second reader concluded from the rest of the page (its `concluded`
//     list) fills the box with its reason beside it, and is not a disagreement when the
//     tablet read nothing there;
//   - Containers is 0 when every page of the SIV is here and none has an EMPTIES block,
//     on the review card and the SIV form alike; with a page missing nothing is concluded.
// No real reader and no real server. Every number here is made up.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React } from './render.mjs';
import { __resetMemoryBackend } from '../src/offline/nativeStore.js';
import { buildReviewPapers, joinSivPages } from '../src/pages/incoming/photo/truckloadRead.js';
import { mergeJoined, possibleValue } from '../src/pages/incoming/photo/secondRead.js';
import { readerNotes, sivMarks } from '../src/pages/incoming/photo/reviewMarks.js';
import { placePage } from '../src/pages/incoming/photo/photoSession.js';
import { containersOf, formToPayload, formTotals, sivToFormState } from '../src/pages/incoming/sivForm.js';
import { SummaryBlock } from '../src/pages/incoming/PaperSections.jsx';
import { SivReviewCard } from '../src/pages/incoming/photo/ReviewPaperCard.jsx';
import { TRUCK, paperRead, sivPages } from './fixtures/syntheticPapers.mjs';

// A one-page SIV with no EMPTIES block, its articles shaped like the real ones (1xxxxx).
const ONE_PAGE = {
  ...TRUCK.sivB,
  delivery_no: '800000777',
  items: TRUCK.sivB.items.map((it, i) => ({ ...it, article: `10050${i + 1}` })),
};
// A two-page SIV with no EMPTIES block.
const TWO_PAGES = {
  ...TRUCK.sivA,
  delivery_no: '800000778',
  items: TRUCK.sivA.items.map((it, i) => ({ ...it, article: `10060${i + 1}` })),
  empties: [],
};

let n = 0;
function page(doc) {
  n += 1;
  return { id: `ru-${n}`, photo: { id: `p${n}`, path: `/photos/${n}.jpg`, url: '', w: 1800, h: 2600 }, ...placePage(doc) };
}
const pagesOf = (spec) => sivPages(spec).map((p) => page(paperRead(p)));
const clone = (o) => JSON.parse(JSON.stringify(o));
const done = (pg, reading, at) => ({ page_id: pg.id, page_kind: pg.kind, state: 'done', reading, photo_id: at, at: `t${at}` });
const seconds = (records, known = null) => ({
  records: new Map(records.map((r) => [r.page_id, r])), serverOff: false, ...(known ? { known } : {}),
});
const paperWith = (pages, recs, known) => buildReviewPapers(pages, [], seconds(recs, known)).papers[0];
const open = (marks) => marks.filter((m) => !m.resolved);
const tid = (r, id) => r.container.querySelector(`[data-testid="${id}"]`);
const noteTypes = (paper) => readerNotes(paper).map((x) => x.type).sort();

beforeEach(async () => { await __resetMemoryBackend(); });

// ── What cannot be real ────────────────────────────────────────────────────────

test('an article number or Delivery No the paper cannot print is never a real candidate', () => {
  assert.equal(possibleValue('article_no', '100501'), true);
  for (const v of ['200501', '10050', '1005011', '']) assert.equal(possibleValue('article_no', v), false, v);
  assert.equal(possibleValue('delivery_no', '800000777'), true);
  for (const v of ['80000777', '8000007770', '']) assert.equal(possibleValue('delivery_no', v), false, v);
  assert.equal(possibleValue('load_no', '1'), true, 'only the two numbers are judged');
});

test('1xxxxx against 2xxxxx: the article that can be real is taken without asking, and the screen says why', () => {
  const [pg] = pagesOf(ONE_PAGE);
  const right = clone(pg.placed);
  pg.placed.items[0].article_no = '200501'; // the tablet read the 1 as a 2
  const paper = paperWith([pg], [done(pg, right, 1)]);
  assert.equal(paper.form.lines[0].article_no, '100501');
  assert.deepEqual(paper.differ, {}, 'nothing to tap');
  assert.deepEqual(open(sivMarks(paper)), []);
  const note = readerNotes(paper).find((x) => x.type === 'impossible');
  assert.match(note.text, /^Article No, item 1: 100501\. The other reading, 200501, cannot be right: every article number is 6 digits starting with 1\.$/);

  // Counted as settled, the same either way round.
  const j1 = joinSivPages({ placed: [right] });
  const j2 = joinSivPages({ placed: [pg.placed] });
  const merged = mergeJoined(j1, j2);
  assert.equal(merged.siv.lines[0].article_no, '100501');
  assert.equal(merged.settled, 1);
  assert.deepEqual(merged.impossible, [{ scope: 'line', field: 'article_no', index: 0, value: '100501', other: '200501' }]);
});

test('a 9-digit against an 8-digit Delivery No: the 9-digit one, without asking', () => {
  const [pg] = pagesOf(ONE_PAGE);
  const right = clone(pg.placed);
  pg.placed.header.delivery_no = '80000777'; // a digit dropped
  const paper = paperWith([pg], [done(pg, right, 2)]);
  assert.equal(paper.form.delivery_no, '800000777');
  assert.equal(paper.differ.delivery_no, undefined);
  assert.ok(!sivMarks(paper).some((m) => m.id === 'warn:delivery-no'));
  assert.match(readerNotes(paper).find((x) => x.type === 'impossible').text,
    /Delivery No: 800000777\. The other reading, 80000777, cannot be right: a Delivery No is 9 digits\./);
});

test('two real-looking article numbers are still asked about; a known one fills the box', () => {
  const [pg] = pagesOf(ONE_PAGE);
  const other = clone(pg.placed);
  other.items[0].article_no = '100507';
  let paper = paperWith([pg], [done(pg, other, 3)]);
  const key = `line:${paper.form.lines[0]._key}:article_no`;
  assert.deepEqual(paper.differ[key].choices, ['100501', '100507']);
  assert.equal(paper.form.lines[0].article_no, '100501', 'the tablet\'s, as before');

  // Only the second reader's is an article the store knows: it fills the box, still asked.
  const known = new Map([['100507', { article_no: '100507', product_id: 1 }]]);
  paper = paperWith([pg], [done(pg, other, 4)], known);
  assert.equal(paper.form.lines[0].article_no, '100507');
  assert.deepEqual(paper.differ[`line:${paper.form.lines[0]._key}:article_no`].choices, ['100507', '100501']);
  assert.ok(open(sivMarks(paper)).some((m) => m.type === 'differ'), 'a thing to check, not settled');
  assert.deepEqual(noteTypes(paper).filter((t) => t === 'impossible'), []);
});

// ── What the second reader concluded ───────────────────────────────────────────

test('a Containers 0 and an article digit the second reader concluded fill the boxes with their reasons, no mark', () => {
  const [pg] = pagesOf(ONE_PAGE);
  const second = clone(pg.placed);
  second.summary.containers = 0;
  second.concluded = [
    { field: 'containers', path: 'summary.containers', index: null, reason: 'no EMPTIES block, so 0' },
    { field: 'items.article_no', path: 'items.article_no', index: 1, reason: 'the 5th digit is smudged; the known article for this description' },
  ];
  pg.placed.summary.containers = null; // the tablet read nothing there
  pg.placed.items[1].article_no = null;
  const paper = paperWith([pg], [done(pg, second, 5)]);
  assert.equal(paper.form.containers_amount, '0.00');
  assert.equal(paper.form.lines[1].article_no, '100502');
  assert.deepEqual(paper.differ, {}, 'not a disagreement: the tablet read nothing there');
  assert.deepEqual(paper.concluded, {
    containers_amount: { value: '0.00', reason: 'no EMPTIES block, so 0' },
    [`line:${paper.form.lines[1]._key}:article_no`]: { value: '100502', reason: 'the 5th digit is smudged; the known article for this description' },
  });
  assert.deepEqual(open(sivMarks(paper)), []);
  const texts = readerNotes(paper).map((x) => x.text);
  assert.ok(texts.includes('Containers: ₱0.00. Second reader: no EMPTIES block, so 0.'), texts.join('\n'));
  assert.ok(texts.includes('Article No, item 2: 100502. Second reader: the 5th digit is smudged; the known article for this description.'));
  assert.ok(!texts.some((t) => /every page of this SIV is here/.test(t)), 'the second reader already said it');

  // Typing another value takes the note away.
  paper.form.lines[1].article_no = '100509';
  assert.ok(!readerNotes(paper).some((x) => x.id.endsWith(':article_no')));
});

test('the tablet read a different value in full: the existing rule weighs the two, and the paper\'s sums decide', () => {
  const [pg] = pagesOf(ONE_PAGE);
  const second = clone(pg.placed);
  second.summary.containers = 0;
  second.concluded = [{ field: 'containers', path: 'summary.containers', index: null, reason: 'no EMPTIES block, so 0' }];
  pg.placed.summary.containers = 12000; // read in full, and wrong
  const j1 = joinSivPages({ placed: [pg.placed] });
  const j2 = joinSivPages({ placed: [second] });
  const merged = mergeJoined(j1, j2);
  assert.equal(merged.siv.containers_amount, '0.00', 'the value the printed Total adds up with');
  assert.equal(merged.settled, 1, 'settled by the sums, as any disagreement is');
});

test('a conclusion the server kept is dropped when it explains nothing the SIV holds', () => {
  const [pg] = pagesOf(ONE_PAGE);
  const second = clone(pg.placed);
  second.concluded = [{ field: 'items.cases', path: 'items.cases', index: 7, reason: 'no such row' },
    { field: 'bogus', path: 'nowhere', index: null, reason: 'x' }];
  const paper = paperWith([pg], [done(pg, second, 6)]);
  assert.deepEqual(paper.concluded, {});
});

// ── Containers with no EMPTIES block ───────────────────────────────────────────

test('one page of one, no EMPTIES block, summary cut off at the edge: Containers is 0, worked out, never asked', () => {
  const [pg] = pagesOf(ONE_PAGE); // the tablet alone: the second reader is off
  pg.placed.summary.containers = null;
  pg.placed.summary.total = '3,50…'; // 3,500.00 cut off at the paper's edge
  const paper = buildReviewPapers([pg], [], null).papers[0];
  assert.equal(paper.form.no_empties_block, true);
  assert.deepEqual(containersOf(paper.form), { workedOut: true, cents: 0, noEmptiesBlock: true });
  const totals = formTotals(paper.form);
  assert.equal(totals.containers, 0);
  assert.equal(totals.printedCut.agrees, true, 'the cut-off Total agrees with the Total worked out with Containers 0');
  assert.deepEqual(open(sivMarks(paper)), [], 'no "Could not be read: Containers"');
  assert.deepEqual(noteTypes(paper), ['no-empties']);
  assert.equal(formToPayload(paper.form).containers_amount, '0.00');
});

test('a printed Containers read in full that differs still shows as "Paper: …"', () => {
  const [pg] = pagesOf(ONE_PAGE);
  pg.placed.summary.containers = 25000;
  const paper = buildReviewPapers([pg], [], null).papers[0];
  const form = paper.form;
  const r = render(React.createElement(SummaryBlock, {
    form, totals: formTotals(form), onField: () => () => {}, printed: paper.printed, prefix: 'review',
  }));
  try {
    assert.equal(tid(r, 'review-summary-containers').textContent, '₱0.00');
    assert.match(tid(r, 'review-summary-containers-paper').textContent, /Paper:\s*₱250\.00/);
    assert.equal(tid(r, 'review-summary-containers-note').textContent, 'No EMPTIES block on any page');
  } finally { r.unmount(); }
});

test('the SIV form opened from those photos works Containers out the same way', () => {
  const form = sivToFormState({ ...ONE_PAGE, lines: [{ article_no: '100501', cases: 4, unit_price: '480.00' }], containers_amount: '', no_empties_block: true });
  assert.equal(form.no_empties_block, true);
  const r = render(React.createElement(SummaryBlock, { form, totals: formTotals(form), onField: () => () => {}, prefix: 'siv' }));
  try {
    assert.equal(tid(r, 'siv-summary-containers').textContent, '₱0.00');
    assert.equal(tid(r, 'siv-containers'), null, 'no Containers box to type into');
  } finally { r.unmount(); }
  // Typed by hand, nothing is concluded: the box is there as before.
  const typed = sivToFormState({ lines: [{ article_no: '100501', cases: 4, unit_price: '480.00' }] });
  assert.equal(typed.no_empties_block, undefined);
  assert.deepEqual(containersOf(typed), { workedOut: false, cents: null });
});

test('with a page of the SIV missing, nothing is concluded about Containers', () => {
  const [p1] = pagesOf(TWO_PAGES);
  const paper = buildReviewPapers([p1], [], null).papers[0];
  assert.equal(paper.form.no_empties_block, undefined);
  assert.equal(containersOf(paper.form).workedOut, false);
  assert.ok(!readerNotes(paper).some((x) => x.type === 'no-empties'));
  // Both pages here, neither with an EMPTIES block: then it is.
  const both = buildReviewPapers(pagesOf(TWO_PAGES), [], null).papers[0];
  assert.equal(both.form.no_empties_block, true);
});

// ── On the card ────────────────────────────────────────────────────────────────

test('the review card shows each note in plain words, beside the marks', () => {
  const [pg] = pagesOf(ONE_PAGE);
  const second = clone(pg.placed);
  second.summary.containers = 0;
  second.concluded = [{ field: 'containers', path: 'summary.containers', index: null, reason: 'no EMPTIES block, so 0' }];
  pg.placed.summary.containers = null;
  pg.placed.items[0].article_no = '200501';
  const paper = paperWith([pg], [done(pg, second, 7)]);
  const marks = sivMarks(paper);
  const view = { paper, marks, leftOut: false, blocking: open(marks).filter((m) => m.level === 'fix' || m.level === 'check') };
  const r = render(React.createElement(SivReviewCard, {
    view, onPaper: () => {}, onAccept: () => {}, productById: new Map(), onAnswer: () => {}, onChangeMatch: () => {}, onPhotos: () => {},
  }));
  try {
    const notes = r.all('[data-testid="review-reader-note"]');
    assert.deepEqual(notes.map((x) => x.getAttribute('data-note')), ['concluded', 'impossible']);
    assert.equal(notes[0].textContent, 'Containers: ₱0.00. Second reader: no EMPTIES block, so 0.');
    assert.match(notes[1].textContent, /Article No, item 1: 100501\. The other reading, 200501, cannot be right/);
    assert.equal(tid(r, 'review-paper-status').textContent, 'Clean');
  } finally { r.unmount(); }
});
