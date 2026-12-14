// GENERATED from client/src/utils/partnerKonnect.js by server/src/lib/arDaily/copyClientReader.js.
// Do not edit: change the client file and run that script. A test fails when they differ.
// PartnerKonnect, as the app reads it: what its pages' tables mean.
//
// The page reader (pages/incoming/partnerkonnect/pageReader.js) runs inside the
// PartnerKonnect page and hands back the tables it found by their header texts, cell by
// cell. This module turns those cells into the rows the app keeps, and refuses a page
// that does not read: a missing table, a changed header, a date or an amount that is not
// in PartnerKonnect's own shape. A reading is all or nothing — never a partial reading
// shown as complete. Each row also carries `locked`: whether its checkbox is greyed out
// (true / false), or null when that was not told (no checkbox).
//
// The values mirror server/src/lib/partnerKonnect.js — keep the two in step.

const MAX_ROWS = 500;

// The Payment page's Statement of Account, in PartnerKonnect's own column names. The
// Payment Amount column is on the page too, but it belongs to the payment entry form
// and is never read.
const STATEMENT_COLUMNS = [
  ['doc_date', 'Doc. Date'],
  ['document_no', 'Document No.'],
  ['reference_no', 'Reference No.'],
  ['assignment_no', 'Assignment No.'],
  ['due_date', 'Due Date'],
  ['invoice_amount', 'Invoice Amount'],
  ['amount_paid', 'Amount Paid'],
  ['offsetting_amount', 'Offsetting Amount'],
  ['open_amount', 'Open Amount'],
];

const OFFSETTING_COLUMNS = [
  ['status_date', 'Status Date'],
  ['date_adjusted', 'Date Adjusted'],
  ['adjustment_no', 'Adjustment No'],
  ['status', 'Status'],
  ['clearing_document_no', 'Clearing Document No.'],
  ['ara_remarks', 'ARA Remarks'],
];

/** What the page reader looks for, by header text: passed into the page as-is. */
const READER_SPECS = {
  statement: STATEMENT_COLUMNS.map(([, h]) => h),
  offsetting: OFFSETTING_COLUMNS.map(([, h]) => h),
};

/** A header's comparison form: letters and digits only, lower-case. "Doc. Date" → "docdate". */
const headerKey = (text) => String(text ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

const NUMBER_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,39}$/;
const DATE_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/;
const AMOUNT_RE = /^-?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d{1,2})?$/;

/** mm/dd/yy or mm/dd/yyyy → 'YYYY-MM-DD', or null when it is not a real date. */
function parsePkDate(text) {
  const m = DATE_RE.exec(String(text ?? '').trim());
  if (!m) return null;
  const month = Number(m[1]);
  const day = Number(m[2]);
  const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || year < 2000 || year > 2099) return null;
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const LONG_DATE_RE = /^([A-Za-z]{3})\s+(\d{1,2})\s+(\d{4})(?:\s+(\d{1,2}):(\d{2})\s*([AaPp][Mm]))?$/;

/**
 * A date on the Offsetting Summary: mm/dd/yy, or the form its list shows,
 * "Oct 14 2026 3:47PM" (the time is not kept) → 'YYYY-MM-DD', or null.
 */
function parsePkListDate(text) {
  const t = String(text ?? '').trim();
  const m = LONG_DATE_RE.exec(t);
  if (!m) return parsePkDate(t);
  const month = MONTHS.indexOf(m[1].toLowerCase()) + 1;
  if (month < 1) return null;
  if (m[4] !== undefined && (Number(m[4]) < 1 || Number(m[4]) > 12)) return null;
  return parsePkDate(`${month}/${m[2]}/${m[3]}`);
}

/** "12,345.67" · "-1,234.56" · ".00" → an exact decimal string ("12345.67"), or null. */
function parsePkAmount(text) {
  const t = String(text ?? '').trim();
  if (!t || !/\d/.test(t) || !AMOUNT_RE.test(t)) return null;
  const negative = t.startsWith('-');
  const [whole, frac = ''] = t.replace(/^-/, '').replace(/,/g, '').split('.');
  const digits = (whole || '0').replace(/^0+(?=\d)/, '');
  if (digits.length > 10) return null;
  const value = `${digits}.${frac.padEnd(2, '0')}`;
  return negative && value !== '0.00' ? `-${value}` : value;
}

/** An SIV's line carries the paper's Delivery No. with a leading zero: 0812345678. */
function deliveryNoFrom(assignmentNo) {
  const t = String(assignmentNo ?? '').trim();
  return /^0\d{9}$/.test(t) ? t.slice(1) : null;
}

