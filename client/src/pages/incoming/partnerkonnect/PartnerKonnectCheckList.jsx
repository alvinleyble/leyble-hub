import React, { useState } from 'react';
import NavIcon from '../../../components/layout/NavIcon';
import OfflineBanner from '../../../components/ui/OfflineBanner';
import { fmtDay } from '../TruckloadDialogs.jsx';
import {
  NOT_ENTERED_MAYBE_REMAINDER, NOT_ENTERED_ONLY_REMAINDER, billsAndTotal, cantTieWords, checkedWords, gapDiffers, gapWords,
  outcomeDetails, outcomeLabel, outcomeTone, paymentDifferenceWords, paymentLabel, paymentTone, peso, plural,
  readWhen, reasonWords,
} from './checkWords.js';

// The full list behind the bar on the AR screen: every bill on the statement
// as last read, in this order — Differs, Not in AR (SIVs not yet past their due date),
// Can't compare yet, Matches, then three folded closed: Not in Hub (bills still open to
// pay with no SIV in the app: the bar's count), Nothing to pay (bills with no SIV that
// are already ticked or paid, and credits: listed, not counted) and Others. Tapping a bill that differs or can't be compared yet opens the app's working,
// the reason where one fits exactly, and a way to open that SIV. Round 1's view of the
// lines as read stays one link away.

/** The folded list of bills with no SIV that ask nothing now: ticked, paid, or credits. */
export const NOTHING_TO_PAY = 'Nothing to pay';

const PILL = 'inline-flex items-center px-2.5 py-0.5 rounded-full text-sm font-semibold border whitespace-nowrap';

export function OutcomePill({ outcome, className = '', ...props }) {
  return <span className={`${PILL} ${outcomeTone(outcome)} ${className}`} {...props}>{outcomeLabel(outcome)}</span>;
}

/** Still to pay, Previously ticked or Paid; nothing for a state not known. */
export function PaymentPill({ state, className = '', ...props }) {
  if (!paymentLabel(state)) return null;
  return <span className={`${PILL} ${paymentTone(state)} ${className}`} {...props}>{paymentLabel(state)}</span>;
}

// One line of a payment's figures: words on the left, an amount that never wraps on the right.
function Figure({ label, value, strong = false, testId }) {
  return (
    <span className="flex items-baseline justify-between gap-3">
      <span className="text-base text-slate-800">{label}</span>
      <span className={`text-base tabular-nums whitespace-nowrap text-slate-900 ${strong ? 'font-bold' : ''}`} data-testid={testId}>
        {value}
      </span>
    </span>
  );
}

const billName = (l) => (l.delivery_no ? `Delivery No. ${l.delivery_no}` : `Document No. ${l.document_no}`);

// What a covered bill shows on the AR now, when it is no longer the line it was.
function nowWords(l) {
  if (l.now === 'replaced' && l.by) return `No longer on the AR. In its place: ${l.by.document_no}, ${peso(l.by.amount)}.`;
  if (l.now !== 'left') return null;
  const now = l.same_delivery_now || [];
  if (!now.length) return 'No longer on the AR.';
  return `No longer on the AR. Under the same Delivery No. the AR now shows ${now
    .map((d) => `${d.document_no}, ${peso(d.amount)}`).join('; ')}.`;
}

/**
 * The bills a payment covers, as the readings either side of its first sighting show it
 * (server/src/lib/partnerKonnectPayment.js, paymentBills): each bill with the amount it
 * showed when it was marked, their total, and the difference from the payment; then,
 * when the AR has changed those bills since, what they show now. Or, where the readings
 * cannot say, that the app cannot tell, and why.
 */
