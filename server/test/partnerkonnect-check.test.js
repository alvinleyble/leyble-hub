// The PartnerKonnect check (lib/partnerKonnectCheck.js): what PartnerKonnect asks for
// each SIV against what the app works out it should ask, from every reading kept.
// Every Delivery No., document number, date and amount here is invented.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { comparePartnerKonnect, addBusinessDays, manilaDay, SMALL_GAP } = require('../src/lib/partnerKonnectCheck');

// ── Invented inputs ───────────────────────────────────────────────────────────

let nextId = 1;
/** A live SIV as GET /incoming/sivs lists it. Money in centavos. */
function siv(o = {}) {
  const id = o.id ?? nextId++;
  return {
    id,
    delivery_no: o.dn ?? '819000100',
    truck_day: o.truck ?? '2026-12-01',
    truckload_id: o.truckload ?? 70 + id,
    due_date: o.due === undefined ? '2026-12-08' : o.due,
    printed: o.printed ?? (o.amount ?? 1000000),
    empties_total: o.empties ?? 0,
    goods_total: o.goods ?? 0,
    deposits_total: o.deposits ?? 0,
    taken_off: (o.empties ?? 0) + (o.goods ?? 0) + (o.deposits ?? 0),
    amount: o.amount === undefined ? 1000000 : o.amount,
    missing: o.missing ?? [],
    voided_at: o.voided_at,
  };
}

const readAtOf = (readingId) => READINGS.find((r) => r.id === readingId).read_at;

/** A kept document, as partnerkonnect_documents holds it: last seen in reading `seen`, first in `first`. */
function doc(o = {}) {
  const asg = o.asg ?? (o.dn ? `0${o.dn}` : null);
  return {
    document_no: o.no,
    doc_date: o.date ?? '2026-12-01',
    reference_no: o.ref === undefined ? asg : o.ref,
    assignment_no: asg,
    delivery_no: o.dn ?? null,
    due_date: o.due ?? '2026-12-08',
    invoice_amount: o.amt,
    first_seen_at: readAtOf(o.first ?? o.seen ?? 2),
    last_seen_reading_id: o.seen ?? 2,
    last_seen_at: readAtOf(o.seen ?? 2),
  };
}

// Two readings: the 3rd of December and the 10th (the latest), both with lines, and both
// with the Offsetting Summary read whole.
const READINGS = [
  { id: 1, read_at: '2026-12-03T06:00:00.000Z', outcome: 'read', document_count: 4, offsetting_outcome: 'all' },
  { id: 2, read_at: '2026-12-10T06:41:00.000Z', outcome: 'read', document_count: 6, offsetting_outcome: 'all' },
];
const TODAY = '2026-12-11';

const run = (o) => comparePartnerKonnect({ readings: READINGS, today: TODAY, offsetting: [], documents: [], sivs: [], ...o });
const only = (out) => {
  assert.equal(out.sivs.length, 1);
  return out.sivs[0];
};

// ── Days ──────────────────────────────────────────────────────────────────────

describe('days', () => {
  it('three business days after the truck came, across a weekend', () => {
    assert.equal(addBusinessDays('2026-12-01', 3), '2026-12-04', 'Tuesday → Friday');
    assert.equal(addBusinessDays('2026-12-04', 3), '2026-12-09', 'Friday → Wednesday, over Saturday and Sunday');
    assert.equal(addBusinessDays('2026-12-05', 3), '2026-12-09', 'a Saturday truck counts from Monday');
  });

  it('a reading\'s day is its Manila day', () => {
    assert.equal(manilaDay('2026-12-08T15:59:00Z'), '2026-12-08');
    assert.equal(manilaDay('2026-12-08T16:00:00Z'), '2026-12-09', 'midnight in Manila');
  });
});

// ── An SIV with lines ─────────────────────────────────────────────────────────

describe('an SIV with lines', () => {
  it('matches on the amount and the due date', () => {
    const r = only(run({
      sivs: [siv({ dn: '819000101', amount: 1456000, due: '2026-12-08' })],
      documents: [doc({ no: '5900000001', dn: '819000101', amt: '14560.00', due: '2026-12-08' })],
    }));
    assert.equal(r.outcome, 'matches');
    assert.equal(r.pk_total, 1456000);
    assert.equal(r.gap, 0);
    assert.equal(r.due_gap_days, 0);
    assert.equal(r.reading_at, READINGS[1].read_at);
  });

  it('differs on the amount only', () => {
    const r = only(run({
      sivs: [siv({ dn: '819000102', amount: 1000000 })],
      documents: [doc({ no: '5900000002', dn: '819000102', amt: '10250.00' })],
    }));
    assert.equal(r.outcome, 'differs');
    assert.equal(r.amount_differs, true);
    assert.equal(r.due_differs, false);
    assert.equal(r.gap, 25000, 'PartnerKonnect asks ₱250.00 more');
  });

  it('differs on the due date only, in days with its direction', () => {
    const r = only(run({
      sivs: [siv({ dn: '819000103', due: '2026-12-16' })],
      documents: [doc({ no: '5900000003', dn: '819000103', amt: '10000.00', due: '2026-12-08' })],
    }));
    assert.equal(r.outcome, 'differs');
    assert.equal(r.amount_differs, false);
    assert.equal(r.due_differs, true);
    assert.equal(r.due_gap_days, -8, 'due 8 days earlier on PartnerKonnect');
  });

  it('differs on both', () => {
    const r = only(run({
      sivs: [siv({ dn: '819000104', amount: 1000000, due: '2026-12-08' })],
      documents: [doc({ no: '5900000004', dn: '819000104', amt: '9000.00', due: '2026-12-10' })],
    }));
    assert.equal(r.outcome, 'differs');
    assert.equal(r.gap, -100000, 'PartnerKonnect asks less');
    assert.equal(r.due_gap_days, 2);
  });

  it('a separate credit line under the same Delivery No. brings the total to a match', () => {
    const r = only(run({
      sivs: [siv({ dn: '819000105', amount: 1126021 })],
      documents: [
        doc({ no: '5900000005', dn: '819000105', amt: '15153.48' }),
        doc({ no: '1400000005', dn: '819000105', ref: '', date: '2026-12-04', due: '2026-12-04', amt: '-3893.27' }),
      ],
    }));
    assert.equal(r.outcome, 'matches');
    assert.equal(r.pk_total, 1515348 - 389327);
    assert.equal(r.pk_due_date, '2026-12-08', 'the due date is the SIV\'s own line\'s, not the credit\'s');
  });

  it('a credit read later, after the SIV\'s own line left the statement, still joins it', () => {
    const r = only(run({
      sivs: [siv({ dn: '819000106', amount: 500000 })],
      documents: [
        doc({ no: '5900000006', dn: '819000106', amt: '8000.00', seen: 1 }),
        doc({ no: '1400000006', dn: '819000106', ref: '', date: '2026-12-09', amt: '-3000.00', seen: 2 }),
      ],
    }));
    assert.equal(r.outcome, 'matches');
    assert.equal(r.on_statement, true, 'its credit is on the statement as last read');
    assert.equal(r.reading_at, READINGS[1].read_at, 'it rests on the reading that showed the credit');
  });

  it('a remainder line an offset left is not counted; the original bill stands', () => {
    const out = run({
      sivs: [siv({ dn: '819000107', amount: 2000000 })],
      documents: [
        doc({ no: '5900000007', dn: '819000107', amt: '20000.00', seen: 1 }),
        doc({ no: '5900000077', dn: '819000107', date: '2026-12-09', amt: '4500.00', seen: 2 }),
      ],
      offsetting: [{ adjustment_no: 'ADJ0001', clearing_document_no: '1900000001', ara_remarks: '5900000077' }],
    });
    const r = only(out);
    assert.equal(r.outcome, 'matches');
    assert.equal(r.pk_total, 2000000);
    assert.equal(r.lines.find((l) => l.document_no === '5900000077').remainder, true);
  });

  it('ARA Remarks may name the remainder without its leading zero, among other words', () => {
    const r = only(run({
      sivs: [siv({ dn: '819000108', amount: 2000000 })],
      documents: [
        doc({ no: '5900000008', dn: '819000108', amt: '20000.00', seen: 1 }),
        doc({ no: '0590000088', dn: '819000108', date: '2026-12-09', amt: '4500.00' }),
      ],
      offsetting: [{ adjustment_no: 'ADJ0002', ara_remarks: 'New doc 590000088' }],
    }));
    assert.equal(r.outcome, 'matches');
  });

  it('a Delivery No. with only a remainder line is "Can\'t compare yet", with its own words', () => {
    const out = run({
      sivs: [siv({ dn: '819000109', amount: 2000000 })],
      documents: [doc({ no: '5900000099', dn: '819000109', amt: '4500.00' })],
      offsetting: [{ adjustment_no: 'ADJ0003', ara_remarks: '5900000099' }],
    });
    const r = only(out);
    assert.equal(r.outcome, 'cant_compare');
    assert.equal(r.why, 'only_remainder');
    assert.equal(r.pk_total, undefined, 'no total is offered');
    assert.equal(r.reading_at, READINGS[1].read_at);
    assert.deepEqual(out.bills.cant_compare.map((b) => b.delivery_no), ['819000109'], 'listed, not left out');
    assert.equal(out.counts.cant_compare, 1);
    assert.equal(out.counts.checked, 0, 'and not among the checked bills');
    assert.equal(out.pesos, null);
  });

  it('a Delivery No. with only a credit under it, no line of its own, is "Can\'t compare yet" too', () => {
    const out = run({
      sivs: [siv({ dn: '819000115', amount: 2000000 })],
      documents: [doc({ no: '1400000115', dn: '819000115', ref: '', amt: '-300.00' })],
    });
    const r = only(out);
    assert.equal(r.outcome, 'cant_compare');
    assert.equal(r.why, 'no_own_line');
    assert.equal(r.pk_total, undefined, 'a credit alone is not what PartnerKonnect asks for the bill');
    assert.deepEqual(out.bills.cant_compare.map((b) => b.delivery_no), ['819000115']);
  });

  describe('naming the reason, only when PartnerKonnect asks more', () => {
    const parts = { printed: 7306971, empties: 2000000, goods: 26164, deposits: 12400 };
    const shouldAsk = parts.printed - parts.empties - parts.goods - parts.deposits;
    const withGap = (gap, o = parts) => only(run({
      sivs: [siv({ dn: '819000110', ...o, amount: o.printed - (o.empties || 0) - (o.goods || 0) - (o.deposits || 0) })],
      documents: [doc({ no: '5900000010', dn: '819000110', amt: ((o.printed - (o.empties || 0) - (o.goods || 0) - (o.deposits || 0) + gap) / 100).toFixed(2) })],
    }));

    it('the gap equals the empties', () => assert.equal(withGap(parts.empties).reason, 'empties'));
    it('the gap equals the BO and cancelled goods', () => assert.equal(withGap(parts.goods).reason, 'goods'));
    it('the gap equals their deposits', () => assert.equal(withGap(parts.deposits).reason, 'deposits'));
    it('the gap equals everything taken off', () => {
      const r = withGap(parts.empties + parts.goods + parts.deposits);
      assert.equal(r.reason, 'taken_off');
      assert.equal(r.pk_total, parts.printed, 'PartnerKonnect asks the printed Total');
    });
    // Everything taken off, whichever two parts the SIV has: PartnerKonnect asks the printed Total.
    for (const [name, o] of [
      ['the BO and cancelled goods and their deposits, no empties', { printed: 2225357, goods: 28741, deposits: 15000 }],
      ['the empties and the BO and cancelled goods, no deposits', { printed: 2225357, empties: 450000, goods: 28741 }],
      ['the empties and the deposits', { printed: 2225357, empties: 450000, deposits: 15000 }],
    ]) {
      it(`the gap equals everything taken off: ${name}`, () => {
        const r = withGap((o.empties || 0) + (o.goods || 0) + (o.deposits || 0), o);
        assert.equal(r.reason, 'taken_off');
        assert.equal(r.pk_total, o.printed);
        assert.deepEqual(
          [r.working.empties_total, r.working.goods_total, r.working.deposits_total],
          [o.empties || 0, o.goods || 0, o.deposits || 0],
          'the working says which parts are not zero'
        );
      });
    }
    it('a gap equal to none of them is not named', () => assert.equal(withGap(12345).reason, null));
    it('PartnerKonnect asking less is not named', () => {
      const r = withGap(-parts.empties);
      assert.equal(r.outcome, 'differs');
      assert.equal(r.reason, null);
    });
    it('everything taken off is not named when only one part is not zero', () => {
      const r = withGap(2000000, { printed: 7306971, empties: 2000000 });
      assert.equal(r.reason, 'empties');
    });
    it('two parts of the same size: never a guess', () => {
      const r = withGap(12400, { printed: 7306971, empties: 12400, deposits: 12400 });
      assert.equal(r.reason, null);
    });
    it('the working is always there', () => {
      const r = withGap(parts.empties);
      assert.deepEqual(r.working, {
        printed: parts.printed, empties_total: parts.empties, goods_total: parts.goods,
        deposits_total: parts.deposits, taken_off: parts.empties + parts.goods + parts.deposits, should_ask: shouldAsk,
      });
    });
  });

  it('a missing figure: "Can\'t compare yet", naming what is missing, with PartnerKonnect\'s total', () => {
    const r = only(run({
      sivs: [siv({ dn: '819000111', amount: null, printed: null, missing: ['printed_total'] })],
      documents: [doc({ no: '5900000011', dn: '819000111', amt: '9840.00' })],
    }));
    assert.equal(r.outcome, 'cant_compare');
    assert.deepEqual(r.missing, ['printed_total']);
    assert.equal(r.pk_total, 984000);
  });

  it('no due date on the app\'s side: the due date is not compared and the amount stands', () => {
    const r = only(run({
      sivs: [siv({ dn: '819000112', due: null })],
      documents: [doc({ no: '5900000012', dn: '819000112', amt: '10000.00' })],
    }));
    assert.equal(r.outcome, 'matches');
    assert.equal(r.due_compared, false);
  });

  it('an Assignment No. with a leading zero matches an SIV typed with or without one', () => {
    const out = run({
      sivs: [siv({ dn: '0819000113' }), siv({ dn: '819000114' })],
      documents: [
        doc({ no: '5900000013', asg: '0819000113', ref: '0819000113', amt: '10000.00' }),
        doc({ no: '5900000014', dn: '819000114', ref: '819000114', amt: '10000.00' }),
      ],
    });
    assert.deepEqual(out.sivs.map((s) => s.outcome), ['matches', 'matches']);
  });
});

