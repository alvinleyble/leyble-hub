import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { PHP } from '../../utils/money';
import { toneClass } from '../../utils/statusBadges';
import { niceCeiling } from '../../utils/salesDashboard';
import {
  arAsOf, billCount, closedLine, longDay, shortDay, weekLabel, weekPage,
} from '../../utils/arDashboard';

// The Dashboard's AR tab (grill.md Q1–Q12, call A): what the AR asks, what to pay by the
// paying week's last banking day, past due, the last payment, and billed and paid by
// week. The server works out every figure and date (server/src/lib/arDashboard.js).
//
// Colour, as on the rest of the Dashboard: AMBER still counting (this week's bars, a past
// due the AR may already hold the money for, a reading gone old), RED a bill gone late.
// Every colour travels with its words.

const CARD = 'bg-white rounded-xl border border-slate-200 overflow-hidden';
const SECTION_HEAD = 'px-4 md:px-5 py-3 border-b border-slate-300';
const PILL = 'inline-flex items-center px-2.5 py-0.5 rounded-full text-sm font-semibold border';
const TOTAL_CARD = 'rounded-xl border border-slate-200 bg-white px-4 py-3 md:p-5';
// The server answers in whole centavos (the AR check's unit); the screen shows pesos.
const P = (centavos) => PHP(centavos / 100);
const BIG = 'mt-1 text-3xl md:text-4xl font-bold text-slate-900 tabular-nums whitespace-nowrap';

/** Incoming › Check AR, where the app signs in to the AR and reads its statement. */
export function ReadArNow({ className = '' }) {
  return (
    <Link to="/incoming" state={{ openAr: true }} data-testid="dashboard-ar-read-now"
          className={`inline-flex items-center min-h-[48px] text-base font-semibold text-blue-700 underline
                      underline-offset-2 rounded-lg focus-visible:outline-none focus-visible:ring-2
                      focus-visible:ring-blue-600 ${className}`}>
      Read AR now
    </Link>
  );
}

function AsOfPill({ reading }) {
  const old = Boolean(reading?.old);
  return (
    <span className={`${PILL} ${toneClass(old ? 'amber' : 'slate')}`} data-testid="dashboard-ar-as-of">
      {arAsOf(reading)}{old && <>&nbsp;· old</>}
    </span>
  );
}

function StillToPay({ ar }) {
  const owed = ar.still_to_pay;
  return (
    <div className={TOTAL_CARD} data-testid="dashboard-ar-owed">
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <div>
          <p className="text-base font-semibold text-slate-700">Still to pay</p>
          {owed && <p className="text-sm text-slate-600">{billCount(owed.count)} on the AR</p>}
        </div>
        <div className="flex flex-col items-end">
          <AsOfPill reading={ar.reading} />
          {ar.reading?.old && <ReadArNow />}
        </div>
      </div>
      {owed ? (
        <>
          <p className={BIG} data-testid="dashboard-ar-owed-total">{P(owed.total)}</p>
          {ar.not_in_hub?.count > 0 && (
            <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-base text-slate-800"
               data-testid="dashboard-ar-not-in-hub">
              <span className={`${PILL} ${toneClass('amber')}`}>{ar.not_in_hub.count} not in Hub</span>
              <span className="font-semibold tabular-nums whitespace-nowrap">{P(ar.not_in_hub.total)}</span>
            </p>
          )}
        </>
      ) : (
        <p className="mt-2 text-base text-slate-700" data-testid="dashboard-ar-not-known">
          Which bills are still to pay shows from the next reading of the AR.
        </p>
      )}
    </div>
  );
}

const PAST_DUE = {
  red: { tone: 'red', amount: 'text-red-700', words: '' },
  amber: { tone: 'amber', amount: 'text-amber-800', words: 'payment not applied yet' },
  grey: { tone: 'slate', amount: 'text-slate-800', words: '' },
};

function PastDue({ past }) {
  if (!past?.count) return null;
  const s = PAST_DUE[past.tone] || PAST_DUE.grey;
  return (
    <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-base" data-testid="dashboard-ar-past-due"
       data-tone={past.tone}>
      <span className={`${PILL} ${toneClass(s.tone)}`}>{past.count} past due</span>
      <span className={`font-semibold tabular-nums whitespace-nowrap ${s.amount}`}>{P(past.total)}</span>
      {s.words && <span className="text-sm text-slate-700">{s.words}</span>}
    </p>
  );
}