function PaymentBills({ payment }) {
  const b = payment.bills;
  if (!b) return null;
  if (!b.known) {
    return <span className="block text-base text-slate-800" data-testid="pk-payment-cant-tie">{cantTieWords(b)}</span>;
  }
  const changed = b.now_total !== null && b.now_total !== undefined && b.now_total !== b.total;
  const left = b.lines.some((l) => l.now === 'left');
  return (
    <span className="mt-1 flex flex-col gap-1 rounded-lg border border-slate-300 bg-slate-50 p-3" data-testid="pk-payment-bills">
      <span className="text-sm text-slate-700">
        Bills marked for this payment, between the readings of {fmtDay(b.from_read_at)} and {fmtDay(b.to_read_at)}
      </span>
      {b.lines.map((l) => (
        <span key={l.document_no} className="flex flex-col" data-testid="pk-payment-bill">
          <Figure label={billName(l)} value={peso(l.amount)} />
          {nowWords(l) && <span className="text-sm text-slate-700" data-testid="pk-payment-bill-now">{nowWords(l)}</span>}
        </span>
      ))}
      <span className="border-t border-slate-300" />
      <Figure label={b.lines.length === 1 ? 'This bill' : `These ${plural(b.lines.length, 'bill')}`} value={peso(b.total)} strong testId="pk-payment-bills-total" />
      <span className="text-base font-semibold text-slate-900" data-testid="pk-payment-difference">
        {paymentDifferenceWords(b.difference, { what: b.lines.length === 1 ? 'this bill' : 'these bills' })}
      </span>
      {changed && (
        <>
          <Figure label="The same bills on the AR now" value={peso(b.now_total)} testId="pk-payment-now-total" />
          <span className="text-base text-slate-900" data-testid="pk-payment-now-difference">
            {paymentDifferenceWords(b.now_difference, { what: 'the same bills on the AR now' })}
            {b.difference === 0 ? ' When they were marked, they came to the payment exactly.' : ''}
          </span>
        </>
      )}
      {left && (
        <span className="text-base text-slate-800" data-testid="pk-payment-left">
          A bill here is no longer on the AR and the app cannot tell what took its place, so it does not add up what these bills show now.
        </span>
      )}
    </span>
  );
}

// The payments the app cannot tie to bills, against the bills marked as being paid now:
// shown once, under the last of those payments.
function UntiedPayments({ untied }) {
  if (!untied) return null;
  const many = untied.payments.length > 1;
  const who = many ? `Payments ${untied.payments.join(' and ')} together` : `Payment ${untied.payments[0]}`;
  const what = untied.others_tied ? 'the bills marked as being paid now that no other payment covers' : 'the bills marked as being paid now';
  return (
    <span className="mt-1 flex flex-col gap-1 rounded-lg border border-slate-300 bg-slate-50 p-3" data-testid="pk-payments-untied">
      <Figure
        label={untied.others_tied ? 'Marked as being paid now, not under another payment' : 'Marked as being paid now'}
        value={billsAndTotal(untied.marked_now)}
      />
      <Figure label={many ? `Payments ${untied.payments.join(' and ')}` : `Payment ${untied.payments[0]}`} value={peso(untied.total)} />
      <span className="text-base font-semibold text-slate-900" data-testid="pk-payments-untied-difference">
        {paymentDifferenceWords(untied.difference, { what, who, many })}
      </span>
    </span>
  );
}

/**
 * How many bills are still to pay and their total, how many are previously ticked and
 * theirs, as of the statement the reading saw, and the store's own payment documents still
 * open on it, each with the bills it covers where the readings say. Words for what the AR
 * shows; nothing here is a reminder.
 */
export function PaymentSummary({ payments, asOf, compact = false }) {
  if (!payments) return null;
  if (!payments.known) {
    if (compact) return null;
    return (
      <p className="text-base text-slate-700" data-testid="pk-payments-unknown">
        Which bills are still to pay shows from the next reading of the AR.
      </p>
    );
  }
  const docs = payments.payment_documents || [];
  return (
    // A span, not a div: the bar that shows it is a button.
    <span className="flex flex-col gap-1" data-testid="pk-payments">
      {asOf && <span className="text-sm text-slate-700" data-testid="pk-payments-as-of">On the statement as of {fmtDay(asOf)}</span>}
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-base text-slate-900" data-testid="pk-payments-to-pay">
        <PaymentPill state="to_pay" />
        <b className="tabular-nums whitespace-nowrap">{billsAndTotal(payments.to_pay)}</b>
      </span>
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-base text-slate-900" data-testid="pk-payments-on-way">
        <PaymentPill state="on_way" />
        <b className="tabular-nums whitespace-nowrap">{billsAndTotal(payments.on_way)}</b>
      </span>
      {!compact && docs.map((d) => (
        <span key={d.document_no} className="mt-1 flex flex-col gap-1" data-testid="pk-payment">
          <span className="text-base text-slate-800" data-testid="pk-payments-document">
            Payment {d.document_no} of <span className="whitespace-nowrap">{peso(d.amount)}</span>
            {d.doc_date ? `, dated ${fmtDay(d.doc_date)}` : ''}:{' '}
            <PaymentPill state={d.state} />
          </span>
          <PaymentBills payment={d} />
          {payments.untied && payments.untied.payments[payments.untied.payments.length - 1] === d.document_no && (
            <UntiedPayments untied={payments.untied} />
          )}
        </span>
      ))}
    </span>
  );
}

