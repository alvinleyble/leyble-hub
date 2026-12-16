// The PartnerKonnect page reader (pages/incoming/partnerkonnect/pageReader.js) and what
// the app makes of its answer (utils/partnerKonnect.js), on made-up pages that copy the
// real site's structure (fixtures/partnerKonnectPages.mjs). Every value is invented.
//
// The reader is run the way the phone runs it: its source, serialised by readerScript,
// evaluated in the page — so a reader that leans on anything outside its own body fails
// here, not on the phone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { readerScript, readPartnerKonnectPage } from '../src/pages/incoming/partnerkonnect/pageReader.js';
import {
  READER_SPECS, parseStatement, parseOffsetting, deliveryNoFrom, parsePkAmount, statementSignature,
} from '../src/utils/partnerKonnect.js';
import {
  paymentPage, offsettingPage, loginPage, SAMPLE_ROWS, SAMPLE_TOTALS, SAMPLE_OFFSETS,
} from './fixtures/partnerKonnectPages.mjs';
import { readPartnerKonnectPageBuild50 } from './fixtures/partnerKonnectReaderBuild50.mjs';
import { buildReading } from '../src/offline/partnerKonnectReadings.js';
import { parsePkListDate } from '../src/utils/partnerKonnect.js';

const PAYMENT_URL = 'https://partnerkonnect.ccbp.com.ph/arssc_new/meps_ar_payment.aspx';
const OFFSET_URL = 'https://partnerkonnect.ccbp.com.ph/arssc_new/meps_ar_offsetting_summ.aspx';

function load(html, url = PAYMENT_URL) {
  return new JSDOM(html, { url, runScripts: 'outside-only' });
}

/** Evaluate the reader in the page, as the native screen does, and parse its answer. */
function readIn(dom) {
  const out = dom.window.eval(readerScript(READER_SPECS));
  assert.equal(typeof out, 'string', 'the page answers with JSON text');
  return JSON.parse(out);
}

const statement = (opts = {}) => readIn(load(paymentPage({ asOf: '12/01/26', rows: SAMPLE_ROWS, totals: SAMPLE_TOTALS, ...opts })));

test('a normal statement: the as-of date, every document line, and the other rows kept apart', () => {
  const page = statement();
  assert.equal(page.url, PAYMENT_URL);
  const s = parseStatement(page);
  assert.equal(s.ok, true, s.reason);
  assert.equal(s.asOf, '12/01/26');
  assert.equal(s.documentCount, 8);
  const docs = s.rows.filter((r) => r.kind === 'document');
  assert.deepEqual(docs.map((r) => r.document_no), [
    '5190000101', '5190000102', '5190000103', '6190000103', '1890000201', '1890000202', '1490000301', '0590000099',
  ]);
  assert.deepEqual(docs[1], {
    kind: 'document', doc_date: '11/07/26', document_no: '5190000102', reference_no: '9190000102',
    assignment_no: '0819000102', due_date: '12/07/26', invoice_amount: '31,780.50', amount_paid: '10,000.00',
    offsetting_amount: '.00', open_amount: '21,780.50', locked: true,
  });
  const others = s.rows.filter((r) => r.kind === 'other');
  assert.equal(others.length, 1, 'the net row; the totals are in a table of their own and never read');
  assert.equal(others[0].open_amount, '20,480.00');
});

test('build 50 read the real layout as a statement with no lines; the fixed reader reads every line', () => {
  // PartnerKonnect draws the header row in a table of its own and the rows in a
  // separate table after it. Build 50's reader took the rows from the header's table.
  const dom = load(paymentPage({ asOf: '12/01/26', rows: SAMPLE_ROWS, totals: SAMPLE_TOTALS }));
  const old = readPartnerKonnectPageBuild50(dom.window.document, READER_SPECS);
  assert.ok(old.tables.statement, 'build 50 found the header row');
  assert.equal(old.tables.statement.rows.length, 0, 'and no rows under it: the 0-line reading');
  const fixed = parseStatement(readIn(dom));
  assert.equal(fixed.ok, true, fixed.reason);
  assert.equal(fixed.documentCount, 8);
  assert.equal(fixed.rows.length, 9, 'every row of the rows table: 8 lines and the net row');
});

