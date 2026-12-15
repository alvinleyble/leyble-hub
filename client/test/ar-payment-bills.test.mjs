// The bills a payment covers, on the AR check (PartnerKonnectCheckList.jsx), worked out
// by the server's own rule (server/src/lib/partnerKonnectPayment.js, paymentBills) from
// the readings either side of the payment's first sighting. Every Delivery No., document
// number, payment number and amount here is invented.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { render, React } from './render.mjs';

const require = createRequire(import.meta.url);
const { comparePartnerKonnect } = require('../../server/src/lib/partnerKonnectCheck.js');
const PartnerKonnectCheckList = (await import('../src/pages/incoming/partnerkonnect/PartnerKonnectCheckList.jsx')).default;

const $ = (root, id) => root.querySelector(`[data-testid="${id}"]`);
const $$ = (root, id) => [...root.querySelectorAll(`[data-testid="${id}"]`)];

const READINGS = [
  { id: 1, read_at: '2026-12-03T06:00:00.000Z', outcome: 'read', document_count: 4, offsetting_outcome: 'all', statement_as_of: '2026-12-03' },
  { id: 2, read_at: '2026-12-10T06:41:00.000Z', outcome: 'read', document_count: 4, offsetting_outcome: 'all', statement_as_of: '2026-12-10' },
  { id: 3, read_at: '2026-12-11T06:41:00.000Z', outcome: 'read', document_count: 4, offsetting_outcome: 'all', statement_as_of: '2026-12-11' },
];
const at = (id) => READINGS[id - 1].read_at;
const PAY = { no: '1400000701', asg: '7000999', ref: 'PAY0701' };

const kept = (o) => {
  const asg = o.asg ?? `0${o.dn}`;
  return {
    document_no: o.no, doc_date: '2026-12-09', reference_no: o.ref ?? asg, assignment_no: asg,
    delivery_no: o.dn ?? null, due_date: '2026-12-16', invoice_amount: o.amt, amount_paid: '0.00',
    offsetting_amount: '0.00', open_amount: o.open ?? o.amt, checkbox_locked: o.locked ?? null,
    first_seen_at: at(o.first ?? 1), first_seen_reading_id: o.first ?? 1,
    last_seen_reading_id: o.seen ?? 2, last_seen_at: at(o.seen ?? 2),
  };
};
const row = (o) => {
  const asg = o.asg ?? `0${o.dn}`;
  const out = {
    kind: 'document', document_no: o.no, assignment_no: asg, reference_no: o.ref ?? asg, invoice_amount: o.amt,
    amount_paid: '.00', offsetting_amount: '.00', open_amount: o.open ?? o.amt,
  };
  if (o.locked !== undefined) out.locked = o.locked;
  return out;
};

const BEFORE = [
  row({ no: '5900000701', dn: '819000701', amt: '10,000.00', locked: false }),
  row({ no: '5900000702', dn: '819000702', amt: '5,000.00', locked: false }),
  row({ no: '5900000703', dn: '819000703', amt: '7,000.00', locked: false }),
];
const AFTER = [
  row({ no: '5900000701', dn: '819000701', amt: '10,000.00', open: '.00', locked: true }),
  row({ no: '5900000702', dn: '819000702', amt: '5,000.00', locked: true }),
  row({ no: '5900000703', dn: '819000703', amt: '7,000.00', locked: false }),
  row({ ...PAY, amt: '-15,000.00', locked: true }),
];

const checkOf = (o) => {
  const { sivs, ...answer } = comparePartnerKonnect({ today: '2026-12-11', offsetting: [], sivs: [], ...o });
  return answer;
};

/** A payment with its bills, no difference. */
const TIED = checkOf({
  readings: READINGS.slice(0, 2),
  documents: [
    kept({ no: '5900000701', dn: '819000701', amt: '10000.00', open: '0.00', locked: true }),
    kept({ no: '5900000702', dn: '819000702', amt: '5000.00', locked: true }),
    kept({ no: '5900000703', dn: '819000703', amt: '7000.00', locked: false }),
    kept({ ...PAY, amt: '-15000.00', locked: true, first: 2 }),
  ],
  readingRows: [{ id: 1, rows: BEFORE }, { id: 2, rows: AFTER }],
});

/** The same payment after the AR replaced one of its bills by a smaller line. */
const REPLACED = checkOf({
  readings: READINGS,
  documents: [
    kept({ no: '5900000701', dn: '819000701', amt: '10000.00', open: '0.00', locked: true, seen: 3 }),
    kept({ no: '5900000702', dn: '819000702', amt: '5000.00', locked: true, seen: 2 }),
    kept({ no: '5900000712', dn: '819000702', amt: '4000.00', locked: true, first: 3, seen: 3 }),
    kept({ no: '5900000703', dn: '819000703', amt: '7000.00', locked: false, seen: 3 }),
    kept({ ...PAY, amt: '-15000.00', locked: true, first: 2, seen: 3 }),
  ],
  readingRows: [{ id: 1, rows: BEFORE }, { id: 2, rows: AFTER }, { id: 3, rows: [] }],
});

