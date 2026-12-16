// The Dashboard's AR tab: the paying week and its bank-closed days (lib/bankDays.js) and
// the tab's figures (lib/arDashboard.js). Every Delivery No., document number, amount and
// reading here is invented; the 2026 closed days are Proclamation No. 1006's.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const http = require('node:http');

const { payingWeek, isBankDay, closedDayName, easter, lastBankDay } = require('../src/lib/bankDays');
const { arDashboard } = require('../src/lib/arDashboard');

// A Manila wall-clock time as an instant (UTC+8 all year).
const mnl = (local) => new Date(`${local}+08:00`);

describe('bank days and the paying week', () => {
  it('an ordinary week: pay by Friday, every bill due before next Friday', () => {
    const w = payingWeek('2026-11-11'); // a Wednesday
    assert.equal(w.week, '2026-11-09');
    assert.equal(w.pay_by, '2026-11-13');
    assert.equal(w.due_before, '2026-11-20');
    assert.equal(w.due_to, '2026-11-19');
    assert.deepEqual(w.next, { week: '2026-11-16', pay_by: '2026-11-20', due_before: '2026-11-27' });
    assert.deepEqual(w.closed, []);
  });

  it('special non-working days count as closed, like regular holidays (call G)', () => {
    for (const day of ['2026-12-24', '2026-12-25', '2026-12-30', '2026-12-31', '2027-01-01']) {
      assert.equal(isBankDay(day), false, day);
    }
    assert.equal(closedDayName('2026-12-24'), 'Christmas Eve');
    assert.equal(closedDayName('2026-12-30'), 'Rizal Day');
    assert.equal(isBankDay('2026-12-23'), true);
    assert.equal(isBankDay('2026-12-29'), true);
  });

  it('the week before Christmas counts up to the day before Wed Dec 23', () => {
    const w = payingWeek('2026-12-16');
    assert.equal(w.pay_by, '2026-12-18');
    assert.equal(w.due_before, '2026-12-23');
    assert.equal(w.due_to, '2026-12-22');
    assert.equal(w.next.pay_by, '2026-12-23');
  });

  it('Dec 21–25: Thu and Fri closed, so the week is paid by Wed Dec 23', () => {
    const w = payingWeek('2026-12-21');
    assert.equal(w.week, '2026-12-21');
    assert.equal(w.pay_by, '2026-12-23');
    assert.deepEqual(w.closed.map((c) => c.day), ['2026-12-24', '2026-12-25']);
    // Next week's last banking day is Tue Dec 29 (Dec 30, 31 and Jan 1 closed).
    assert.equal(w.due_before, '2026-12-29');
    assert.equal(w.due_to, '2026-12-28');
  });

  it('Dec 28 – Jan 1: only Mon and Tue open, paid by Tue Dec 29', () => {
    const w = payingWeek('2026-12-28');
    assert.equal(w.pay_by, '2026-12-29');
    assert.deepEqual(w.closed.map((c) => c.day), ['2026-12-30', '2026-12-31', '2027-01-01']);
    assert.equal(w.due_before, '2027-01-08');
  });

  it('the week moves on the day after its last banking day, never showing a passed deadline', () => {
    assert.equal(payingWeek('2026-12-23').pay_by, '2026-12-23');
    assert.equal(payingWeek('2026-12-24').week, '2026-12-28'); // Thu, Dec 24: next week already
    assert.equal(payingWeek('2026-12-24').pay_by, '2026-12-29');
    assert.equal(payingWeek('2026-12-30').week, '2027-01-04');
    assert.equal(payingWeek('2026-11-14').week, '2026-11-16'); // an ordinary Saturday
    assert.equal(payingWeek('2026-11-13').week, '2026-11-09'); // its Friday is still this week
  });

  it('works out Holy Week and National Heroes Day by rule', () => {
    assert.equal(easter(2026), '2026-04-05');
    assert.equal(easter(2027), '2027-03-28');
    assert.equal(closedDayName('2026-04-02'), 'Maundy Thursday');
    assert.equal(closedDayName('2026-04-03'), 'Good Friday');
    assert.equal(closedDayName('2026-08-31'), 'National Heroes Day');
    assert.equal(closedDayName('2027-08-30'), 'National Heroes Day');
    assert.equal(lastBankDay('2026-03-30'), '2026-04-01');
  });

  it("holds 2027's declared days (Proclamation No. 1427)", () => {
    assert.equal(closedDayName('2027-02-06'), 'Chinese New Year');
    assert.equal(closedDayName('2027-12-24'), 'Christmas Eve');
    assert.equal(closedDayName('2027-12-31'), 'Last Day of the Year');
  });
});

// ── The tab's figures, from an invented check ─────────────────────────────────