function ThisWeek({ ar }) {
  if (!ar.known) return null;
  const w = ar.week;
  if (!w) {
    // A copy from an earlier day: its deadline and past due are not today's.
    return (
      <div className={TOTAL_CARD} data-testid="dashboard-ar-week">
        <p className="text-base font-semibold text-slate-700">To pay this week</p>
        <p className="mt-1 text-base text-slate-700">Shows when online</p>
      </div>
    );
  }
  const next = ar.next_week;
  return (
    <div className={TOTAL_CARD} data-testid="dashboard-ar-week">
      {w.closed?.length > 0 && (
        <p className="mb-2 text-base font-semibold text-slate-800" data-testid="dashboard-ar-closed">{closedLine(w.closed)}</p>
      )}
      <p className="text-base font-semibold text-slate-700">To pay by {longDay(w.pay_by)}</p>
      <p className="text-sm text-slate-600">Due up to {longDay(w.due_to)}</p>
      <p className={BIG} data-testid="dashboard-ar-week-total">{P(w.total)}</p>
      <p className="text-base font-semibold text-slate-700">{billCount(w.count)}</p>
      <PastDue past={ar.past_due} />
      {next && (
        <p className="mt-3 pt-3 border-t border-slate-200 text-base text-slate-700 tabular-nums" data-testid="dashboard-ar-next-week">
          <span className="whitespace-nowrap">Next week · by {longDay(next.pay_by)}</span>
          {' · '}
          <span className="font-semibold text-slate-900 whitespace-nowrap">{P(next.total)}</span>
          {next.count > 0 && <> · {billCount(next.count)}</>}
        </p>
      )}
    </div>
  );
}

function LastPayment({ last }) {
  if (!last) return null;
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-4 py-3 md:px-5 mb-4 md:mb-6" data-testid="dashboard-ar-last-payment">
      <p className="text-base text-slate-800 tabular-nums">
        <span className="font-semibold whitespace-nowrap">Last payment {P(last.amount)}</span>
        {' · '}<span className="whitespace-nowrap">{longDay(last.doc_date)}</span>
        {' · '}<span className="font-semibold whitespace-nowrap">already deducted</span>
      </p>
    </div>
  );
}

