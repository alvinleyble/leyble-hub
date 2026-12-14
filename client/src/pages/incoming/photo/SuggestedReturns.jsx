import React from 'react';
import NavIcon from '../../../components/layout/NavIcon';
import Button from '../../../components/ui/Button';
import { formatPeso } from '../../../utils/money';
import { sizeList } from '../../../offline/emptySizes.js';
import { toCentavos } from '../../../utils/sivTotals.js';
import { filledLines, withFullRows } from '../sivForm.js';

// Returns suggested from the photo, on the review card above Returns (returnsSuggest.js):
// the rows the second reader read in the handwritten RETURNS box, or one worked out from
// the AR, marked as a suggestion until a person taps "Use these returns". With the AR's
// bill for this Delivery No on the device, one line says whether the suggestion makes
// "What the AR should ask" come out at what the AR asks. A row it could not place asks,
// here, which item or size it is.

const peso = (c) => formatPeso(c / 100);
const depositText = (v) => { try { const c = toCentavos(v); return c === null ? '—' : peso(c); } catch { return '—'; } };
const SELECT = `w-full h-12 px-3 border border-slate-400 rounded-lg text-base text-slate-900 bg-white
                focus:outline-none focus:ring-2 focus:ring-blue-600`;
const itemName = (l, i) => [l.article_no, l.description].filter((x) => String(x || '').trim()).join(' · ') || `Item ${i + 1}`;
const casesText = (n) => `${n} ${n === 1 ? 'case' : 'cases'}`;
const readAs = (r) => (r ? [r.article_no, r.description].filter(Boolean).join(' ') : '');

/** The check against the AR, in words and colour, never colour alone. */
function CheckLine({ check }) {
  if (!check) return null;
  let tone = 'text-slate-800';
  let icon = 'warning';
  let text;
  if (check.state === 'matches') {
    tone = 'text-green-800';
    icon = 'check';
    text = `With these returns, this matches what the AR asks (${peso(check.ar)}).`;
  } else if (check.state === 'differs') {
    tone = 'text-amber-900';
    const more = check.gap > 0;
    text = `With these returns, the AR asks ${peso(check.ar)}: ${peso(Math.abs(check.gap))} ${more ? 'more' : 'less'} than this works out (${peso(check.would)}).`;
  } else if (check.state === 'ask') {
    text = `The AR asks ${peso(check.ar)}. Choose the item or size of each row above to check these returns against it.`;
  } else {
    text = `The AR asks ${peso(check.ar)}. What it should ask cannot be worked out yet, so these returns are not checked against it.`;
  }
  return (
    <p className={`flex items-start gap-2 text-base font-medium ${tone}`} data-testid="suggested-returns-check" data-state={check.state}>
      <NavIcon name={icon} className="w-5 h-5 shrink-0 mt-0.5" />
      <span>{text}</span>
    </p>
  );
}

/**
 * @param {object}   suggestion  suggestReturns(…)
 * @param {object}   form        the paper's form
 * @param {Map}      sizes       remembered sizes
 * @param {Function} onAnswer    (rowId, value) a row's item or size, picked
 * @param {Function} onUse       the one tap: every row goes under Returns
 */
export default function SuggestedReturns({ suggestion, form, sizes = new Map(), onAnswer, onUse }) {
  if (!suggestion) return null;
  const { source, rows, arGap } = suggestion;

  // Nothing read from the box, and no one way to make the AR's difference: say it only.
  if (!source) {
    return (
      <div className="p-3 rounded-lg border border-slate-400 bg-white space-y-1" data-testid="suggested-returns-gap">
        <p className="text-base text-slate-900">
          The AR asks {peso(suggestion.ar.total)} for this Delivery No: {peso(arGap.gap)} less than the paper.
          Nothing was read from the Returns box.
        </p>
        <p className="text-base text-slate-700">
          {arGap.fits > 1
            ? 'More than one size of empties makes that difference, so none is suggested.'
            : 'No whole number of cases of one remembered size makes that difference.'}
        </p>
      </div>
    );
  }

  const lines = filledLines(withFullRows(form));
  const offered = sizeList(sizes);
  return (
    <div className="p-3 rounded-lg border-2 border-dashed border-blue-700 bg-white space-y-3" data-testid="suggested-returns"
         data-source={source}>
      <div>
        <p className="inline-flex items-center rounded-full bg-blue-100 text-blue-900 text-sm font-semibold px-3 py-1"
           data-testid="suggested-returns-tag">
          Suggested — not entered yet
        </p>
        <p className="text-base text-slate-800 mt-2" data-testid="suggested-returns-source">
          {source === 'ar'
            ? `Worked out from the AR, not read from the paper: the AR asks ${peso(suggestion.ar.total)}, ${peso(arGap.gap)} less than the paper, and this is the one way to make that difference from the remembered sizes.`
            : 'Read from the Returns box on the paper. Check them against the paper.'}
        </p>
      </div>

      <ul className="space-y-2">
        {rows.map((r) => {
          const line = r.kind === 'full' ? lines.find((l) => l._key === r.line_key) : null;
          const as = readAs(r.read);
          return (
            <li key={r.id} className="p-3 rounded-lg border border-slate-300 bg-slate-50" data-testid="suggested-returns-row"
                data-kind={r.kind} data-ask={r.ask || ''}>
              <p className="text-base text-slate-900">
                <span className="font-semibold">{r.kind === 'full' ? 'Full' : 'Empties'}</span>
                {' · '}<span className="tabular-nums">{casesText(r.cases)}</span>
                {r.kind === 'full' && line && <>{' · '}{itemName(line, lines.indexOf(line))}{' · '}{r.full_kind === 'cancelled' ? 'Cancelled' : 'BO'}</>}
                {r.kind === 'empties' && r.size && <>{' · '}{r.size.name}{' · '}{depositText(r.size.deposit_per_case)} a case</>}
              </p>
              {as && <p className="text-sm text-slate-700 mt-1">Written as “{as}”{r.read?.reason ? `, ${r.read.reason}` : ''}</p>}
              {r.kind === 'full' && (r.ask || r.picked) && (
                <label className="block mt-2">
                  <span className="block text-base font-medium text-slate-900 mb-1">Which item is it?</span>
                  <select value={r.line_key} onChange={(e) => onAnswer(r.id, e.target.value)} className={SELECT}
                          data-testid="suggested-returns-item">
                    <option value="">Choose…</option>
                    {lines.map((l, i) => <option key={l._key} value={l._key}>{itemName(l, i)}</option>)}
                  </select>
                </label>
              )}
              {r.kind === 'empties' && (r.ask || r.picked) && (
                <label className="block mt-2">
                  <span className="block text-base font-medium text-slate-900 mb-1">Which size is it?</span>
                  <select value={r.size?.name_key || ''} onChange={(e) => onAnswer(r.id, e.target.value)} className={SELECT}
                          data-testid="suggested-returns-size">
                    <option value="">Choose…</option>
                    {offered.map((s) => <option key={s.name_key} value={s.name_key}>{s.name}</option>)}
                  </select>
                  <span className="block text-sm text-slate-700 mt-1">A size not in the list: use these, then pick “+ New size…” below.</span>
                </label>
              )}
            </li>
          );
        })}
      </ul>

      <CheckLine check={suggestion.check} />

      <Button className="w-full sm:w-auto" onClick={onUse} data-testid="suggested-returns-use">
        <NavIcon name="check" className="w-5 h-5" />
        Use these returns
      </Button>
    </div>
  );
}
