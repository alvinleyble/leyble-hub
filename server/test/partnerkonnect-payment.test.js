// Still to pay, a payment on its way, or paid (lib/partnerKonnectPayment.js), as the AR's
// locked checkboxes show it, worked out inside the AR check (lib/partnerKonnectCheck.js).
// Every Delivery No., document number, date and amount here is invented.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { linePayment, billPayment, paymentSummary } = require('../src/lib/partnerKonnectPayment');
const { comparePartnerKonnect, compactCheck } = require('../src/lib/partnerKonnectCheck');

// Two readings, the second the latest.
const READINGS = [
  { id: 1, read_at: '2026-12-03T06:00:00.000Z', outcome: 'read', document_count: 3, offsetting_outcome: 'all', statement_as_of: '2026-12-03' },
  { id: 2, read_at: '2026-12-10T06:41:00.000Z', outcome: 'read', document_count: 3, offsetting_outcome: 'all', statement_as_of: '2026-12-10' },
];
const at = (id) => READINGS.find((r) => r.id === id).read_at;

/** A kept document, as partnerkonnect_documents holds it. Amounts as the database gives them. */
function doc(o) {
  const asg = o.asg ?? (o.dn ? `0${o.dn}` : null);
  return {
    document_no: o.no,
    doc_date: o.date ?? '2026-12-01',
    reference_no: o.ref === undefined ? asg : o.ref,
    assignment_no: asg,
    delivery_no: o.dn ?? null,
    due_date: o.due ?? '2026-12-08',
    invoice_amount: o.amt,
    amount_paid: o.paid ?? '0.00',
    offsetting_amount: o.offset ?? '0.00',
    open_amount: o.open === undefined ? o.amt : o.open,
    checkbox_locked: o.locked === undefined ? null : o.locked,
    first_seen_at: at(o.first ?? o.seen ?? 2),
    last_seen_reading_id: o.seen ?? 2,
    last_seen_at: at(o.seen ?? 2),
  };
}

function siv(id, dn, amount) {
  return {
    id, delivery_no: dn, truck_day: '2026-12-01', truckload_id: 70 + id, due_date: '2026-12-08',
    printed: amount, empties_total: 0, goods_total: 0, deposits_total: 0, taken_off: 0, amount, missing: [],
  };
}

const run = (o) => comparePartnerKonnect({ readings: READINGS, today: '2026-12-11', offsetting: [], sivs: [], ...o });
const paymentOf = (out, dn) => out.sivs.find((s) => s.delivery_no === dn).payment;

describe('one line on the statement as last read', () => {
  const line = (o) => ({ amount: 100000, open_amount: 100000, amount_paid: 0, offsetting_amount: 0, locked: false, ...o });

  it('not locked with an Open Amount: still to pay, that amount', () => {
    assert.deepEqual(linePayment(line({})), { state: 'to_pay', amount: 100000 });
    assert.deepEqual(linePayment(line({ amount_paid: 40000, open_amount: 60000 })), { state: 'to_pay', amount: 60000 },
      'what is left after a part payment');
  });

  it('locked with 0.00 open and nothing applied: a payment on its way, for the whole bill', () => {
    assert.deepEqual(linePayment(line({ locked: true, open_amount: 0 })), { state: 'on_way', amount: 100000 });
  });

  it('locked with an Open Amount still showing: a payment on its way, that amount', () => {
    assert.deepEqual(linePayment(line({ locked: true })), { state: 'on_way', amount: 100000 });
    assert.deepEqual(linePayment(line({ locked: true, amount_paid: 40000, open_amount: 60000 })), { state: 'on_way', amount: 60000 });
  });

  it('locked with 0.00 open and part applied: on its way for the rest', () => {
    assert.deepEqual(linePayment(line({ locked: true, open_amount: 0, amount_paid: 40000 })), { state: 'on_way', amount: 60000 });
  });

  it('0.00 open and an Amount Paid or an Offsetting Amount covering it: paid', () => {
    assert.deepEqual(linePayment(line({ locked: true, open_amount: 0, offsetting_amount: 100000 })), { state: 'paid', amount: 0 });
    assert.deepEqual(linePayment(line({ locked: true, open_amount: 0, amount_paid: 100000 })), { state: 'paid', amount: 0 });
    assert.deepEqual(linePayment(line({ locked: true, open_amount: 0, offsetting_amount: -100000 })), { state: 'paid', amount: 0 },
      'whichever sign the AR writes it with');
  });

  it('unknown: the checkbox never read, no Open Amount kept, or not locked with nothing applied', () => {
    assert.equal(linePayment(line({ locked: null })), null);
    assert.equal(linePayment(line({ locked: undefined })), null);
    assert.equal(linePayment(line({ open_amount: null })), null);
    assert.equal(linePayment(line({ open_amount: 0 })), null);
  });
});

