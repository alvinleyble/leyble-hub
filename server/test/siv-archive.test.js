// Archived SIVs (ADR 0022): the 60-day rule (lib/sivArchive.js and its client mirror, run
// side by side), the day each SIV counts from on the list, and an archived SIV still
// counted by the AR check. Archiving no longer decides anything about photos: those are
// shrunk and removed by the day they were added (ADR 0023, test/paper-photo-days.test.js).
//
// Every Delivery No., date and amount here is invented.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://localhost/leyble_hub';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-32-chars-minimum!!';

const rule = require('../src/lib/sivArchive');

const clientRule = () => import(pathToFileURL(path.join(__dirname, '../../client/src/utils/sivArchive.js')).href);

// ── The rule ──────────────────────────────────────────────────────────────────

// Manila midnight of a day, as a moment: what a truckload's received_at holds.
const manilaMidnight = (day) => new Date(Date.parse(`${day}T00:00:00+08:00`));

describe('the 60-day rule', () => {
  const TRUCK = '2026-10-01'; // + 60 days = 2026-11-30

  it('day 60 not yet, day 61 yes, in Manila time', () => {
    assert.equal(rule.isArchived(TRUCK, new Date('2026-11-30T12:00:00+08:00')), false, 'day 60');
    assert.equal(rule.isArchived(TRUCK, new Date('2026-12-01T00:00:00+08:00')), true, 'day 61, from its first minute');
    assert.equal(rule.isArchived(TRUCK, new Date('2026-10-01T09:00:00+08:00')), false, 'the day itself');
  });

  it('turns over at Manila midnight, which is 16:00 UTC the day before', () => {
    assert.equal(rule.isArchived(TRUCK, new Date('2026-11-30T15:59:59Z')), false, '23:59 in Manila on day 60');
    assert.equal(rule.isArchived(TRUCK, new Date('2026-11-30T16:00:00Z')), true, '00:00 in Manila on day 61, still the 30th in UTC');
  });

  it('the day that counts: the truckload\'s day in Manila, whatever set it', () => {
    // Stored as Manila midnight, which is the evening before in UTC.
    assert.equal(rule.archiveDayOf({ truckloadReceivedAt: manilaMidnight(TRUCK), printedDate: '2026-09-29' }), TRUCK,
      'the truckload wins over the printed date');
    assert.equal(rule.archiveDayOf({ truckloadReceivedAt: '2026-09-30T16:00:00.000Z' }), TRUCK);
  });

  it('an SIV in no truckload counts from its printed date; with neither it is never archived', () => {
    assert.equal(rule.archiveDayOf({ truckloadReceivedAt: null, printedDate: '2026-09-20' }), '2026-09-20');
    assert.equal(rule.isArchived(rule.archiveDayOf({ printedDate: '2026-09-20' }), new Date('2026-11-20T08:00:00+08:00')), true);
    assert.equal(rule.archiveDayOf({}), null);
    assert.equal(rule.isArchived(null, new Date('2099-01-01T00:00:00Z')), false, 'no day: never');
    assert.equal(rule.isArchived('not a day', new Date('2099-01-01T00:00:00Z')), false);
    assert.equal(rule.isArchived(undefined), false, 'an older server\'s row carries no day');
  });

  it('the device\'s copy of the rule gives the same answer on every case', async () => {
    const device = await clientRule();
    const facts = [
      {}, { printedDate: '2026-09-20' }, { printedDate: 'nope' }, { truckloadReceivedAt: '' },
      { truckloadReceivedAt: manilaMidnight('2026-10-01') }, { truckloadReceivedAt: '2026-09-30T15:59:59Z' },
      { truckloadReceivedAt: '2026-09-30T16:00:00Z', printedDate: '2026-01-01' },
      { truckloadReceivedAt: '2026-10-01T08:00:00+08:00' },
    ];
    const clocks = [
      '2026-11-30T15:59:59Z', '2026-11-30T16:00:00Z', '2026-12-01T00:00:00Z', '2026-11-19T16:00:00Z',
      '2026-11-20T15:59:59Z', '2027-03-01T00:00:00Z', '2026-10-01T00:00:00Z',
    ].map((s) => new Date(s));
    assert.equal(device.ARCHIVE_AFTER_DAYS, rule.ARCHIVE_AFTER_DAYS);
    for (const f of facts) {
      const day = rule.archiveDayOf(f);
      assert.equal(device.archiveDayOf(f), day, `the day that counts, ${JSON.stringify(f)}`);
      for (const now of clocks) {
        assert.equal(device.isArchived(day, now), rule.isArchived(day, now), `${day} at ${now.toISOString()}`);
        assert.equal(device.lastArchivedDay(now), rule.lastArchivedDay(now));
        assert.equal(device.manilaDay(now), rule.manilaDay(now));
      }
    }
  });
});

