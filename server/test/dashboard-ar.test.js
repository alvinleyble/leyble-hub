// The Dashboard's AR tab (lib/arDashboard.js): the lines, their order, the reading's
// state and the badge; and which credit the AR has not taken off
// (lib/partnerKonnectCheck.js sivCredits / creditNotTakenOff). Every Delivery No.,
// document number, amount and reading here is invented. Money in centavos.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const http = require('node:http');

const { arDashboard, arLines, readingState, oldFrom } = require('../src/lib/arDashboard');
const { sivCredits, creditNotTakenOff, comparePartnerKonnect } = require('../src/lib/partnerKonnectCheck');
const { computeAmountToPay } = require('../src/lib/sivReturns');

// A Manila wall-clock time as an instant (UTC+8 all year).
const mnl = (local) => new Date(`${local}+08:00`);

// ── Which credit the AR has not taken off ─────────────────────────────────────

// An invented SIV: two items, one with 2 BO cases, one with 1 Cancelled case; two sizes
// of empties back. Printed Total on the plain rule (no 1% cut).
const PAPER = {
  printed_total: '10260.00',
  containers_amount: '0.00',
  lines: [
    { cases: 10, unit_price: '513.00', discount_per_case: '0.00', bo_cases: 2, return_deposit_per_case: '47.00' },
    { cases: 10, unit_price: '513.00', discount_per_case: '0.00', cancelled_cases: 1, return_deposit_per_case: '44.00' },
  ],
  returned_empties: [
    { size_name: 'Small', cases: 4, deposit_per_case: '87.00' },
    { size_name: 'Large', cases: 3, deposit_per_case: '133.00' },
  ],
};

describe('which credit the AR has not taken off', () => {
  const credits = sivCredits(computeAmountToPay(PAPER));

  it('lists each credit written on the SIV, by kind and the parts it is made of', () => {
    const got = credits.map((c) => `${c.kind}:${c.amount}:${c.parts.join('+')}`);
    assert.deepEqual(got, [
      'empties:34800:e0', 'empties:39900:e1', 'empties:74700:e0+e1',
      'bo:102600:g0', 'deposits:9400:d0', 'bo:112000:g0+d0',
      'cancelled:51300:g1', 'deposits:4400:d1', 'cancelled:55700:g1+d1',
      'returns:153900:g0+g1', 'deposits:13800:d0+d1',
    ]);
  });

  it('one credit equal to the gap to the centavo names it', () => {
    assert.equal(creditNotTakenOff(74700, credits), 'empties');
    assert.equal(creditNotTakenOff(112000, credits), 'bo');
    assert.equal(creditNotTakenOff(55700, credits), 'cancelled');
    assert.equal(creditNotTakenOff(4400, credits), 'deposits');
    assert.equal(creditNotTakenOff(153900, credits), 'returns');
  });

  it('two credits that share no part: their kind, or "returns" when the kinds differ', () => {
    assert.equal(creditNotTakenOff(34800 + 39900, credits), 'empties'); // the two sizes, as one
    assert.equal(creditNotTakenOff(74700 + 102600, credits), 'returns'); // empties + a BO line
    // a BO line's goods with its own deposit is one credit, never "two"; with the other's:
    assert.equal(creditNotTakenOff(102600 + 4400, credits), 'returns');
  });

  it('nothing when no credit fits, a centavo off, two fits disagree, or the AR asks less', () => {
    assert.equal(creditNotTakenOff(74701, credits), null);
    assert.equal(creditNotTakenOff(-74700, credits), null);
    assert.equal(creditNotTakenOff(99, credits), null);
    assert.equal(creditNotTakenOff(34800, [...credits, { kind: 'deposits', amount: 34800, parts: ['d9'] }]), null);
    assert.equal(creditNotTakenOff(571, []), null);
    assert.equal(creditNotTakenOff(571, undefined), null);
  });

  it('a pair that overlaps is not a fit', () => {
    const c = [{ kind: 'bo', amount: 437, parts: ['g0'] }, { kind: 'bo', amount: 619, parts: ['g0', 'd0'] }];
    assert.equal(creditNotTakenOff(1056, c), null);
  });

  it('the 1% comes off a returned line where the printed Total took it', () => {
    const r = computeAmountToPay({
      printed_total: '5084.20', containers_amount: '0.00',
      lines: [{ cases: 10, unit_price: '513.00', discount_per_case: '0.00', bo_cases: 1, return_deposit_per_case: '0.00' }],
    });
    assert.equal(r.rule, 'one_percent');
    const [goods] = sivCredits(r);
    assert.equal(goods.amount, r.goodsTotal);
    assert.equal(creditNotTakenOff(r.goodsTotal, sivCredits(r)), 'bo');
  });
});