test('rows in the header row\'s own table still read (a layout the site may also use)', () => {
  const s = parseStatement(statement({ oneTable: true }));
  assert.equal(s.ok, true, s.reason);
  assert.equal(s.documentCount, 8);
});

test('a statement whose rows are not recognised is "Couldn\'t read the statement", never a 0-line reading', () => {
  // The rows table is there but no row is a document row (no checkbox): nothing reads.
  const html = paymentPage({ asOf: '12/01/26', rows: SAMPLE_ROWS, totals: SAMPLE_TOTALS })
    .replace(/<input id="[^"]*_cbx_check" type="checkbox"[^>]*>/g, '');
  const s = parseStatement(readIn(load(html)));
  assert.equal(s.ok, false);
  assert.match(s.reason, /No document lines/);
  // What would be sent: a failed reading, with no rows, so no documents are stored.
  const body = buildReading({ statement: s, readAt: new Date('2026-12-02T03:00:00Z') });
  assert.equal(body.outcome, 'failed');
  assert.deepEqual(body.rows, []);
  // No rows drawn, but the page counts rows: the rows were not found, so nothing reads.
  const notFound = parseStatement(statement({ rows: [], totals: null, total: 53 }));
  assert.equal(notFound.ok, false);
  assert.match(notFound.reason, /No document lines/);
});

test('a statement the page itself counts empty ("Total Records: 0", no rows) is a reading with no lines', () => {
  const page = statement({ rows: [], totals: null, total: 0 });
  const s = parseStatement(page);
  assert.equal(s.ok, true, s.reason);
  assert.equal(s.asOf, '12/01/26');
  assert.deepEqual(s.rows, []);
  assert.equal(s.documentCount, 0);
  const body = buildReading({ statement: s, readAt: new Date('2026-12-02T03:00:00Z') });
  assert.equal(body.outcome, 'read');
  assert.deepEqual(body.rows, []);
  assert.equal(body.total_records, 0, 'the page\'s own count goes with it, for the server to check');
  // With no count on the page to confirm it, an empty table is not a reading.
  const noCount = { ...page, text: page.text.split('\n').filter((l) => !/Total Records/i.test(l)).join('\n') };
  assert.match(noCount.text, /Statement of Account as of/);
  const unconfirmed = parseStatement(noCount);
  assert.equal(unconfirmed.ok, false);
  assert.match(unconfirmed.reason, /No document lines/);
});

test('a statement that counts more rows than were read is refused whole', () => {
  const s = parseStatement(statement({ total: SAMPLE_ROWS.length + 4 }));
  assert.equal(s.ok, false);
  assert.match(s.reason, /lists 13 rows but 9 were read/);
});

test('a delivery with a separate credit line: both are documents, the net row before them has no checkbox and is not', () => {
  const s = parseStatement(statement());
  const sameDelivery = s.rows.filter((r) => r.assignment_no === '0819000103');
  assert.equal(sameDelivery.length, 3);
  // The group row comes first and shares its first member's Document No.; the members
  // are hidden until expanded and still read.
  assert.deepEqual(sameDelivery.map((r) => r.kind), ['other', 'document', 'document']);
  assert.equal(sameDelivery[0].document_no, sameDelivery[1].document_no);
  assert.equal(sameDelivery[2].invoice_amount, '-1,920.00');
  assert.equal(parsePkAmount(sameDelivery[2].invoice_amount), '-1920.00');
  assert.equal(sameDelivery[0].open_amount, '20,480.00');
  assert.equal(deliveryNoFrom(sameDelivery[0].assignment_no), '819000103');
});