// ── A bill line that may be what an offset left ───────────────────────────────

describe('a bill line no record names, when the Offsetting Summary was not read whole', () => {
  // How much of the Offsetting Summary the 3 Dec reading and the 10 Dec reading read.
  const readings = (latest, first = 'all') => [
    { ...READINGS[0], offsetting_outcome: first },
    { ...READINGS[1], offsetting_outcome: latest },
  ];
  const NOT_WHOLE = ['first_page', 'not_read', 'failed'];

  // A ₱20,000.00 bill seen on 3 Dec, then ₱4,500.00 under a new document on the latest statement.
  const billThenSecondLine = [
    doc({ no: '5900000601', dn: '819000601', amt: '20000.00', seen: 1 }),
    doc({ no: '5900000691', dn: '819000601', date: '2026-12-09', due: '2026-12-16', amt: '4500.00', seen: 2 }),
  ];
  // Only ₱4,500.00 ever seen under the Delivery No. of a ₱20,000.00 SIV.
  const onlyOneSmallerLine = [doc({ no: '5900000692', dn: '819000602', date: '2026-12-09', amt: '4500.00', seen: 2 })];

  for (const summary of NOT_WHOLE) {
    it(`the bill and a second bill line, summary ${summary}: "Can't compare yet", no difference stated`, () => {
      const out = run({ sivs: [siv({ dn: '819000601', amount: 2000000 })], documents: billThenSecondLine, readings: readings(summary) });
      const r = only(out);
      assert.equal(r.outcome, 'cant_compare');
      assert.equal(r.why, 'extra_line_maybe_remainder');
      assert.equal(r.pk_total, undefined, 'no total is offered: the second line may be what an offset left');
      assert.equal(r.gap, undefined);
      assert.equal(r.pk_due_date, undefined, 'and no due date is compared');
      assert.equal(r.lines.length, 2, 'both lines still show');
      assert.equal(out.counts.differs, 0);
      assert.equal(out.pesos, null);
    });

    it(`only one smaller line ever seen, summary ${summary}: "Can't compare yet", not "asks less"`, () => {
      const out = run({ sivs: [siv({ dn: '819000602', amount: 2000000 })], documents: onlyOneSmallerLine, readings: readings(summary) });
      const r = only(out);
      assert.equal(r.outcome, 'cant_compare');
      assert.equal(r.why, 'maybe_only_remainder');
      assert.equal(r.pk_total, undefined);
      assert.equal(r.gap, undefined);
      assert.equal(out.counts.differs, 0);
      assert.equal(out.pesos, null);
    });
  }

  it('the bill and a second bill line, summary read whole: two bills, judged as before', () => {
    const r = only(run({ sivs: [siv({ dn: '819000601', amount: 2000000 })], documents: billThenSecondLine }));
    assert.equal(r.outcome, 'differs');
    assert.equal(r.pk_total, 2450000);
    assert.equal(r.gap, 450000, 'PartnerKonnect asks ₱4,500.00 more');
  });

  it('only one smaller line ever seen, summary read whole: judged as before', () => {
    const r = only(run({ sivs: [siv({ dn: '819000602', amount: 2000000 })], documents: onlyOneSmallerLine }));
    assert.equal(r.outcome, 'differs');
    assert.equal(r.pk_total, 450000);
    assert.equal(r.gap, -1550000, 'PartnerKonnect asks ₱15,500.00 less');
  });

  it('a line seen only in a reading without a whole summary stays unknown, whatever a later reading read', () => {
    const r = only(run({
      sivs: [siv({ dn: '819000601', amount: 2000000 })], documents: billThenSecondLine, readings: readings('all', 'first_page'),
    }));
    assert.equal(r.outcome, 'cant_compare');
    assert.equal(r.why, 'extra_line_maybe_remainder');
  });

  describe('a line seen in more than one reading', () => {
    // Seen first on 3 Dec and last on 10 Dec.
    const smallerLine = [doc({ no: '5900000695', dn: '819000607', date: '2026-12-02', amt: '4500.00', first: 1, seen: 2 })];
    const sivs = () => [siv({ dn: '819000607', amount: 2000000 })];

    it('first in a reading with the summary read whole, last in one saved as not_read: judged, not held back', () => {
      const r = only(run({ sivs: sivs(), documents: smallerLine, readings: readings('not_read', 'all') }));
      assert.equal(r.outcome, 'differs');
      assert.equal(r.gap, -1550000, 'PartnerKonnect asks ₱15,500.00 less');
    });

    it('only in readings without a whole summary: held back', () => {
      const r = only(run({ sivs: sivs(), documents: smallerLine, readings: readings('not_read', 'first_page') }));
      assert.equal(r.outcome, 'cant_compare');
      assert.equal(r.why, 'maybe_only_remainder');
    });

    it('a reading made between the two, saved late, counts by its own time', () => {
      const between = { id: 9, read_at: '2026-12-05T06:00:00.000Z', outcome: 'read', document_count: 4, offsetting_outcome: 'all' };
      const r = only(run({ sivs: sivs(), documents: smallerLine, readings: [...readings('not_read', 'first_page'), between] }));
      assert.equal(r.outcome, 'differs', 'the 5 Dec reading saw the line and read the summary whole');
    });

    it('a reading made before the line was first seen, or after it was last seen, did not see it', () => {
      const before = { id: 9, read_at: '2026-12-01T06:00:00.000Z', outcome: 'read', document_count: 4, offsetting_outcome: 'all' };
      const early = only(run({ sivs: sivs(), documents: smallerLine, readings: [...readings('not_read', 'first_page'), before] }));
      assert.equal(early.outcome, 'cant_compare', 'saved last, made first: the line was not there yet');
      const gone = [doc({ no: '5900000696', dn: '819000607', date: '2026-12-02', amt: '4500.00', seen: 1 })];
      const late = only(run({ sivs: sivs(), documents: gone, readings: readings('all', 'first_page') }));
      assert.equal(late.outcome, 'cant_compare', 'the line had left the statement by 10 Dec');
    });
  });

  describe('one bill line with a credit under it', () => {
    // Printed ₱15,153.48 with ₱3,000.00 of empties written: the app's amount is ₱12,153.48.
    const sivs = () => [siv({ dn: '819000608', printed: 1515348, empties: 300000, amount: 1215348 })];
    const credit = doc({ no: '1400000608', dn: '819000608', ref: '', date: '2026-12-04', due: '2026-12-04', amt: '-3893.27' });

    it('the bill line is the whole printed Total: it is not what an offset left, so the larger credit shows as a difference', () => {
      const out = run({
        sivs: sivs(),
        documents: [doc({ no: '5900000608', dn: '819000608', amt: '15153.48' }), credit],
        readings: readings('first_page'),
      });
      const r = only(out);
      assert.equal(r.outcome, 'differs');
      assert.equal(r.pk_total, 1515348 - 389327);
      assert.equal(r.gap, -89327, 'PartnerKonnect asks ₱893.27 less');
      assert.equal(out.counts.checked, 1);
      assert.deepEqual(out.pesos, { pk_asks: 1126021, should_ask: 1215348, gap: -89327 });
    });

    it('the bill line itself is less than the app\'s amount: it may be what an offset left', () => {
      const r = only(run({
        sivs: sivs(),
        documents: [doc({ no: '5900000609', dn: '819000608', amt: '9000.00' }), credit],
        readings: readings('first_page'),
      }));
      assert.equal(r.outcome, 'cant_compare');
      assert.equal(r.why, 'maybe_only_remainder');
    });
  });

  it('one bill line that matches, or asks more, is judged as before', () => {
    const same = only(run({
      sivs: [siv({ dn: '819000604', amount: 2000000 })],
      documents: [doc({ no: '5900000604', dn: '819000604', amt: '20000.00' })],
      readings: readings('first_page'),
    }));
    assert.equal(same.outcome, 'matches');
    const more = only(run({
      sivs: [siv({ dn: '819000605', amount: 2000000 })],
      documents: [doc({ no: '5900000605', dn: '819000605', amt: '20250.00' })],
      readings: readings('first_page'),
    }));
    assert.equal(more.outcome, 'differs');
    assert.equal(more.gap, 25000);
  });

  it('a kept record still names the remainder, whatever was read of the summary since', () => {
    const record = [{ adjustment_no: 'ADJ0691', clearing_document_no: '1900000691', ara_remarks: '5900000691' }];
    const r = only(run({
      sivs: [siv({ dn: '819000601', amount: 2000000 })], documents: billThenSecondLine, offsetting: record,
      readings: readings('failed', 'first_page'),
    }));
    assert.equal(r.outcome, 'matches', 'the original bill stands');
    assert.equal(r.pk_total, 2000000);
    const left = only(run({
      sivs: [siv({ dn: '819000602', amount: 2000000 })], documents: onlyOneSmallerLine,
      offsetting: [{ adjustment_no: 'ADJ0692', ara_remarks: '5900000692' }], readings: readings('not_read'),
    }));
    assert.equal(left.outcome, 'cant_compare');
    assert.equal(left.why, 'only_remainder', 'known to be what an offset left, not guessed');
  });

  describe('a "Not entered" bill with more than one bill line', () => {
    // Under 819000603: ₱20,000.00 on 2 Dec and ₱4,500.00 on 9 Dec. An SIV typed as
    // 819000699 came on 2 Dec for ₱24,500.00, the two lines together.
    const inputs = {
      sivs: [siv({ dn: '819000699', truck: '2026-12-02', due: '2026-12-09', amount: 2450000 })],
      documents: [
        doc({ no: '5900000603', dn: '819000603', date: '2026-12-02', amt: '20000.00' }),
        doc({ no: '5900000693', dn: '819000603', date: '2026-12-09', amt: '4500.00' }),
      ],
    };

    it('summary not read whole: marked, still listed with its lines, and never offered as a Delivery No. typed wrong', () => {
      const out = run({ ...inputs, readings: readings('first_page') });
      assert.equal(out.bills.not_entered.length, 1);
      const b = out.bills.not_entered[0];
      assert.equal(b.maybe_remainder, true);
      assert.equal(b.lines.length, 2);
      assert.deepEqual(b.maybe, []);
      assert.deepEqual(out.sivs[0].maybe, []);
      assert.equal(out.counts.not_entered, 1);
    });

    it('summary read whole: two bills, and the suggestion is made as before', () => {
      const out = run(inputs);
      const b = out.bills.not_entered[0];
      assert.equal(b.maybe_remainder, false);
      assert.equal(b.total, 2450000);
      assert.deepEqual(out.sivs[0].maybe, ['819000603']);
    });

    it('one bill line and its credit is not marked', () => {
      const out = run({
        documents: [
          doc({ no: '5900000606', dn: '819000606', amt: '12000.00' }),
          doc({ no: '1400000606', dn: '819000606', ref: '', date: '2026-12-05', amt: '-2000.00' }),
        ],
        readings: readings('first_page'),
      });
      assert.equal(out.bills.not_entered[0].maybe_remainder, false);
      assert.equal(out.bills.not_entered[0].total, 1000000);
    });
  });

  it('the bar: a held-back SIV is counted under "Can\'t compare yet" and left out of the pesos', () => {
    const inputs = {
      sivs: [
        siv({ dn: '819000611', amount: 1000000 }), // matches
        siv({ dn: '819000612', amount: 500000 }), // differs: asks ₱200.00 more
        siv({ dn: '819000613', amount: 2000000 }), // its bill and a second bill line
      ],
      documents: [
        doc({ no: '5900000611', dn: '819000611', amt: '10000.00' }),
        doc({ no: '5900000612', dn: '819000612', amt: '5200.00' }),
        doc({ no: '5900000613', dn: '819000613', amt: '20000.00', seen: 1 }),
        doc({ no: '5900000614', dn: '819000613', date: '2026-12-09', amt: '4500.00' }),
      ],
    };
    const held = run({ ...inputs, readings: readings('first_page') });
    assert.deepEqual(held.counts, {
      bills: 3, checked: 2, matches: 1, differs: 1, cant_compare: 1, not_entered: 0, not_entered_other: 0, others: 0, not_seen: 0,
    });
    assert.deepEqual(held.pesos, { pk_asks: 1520000, should_ask: 1500000, gap: 20000 });
    assert.deepEqual(held.bills.cant_compare.map((b) => b.delivery_no), ['819000613']);

    const whole = run(inputs);
    assert.equal(whole.counts.checked, 3);
    assert.equal(whole.counts.differs, 2);
    assert.deepEqual(whole.pesos, { pk_asks: 1520000 + 2450000, should_ask: 1500000 + 2000000, gap: 20000 + 450000 });
  });
});

