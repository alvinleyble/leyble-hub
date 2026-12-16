// What PartnerKonnect showed, as the phone read it off the page (migration 056).
//
// Everything here came from a web page the app does not control, so every value is
// checked before it is stored: dates as PartnerKonnect shows them (mm/dd/yy or
// mm/dd/yyyy on the statement; the Offsetting Summary's list also shows
// "Oct 14 2026 3:47PM"), amounts as it shows them (12,345.67 · -1,234.56 · .00), lengths, and a
// cap on rows. Only the fields named below are kept; anything else in a row (a Payment
// Amount, whether its checkbox is ticked) is dropped, never stored.
//
// One thing about a row's checkbox IS kept (migration 067): whether it is LOCKED, greyed
// out on the AR so the row can no longer be ticked for a payment — the AR locks a bill
// that is paid, or one ticked for a payment still on its way. It is `locked` on a
// document row: true or false as the page reader saw it, null when it was not told (an
// older phone, a row with no checkbox). Never guessed, never a reason to refuse a reading.
// Whether a box is ticked is never sent and never kept.
//
// The client's mirror is client/src/utils/partnerKonnect.js — keep the two in step.

const MAX_ROWS = 500;
const MAX_TEXT = 100;
const MAX_REMARKS = 300;
const MAX_REASON = 300;

const STATEMENT_TEXT_FIELDS = ['doc_date', 'document_no', 'reference_no', 'assignment_no', 'due_date',
  'invoice_amount', 'amount_paid', 'offsetting_amount', 'open_amount'];
const STATEMENT_DATE_FIELDS = ['doc_date', 'due_date'];
const STATEMENT_AMOUNT_FIELDS = ['invoice_amount', 'amount_paid', 'offsetting_amount', 'open_amount'];
const OFFSETTING_FIELDS = ['status_date', 'date_adjusted', 'adjustment_no', 'status', 'clearing_document_no', 'ara_remarks'];

// A document or adjustment number: letters, digits and a few separators.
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
  if (digits.length > 10) return null; // NUMERIC(12,2)
  const cents = frac.padEnd(2, '0');
  const value = `${digits}.${cents}`;
  return negative && value !== '0.00' ? `-${value}` : value;
}

/** An SIV's line carries the paper's Delivery No. with a leading zero: 0812345678. */
function deliveryNoFrom(assignmentNo) {
  const t = String(assignmentNo ?? '').trim();
  return /^0\d{9}$/.test(t) ? t.slice(1) : null;
}

function refuse(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

function cleanText(value, max, label) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' && typeof value !== 'number') throw refuse(`${label} must be text`);
  // Collapse whitespace and drop control characters: this is a cell's visible text.
  // eslint-disable-next-line no-control-regex
  const t = String(value).replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (t.length > max) throw refuse(`${label} is too long`);
  return t;
}

function checkDate(text, label) {
  if (text !== '' && !parsePkDate(text)) throw refuse(`${label} is not a date (mm/dd/yy): "${text}"`);
}

function checkListDate(text, label) {
  if (text !== '' && !parsePkListDate(text)) throw refuse(`${label} is not a date: "${text}"`);
}

function checkAmount(text, label) {
  if (text !== '' && parsePkAmount(text) === null) throw refuse(`${label} is not an amount: "${text}"`);
}

function checkNumber(text, label, { required = false } = {}) {
  if (text === '' && !required) return;
  if (!NUMBER_RE.test(text)) throw refuse(`${label} is not a document number: "${text}"`);
}

function statementRow(raw, i) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw refuse(`Row ${i + 1} is not a row`);
  const kind = raw.kind === 'document' ? 'document' : raw.kind === 'other' ? 'other' : null;
  if (!kind) throw refuse(`Row ${i + 1} has no kind`);
  const row = { kind };
  for (const f of STATEMENT_TEXT_FIELDS) row[f] = cleanText(raw[f], MAX_TEXT, `Row ${i + 1} ${f}`);
  row.locked = kind === 'document' && typeof raw.locked === 'boolean' ? raw.locked : null;
  // A document row is a line PartnerKonnect bills: its figures must read. Other rows
  // (a delivery's net, the totals) are kept as shown, for looking at.
  if (kind === 'document') {
    checkNumber(row.document_no, `Row ${i + 1} Document No.`, { required: true });
    for (const f of STATEMENT_DATE_FIELDS) checkDate(row[f], `Row ${i + 1} ${f}`);
    for (const f of STATEMENT_AMOUNT_FIELDS) checkAmount(row[f], `Row ${i + 1} ${f}`);
  }
  return row;
}

function offsettingRow(raw, i) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw refuse(`Offsetting record ${i + 1} is not a row`);
  const row = {};
  for (const f of OFFSETTING_FIELDS) {
    row[f] = cleanText(raw[f], f === 'ara_remarks' ? MAX_REMARKS : MAX_TEXT, `Offsetting record ${i + 1} ${f}`);
  }
  checkNumber(row.adjustment_no, `Offsetting record ${i + 1} Adjustment No`, { required: true });
  checkListDate(row.status_date, `Offsetting record ${i + 1} Status Date`);
  checkListDate(row.date_adjusted, `Offsetting record ${i + 1} Date Adjusted`);
  return row;
}