// ── The lines ─────────────────────────────────────────────────────────────────

const TODAY = '2026-12-16';
const differs = (o) => ({
  siv_id: o.id, delivery_no: o.no, truck_day: o.day, due_date: o.due ?? '2026-12-30', pk_due_date: o.pkDue ?? o.due ?? '2026-12-30',
  gap: o.gap ?? 0, amount_differs: Math.abs(o.gap ?? 0) >= 100, due_differs: Boolean(o.pkDue), on_statement: true,
  payment: o.payment === undefined ? { state: 'to_pay' } : o.payment, outcome: 'differs',
});
function check(bills = {}, o = {}) {
  return {
    today: TODAY,
    statement: o.statement === null ? null : {
      reading_id: 9, read_at: (o.read ?? mnl('2026-12-16T09:13:00')).toISOString(), statement_as_of: '2026-12-15', document_count: 40,
    },
    counts: { matches: o.matches ?? 20 },
    bills: { differs: [], not_seen: [], others: [], not_entered: [], ...bills },
  };
}
const BUSY = check({
  differs: [
    differs({ id: 1, no: '900000001', day: '2026-12-11', gap: 74700 }),
    differs({ id: 2, no: '900000002', day: '2026-12-12', gap: 318000 }),
    differs({ id: 3, no: '900000003', day: '2026-12-12', gap: -125000 }),
    differs({ id: 4, no: '900000004', day: '2026-12-14', pkDue: '2026-12-24', due: '2026-12-21' }),
    differs({ id: 5, no: '900000005', day: '2026-12-13', pkDue: '2026-12-20', due: '2026-12-19', payment: { state: 'paid' } }),
    differs({ id: 6, no: '900000006', day: '2026-12-10', gap: 50000, pkDue: '2026-12-25', due: '2026-12-21' }),
  ],
  not_seen: [{ siv_id: 7, delivery_no: '900000007', truck_day: '2026-12-10', should_ask: 4417250 }],
  others: [
    { label: 'Late Payment Charge', doc_date: '2026-12-15', amount: 150000 },
    { label: 'Incentive', doc_date: '2026-12-04', amount: -2761300 },
  ],
  not_entered: [
    { delivery_no: '900000008', doc_date: '2026-12-08', total: 19736815, open_to_pay: true },
    { delivery_no: '900000009', doc_date: '2026-12-14', total: 5381429, open_to_pay: true },
    { delivery_no: '900000010', doc_date: '2026-12-15', total: 1158342, open_to_pay: true }, // yesterday
    { delivery_no: '900000011', doc_date: TODAY, total: 999900, open_to_pay: true }, // today
    { delivery_no: '900000012', doc_date: '2026-12-01', total: 5000000, open_to_pay: false }, // paid
  ],
});
const CREDITS = new Map([[1, sivCredits(computeAmountToPay(PAPER))], [3, sivCredits(computeAmountToPay(PAPER))]]);

