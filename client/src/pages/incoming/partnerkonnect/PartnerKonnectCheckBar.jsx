import React from 'react';
import NavIcon from '../../../components/layout/NavIcon';
import {
  checkedWords, gapDiffers, gapWords, otherCounts, outcomeTone, peso, readWhen,
} from './checkWords.js';
import { PaymentSummary } from './PartnerKonnectCheckList.jsx';

// The bar at the bottom of the PartnerKonnect screen, in the reading line's place: how
// many of the bills on the statement were checked and how they came out, the pesos of
// the checked bills, the other counts that are not zero ("2 not in Hub", "2 not in AR"),
// how many bills are still to pay and how many previously ticked (with the statement
// date), and the time of the reading.
// Tapping it opens the full list.

const PILL = 'inline-flex items-center px-2.5 py-0.5 rounded-full text-sm font-semibold border whitespace-nowrap';

/**
 * @param {object}  check       GET /partnerkonnect/check's answer
 * @param {boolean} [fromCache] the copy held on this phone, not a fresh answer
 * @param {string}  [cachedAt]
 * @param {boolean} [waiting]   this visit's reading has not reached the server yet
 * @param {string}  [readingLine] "Read 2:41 PM · 52 lines · 1 offsetting record"
 * @param {Function} onOpen
 */
export default function PartnerKonnectCheckBar({ check, fromCache = false, cachedAt = null, waiting = false, readingLine, onOpen }) {
  const counts = check?.counts || {};
  const pesos = check?.pesos || null;
  const others = otherCounts(counts);
  const heldAt = check?.statement?.read_at || cachedAt;
  return (
    <button
      type="button"
      onClick={onOpen}
      className="w-full min-h-[48px] rounded-lg border border-slate-300 bg-slate-50 px-4 py-2 text-left
                 flex items-center justify-between gap-3 hover:bg-slate-100
                 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
      data-testid="pk-check-bar"
    >
      <span className="min-w-0 flex flex-col gap-1">
        {waiting ? (
          <span className="text-sm font-semibold text-amber-900" data-testid="pk-check-waiting">
            This reading is waiting to be sent to Leyble Hub. Showing the last check held
            {heldAt ? `, from the reading of ${readWhen(heldAt)}` : ''}.
          </span>
        ) : fromCache && (
          <span className="text-sm font-semibold text-amber-900" data-testid="pk-check-held">
            Showing the last check held on this phone{heldAt ? `, from the reading of ${readWhen(heldAt)}` : ''}.
          </span>
        )}
        <span className="text-base font-semibold text-slate-900" data-testid="pk-check-counts">{checkedWords(counts)}</span>
        {pesos && (
          <span className="flex flex-wrap gap-x-3 text-base text-slate-800" data-testid="pk-check-pesos">
            <span className="whitespace-nowrap">The AR asks <b className="tabular-nums">{peso(pesos.pk_asks)}</b></span>
            <span className="whitespace-nowrap">The AR should ask <b className="tabular-nums">{peso(pesos.should_ask)}</b></span>
            <b className={`whitespace-nowrap ${gapDiffers(pesos.gap) ? 'text-amber-900' : 'text-green-800'}`} data-testid="pk-check-gap">
              {gapWords(pesos.gap)}
            </b>
          </span>
        )}
        <PaymentSummary payments={check?.payments} asOf={check?.statement?.statement_as_of} compact />
        {others.length > 0 && (
          <span className="flex flex-wrap gap-1.5" data-testid="pk-check-others">
            {others.map((o) => <span key={o.kind} className={`${PILL} ${outcomeTone(o.kind)}`}>{o.label}</span>)}
          </span>
        )}
        {readingLine && <span className="text-sm text-slate-700" data-testid="pk-reading-line">{readingLine}</span>}
      </span>
      <NavIcon name="chevronRight" className="h-5 w-5 shrink-0 text-slate-700" />
    </button>
  );
}
