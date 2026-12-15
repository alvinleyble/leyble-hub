import React from 'react';
import { TagBadge } from '../../components/ui/Badge';
import { paperNumberKey } from '../../utils/sivTotals.js';
import { assignmentNoFor } from '../../utils/partnerKonnect.js';
import { isArchived } from '../../utils/sivArchive.js';
import { Pill } from './TruckloadPanel.jsx';
import { MARKS, statusLabel, statusTone, truckloadNumber } from './truckloadStatus.js';
import { NEEDS, arAmount, gapDiffers, gapWords, outcomeDetails } from './partnerkonnect/checkWords.js';
import { OutcomePill, PaymentPill } from './partnerkonnect/PartnerKonnectCheckList.jsx';
import { reportedWords } from './sivReport.js';

// The sheet: Incoming Supplies' first screen, one line per SIV, arranged as the AR's
// Payment page is — Doc. Date, Assignment No., Due Date, Invoice Amount — and written the
// way the AR writes them (11/07/26, the Delivery No. with its leading zero, no peso
// sign), oldest first, with one Total line at the bottom. Under Invoice Amount sit two
// figures: what the AR should ask by our papers, and what the last reading of the AR
// holds for the SIV. Then the check's outcome for it.
//
// The rows are GET /incoming/sivs (offline/sivList.js) with this device's waiting SIVs
// merged in. Two kinds of line come from the truckload list instead, because that route
// carries no row for them and they must stay reachable: a voided truckload (its voided
// SIVs are inside it; its line shows only with "Show voided") and an entry from before
// SIVs (no Delivery No.).
//
// Paying (the AR's locked checkboxes, `pk_check.payment`): each SIV the AR shows as still
// to pay, previously ticked, or paid wears that label, and the list is grouped — not paid
// yet (still to pay, and every line with no label), then previously ticked, then paid,
// newest first. An SIV whose truck came before the app first read the AR and that no
// reading ever showed (`pk_check.before_first_reading`: "Not checked", most likely paid
// before the app looked) goes with the paid ones. Page 1 holds the first two groups whole,
// never cut short; the paid SIVs follow on pages of 20 (paginateSheet). Each group's Total
// covers the whole group under the find box and the filters, never only the page shown.
// Before any reading has given the locked state, there is one group and one Total.

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 'YYYY-MM-DD', or the day a timestamp fell on here. */
export function dayOf(v) {
  if (!v) return null;
  const s = String(v);
  if (DAY_RE.test(s)) return s;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString('en-CA');
}

/** As the AR writes a date: "11/07/26". */
export function arDate(v) {
  const m = DAY_RE.exec(dayOf(v) || '');
  return m ? `${m[2]}/${m[3]}/${m[1].slice(2)}` : '';
}

const totalDiffers = (r) => Boolean(r.delivery_no && r.printed_total != null && !r.total_rule);

/**
 * Every line of the sheet, oldest Doc. Date first.
 * @param {object[]} sivRows    the list by SIV, waiting SIVs merged in (mergeSivRows)
 * @param {object[]} truckloads the truckload list, waiting papers merged in
 */
export function sheetLines(sivRows = [], truckloads = []) {
  const lines = sivRows.map((r) => ({
    key: `siv-${r.id}`, kind: 'siv', row: r, day: r.truck_day || dayOf(r.received_at),
    deliveryNo: r.delivery_no, numbers: [r.delivery_no_key || r.delivery_no, r.load_no_key || r.load_no],
  }));
  for (const t of truckloads) {
    const day = dayOf(t.received_at);
    if (t.status === 'voided') {
      lines.push({ key: `voided-${t.id}`, kind: 'voided', truckload: t, day, numbers: [t.number_key] });
      continue;
    }
    for (const s of t.sivs || []) {
      if (s.delivery_no) continue;
      lines.push({ key: `entry-${s.id}`, kind: 'entry', truckload: t, entry: s, day, numbers: [s.load_no] });
    }
  }
  return lines.sort((a, b) => String(a.day || '').localeCompare(String(b.day || ''))
    || String(a.deliveryNo || '').localeCompare(String(b.deliveryNo || '')));
}