describe('a bill: the lines under one Delivery No.', () => {
  it('still to pay', () => {
    const out = run({ sivs: [siv(1, '819000301', 1000000)], documents: [doc({ no: '5900000301', dn: '819000301', amt: '10000.00', locked: false })] });
    assert.deepEqual(paymentOf(out, '819000301'), { state: 'to_pay', amount: 1000000 });
  });

  it('payment on its way: locked, 0.00 open, neither an amount paid nor an offsetting amount', () => {
    const out = run({ sivs: [siv(1, '819000302', 1000000)], documents: [doc({ no: '5900000302', dn: '819000302', amt: '10000.00', open: '0.00', locked: true })] });
    assert.deepEqual(paymentOf(out, '819000302'), { state: 'on_way', amount: 1000000 });
  });

  it('payment on its way: locked with an open amount still showing', () => {
    const out = run({ sivs: [siv(1, '819000303', 1000000)], documents: [doc({ no: '5900000303', dn: '819000303', amt: '10000.00', locked: true })] });
    assert.deepEqual(paymentOf(out, '819000303'), { state: 'on_way', amount: 1000000 });
  });

  it('paid: locked, and the offsetting amount covers it', () => {
    const out = run({
      sivs: [siv(1, '819000304', 1000000)],
      documents: [doc({ no: '5900000304', dn: '819000304', amt: '10000.00', open: '0.00', offset: '10000.00', locked: true })],
    });
    assert.deepEqual(paymentOf(out, '819000304'), { state: 'paid', amount: null });
  });

  it('paid: it left the statement after being seen with nothing open', () => {
    const out = run({
      sivs: [siv(1, '819000305', 1000000)],
      documents: [doc({ no: '5900000305', dn: '819000305', amt: '10000.00', open: '0.00', seen: 1 })],
    });
    assert.deepEqual(paymentOf(out, '819000305'), { state: 'paid', amount: null });
    assert.equal(out.sivs[0].on_statement, false);
  });

  it('not paid: it left the statement still open (taken back, not paid)', () => {
    const out = run({
      sivs: [siv(1, '819000306', 1000000)],
      documents: [doc({ no: '5900000306', dn: '819000306', amt: '10000.00', seen: 1 })],
    });
    assert.equal(paymentOf(out, '819000306'), null);
  });

  it('unknown: an older reading that never read the checkbox shows nothing', () => {
    const out = run({ sivs: [siv(1, '819000307', 1000000)], documents: [doc({ no: '5900000307', dn: '819000307', amt: '10000.00' })] });
    assert.equal(paymentOf(out, '819000307'), null);
    assert.equal(out.payments.known, false, 'and the summary says the checkboxes were not read');
  });

  it('a credit under the bill is never a bill to pay: the bill decides it, and its amount is the bill\'s', () => {
    const out = run({
      sivs: [siv(1, '819000308', 960000)],
      documents: [
        doc({ no: '5900000308', dn: '819000308', amt: '10000.00', locked: false }),
        doc({ no: '1400000308', dn: '819000308', ref: '', amt: '-400.00', locked: false }),
      ],
    });
    assert.deepEqual(paymentOf(out, '819000308'), { state: 'to_pay', amount: 1000000 });
  });

  it('only a credit on the statement: no label', () => {
    const out = run({
      sivs: [siv(1, '819000309', -40000)],
      documents: [doc({ no: '1400000309', dn: '819000309', ref: '', amt: '-400.00', locked: false })],
    });
    assert.equal(paymentOf(out, '819000309'), null);
  });

  it('what an offset left of a bill is still to pay, beside the original bill the offset covered', () => {
    const out = run({
      sivs: [siv(1, '819000310', 1000000)],
      offsetting: [{ adjustment_no: 'ADJ0000310', clearing_document_no: '1500000310', ara_remarks: '0190000310' }],
      documents: [
        doc({ no: '5900000310', dn: '819000310', amt: '10000.00', open: '0.00', offset: '10000.00', locked: true }),
        doc({ no: '0190000310', dn: '819000310', amt: '2500.00', locked: false }),
      ],
    });
    assert.deepEqual(paymentOf(out, '819000310'), { state: 'to_pay', amount: 250000 });
    assert.equal(out.sivs[0].outcome, 'matches', 'the check\'s outcome is worked out exactly as before');
  });

  it('a bill replaced while open by a new one: the new one decides, and the replaced one is not counted as left open', () => {
    const out = run({
      sivs: [siv(1, '819000311', 900000)],
      documents: [
        doc({ no: '5900000311', dn: '819000311', amt: '10000.00', first: 1, seen: 1 }),
        doc({ no: '5900000312', dn: '819000311', amt: '9000.00', open: '0.00', first: 2, seen: 2, locked: true }),
      ],
    });
    assert.deepEqual(paymentOf(out, '819000311'), { state: 'on_way', amount: 900000 });
    // Then the new bill leaves too, paid.
    const later = run({
      sivs: [siv(1, '819000311', 900000)],
      readings: [...READINGS, { id: 3, read_at: '2026-12-11T06:00:00.000Z', outcome: 'read', document_count: 1, offsetting_outcome: 'all' }],
      documents: [
        doc({ no: '5900000311', dn: '819000311', amt: '10000.00', first: 1, seen: 1 }),
        doc({ no: '5900000312', dn: '819000311', amt: '9000.00', open: '0.00', first: 2, seen: 2, locked: true }),
      ],
    });
    assert.deepEqual(paymentOf(later, '819000311'), { state: 'paid', amount: null });
  });

  it('billPayment with no reading, or no lines, is unknown', () => {
    assert.equal(billPayment([], 2), null);
    assert.equal(billPayment([{ amount: 1, open_amount: 1, locked: false, last_seen_reading_id: 2 }], null), null);
  });
});