describe('the AR tab\'s lines', () => {
  const lines = arLines({ check: BUSY, credits: CREDITS });

  it('worst first: more, not in AR, extra charge, not in Hub, less, due date; biggest first within a kind', () => {
    assert.deepEqual(lines.map((l) => `${l.kind} ${l.delivery_no || l.label}`), [
      'more 900000002',
      'more 900000001',
      'more 900000006',
      'not_in_ar 900000007',
      'charge Late Payment Charge',
      'not_in_hub 900000008',
      'not_in_hub 900000009',
      'less 900000003',
      'due 900000004',
    ]);
  });

  it('each line carries its day and the figure its phrase names', () => {
    const by = Object.fromEntries(lines.map((l) => [l.delivery_no || l.label, l]));
    assert.deepEqual(by['900000001'], { kind: 'more', day: '2026-12-11', delivery_no: '900000001', amount: 74700, reason: 'empties' });
    assert.equal(by['900000002'].reason, null, 'a gap no credit explains');
    assert.deepEqual(by['900000003'], { kind: 'less', day: '2026-12-12', delivery_no: '900000003', amount: 125000 });
    assert.equal('reason' in by['900000003'], false, '"AR asks less" never gets a reason');
    assert.deepEqual(by['900000007'], { kind: 'not_in_ar', day: '2026-12-10', delivery_no: '900000007', amount: 4417250 });
    assert.deepEqual(by['Late Payment Charge'], { kind: 'charge', day: '2026-12-15', label: 'Late Payment Charge', amount: 150000 });
    assert.deepEqual(by['900000008'], { kind: 'not_in_hub', day: '2026-12-08', delivery_no: '900000008', amount: 19736815 });
    assert.deepEqual(by['900000004'], { kind: 'due', day: '2026-12-14', delivery_no: '900000004', ar_due: '2026-12-24', siv_due: '2026-12-21' });
  });

  it('left out: Not in Hub from yesterday or today, paid ones, a due date on a paid bill, AR credits', () => {
    const names = lines.map((l) => l.delivery_no || l.label);
    for (const n of ['900000010', '900000011', '900000012', '900000005', 'Incentive']) assert.ok(!names.includes(n), n);
  });

  it('one line per SIV: amount and due date both off shows the amount', () => {
    assert.deepEqual(lines.filter((l) => l.delivery_no === '900000006').map((l) => l.kind), ['more']);
  });

  it('a due date with the paying state not known counts as still to pay', () => {
    const c = check({ differs: [differs({ id: 1, no: '900000001', day: '2026-12-11', pkDue: '2026-12-24', due: '2026-12-21', payment: null })] });
    assert.deepEqual(arLines({ check: c }).map((l) => l.kind), ['due']);
  });
});

// ── The reading, the badge ────────────────────────────────────────────────────

describe('the AR tab', () => {
  it('a reading to trust: the lines, the matches and the badge', () => {
    const t = arDashboard({ check: BUSY, credits: CREDITS, now: mnl('2026-12-16T12:00:00') });
    assert.equal(t.reading.state, 'ok');
    assert.equal(t.reading.read_day, '2026-12-16');
    assert.equal(t.reading.statement_as_of, '2026-12-15');
    assert.equal(t.matches, 20);
    assert.equal(t.badge, 9);
    assert.equal(t.lines.length, 9);
  });

  it('nothing to check: no lines, no badge', () => {
    const t = arDashboard({ check: check({}, { matches: 31 }), now: mnl('2026-12-16T12:00:00') });
    assert.deepEqual(t.lines, []);
    assert.equal(t.matches, 31);
    assert.equal(t.badge, null);
  });

  it('not read since the last weekday window closed: old, its lines kept, no badge', () => {
    const c = { ...BUSY, statement: { ...BUSY.statement, read_at: mnl('2026-12-13T13:16:00').toISOString() } };
    const before = arDashboard({ check: c, now: mnl('2026-12-14T17:59:00') });
    assert.equal(before.reading.state, 'ok', 'Monday\'s window has not closed yet');
    const t = arDashboard({ check: c, now: mnl('2026-12-14T18:00:00') });
    assert.equal(t.reading.state, 'old');
    assert.equal(t.reading.read_day, '2026-12-13');
    assert.equal(t.badge, null);
    assert.equal(t.lines.length, 9);
  });

  it('turns old at old_from, the next weekday\'s window closing', () => {
    assert.equal(oldFrom('2026-12-13'), mnl('2026-12-14T18:00:00').toISOString()); // a Sunday
    assert.equal(oldFrom('2026-12-15'), mnl('2026-12-16T18:00:00').toISOString());
    assert.equal(oldFrom('2026-12-18'), mnl('2026-12-21T18:00:00').toISOString()); // a Friday
  });

  it('the daily reading failed after the last good one: failed, on that day', () => {
    const daily = { available: true, stopped: null, failure: { day: '2026-12-17', kind: 'page' } };
    const statement = { read_at: mnl('2026-12-16T09:13:00').toISOString(), statement_as_of: '2026-12-15' };
    const r = readingState({ statement, daily, now: mnl('2026-12-17T19:00:00') });
    assert.equal(r.state, 'failed');
    assert.equal(r.failed_on, '2026-12-17');
    assert.equal(r.read_day, '2026-12-16');
    const t = arDashboard({ check: { ...BUSY, statement }, daily, now: mnl('2026-12-17T19:00:00') });
    assert.equal(t.badge, null);
  });

  it('the daily reading stopped: old', () => {
    const daily = { available: true, stopped: 'refused', failure: null };
    const statement = { read_at: mnl('2026-12-15T09:13:00').toISOString(), statement_as_of: '2026-12-14' };
    assert.equal(readingState({ statement, daily, now: mnl('2026-12-16T09:00:00') }).state, 'old');
  });

  it('before the first reading: no reading, no lines, no badge', () => {
    const t = arDashboard({ check: check(BUSY.bills, { statement: null }), now: mnl('2026-12-16T12:00:00') });
    assert.equal(t.reading, null);
    assert.deepEqual(t.lines, []);
    assert.equal(t.badge, null);
  });
});