// ── A new document in place of lines that left ────────────────────────────────

describe('a new document the AR put in place of lines that left the statement, no record naming it', () => {
  // Three readings, each with lines and the Offsetting Summary read whole (none of its
  // records names anything here). The SIV's bill and its credit are seen on 3 and 5 Dec;
  // on 10 Dec both are gone and one new document stands for what was left to pay.
  const three = [
    { id: 1, read_at: '2026-12-03T06:00:00.000Z', outcome: 'read', document_count: 4, offsetting_outcome: 'all' },
    { id: 3, read_at: '2026-12-05T06:00:00.000Z', outcome: 'read', document_count: 4, offsetting_outcome: 'all' },
    { id: 2, read_at: '2026-12-10T06:41:00.000Z', outcome: 'read', document_count: 6, offsetting_outcome: 'all' },
  ];
  const at = (id) => three.find((r) => r.id === id).read_at;
  // Like doc(), against these three readings.
  const line = (o) => ({
    ...doc({ ...o, first: 2, seen: 2 }), last_seen_reading_id: o.seen, first_seen_at: at(o.first ?? o.seen), last_seen_at: at(o.seen),
  });
  const bill = (o = {}) => line({ no: '5900000801', dn: '819000801', amt: '18432.50', first: 1, seen: 3, ...o });
  const credit = (o = {}) => line({ no: '1400000801', dn: '819000801', ref: '', date: '2026-12-02', due: '2026-12-02', amt: '-512.25', first: 1, seen: 3, ...o });
  const replacement = (o = {}) => line({ no: '0190000801', dn: '819000801', date: '2026-12-09', due: '2026-12-16', amt: '17920.25', seen: 2, ...o });
  const go = (documents, o = {}) => run({
    sivs: [siv({ dn: '819000801', amount: 1792025 })], documents, readings: three, ...o,
  });

  it('a bill and its credit replaced by one document for their net: "Matches", counted once', () => {
    const out = go([bill(), credit(), replacement()]);
    const r = only(out);
    assert.equal(r.outcome, 'matches');
    assert.equal(r.pk_total, 1792025, 'the AR asks the net once, not twice');
    assert.equal(r.gap, 0);
    assert.equal(r.pk_due_date, '2026-12-08', 'the due date is still the original bill\'s');
    assert.equal(r.on_statement, true, 'the new document is on the statement as last read');
    assert.equal(r.reading_at, at(2));
    const stand = r.lines.find((l) => l.document_no === '0190000801');
    assert.deepEqual(stand.stands_in, ['5900000801', '1400000801'], 'it names the lines it took the place of');
    for (const l of r.lines.filter((x) => x !== stand)) assert.equal(l.stands_in, null);
    assert.equal(r.lines.length, 3, 'every line still shows');
    assert.equal(out.counts.matches, 1);
    assert.equal(out.counts.differs, 0);
    assert.deepEqual(out.pesos, { pk_asks: 1792025, should_ask: 1792025, gap: 0 });
  });

  it('the same with two readings only: the lines left in the reading that first showed the new one', () => {
    const r = only(run({
      sivs: [siv({ dn: '819000802', amount: 1792025 })],
      documents: [
        doc({ no: '5900000802', dn: '819000802', amt: '18432.50', seen: 1 }),
        doc({ no: '1400000802', dn: '819000802', ref: '', amt: '-512.25', seen: 1 }),
        doc({ no: '0190000802', dn: '819000802', date: '2026-12-09', amt: '17920.25', seen: 2 }),
      ],
    }));
    assert.equal(r.outcome, 'matches');
    assert.equal(r.pk_total, 1792025);
  });

  it('a real second bill of some other amount, after the bill left, is still added in: "Differs"', () => {
    const r = only(go([bill({ amt: '17920.25' }), replacement({ amt: '4500.00' })]));
    assert.equal(r.outcome, 'differs');
    assert.equal(r.pk_total, 1792025 + 450000);
    assert.equal(r.gap, 450000, 'the AR asks ₱4,500.00 more');
    assert.ok(r.lines.every((l) => l.stands_in === null), 'nothing stands in');
  });

  it('a second bill while the first is still on the statement is added in, whatever its amount', () => {
    const r = only(go([bill({ amt: '17920.25', seen: 2 }), replacement()]));
    assert.equal(r.outcome, 'differs');
    assert.equal(r.pk_total, 1792025 * 2);
  });

  it('a new line that equals only part of what left (the bill, not the bill less its credit) is not a stand-in', () => {
    const r = only(go([bill(), credit(), replacement({ amt: '18432.50' })]));
    assert.equal(r.outcome, 'differs');
    assert.equal(r.pk_total, 1843250 - 51225 + 1843250, 'all three lines are added in');
    assert.equal(r.gap, 1843250);
    assert.ok(r.lines.every((l) => l.stands_in === null));
  });

  it('a new line of the same amount after a reading that still showed nothing had left is a second bill', () => {
    // The bill was last seen on 3 Dec; the 5 Dec reading, which has lines, no longer showed it.
    const r = only(go([bill({ amt: '17920.25', seen: 1 }), replacement()]));
    assert.equal(r.outcome, 'differs');
    assert.equal(r.gap, 1792025);
  });

  it('a reading saved as read with no lines between them does not make the lines look as if they left earlier', () => {
    const withEmpty = three.map((r) => (r.id === 3 ? { ...r, document_count: 0 } : r));
    const r = only(go([bill({ seen: 1 }), credit({ seen: 1 }), replacement()], { readings: withEmpty }));
    assert.equal(r.outcome, 'matches');
    assert.equal(r.pk_total, 1792025);
  });

  it('a late credit after the replacement still joins the SIV', () => {
    const r = only(go([
      bill({ seen: 1 }), credit({ seen: 1 }), replacement({ seen: 3, first: 3 }),
      line({ no: '1400000809', dn: '819000801', ref: '', date: '2026-12-09', amt: '-120.00', seen: 2 }),
    ], { sivs: [siv({ dn: '819000801', amount: 1792025 - 12000 })] }));
    assert.equal(r.outcome, 'matches');
    assert.equal(r.pk_total, 1792025 - 12000, 'the net once, less the late credit');
  });

  it('a document that replaced a replacement stands in for it in turn', () => {
    const r = only(go([
      bill({ seen: 1 }), credit({ seen: 1 }), replacement({ seen: 3, first: 3 }),
      line({ no: '0190000809', dn: '819000801', date: '2026-12-10', amt: '17920.25', seen: 2 }),
    ]));
    assert.equal(r.outcome, 'matches');
    assert.equal(r.pk_total, 1792025);
  });

  it('a new document seen only in a reading without a whole summary does not hold the SIV back', () => {
    const notWhole = three.map((r) => (r.id === 2 ? { ...r, offsetting_outcome: 'first_page' } : r));
    const r = only(go([bill(), credit(), replacement()], { readings: notWhole }));
    assert.equal(r.outcome, 'matches', 'it is not a bill line, so it is not an extra line that may be what an offset left');
  });

  it('a remainder line an Offsetting Summary record names stays a remainder, not a stand-in', () => {
    const r = only(go([bill(), credit(), replacement()], {
      offsetting: [{ adjustment_no: 'ADJ0801', clearing_document_no: '1900000801', ara_remarks: '0190000801' }],
    }));
    const rem = r.lines.find((l) => l.document_no === '0190000801');
    assert.equal(rem.remainder, true);
    assert.equal(rem.stands_in, null);
    assert.equal(r.outcome, 'matches');
    assert.equal(r.pk_total, 1792025);
  });

  it('with no SIV in the app, the Delivery No. not entered is offered at the net once', () => {
    const out = go([bill(), credit(), replacement()], { sivs: [] });
    assert.equal(out.bills.not_entered.length, 1);
    const b = out.bills.not_entered[0];
    assert.equal(b.total, 1792025);
    assert.equal(b.maybe_remainder, false);
    assert.equal(b.only_remainder, false);
    assert.equal(b.doc_date, '2026-12-01', 'dated by the original bill');
  });
});

// ── Readings 1 to 3, for the two rules below ──────────────────────────────────

// Three readings with lines and the Offsetting Summary read whole (none of its records
// names anything here): 3, 5 and 10 Dec, ids in the same order.
const ONE_TO_THREE = [
  { id: 1, read_at: '2026-12-03T06:00:00.000Z', outcome: 'read', document_count: 4, offsetting_outcome: 'all' },
  { id: 2, read_at: '2026-12-05T06:00:00.000Z', outcome: 'read', document_count: 4, offsetting_outcome: 'all' },
  { id: 3, read_at: '2026-12-10T06:41:00.000Z', outcome: 'read', document_count: 6, offsetting_outcome: 'all' },
];
/** Like doc(), seen in readings `first` to `seen` of ONE_TO_THREE, with the Open Amount it last showed. */
const seenIn = (o) => {
  const at = (id) => ONE_TO_THREE.find((r) => r.id === id).read_at;
  return {
    ...doc({ ...o, first: 2, seen: 2 }),
    open_amount: o.open ?? null,
    first_seen_at: at(o.first ?? o.seen),
    last_seen_reading_id: o.seen,
    last_seen_at: at(o.seen),
  };
};
const runOneToThree = (o) => run({ readings: ONE_TO_THREE, ...o });

// ── An SIV below zero: only credits on the AR ─────────────────────────────────