test('a remainder line after an offset reads like any line, and the Offsetting Summary names it', () => {
  const s = parseStatement(statement());
  const remainder = s.rows.find((r) => r.document_no === '0590000099');
  assert.equal(remainder.kind, 'document');
  assert.equal(remainder.open_amount, '7,315.00');
  const o = parseOffsetting(readIn(load(offsettingPage({ records: SAMPLE_OFFSETS }), OFFSET_URL)));
  const offset = o.records.find((r) => r.ara_remarks);
  // ARA Remarks holds the new document's number without its leading zero.
  assert.equal(offset.ara_remarks, remainder.document_no.replace(/^0/, ''));
});

test('penalty, incentive and payment lines carry a label for Assignment No., and no Delivery No.', () => {
  const s = parseStatement(statement());
  const byAssignment = Object.fromEntries(s.rows.filter((r) => r.kind === 'document').map((r) => [r.assignment_no, r]));
  assert.equal(byAssignment.LPP_2610_GT.invoice_amount, '412.35');
  assert.equal(byAssignment['2610 VIP'].invoice_amount, '-2,500.00');
  assert.equal(deliveryNoFrom('LPP_2610_GT'), null);
  assert.equal(deliveryNoFrom('2610 VIP'), null);
  assert.equal(deliveryNoFrom('7000999'), null, 'the customer number on a payment');
  assert.equal(deliveryNoFrom('0819000101'), '819000101');
});

test('cells holding read-only input boxes read the same as cells holding text', () => {
  const withBoxes = parseStatement(statement({ boxes: true }));
  const plain = parseStatement(statement({ boxes: false }));
  assert.equal(withBoxes.ok, true);
  assert.deepEqual(withBoxes.rows, plain.rows);
  const raw = statement({ boxes: true }).tables.statement.rows[0];
  assert.ok(raw.cells.some((c) => c.input === "48,250.00" && c.text === ""), "the figure came from the box");
  // The Invoice Amount cell also holds a hidden box with the figure unformatted: the
  // figure shown is the one read.
  assert.equal(raw.cells[5].text, '48,250.00');
  assert.equal(raw.cells[5].input, null, 'a hidden box is not what the cell shows');
  assert.equal(raw.cells.length, 9, "only the nine columns the app reads, never Payment Amount");
});

test('never read: the Payment Amount column, and whether a row is ticked', () => {
  const ticked = parseStatement(statement({ checked: [0, 2] }));
  const unticked = parseStatement(statement());
  assert.deepEqual(ticked.rows, unticked.rows, 'a tick changes nothing the app keeps');
  for (const r of ticked.rows) assert.equal('payment_amount' in r, false);
  const json = JSON.stringify(statement({ checked: [0] }));
  assert.doesNotMatch(json, /"checked"/);
});

// ── Whether a row's checkbox is locked ──────────────────────────────────────────
// SAMPLE_ROWS' rows, by index: 0 and 1 bills, 2 the net row (no checkbox), 3 and 4 its
// members, 5 a penalty, 6 an incentive, 7 a payment, 8 a remainder.

test('a locked checkbox reads as locked, one still available as not locked, a row with none as unknown', () => {
  const page = statement({ unlocked: [0, 5, 8] });
  const raw = page.tables.statement.rows;
  assert.deepEqual(raw.map((r) => r.locked), [false, true, null, true, true, false, true, true, false]);
  const s = parseStatement(page);
  assert.equal(s.ok, true, s.reason);
  assert.deepEqual(s.rows.map((r) => [r.document_no, r.kind, r.locked]), [
    ['5190000101', 'document', false], ['5190000102', 'document', true], ['5190000103', 'other', null],
    ['5190000103', 'document', true], ['6190000103', 'document', true], ['1890000201', 'document', false],
    ['1890000202', 'document', true], ['1490000301', 'document', true], ['0590000099', 'document', false],
  ]);
});