// ── AR bills not in Hub yet (the line at the top, pointing to To enter) ────────

describe('the count of AR bills not in Hub yet', () => {
  it('every bill still open to pay with no SIV, today\'s and yesterday\'s included; paid ones not', () => {
    const t = arDashboard({ check: BUSY, credits: CREDITS, now: mnl('2026-12-16T12:00:00') });
    // 900000008 and 900000009 (listed), 900000010 (yesterday) and 900000011 (today);
    // 900000012 is paid
    assert.equal(t.not_in_hub, 4);
    assert.equal(t.lines.filter((l) => l.kind === 'not_in_hub').length, 2, 'the Not in Hub lines keep their before-yesterday rule');
  });

  it('a bill with an SIV is not counted, from the AR check itself', () => {
    const readings = [{ id: 1, read_at: '2026-12-10T06:41:00.000Z', outcome: 'read', document_count: 4, offsetting_outcome: 'all' }];
    const doc = (no, dn, date) => ({
      document_no: no, doc_date: date, reference_no: `0${dn}`, assignment_no: `0${dn}`, delivery_no: dn,
      due_date: '2026-12-18', invoice_amount: '10000.00',
      first_seen_at: readings[0].read_at, last_seen_reading_id: 1, last_seen_at: readings[0].read_at,
    });
    const sivs = [{
      id: 1, delivery_no: '819000101', truck_day: '2026-12-01', truckload_id: 71, due_date: '2026-12-18',
      printed: 1000000, amount: 1000000, empties_total: 0, goods_total: 0, deposits_total: 0, taken_off: 0, missing: [],
    }];
    const c = comparePartnerKonnect({
      sivs, readings, offsetting: [], today: '2026-12-11',
      documents: [
        doc('5900000001', '819000101', '2026-12-02'), // has its SIV
        doc('5900000002', '819000102', '2026-12-11'), // today
        doc('5900000003', '819000103', '2026-12-10'), // yesterday
        doc('5900000004', '819000104', '2026-12-01'),
      ],
    });
    const t = arDashboard({ check: c, now: mnl('2026-12-11T12:00:00') });
    assert.equal(t.not_in_hub, 3);
    assert.deepEqual(t.lines.filter((l) => l.kind === 'not_in_hub').map((l) => l.delivery_no), ['819000104']);
  });

  it('none, or before the first reading: 0', () => {
    assert.equal(arDashboard({ check: check({}), now: mnl('2026-12-16T12:00:00') }).not_in_hub, 0);
    assert.equal(arDashboard({ check: check(BUSY.bills, { statement: null }), now: mnl('2026-12-16T12:00:00') }).not_in_hub, 0);
  });
});

describe('GET /api/v1/dashboard/ar', () => {
  let server;
  let baseUrl;
  let token;
  let db;

  before(async () => {
    process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://localhost/leyble_hub';
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-32-chars-minimum!!';
    db = require('../src/db');
    const dashboardRoutes = require('../src/routes/dashboard');
    const { errorHandler } = require('../src/middleware/errorHandler');
    const { rows: [user] } = await db.query(
      'SELECT id, email, full_name, role FROM users WHERE is_active = TRUE ORDER BY id LIMIT 1');
    token = jwt.sign({ id: user.id, email: user.email, role: user.role, full_name: user.full_name }, process.env.JWT_SECRET);
    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use('/api/v1/dashboard', dashboardRoutes);
    app.use(errorHandler);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    baseUrl = `http://localhost:${server.address().port}/api/v1/dashboard/ar`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    if (db) await db.end?.();
  });

  it('answers the tab, signed in only', async () => {
    assert.equal((await fetch(baseUrl)).status, 401);
    const res = await fetch(baseUrl, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(res.status, 200);
    const body = await res.json();
    for (const k of ['today', 'reading', 'lines', 'matches', 'badge', 'not_in_hub']) assert.ok(k in body, k);
    assert.ok(Array.isArray(body.lines));
  });
});