// Two bars a week, billed and paid, eight week slots a page so the scale of a week holds
// as the history grows; ‹ › page back eight weeks at a time.
function WeeklyHistory({ weeks }) {
  const [page, setPage] = useState(0);
  if (!weeks?.length) return null;
  const view = weekPage(weeks, page);
  const top = niceCeiling(Math.max(0, ...view.weeks.flatMap((w) => [w.billed, w.paid])));
  const empty = Math.max(0, view.slots - view.weeks.length);
  const bar = (v, fill) => (
    <span aria-hidden="true" className={`block flex-1 rounded-t ${fill}`}
          style={{ height: v > 0 && top > 0 ? `max(${(v / top) * 100}%, 2px)` : 0 }} />
  );
  const arrow = `inline-flex items-center justify-center w-12 h-12 shrink-0 rounded-lg text-2xl font-bold
                 text-blue-700 hover:bg-blue-50 disabled:text-slate-300 disabled:hover:bg-transparent
                 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600`;
  const older = view.page < view.pages - 1;
  const newer = view.page > 0;
  const first = view.weeks[0];
  const last = view.weeks[view.weeks.length - 1];
  return (
    <section className={CARD} data-testid="dashboard-ar-weeks">
      <div className={SECTION_HEAD}>
        <h2 className="text-lg font-bold text-slate-900">Billed and paid by week</h2>
        <p className="text-sm text-slate-600">By the AR&rsquo;s dates · from {shortDay(weeks[0].week)}</p>
      </div>
      {view.pages > 1 && (
        <div className="flex items-center justify-between gap-2 px-2 md:px-3 pt-2">
          <button type="button" className={arrow} disabled={!older} onClick={() => setPage(view.page + 1)}
                  aria-label="Older weeks" data-testid="dashboard-ar-weeks-prev"><span aria-hidden="true">‹</span></button>
          <p className="text-base font-bold text-slate-900 text-center" aria-live="polite" data-testid="dashboard-ar-weeks-label">
            {shortDay(first.week)} – {shortDay(last.week)}
          </p>
          <button type="button" className={arrow} disabled={!newer} onClick={() => setPage(view.page - 1)}
                  aria-label="Newer weeks" data-testid="dashboard-ar-weeks-next"><span aria-hidden="true">›</span></button>
        </div>
      )}
      <div className="px-4 md:px-5 py-4">
        <p className="text-sm text-slate-600 tabular-nums">{P(top)}</p>
        <div className="relative h-44 md:h-56 border-b-2 border-slate-400">
          <div aria-hidden="true" className="absolute inset-x-0 top-0 border-t border-slate-200" />
          <div aria-hidden="true" className="absolute inset-x-0 top-1/2 border-t border-slate-200" />
          <div className="absolute inset-0 flex items-end" role="img"
               aria-label={view.weeks.map((w) => `${weekLabel(w.week)}: billed ${P(w.billed)}, paid ${w.paid ? P(w.paid) : 'none seen'}${w.current ? ', still counting' : ''}`).join('; ')}>
            {view.weeks.map((w) => (
              <div key={w.week} className="flex-1 min-w-0 h-full flex items-end gap-[3px] px-1" data-testid="dashboard-ar-week-bar"
                   data-current={w.current ? 'true' : undefined}>
                {bar(w.billed, w.current ? 'bg-amber-600' : 'bg-blue-500')}
                {bar(w.paid, w.current ? 'bg-amber-800' : 'bg-slate-700')}
              </div>
            ))}
            {Array.from({ length: empty }, (_, i) => <div key={`e${i}`} aria-hidden="true" className="flex-1 min-w-0" />)}
          </div>
        </div>
        <div aria-hidden="true" className="flex mt-1">
          {view.weeks.map((w) => (
            <div key={w.week} className="flex-1 min-w-0 text-center text-sm text-slate-600 leading-tight">{shortDay(w.week)}</div>
          ))}
          {Array.from({ length: empty }, (_, i) => <div key={`e${i}`} className="flex-1 min-w-0" />)}
        </div>
        <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-700">
          <span className="flex items-center gap-2"><span aria-hidden="true" className="inline-block w-3 h-3 rounded-sm bg-blue-500" />Billed</span>
          <span className="flex items-center gap-2"><span aria-hidden="true" className="inline-block w-3 h-3 rounded-sm bg-slate-700" />Paid</span>
          <span className="flex items-center gap-2"><span aria-hidden="true" className="inline-block w-3 h-3 rounded-sm bg-amber-600" />This week, still counting</span>
        </p>
      </div>
      <ul className="divide-y divide-slate-300 border-t border-slate-300" data-testid="dashboard-ar-week-list">
        {[...view.weeks].reverse().map((w) => (
          <li key={w.week} className="px-4 md:px-5 py-3 min-h-[48px]" data-testid="dashboard-ar-week-row">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <p className="text-base font-semibold text-slate-900">{weekLabel(w.week)}</p>
              {w.current && <span className={`${PILL} ${toneClass('amber')}`}>Still counting</span>}
            </div>
            <dl className="mt-1 grid grid-cols-2 gap-2 tabular-nums">
              <div><dt className="text-sm text-slate-600">Billed</dt><dd className="text-base font-semibold text-slate-900 whitespace-nowrap">{P(w.billed)}</dd></div>
              <div><dt className="text-sm text-slate-600">Paid</dt><dd className="text-base font-semibold text-slate-900 whitespace-nowrap">{w.paid ? P(w.paid) : '—'}</dd></div>
            </dl>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * @param {object|null} ar  arForToday(GET /dashboard/ar), or null when none could be had
 */
export default function ArPanel({ ar }) {
  if (!ar) {
    return (
      <section className={CARD} data-testid="dashboard-ar-unavailable">
        <p className="px-5 py-10 text-center text-slate-600 text-base">The AR figures show when online.</p>
      </section>
    );
  }
  if (!ar.reading) {
    return (
      <div data-testid="dashboard-ar-none">
        <section className={`${CARD} mb-4 md:mb-6`}>
          <div className="px-4 md:px-5 py-6 text-center">
            <p className="text-base text-slate-700">No reading of the AR yet.</p>
            <ReadArNow />
          </div>
        </section>
        <WeeklyHistory weeks={ar.weeks} />
      </div>
    );
  }
  return (
    <div data-testid="dashboard-ar">
      <div className={`grid grid-cols-1 lg:grid-cols-2 gap-3 md:gap-4 ${ar.last_payment ? 'mb-3 md:mb-4' : 'mb-4 md:mb-6'}`}>
        <StillToPay ar={ar} />
        <ThisWeek ar={ar} />
      </div>
      <LastPayment last={ar.last_payment} />
      <WeeklyHistory weeks={ar.weeks} />
    </div>
  );
}