/**
 * The other way round: the Assignment No. the AR files an SIV's line under, by the same
 * rule. A Delivery No. that rule would not read back is shown as it is.
 */
function assignmentNoFor(deliveryNo) {
  const d = String(deliveryNo ?? '').trim();
  return deliveryNoFrom(`0${d}`) === d ? `0${d}` : d;
}

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

// A cell's figure: the value of the read-only box inside it when it holds one, its
// visible text otherwise.
const cellValue = (cell) => clean(cell && cell.input !== null && cell.input !== undefined ? cell.input : cell?.text);

// The page reader hands back only the asked-for columns, in the order asked for; check
// it found each of them by its own header text before trusting the positions.
function columnIndex(table, columns) {
  const keys = (table.headers || []).map(headerKey);
  const index = {};
  for (let i = 0; i < columns.length; i += 1) {
    const [field, header] = columns[i];
    if (keys[i] !== headerKey(header)) return { missing: header };
    index[field] = i;
  }
  return { index };
}

const fail = (reason) => ({ ok: false, reason });

// A list's pager row: links to its other pages, and no line of its own.
const PAGER_LINK_RE = /^(\d+|\.\.\.|>|>>|next|last)$/i;
const isPagerRow = (raw) => (raw?.links || []).some((l) => PAGER_LINK_RE.test(clean(l)));

const TOTAL_RE = /Total\s+Records\s*:?\s*(\d+)/i;
const PAGES_RE = /\bPage\s+(?:\d+\s+)?of\s+(\d+)/i;

// "Page 1 of 3" (its page box holds the 1, so the page's text says "Page of 3").
const pageCount = (page) => {
  const m = PAGES_RE.exec(String(page.text || ''));
  return m ? Number(m[1]) : null;
};
const totalRecords = (page) => {
  const m = TOTAL_RE.exec(String(page.text || ''));
  return m ? Number(m[1]) : null;
};

const AS_OF_RE = /Statement\s+of\s+Account\s+as\s+of\s*:?\s*(\d{1,2}\/\d{1,2}\/\d{2,4})/i;

/**
 * The Statement of Account, from what the page reader returned for the Payment page.
 *
 * @returns {{ ok: true, asOf: string, rows: object[], documentCount: number, totalRecords: number|null }
 *          | { ok: false, reason: string }}
 */
function parseStatement(page) {
  if (!page || typeof page !== 'object') return fail('The page could not be read');
  if (page.error) return fail(`The page could not be read (${clean(page.error).slice(0, 80)})`);
  const table = page.tables?.statement;
  if (!table) return fail('The statement table was not found');
  const { index, missing } = columnIndex(table, STATEMENT_COLUMNS);
  if (missing) return fail(`The statement has no "${missing}" column`);
  const asOfMatch = AS_OF_RE.exec(String(page.text || ''));
  if (!asOfMatch || !parsePkDate(asOfMatch[1])) return fail('The "Statement of Account as of" date was not found');
  if (!Array.isArray(table.rows)) return fail('The statement table has no rows');
  if (table.rows.length > MAX_ROWS || table.more) return fail(`The statement has more than ${MAX_ROWS} rows`);
  // The app never turns a page: a statement on more than one page is not read whole.
  const pages = pageCount(page);
  if (page.next === true || (pages !== null && pages > 1)) return fail('The statement has more than one page');

  const rows = [];
  for (const raw of table.rows) {
    const cells = Array.isArray(raw?.cells) ? raw.cells : [];
    const row = { kind: raw?.checkbox ? 'document' : 'other' };
    if (row.kind === 'other' && isPagerRow(raw)) return fail('The statement has more than one page');
    for (const [field] of STATEMENT_COLUMNS) row[field] = cellValue(cells[index[field]]);
    const empty = STATEMENT_COLUMNS.every(([f]) => row[f] === '');
    if (empty) continue;
    if (row.kind === 'document') {
      const n = rows.filter((r) => r.kind === 'document').length + 1;
      if (!NUMBER_RE.test(row.document_no)) return fail(`Line ${n} has no Document No.`);
      for (const f of ['doc_date', 'due_date']) {
        if (row[f] !== '' && !parsePkDate(row[f])) return fail(`Line ${n} has a date that does not read: "${row[f].slice(0, 20)}"`);
      }
      for (const f of ['invoice_amount', 'amount_paid', 'offsetting_amount', 'open_amount']) {
        if (row[f] !== '' && parsePkAmount(row[f]) === null) {
          return fail(`Line ${n} has an amount that does not read: "${row[f].slice(0, 20)}"`);
        }
      }
    }
    for (const f of Object.keys(row)) if (row[f].length > 100) row[f] = row[f].slice(0, 100);
    // Whether the row's checkbox is locked (paid, or ticked for a payment on its way):
    // true or false only when the reader saw a checkbox and said which; null otherwise.
    row.locked = row.kind === 'document' && typeof raw.locked === 'boolean' ? raw.locked : null;
    rows.push(row);
  }
  const documentCount = rows.filter((r) => r.kind === 'document').length;
  // PartnerKonnect counts the statement's rows under it ("Total Records: 53").
  const total = totalRecords(page);
  // A statement with no document lines did not read, unless the page itself says it is
  // empty: no rows under the headers, and "Total Records: 0".
  if (documentCount === 0 && !(table.rows.length === 0 && total === 0)) {
    return fail('No document lines were found on the statement');
  }
  // Fewer read than it counts is a partial reading, never shown as complete.
  if (total !== null && total !== rows.length) {
    return fail(`The statement lists ${total} rows but ${rows.length} were read`);
  }
  return {
    ok: true,
    asOf: asOfMatch[1],
    rows,
    documentCount,
    totalRecords: total,
  };
}