describe('an SIV worked out below zero, the AR showing only a credit for it', () => {
  const credit = (o = {}) => seenIn({ no: '1400000901', dn: '819000901', ref: '', amt: '-50.00', open: '-50.00', first: 1, seen: 3, ...o });

  it('one credit equal to the app\'s amount: "Matches", not "no line of its own"', () => {
    const out = runOneToThree({ sivs: [siv({ dn: '819000901', amount: -5000, printed: 30000, empties: 35000 })], documents: [credit()] });
    const r = only(out);
    assert.equal(r.outcome, 'matches');
    assert.equal(r.why, undefined);
    assert.equal(r.pk_total, -5000);
    assert.equal(r.gap, 0);
    assert.equal(r.pk_due_date, null, 'a credit\'s due date is not a bill\'s');
    assert.equal(r.due_compared, false);
    assert.equal(out.counts.matches, 1);
    assert.equal(out.counts.checked, 1);
    assert.deepEqual(out.pesos, { pk_asks: -5000, should_ask: -5000, gap: 0 });
  });

  it('two credits are summed', () => {
    const r = only(runOneToThree({
      sivs: [siv({ dn: '819000901', amount: -5000 })],
      documents: [credit({ amt: '-30.00' }), credit({ no: '1400000902', amt: '-20.00', first: 3 })],
    }));
    assert.equal(r.outcome, 'matches');
    assert.equal(r.pk_total, -5000);
  });

  it('a credit of another amount: "Differs" by the gap', () => {
    const r = only(runOneToThree({ sivs: [siv({ dn: '819000901', amount: -6000 })], documents: [credit()] }));
    assert.equal(r.outcome, 'differs');
    assert.equal(r.gap, 1000, 'the AR credits ₱10.00 less');
    assert.equal(r.amount_differs, true);
    assert.equal(r.due_differs, false);
  });

  it('the same credit with an app amount of zero or more stays "no line of its own": a late credit, its bill never seen', () => {
    for (const amount of [20000, 0]) {
      const r = only(runOneToThree({ sivs: [siv({ dn: '819000901', amount })], documents: [credit()] }));
      assert.equal(r.outcome, 'cant_compare', `app amount ${amount}`);
      assert.equal(r.why, 'no_own_line');
      assert.equal(r.pk_total, undefined);
    }
  });

  it('with the app\'s amount missing a figure, a credit alone stays "no line of its own"', () => {
    const r = only(runOneToThree({ sivs: [siv({ dn: '819000901', amount: null, missing: ['payment_terms'] })], documents: [credit()] }));
    assert.equal(r.outcome, 'cant_compare');
    assert.equal(r.why, 'no_own_line');
  });
});

// ── Lines that left still open, and the new line in their place ───────────────

describe('a new line in place of lines that left the statement still open, whatever the amounts', () => {
  const sivOf = (amount) => [siv({ dn: '819000911', amount })];

  it('(a) a bill and its credit, open, then their net alone: "Matches" as before, the net stand-in not added in', () => {
    const r = only(runOneToThree({
      sivs: sivOf(99000),
      documents: [
        seenIn({ no: '5900000911', dn: '819000911', amt: '1000.00', open: '1000.00', first: 1, seen: 2 }),
        seenIn({ no: '1400000911', dn: '819000911', ref: '', date: '2026-12-02', amt: '-10.00', open: '-10.00', first: 1, seen: 2 }),
        seenIn({ no: '0190000911', dn: '819000911', date: '2026-12-09', due: '2026-12-16', amt: '990.00', open: '990.00', first: 3, seen: 3 }),
      ],
    }));
    assert.equal(r.outcome, 'matches');
    assert.equal(r.pk_total, 99000);
    assert.equal(r.pk_due_date, '2026-12-08', 'the original bill\'s due date, as before');
    const stand = r.lines.find((l) => l.document_no === '0190000911');
    assert.deepEqual(stand.stands_in, ['5900000911', '1400000911']);
    assert.equal(stand.added_in, false);
    assert.ok(r.lines.every((l) => l.replaced_by === null));
  });

  it('(b) a gross bill, open, then one bill net of empties alone, no credit ever: "Matches", the new bill asked', () => {
    const out = runOneToThree({
      sivs: sivOf(90000),
      documents: [
        seenIn({ no: '5900000912', dn: '819000911', due: '2026-12-07', amt: '1000.00', open: '1000.00', first: 1, seen: 2 }),
        seenIn({ no: '5900000913', dn: '819000911', date: '2026-12-09', amt: '900.00', open: '900.00', first: 3, seen: 3 }),
      ],
    });
    const r = only(out);
    assert.equal(r.outcome, 'matches');
    assert.equal(r.pk_total, 90000, 'not ₱1,900.00');
    assert.equal(r.gap, 0);
    assert.equal(r.pk_due_date, '2026-12-08', 'the new bill\'s due date: the gross one no longer stands');
    const [gross, net] = ['5900000912', '5900000913'].map((no) => r.lines.find((l) => l.document_no === no));
    assert.deepEqual(net.stands_in, ['5900000912'], 'it names the line it took the place of');
    assert.equal(net.added_in, true);
    assert.equal(net.replaced_by, null);
    assert.equal(gross.replaced_by, '5900000913');
    assert.equal(gross.added_in, false);
    assert.equal(r.lines.length, 2, 'every line still shows');
    assert.deepEqual(out.pesos, { pk_asks: 90000, should_ask: 90000, gap: 0 });
  });

  it('(b) with no SIV in the app, the Delivery No. not entered is offered at the new bill', () => {
    const out = runOneToThree({
      documents: [
        seenIn({ no: '5900000912', dn: '819000911', amt: '1000.00', open: '1000.00', first: 1, seen: 2 }),
        seenIn({ no: '5900000913', dn: '819000911', date: '2026-12-09', amt: '900.00', open: '900.00', first: 3, seen: 3 }),
      ],
    });
    assert.equal(out.bills.not_entered.length, 1);
    assert.equal(out.bills.not_entered[0].total, 90000);
    assert.equal(out.bills.not_entered[0].doc_date, '2026-12-09');
  });

  it('a bill that left paid (0.00 open), then a later credit: summed as before', () => {
    const r = only(runOneToThree({
      sivs: sivOf(99000),
      documents: [
        seenIn({ no: '5900000914', dn: '819000911', amt: '1000.00', open: '0.00', first: 1, seen: 2 }),
        seenIn({ no: '1400000914', dn: '819000911', ref: '', date: '2026-12-09', amt: '-10.00', open: '-10.00', first: 3, seen: 3 }),
      ],
    }));
    assert.equal(r.outcome, 'matches');
    assert.equal(r.pk_total, 99000);
    assert.ok(r.lines.every((l) => l.stands_in === null && l.replaced_by === null));
  });

  it('a bill that left paid, then a second bill of another amount: both added in, as before', () => {
    const r = only(runOneToThree({
      sivs: sivOf(90000),
      documents: [
        seenIn({ no: '5900000915', dn: '819000911', amt: '1000.00', open: '0.00', first: 1, seen: 2 }),
        seenIn({ no: '5900000916', dn: '819000911', date: '2026-12-09', amt: '900.00', open: '900.00', first: 3, seen: 3 }),
      ],
    }));
    assert.equal(r.outcome, 'differs');
    assert.equal(r.pk_total, 190000);
  });

  it('a line that left with no Open Amount kept is not known to be open: added in, as before', () => {
    const r = only(runOneToThree({
      sivs: sivOf(90000),
      documents: [
        seenIn({ no: '5900000917', dn: '819000911', amt: '1000.00', first: 1, seen: 2 }),
        seenIn({ no: '5900000918', dn: '819000911', date: '2026-12-09', amt: '900.00', first: 3, seen: 3 }),
      ],
    }));
    assert.equal(r.outcome, 'differs');
    assert.equal(r.pk_total, 190000);
  });

  it('only the open lines are replaced: a paid line that left with them still stands', () => {
    const r = only(runOneToThree({
      sivs: sivOf(140000),
      documents: [
        seenIn({ no: '5900000919', dn: '819000911', amt: '1000.00', open: '1000.00', first: 1, seen: 2 }),
        seenIn({ no: '5900000920', dn: '819000911', amt: '500.00', open: '0.00', first: 1, seen: 2 }),
        seenIn({ no: '5900000921', dn: '819000911', date: '2026-12-09', amt: '900.00', open: '900.00', first: 3, seen: 3 }),
      ],
    }));
    assert.equal(r.outcome, 'matches');
    assert.equal(r.pk_total, 140000, '₱900.00 now asked, plus the paid ₱500.00');
    assert.deepEqual(r.lines.find((l) => l.document_no === '5900000921').stands_in, ['5900000919']);
  });

  it('a second bill while the first is still on the statement is added in, open or not', () => {
    const r = only(runOneToThree({
      sivs: sivOf(90000),
      documents: [
        seenIn({ no: '5900000922', dn: '819000911', amt: '1000.00', open: '1000.00', first: 1, seen: 3 }),
        seenIn({ no: '5900000923', dn: '819000911', date: '2026-12-09', amt: '900.00', open: '900.00', first: 3, seen: 3 }),
      ],
    }));
    assert.equal(r.outcome, 'differs');
    assert.equal(r.pk_total, 190000);
  });

  it('a net stand-in later replaced while open: neither it nor the lines it stood for are added in', () => {
    const r = only(runOneToThree({
      sivs: sivOf(95000),
      documents: [
        seenIn({ no: '5900000924', dn: '819000911', amt: '1000.00', open: '1000.00', first: 1, seen: 1 }),
        seenIn({ no: '1400000924', dn: '819000911', ref: '', amt: '-10.00', open: '-10.00', first: 1, seen: 1 }),
        seenIn({ no: '0190000924', dn: '819000911', date: '2026-12-04', amt: '990.00', open: '990.00', first: 2, seen: 2 }),
        seenIn({ no: '5900000925', dn: '819000911', date: '2026-12-09', amt: '950.00', open: '950.00', first: 3, seen: 3 }),
      ],
    }));
    assert.equal(r.outcome, 'matches');
    assert.equal(r.pk_total, 95000);
    for (const no of ['5900000924', '1400000924', '0190000924']) {
      assert.equal(r.lines.find((l) => l.document_no === no).replaced_by, '5900000925', no);
    }
  });

  it('a replaced line replaced in turn: only the latest is asked', () => {
    const r = only(runOneToThree({
      sivs: sivOf(80000),
      documents: [
        seenIn({ no: '5900000926', dn: '819000911', amt: '1000.00', open: '1000.00', first: 1, seen: 1 }),
        seenIn({ no: '5900000927', dn: '819000911', date: '2026-12-04', amt: '900.00', open: '900.00', first: 2, seen: 2 }),
        seenIn({ no: '5900000928', dn: '819000911', date: '2026-12-09', amt: '800.00', open: '800.00', first: 3, seen: 3 }),
      ],
    }));
    assert.equal(r.outcome, 'matches');
    assert.equal(r.pk_total, 80000);
  });
});

// ── What an offset left, less a credit, under a new number ────────────────────