function readAt(value) {
  if (typeof value !== 'string' || value.length > 40) throw refuse('read_at must be a time');
  const t = Date.parse(value);
  if (Number.isNaN(t)) throw refuse('read_at must be a time');
  const year = new Date(t).getUTCFullYear();
  if (year < 2020 || year > 2099) throw refuse('read_at is out of range');
  return new Date(t).toISOString();
}

// A list's own count of its rows ("Total Records: N"), or null when not given.
function recordCount(value, label) {
  if (value === undefined || value === null) return null;
  if (!Number.isInteger(value) || value < 0 || value > 1_000_000) throw refuse(`${label} must be a whole number`);
  return value;
}

const OFFSETTING_OUTCOMES = new Set(['all', 'first_page', 'not_read', 'failed']);

function offsettingPart(raw) {
  if (raw === undefined || raw === null) {
    return { outcome: 'not_read', failure_reason: null, total_records: null, records: [] };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) throw refuse('offsetting must be an object');
  const outcome = raw.outcome;
  if (!OFFSETTING_OUTCOMES.has(outcome)) throw refuse('offsetting.outcome is not one of all, first_page, not_read, failed');
  const records = raw.records === undefined ? [] : raw.records;
  if (!Array.isArray(records)) throw refuse('offsetting.records must be a list');
  if (records.length > MAX_ROWS) throw refuse(`More than ${MAX_ROWS} offsetting records`);
  const total = recordCount(raw.total_records, 'offsetting.total_records');
  const failure = outcome === 'failed'
    ? cleanText(raw.failure_reason, MAX_REASON, 'offsetting.failure_reason') || 'Could not read the Offsetting Summary'
    : null;
  if ((outcome === 'failed' || outcome === 'not_read') && records.length) {
    throw refuse('An Offsetting Summary that was not read carries no records');
  }
  return { outcome, failure_reason: failure, total_records: total, records: records.map(offsettingRow) };
}

/**
 * The body of POST /partnerkonnect/readings, checked and reduced to what is stored.
 * Throws an Error with status 400 naming the first thing wrong.
 */
function validateReading(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw refuse('A reading is required');
  const out = {
    read_at: readAt(body.read_at),
    device_key: cleanText(body.device_key, MAX_TEXT, 'device_key') || null,
  };
  if (body.outcome === 'failed') {
    out.outcome = 'failed';
    out.failure_reason = cleanText(body.failure_reason, MAX_REASON, 'failure_reason') || "Couldn't read the statement";
    if (Array.isArray(body.rows) && body.rows.length) throw refuse('A failed reading carries no rows');
    out.statement_as_of = null;
    out.rows = [];
  } else if (body.outcome === 'read') {
    out.outcome = 'read';
    out.failure_reason = null;
    const asOf = parsePkDate(cleanText(body.statement_as_of, 20, 'statement_as_of'));
    if (!asOf) throw refuse('statement_as_of is not a date (mm/dd/yy)');
    out.statement_as_of = asOf;
    if (!Array.isArray(body.rows)) throw refuse('rows must be a list');
    if (body.rows.length > MAX_ROWS) throw refuse(`More than ${MAX_ROWS} rows`);
    out.rows = body.rows.map(statementRow);
    const total = recordCount(body.total_records, 'total_records');
    // A statement with no document lines did not read, whatever the phone called it
    // (build 50 saved such readings as read): kept as a failed reading, no documents.
    // Only a statement the page itself counted empty — no rows, "Total Records: 0" —
    // is a reading with no lines.
    if (!out.rows.some((r) => r.kind === 'document') && !(out.rows.length === 0 && total === 0)) {
      out.outcome = 'failed';
      out.failure_reason = 'No document lines were found on the statement';
      out.statement_as_of = null;
      out.rows = [];
    }
  } else {
    throw refuse('outcome must be read or failed');
  }
  out.offsetting = offsettingPart(body.offsetting);
  return out;
}

/** The documents a reading's rows show, one per Document No. (the last row wins). */
function documentsFrom(rows) {
  const byNo = new Map();
  for (const r of rows) {
    if (r.kind !== 'document') continue;
    byNo.set(r.document_no, {
      document_no: r.document_no,
      doc_date: parsePkDate(r.doc_date),
      reference_no: r.reference_no || null,
      assignment_no: r.assignment_no || null,
      delivery_no: deliveryNoFrom(r.assignment_no),
      due_date: parsePkDate(r.due_date),
      invoice_amount: parsePkAmount(r.invoice_amount),
      amount_paid: parsePkAmount(r.amount_paid),
      offsetting_amount: parsePkAmount(r.offsetting_amount),
      open_amount: parsePkAmount(r.open_amount),
      checkbox_locked: r.locked === true || r.locked === false ? r.locked : null,
    });
  }
  return [...byNo.values()];
}

/** The offsetting records, one per Adjustment No. (the last row wins). */
function offsettingRecordsFrom(rows) {
  const byNo = new Map();
  for (const r of rows) {
    byNo.set(r.adjustment_no, {
      adjustment_no: r.adjustment_no,
      status_date: parsePkListDate(r.status_date),
      date_adjusted: parsePkListDate(r.date_adjusted),
      status: r.status || null,
      clearing_document_no: r.clearing_document_no || null,
      ara_remarks: r.ara_remarks || null,
    });
  }
  return [...byNo.values()];
}

module.exports = {
  MAX_ROWS,
  parsePkDate,
  parsePkListDate,
  parsePkAmount,
  deliveryNoFrom,
  validateReading,
  documentsFrom,
  offsettingRecordsFrom,
};