test('each way a page can lock a checkbox reads as locked', () => {
  const dom = load(paymentPage({ asOf: '12/01/26', rows: SAMPLE_ROWS, totals: SAMPLE_TOTALS, unlocked: [0, 1, 5, 6, 8] }));
  const { document } = dom.window;
  // The checkboxes in page order: rows 0, 1, 3, 4, 5, 6, 7, 8 (row 2 has none).
  const box = (i) => document.querySelectorAll('input[type="checkbox"]')[i];
  // Made-up markup, set up before reading: the reader itself never changes the page.
  box(1).setAttribute('aria-disabled', 'true'); // row 1: aria-disabled on the box itself
  const wrap = document.createElement('span'); // row 5: a wrapper in the row marked aria-disabled
  wrap.setAttribute('aria-disabled', 'true');
  box(4).parentNode.insertBefore(wrap, box(4));
  wrap.appendChild(box(4));
  box(5).disabled = true; // row 6: the box's disabled property
  const rowsTable = document.querySelector('.tbl_dtl_rpt_paym');
  const fieldset = document.createElement('fieldset'); // every row: a fieldset around them
  rowsTable.parentNode.insertBefore(fieldset, rowsTable);
  fieldset.appendChild(rowsTable);
  const before = readIn(dom).tables.statement.rows.map((r) => r.locked);
  assert.deepEqual(before, [false, true, null, true, true, true, true, true, false]);
  fieldset.disabled = true; // the fieldset disabled: every box in it is locked
  const after = readIn(dom).tables.statement.rows.map((r) => r.locked);
  assert.deepEqual(after, [true, true, null, true, true, true, true, true, true]);
});

test('ticking never changes what is read about a checkbox: only locked is read', () => {
  const ticked = parseStatement(statement({ unlocked: [0, 1], checked: [0, 3] }));
  const unticked = parseStatement(statement({ unlocked: [0, 1] }));
  assert.deepEqual(ticked.rows, unticked.rows);
});

test('a reading with no locked state (an older phone) parses with locked unknown, never a guess', () => {
  const page = statement();
  for (const r of page.tables.statement.rows) delete r.locked;
  const s = parseStatement(page);
  assert.equal(s.ok, true, s.reason);
  assert.ok(s.rows.every((r) => r.locked === null));
});

test('a checkbox locked or unlocked since the last reading in a visit is a change worth saving', () => {
  const a = parseStatement(statement({ unlocked: [0] }));
  const b = parseStatement(statement());
  assert.notEqual(statementSignature(a.rows), statementSignature(b.rows));
});

test('a changed header refuses the reading: no rows, and a reason', () => {
  const headers = ['Doc. Date', 'Document No.', 'Reference No.', 'Assignment No.', 'Due Date',
    'Invoice Amount', 'Amount Paid', 'Offsetting Amount', 'Balance', 'Payment Amount'];
  const s = parseStatement(statement({ headers }));
  assert.equal(s.ok, false);
  assert.equal(s.rows, undefined);
  assert.match(s.reason, /statement table was not found|Open Amount/);
});

test('a page with no statement, no as-of line, or a figure that does not read is refused whole', () => {
  assert.equal(parseStatement(readIn(load(loginPage(), 'https://partnerkonnect.ccbp.com.ph:1007/login.aspx'))).ok, false);
  const noAsOf = statement();
  noAsOf.text = '';
  assert.match(parseStatement(noAsOf).reason, /as of/);
  const bad = SAMPLE_ROWS.map((r, i) => (i === 3 ? { ...r, open_amount: '1.920,00' } : r));
  const s = parseStatement(statement({ rows: bad }));
  assert.equal(s.ok, false);
  assert.match(s.reason, /Line 3 has an amount that does not read/);
  assert.equal(parseStatement({ error: 'TypeError' }).ok, false);
  assert.equal(parseStatement(null).ok, false);
});

test('a "Next" or ">" control elsewhere on the page is not the list\'s pager: the statement still reads', () => {
  const html = paymentPage({ asOf: '12/01/26', rows: SAMPLE_ROWS, totals: SAMPLE_TOTALS })
    .replace('<fieldset class="fld_set_dtl">', '<a href="#">Next</a> <button type="button">&gt;</button> '
      + '<input type="button" value="&gt;&gt;"> <a href="#">&gt;&gt;</a> <fieldset class="fld_set_dtl">');
  const page = readIn(load(html));
  assert.equal(page.next, false);
  const s = parseStatement(page);
  assert.equal(s.ok, true, s.reason);
  assert.equal(s.documentCount, 8);
});