/** A line's payment state, or null: still to pay, previously ticked, paid (the AR's own). */
export const paymentOf = (line) => (line.kind === 'siv' ? line.row.pk_check?.payment?.state || null : null);

/** A line's check outcome, or null: Differs, Matches, Not in AR… (the server's own). */
export const outcomeOf = (line) => (line.kind === 'siv' ? line.row.pk_check?.outcome || null : null);

/** An SIV the AR was never read for while its bill could be open: listed with the paid ones. */
export const beforeFirstReading = (line) => line.kind === 'siv' && line.row.pk_check?.before_first_reading === true;

// The group a line is in on the sheet: 'to_pay' (not paid yet, or no label), 'on_way'
// (previously ticked) or 'paid' (paid, or before the first reading).
const groupOf = (line) => (beforeFirstReading(line) ? 'paid' : paymentOf(line) || 'to_pay');

/**
 * True for the line of an archived SIV: sixty days after its truck came
 * (utils/sivArchive.js, from the day the server sends as `archive_day`). Only an SIV
 * line is ever archived; a row from an older server carries no day and never is.
 */
export function isArchivedLine(line, now = new Date()) {
  return line.kind === 'siv' && isArchived(line.row?.archive_day, now);
}

/** True for the grey line of a voided truckload. */
export const isVoidedLine = (line) => line.kind === 'voided';

/**
 * The lines the find box and the filters leave: by Delivery No. typed with or without
 * its leading zero, or part of it, or by Load No.; and by Doc. Date. The archived SIVs
 * only with `archived` (and then nothing else, newest truck first); without it, every
 * line but theirs. A voided truckload's line only with `voided` ("Show voided"); it is
 * never an archived line, so it shows beside the live ones.
 */
export function filterLines(lines, {
  query = '', fromDate = '', toDate = '', archived = false, voided = false, payment = '', outcome = '', now = new Date(),
} = {}) {
  const key = paperNumberKey(String(query || '').replace(/\s+/g, ''));
  const out = lines.filter((l) => {
    if (isArchivedLine(l, now) !== Boolean(archived)) return false;
    if (!voided && isVoidedLine(l)) return false;
    if (payment && paymentOf(l) !== payment) return false;
    if (outcome && outcomeOf(l) !== outcome) return false;
    if (key && !l.numbers.some((n) => {
      const k = paperNumberKey(n);
      return k && (k === key || k.includes(key));
    })) return false;
    if (fromDate && (!l.day || l.day < fromDate)) return false;
    if (toDate && (!l.day || l.day > toDate)) return false;
    return true;
  });
  return archived ? out.reverse() : out;
}

/**
 * What the AR has already taken off an SIV it shows as still to pay — a part paid, or
 * offset — so that only what it still has open is left: its whole total less that open
 * amount (`pk_check.payment.amount`, the figure the Check AR bar's Still to pay adds).
 * 0 when the SIV is not still to pay or the open amount is not known.
 */
const takenOffOnAr = (row) => {
  const pay = row.pk_check?.payment;
  return pay?.state === 'to_pay' && Number.isInteger(pay.amount) ? row.pk_check.pk_total - pay.amount : 0;
};

/**
 * The Total line: both figures added over the SIVs shown that have both, i.e. a figure
 * on the AR and one by our papers. Null when there are none.
 *
 * `stillOpen` (the still-to-pay group): each SIV counts at what the AR still has open,
 * not its whole total. What the AR already took off comes off both columns, so the By
 * our papers column is what our papers say is still to pay, and the gap between the two
 * is the same as without it: only where our papers and the AR differ.
 */