const LATEST = 9;
let seq = 1;
/** A statement line still to pay (unlocked, open). Money in centavos. */
function line(o) {
  return {
    document_no: o.no ?? `61000${seq++}`,
    doc_date: o.doc ?? '2026-12-07',
    due_date: o.due,
    amount: o.amt,
    open_amount: o.open ?? o.amt,
    amount_paid: null,
    offsetting_amount: null,
    locked: o.locked ?? false,
    remainder: Boolean(o.remainder),
    stands_in: o.stands_in ?? null,
    last_seen_reading_id: o.seen ?? LATEST,
  };
}
/** A bill still to pay: an SIV on the statement, or (hub: false) a Delivery No. not entered. */
function bill({ due, amt, hub = true, lines }) {
  const ls = lines || [line({ due, amt })];
  return { hub, on_statement: true, due_date: due, lines: ls, payment: { state: 'to_pay', amount: amt } };
}
function check({ bills = [], read = '2026-12-15T18:30:00', unapplied = false, known = true, asOf = '2026-12-14' } = {}) {
  const hub = bills.filter((b) => b.hub);
  const not = bills.filter((b) => !b.hub);
  return {
    statement: { reading_id: LATEST, read_at: mnl(read).toISOString(), statement_as_of: asOf },
    payments: {
      known,
      to_pay: { count: bills.length, total: bills.reduce((s, b) => s + b.payment.amount, 0) },
      payment_documents: unapplied ? [{ document_no: '1400000001', amount: 5000000 }] : [],
    },
    sivs: hub,
    bills: { not_entered: not },
  };
}
const READINGS = [{ outcome: 'read', document_count: 40, statement_as_of: '2026-12-10' }];
const tab = (c, now, extra = {}) => arDashboard({ check: c, readings: READINGS, now: mnl(now), ...extra });