/**
 * The Offsetting Summary's list as shown by default (its first page). The app never
 * presses its pager: when the list goes on to another page, the reading notes that the
 * rest were not read. On a single page, fewer read than its "Total Records" is a failed
 * reading.
 *
 * @returns {{ outcome: 'all'|'first_page'|'failed', records: object[],
 *             total_records: number|null, failure_reason?: string }}
 */
function parseOffsetting(page) {
  const failed = (reason) => ({ outcome: 'failed', records: [], total_records: null, failure_reason: reason });
  if (!page || typeof page !== 'object') return failed('The Offsetting Summary could not be read');
  if (page.error) return failed('The Offsetting Summary could not be read');
  const total = totalRecords(page);
  const table = page.tables?.offsetting;
  if (!table) {
    // An empty list may be drawn with no table at all.
    if (total === 0) return { outcome: 'all', records: [], total_records: 0 };
    return failed('The Offsetting Summary table was not found');
  }
  const { index, missing } = columnIndex(table, OFFSETTING_COLUMNS);
  if (missing) return failed(`The Offsetting Summary has no "${missing}" column`);
  const records = [];
  let pager = false;
  for (const raw of (Array.isArray(table.rows) ? table.rows : []).slice(0, MAX_ROWS)) {
    const cells = Array.isArray(raw?.cells) ? raw.cells : [];
    const rec = {};
    for (const [field] of OFFSETTING_COLUMNS) rec[field] = cellValue(cells[index[field]]);
    if (NUMBER_RE.test(rec.adjustment_no) && parsePkListDate(rec.status_date)) {
      if (rec.date_adjusted !== '' && !parsePkListDate(rec.date_adjusted)) {
        return failed(`Record ${rec.adjustment_no} has a date that does not read`);
      }
      rec.ara_remarks = rec.ara_remarks.slice(0, 300);
      for (const f of ['status', 'clearing_document_no']) rec[f] = rec[f].slice(0, 100);
      records.push(rec);
    } else if (isPagerRow(raw)) {
      pager = true;
    }
  }
  const pages = pageCount(page);
  const morePages = pager || page.next === true || (pages !== null && pages > 1);
  if (morePages) {
    // The first page only: the app never turns the page. It still has to have read
    // what that page shows.
    if (!records.length && total !== 0) return failed('No records were read off the Offsetting Summary');
    return { outcome: 'first_page', records, total_records: total };
  }
  // One page: everything PartnerKonnect counts is on it. Fewer read is a failed reading.
  if (total !== null && records.length !== total) {
    return failed(`The Offsetting Summary lists ${total} records but ${records.length} were read`);
  }
  return { outcome: 'all', records, total_records: total };
}

/**
 * The part of a reading that decides whether it is saved again in the same visit: the
 * documents, by their Document No., in the nine columns PartnerKonnect bills by, and
 * whether each one's checkbox is locked (a bill ticked and paid in the visit is a change).
 */
function statementSignature(rows) {
  return JSON.stringify((rows || [])
    .filter((r) => r.kind === 'document')
    .map((r) => [...STATEMENT_COLUMNS.map(([f]) => r[f] ?? ''), r.locked ?? null])
    .sort((a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)));
}

module.exports = { MAX_ROWS, STATEMENT_COLUMNS, OFFSETTING_COLUMNS, READER_SPECS, headerKey, parsePkDate, parsePkListDate, parsePkAmount, deliveryNoFrom, assignmentNoFor, parseStatement, parseOffsetting, statementSignature };