export function sheetTotal(lines, { stillOpen = false } = {}) {
  const counted = lines.filter((l) => l.kind === 'siv' && l.row.amount != null && l.row.pk_check?.pk_total != null);
  if (!counted.length) return null;
  const taken = (l) => (stillOpen ? takenOffOnAr(l.row) : 0);
  const ours = counted.reduce((s, l) => s + l.row.amount - taken(l), 0);
  const ar = counted.reduce((s, l) => s + l.row.pk_check.pk_total - taken(l), 0);
  return { count: counted.length, ours, ar, gap: ar - ours };
}

const theSivs = (n) => (n === 1 ? 'the 1 SIV' : `the ${n} SIVs`);
const TOTAL_WORDS = {
  all: (n) => `Total, ${theSivs(n)} on the AR`,
  unpaid: (n) => `Total still to pay, ${theSivs(n)} on the AR`,
  on_way: (n) => `Total previously ticked, ${theSivs(n)} on the AR`,
  paid: (n) => `Total paid, ${theSivs(n)} on the AR`,
};

export const PAID_PER_PAGE = 20;

const byDayNewestFirst = (a, b) => String(b.day || '').localeCompare(String(a.day || ''))
  || String(b.deliveryNo || '').localeCompare(String(a.deliveryNo || ''));

/**
 * The lines of one page, and the Totals it shows. Page 1: every line not paid yet (still
 * to pay, or no label), then every line previously ticked, in the order given — all of
 * them, never cut short. Pages 2 on: the paid lines, and the SIVs from before the first
 * reading, newest first, PAID_PER_PAGE to a page. Each Total covers its whole group,
 * whichever page is shown. With no payment state on any line and none from before the
 * first reading, one group and today's one Total.
 *
 * @param {object[]} lines  filterLines(), in its order
 * @param {number}   page   1-based; out of range is brought back in
 * @returns {{ page: number, pageCount: number, lines: object[], totals: object[],
 *             nothingUnpaid: boolean, grouped: boolean }}
 *   totals: [{ key, label, total }] — total as sheetTotal gives it; a group with no SIV
 *   on the AR has none
 */
export function paginateSheet(lines, page = 1) {
  const grouped = lines.some((l) => paymentOf(l) || beforeFirstReading(l));
  if (!grouped) {
    const total = sheetTotal(lines);
    return {
      page: 1, pageCount: 1, lines, grouped, nothingUnpaid: false,
      totals: total ? [{ key: 'all', label: TOTAL_WORDS.all(total.count), total }] : [],
    };
  }
  const unpaid = lines.filter((l) => groupOf(l) === 'to_pay');
  const onWay = lines.filter((l) => groupOf(l) === 'on_way');
  const paid = lines.filter((l) => groupOf(l) === 'paid').sort(byDayNewestFirst);
  const pageCount = 1 + Math.ceil(paid.length / PAID_PER_PAGE);
  const at = Math.min(Math.max(1, Math.floor(Number(page) || 1)), pageCount);
  const totalOf = (key, group) => {
    const total = sheetTotal(group, { stillOpen: key === 'unpaid' });
    return total ? [{ key, label: TOTAL_WORDS[key](total.count), total }] : [];
  };
  if (at === 1) {
    return {
      page: 1, pageCount, grouped, lines: [...unpaid, ...onWay],
      nothingUnpaid: unpaid.length + onWay.length === 0,
      totals: [...totalOf('unpaid', unpaid), ...totalOf('on_way', onWay)],
    };
  }
  const from = (at - 2) * PAID_PER_PAGE;
  return {
    page: at, pageCount, grouped, nothingUnpaid: false,
    lines: paid.slice(from, from + PAID_PER_PAGE),
    totals: totalOf('paid', paid),
  };
}

// ── Cells ────────────────────────────────────────────────────────────────────