const money = (cents) => (cents === null || cents === undefined ? '—' : peso(cents));

function Row({ label, value, strong = false, testId }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-base text-slate-700">{label}</dt>
      <dd className={`text-base tabular-nums whitespace-nowrap ${strong ? 'font-bold text-slate-900' : 'text-slate-900'}`} data-testid={testId}>
        {value}
      </dd>
    </div>
  );
}

// What the check made of one of the AR's lines (lib/partnerKonnectCheck.js, "Words"), in
// a few plain words after its number and date; '' for a line simply added in.
function lineNote(l, lines) {
  if (l.remainder) return ' · the rest of a bill after an offset, not added in';
  if (l.stands_in && l.added_in === false) {
    // A stand-in for the net of the lines that left: what was left of them, renumbered.
    const amountOf = new Map((lines || []).map((x) => [x.document_no, x.amount]));
    const plus = l.stands_in.filter((no) => !(amountOf.get(no) < 0));
    const less = l.stands_in.filter((no) => amountOf.get(no) < 0);
    const what = `${plus.join(' and ')}${less.length ? ` less ${less.join(' and ')}` : ''}`;
    return ` · what was left of ${what}, under a new number: asks nothing new, not added in`;
  }
  if (l.stands_in) return ` · in place of ${l.stands_in.join(' and ')}, which left the AR still open: what the AR asks now`;
  if (l.replaced_by) return ` · left the AR still open, replaced by ${l.replaced_by}, not added in`;
  return '';
}

