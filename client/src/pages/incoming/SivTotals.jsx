import React from 'react';
import FormField from '../../components/ui/FormField';
import { formatPeso } from '../../utils/money';

const peso = (cents) => formatPeso(cents / 100);

export const RULE_LABELS = {
  plain: 'Products − Discount + Containers',
  one_percent: 'with the 1% deduction',
};

/**
 * The paper's TRANSACTION SUMMARY, worked out, and the check against the printed Total.
 *
 * `totals` comes from computeSivTotals (centavos). On the form, Containers and the
 * printed Total are inputs (`containersInput`, `printedInput`); on the detail panel
 * they are plain figures. A mismatch is a WARNING and never stops the save — nobody is
 * held up in the middle of a delivery over a paper that does not add up.
 */
export default function SivTotals({ totals, containersInput, printedInput, errors = {} }) {
  const typed = totals.printed !== null && totals.printed !== undefined;
  const row = 'flex items-center justify-between gap-4 py-2';
  const figure = 'text-base font-semibold text-slate-900 tabular-nums whitespace-nowrap';

  return (
    <div className="space-y-1" data-testid="siv-totals">
      <div className={row}>
        <span className="text-base text-slate-700">Products</span>
        <span className={figure}>{peso(totals.products)}</span>
      </div>
      <div className={row}>
        <span className="text-base text-slate-700">Discount</span>
        <span className={figure}>{peso(-totals.discount)}</span>
      </div>
      {containersInput ? (
        <FormField label="Containers (₱)" hint="From the paper; leave blank if 0.00" error={errors.containers_amount}>
          {containersInput}
        </FormField>
      ) : (
        <div className={row}>
          <span className="text-base text-slate-700">Containers</span>
          <span className={figure}>{peso(totals.containers)}</span>
        </div>
      )}
      <div className="border-t border-slate-300 mt-2 pt-2">
        <div className={row}>
          <span className="text-base text-slate-700">Total, worked out</span>
          <span className={figure} data-testid="siv-total-plain">{peso(totals.plain)}</span>
        </div>
        <div className={`${row} pt-0`}>
          <span className="text-sm text-slate-600">or, with the 1% deduction (papers since Dec 2026)</span>
          <span className="text-base text-slate-800 tabular-nums whitespace-nowrap" data-testid="siv-total-deduction">
            {peso(totals.withDeduction)}
          </span>
        </div>
      </div>
      {printedInput ? (
        <FormField label="Total as printed (₱)" hint="Type it from the paper to check it" error={errors.printed_total}>
          {printedInput}
        </FormField>
      ) : (
        <div className={row}>
          <span className="text-base text-slate-700">Total as printed</span>
          <span className={figure}>{typed ? peso(totals.printed) : '—'}</span>
        </div>
      )}
      <TotalCheck totals={totals} />
    </div>
  );
}

export function TotalCheck({ totals, compact = false }) {
  const typed = totals.printed !== null && totals.printed !== undefined;
  if (!typed) {
    return compact ? null : (
      <p className="text-sm text-slate-600 mt-2">Type the printed Total to check it against the paper.</p>
    );
  }
  if (totals.rule) {
    return (
      <div role="status" data-testid="siv-total-match"
           className="mt-3 p-3 rounded-lg border border-emerald-300 bg-emerald-50 text-emerald-900 text-base">
        <span className="font-semibold">✓ Matches the paper</span>
        <span> — {totals.rule === 'one_percent' ? RULE_LABELS.one_percent : 'plain total'}.</span>
      </div>
    );
  }
  return (
    <div role="alert" data-testid="siv-total-mismatch"
         className="mt-3 p-3 rounded-lg border border-amber-400 bg-amber-50 text-amber-900 text-base">
      <p className="font-semibold">
        ⚠ Does not match the paper — printed is {formatPeso(Math.abs(totals.difference) / 100)}
        {totals.difference < 0 ? ' less' : ' more'} than worked out
      </p>
      <p className="mt-1">
        Printed {peso(totals.printed)}; worked out {peso(totals.plain)}, or {peso(totals.withDeduction)} with the 1% deduction.
      </p>
      {!compact && (
        <p className="mt-1 text-sm">Check the prices and cases against the paper. You can still save it.</p>
      )}
    </div>
  );
}