function Ours({ r }) {
  if (r.amount === null || r.amount === undefined) {
    return (
      <span className="text-base text-amber-900 font-semibold" data-testid="siv-list-amount">
        — {(r.missing || []).map((m) => NEEDS[m]).filter(Boolean).join('; ')}
      </span>
    );
  }
  return <span className="text-base font-bold tabular-nums whitespace-nowrap text-slate-900" data-testid="siv-list-amount">{arAmount(r.amount)}</span>;
}

const OnAr = ({ r }) => (
  <span className="text-base tabular-nums whitespace-nowrap text-slate-900" data-testid="siv-list-ar-amount">
    {r.pk_check?.pk_total != null ? arAmount(r.pk_check.pk_total) : '—'}
  </span>
);

const Due = ({ r }) => (r.due_date
  ? <span className="tabular-nums whitespace-nowrap" data-testid="siv-list-due">{arDate(r.due_date)}</span>
  : <span className="text-amber-900" data-testid="siv-list-due">Needs the payment terms</span>);

function Assignment({ line, big = false }) {
  const cls = `${big ? 'text-lg' : 'text-base'} font-bold text-slate-900 tabular-nums`;
  if (line.kind === 'siv') return <span className={cls} data-testid="siv-list-assignment">{assignmentNoFor(line.row.delivery_no)}</span>;
  if (line.kind === 'voided') return <span className={cls}>{truckloadNumber(line.truckload)}</span>;
  return <span className={cls}>—</span>;
}

/** The outcome's label, or what the line is when it is not an SIV with one. */
function Label({ line }) {
  if (line.kind === 'voided') {
    return <Pill tone={statusTone('voided')} testId="siv-list-voided">{statusLabel('voided')}</Pill>;
  }
  if (line.kind === 'siv' && line.row.pk_check?.outcome) {
    return <OutcomePill outcome={line.row.pk_check.outcome} data-testid="siv-list-pk-outcome" />;
  }
  return null;
}

/** Still to pay, Previously ticked or Paid, as the AR shows it; nothing when not known. */
const Paying = ({ line }) => (paymentOf(line)
  ? <PaymentPill state={paymentOf(line)} data-testid="siv-list-payment" />
  : null);

function Details({ line }) {
  if (line.kind === 'entry') {
    return (
      <p className="text-base text-slate-800">
        Entered before SIVs{line.entry.supplier_name ? ` · ${line.entry.supplier_name}` : ''}
      </p>
    );
  }
  if (line.kind !== 'siv') return null;
  const details = outcomeDetails(line.row.pk_check, arAmount);
  if (!details.length) return null;
  return (
    <div data-testid="siv-list-pk">
      {details.map((d) => <p key={d} className="text-base text-slate-800">{d}</p>)}
    </div>
  );
}

/**
 * Small, where the waiting-to-sync tag sits: what the truckload list used to mark, and
 * "Reported <day>" once the SIV's difference was reported (migration 070).
 */
function Tags({ line }) {
  if (line.kind !== 'siv') return null;
  const r = line.row;
  if (!r._unsynced && !totalDiffers(r) && !r.reported_at) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {totalDiffers(r) && <Pill tone={MARKS.totalDiffers.tone} testId="siv-list-total-differs">{MARKS.totalDiffers.label}</Pill>}
      {r.reported_at && <Pill tone="bg-slate-100 text-slate-800 border-slate-300" testId="siv-list-reported">{reportedWords(r.reported_at)}</Pill>}
      {r._unsynced && <TagBadge kind="unsynced" />}
    </div>
  );
}

// The warning colour only for a gap of 1.00 peso or more (SMALL_GAP), as each SIV's own check.
const GapWords = ({ total }) => (total.gap
  ? (
    <span className={`text-base font-bold ${gapDiffers(total.gap) ? 'text-amber-900' : 'text-slate-800'}`} data-testid="siv-list-total-gap">
      {gapWords(total.gap, arAmount)}
    </span>
  )
  : null);

// ── The sheet ────────────────────────────────────────────────────────────────