test('a statement that runs to a second page is refused whole, never saved as complete', () => {
  const s = parseStatement(statement({ pages: 2 }));
  assert.equal(s.ok, false);
  assert.equal(s.rows, undefined);
  assert.match(s.reason, /more than one page/);
  assert.equal(parseStatement(statement({ pages: 1 })).ok, true, 'a statement on one page reads');
});

test('the Offsetting Summary with one record', () => {
  const o = parseOffsetting(readIn(load(offsettingPage({ records: SAMPLE_OFFSETS.slice(0, 1) }), OFFSET_URL)));
  assert.equal(o.outcome, 'all');
  assert.equal(o.total_records, 1);
  assert.deepEqual(o.records, [{
    status_date: 'Nov 26 2026 10:15AM', date_adjusted: 'Nov 27 2026 9:02AM', adjustment_no: 'ADJ2600011', status: 'Approved',
    clearing_document_no: '1590000011', ara_remarks: '590000099',
  }]);
  // Its dates read as dates; the time of day is not kept.
  assert.equal(parsePkListDate(o.records[0].status_date), '2026-11-26');
  assert.equal(parsePkListDate(o.records[0].date_adjusted), '2026-11-27');
  assert.equal(parsePkListDate('10/26/26'), '2026-10-26');
  assert.equal(parsePkListDate('Feb 30 2026 10:15AM'), null);
  assert.equal(parsePkListDate('Foo 1 2026'), null);
});

test('an Offsetting Summary that says it shows more records than were read is a failed reading', () => {
  // One page ("Page 1 of 1"), "Total Records: 3", and only one record read.
  const o = parseOffsetting(readIn(load(offsettingPage({ records: SAMPLE_OFFSETS.slice(0, 1), total: 3 }), OFFSET_URL)));
  assert.equal(o.outcome, 'failed');
  assert.deepEqual(o.records, []);
  assert.match(o.failure_reason, /lists 3 records but 1 were read/);
  // Build 50's reader on the real layout: no records under "Total Records: 3".
  const dom = load(offsettingPage({ records: SAMPLE_OFFSETS }), OFFSET_URL);
  const old = readPartnerKonnectPageBuild50(dom.window.document, READER_SPECS);
  assert.equal(old.tables.offsetting.rows.length, 0);
  assert.equal(parseOffsetting(old).outcome, 'failed', 'what build 50 read would now be a failed reading');
  assert.equal(parseOffsetting(readIn(dom)).outcome, 'all');
  // A page that shows more pages but none of its records read is failed too.
  const none = parseOffsetting(readIn(load(offsettingPage({ records: [], total: 23, pages: 3 }), OFFSET_URL)));
  assert.equal(none.outcome, 'failed');
});

test('the Offsetting Summary with several records', () => {
  const o = parseOffsetting(readIn(load(offsettingPage({ records: SAMPLE_OFFSETS }), OFFSET_URL)));
  assert.equal(o.outcome, 'all');
  assert.equal(o.records.length, 3);
  assert.deepEqual(o.records.map((r) => r.status), ['Approved', 'Submitted', 'Cancelled']);
});

test('the Offsetting Summary with a second page: the first is read, the rest noted as not read', () => {
  const records = Array.from({ length: 10 }, (_, i) => ({
    status_date: 'Nov 20 2026  8:30AM', date_adjusted: '', adjustment_no: `ADJ26001${String(i).padStart(2, '0')}`,
    status: 'Approved', clearing_document_no: '', ara_remarks: '',
  }));
  const o = parseOffsetting(readIn(load(offsettingPage({ records, total: 23, pages: 3 }), OFFSET_URL)));
  assert.equal(o.outcome, 'first_page');
  assert.equal(o.records.length, 10, 'the pager is not a record');
  assert.equal(o.total_records, 23);
  // A pressable >> with no "Page of" or "Total Records" line still says there is more.
  const page = readIn(load(offsettingPage({ records, total: 23, pages: 2 }), OFFSET_URL));
  assert.equal(page.next, true);
  page.text = '';
  assert.equal(parseOffsetting(page).outcome, 'first_page');
});