describe('what an offset left of a bill and a credit leave together, and a new line for their net comes', () => {
  // Four readings, each with lines and the Offsetting Summary read whole: 3, 5, 8 and
  // 10 Dec. One SIV: goods ₱50,000.00, empties back ₱15,000.00, so it should ask
  // ₱35,000.00. Its bill is offset by ₱30,000.00 and leaves (R1); the ₱20,000.00 left
  // of it comes under a new number a record names (R2); a ₱15,000.00 credit comes (R3);
  // then both are gone and one new line asks ₱5,000.00 (R4) — what was left, less the
  // credit. No record names that last line.
  const FOUR = [
    { id: 1, read_at: '2026-12-03T06:00:00.000Z', outcome: 'read', document_count: 4, offsetting_outcome: 'all' },
    { id: 2, read_at: '2026-12-05T06:00:00.000Z', outcome: 'read', document_count: 4, offsetting_outcome: 'all' },
    { id: 3, read_at: '2026-12-08T06:00:00.000Z', outcome: 'read', document_count: 5, offsetting_outcome: 'all' },
    { id: 4, read_at: '2026-12-10T06:41:00.000Z', outcome: 'read', document_count: 6, offsetting_outcome: 'all' },
  ];
  const at = (id) => FOUR.find((r) => r.id === id).read_at;
  const DN = '819001001';
  /** A kept line under DN, seen in readings `first` to `seen` of FOUR, as it was last seen. */
  const kept = (o) => ({
    ...doc({ dn: DN, ...o, first: 2, seen: 2 }),
    open_amount: o.open ?? null,
    offsetting_amount: o.offset ?? null,
    checkbox_locked: o.locked ?? null,
    first_seen_at: at(o.first ?? o.seen),
    last_seen_reading_id: o.seen,
    last_seen_at: at(o.seen),
  });
  const bill = (o = {}) => kept({ no: '5900001001', amt: '50000.00', offset: '-30000.00', open: '0.00', first: 1, seen: 1, ...o });
  const left = (o = {}) => kept({ no: '0190001001', date: '2026-12-04', amt: '20000.00', open: '20000.00', first: 2, seen: 3, ...o });
  const credit = (o = {}) => kept({ no: '1400001001', ref: '', date: '2026-12-07', due: '2026-12-07', amt: '-15000.00', open: '-15000.00', first: 3, seen: 3, ...o });
  const later = (o = {}) => kept({ no: '0190001002', date: '2026-12-09', due: '2026-12-16', amt: '5000.00', open: '5000.00', locked: false, first: 4, seen: 4, ...o });
  // The record names what the offset left without its leading zero, as the AR prints it.
  const RECORD = { adjustment_no: 'ADJ1001', clearing_document_no: '1900001001', ara_remarks: 'BAL 190001001' };
  const go = (documents, o = {}) => only(run({
    sivs: [siv({ dn: DN, amount: 3500000, printed: 5000000, empties: 1500000 })],
    documents, readings: FOUR, offsetting: [RECORD], ...o,
  }));
  const byNo = (r, no) => r.lines.find((l) => l.document_no === no);
  const toCentavosOf = (amt) => Math.round(Number(amt) * 100);

  it('the new line is what is left after the credit: it asks nothing new, and the SIV "Matches"', () => {
    const r = go([bill(), left(), credit(), later()]);
    assert.equal(byNo(r, '0190001001').remainder, true, 'a record names what the offset left');
    assert.equal(r.outcome, 'matches');
    assert.equal(r.pk_total, 3500000, 'the bill, less the credit: not the bill plus the new line');
    assert.equal(r.gap, 0);
    assert.equal(r.pk_due_date, '2026-12-08', 'the original bill\'s due date');
    const net = byNo(r, '0190001002');
    assert.deepEqual(net.stands_in, ['0190001001', '1400001001'], 'it names what was left and the credit');
    assert.equal(net.added_in, false, 'it asks nothing those lines did not');
    assert.equal(byNo(r, '1400001001').added_in, true, 'the credit stands');
    assert.equal(byNo(r, '1400001001').replaced_by, null);
    assert.equal(byNo(r, '0190001001').added_in, false, 'what the offset left stays out');
    assert.equal(byNo(r, '5900001001').added_in, true, 'the original bill stands');
    assert.deepEqual(r.payment, { state: 'to_pay', amount: 500000 }, 'what is open now is the new line');
  });

  it('with no SIV in the app, the Delivery No. not entered is offered at the bill less the credit', () => {
    const out = run({ documents: [bill(), left(), credit(), later()], readings: FOUR, offsetting: [RECORD] });
    assert.equal(out.bills.not_entered.length, 1);
    assert.equal(out.bills.not_entered[0].total, 3500000);
    assert.equal(out.bills.not_entered[0].only_remainder, false);
  });

  it('a new line of another amount after the same lines left is judged as before: added in, in place of the open credit', () => {
    for (const amt of ['7000.00', '5000.01']) {
      const r = go([bill(), left(), credit(), later({ amt })]);
      const asks = toCentavosOf(amt);
      assert.equal(r.outcome, 'differs', amt);
      assert.equal(r.pk_total, 5000000 + asks, `${amt}: the bill and the new line, the credit replaced`);
      assert.deepEqual(byNo(r, '0190001002').stands_in, ['1400001001'], amt);
      assert.equal(byNo(r, '0190001002').added_in, true, amt);
      assert.equal(byNo(r, '1400001001').replaced_by, '0190001002', amt);
      assert.equal(byNo(r, '0190001001').replaced_by, null, `${amt}: what the offset left stays a remainder line`);
    }
  });

  it('what the offset left, alone, back under a new number for the same amount: not a second bill', () => {
    const r = go([bill(), left(), later({ amt: '20000.00', open: '20000.00' })], {
      sivs: [siv({ dn: DN, amount: 5000000, printed: 5000000 })],
    });
    assert.equal(r.outcome, 'matches');
    assert.equal(r.pk_total, 5000000, 'the original bill once');
    assert.deepEqual(byNo(r, '0190001002').stands_in, ['0190001001']);
    assert.equal(byNo(r, '0190001002').added_in, false);
  });

  it('what the offset left, alone, back under a new number for another amount: added in, as before', () => {
    const r = go([bill(), left(), later({ amt: '18000.00', open: '18000.00' })], {
      sivs: [siv({ dn: DN, amount: 5000000, printed: 5000000 })],
    });
    assert.equal(r.outcome, 'differs');
    assert.equal(r.pk_total, 5000000 + 1800000);
    assert.equal(byNo(r, '0190001002').stands_in, null, 'a remainder line is never a line still open to replace');
  });

  it('the credit already at 0.00 open when it left: the same net asks nothing new; another amount is added in, as before', () => {
    const net = go([bill(), left(), credit({ open: '0.00' }), later()]);
    assert.equal(net.outcome, 'matches');
    assert.equal(net.pk_total, 3500000);
    assert.equal(byNo(net, '0190001002').added_in, false);
    const other = go([bill(), left(), credit({ open: '0.00' }), later({ amt: '7000.00' })]);
    assert.equal(other.outcome, 'differs');
    assert.equal(other.pk_total, 5000000 - 1500000 + 700000, 'every line but what the offset left, as before');
    assert.ok(other.lines.every((l) => l.stands_in === null && l.replaced_by === null));
  });

  it('with no record naming what the offset left, it is a bill like any other, as before', () => {
    const r = go([bill(), left(), credit(), later()], { offsetting: [] });
    assert.equal(byNo(r, '0190001001').remainder, false);
    assert.equal(r.outcome, 'differs');
    assert.equal(r.pk_total, 5000000 + 2000000 - 1500000, 'the new line still stands for the two that left');
  });

  it('a net of the lines that left without what the offset left still stands in, as before', () => {
    // A bill and its credit leave with what an offset left of another; the new line is
    // the bill less the credit.
    const r = go([
      bill(), left(), credit(),
      kept({ no: '5900001003', date: '2026-12-06', amt: '15500.00', open: '15500.00', first: 3, seen: 3 }),
      later({ amt: '500.00', open: '500.00' }),
    ], { sivs: [siv({ dn: DN, amount: 5050000, printed: 5050000 })] });
    assert.deepEqual(byNo(r, '0190001002').stands_in, ['5900001003', '1400001001']);
    assert.equal(byNo(r, '0190001002').added_in, false);
    assert.equal(r.outcome, 'matches');
    assert.equal(r.pk_total, 5000000 - 1500000 + 1550000, 'both bills and the credit; not what the offset left');
  });
});

// ── An SIV with no lines ──────────────────────────────────────────────────────