// One label and its figure on a phone card. Each pair keeps its own row, so a long figure
// on one row never squeezes the labels of the others.
function CardRow({ label, children }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="min-w-0 text-slate-600">{label}</dt>
      <dd className="text-right">{children}</dd>
    </div>
  );
}

/**
 * @param {object[]} lines    the page's lines (paginateSheet), or sheetLines() filtered
 * @param {object[]} [totals] [{ key, label, total }] (paginateSheet); without it, one
 *                            Total over the lines given
 * @param {Function} onOpen   (line) open its truckload
 */
export default function SivSheet({ lines, totals: totalsProp, onOpen }) {
  const totals = totalsProp || (() => {
    const t = sheetTotal(lines);
    return t ? [{ key: 'all', label: TOTAL_WORDS.all(t.count), total: t }] : [];
  })();
  const sivNo = (l) => (l.kind === 'siv' ? l.row.delivery_no : undefined);
  const dim = (l) => (l.kind === 'voided' ? 'text-slate-600' : 'text-slate-900');

  return (
    <div className="bg-white rounded-xl border border-slate-300 overflow-hidden" data-testid="siv-sheet">
      {/* Phone + upright tablet: cards, the same words in the same order */}
      <ul className="lg:hidden divide-y divide-slate-200">
        {lines.map((l) => (
          <li key={l.key}>
            <button type="button" onClick={() => onOpen(l)} data-testid="siv-list-row" data-delivery-no={sivNo(l)}
                    className="w-full text-left px-4 py-3 min-h-[48px] hover:bg-blue-50 focus-visible:outline-none
                               focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-slate-600">Assignment No.</p>
                  <Assignment line={l} big />
                </div>
                <div className="shrink-0 flex flex-col items-end gap-1.5"><Label line={l} /><Paying line={l} /></div>
              </div>
              <dl className={`mt-2 space-y-1 text-base ${dim(l)}`}>
                <CardRow label="Doc. Date"><span className="tabular-nums" data-testid="siv-list-doc-date">{arDate(l.day)}</span></CardRow>
                {l.kind === 'siv' && (
                  <>
                    <CardRow label="Due Date"><Due r={l.row} /></CardRow>
                    <CardRow label="Invoice Amount, by our papers"><Ours r={l.row} /></CardRow>
                    <CardRow label="Invoice Amount, on the AR"><OnAr r={l.row} /></CardRow>
                  </>
                )}
              </dl>
              <div className="mt-1 space-y-1">
                <Details line={l} />
                <Tags line={l} />
              </div>
            </button>
          </li>
        ))}
        {totals.map(({ key, label, total }) => (
          <li key={key} className="px-4 py-3 bg-slate-50" data-testid="siv-list-total" data-total={key}>
            <p className="text-base font-bold text-slate-900" data-testid="siv-list-total-label">{label}</p>
            <dl className="mt-1 space-y-1 text-base text-slate-900">
              <CardRow label="By our papers"><span className="font-bold tabular-nums" data-testid="siv-list-total-ours">{arAmount(total.ours)}</span></CardRow>
              <CardRow label="On the AR"><span className="tabular-nums" data-testid="siv-list-total-ar">{arAmount(total.ar)}</span></CardRow>
            </dl>
            <GapWords total={total} />
          </li>
        ))}
      </ul>

      {/* Landscape tablet: the AR's columns, in the AR's order */}
      <table className="hidden lg:table w-full text-base">
        <thead>
          <tr className="bg-slate-50 text-slate-600 text-sm uppercase tracking-wider">
            <th rowSpan={2} className="text-left px-4 py-3 font-semibold align-bottom border-b border-slate-400">Doc. Date</th>
            <th rowSpan={2} className="text-left px-4 py-3 font-semibold align-bottom border-b border-slate-400">Assignment No.</th>
            <th rowSpan={2} className="text-left px-4 py-3 font-semibold align-bottom border-b border-slate-400">Due Date</th>
            <th colSpan={2} className="text-center px-4 pt-3 pb-1 font-semibold border-b border-slate-300">Invoice Amount</th>
            <th rowSpan={2} className="text-left px-4 py-3 font-semibold align-bottom border-b border-slate-400">Result</th>
          </tr>
          <tr className="bg-slate-50 text-slate-600 text-sm uppercase tracking-wider">
            <th className="text-right px-4 pt-1 pb-3 font-semibold border-b border-slate-400">By our papers</th>
            <th className="text-right px-4 pt-1 pb-3 font-semibold border-b border-slate-400">On the AR</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.key} onClick={() => onOpen(l)} data-testid="siv-list-row" data-delivery-no={sivNo(l)}
                className={`border-t border-slate-300 hover:bg-blue-50 cursor-pointer align-top ${dim(l)}`}>
              <td className="px-4 py-3 tabular-nums whitespace-nowrap">{arDate(l.day)}</td>
              <td className="px-4 py-3"><Assignment line={l} /></td>
              <td className="px-4 py-3">{l.kind === 'siv' ? <Due r={l.row} /> : null}</td>
              <td className="px-4 py-3 text-right">{l.kind === 'siv' ? <Ours r={l.row} /> : null}</td>
              <td className="px-4 py-3 text-right">{l.kind === 'siv' ? <OnAr r={l.row} /> : null}</td>
              <td className="px-4 py-3 min-w-[16rem]">
                <div className="space-y-1">
                  <div className="flex flex-wrap gap-1.5"><Label line={l} /><Paying line={l} /></div>
                  <Details line={l} />
                  <Tags line={l} />
                </div>
              </td>
            </tr>
          ))}
        </tbody>
        {totals.length > 0 && (
          <tfoot>
            {totals.map(({ key, label, total }, i) => (
              <tr key={key} className={`${i ? 'border-t border-slate-300' : 'border-t-2 border-slate-400'} bg-slate-50`}
                  data-testid="siv-list-total" data-total={key}>
                <td colSpan={3} className="px-4 py-3 font-bold text-slate-900" data-testid="siv-list-total-label">{label}</td>
                <td className="px-4 py-3 text-right font-bold tabular-nums whitespace-nowrap" data-testid="siv-list-total-ours">{arAmount(total.ours)}</td>
                <td className="px-4 py-3 text-right tabular-nums whitespace-nowrap" data-testid="siv-list-total-ar">{arAmount(total.ar)}</td>
                <td className="px-4 py-3"><GapWords total={total} /></td>
              </tr>
            ))}
          </tfoot>
        )}
      </table>
    </div>
  );
}

const PAGER_BUTTON = `min-h-[48px] min-w-[48px] rounded-lg border border-slate-300 bg-white px-4 text-base font-semibold
  text-blue-800 hover:bg-blue-50 disabled:text-slate-500 disabled:bg-slate-100 disabled:cursor-not-allowed
  focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600`;

/** Previous, "Page n of N", Next, under the list. Nothing with only one page. */
export function SheetPager({ page, pageCount, onPage }) {
  if (!(pageCount > 1)) return null;
  return (
    <nav className="mt-3 flex items-center justify-between gap-3" aria-label="Pages of the SIV list" data-testid="siv-list-pager">
      <button type="button" className={PAGER_BUTTON} disabled={page <= 1} onClick={() => onPage(page - 1)}
              data-testid="siv-list-prev">
        Previous
      </button>
      <span className="text-base font-semibold text-slate-800 tabular-nums" aria-live="polite" data-testid="siv-list-page">
        Page {page} of {pageCount}
      </span>
      <button type="button" className={PAGER_BUTTON} disabled={page >= pageCount} onClick={() => onPage(page + 1)}
              data-testid="siv-list-next">
        Next
      </button>
    </nav>
  );
}
