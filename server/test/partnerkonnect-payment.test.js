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
      payment_documents: [{ document_no: '1400000406', doc_date: '2026-12-09', amount: 1500000, state: 'on_way' }],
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
