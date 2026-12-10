import React from 'react';
import { changeWords, fmtDay } from '../../utils/priceHistory.js';

// "Up or down since last time", in words and colour together (never colour alone).
// Used in the list of Coca-Cola articles and beside an SIV item while it is typed,
// corrected or reviewed from photos. `change` is compareWithLast() / lineMark() from
// utils/priceHistory.js; null means "not known here" and shows nothing.

const TONE = {
  up:    'border-amber-400 bg-amber-50 text-amber-950',
  down:  'border-emerald-400 bg-emerald-50 text-emerald-950',
  same:  'border-slate-300 bg-slate-50 text-slate-800',
  first: 'border-blue-300 bg-blue-50 text-blue-950',
};
const ARROW = { up: '▲', down: '▼', same: '=' };

function Part({ label, d }) {
  return (
    <span className="whitespace-nowrap">
      <span aria-hidden="true">{ARROW[d.dir]} </span>{label} {changeWords(d)}
    </span>
  );
}

/**
 * @param {object|null} change
 * @param {boolean} [compact]  one line, for a list row
 */
export default function PriceMark({ change, compact = false, testId = 'price-mark', firstText }) {
  if (!change) return null;
  if (change.first) {
    return (
      <span className={`inline-flex items-center px-2.5 py-1 rounded-lg border text-base ${TONE.first}`}
            data-testid={testId} data-mark="first">
        {firstText || 'First time this article is entered'}
      </span>
    );
  }
  const main = change.msrp?.dir === 'same' && change.discounted?.dir !== 'same' ? change.discounted.dir : change.msrp?.dir;
  return (
    <span className={`inline-flex flex-wrap items-center gap-x-3 gap-y-0.5 px-2.5 py-1 rounded-lg border text-base ${TONE[main] || TONE.same}`}
          data-testid={testId} data-mark={change.msrp?.dir} data-mark-discounted={change.discounted?.dir}>
      {!compact && <span className="whitespace-nowrap">Since {fmtDay(change.since)}:</span>}
      <Part label="MSRP" d={change.msrp} />
      <Part label="Discounted MSRP" d={change.discounted} />
    </span>
  );
}