describe('the summary', () => {
  // The owner's week, in made-up numbers: two bills ticked for one payment (0.00 open,
  // nothing applied, locked), the payment document still wholly open beside them, one
  // bill still to pay, one paid earlier (offsetting filled), a credit, and a penalty.
  const documents = [
    doc({ no: '5900000401', dn: '819000401', amt: '10000.00', open: '0.00', locked: true }),
    doc({ no: '5900000402', dn: '819000402', amt: '5000.00', open: '0.00', locked: true }),
    doc({ no: '5900000403', dn: '819000403', amt: '7000.00', locked: false }),
    doc({ no: '5900000404', dn: '819000404', amt: '3000.00', open: '0.00', offset: '3000.00', locked: true }),
    doc({ no: '1400000403', dn: '819000403', ref: '', amt: '-500.00', locked: false }),
    doc({ no: '1900000405', asg: 'LPP_26P12_GT', ref: '136905', amt: '120.00', locked: false }),
    doc({ no: '1400000406', asg: '7000999', ref: 'PAY0406', date: '2026-12-09', amt: '-15000.00', locked: true }),
  ];
  const sivs = [siv(1, '819000401', 1000000), siv(2, '819000402', 500000), siv(3, '819000403', 650000)];

  it('counts and totals the bills still to pay and on their way, leaving out credits and payment documents', () => {
    const out = run({ sivs, documents });
    assert.deepEqual(out.payments, {
      known: true,
      to_pay: { count: 1, total: 700000 },
      on_way: { count: 2, total: 1500000 },
      paid: 1,
      payment_documents: [{
        document_no: '1400000406', doc_date: '2026-12-09', amount: 1500000, state: 'on_way',
        bills: { known: false, why: 'not_read' }, // no reading's rows given
      }],
      untied: {
        payments: ['1400000406'], total: 1500000, marked_now: { count: 2, total: 1500000 }, others_tied: false, difference: 0,
      },
    });
    assert.equal(out.statement.statement_as_of, '2026-12-10', 'the statement date it is as of');
    assert.deepEqual(out.bills.not_entered.find((b) => b.delivery_no === '819000404').payment, { state: 'paid', amount: null });
  });

  it('a payment document already applied (0.00 open) is not listed', () => {
    const applied = documents.map((d) => (d.document_no === '1400000406' ? { ...d, open_amount: '0.00' } : d));
    assert.deepEqual(run({ sivs, documents: applied }).payments.payment_documents, []);
  });

  it('the store\'s payment documents never count as bills or others', () => {
    const out = run({ sivs, documents });
    assert.equal(out.bills.others.some((o) => o.document_no === '1400000406'), false);
    assert.equal(out.bills.not_entered.some((b) => b.delivery_no === '7000999'), false);
  });

  it('before the first reading there is no summary', () => {
    assert.equal(run({ sivs, documents: [], readings: [] }).payments, null);
  });

  it('paymentSummary on its own leaves unknown bills out of every count', () => {
    const s = paymentSummary({ bills: [{ payment: null }, { payment: { state: 'to_pay', amount: 5 } }] });
    assert.deepEqual(s.to_pay, { count: 1, total: 5 });
    assert.deepEqual(s.on_way, { count: 0, total: 0 });
  });

  it('List by SIV carries each SIV\'s payment state', () => {
    const out = run({ sivs, documents });
    assert.deepEqual(compactCheck(out.sivs[0]).payment, { state: 'on_way', amount: 1000000 });
  });
});