/** The same payment where the reading before read no checkbox. */
const CANT_TIE = checkOf({
  readings: READINGS.slice(0, 2),
  documents: [
    kept({ no: '5900000701', dn: '819000701', amt: '10000.00', open: '0.00', locked: true }),
    kept({ no: '5900000702', dn: '819000702', amt: '5000.00', locked: true }),
    kept({ no: '5900000703', dn: '819000703', amt: '7000.00', locked: false }),
    kept({ ...PAY, amt: '-15500.00', locked: true, first: 2 }),
  ],
  readingRows: [{ id: 1, rows: BEFORE.map(({ locked: _l, ...r }) => r) }, { id: 2, rows: AFTER }],
});

const show = (check) => render(React.createElement(PartnerKonnectCheckList, { check, onBack: () => {} }));

test('a payment with its bills: each Delivery No. and amount, their total, and the same as the payment', () => {
  const r = show(TIED);
  assert.match($(r.container, 'pk-payments-document').textContent, /^Payment 1400000701 of ₱15,000\.00, dated Dec 9, 2026: Payment on its way$/);
  const bills = $$(r.container, 'pk-payment-bill').map((b) => b.textContent);
  assert.deepEqual(bills, ['Delivery No. 819000701₱10,000.00', 'Delivery No. 819000702₱5,000.00']);
  assert.equal($(r.container, 'pk-payment-bills-total').textContent, '₱15,000.00');
  assert.equal($(r.container, 'pk-payment-difference').textContent, 'The payment comes to the same as these bills.');
  assert.match($(r.container, 'pk-payment-bills').textContent, /between the readings of Dec 3, 2026 and Dec 10, 2026/);
  assert.equal($(r.container, 'pk-payment-now-total'), null, 'nothing has changed since');
  assert.equal($(r.container, 'pk-payments-untied'), null);
  r.unmount();
});

test('a difference explained: the AR replaced a covered bill by a smaller line', () => {
  const r = show(REPLACED);
  const now = $$(r.container, 'pk-payment-bill-now').map((b) => b.textContent);
  assert.deepEqual(now, ['No longer on the AR. In its place: 5900000712, ₱4,000.00.']);
  assert.equal($(r.container, 'pk-payment-bills-total').textContent, '₱15,000.00', 'the bills as they were marked');
  assert.equal($(r.container, 'pk-payment-difference').textContent, 'The payment comes to the same as these bills.');
  assert.equal($(r.container, 'pk-payment-now-total').textContent, '₱14,000.00');
  assert.equal($(r.container, 'pk-payment-now-difference').textContent,
    'The payment is ₱1,000.00 more than the same bills on the AR now. When they were marked, they came to the payment exactly.');
  r.unmount();
});

test('a covered bill gone with nothing the check says took its place: what the AR shows under its Delivery No., as it is', () => {
  const after = AFTER.map((x) => (x.document_no === '5900000702' ? { ...x, open_amount: '.00' } : x));
  const check = checkOf({
    readings: READINGS,
    documents: [
      kept({ no: '5900000701', dn: '819000701', amt: '10000.00', open: '0.00', locked: true, seen: 3 }),
      kept({ no: '5900000702', dn: '819000702', amt: '5000.00', open: '0.00', locked: true, seen: 2 }),
      kept({ no: '5900000712', dn: '819000702', amt: '4000.00', open: '0.00', locked: true, first: 3, seen: 3 }),
      kept({ no: '5900000703', dn: '819000703', amt: '7000.00', locked: false, seen: 3 }),
      kept({ ...PAY, amt: '-15000.00', locked: true, first: 2, seen: 3 }),
    ],
    readingRows: [{ id: 1, rows: BEFORE }, { id: 2, rows: after }, { id: 3, rows: [] }],
  });
  const view = show(check);
  assert.deepEqual($$(view.container, 'pk-payment-bill-now').map((b) => b.textContent),
    ['No longer on the AR. Under the same Delivery No. the AR now shows 5900000712, ₱4,000.00.']);
  assert.equal($(view.container, 'pk-payment-now-total'), null);
  assert.match($(view.container, 'pk-payment-left').textContent, /cannot tell what took its place/);
  view.unmount();
});

test('a payment the app cannot tie to bills: it says so, and still compares it with the bills marked now', () => {
  const r = show(CANT_TIE);
  assert.ok($(r.container, 'pk-payments-document'), 'the payment is still shown');
  assert.equal($(r.container, 'pk-payment-cant-tie').textContent,
    'The app cannot tell which bills this payment covers: the readings either side of the day it first showed did not read which bills were marked.');
  assert.equal($(r.container, 'pk-payment-bills'), null, 'no list it cannot stand behind');
  const untied = $(r.container, 'pk-payments-untied').textContent;
  assert.match(untied, /Marked as being paid now2 bills · ₱15,000\.00/);
  assert.match(untied, /Payment 1400000701₱15,500\.00/);
  assert.equal($(r.container, 'pk-payments-untied-difference').textContent,
    'Payment 1400000701 is ₱500.00 more than the bills marked as being paid now.');
  r.unmount();
});

test('an answer from a server before this change (no bills on a payment) shows the payment as before', () => {
  const old = {
    ...TIED,
    payments: { ...TIED.payments, untied: undefined, payment_documents: TIED.payments.payment_documents.map(({ bills: _b, ...d }) => d) },
  };
  const r = show(old);
  assert.ok($(r.container, 'pk-payments-document'));
  assert.equal($(r.container, 'pk-payment-bills'), null);
  assert.equal($(r.container, 'pk-payment-cant-tie'), null);
  r.unmount();
});