// ── On the database ───────────────────────────────────────────────────────────

describe('archived SIVs on the server', () => {
  const db = require('../src/db');
  const { listSivs, loadPartnerKonnectCheck } = require('../src/lib/sivList');
  const { saveReading } = require('../src/lib/partnerKonnectReadings');
  const incomingRoutes = require('../src/routes/incoming');

  const stamp = String(Date.now() % 100000).padStart(5, '0');
  const dn = (n) => `7${stamp}${String(n).padStart(3, '0')}`;
  const truckloadIds = [];
  const deliveryIds = [];
  const readingIds = [];
  let userId;
  let server;
  let baseUrl;
  let token;

  // The truck day TRUCK is archived from Nov 1 on.
  const TRUCK = '2026-09-01';

  async function truckload(day, { daySource = 'person' } = {}) {
    const { rows: [t] } = await db.query(
      `INSERT INTO supplier_truckloads (received_at, day_source, day_guess)
       VALUES ($1::date::timestamp AT TIME ZONE 'Asia/Manila', $2::varchar, CASE WHEN $2::varchar = 'guess' THEN $1::date END)
       RETURNING id`, [day, daySource]);
    truckloadIds.push(t.id);
    return t.id;
  }
  async function siv(truckloadId, n) {
    const { rows: [d] } = await db.query(
      `INSERT INTO supplier_deliveries (supplier_name, delivery_no, load_no, truckload_id, received_at, payment_terms_days, printed_total)
       SELECT 'Coca-Cola', $1, $2, t.id, t.received_at, 7, 1000.00 FROM supplier_truckloads t WHERE t.id = $3
       RETURNING id`, [dn(n), `LA${stamp}`, truckloadId]);
    deliveryIds.push(d.id);
    return d.id;
  }

  before(async () => {
    const { rows: [u] } = await db.query(
      `SELECT id, email, full_name, role FROM users WHERE email = 'alvin@leyblestore.com' LIMIT 1`);
    userId = u.id;
    token = jwt.sign({ id: u.id, email: u.email, role: u.role, full_name: u.full_name }, process.env.JWT_SECRET);
    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use('/api/v1/incoming', incomingRoutes);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    baseUrl = `http://localhost:${server.address().port}/api/v1`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await db.query(
      `DELETE FROM partnerkonnect_documents
        WHERE first_seen_reading_id = ANY($1::int[]) OR last_seen_reading_id = ANY($1::int[])`, [readingIds]);
    await db.query('DELETE FROM partnerkonnect_readings WHERE id = ANY($1::int[])', [readingIds]);
    await db.query('DELETE FROM supplier_deliveries WHERE id = ANY($1::int[])', [deliveryIds]);
    await db.query("DELETE FROM activity_logs WHERE entity_type = 'truckload' AND entity_id = ANY($1::int[])", [truckloadIds]);
    await db.query('DELETE FROM supplier_truckloads WHERE id = ANY($1::int[])', [truckloadIds]);
  });

  const get = (p) => fetch(`${baseUrl}${p}`, { headers: { Authorization: `Bearer ${token}` } });

  it('the list by SIV sends every SIV with the day it counts from', async () => {
    const t = await truckload(TRUCK);
    const id = await siv(t, 1);
    const row = (await listSivs(db)).find((r) => r.id === id);
    assert.equal(row.archive_day, TRUCK, 'the truckload\'s Manila day');
    assert.equal(row.truckload_received_at, undefined, 'only the day goes out');
    const res = await get('/incoming/sivs');
    assert.equal(res.status, 200);
    const sent = (await res.json()).find((r) => r.id === id);
    assert.equal(sent.archive_day, TRUCK, 'archived or not, it is still in the list');
  });

  it('follows the truck\'s day when the AR moves it', async () => {
    // A first guess of the day, old enough to be archived on Nov 1...
    const t = await truckload(TRUCK, { daySource: 'guess' });
    const d = await siv(t, 6);
    assert.equal((await listSivs(db)).find((r) => r.id === d).archive_day, TRUCK);
    // ...which the AR's Doc. Date moves to 30 days later.
    const { status, reading } = await saveReading(db, {
      readBy: userId,
      body: {
        request_key: `arch-${stamp}-1`, read_at: '2098-01-01T06:00:00.000Z', outcome: 'read', statement_as_of: '01/01/98',
        rows: [{
          kind: 'document', doc_date: '10/01/26', document_no: `58${stamp}001`, reference_no: `0${dn(6)}`,
          assignment_no: `0${dn(6)}`, due_date: '10/08/26', invoice_amount: '1,000.00',
          amount_paid: '.00', offsetting_amount: '.00', open_amount: '1,000.00',
        }],
        offsetting: { outcome: 'all', total_records: 0, records: [] },
      },
    });
    assert.equal(status, 201);
    readingIds.push(reading.id);
    const row = (await listSivs(db)).find((r) => r.id === d);
    assert.equal(row.archive_day, '2026-10-01', 'the SIV follows its truck\'s new day');
    assert.equal(rule.isArchived(row.archive_day, new Date('2026-11-01T08:00:00+08:00')), false, 'not archived by the new day');
    assert.equal(rule.isArchived(row.archive_day, new Date('2026-12-01T00:00:00+08:00')), true, 'archived 61 days after it');
  });

  it('an archived SIV still counts in the AR check: its bill is never one with no papers', async () => {
    const t = await truckload(TRUCK);
    const d = await siv(t, 7);
    assert.equal(rule.isArchived((await listSivs(db)).find((r) => r.id === d).archive_day), true, 'archived today');
    const { reading } = await saveReading(db, {
      readBy: userId,
      body: {
        request_key: `arch-${stamp}-2`, read_at: '2098-01-02T06:00:00.000Z', outcome: 'read', statement_as_of: '01/01/98',
        rows: [7, 8].map((n) => ({
          kind: 'document', doc_date: '09/01/26', document_no: `58${stamp}00${n}`, reference_no: `0${dn(n)}`,
          assignment_no: `0${dn(n)}`, due_date: '09/08/26', invoice_amount: '1,000.00',
          amount_paid: '.00', offsetting_amount: '.00', open_amount: '1,000.00',
        })),
        offsetting: { outcome: 'all', total_records: 0, records: [] },
      },
    });
    readingIds.push(reading.id);
    const { check, sivs } = await loadPartnerKonnectCheck(db);
    assert.ok(sivs.some((s) => s.id === d), 'the check is worked out over it');
    assert.deepEqual(check.bills.not_entered.map((b) => b.delivery_no).filter((n) => n.includes(stamp)), [dn(8)],
      'only the bill with no SIV at all');
    assert.ok(check.bills.matches.some((b) => b.siv_id === d), 'the archived SIV is matched to its bill');
    const row = (await (await get('/incoming/sivs')).json()).find((r) => r.id === d);
    assert.equal(row.pk_check.outcome, 'matches', 'and its own line still carries the outcome');
  });
});