describe('the check\'s outcomes do not move', () => {
  it('the same statement with and without its checkboxes read gives the same outcomes and totals', () => {
    const sivs = [siv(1, '819000501', 1000000), siv(2, '819000502', 450000)];
    const base = [
      doc({ no: '5900000501', dn: '819000501', amt: '10000.00' }),
      doc({ no: '5900000502', dn: '819000502', amt: '5000.00', open: '0.00' }),
    ];
    const locked = base.map((d, i) => ({ ...d, checkbox_locked: i === 1 }));
    const strip = (out) => ({
      counts: out.counts, pesos: out.pesos,
      sivs: out.sivs.map(({ payment, lines, ...r }) => ({ ...r, lines: lines.map(({ locked: _l, ...l }) => l) })),
    });
    assert.deepEqual(strip(run({ sivs, documents: locked })), strip(run({ sivs, documents: base })));
  });
});

describe('the bills a payment covers, from the readings either side of its first sighting', () => {
  // Three readings; each test says which is the latest.
  const R = [
    { id: 1, read_at: '2026-12-03T06:00:00.000Z', outcome: 'read', document_count: 4, offsetting_outcome: 'all', statement_as_of: '2026-12-03' },
    { id: 2, read_at: '2026-12-10T06:41:00.000Z', outcome: 'read', document_count: 4, offsetting_outcome: 'all', statement_as_of: '2026-12-10' },
    { id: 3, read_at: '2026-12-11T06:41:00.000Z', outcome: 'read', document_count: 4, offsetting_outcome: 'all', statement_as_of: '2026-12-11' },
  ];
  const atR = (id) => R.find((r) => r.id === id).read_at;
  /** A kept document, as partnerkonnect_documents holds it after the readings given. */
  const kept = (o) => ({
    ...doc({ ...o, seen: undefined, first: undefined }),
    first_seen_at: atR(o.first ?? 1),
    first_seen_reading_id: o.first ?? 1,
    last_seen_reading_id: o.seen ?? 2,
    last_seen_at: atR(o.seen ?? 2),
  });
  /** A row as a reading kept it (partnerkonnect_readings.rows): text as the AR shows it. */
  const row = (o) => {
    const asg = o.asg ?? `0${o.dn}`;
    const out = {
      kind: 'document', document_no: o.no, assignment_no: asg, reference_no: o.ref ?? asg, invoice_amount: o.amt,
      amount_paid: '.00', offsetting_amount: '.00', open_amount: o.open ?? o.amt,
    };
    if (o.locked !== undefined) out.locked = o.locked;
    return out;
  };
  const PAY = { no: '1400000601', asg: '7000999', ref: 'PAY0601' };
  const go = (o) => comparePartnerKonnect({ today: '2026-12-11', offsetting: [], sivs: [], ...o });
  const firstPayment = (out) => out.payments.payment_documents[0];

  // Before: three bills to pay. Then two of them marked, and the payment for them.
  const BEFORE = [
    row({ no: '5900000601', dn: '819000601', amt: '10,000.00', locked: false }),
    row({ no: '5900000602', dn: '819000602', amt: '5,000.00', locked: false }),
    row({ no: '5900000603', dn: '819000603', amt: '7,000.00', locked: false }),
  ];
  const AFTER = [
    row({ no: '5900000601', dn: '819000601', amt: '10,000.00', open: '.00', locked: true }),
    row({ no: '5900000602', dn: '819000602', amt: '5,000.00', open: '.00', locked: true }),
    row({ no: '5900000603', dn: '819000603', amt: '7,000.00', locked: false }),
    row({ ...PAY, amt: '-15,000.00', locked: true }),
  ];
  const keptAfter = [
    kept({ no: '5900000601', dn: '819000601', amt: '10000.00', open: '0.00', locked: true }),
    kept({ no: '5900000602', dn: '819000602', amt: '5000.00', open: '0.00', locked: true }),
    kept({ no: '5900000603', dn: '819000603', amt: '7000.00', locked: false }),
    kept({ ...PAY, amt: '-15000.00', locked: true, first: 2 }),
  ];
  const twoReadings = { readings: R.slice(0, 2), documents: keptAfter, readingRows: [{ id: 1, rows: BEFORE }, { id: 2, rows: AFTER }] };

  it('lists the bills that became marked as the payment showed up, with their total: no difference', () => {
    const p = firstPayment(go(twoReadings));
    assert.equal(p.amount, 1500000);
    assert.deepEqual(p.bills, {
      known: true,
      from_read_at: R[0].read_at,
      to_read_at: R[1].read_at,
      lines: [
        { document_no: '5900000601', delivery_no: '819000601', amount: 1000000, now: 'here', now_amount: 1000000, by: null },
        { document_no: '5900000602', delivery_no: '819000602', amount: 500000, now: 'here', now_amount: 500000, by: null },
      ],
      total: 1500000,
      difference: 0,
      now_total: 1500000,
      now_difference: 0,
    });
    assert.equal(go(twoReadings).payments.untied, null, 'every payment is tied to its bills');
  });

  it('the difference, when the bills marked do not add up to the payment', () => {
    const rows = [{ id: 1, rows: BEFORE }, { id: 2, rows: AFTER.map((r) => (r.document_no === PAY.no ? { ...r, invoice_amount: '-15,500.00', open_amount: '-15,500.00' } : r)) }];
    const documents = keptAfter.map((d) => (d.document_no === PAY.no ? { ...d, invoice_amount: '-15500.00', open_amount: '-15500.00' } : d));
    const p = firstPayment(go({ ...twoReadings, documents, readingRows: rows }));
    assert.equal(p.bills.total, 1500000);
    assert.equal(p.bills.difference, 50000, 'the payment is ₱500.00 more than the bills marked for it');
  });

  // The real shape, in made-up numbers: after the payment, the AR takes one covered
  // bill off and puts a smaller line under a new Document No. in its place.
  const THIRD = () => [
    row({ no: '5900000601', dn: '819000601', amt: '10,000.00', open: '.00', locked: true }),
    row({ no: '5900000612', dn: '819000602', amt: '4,000.00', open: '.00', locked: true }),
    row({ no: '5900000603', dn: '819000603', amt: '7,000.00', locked: false }),
    row({ ...PAY, amt: '-15,000.00', locked: true }),
  ];
  const keptThird = (bOpen) => [
    kept({ no: '5900000601', dn: '819000601', amt: '10000.00', open: '0.00', locked: true, seen: 3 }),
    kept({ no: '5900000602', dn: '819000602', amt: '5000.00', open: bOpen, locked: true, seen: 2 }),
    kept({ no: '5900000612', dn: '819000602', amt: '4000.00', open: '0.00', locked: true, first: 3, seen: 3 }),
    kept({ no: '5900000603', dn: '819000603', amt: '7000.00', locked: false, seen: 3 }),
    kept({ ...PAY, amt: '-15000.00', locked: true, first: 2, seen: 3 }),
  ];

  it('the real shape: the list stays, and the payment is larger than the bills marked now', () => {
    const out = go({
      readings: R, documents: keptThird('0.00'),
      readingRows: [{ id: 1, rows: BEFORE }, { id: 2, rows: AFTER }, { id: 3, rows: THIRD() }],
    });
    const p = firstPayment(out);
    assert.deepEqual(p.bills.lines.map((l) => [l.document_no, l.amount]), [['5900000601', 1000000], ['5900000602', 500000]],
      'the same two bills, at what they showed when they were marked');
    assert.equal(p.bills.total, 1500000);
    assert.equal(p.bills.difference, 0, 'they came to the payment exactly');
    const gone = p.bills.lines[1];
    assert.equal(gone.now, 'left', 'the check does not say what took its place (it left with 0.00 open)');
    assert.deepEqual(gone.same_delivery_now, [{ document_no: '5900000612', amount: 400000 }],
      'what the AR shows now under the same Delivery No., as it is');
    assert.equal(p.bills.now_total, null, 'no total of what they show now: one left with nothing said in its place');
    assert.deepEqual(out.payments.on_way, { count: 2, total: 1400000 }, 'the bills marked now come to less than the payment');
    assert.equal(p.amount - out.payments.on_way.total, 100000);
  });

  it('the real shape, where the check says what took the covered line\'s place: the difference is explained', () => {
    const p = firstPayment(go({
      readings: R, documents: keptThird('5000.00'),
      readingRows: [{ id: 1, rows: BEFORE }, { id: 2, rows: AFTER }, { id: 3, rows: THIRD() }],
    }));
    const gone = p.bills.lines.find((l) => l.document_no === '5900000602');
    assert.equal(gone.now, 'replaced');
    assert.deepEqual(gone.by, { document_no: '5900000612', amount: 400000 });
    assert.equal(gone.now_amount, 400000);
    assert.equal(p.bills.difference, 0);
    assert.equal(p.bills.now_total, 1400000);
    assert.equal(p.bills.now_difference, 100000, 'the payment is ₱1,000.00 more than the same bills as the AR shows them now');
  });

  it('cannot tell: the checkboxes were not read in the reading before (an older build)', () => {
    const old = BEFORE.map(({ locked: _l, ...r }) => r);
    const out = go({ ...twoReadings, readingRows: [{ id: 1, rows: old }, { id: 2, rows: AFTER }] });
    assert.deepEqual(firstPayment(out).bills, { known: false, why: 'not_read' });
    assert.deepEqual(out.payments.untied, {
      payments: [PAY.no], total: 1500000, marked_now: { count: 2, total: 1500000 }, others_tied: false, difference: 0,
    }, 'the payment, the bills marked as being paid now, and the difference between them');
  });

  it('cannot tell: one line\'s checkbox read on one side only; a line with no checkbox read on either side is passed over', () => {
    const half = AFTER.map((r) => (r.document_no === '5900000602' ? { ...r, locked: null } : r));
    assert.equal(firstPayment(go({ ...twoReadings, readingRows: [{ id: 1, rows: BEFORE }, { id: 2, rows: half }] })).bills.why, 'not_read');
    const penalty = { kind: 'document', document_no: '1900000609', assignment_no: 'LPP_26P12_GT', reference_no: '1369', invoice_amount: '120.00', amount_paid: '.00', offsetting_amount: '.00', open_amount: '120.00' };
    const p = firstPayment(go({ ...twoReadings, readingRows: [{ id: 1, rows: [...BEFORE, penalty] }, { id: 2, rows: [...AFTER, penalty] }] }));
    assert.equal(p.bills.known, true);
  });

  it('cannot tell: the payment was on the AR from the first reading', () => {
    const out = go({ readings: R.slice(0, 1), documents: keptAfter.map((d) => ({ ...d, last_seen_reading_id: 1, first_seen_reading_id: 1, first_seen_at: R[0].read_at })), readingRows: [{ id: 1, rows: AFTER }] });
    assert.deepEqual(firstPayment(out).bills, { known: false, why: 'first_reading' });
  });

  it('cannot tell: two payments first showed in the same reading', () => {
    const PAY2 = { no: '1400000602', asg: '7000999', ref: 'PAY0602' };
    const after = [...AFTER, row({ ...PAY2, amt: '-2,000.00', locked: true })];
    const documents = [...keptAfter, kept({ ...PAY2, amt: '-2000.00', locked: true, first: 2 })];
    const out = go({ readings: R.slice(0, 2), documents, readingRows: [{ id: 1, rows: BEFORE }, { id: 2, rows: after }] });
    const [a, b] = out.payments.payment_documents;
    assert.deepEqual(a.bills, { known: false, why: 'with_other_payment', with: [PAY2.no] });
    assert.deepEqual(b.bills, { known: false, why: 'with_other_payment', with: [PAY.no] });
    assert.deepEqual(out.payments.untied, {
      payments: [PAY.no, PAY2.no], total: 1700000, marked_now: { count: 2, total: 1500000 }, others_tied: false, difference: 200000,
    });
  });

  it('cannot tell: a line first showed on the AR already marked and not paid', () => {
    const after = [...AFTER, row({ no: '5900000604', dn: '819000604', amt: '3,000.00', open: '.00', locked: true })];
    const out = go({ ...twoReadings, readingRows: [{ id: 1, rows: BEFORE }, { id: 2, rows: after }] });
    assert.deepEqual(firstPayment(out).bills, { known: false, why: 'came_marked' });
    // Already paid as it first showed (offset in full): not a line waiting on a payment.
    const paid = [...AFTER, { ...row({ no: '5900000605', dn: '819000605', amt: '3,000.00', open: '.00', locked: true }), offsetting_amount: '3,000.00' }];
    assert.equal(firstPayment(go({ ...twoReadings, readingRows: [{ id: 1, rows: BEFORE }, { id: 2, rows: paid }] })).bills.known, true);
  });

  it('cannot tell: nothing became marked between the two readings', () => {
    const marked = BEFORE.map((r) => ({ ...r, locked: true, open_amount: '.00' }));
    const out = go({ ...twoReadings, readingRows: [{ id: 1, rows: marked }, { id: 2, rows: AFTER }] });
    assert.deepEqual(firstPayment(out).bills, { known: false, why: 'none_marked' });
  });

  it('a bill marked in a later reading, with no new payment beside it, is tied to no payment', () => {
    const third = AFTER.map((r) => (r.document_no === '5900000603' ? { ...r, locked: true, open_amount: '.00' } : r));
    const documents = keptAfter.map((d) => ({
      ...d, last_seen_reading_id: 3, last_seen_at: R[2].read_at,
      ...(d.document_no === '5900000603' ? { checkbox_locked: true, open_amount: '0.00' } : {}),
    }));
    const out = go({ readings: R, documents, readingRows: [{ id: 1, rows: BEFORE }, { id: 2, rows: AFTER }, { id: 3, rows: third }] });
    const p = firstPayment(out);
    assert.deepEqual(p.bills.lines.map((l) => l.document_no), ['5900000601', '5900000602'], 'its own two only');
    assert.deepEqual(out.payments.on_way, { count: 3, total: 2200000 }, 'and the bill is among those marked as being paid now');
    assert.equal(out.payments.untied, null);
  });

  it('a payment the app cannot tie, beside one it can: the bills tied to the other are left out of the comparison', () => {
    const PAY2 = { no: '1400000603', asg: '7000999', ref: 'PAY0603' };
    const third = [
      ...AFTER.map((r) => (r.document_no === '5900000603' ? { ...r, locked: true, open_amount: '.00' } : r)),
      row({ ...PAY2, amt: '-7,000.00', locked: true }),
    ];
    // The third reading did not read checkboxes for the bill marked with the second payment.
    const unread = third.map((r) => (r.document_no === '5900000603' ? { ...r, locked: undefined } : r));
    const documents = [
      ...keptAfter.map((d) => ({ ...d, last_seen_reading_id: 3, last_seen_at: R[2].read_at })),
      kept({ ...PAY2, amt: '-7000.00', locked: true, first: 3, seen: 3 }),
    ].map((d) => (d.document_no === '5900000603' ? { ...d, checkbox_locked: true, open_amount: '0.00' } : d));
    const out = go({ readings: R, documents, readingRows: [{ id: 1, rows: BEFORE }, { id: 2, rows: AFTER }, { id: 3, rows: unread }] });
    const [first, second] = out.payments.payment_documents;
    assert.equal(first.bills.known, true);
    assert.deepEqual(second.bills, { known: false, why: 'not_read' });
    assert.deepEqual(out.payments.untied, {
      payments: [PAY2.no], total: 700000, marked_now: { count: 1, total: 700000 }, others_tied: true, difference: 0,
    });
  });
});
