// PartnerKonnect readings (migration 056, routes/partnerkonnect.js, lib/partnerKonnect.js):
// what the phone read off Coca-Cola's portal, kept per reading, per Document No. and per
// Adjustment No. Every customer, document number, delivery number and amount here is
// invented.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://localhost/leyble_hub';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-32-chars-minimum!!';

const db = require('../src/db');
const routes = require('../src/routes/partnerkonnect');
const { errorHandler } = require('../src/middleware/errorHandler');
const {
  parsePkDate, parsePkListDate, parsePkAmount, deliveryNoFrom, validateReading,
} = require('../src/lib/partnerKonnect');

const MIGRATION = fs.readFileSync(path.join(__dirname, '../db/migrations/056_partnerkonnect_readings.sql'), 'utf8');

describe('PartnerKonnect values as the page shows them', () => {
  it('reads mm/dd/yy and mm/dd/yyyy dates, and refuses anything else', () => {
    assert.equal(parsePkDate('11/30/26'), '2026-11-30');
    assert.equal(parsePkDate('1/5/2026'), '2026-01-05');
    assert.equal(parsePkDate('02/30/26'), null, 'no 30 February');
    assert.equal(parsePkDate('13/01/26'), null);
    assert.equal(parsePkDate('2026-11-30'), null);
    assert.equal(parsePkDate('11/30'), null);
    assert.equal(parsePkDate(''), null);
  });

  it('reads the Offsetting Summary\'s own date form, "Oct 14 2026 3:47PM", as a date', () => {
    assert.equal(parsePkListDate('Oct 14 2026 3:47PM'), '2026-10-14');
    assert.equal(parsePkListDate('Nov 27 2026  9:02AM'), '2026-11-27');
    assert.equal(parsePkListDate('Jan 5 2027'), '2027-01-05');
    assert.equal(parsePkListDate('10/30/26'), '2026-10-30', 'and mm/dd/yy as before');
    assert.equal(parsePkListDate('Feb 30 2026 10:00AM'), null);
    assert.equal(parsePkListDate('Oct 14 2026 13:47PM'), null);
    assert.equal(parsePkListDate('Foo 11 2026'), null);
    assert.equal(parsePkListDate(''), null);
  });

  it('reads 12,345.67 · -1,234.56 · .00 as exact decimals, and refuses anything else', () => {
    assert.equal(parsePkAmount('12,345.67'), '12345.67');
    assert.equal(parsePkAmount('-1,234.56'), '-1234.56');
    assert.equal(parsePkAmount('.00'), '0.00');
    assert.equal(parsePkAmount('-.00'), '0.00');
    assert.equal(parsePkAmount('980'), '980.00');
    assert.equal(parsePkAmount('1,234,567.5'), '1234567.50');
    assert.equal(parsePkAmount('1,23.00'), null);
    assert.equal(parsePkAmount('12.345'), null);
    assert.equal(parsePkAmount('₱12.00'), null);
    assert.equal(parsePkAmount('-'), null);
    assert.equal(parsePkAmount('99,999,999,999.00'), null, 'beyond NUMERIC(12,2)');
  });

  it('takes the Delivery No. from an Assignment No. only when it is one', () => {
    assert.equal(deliveryNoFrom('0812345678'), '812345678');
    assert.equal(deliveryNoFrom('LPP_2611_GT'), null);
    assert.equal(deliveryNoFrom('2611 VIP'), null);
    assert.equal(deliveryNoFrom('7000123'), null, 'a customer number');
    assert.equal(deliveryNoFrom('812345678'), null, 'no leading zero');
  });

  it('keeps only the fields it names: a Payment Amount or whether a box is ticked is dropped', () => {
    const out = validateReading({
      read_at: '2026-12-01T06:41:00Z', outcome: 'read', statement_as_of: '12/01/26',
      rows: [{ kind: 'document', document_no: '5100000001', doc_date: '11/20/26', invoice_amount: '1,000.00',
               payment_amount: '1,000.00', checked: true, locked: false }],
    });
    assert.deepEqual(Object.keys(out.rows[0]).sort(), ['amount_paid', 'assignment_no', 'doc_date', 'document_no',
      'due_date', 'invoice_amount', 'kind', 'locked', 'offsetting_amount', 'open_amount', 'reference_no']);
    assert.equal(out.rows[0].locked, false);
  });

  it('keeps whether a document\'s checkbox is locked: true or false as read, null when not told', () => {
    const row = (over) => ({ kind: 'document', document_no: '5100000001', doc_date: '11/20/26', ...over });
    const lockedOf = (rows) => validateReading({
      read_at: '2026-12-01T06:41:00Z', outcome: 'read', statement_as_of: '12/01/26', rows,
    }).rows.map((r) => r.locked);
    assert.deepEqual(lockedOf([row({ locked: true }), row({ locked: false }), row({})]), [true, false, null],
      'an older phone sends no `locked`: unknown, never a guess');
    assert.deepEqual(lockedOf([row({ locked: 'yes' }), row({ locked: 1 }), row({ locked: null })]), [null, null, null],
      'anything but true or false is not known — and never a reason to refuse the reading');
    assert.deepEqual(lockedOf([row({}), { kind: 'other', open_amount: '1.00', locked: true }]), [null, null],
      'a row that is not a document has no checkbox');
  });
});

