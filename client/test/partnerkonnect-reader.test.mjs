// The PartnerKonnect page reader (pages/incoming/partnerkonnect/pageReader.js) and what
// the app makes of its answer (utils/partnerKonnect.js), on made-up pages built to the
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
    offsetting_amount: '.00', open_amount: '21,780.50',
  });
  const others = s.rows.filter((r) => r.kind === 'other');
  assert.equal(others.length, 2, 'the net row and the totals row');
  assert.equal(others[1].open_amount, '80,725.35');
});

test('a delivery with a separate credit line: both are documents, the net row has no checkbox and is not', () => {
  const s = parseStatement(statement());
  const sameDelivery = s.rows.filter((r) => r.assignment_no === '0819000103');
  assert.equal(sameDelivery.length, 3);
  assert.deepEqual(sameDelivery.map((r) => r.kind), ['document', 'document', 'other']);
  assert.equal(sameDelivery[1].invoice_amount, '-1,920.00');
  assert.equal(parsePkAmount(sameDelivery[1].invoice_amount), '-1920.00');
  assert.equal(sameDelivery[2].open_amount, '20,480.00');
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
  assert.match(s.reason, /Line 4 has an amount that does not read/);
  assert.equal(parseStatement({ error: 'TypeError' }).ok, false);
  assert.equal(parseStatement(null).ok, false);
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
    status_date: '11/26/26', date_adjusted: '11/27/26', adjustment_no: 'ADJ2600011', status: 'Approved',
    clearing_document_no: '1590000011', ara_remarks: '590000099',
  }]);
});

test('the Offsetting Summary with several records', () => {
  const o = parseOffsetting(readIn(load(offsettingPage({ records: SAMPLE_OFFSETS }), OFFSET_URL)));
  assert.equal(o.outcome, 'all');
  assert.equal(o.records.length, 3);
  assert.deepEqual(o.records.map((r) => r.status), ['Approved', 'For Approval', 'Cancelled']);
});

test('the Offsetting Summary with a second page: the first is read, the rest noted as not read', () => {
  const records = Array.from({ length: 10 }, (_, i) => ({
    status_date: '11/20/26', date_adjusted: '', adjustment_no: `ADJ26001${String(i).padStart(2, '0')}`,
    status: 'Approved', clearing_document_no: '', ara_remarks: '',
  }));
  const o = parseOffsetting(readIn(load(offsettingPage({ records, total: 23, pages: 3 }), OFFSET_URL)));
  assert.equal(o.outcome, 'first_page');
  assert.equal(o.records.length, 10, 'the pager row is not a record');
  assert.equal(o.total_records, 23);
  // A pager with no "Total Records" line still says there is more.
  const page = readIn(load(offsettingPage({ records, total: 23, pages: 2 }), OFFSET_URL));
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
  const dom = load(paymentPage({ asOf: '12/01/26', rows: SAMPLE_ROWS, totals: SAMPLE_TOTALS, checked: [1] }));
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

  readIn(dom);
  readPartnerKonnectPage(document, READER_SPECS);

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
  // The other rows (the net and the totals) do not decide it.
  assert.equal(statementSignature(s.rows), statementSignature(s.rows.filter((r) => r.kind === 'document')));
  const changed = SAMPLE_ROWS.map((r, i) => (i === 0 ? { ...r, amount_paid: '1,000.00', open_amount: '47,250.00' } : r));
  assert.notEqual(statementSignature(parseStatement(statement({ rows: changed })).rows), statementSignature(s.rows));
  const fewer = SAMPLE_ROWS.slice(1);
  assert.notEqual(statementSignature(parseStatement(statement({ rows: fewer })).rows), statementSignature(s.rows));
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