describe('the AR tab', () => {
  it('counts this week up to the day before next week\'s last banking day (Q10)', () => {
    const out = tab(check({
      bills: [
        bill({ due: '2026-12-18', amt: 100000 }),
        bill({ due: '2026-12-22', amt: 20000 }),           // last day this week counts
        bill({ due: '2026-12-23', amt: 3000 }),            // next week's own last banking day
        bill({ due: '2026-12-28', amt: 400 }),             // next week, up to the day before Dec 29
        bill({ due: '2026-12-29', amt: 50, hub: false }),  // the week after
      ],
    }), '2026-12-16T08:00');
    assert.equal(out.week.pay_by, '2026-12-18');
    assert.equal(out.week.due_to, '2026-12-22');
    assert.deepEqual([out.week.count, out.week.total], [2, 120000]);
    assert.deepEqual(out.next_week, { pay_by: '2026-12-23', count: 2, total: 3400 });
    assert.deepEqual(out.still_to_pay, { count: 5, total: 123450 });
    assert.deepEqual(out.not_in_hub, { count: 1, total: 50 });
    assert.equal(out.past_due.count, 0);
    assert.equal(out.badge, null);
  });

  it('a missed week: past due is counted in this week, red, and on the badge (Q7)', () => {
    const out = tab(check({
      read: '2026-12-18T18:30',
      bills: [bill({ due: '2026-12-15', amt: 7000 }), bill({ due: '2026-12-16', amt: 8000 }), bill({ due: '2026-12-22', amt: 9000 })],
    }), '2026-12-21T07:00');
    assert.equal(out.reading.old, false);
    assert.equal(out.week.pay_by, '2026-12-23');
    assert.deepEqual([out.week.count, out.week.total], [3, 24000]);
    assert.deepEqual(out.past_due, { count: 2, total: 15000, tone: 'red' });
    assert.deepEqual(out.badge, { count: 2, tone: 'red' });
  });

  it('amber while the AR holds a payment it has not applied (Q7b)', () => {
    const out = tab(check({ unapplied: true, bills: [bill({ due: '2026-12-14', amt: 600 })] }), '2026-12-16T08:00');
    assert.equal(out.unapplied, true);
    assert.equal(out.past_due.tone, 'amber');
    assert.deepEqual(out.badge, { count: 1, tone: 'amber' });
  });

  it('an old reading: says so, no red, no badge (call A)', () => {
    const out = tab(check({ read: '2026-12-15T18:30', bills: [bill({ due: '2026-12-15', amt: 700 })] }), '2026-12-21T07:00');
    assert.deepEqual([out.reading.old, out.reading.why], [true, 'late']);
    assert.equal(out.past_due.tone, 'grey');
    assert.equal(out.past_due.count, 1);
    assert.equal(out.badge, null);
  });

  it('is not old before the day\'s reading window closes, and is once it has', () => {
    const c = check({ read: '2026-12-15T18:30' });
    assert.equal(tab(c, '2026-12-16T17:59').reading.old, false);
    assert.equal(tab(c, '2026-12-16T18:00').reading.old, true);
    assert.equal(tab(c, '2026-12-19T10:00').reading.old, true); // Saturday: Friday's reading is missing
  });

  it('is old when the daily reading has stopped or failed since the last reading', () => {
    const stopped = tab(check({ read: '2026-12-15T18:30' }), '2026-12-16T08:00',
      { daily: { available: true, stopped: 'refused', failure: null } });
    assert.deepEqual([stopped.reading.old, stopped.reading.why], [true, 'stopped']);
    const failed = tab(check({ read: '2026-12-16T17:30' }), '2026-12-17T17:00',
      { daily: { available: true, stopped: null, failure: { day: '2026-12-17', kind: 'page' } } });
    assert.deepEqual([failed.reading.old, failed.reading.why], [true, 'failed']);
    const off = tab(check({ read: '2026-12-15T18:30' }), '2026-12-16T08:00',
      { daily: { available: false, stopped: 'refused', failure: { day: '2026-12-16' } } });
    assert.equal(off.reading.old, false);
  });

  it('checkboxes not read yet: the reading, but no amounts to pay', () => {
    const out = tab(check({ known: false, bills: [bill({ due: '2026-12-18', amt: 100 })] }), '2026-12-16T08:00');
    assert.equal(out.reading.statement_as_of, '2026-12-14');
    assert.equal(out.known, false);
    assert.equal(out.week, null);
    assert.equal(out.badge, null);
  });

  it('before the first reading: nothing but the empty history', () => {
    const out = arDashboard({ check: { statement: null, payments: null, sivs: [], bills: { not_entered: [] } }, readings: [], now: mnl('2026-12-16T08:00') });
    assert.equal(out.reading, null);
    assert.deepEqual(out.weeks, []);
    assert.equal(out.badge, null);
  });

  it('a bill\'s due date is its earliest line still to pay', () => {
    const lines = [line({ due: '2026-12-14', amt: 300 }), line({ due: '2026-12-21', amt: 900 }),
      line({ due: '2026-12-12', amt: 50, locked: true })];
    const out = tab(check({ bills: [{ ...bill({ due: '2026-12-21', amt: 1200 }), lines }] }), '2026-12-16T08:00');
    assert.equal(out.past_due.count, 1);
  });

  it('billed and paid by week, from the week of the first statement read (Q2, Q11)', () => {
    const sivLines = [
      line({ doc: '2026-12-08', due: '2026-12-15', amt: 10000 }),
      line({ doc: '2026-12-09', due: '2026-12-16', amt: 4000, remainder: true }),     // what an offset left: not new
      line({ doc: '2026-12-10', due: '2026-12-17', amt: 4000, stands_in: ['x'] }),   // re-issued: not new
      line({ doc: '2026-12-10', due: '2026-12-10', amt: -500 }),                      // the truck's credit
      line({ doc: '2026-12-15', due: '2026-12-22', amt: 2500 }),
    ];
    const c = check({ bills: [{ ...bill({ due: '2026-12-22', amt: 2500 }), lines: sivLines }] });
    const documents = [
      { document_no: '1400000001', doc_date: '2026-12-11', reference_no: '700001', assignment_no: '5000001', invoice_amount: '-60.00' },
      { document_no: '0190000001', doc_date: '2026-12-11', reference_no: '700001', assignment_no: '5000001', invoice_amount: '-60.00' }, // the same payment, re-numbered
      { document_no: '0190000002', doc_date: '2026-11-26', reference_no: '700000', assignment_no: '5000001', invoice_amount: '-10.00' },
      { document_no: '9000000001', doc_date: '2026-12-02', reference_no: '9000000001', assignment_no: '0800000099', delivery_no: '800000099', invoice_amount: '30.00' },
    ];
    const out = tab(c, '2026-12-23T08:00', { documents });
    assert.deepEqual(out.weeks, [
      { week: '2026-12-07', billed: 9500, paid: 6000, current: false },
      { week: '2026-12-14', billed: 2500, paid: 0, current: false },
      { week: '2026-12-21', billed: 0, paid: 0, current: true },
    ]);
    assert.deepEqual(out.last_payment, { amount: 6000, doc_date: '2026-12-11' });
  });

  it('the last payment is the newest one, even while the AR still holds it open (Q9)', () => {
    const documents = [
      { document_no: '0190000002', doc_date: '2026-12-11', reference_no: '700002', assignment_no: '5000001', invoice_amount: '-80.00' },
      { document_no: '1400000001', doc_date: '2026-12-15', reference_no: '700003', assignment_no: '5000001', invoice_amount: '-50000.00' },
    ];
    // Held open: its ticked bills are already out of the AR's total, so it is already deducted.
    const held = tab(check({ unapplied: true, bills: [bill({ due: '2026-12-18', amt: 600 })] }), '2026-12-16T08:00', { documents });
    assert.deepEqual(held.last_payment, { amount: 5000000, doc_date: '2026-12-15' });
    // Applied later under a new document number, keeping its Reference No.: still the one payment.
    const renumbered = [...documents, { document_no: '0190000003', doc_date: '2026-12-15', reference_no: '700003', assignment_no: '5000001', invoice_amount: '-50000.00' }];
    const applied = tab(check({ bills: [bill({ due: '2026-12-18', amt: 600 })] }), '2026-12-17T08:00', { documents: renumbered });
    assert.deepEqual(applied.last_payment, { amount: 5000000, doc_date: '2026-12-15' });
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
    for (const k of ['today', 'reading', 'known', 'week', 'past_due', 'badge', 'last_payment', 'weeks']) assert.ok(k in body, k);
  });
});