describe('PartnerKonnect readings — routes', () => {
  let server;
  let baseUrl;
  let token;
  let userId;
  const readingIds = [];
  const stamp = String(Date.now() % 1_000_000).padStart(6, '0');
  const docNo = (n) => `59${stamp}${n}`;
  const adjNo = (n) => `ADJ${stamp}${n}`;
  let seq = 0;
  const key = () => `pk-test-${stamp}-${++seq}`;

  before(async () => {
    const { rows: [u] } = await db.query(
      `SELECT id, email, full_name, role FROM users WHERE email = 'alvin@leyblestore.com' LIMIT 1`
    );
    userId = u.id;
    token = jwt.sign({ id: u.id, email: u.email, role: u.role, full_name: u.full_name }, process.env.JWT_SECRET);
    const app = express();
    app.use(express.json({ limit: '10mb' }));
    app.use(cookieParser());
    app.use('/api/v1/partnerkonnect', routes);
    app.use(errorHandler);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    baseUrl = `http://localhost:${server.address().port}/api/v1/partnerkonnect`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await db.query(
      `DELETE FROM partnerkonnect_documents
        WHERE first_seen_reading_id = ANY($1::int[]) OR last_seen_reading_id = ANY($1::int[])`, [readingIds]
    );
    await db.query(
      `DELETE FROM partnerkonnect_offsetting_records
        WHERE first_seen_reading_id = ANY($1::int[]) OR last_seen_reading_id = ANY($1::int[])`, [readingIds]
    );
    await db.query('DELETE FROM partnerkonnect_readings WHERE id = ANY($1::int[])', [readingIds]);
  });

  const call = (p, options = {}) => fetch(`${baseUrl}${p}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(options.headers || {}) },
  });
  const save = async (body, expect = 201) => {
    const res = await call('/readings', { method: 'POST', body: JSON.stringify(body) });
    const out = await res.json();
    assert.equal(res.status, expect, JSON.stringify(out));
    if (out.reading?.id && !readingIds.includes(out.reading.id)) readingIds.push(out.reading.id);
    return out;
  };

  const doc = (n, over = {}) => ({
    kind: 'document', doc_date: '11/20/26', document_no: docNo(n), reference_no: `9${stamp}${n}`,
    assignment_no: `0812${stamp}`.slice(0, 10), due_date: '12/20/26', invoice_amount: '12,345.67',
    amount_paid: '.00', offsetting_amount: '.00', open_amount: '12,345.67', ...over,
  });
  const reading = (over = {}) => ({
    request_key: key(), read_at: '2026-12-01T06:41:00.000Z', device_key: 'test-device', outcome: 'read',
    statement_as_of: '12/01/26', rows: [doc(1)], ...over,
  });

  it('saves a reading: who, when, the rows as read, counts, and each document', async () => {
    const body = reading({
      rows: [
        doc(1),
        doc(2, { assignment_no: 'LPP_2611_GT', invoice_amount: '150.00', open_amount: '150.00' }),
        doc(3, { assignment_no: '2611 VIP', invoice_amount: '-1,234.56', open_amount: '-1,234.56' }),
        { kind: 'other', invoice_amount: '11,261.11', open_amount: '11,261.11' },
      ],
      offsetting: {
        outcome: 'all', total_records: 1,
        records: [{ status_date: '11/25/26', date_adjusted: '11/26/26', adjustment_no: adjNo(1), status: 'Approved',
                    clearing_document_no: `15${stamp}01`, ara_remarks: `${docNo(9).slice(1)}` }],
      },
    });
    const { reading: r } = await save(body);
    assert.equal(r.read_by, userId);
    assert.equal(r.outcome, 'read');
    assert.equal(r.statement_as_of, '2026-12-01');
    assert.equal(r.line_count, 4);
    assert.equal(r.document_count, 3);
    assert.equal(r.offsetting_outcome, 'all');
    assert.equal(r.offsetting_record_count, 1);
    assert.equal(r.offsetting_total_records, 1);
    assert.equal(r.device_key, 'test-device');

    const { rows } = await db.query(
      `SELECT document_no, delivery_no, assignment_no, invoice_amount, amount_paid, open_amount,
              to_char(doc_date, 'YYYY-MM-DD') AS doc_date, first_seen_reading_id, last_seen_reading_id
         FROM partnerkonnect_documents WHERE document_no = ANY($1) ORDER BY document_no`,
      [[docNo(1), docNo(2), docNo(3)]]
    );
    assert.equal(rows.length, 3);
    assert.equal(rows[0].delivery_no, `812${stamp}`.slice(0, 9));
    assert.equal(rows[0].invoice_amount, '12345.67');
    assert.equal(rows[0].amount_paid, '0.00');
    assert.equal(rows[0].doc_date, '2026-11-20');
    assert.equal(rows[1].delivery_no, null, 'a penalty has no Delivery No.');
    assert.equal(rows[2].invoice_amount, '-1234.56');
    for (const d of rows) {
      assert.equal(d.first_seen_reading_id, r.id);
      assert.equal(d.last_seen_reading_id, r.id);
    }
    const { rows: [stored] } = await db.query('SELECT rows FROM partnerkonnect_readings WHERE id = $1', [r.id]);
    assert.equal(stored.rows.length, 4);
    assert.equal(stored.rows[0].invoice_amount, '12,345.67', 'the rows are kept as shown');
  });

  it('a document seen again takes the new values and last seen, and keeps its first seen', async () => {
    const first = (await save(reading({ read_at: '2026-12-02T01:00:00Z', rows: [doc(4)] }))).reading;
    const second = (await save(reading({
      read_at: '2026-12-03T01:00:00Z',
      rows: [doc(4, { amount_paid: '2,345.67', open_amount: '10,000.00' })],
    }))).reading;
    const read = async () => (await db.query(
      `SELECT amount_paid, open_amount, first_seen_reading_id, first_seen_at, last_seen_reading_id, last_seen_at
         FROM partnerkonnect_documents WHERE document_no = $1`, [docNo(4)]
    )).rows[0];
    let d = await read();
    assert.equal(d.first_seen_reading_id, first.id);
    assert.equal(d.first_seen_at.toISOString(), '2026-12-02T01:00:00.000Z');
    assert.equal(d.last_seen_reading_id, second.id);
    assert.equal(d.last_seen_at.toISOString(), '2026-12-03T01:00:00.000Z');
    assert.equal(d.open_amount, '10000.00');

    // A reading kept on a phone with no connection, sent after the newer one: it can
    // only move the first sighting earlier; the newer values stay.
    const older = (await save(reading({
      read_at: '2026-12-01T23:00:00Z',
      rows: [doc(4, { amount_paid: '.00', open_amount: '99.00' })],
    }))).reading;
    d = await read();
    assert.equal(d.first_seen_reading_id, older.id);
    assert.equal(d.first_seen_at.toISOString(), '2026-12-01T23:00:00.000Z');
    assert.equal(d.last_seen_reading_id, second.id);
    assert.equal(d.open_amount, '10000.00');
  });

  it('keeps each document\'s locked checkbox as of the reading that last saw it (migration 067)', async () => {
    const lockedOf = async (n) => (await db.query(
      'SELECT checkbox_locked FROM partnerkonnect_documents WHERE document_no = $1', [docNo(n)]
    )).rows[0].checkbox_locked;
    const first = (await save(reading({ read_at: '2026-12-02T03:00:00Z',
      rows: [doc(81, { locked: false }), doc(82, { locked: true }), doc(83)] }))).reading;
    assert.equal(await lockedOf(81), false);
    assert.equal(await lockedOf(82), true);
    assert.equal(await lockedOf(83), null, 'not told: unknown');
    const { rows: [stored] } = await db.query('SELECT rows FROM partnerkonnect_readings WHERE id = $1', [first.id]);
    assert.deepEqual(stored.rows.map((r) => r.locked), [false, true, null], 'and in the reading\'s own rows');

    // Ticked for a payment since: the newer reading's state replaces it.
    await save(reading({ read_at: '2026-12-03T03:00:00Z', rows: [doc(81, { locked: true, open_amount: '.00' })] }));
    assert.equal(await lockedOf(81), true);
    // An older reading sent late never puts the older state back.
    await save(reading({ read_at: '2026-12-02T04:00:00Z', rows: [doc(81, { locked: false })] }));
    assert.equal(await lockedOf(81), true);
    // A newer reading from a phone that does not read it: unknown again, as of that reading.
    await save(reading({ read_at: '2026-12-04T03:00:00Z', rows: [doc(82)] }));
    assert.equal(await lockedOf(82), null);
  });

  it('keeps offsetting records once per Adjustment No., with first and last seen', async () => {
    const rec = (over = {}) => ({ status_date: '11/25/26', date_adjusted: '', adjustment_no: adjNo(2),
      status: 'For Approval', clearing_document_no: '', ara_remarks: '', ...over });
    const a = (await save(reading({ read_at: '2026-12-04T01:00:00Z',
      offsetting: { outcome: 'first_page', total_records: 23, records: [rec()] } }))).reading;
    assert.equal(a.offsetting_outcome, 'first_page');
    assert.equal(a.offsetting_total_records, 23);
    const b = (await save(reading({ read_at: '2026-12-05T01:00:00Z',
      offsetting: { outcome: 'all', total_records: 1,
        records: [rec({ status: 'Approved', date_adjusted: '11/27/2026', ara_remarks: `${stamp}777` })] } }))).reading;
    const { rows: [o] } = await db.query(
      `SELECT status, ara_remarks, to_char(date_adjusted, 'YYYY-MM-DD') AS date_adjusted,
              first_seen_reading_id, last_seen_reading_id
         FROM partnerkonnect_offsetting_records WHERE adjustment_no = $1`, [adjNo(2)]
    );
    assert.equal(o.status, 'Approved');
    assert.equal(o.date_adjusted, '2026-11-27');
    assert.equal(o.ara_remarks, `${stamp}777`);
    assert.equal(o.first_seen_reading_id, a.id);
    assert.equal(o.last_seen_reading_id, b.id);
  });

  it('keeps an offsetting record whose dates read like "Oct 14 2026 3:47PM"', async () => {
    await save(reading({ read_at: '2026-12-05T02:00:00Z', rows: [doc(9)],
      offsetting: { outcome: 'all', total_records: 1, records: [{ status_date: 'Oct 02 2026 10:41AM',
        date_adjusted: 'Oct 3 2026  9:05AM', adjustment_no: adjNo(4), status: 'Submitted' }] } }));
    const { rows: [o] } = await db.query(
      `SELECT to_char(status_date, 'YYYY-MM-DD') AS status_date, to_char(date_adjusted, 'YYYY-MM-DD') AS date_adjusted
         FROM partnerkonnect_offsetting_records WHERE adjustment_no = $1`, [adjNo(4)]
    );
    assert.deepEqual(o, { status_date: '2026-10-02', date_adjusted: '2026-10-03' });
  });

  it('a "read" reading with no document lines is kept as a failed reading, with no documents', async () => {
    // What build 50 sent off the real statement: found, its as-of date read, no lines.
    const { reading: r } = await save(reading({ read_at: '2026-12-06T02:00:00Z',
      rows: [{ kind: 'other', open_amount: '12,345.67' }],
      offsetting: { outcome: 'first_page', total_records: 1, records: [] } }));
    assert.equal(r.outcome, 'failed');
    assert.match(r.failure_reason, /No document lines/);
    assert.equal(r.document_count, 0);
    assert.equal(r.line_count, 0);
    assert.equal(r.statement_as_of, null);
    // No rows and no count from the page to say the statement is empty: not read either.
    const v = validateReading({ read_at: '2026-12-06T02:00:00Z', outcome: 'read', statement_as_of: '10/05/26', rows: [] });
    assert.equal(v.outcome, 'failed');
    assert.deepEqual(v.rows, []);
    // Rows that are not documents stay a failed reading even beside "Total Records: 0".
    const others = validateReading({ read_at: '2026-12-06T02:00:00Z', outcome: 'read', statement_as_of: '10/05/26',
      total_records: 0, rows: [{ kind: 'other', open_amount: '12,345.67' }] });
    assert.equal(others.outcome, 'failed');
    // A page that counts rows the phone did not send is not an empty statement.
    const counted = validateReading({ read_at: '2026-12-06T02:00:00Z', outcome: 'read', statement_as_of: '10/05/26',
      total_records: 53, rows: [] });
    assert.equal(counted.outcome, 'failed');
  });

  it('a statement the page counts empty ("Total Records: 0", no rows) is kept as read, with no lines', async () => {
    const { reading: r } = await save(reading({ read_at: '2026-12-06T03:00:00Z', statement_as_of: '12/05/26',
      total_records: 0, rows: [] }));
    assert.equal(r.outcome, 'read');
    assert.equal(r.failure_reason, null);
    assert.equal(r.statement_as_of, '2026-12-05');
    assert.equal(r.line_count, 0);
    assert.equal(r.document_count, 0);
  });

  it('saves a failed reading with its reason and no documents', async () => {
    const { reading: r } = await save({ request_key: key(), read_at: '2026-12-06T01:00:00Z', outcome: 'failed',
      failure_reason: 'The statement table was not found', offsetting: { outcome: 'not_read' } });
    assert.equal(r.outcome, 'failed');
    assert.equal(r.failure_reason, 'The statement table was not found');
    assert.equal(r.document_count, 0);
    assert.equal(r.statement_as_of, null);
  });

  it('a reading sent again with the same key is answered with the stored one, never saved twice', async () => {
    const body = reading({ rows: [doc(5)] });
    const first = await save(body, 201);
    const again = await save(body, 200);
    assert.equal(again.reading.id, first.reading.id);
    const { rows: [{ n }] } = await db.query(
      'SELECT COUNT(*)::int AS n FROM partnerkonnect_readings WHERE request_key = $1', [body.request_key]
    );
    assert.equal(n, 1);
  });

  it('refuses what does not read: dates, amounts, numbers, lengths, too many rows', async () => {
    const refused = async (body, pattern) => {
      const res = await call('/readings', { method: 'POST', body: JSON.stringify(body) });
      const out = await res.json();
      assert.equal(res.status, 400, JSON.stringify(out));
      assert.match(out.error, pattern);
    };
    await refused(reading({ rows: [doc(6, { doc_date: '2026-11-20' })] }), /not a date/);
    await refused(reading({ rows: [doc(6, { due_date: '02/30/26' })] }), /not a date/);
    await refused(reading({ rows: [doc(6, { invoice_amount: '12.345' })] }), /not an amount/);
    await refused(reading({ rows: [doc(6, { open_amount: 'PHP 5.00' })] }), /not an amount/);
    await refused(reading({ rows: [doc(6, { document_no: '' })] }), /not a document number/);
    await refused(reading({ rows: [doc(6, { document_no: '<script>' })] }), /not a document number/);
    await refused(reading({ rows: [doc(6, { reference_no: 'x'.repeat(101) })] }), /too long/);
    await refused(reading({ rows: Array.from({ length: 501 }, (_, i) => doc(i)) }), /More than 500 rows/);
    await refused(reading({ statement_as_of: 'yesterday' }), /statement_as_of/);
    await refused(reading({ outcome: 'maybe' }), /outcome/);
    await refused(reading({ read_at: 'not a time' }), /read_at/);
    await refused(reading({ rows: [{ document_no: '1' }] }), /no kind/);
    await refused({ ...reading(), outcome: 'failed', rows: [doc(6)] }, /carries no rows/);
    await refused(reading({ offsetting: { outcome: 'all', records: [{ adjustment_no: '' }] } }), /Adjustment No/);
    await refused(reading({ offsetting: { outcome: 'not_read', records: [{ adjustment_no: 'A1' }] } }), /carries no records/);
    await refused(reading({ offsetting: { outcome: 'all', total_records: -1 } }), /whole number/);
    await refused(reading({ rows: [], total_records: '0' }), /total_records must be a whole number/);
    await refused(reading({ rows: [], total_records: 0.5 }), /total_records must be a whole number/);
    await refused(reading({ request_key: 'has spaces in it' }), /request_key/);
    const { rows: [{ n }] } = await db.query(
      'SELECT COUNT(*)::int AS n FROM partnerkonnect_documents WHERE document_no = $1', [docNo(6)]
    );
    assert.equal(n, 0, 'nothing refused was stored');
  });

  it('GET /readings/latest answers the latest reading with its rows and offsetting records', async () => {
    const { reading: r } = await save(reading({
      read_at: '2098-01-01T00:00:00Z', rows: [doc(7), { kind: 'other', open_amount: '12,345.67' }],
      offsetting: { outcome: 'all', total_records: 1, records: [{ adjustment_no: adjNo(3), status_date: '01/01/98' }] },
    }));
    const res = await call('/readings/latest');
    const out = await res.json();
    assert.equal(res.status, 200);
    assert.equal(out.reading.id, r.id);
    assert.equal(out.reading.rows.length, 2);
    assert.equal(out.reading.rows[0].document_no, docNo(7));
    assert.equal(out.reading.offsetting_rows[0].adjustment_no, adjNo(3));
    assert.equal(out.reading.read_by_name, 'Admin');
  });

  it('needs a sign-in', async () => {
    const res = await fetch(`${baseUrl}/readings/latest`);
    assert.equal(res.status, 401);
  });
});

describe('migration 056', () => {
  it('lands on an empty database and on one already holding readings; a second run changes nothing', async () => {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      // Migration 061's attempts point at readings; rolled back with the rest.
      await client.query('DROP TABLE IF EXISTS ar_daily_attempts');
      await client.query('DROP TABLE IF EXISTS partnerkonnect_offsetting_records');
      await client.query('DROP TABLE IF EXISTS partnerkonnect_documents');
      await client.query('DROP TABLE IF EXISTS partnerkonnect_readings');

      await client.query(MIGRATION);
      const { rows: [r] } = await client.query(
        `INSERT INTO partnerkonnect_readings (read_at, outcome, statement_as_of, rows, line_count, document_count)
         VALUES ('2026-12-01T00:00:00Z', 'read', '2026-12-01', '[{"kind":"document"}]', 1, 1) RETURNING id`
      );
      await client.query(
        `INSERT INTO partnerkonnect_documents (document_no, open_amount, first_seen_reading_id, first_seen_at,
                                              last_seen_reading_id, last_seen_at)
         VALUES ('MIG56DOC', 10.50, $1, NOW(), $1, NOW())`, [r.id]
      );
      const snapshot = async () => (await client.query(
        `SELECT (SELECT json_agg(t) FROM partnerkonnect_readings t) AS readings,
                (SELECT json_agg(t) FROM partnerkonnect_documents t) AS documents,
                (SELECT json_agg(c ORDER BY c.conname) FROM pg_constraint c
                  WHERE conrelid::regclass::text LIKE 'partnerkonnect_%') AS constraints,
                (SELECT json_agg(i ORDER BY i.indexname) FROM pg_indexes i
                  WHERE tablename LIKE 'partnerkonnect_%') AS indexes`
      )).rows[0];
      const before = await snapshot();
      await client.query(MIGRATION);
      const afterRun = await snapshot();
      assert.deepEqual(afterRun.readings, before.readings);
      assert.deepEqual(afterRun.documents, before.documents);
      assert.deepEqual(afterRun.indexes, before.indexes);
      assert.equal(afterRun.constraints.length, before.constraints.length);

      await assert.rejects(client.query(
        `INSERT INTO partnerkonnect_readings (read_at, outcome) VALUES (NOW(), 'maybe')`
      ), /partnerkonnect_readings_outcome/);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