describe('an SIV with no lines', () => {
  it('a reading inside the time it should be there: "Not seen on PartnerKonnect"', () => {
    // Truck Tuesday 1 Dec → expected from Friday 4 Dec to the due date, 8 Dec. The AR was
    // already being read before that (3 Dec), so the bill cannot have come and gone unseen.
    const r = only(run({
      sivs: [siv({ dn: '819000120', truck: '2026-12-01', due: '2026-12-08' })],
      readings: [
        { id: 4, read_at: '2026-12-03T02:00:00Z', outcome: 'read', document_count: 3 },
        { id: 5, read_at: '2026-12-07T02:00:00Z', outcome: 'read', document_count: 3 },
      ],
    }));
    assert.equal(r.outcome, 'not_seen');
    assert.equal(r.reading_at, '2026-12-07T02:00:00.000Z');
    assert.equal(r.expected_from, '2026-12-04');
  });

  it('readings only before that time, or only after the due date: "Not checked"', () => {
    const before = only(run({
      sivs: [siv({ dn: '819000121', truck: '2026-12-01', due: '2026-12-08' })],
      readings: [{ id: 5, read_at: '2026-12-03T02:00:00Z', outcome: 'read', document_count: 3 }],
    }));
    assert.equal(before.outcome, 'not_checked');
    assert.equal(before.why, 'not_read_while_open');
    const after = only(run({
      sivs: [siv({ dn: '819000121', truck: '2026-12-01', due: '2026-12-08' })],
      readings: [{ id: 5, read_at: '2026-12-09T02:00:00Z', outcome: 'read', document_count: 3 }],
    }));
    assert.equal(after.outcome, 'not_checked');
    assert.equal(after.why, 'not_read_while_open');
  });

  it('too early: three business days have not passed', () => {
    const r = only(run({
      sivs: [siv({ dn: '819000122', truck: '2026-12-09', due: '2026-12-16' })],
      today: '2026-12-11',
    }));
    assert.equal(r.outcome, 'not_checked');
    assert.equal(r.why, 'too_early');
  });

  // PartnerKonnect read every day from 3 to 11 Dec, each reading with lines.
  const dailyReadings = [3, 4, 5, 6, 7, 8, 9, 10, 11].map((day, i) => ({
    id: 20 + i, read_at: `2026-12-${String(day).padStart(2, '0')}T02:00:00Z`, outcome: 'read', document_count: 3,
  }));

  it('no payment terms, read every day: "Not checked" for want of the terms, never "wasn\'t read"', () => {
    const out = run({ sivs: [siv({ dn: '819000123', truck: '2026-12-01', due: null })], readings: dailyReadings });
    const r = only(out);
    assert.equal(r.outcome, 'not_checked');
    assert.equal(r.why, 'needs_terms');
    assert.equal(out.counts.not_seen, 0, 'with no due date a later reading that lacks it proves nothing');
    assert.deepEqual(out.bills.not_seen, []);
  });

  it('due before the third business day after the truck, read every day: "Not checked", never "wasn\'t read"', () => {
    // Truck Tuesday 1 Dec, due Thursday 3 Dec; a bill reaches PartnerKonnect from Friday 4 Dec.
    const out = run({ sivs: [siv({ dn: '819000126', truck: '2026-12-01', due: '2026-12-03' })], readings: dailyReadings });
    const r = only(out);
    assert.equal(r.outcome, 'not_checked');
    assert.equal(r.why, 'due_before_reach');
    assert.equal(out.counts.not_seen, 0);
  });

  it('due on the third business day itself: there is a day it should be there', () => {
    const sivs = [siv({ dn: '819000127', truck: '2026-12-01', due: '2026-12-04' })];
    assert.equal(only(run({ sivs, readings: dailyReadings })).outcome, 'not_seen');
    const missed = only(run({ sivs, readings: dailyReadings.filter((r) => !r.read_at.startsWith('2026-12-04')) }));
    assert.equal(missed.outcome, 'not_checked');
    assert.equal(missed.why, 'not_read_while_open', 'the one day it was open went unread');
  });

  it('a reading with no lines, and a failed reading, do not count', () => {
    const r = only(run({
      sivs: [siv({ dn: '819000124', truck: '2026-12-01', due: '2026-12-08' })],
      readings: [
        { id: 5, read_at: '2026-12-05T02:00:00Z', outcome: 'read', document_count: 0 },
        { id: 6, read_at: '2026-12-07T02:00:00Z', outcome: 'failed', document_count: 0 },
      ],
    }));
    assert.equal(r.outcome, 'not_checked');
    assert.equal(r.why, 'not_read_while_open');
  });

  it('three business days counted across a weekend', () => {
    // Truck Friday 4 Dec → expected from Wednesday 9 Dec.
    const sivs = [siv({ dn: '819000125', truck: '2026-12-04', due: '2026-12-19' })];
    const tuesday = only(run({ sivs, readings: [{ id: 5, read_at: '2026-12-08T02:00:00Z', outcome: 'read', document_count: 3 }] }));
    assert.equal(tuesday.outcome, 'not_checked');
    const wednesday = only(run({ sivs, readings: [{ id: 5, read_at: '2026-12-09T02:00:00Z', outcome: 'read', document_count: 3 }] }));
    assert.equal(wednesday.outcome, 'not_seen');
    const early = only(run({ sivs, today: '2026-12-08', readings: [] }));
    assert.equal(early.why, 'too_early', 'on the Tuesday it is still too early');
  });

  it('the wrong Delivery No.: same day, same amount, named on both rows', () => {
    const out = run({
      sivs: [siv({ dn: '819000156', truck: '2026-12-01', due: '2026-12-08', amount: 984000 })],
      documents: [doc({ no: '5900000165', dn: '819000165', date: '2026-12-01', amt: '9840.00' })],
      readings: [
        { id: 1, read_at: '2026-12-03T06:41:00Z', outcome: 'read', document_count: 1 },
        { id: 2, read_at: '2026-12-07T06:41:00Z', outcome: 'read', document_count: 1 },
      ],
    });
    const r = out.sivs[0];
    assert.equal(r.outcome, 'not_seen');
    assert.deepEqual(r.maybe, ['819000165']);
    assert.equal(out.bills.not_entered.length, 1);
    assert.deepEqual(out.bills.not_entered[0].maybe.map((m) => m.delivery_no), ['819000156']);
  });

  it('a different day or amount is no suggestion', () => {
    const out = run({
      sivs: [siv({ dn: '819000157', truck: '2026-12-01', amount: 984000 })],
      documents: [doc({ no: '5900000166', dn: '819000166', date: '2026-12-02', amt: '9840.00' })],
    });
    assert.deepEqual(out.sivs[0].maybe, []);
    assert.deepEqual(out.bills.not_entered[0].maybe, []);
  });

  describe('a bill that may have been paid, and cleared, before any reading saw it', () => {
    // Truck 1 Dec on 30-day terms: due 31 Dec. It should be on the AR from 4 Dec, but
    // PartnerKonnect is first read on 20 Dec, with other lines on it and not this bill.
    const inputs = {
      sivs: [siv({ dn: '819000900', truck: '2026-12-01', due: '2026-12-31' })],
      readings: [{ id: 30, read_at: '2026-12-20T02:00:00Z', outcome: 'read', document_count: 5 }],
    };

    it('"Not checked": the AR was not read while it could be open, and the SIV is marked so', () => {
      for (const today of ['2026-12-20', '2026-12-31', '2027-01-01']) {
        const out = run({ ...inputs, today });
        const r = only(out);
        assert.equal(r.outcome, 'not_checked', today);
        assert.equal(r.why, 'not_read_while_open');
        assert.equal(r.before_first_reading, true, 'listed with the paid SIVs on the sheet');
        assert.equal(r.expected_from, '2026-12-04');
        assert.equal(out.counts.not_seen, 0, 'never in the bar\'s count');
        assert.deepEqual(out.bills.not_seen, [], 'nor the list\'s group');
      }
    });

    it('the AR read from the day it should be there: still "Not seen", not marked', () => {
      const out = run({
        ...inputs,
        today: '2026-12-20',
        readings: [{ id: 29, read_at: '2026-12-04T02:00:00Z', outcome: 'read', document_count: 5 }, ...inputs.readings],
      });
      const r = only(out);
      assert.equal(r.outcome, 'not_seen');
      assert.equal(r.before_first_reading, undefined);
      assert.equal(out.counts.not_seen, 1);
    });

    it('a truck dated before the first reading whose bill should be there from that day: not marked', () => {
      // Truck Tue 8 Dec, first read Fri 11 Dec: it should be there from 11 Dec itself.
      const r = only(run({
        sivs: [siv({ dn: '819000905', truck: '2026-12-08', due: '2026-12-23' })],
        readings: [{ id: 31, read_at: '2026-12-11T02:00:00Z', outcome: 'read', document_count: 5 }],
        today: '2026-12-12',
      }));
      assert.equal(r.outcome, 'not_seen');
    });

    it('a reading with no lines is no first reading', () => {
      const r = only(run({
        ...inputs,
        today: '2026-12-20',
        readings: [{ id: 28, read_at: '2026-12-02T02:00:00Z', outcome: 'read', document_count: 0 }, ...inputs.readings],
      }));
      assert.equal(r.before_first_reading, true);
    });

    it('the bar with one not yet due and one past its due date counts only the first', () => {
      // Read on 3 and 7 Dec, today 11 Dec: one bill was due on the 8th, the other is due on the 31st.
      const out = run({
        sivs: [
          siv({ dn: '819000901', truck: '2026-12-01', due: '2026-12-08' }),
          siv({ dn: '819000902', truck: '2026-12-01', due: '2026-12-31' }),
        ],
        readings: [
          { id: 29, read_at: '2026-12-03T02:00:00Z', outcome: 'read', document_count: 5 },
          { id: 30, read_at: '2026-12-07T02:00:00Z', outcome: 'read', document_count: 5 },
        ],
      });
      assert.deepEqual(out.sivs.map((s) => s.outcome), ['not_seen', 'not_seen']);
      assert.equal(out.counts.not_seen, 1);
      assert.deepEqual(out.bills.not_seen.map((b) => b.delivery_no), ['819000902']);
    });

    it('the wrong Delivery No. suggestion still names both rows once the SIV is past its due date', () => {
      const out = run({
        sivs: [siv({ dn: '819000903', truck: '2026-12-01', due: '2026-12-08', amount: 984000 })],
        documents: [doc({ no: '5900000904', dn: '819000904', date: '2026-12-01', amt: '9840.00' })],
        readings: [
          { id: 1, read_at: '2026-12-03T06:41:00Z', outcome: 'read', document_count: 1 },
          { id: 2, read_at: '2026-12-07T06:41:00Z', outcome: 'read', document_count: 1 },
        ],
      });
      assert.deepEqual(out.bills.not_seen, [], 'due 8 Dec, today 11 Dec');
      assert.deepEqual(out.sivs[0].maybe, ['819000904']);
      assert.deepEqual(out.bills.not_entered[0].maybe.map((m) => m.delivery_no), ['819000903']);
    });
  });
});

// ── PartnerKonnect lines with no SIV in the app ───────────────────────────────

describe('PartnerKonnect lines with no SIV', () => {
  it('a voided SIV is ignored, so its bill is "Not entered"', () => {
    const out = run({
      sivs: [siv({ dn: '819000130', voided_at: '2026-12-05T00:00:00Z' })],
      documents: [doc({ no: '5900000030', dn: '819000130', amt: '10000.00' })],
    });
    assert.equal(out.sivs.length, 0);
    assert.deepEqual(out.bills.not_entered.map((b) => b.delivery_no), ['819000130']);
  });

  it('"Not entered" with two lines under one Delivery No.: one row, with its total', () => {
    const out = run({
      documents: [
        doc({ no: '5900000031', dn: '819000131', date: '2026-12-02', due: '2026-12-09', amt: '12000.00' }),
        doc({ no: '1400000031', dn: '819000131', ref: '', date: '2026-12-05', due: '2026-12-05', amt: '-2000.00' }),
      ],
    });
    assert.equal(out.bills.not_entered.length, 1);
    const b = out.bills.not_entered[0];
    assert.equal(b.total, 1000000);
    assert.equal(b.doc_date, '2026-12-02');
    assert.equal(b.due_date, '2026-12-09');
    assert.equal(b.lines.length, 2);
    assert.equal(out.counts.not_entered, 1);
  });

  it('"Not entered" lists only Delivery Nos. on the statement as last read', () => {
    const out = run({ documents: [doc({ no: '5900000032', dn: '819000132', amt: '1000.00', seen: 1 })] });
    assert.equal(out.bills.not_entered.length, 0);
  });

  it('"Others": lines with no Delivery No., with PartnerKonnect\'s own label', () => {
    const out = run({
      documents: [
        doc({ no: '1900000040', asg: 'LPP_26P11_GT', ref: '136001', amt: '1250.00' }),
        doc({ no: '1900000041', asg: '26P12 VIP', ref: '136002', amt: '-6552.76' }),
        doc({ no: '1900000042', asg: '26P12 VIP', ref: '136003', amt: '-10.00', seen: 1 }),
      ],
    });
    assert.deepEqual(out.bills.others.map((o) => [o.label, o.amount]), [['LPP_26P11_GT', 125000], ['26P12 VIP', -655276]]);
    assert.equal(out.counts.others, 2, 'only lines on the statement as last read');
  });

  it('the store\'s own payments stay out', () => {
    const out = run({
      sivs: [siv({ dn: '819000135' })],
      documents: [
        // The customer number in Assignment No., the payment's own number in Reference No.
        doc({ no: '1900000050', asg: '0507000123', dn: '507000123', ref: '134001', amt: '-50000.00' }),
        doc({ no: '1900000051', asg: '7000123', ref: '134002', amt: '-20000.00' }),
        doc({ no: '5900000035', dn: '819000135', amt: '10000.00' }),
      ],
    });
    assert.equal(out.bills.not_entered.length, 0);
    assert.equal(out.bills.others.length, 0);
    assert.equal(out.counts.bills, 1, 'only the SIV bill is on the statement');
  });

  it('only what an offset left, under a Delivery No. with no SIV: marked, and never a Delivery No. typed wrong', () => {
    // An SIV typed as 819000698 came on 2 Dec for ₱4,500.00. Two Delivery Nos. with no SIV
    // show that day and amount: 819000604 only as what an offset left, 819000605 as a bill.
    const out = run({
      sivs: [siv({ dn: '819000698', truck: '2026-12-02', due: '2026-12-09', amount: 450000 })],
      documents: [
        doc({ no: '5900000694', dn: '819000604', date: '2026-12-02', amt: '4500.00' }),
        doc({ no: '5900000697', dn: '819000605', date: '2026-12-02', amt: '4500.00' }),
      ],
      offsetting: [{ adjustment_no: 'ADJ0694', clearing_document_no: '1900000694', ara_remarks: '5900000694' }],
    });
    const [left, bill] = out.bills.not_entered;
    assert.equal(left.delivery_no, '819000604');
    assert.equal(left.only_remainder, true);
    assert.equal(left.total, 450000, 'the amount an offset left');
    assert.deepEqual(left.maybe, [], 'not offered as the SIV\'s bill');
    assert.equal(bill.delivery_no, '819000605');
    assert.equal(bill.only_remainder, false);
    assert.deepEqual(bill.maybe.map((m) => m.delivery_no), ['819000698']);
    assert.deepEqual(out.sivs[0].maybe, ['819000605'], 'only the bill is suggested');
    assert.equal(out.counts.not_entered, 2, 'both stay listed and counted');
    assert.equal(out.counts.bills, 2);
  });

  it('a bill with some other Reference No. is still a bill, not a payment', () => {
    const out = run({
      documents: [
        doc({ no: '5900000036', asg: '0819000136', dn: '819000136', ref: '9190000136', amt: '10000.00' }),
        doc({ no: '6900000036', asg: '0819000136', dn: '819000136', ref: '', amt: '-500.00' }),
      ],
    });
    assert.deepEqual(out.bills.not_entered.map((r) => [r.delivery_no, r.total]), [['819000136', 950000]]);
  });
});

// ── The bar ───────────────────────────────────────────────────────────────────

