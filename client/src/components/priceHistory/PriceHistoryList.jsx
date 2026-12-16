import React from 'react';
import { changeWords, fmtDay, peso } from '../../utils/priceHistory.js';
import { LegendSwatch } from './PriceChart.jsx';

// The dated list under the Price history graph, newest first, in plain words: what was
// printed or set that day and how far it moved since last time.

const casesText = (n) => `${n} ${Number(n) === 1 ? 'case' : 'cases'}`;

function Change({ d, since }) {
  if (!d) return null;
  const tone = d.dir === 'up' ? 'text-amber-900' : d.dir === 'down' ? 'text-emerald-800' : 'text-slate-700';
  const arrow = d.dir === 'up' ? '▲ ' : d.dir === 'down' ? '▼ ' : '';
  return (
    <span className={`${tone} font-semibold`}>
      {' · '}<span className="whitespace-nowrap">{arrow}{changeWords(d)}</span>
      {since && <span className="whitespace-nowrap">{` since ${fmtDay(since)}`}</span>}
    </span>
  );
}

function SivEvent({ e, showArticle }) {
  const where = [e.deliveryNo ? `SIV ${e.deliveryNo}` : 'SIV', showArticle && e.articleNo ? `article ${e.articleNo}` : null]
    .filter(Boolean).join(' · ');
  return (
    <>
      <p className="text-base font-semibold text-slate-900">{where}</p>
      {e.change?.first && (
        <p className="text-base text-slate-700">{showArticle ? 'First SIV with this product.' : 'First time this article was entered.'}</p>
      )}
      <p className="flex items-center gap-2 text-base text-slate-800">
        <LegendSwatch series="msrp" />
        <span>MSRP <span className="font-semibold tabular-nums whitespace-nowrap">{peso(e.msrp)}</span>
          {!e.change?.first && <Change d={e.change?.msrp} since={e.change?.since} />}</span>
      </p>
      <p className="flex items-center gap-2 text-base text-slate-800">
        <LegendSwatch series="discounted" />
        <span>Discounted MSRP <span className="font-semibold tabular-nums whitespace-nowrap">{peso(e.discounted)}</span>
          {!e.change?.first && <Change d={e.change?.discounted} />}</span>
      </p>
    </>
  );
}

/**
 * @param {object[]} events       history.events (newest first)
 * @param {boolean}  [showArticle] name the article on each SIV line (a product's history,
 *                                 which can hold more than one article)
 */
export default function PriceHistoryList({ events, showArticle = false }) {
  if (!events.length) return null;
  return (
    <ol className="divide-y divide-slate-200 border-y border-slate-200" data-testid="price-history-list">
      {events.map((e, i) => (
        <li key={`${e.kind}-${e.day}-${e.order ?? i}-${e.articleKey ?? ''}`} className="py-3 flex flex-col gap-y-1"
            data-testid="price-history-entry" data-kind={e.kind}>
          <p className="text-sm font-semibold text-slate-600 tabular-nums">{fmtDay(e.day)}</p>
          <div className="min-w-0 space-y-0.5">
            {e.kind === 'siv' && <SivEvent e={e} showArticle={showArticle} />}
            {e.kind === 'free' && (
              <>
                <p className="text-base font-semibold text-slate-900">Free goods, {casesText(e.cases)}</p>
                <p className="text-base text-slate-700">
                  {[e.deliveryNo ? `SIV ${e.deliveryNo}` : null, showArticle && e.articleNo ? `article ${e.articleNo}` : null]
                    .filter(Boolean).join(' · ')}
                  {' · not a price'}
                </p>
              </>
            )}
            {e.kind === 'our' && (
              <p className="flex items-center gap-2 text-base text-slate-800">
                <LegendSwatch series="our" />
                <span>
                  Our price <span className="font-semibold tabular-nums whitespace-nowrap">{peso(e.cents)}</span>
                  {e.change && <Change d={e.change} />}
                  {e.from !== null && e.from !== undefined && (
                    <span className="text-slate-700"> (was <span className="tabular-nums whitespace-nowrap">{peso(e.from)}</span>)</span>
                  )}
                  {e.who && <span className="text-slate-700"> · {e.who}</span>}
                </span>
              </p>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}