function Working({ bill, onOpenSiv }) {
  const w = bill.working || {};
  const reason = reasonWords(bill.reason, w);
  return (
    <div className="mt-3 rounded-lg border border-slate-300 bg-slate-50 p-3 space-y-3" data-testid="pk-check-working">
      <dl className="space-y-1">
        <Row label="Total as printed" value={w.printed === null || w.printed === undefined ? 'Not entered' : peso(w.printed)} />
        <Row label="Empties that went back" value={peso(-(w.empties_total || 0))} />
        <Row label="BO and cancelled goods" value={peso(-(w.goods_total || 0))} />
        <Row label="Their deposits" value={peso(-(w.deposits_total || 0))} />
        <div className="border-t border-slate-300 pt-1" />
        <Row label="The AR should ask" value={money(bill.should_ask)} strong testId="pk-check-working-should" />
        <Row label="The AR asks" value={money(bill.pk_total)} strong testId="pk-check-working-asks" />
        {bill.outcome === 'differs' && bill.amount_differs && (
          <Row label="The gap" value={gapWords(bill.gap)} strong testId="pk-check-working-gap" />
        )}
      </dl>
      {reason && <p className="text-base font-semibold text-amber-950" data-testid="pk-check-reason">{reason}</p>}
      {(bill.lines || []).length > 0 && (
        <div>
          <p className="text-sm font-semibold text-slate-700">The AR's lines under this Delivery No.</p>
          <ul className="mt-1 space-y-1" data-testid="pk-check-lines">
            {bill.lines.map((l) => (
              <li key={l.document_no} className="flex flex-wrap items-baseline justify-between gap-x-3 text-base text-slate-800">
                <span className="break-words">
                  {l.document_no} · {fmtDay(l.doc_date)}
                  {lineNote(l, bill.lines)}
                </span>
                <span className="tabular-nums whitespace-nowrap">{money(l.amount)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {onOpenSiv && (
        <button
          type="button"
          onClick={() => onOpenSiv(bill)}
          className="min-h-[48px] w-full sm:w-auto rounded-lg border border-blue-300 bg-white px-4 text-base font-semibold text-blue-800
                     hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          data-testid="pk-check-open-siv"
        >
          Open SIV {bill.delivery_no}
        </button>
      )}
    </div>
  );
}

function BillRow({ bill, onOpenSiv }) {
  const [open, setOpen] = useState(false);
  const opens = bill.outcome === 'differs' || bill.outcome === 'cant_compare';
  const details = outcomeDetails(bill);
  const body = (
    <>
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-slate-600 uppercase tracking-widest">Delivery No.</p>
          <p className="text-lg font-bold text-slate-900 tabular-nums">{bill.delivery_no}</p>
        </div>
        <span className="flex flex-wrap justify-end gap-1.5">
          <OutcomePill outcome={bill.outcome} data-testid="pk-check-outcome" />
          <PaymentPill state={bill.payment?.state} data-testid="pk-check-payment" />
        </span>
      </div>
      <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-base">
        <dt className="text-slate-700">Truck came</dt>
        <dd className="text-right text-slate-900 whitespace-nowrap">{fmtDay(bill.truck_day)}</dd>
        <dt className="text-slate-700">The AR should ask</dt>
        <dd className="text-right text-slate-900 tabular-nums whitespace-nowrap">{money(bill.should_ask)}</dd>
        <dt className="text-slate-700">The AR asks</dt>
        <dd className="text-right text-slate-900 tabular-nums whitespace-nowrap">
          {bill.outcome === 'not_seen' ? 'Not on it' : money(bill.pk_total)}
        </dd>
      </dl>
      {details.map((d) => <p key={d} className="mt-1 text-base text-slate-800" data-testid="pk-check-detail">{d}</p>)}
    </>
  );
  return (
    <li className="rounded-lg border border-slate-300 bg-white" data-testid="pk-check-bill" data-delivery-no={bill.delivery_no}>
      {opens ? (
        <>
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            className="w-full min-h-[48px] p-3 text-left rounded-lg hover:bg-slate-50 focus-visible:outline-none
                       focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600"
            data-testid="pk-check-bill-toggle"
          >
            {body}
            <span className="mt-2 inline-flex items-center gap-1 text-base font-semibold text-blue-800">
              {open ? 'Hide the working' : 'See the working'}
              <NavIcon name="chevronRight" className={`h-4 w-4 transition-transform ${open ? '-rotate-90' : 'rotate-90'}`} />
            </span>
          </button>
          {open && <div className="px-3 pb-3"><Working bill={bill} onOpenSiv={onOpenSiv} /></div>}
        </>
      ) : (
        <div className="p-3">{body}</div>
      )}
    </li>
  );
}

function NotEnteredRow({ bill }) {
  return (
    <li className="rounded-lg border border-slate-300 bg-white p-3" data-testid="pk-check-not-entered-row">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <span className="text-lg font-bold text-slate-900 tabular-nums">{bill.delivery_no}</span>
        <span className="text-base font-bold text-slate-900 tabular-nums whitespace-nowrap">{money(bill.total)}</span>
      </div>
      {bill.payment?.state && (
        <div className="mt-1"><PaymentPill state={bill.payment.state} data-testid="pk-check-payment" /></div>
      )}
      <p className="text-base text-slate-700">
        Doc. Date {fmtDay(bill.doc_date)} · Due {fmtDay(bill.due_date)}
        {bill.lines?.length > 1 ? ` · ${plural(bill.lines.length, 'line')}` : ''}
      </p>
      {bill.only_remainder && (
        <p className="mt-1 text-base text-slate-800" data-testid="pk-check-only-remainder">{NOT_ENTERED_ONLY_REMAINDER}</p>
      )}
      {bill.maybe_remainder && (
        <p className="mt-1 text-base text-slate-800" data-testid="pk-check-maybe-remainder">{NOT_ENTERED_MAYBE_REMAINDER}</p>
      )}
      {(bill.maybe || []).map((m) => (
        <p key={m.siv_id} className="mt-1 text-base text-slate-800" data-testid="pk-check-maybe">
          May be SIV {m.delivery_no}, typed with another Delivery No.: same day, same amount.
        </p>
      ))}
    </li>
  );
}

function OtherRow({ line }) {
  return (
    <li className="rounded-lg border border-slate-300 bg-white p-3 flex flex-wrap items-baseline justify-between gap-x-3"
        data-testid="pk-check-other-row">
      <span className="min-w-0">
        <span className="block text-base font-semibold text-slate-900 break-all">{line.label}</span>
        <span className="block text-sm text-slate-700">Doc. Date {fmtDay(line.doc_date)}</span>
      </span>
      <span className="text-base font-bold text-slate-900 tabular-nums whitespace-nowrap">{money(line.amount)}</span>
    </li>
  );
}

function Group({ title, count, outcome, children, testId }) {
  if (!count) return null;
  return (
    <section data-testid={testId}>
      <h3 className="mb-2 flex items-center gap-2 text-lg font-semibold text-slate-900">
        <OutcomePill outcome={outcome} />
        <span aria-label={`${count} ${title}`}>{count}</span>
      </h3>
      <ul className="space-y-2">{children}</ul>
    </section>
  );
}

// A group that is plain information, not a problem: folded closed, opening on a tap.
function Folded({ title, count, note, children, testId }) {
  const [open, setOpen] = useState(false);
  if (!count) return null;
  return (
    <section data-testid={testId}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="w-full min-h-[48px] flex items-center justify-between gap-3 rounded-lg border border-slate-300 bg-white
                   px-3 text-left text-lg font-semibold text-slate-800 hover:bg-slate-50
                   focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
        data-testid={`${testId}-toggle`}
      >
        <span>{title} · {count}</span>
        <NavIcon name="chevronRight" className={`h-5 w-5 shrink-0 text-slate-600 transition-transform ${open ? '-rotate-90' : 'rotate-90'}`} />
      </button>
      {open && (
        <div className="mt-2" data-testid={`${testId}-rows`}>
          {note && <p className="mb-2 text-base text-slate-700">{note}</p>}
          <ul className="space-y-2">{children}</ul>
        </div>
      )}
    </section>
  );
}

/**
 * @param {object}  check        GET /partnerkonnect/check's answer
 * @param {boolean} [fromCache]
 * @param {string}  [cachedAt]
 * @param {boolean} [waiting]    this visit's reading has not reached the server yet
 * @param {Function} onBack
 * @param {Function} [onShowLines]  open the lines as read
 * @param {Function} [onOpenSiv]    (bill) open that SIV
 */
export default function PartnerKonnectCheckList({
  check, fromCache = false, cachedAt = null, waiting = false, onBack, onShowLines, onOpenSiv,
}) {
  const bills = check?.bills || {};
  const counts = check?.counts || {};
  const st = check?.statement;
  // A copy held from an older server carries no `open_to_pay`: every one is then counted.
  const toEnter = (bills.not_entered || []).filter((b) => b.open_to_pay !== false);
  const nothingToPay = (bills.not_entered || []).filter((b) => b.open_to_pay === false);
  return (
    <div className="absolute inset-0 z-10 flex flex-col bg-slate-100" data-testid="pk-check-list">
      <div className="flex items-center gap-2 border-b border-slate-300 bg-white px-2 sm:px-4 py-2 shrink-0">
        <button
          onClick={onBack}
          className="inline-flex min-h-[48px] items-center gap-1 rounded-lg px-2 text-base font-semibold text-blue-700
                     hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          data-testid="pk-check-back"
        >
          <NavIcon name="chevronLeft" className="h-5 w-5" />
          AR
        </button>
      </div>
      <div className="flex-1 overflow-y-auto">
        <div className="max-w-3xl mx-auto px-4 sm:px-6 py-4 space-y-5">
          <div>
            <h2 className="text-xl font-bold text-slate-900">AR check</h2>
            {st && (
              <p className="text-base text-slate-700" data-testid="pk-check-when">
                Reading of {readWhen(st.read_at)}
                {st.statement_as_of ? ` · Statement of Account as of ${fmtDay(st.statement_as_of)}` : ''}
              </p>
            )}
            <p className="mt-1 text-base font-semibold text-slate-900">{checkedWords(counts)}</p>
            {check?.pesos && (
              <p className="flex flex-wrap gap-x-3 text-base text-slate-800">
                <span className="whitespace-nowrap">The AR asks <b className="tabular-nums">{peso(check.pesos.pk_asks)}</b></span>
                <span className="whitespace-nowrap">The AR should ask <b className="tabular-nums">{peso(check.pesos.should_ask)}</b></span>
                <b className={`whitespace-nowrap ${gapDiffers(check.pesos.gap) ? 'text-amber-900' : 'text-green-800'}`}>{gapWords(check.pesos.gap)}</b>
              </p>
            )}
            <div className="mt-2">
              <PaymentSummary payments={check?.payments} asOf={st?.statement_as_of} />
            </div>
            {check?.guesses?.answered > 0 && (
              <p className="text-base text-slate-700" data-testid="pk-check-guesses">
                Day the truck came, first guess right: {check.guesses.right} of {check.guesses.answered}
              </p>
            )}
            {onShowLines && (
              <button
                type="button"
                onClick={onShowLines}
                className="mt-1 min-h-[48px] px-1 text-base font-semibold text-blue-700 underline underline-offset-2 rounded-lg
                           hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                data-testid="pk-check-show-lines"
              >
                See the lines as read
              </button>
            )}
          </div>

          {waiting && (
            <OfflineBanner className="mb-0" message="This reading is waiting to be sent to Leyble Hub. Showing the last check held."
                           cachedAt={cachedAt} />
          )}
          {!waiting && fromCache && <OfflineBanner className="mb-0" cachedAt={cachedAt} />}

          <Group title="Differs" count={bills.differs?.length} outcome="differs" testId="pk-check-differs">
            {bills.differs.map((b) => <BillRow key={b.siv_id} bill={b} onOpenSiv={onOpenSiv} />)}
          </Group>
          <Group title={outcomeLabel('not_seen')} count={bills.not_seen?.length} outcome="not_seen" testId="pk-check-not-seen">
            {bills.not_seen.map((b) => <BillRow key={b.siv_id} bill={b} onOpenSiv={onOpenSiv} />)}
          </Group>
          <Group title="Can't compare yet" count={bills.cant_compare?.length} outcome="cant_compare" testId="pk-check-cant-compare">
            {bills.cant_compare.map((b) => <BillRow key={b.siv_id} bill={b} onOpenSiv={onOpenSiv} />)}
          </Group>
          <Group title="Matches" count={bills.matches?.length} outcome="matches" testId="pk-check-matches">
            {bills.matches.map((b) => <BillRow key={b.siv_id} bill={b} onOpenSiv={onOpenSiv} />)}
          </Group>
          <Folded title={outcomeLabel('not_entered')} count={toEnter.length} testId="pk-check-not-entered"
                  note="Still to pay on the AR, with no SIV in the app. Counted, not checked.">
            {toEnter.map((b) => <NotEnteredRow key={b.delivery_no} bill={b} />)}
          </Folded>
          <Folded title={NOTHING_TO_PAY} count={nothingToPay.length} testId="pk-check-nothing-to-pay"
                  note="No SIV in the app, but already ticked or paid, or a credit. Not counted.">
            {nothingToPay.map((b) => <NotEnteredRow key={b.delivery_no} bill={b} />)}
          </Folded>
          <Folded title="Others" count={bills.others?.length} testId="pk-check-others-group"
                  note="Not from an SIV, as the AR labels them. Nothing is compared.">
            {(bills.others || []).map((o) => <OtherRow key={o.document_no} line={o} />)}
          </Folded>
          {!counts.bills && !bills.not_seen?.length && (
            <p className="text-base text-slate-700" data-testid="pk-check-empty">No bills on the statement as last read.</p>
          )}
        </div>
      </div>
    </div>
  );
}