describe('the bar', () => {
  it('counts and pesos cover the checked bills only', () => {
    const out = run({
      sivs: [
        siv({ dn: '819000201', amount: 1000000 }), // matches
        siv({ dn: '819000202', amount: 500000 }), // differs: asks ₱200.00 more
        siv({ dn: '819000203', amount: null, missing: ['printed_total'] }), // can't compare
        siv({ dn: '819000204', amount: 300000 }), // left the statement, still matches
        siv({ dn: '819000205', truck: '2026-12-03', due: '2026-12-14' }), // not seen
        siv({ dn: '819000206', truck: '2026-12-10', due: '2026-12-17' }), // too early
      ],
      documents: [
        doc({ no: '5900000201', dn: '819000201', amt: '10000.00' }),
        doc({ no: '5900000202', dn: '819000202', amt: '5200.00' }),
        doc({ no: '5900000203', dn: '819000203', amt: '7000.00' }),
        doc({ no: '5900000204', dn: '819000204', amt: '3000.00', seen: 1 }),
        doc({ no: '5900000209', dn: '819000209', amt: '9999.00' }), // not entered
        doc({ no: '1900000210', asg: 'LPP_26P11_GT', ref: '136010', amt: '1250.00' }), // others
      ],
    });
    assert.deepEqual(out.counts, {
      bills: 4, checked: 2, matches: 1, differs: 1, cant_compare: 1, not_entered: 1, not_entered_other: 0, others: 1, not_seen: 1,
    });
    assert.deepEqual(out.pesos, { pk_asks: 1520000, should_ask: 1500000, gap: 20000 });
    assert.deepEqual(out.bills.matches.map((b) => b.delivery_no), ['819000201']);
    assert.deepEqual(out.bills.differs.map((b) => b.delivery_no), ['819000202']);
    assert.deepEqual(out.bills.cant_compare.map((b) => b.delivery_no), ['819000203']);
    assert.deepEqual(out.bills.not_seen.map((b) => b.delivery_no), ['819000205']);
    const left = out.sivs.find((s) => s.delivery_no === '819000204');
    assert.equal(left.outcome, 'matches', 'a bill that left the statement keeps its outcome on the SIV');
    assert.equal(left.reading_at, READINGS[0].read_at);
    assert.equal(out.sivs.find((s) => s.delivery_no === '819000206').why, 'too_early');
    assert.equal(out.statement.reading_id, 2);
  });

  it('every bill counted is listed once: an SIV whose bill shows only an offset\'s remainder, or only a credit', () => {
    const out = run({
      sivs: [
        siv({ dn: '819000211', amount: 1000000 }), // matches
        siv({ dn: '819000212', amount: 500000 }), // differs
        siv({ dn: '819000213', amount: null, missing: ['printed_total'] }), // can't compare: the app's side
        siv({ dn: '819000214', amount: 2000000 }), // only what an offset left of it
        siv({ dn: '819000215', amount: 700000 }), // only a credit under it
      ],
      documents: [
        doc({ no: '5900000211', dn: '819000211', amt: '10000.00' }),
        doc({ no: '5900000212', dn: '819000212', amt: '5200.00' }),
        doc({ no: '5900000213', dn: '819000213', amt: '7000.00' }),
        doc({ no: '5900000214', dn: '819000214', amt: '4500.00' }),
        doc({ no: '1400000215', dn: '819000215', ref: '', amt: '-250.00' }),
        doc({ no: '5900000219', dn: '819000219', amt: '9999.00' }), // not entered
      ],
      offsetting: [{ adjustment_no: 'ADJ0214', ara_remarks: '5900000214' }],
    });
    assert.equal(out.counts.bills, 6, 'six Delivery Nos. on the statement');
    const listed = [...out.bills.differs, ...out.bills.cant_compare, ...out.bills.matches, ...out.bills.not_entered]
      .map((b) => b.delivery_no).sort();
    assert.deepEqual(listed, ['819000211', '819000212', '819000213', '819000214', '819000215', '819000219'],
      'each in exactly one group');
    assert.equal(out.counts.matches + out.counts.differs + out.counts.cant_compare + out.counts.not_entered, out.counts.bills);
    assert.deepEqual(out.bills.cant_compare.map((b) => [b.delivery_no, b.why]).sort(),
      [['819000213', undefined], ['819000214', 'only_remainder'], ['819000215', 'no_own_line']]);
    assert.equal(out.counts.checked, 2, 'only the two with a total on both sides are checked');
  });

  it('the statement is the latest reading that read, whatever came after', () => {
    const out = run({
      readings: [...READINGS, { id: 3, read_at: '2026-12-10T08:00:00Z', outcome: 'failed', document_count: 0 }],
      documents: [doc({ no: '5900000301', dn: '819000301', amt: '1.00' })],
    });
    assert.equal(out.statement.reading_id, 2);
    assert.equal(out.counts.not_entered, 1);
  });

  it('nothing entered in the app at all', () => {
    const out = run({
      documents: [
        doc({ no: '5900000401', dn: '819000401', amt: '10000.00' }),
        doc({ no: '5900000402', dn: '819000402', amt: '20000.00' }),
      ],
    });
    assert.deepEqual(out.counts, {
      bills: 2, checked: 0, matches: 0, differs: 0, cant_compare: 0, not_entered: 2, not_entered_other: 0, others: 0, not_seen: 0,
    });
    assert.equal(out.pesos, null, 'no peso line with nothing checked');
    assert.deepEqual(out.sivs, []);
  });

  it('before any reading: no statement, and every SIV not checked', () => {
    const out = run({ readings: [], sivs: [siv({ dn: '819000501', truck: '2026-11-02', due: '2026-11-09' })] });
    assert.equal(out.statement, null);
    assert.equal(out.sivs[0].why, 'not_read_while_open');
    assert.equal(out.counts.bills, 0);
  });
});

// ── Under 1.00 peso is Matches ───────────────────────────────────────────────

describe('an amount difference under 1.00 peso', () => {
  const one = (amt, o = {}) => only(run({
    sivs: [siv({ dn: '819000801', amount: 2454507, due: '2026-12-08', ...o.siv })],
    documents: [doc({ no: '5900000801', dn: '819000801', amt, due: o.due ?? '2026-12-08' })],
  }));

  it('a centavo either way: Matches, with the real gap still given', () => {
    const less = one('24545.06');
    assert.equal(less.outcome, 'matches');
    assert.equal(less.amount_differs, false);
    assert.equal(less.gap, -1, 'the gap is kept, to the centavo');
    assert.equal(less.reason, null);
    const more = one('24546.06');
    assert.equal(more.outcome, 'matches', '0.99 more still matches');
    assert.equal(more.gap, 99);
  });

  it('1.00 peso or more: Differs', () => {
    for (const amt of ['24546.07', '24544.07']) {
      const r = one(amt);
      assert.equal(r.outcome, 'differs', amt);
      assert.equal(r.amount_differs, true);
    }
    assert.equal(SMALL_GAP, 100, 'the threshold is 1.00 peso, in centavos');
  });

  it('a due date that differs still differs, whatever the amount', () => {
    const r = one('24545.06', { due: '2026-12-10' });
    assert.equal(r.outcome, 'differs');
    assert.equal(r.amount_differs, false);
    assert.equal(r.due_differs, true);
  });

  it('the bar counts it with the matches; the pesos keep the real gap', () => {
    const out = run({
      sivs: [siv({ dn: '819000801', amount: 2454507 })],
      documents: [doc({ no: '5900000801', dn: '819000801', amt: '24545.06' })],
    });
    assert.equal(out.counts.matches, 1);
    assert.equal(out.counts.differs, 0);
    assert.deepEqual(out.bills.matches.map((b) => b.delivery_no), ['819000801']);
    assert.equal(out.pesos.gap, -1);
  });
});

// ── "Not in Hub": only the bills still open to pay are counted ───────────────

describe('bills with no SIV: counted only when still open to pay', () => {
  // Each line as the AR showed it in the latest reading: its checkbox and open amount.
  const paying = (o, pay) => ({ ...doc(o), ...pay });
  const out = run({
    documents: [
      paying({ no: '5900000811', dn: '819000811', amt: '38295.00' }, { checkbox_locked: false, open_amount: '38295.00' }),
      paying({ no: '5900000812', dn: '819000812', amt: '20000.00' }, { checkbox_locked: true, open_amount: '0.00' }),
      paying({ no: '5900000813', dn: '819000813', amt: '15000.00' }, { checkbox_locked: true, open_amount: '0.00', amount_paid: '15000.00' }),
      paying({ no: '1400000814', dn: '819000814', amt: '-173.44' }, { checkbox_locked: false, open_amount: '-173.44' }),
    ],
  });
  const row = (dn) => out.bills.not_entered.find((b) => b.delivery_no === dn);

  it('still to pay is counted; previously ticked, paid and a credit are listed, not counted', () => {
    assert.equal(row('819000811').open_to_pay, true);
    assert.equal(row('819000812').open_to_pay, false, 'previously ticked');
    assert.equal(row('819000813').open_to_pay, false, 'paid');
    assert.equal(row('819000814').open_to_pay, false, 'a credit');
    assert.equal(out.counts.not_entered, 1);
    assert.equal(out.counts.not_entered_other, 3);
    assert.equal(out.bills.not_entered.length, 4, 'all four are still listed');
  });

  it('where the paying state is not known (no checkbox read), a positive total is counted and a credit is not', () => {
    const unknown = run({
      documents: [
        doc({ no: '5900000821', dn: '819000821', amt: '9840.00' }),
        doc({ no: '1400000822', dn: '819000822', amt: '-240.00' }),
      ],
    });
    assert.equal(unknown.counts.not_entered, 1);
    assert.equal(unknown.counts.not_entered_other, 1);
  });
});

// ── The route, on the database ────────────────────────────────────────────────

