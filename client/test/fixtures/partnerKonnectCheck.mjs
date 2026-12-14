// An invented PartnerKonnect check, worked out by the server's own rule
// (server/src/lib/partnerKonnectCheck.js), so the screens are tested on the real shape.
// Every Delivery No., document number, date and amount here is invented.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { comparePartnerKonnect } = require('../../../server/src/lib/partnerKonnectCheck.js');

const READ_AT = '2026-12-11T06:41:00.000Z'; // 2:41 PM in Manila

export function siv(id, o) {
  const empties = o.empties ?? 0;
  const goods = o.goods ?? 0;
  const deposits = o.deposits ?? 0;
  return {
    id,
    delivery_no: o.dn,
    truck_day: o.truck ?? '2026-12-01',
    truckload_id: 900 + id,
    due_date: o.due === undefined ? '2026-12-08' : o.due,
    printed: o.printed === undefined ? o.amount : o.printed,
    empties_total: empties,
    goods_total: goods,
    deposits_total: deposits,
    taken_off: empties + goods + deposits,
    amount: o.amount,
    missing: o.missing ?? [],
  };
}

export function doc(no, o) {
  const asg = o.asg ?? `0${o.dn}`;
  return {
    document_no: no,
    doc_date: o.date ?? '2026-12-01',
    reference_no: o.ref === undefined ? asg : o.ref,
    assignment_no: asg,
    delivery_no: o.dn ?? null,
    due_date: o.due ?? '2026-12-08',
    invoice_amount: o.amt,
    // Paying (migration 067): given only where a test asks for it.
    ...(o.open !== undefined ? { open_amount: o.open } : {}),
    ...(o.paid !== undefined ? { amount_paid: o.paid } : {}),
    ...(o.offset !== undefined ? { offsetting_amount: o.offset } : {}),
    ...(o.locked !== undefined ? { checkbox_locked: o.locked } : {}),
    first_seen_at: READ_AT,
    last_seen_reading_id: 1,
    last_seen_at: READ_AT,
  };
}

export const SIVS = [
  siv(1, { dn: '819000111', amount: 1456000 }),
  siv(2, { dn: '819000122', truck: '2026-12-02', due: '2026-12-09', printed: 2225357, empties: 450000, goods: 28741, deposits: 15000, amount: 1731616 }),
  siv(3, { dn: '819000133', truck: '2026-12-03', due: '2026-12-10', amount: 1126021 }),
  siv(4, { dn: '819000144', truck: '2026-12-06', due: '2026-12-21', amount: 845000 }),
  siv(5, { dn: '819000156', truck: '2026-12-08', due: '2026-12-15', amount: 984000 }),
  siv(6, { dn: '819000188', truck: '2026-12-10', due: '2026-12-17', printed: null, amount: null, missing: ['printed_total'] }),
  siv(7, { dn: '819000199', truck: '2026-12-09', due: '2026-12-16', amount: 3120000 }),
  siv(8, { dn: '819000200', truck: '2026-12-10', due: '2026-12-17', amount: 500000 }),
];

export const DOCUMENTS = [
  doc('5900000111', { dn: '819000111', amt: '14560.00' }),
  doc('5900000122', { dn: '819000122', date: '2026-12-02', due: '2026-12-09', amt: '21816.16' }),
  doc('5900000133', { dn: '819000133', date: '2026-12-03', due: '2026-12-10', amt: '15153.48' }),
  doc('1400000133', { dn: '819000133', ref: '', date: '2026-12-04', due: '2026-12-04', amt: '-3893.27' }),
  doc('5900000144', { dn: '819000144', date: '2026-12-06', due: '2026-12-13', amt: '8450.00' }),
  doc('5900000165', { dn: '819000165', date: '2026-12-08', due: '2026-12-15', amt: '9840.00' }),
  doc('5900000177', { dn: '819000177', date: '2026-12-09', due: '2026-12-16', amt: '6240.00' }),
  doc('1400000177', { dn: '819000177', ref: '', date: '2026-12-10', due: '2026-12-10', amt: '-240.00' }),
  doc('5900000188', { dn: '819000188', date: '2026-12-10', due: '2026-12-17', amt: '12480.00' }),
  doc('5900000199', { dn: '819000199', date: '2026-12-09', due: '2026-12-16', amt: '31250.00' }),
  doc('1900000901', { asg: 'LPP_26P11_GT', ref: '136901', date: '2026-12-04', due: '2026-12-04', amt: '1250.00' }),
  doc('1900000902', { asg: '26P12 VIP', ref: '136902', date: '2026-12-05', due: '2026-12-05', amt: '-6552.76' }),
  // The store's own payment: stays out.
  doc('1900000903', { asg: '0507000123', dn: '507000123', ref: '136903', date: '2026-12-05', amt: '-50000.00' }),
];

// One reading, with the Offsetting Summary read whole.
export const READINGS = [{
  id: 1, read_at: READ_AT, outcome: 'read', document_count: DOCUMENTS.length, statement_as_of: '2026-12-11',
  offsetting_outcome: 'all',
}];

const work = ({ sivs = SIVS, documents = DOCUMENTS, offsetting = [], readings = READINGS } = {}) => comparePartnerKonnect({
  sivs, documents, offsetting, readings, today: '2026-12-11',
});

/** GET /partnerkonnect/check's answer for these inputs: the bar and the list. */
export function checkOf(inputs) {
  const { sivs, ...answer } = work(inputs);
  return answer;
}

/** Each SIV's outcome for these inputs, as GET /incoming/sivs carries it in `pk_check`. */
export const sivOutcomesOf = (inputs) => work(inputs).sivs;

export const CHECK = checkOf();

/** The same statement with no SIV in the app at all. */
export const CHECK_NOTHING_ENTERED = checkOf({ sivs: [] });

export const READ_TIME = READ_AT;