test('an empty Offsetting Summary, and one that is not there', () => {
  const empty = parseOffsetting(readIn(load(offsettingPage({ records: [] }), OFFSET_URL)));
  assert.equal(empty.outcome, 'all');
  assert.equal(empty.records.length, 0);
  const missing = parseOffsetting(readIn(load(loginPage(), OFFSET_URL)));
  assert.equal(missing.outcome, 'failed');
});

test('the reader only reads: the page, its boxes and its events are untouched', () => {
  const dom = load(paymentPage({ asOf: '12/01/26', rows: SAMPLE_ROWS, totals: SAMPLE_TOTALS, checked: [1], unlocked: [0, 1, 5] }));
  const { document } = dom.window;
  const before = document.documentElement.outerHTML;
  const values = [...document.querySelectorAll('input')].map((i) => [i.value, i.checked]);
  const events = [];
  for (const type of ['click', 'change', 'input', 'submit', 'focus', 'blur', 'keydown', 'mousedown']) {
    document.addEventListener(type, () => events.push(type), true);
  }
  const mutations = [];
  const observer = new dom.window.MutationObserver((m) => mutations.push(...m));
  observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });

  const read = readIn(dom);
  readPartnerKonnectPage(document, READER_SPECS);
  assert.deepEqual(read.tables.statement.rows.slice(0, 2).map((r) => r.locked), [false, false],
    'checkboxes were read, locked or not');

  assert.deepEqual(observer.takeRecords().concat(mutations), []);
  observer.disconnect();
  assert.equal(document.documentElement.outerHTML, before);
  assert.deepEqual([...document.querySelectorAll('input')].map((i) => [i.value, i.checked]), values);
  assert.deepEqual(events, []);
});

test('a statement is saved again in a visit only when a document is added, removed or changed', () => {
  const s = parseStatement(statement());
  const same = parseStatement(statement());
  assert.equal(statementSignature(s.rows), statementSignature(same.rows));
  // The other rows (the net) do not decide it, nor the order the rows come in (the real
  // page lists them in a different order from one load to the next).
  assert.equal(statementSignature(s.rows), statementSignature(s.rows.filter((r) => r.kind === 'document')));
  const changed = SAMPLE_ROWS.map((r, i) => (i === 0 ? { ...r, amount_paid: '1,000.00', open_amount: '47,250.00' } : r));
  assert.notEqual(statementSignature(parseStatement(statement({ rows: changed })).rows), statementSignature(s.rows));
  const fewer = SAMPLE_ROWS.slice(1);
  assert.notEqual(statementSignature(parseStatement(statement({ rows: fewer })).rows), statementSignature(s.rows));
  const reordered = [...SAMPLE_ROWS.slice(5), ...SAMPLE_ROWS.slice(0, 5)];
  assert.equal(statementSignature(parseStatement(statement({ rows: reordered })).rows), statementSignature(s.rows));
});

test('the reader still runs in the page after the release build minifies it', async () => {
  const { transformSync } = await import('esbuild');
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/pages/incoming/partnerkonnect/pageReader.js', import.meta.url), 'utf8');
  const { code } = transformSync(src, { loader: 'js', format: 'esm', minify: true, target: 'es2020' });
  const minified = await import(`data:text/javascript,${encodeURIComponent(code)}`);
  const page = JSON.parse(load(paymentPage({ asOf: '12/01/26', rows: SAMPLE_ROWS, totals: SAMPLE_TOTALS }))
    .window.eval(minified.readerScript(READER_SPECS)));
  const s = parseStatement(page);
  assert.equal(s.ok, true, s.reason);
  assert.equal(s.documentCount, 8);
});
