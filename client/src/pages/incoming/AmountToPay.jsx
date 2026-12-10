import React from 'react';
import { formatPeso } from '../../utils/money';
import { fmtDay } from './TruckloadDialogs.jsx';
import { plural } from './truckloadStatus.js';

// What PartnerKonnect should ask for one SIV, with every part in plain words, and the
// due date. `result` is computeAmountToPay(...) plus `due` (utils/sivReturns.js; on the
// form, formAmount in sivForm.js). Every figure is shown so a wrong part can be seen and
// corrected; an unknown part is said, never shown as zero.

const peso = (cents) => formatPeso(cents / 100);
const ROW = 'flex items-start justify-between gap-3 py-1.5';
const FIG = 'text-base tabular-nums whitespace-nowrap text-right';

const itemName = (g) => [g.article_no, g.description].filter(Boolean).join(' · ') || 'item';

function backWords(g) {
  const parts = [];
  if (g.bo) parts.push(`BO ${g.bo}`);
  if (g.cancelled) parts.push(`Cancelled ${g.cancelled}`);
  return parts.join(' + ');
}

const DEPOSIT_SOURCE = {
  typed: 'typed',
  empties: 'from the EMPTIES block',
  no_containers: 'nothing on this SIV carries a deposit',
  not_in_empties: 'not in the EMPTIES block',
};

/** The sentences for whatever is still missing, in the order to fix them. */
export function missingWords(missing = []) {
  const out = [];
  if (missing.some((m) => m.type === 'printed_total')) {
    out.push({ key: 'printed', text: 'The printed Total is needed. Type it from the SIV.' });
  }
  for (const m of missing.filter((x) => x.type === 'deposit')) {
    out.push({
      key: `deposit-${m.index}`,
      text: `The deposit per case is needed for what went back of ${itemName(m)}. Type it under Returns (0.00 if it comes in plastic).`,
    });
  }
  if (missing.some((m) => m.type === 'rule')) {
    out.push({
      key: 'rule',
      text: 'The printed Total does not match the items, so it cannot be told if the 1% comes off the BO. Check the Total and the items.',
    });
  }
  if (missing.some((m) => m.type === 'empties')) {
    out.push({ key: 'empties', text: 'An Empties row is not finished: it needs a size and its cases.' });
  }
  return out;
}

/**
 * @param {object}  result      computeAmountToPay(...) with `due`
 * @param {string} [truckDay]   'YYYY-MM-DD', for the due date's note
 * @param {number|string} [terms] payment terms, for the due date's note
 */
export default function AmountToPay({ result, truckDay = null, terms = null, testId = 'amount-to-pay' }) {
  if (!result) return null;
  const missing = missingWords(result.missing);
  const nothingBack = !result.empties.length && !result.goods.length
    && !result.missing.some((m) => m.type === 'empties');
  const negative = result.amount !== null && result.amount < 0;

  return (
    <div className="space-y-2" data-testid={testId}>
      <div className="divide-y divide-slate-200">
        <div className={ROW}>
          <span className="text-base text-slate-700">Total as printed</span>
          <span className={`${FIG} text-slate-900`} data-testid="amount-printed">
            {result.printed !== null ? peso(result.printed) : '—'}
          </span>
        </div>

        {result.empties.map((e, i) => (
          <div className={ROW} key={`e${i}`} data-testid="amount-part" data-part="empties">
            <span className="text-base text-slate-700 min-w-0 break-words">
              Empties back: {e.size_name} {plural(e.cases, 'case')} × {peso(e.deposit)}
            </span>
            <span className={`${FIG} text-slate-900`}>{peso(-e.amount)}</span>
          </div>
        ))}

        {result.goods.map((g) => (
          <div className={ROW} key={`g${g.index}`} data-testid="amount-part" data-part="goods">
            <span className="text-base text-slate-700 min-w-0 break-words">
              {backWords(g)} goods: {itemName(g)}, {plural(g.cases, 'case')} × {peso(g.pricePerCase)}
              <span className="block text-sm text-slate-600">Price after cash discount</span>
            </span>
            <span className={`${FIG} text-slate-900`}>{peso(-g.amount)}</span>
          </div>
        ))}
        {result.onePercentCut !== 0 && (
          <div className={ROW} data-testid="amount-part" data-part="one-percent">
            <span className="text-base text-slate-700 min-w-0">
              Less the 1% on those goods
              <span className="block text-sm text-slate-600">This SIV's Total has the 1% deduction</span>
            </span>
            <span className={`${FIG} text-slate-900`}>+{peso(result.onePercentCut)}</span>
          </div>
        )}

        {result.deposits.map((d) => (
          <div className={ROW} key={`d${d.index}`} data-testid="amount-part" data-part="deposit">
            <span className="text-base text-slate-700 min-w-0 break-words">
              Deposit back: {itemName(d)}, {plural(d.cases, 'case')} × {peso(d.deposit)}
              <span className="block text-sm text-slate-600">
                {DEPOSIT_SOURCE[d.source]}{d.empties_line ? ` (${d.empties_line})` : ''}
              </span>
            </span>
            <span className={`${FIG} text-slate-900`}>{peso(-d.amount)}</span>
          </div>
        ))}

        {nothingBack && (
          <p className="py-1.5 text-base text-slate-700" data-testid="amount-nothing-back">
            Nothing went back on this SIV.
          </p>
        )}
      </div>

      <div className="border-t-2 border-slate-400 pt-2 flex items-start justify-between gap-3">
        <span className="text-base font-bold text-slate-900">PartnerKonnect should ask</span>
        <span className={`text-lg font-bold tabular-nums whitespace-nowrap ${negative ? 'text-red-800' : 'text-slate-900'}`}
              data-testid="amount-result">
          {result.amount !== null ? peso(result.amount) : '—'}
        </span>
      </div>
      {negative && (
        <p className="text-sm text-slate-700">Below zero: more went back than this SIV billed.</p>
      )}

      {missing.length > 0 && (
        <ul className="space-y-1" data-testid="amount-missing">
          {missing.map((m) => (
            <li key={m.key} className="p-3 rounded-lg border border-amber-400 bg-amber-50 text-base text-amber-950"
                data-testid="amount-missing-item" data-missing={m.key.split('-')[0]}>
              {m.text}
            </li>
          ))}
        </ul>
      )}

      <div className="flex items-start justify-between gap-3 pt-1">
        <span className="text-base text-slate-700">
          Due
          {result.due && truckDay && terms ? (
            <span className="block text-sm text-slate-600">Truck came {fmtDay(truckDay)} + {plural(Number(terms), 'day')}</span>
          ) : null}
        </span>
        <span className="text-base font-semibold text-slate-900 whitespace-nowrap" data-testid="amount-due">
          {result.due ? fmtDay(result.due) : '—'}
        </span>
      </div>
      {!result.due && (
        <p className="p-3 rounded-lg border border-amber-400 bg-amber-50 text-base text-amber-950" data-testid="amount-due-missing">
          The payment terms are needed for the due date. Type them from the SIV.
        </p>
      )}
    </div>
  );
}