describe('GET /partnerkonnect/check and each SIV\'s outcome on GET /incoming/sivs', () => {
  const express = require('express');
  const cookieParser = require('cookie-parser');
  const jwt = require('jsonwebtoken');
  const http = require('node:http');
  process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://localhost/leyble_hub';
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-32-chars-minimum!!';
  const db = require('../src/db');
  const pkRoutes = require('../src/routes/partnerkonnect');
  const incomingRoutes = require('../src/routes/incoming');
  const { errorHandler } = require('../src/middleware/errorHandler');
  const { before, after } = require('node:test');

  let server;
  let baseUrl;
  let token;
  const productIds = [];
  const deliveryIds = [];
  const readingIds = [];
  const stamp = String(Date.now() % 100000).padStart(5, '0');
  const dn = (n) => `8${stamp}${String(n).padStart(3, '0')}`; // nine digits, as on the paper
  const docNo = (n) => `59${stamp}${String(n).padStart(3, '0')}`;
  let seq = 0;

  before(async () => {
    const { rows: [u] } = await db.query(
      `SELECT id, email, full_name, role FROM users WHERE email = 'alvin@leyblestore.com' LIMIT 1`
    );
    token = jwt.sign({ id: u.id, email: u.email, role: u.role, full_name: u.full_name }, process.env.JWT_SECRET);
    for (const name of ['TEST_PKC_GLASS', 'TEST_PKC_PLASTIC']) {
      const { rows: [p] } = await db.query(
        `INSERT INTO products (name, category, unit, sku, base_wholesale_price, deposit_fee, current_stock, is_active)
         VALUES ($1, 'Softdrinks', 'case', $2, 100, 0, 100, TRUE) RETURNING id`, [name, `${name}_${stamp}`]
      );
      productIds.push(p.id);
    }
    const app = express();
    app.use(express.json({ limit: '10mb' }));
    app.use(cookieParser());
    app.use('/api/v1/partnerkonnect', pkRoutes);
    app.use('/api/v1/incoming', incomingRoutes);
    app.use(errorHandler);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    baseUrl = `http://localhost:${server.address().port}/api/v1`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await db.query(
      `DELETE FROM partnerkonnect_documents
        WHERE first_seen_reading_id = ANY($1::int[]) OR last_seen_reading_id = ANY($1::int[])`, [readingIds]
    );
    await db.query('DELETE FROM partnerkonnect_readings WHERE id = ANY($1::int[])', [readingIds]);
    await db.query('DELETE FROM inventory_audit_logs WHERE product_id = ANY($1::int[])', [productIds]);
    if (deliveryIds.length) {
      const { rows } = await db.query('SELECT DISTINCT truckload_id FROM supplier_deliveries WHERE id = ANY($1::int[])', [deliveryIds]);
      const truckloads = rows.map((r) => r.truckload_id).filter(Boolean);
      await db.query("DELETE FROM activity_logs WHERE entity_type = 'delivery' AND entity_id = ANY($1::int[])", [deliveryIds]);
      await db.query('DELETE FROM supplier_deliveries WHERE id = ANY($1::int[])', [deliveryIds]);
      await db.query("DELETE FROM activity_logs WHERE entity_type = 'truckload' AND entity_id = ANY($1::int[])", [truckloads]);
      await db.query('DELETE FROM supplier_truckload_keys WHERE truckload_id = ANY($1::int[])', [truckloads]);
      await db.query('DELETE FROM supplier_truckloads WHERE id = ANY($1::int[])', [truckloads]);
    }
    await db.query('DELETE FROM supplier_article_matches WHERE product_id = ANY($1::int[])', [productIds]);
    await db.query('DELETE FROM products WHERE id = ANY($1::int[])', [productIds]);
  });

  const call = (p, options = {}) => fetch(`${baseUrl}${p}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(options.headers || {}) },
  });
  const send = async (method, p, body) => {
    const res = await call(p, { method, body: JSON.stringify(body) });
    const json = await res.json();
    return { status: res.status, body: json };
  };

  // 22,253.57 printed, 1 BO case: 287.41 of goods and 150.00 of deposit taken off.
  const enterSiv = async (deliveryNo) => {
    const { status, body } = await send('POST', '/incoming', {
      supplier_name: 'Coca-Cola', delivery_no: deliveryNo, load_no: `PKL${stamp}`, received_at: '2026-12-03',
      payment_terms_days: 7, containers_amount: '6000.00', printed_total: '22253.57',
      items: [
        { product_id: productIds[0], article_no: `9${stamp}1`, cases: 40, unit_price: '300.00', discount_per_case: '10.00', bo_cases: 1 },
        { product_id: productIds[1], article_no: `9${stamp}2`, cases: 10, unit_price: '500.00', discount_per_case: '20.00' },
      ],
      empties: [{ code: '901', description: 'GLASS 1L SHELL', delivered: 40, net: 40, deposit_per_case: '150.00', amount: '6000.00' }],
    });
    assert.equal(status, 201, JSON.stringify(body));
    deliveryIds.push(body.id);
    return body;
  };

  const line = (n, assignment, amount, o = {}) => ({
    kind: 'document', doc_date: o.date || '12/03/26', document_no: docNo(n), reference_no: o.ref ?? assignment,
    assignment_no: assignment, due_date: o.due || '12/10/26', invoice_amount: amount,
    amount_paid: '.00', offsetting_amount: o.offset ?? '.00', open_amount: o.open ?? amount, locked: o.locked,
  });
  const saveReading = async (rows, readAt, offsetting) => {
    const { status, body } = await send('POST', '/partnerkonnect/readings', {
      request_key: `pkc-${stamp}-${++seq}`, read_at: readAt, outcome: 'read', statement_as_of: '01/01/98', rows, offsetting,
    });
    assert.equal(status, 201, JSON.stringify(body));
    readingIds.push(body.reading.id);
    return body.reading;
  };

  it('needs a sign-in, like every route', async () => {
    const res = await fetch(`${baseUrl}/partnerkonnect/check`);
    assert.equal(res.status, 401);
  });

  it('serves the bar, the list and each SIV\'s outcome, and keeps it on the list by SIV', async () => {
    const same = await enterSiv(dn(1));
    const more = await enterSiv(dn(2));
    const reading = await saveReading([
      line(1, `0${dn(1)}`, '21,816.16'),
      line(2, `0${dn(2)}`, '22,253.57'),
      line(3, `0${dn(9)}`, '5,000.00'),
      line(4, `LPP_${stamp}_GT`, '1,250.00', { ref: `13${stamp}` }),
    ], '2098-01-01T06:41:00.000Z');

    const res = await call('/partnerkonnect/check');
    assert.equal(res.status, 200);
    const check = await res.json();
    assert.equal(check.statement.reading_id, reading.id, 'the latest reading is the statement as last read');
    assert.deepEqual(check.counts, {
      bills: 3, checked: 2, matches: 1, differs: 1, cant_compare: 0, not_entered: 1, not_entered_other: 0, others: 1,
      not_seen: check.counts.not_seen,
    });
    assert.deepEqual(check.pesos, { pk_asks: 2181616 + 2225357, should_ask: 2181616 * 2, gap: 43741 });
    assert.deepEqual(check.bills.matches.map((b) => b.siv_id), [same.id]);
    const differs = check.bills.differs[0];
    assert.equal(differs.siv_id, more.id);
    assert.equal(differs.reason, 'taken_off', 'the gap is everything written on the SIV: its BO goods and deposit');
    assert.deepEqual(
      [differs.working.empties_total, differs.working.goods_total, differs.working.deposits_total], [0, 28741, 15000],
      'and no empties are written on it, so none may be named'
    );
    assert.equal(check.sivs, undefined, 'the bar and the list only: every SIV\'s own outcome rides GET /incoming/sivs');
    assert.deepEqual(check.bills.not_entered.map((b) => b.delivery_no), [dn(9)]);
    assert.deepEqual(check.bills.others.map((o) => o.label), [`LPP_${stamp}_GT`]);

    const sivs = await (await call('/incoming/sivs')).json();
    const row = sivs.find((s) => s.id === more.id);
    assert.equal(row.pk_check.outcome, 'differs');
    assert.equal(row.pk_check.gap, 43741);
    assert.equal(row.pk_check.reading_at, '2098-01-01T06:41:00.000Z');
    assert.equal(row.pk_check.lines, undefined, 'List by SIV carries the outcome, not the lines');
    assert.equal(sivs.find((s) => s.id === same.id).pk_check.outcome, 'matches');
  });

  it('a line asking less is held back until a reading with the Offsetting Summary read whole sees it', async () => {
    const less = await enterSiv(dn(5)); // should ask 21,816.16
    const rows = [line(5, `0${dn(5)}`, '4,500.00')];
    await saveReading(rows, '2098-01-02T06:41:00.000Z', { outcome: 'first_page', total_records: 40, records: [] });

    let check = await (await call('/partnerkonnect/check')).json();
    const held = check.bills.cant_compare.find((b) => b.siv_id === less.id);
    assert.ok(held, 'listed under "Can\'t compare yet"');
    assert.equal(held.why, 'maybe_only_remainder');
    assert.equal(held.pk_total, undefined);
    assert.equal(check.bills.differs.some((b) => b.siv_id === less.id), false);
    let row = (await (await call('/incoming/sivs')).json()).find((s) => s.id === less.id);
    assert.equal(row.pk_check.outcome, 'cant_compare');
    assert.equal(row.pk_check.why, 'maybe_only_remainder');

    await saveReading(rows, '2098-01-03T06:41:00.000Z', { outcome: 'all', total_records: 0, records: [] });
    check = await (await call('/partnerkonnect/check')).json();
    const judged = check.bills.differs.find((b) => b.siv_id === less.id);
    assert.ok(judged, 'the summary read whole names no such line: it is a bill, and it differs');
    assert.equal(judged.gap, 450000 - 2181616);
    row = (await (await call('/incoming/sivs')).json()).find((s) => s.id === less.id);
    assert.equal(row.pk_check.outcome, 'differs');
  });

  it('each bill\'s payment state, from the locked checkboxes the reading kept, and the summary', async () => {
    const toPay = await enterSiv(dn(6));
    const onWay = await enterSiv(dn(7));
    await saveReading([
      line(6, `0${dn(6)}`, '21,816.16', { locked: false }),
      line(7, `0${dn(7)}`, '22,253.57', { locked: true, open: '.00' }),
      line(8, `0${dn(8)}`, '5,000.00', { locked: true, open: '.00', offset: '5,000.00' }),
      line(9, '7000999', '-27,253.57', { ref: `PAY${stamp}`, locked: false }),
    ], '2098-01-04T06:41:00.000Z', { outcome: 'all', total_records: 0, records: [] });

    const check = await (await call('/partnerkonnect/check')).json();
    assert.equal(check.statement.statement_as_of, '2098-01-01');
    assert.deepEqual(check.payments, {
      known: true,
      to_pay: { count: 1, total: 2181616 },
      on_way: { count: 1, total: 2225357 },
      paid: 1,
      payment_documents: [{
        document_no: docNo(9), doc_date: '2026-12-03', amount: 2725357, state: 'on_way',
        // The reading before this one read no checkbox.
        bills: { known: false, why: 'not_read' },
      }],
      untied: {
        payments: [docNo(9)], total: 2725357, marked_now: { count: 1, total: 2225357 }, others_tied: false, difference: 500000,
      },
    });
    assert.deepEqual(check.bills.not_entered.find((b) => b.delivery_no === dn(8)).payment, { state: 'paid', amount: null });

    const sivs = await (await call('/incoming/sivs')).json();
    assert.deepEqual(sivs.find((s) => s.id === toPay.id).pk_check.payment, { state: 'to_pay', amount: 2181616 });
    assert.deepEqual(sivs.find((s) => s.id === onWay.id).pk_check.payment, { state: 'on_way', amount: 2225357 });
    assert.equal(sivs.find((s) => s.id === onWay.id).pk_check.outcome, 'differs', 'the check\'s own outcome is unchanged');
  });

  it('a payment lists the bills marked for it, from the readings either side of it, and keeps them when the AR replaces one', async () => {
    const pay = line(20, '7000999', '-15,000.00', { ref: `PAY${stamp}2`, locked: true });
    await saveReading([
      line(21, `0${dn(21)}`, '10,000.00', { locked: false }),
      line(22, `0${dn(22)}`, '5,000.00', { locked: false }),
      line(23, `0${dn(23)}`, '7,000.00', { locked: false }),
    ], '2098-01-05T06:41:00.000Z');
    await saveReading([
      line(21, `0${dn(21)}`, '10,000.00', { locked: true, open: '.00' }),
      line(22, `0${dn(22)}`, '5,000.00', { locked: true }),
      line(23, `0${dn(23)}`, '7,000.00', { locked: false }),
      pay,
    ], '2098-01-06T06:41:00.000Z');

    let check = await (await call('/partnerkonnect/check')).json();
    let mine = check.payments.payment_documents.find((d) => d.document_no === docNo(20));
    assert.equal(mine.amount, 1500000);
    assert.equal(mine.bills.known, true);
    assert.deepEqual(mine.bills.lines.map((l) => [l.delivery_no, l.amount, l.now]),
      [[dn(21), 1000000, 'here'], [dn(22), 500000, 'here']]);
    assert.equal(mine.bills.difference, 0);

    // The AR takes the second bill off and puts a smaller line under a new Document No. in its place.
    await saveReading([
      line(21, `0${dn(21)}`, '10,000.00', { locked: true, open: '.00' }),
      line(24, `0${dn(22)}`, '4,000.00', { locked: true }),
      line(23, `0${dn(23)}`, '7,000.00', { locked: false }),
      pay,
    ], '2098-01-07T06:41:00.000Z');
    check = await (await call('/partnerkonnect/check')).json();
    mine = check.payments.payment_documents.find((d) => d.document_no === docNo(20));
    assert.deepEqual(mine.bills.lines.map((l) => l.delivery_no), [dn(21), dn(22)], 'the same bills, kept');
    const replaced = mine.bills.lines[1];
    assert.equal(replaced.now, 'replaced');
    assert.deepEqual(replaced.by, { document_no: docNo(24), amount: 400000 });
    assert.equal(mine.bills.total, 1500000);
    assert.equal(mine.bills.now_total, 1400000);
    assert.equal(mine.bills.now_difference, 100000, 'the payment is larger than the bills as the AR shows them now');
    assert.deepEqual(check.payments.on_way, { count: 2, total: 1400000 });
    assert.equal(check.payments.untied, null);
  });

  it('a few queries whatever the number of SIVs', async () => {
    const realQuery = db.query.bind(db);
    let n = 0;
    db.query = (...args) => { n += 1; return realQuery(...args); };
    try {
      await call('/partnerkonnect/check');
      const first = n;
      await enterSiv(dn(3));
      await enterSiv(dn(4));
      n = 0;
      await call('/partnerkonnect/check');
      assert.equal(n, first);
      // + 1, in parallel with the rest: how often the truck's first-guess day was right;
      // + 1, in parallel too: the rows of the readings either side of each payment.
      assert.ok(n <= 10, `${n} queries (the sign-in check, the SIVs and their parts, the kept documents, records and readings, the readings' rows, the guesses)`);
    } finally {
      db.query = realQuery;
    }
  });
});
