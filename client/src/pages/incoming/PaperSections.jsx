import React, { useId } from 'react';
import NavIcon from '../../components/layout/NavIcon';
import Button from '../../components/ui/Button';
import FormField from '../../components/ui/FormField';
import { formatPeso } from '../../utils/money';
import { TotalCheck } from './SivTotals';
import {
  emptiesTotals, emptiesWorkedOut, emptyEmptiesLine, filledLines, paperAgainst, setEmptiesField,
} from './sivForm.js';

// The SIV's sections as the paper runs, shared by the photo review card
// (photo/ReviewPaperCard.jsx) and the SIV form (DeliveryFormModal.jsx), so both read the
// same way: the header values, then Items and Empties (pastel yellow), the Transaction
// summary (green), Returns — what went back on the truck (red), and What the AR should
// ask (neutral) last. Design standard Q17.
//
// Every figure here is worked out by the yardstick (sivForm.js): an EMPTIES row's NET and
// Amount, Total Empties, Products, Discount, Containers and the Total. The paper's own
// figure shows under one only when it was read and differs ("Paper: …"); a figure cut off
// at the form's edge shows as "Paper: 155,20… (cut off)" when its digits do not agree.

/** The section tints. Text on a tint keeps 4.5:1 (index.css `.paper-tint`). */
export const PAPER_TONES = {
  neutral: { section: 'bg-white', title: 'text-slate-600', hex: '#ffffff' },
  goods:   { section: 'bg-yellow-100 paper-tint', title: 'text-yellow-900', hex: '#fef9c3' },
  summary: { section: 'bg-green-100 paper-tint', title: 'text-green-900', hex: '#dcfce7' },
  returns: { section: 'bg-red-100 paper-tint', title: 'text-red-900', hex: '#fee2e2' },
};

const INPUT = `w-full h-12 px-3 border rounded-lg text-base text-slate-900 bg-white
               focus:outline-none focus:ring-2 focus:ring-blue-600`;
const OK = 'border-slate-300';
const FLAG = 'border-2 border-amber-500 bg-amber-50';
const ERR = 'border-red-500';
const SECTION_TITLE = 'text-sm font-bold uppercase tracking-widest';
const peso = (cents) => formatPeso(cents / 100);

/** One section of the paper: a tinted band with its title. */
export function PaperSection({ tone = 'neutral', title, right = null, testId, className = '', children }) {
  const t = PAPER_TONES[tone] || PAPER_TONES.neutral;
  return (
    <section className={`${t.section} ${className}`} data-testid={testId} data-tone={tone}>
      {(title || right) && (
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          {title && <p className={`${SECTION_TITLE} ${t.title}`}>{title}</p>}
          {right}
        </div>
      )}
      {children}
    </section>
  );
}

/** A paper figure in words for "Paper: …": a peso amount, or a cut-off figure. */
export const paperWords = (p, { minus = false } = {}) => {
  if (!p) return null;
  if (p.cut) return minus ? `−${p.cut.replace(/^−/, '')}` : p.cut;
  if (p.cents === null || p.cents === undefined) return null;
  return peso(minus ? -Math.abs(p.cents) : p.cents);
};

/**
 * A worked-out figure: a label, never a box. `paper` is the paper's own figure in words,
 * shown under it only when it differs (the caller decides). `note` says, in a few words,
 * how it was worked out when that is not plain from the paper ("No EMPTIES block").
 */
export function WorkedOut({ label, cents, text = null, paper = null, note = null, testId, emphasis = false }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <p id={id} className="text-sm font-semibold text-slate-700">{label}</p>
      <p aria-labelledby={id} data-testid={testId}
         className={`min-h-[48px] flex items-center justify-end px-3 ${emphasis ? 'text-lg font-bold' : 'text-base font-semibold'} text-slate-900 tabular-nums whitespace-nowrap`}>
        {text ?? (cents === null || cents === undefined ? '—' : peso(cents))}
      </p>
      {paper !== null && (
        <p className="flex flex-wrap justify-end gap-x-1 px-3 text-base font-semibold text-amber-900 tabular-nums" data-testid={`${testId}-paper`}>
          <span>Paper:</span> <span className="whitespace-nowrap">{paper}</span>
        </p>
      )}
      {note && <p className="px-3 text-right text-sm text-slate-700" data-testid={`${testId}-note`}>{note}</p>}
    </div>
  );
}

function Box({ label, value, onChange, flagged, error, inputMode = 'numeric', right = false, testId, hint, ariaLabel }) {
  return (
    <FormField label={label} error={error} hint={hint}>
      <input
        type="text" inputMode={inputMode} value={value ?? ''} onChange={(e) => onChange(e.target.value)}
        className={`${INPUT} ${error ? ERR : (flagged ? FLAG : OK)} ${right ? 'text-right tabular-nums' : ''}`}
        aria-invalid={flagged && !error ? 'true' : undefined} aria-label={ariaLabel} data-testid={testId}
      />
    </FormField>
  );
}

const DEPOSIT_HINT = { remembered: 'Remembered for this code', paper: 'From the paper', changed: 'Remembered one corrected' };

/**
 * The supplier's printed EMPTIES block: Code, DEL and RET typed (or read); NET and Amount
 * worked out; the deposit per case typed, read, or offered from the deposit remembered
 * for its code. Total Empties is the rows added up.
 *
 * @param {object}   form       the SIV form state
 * @param {Function} onForm     (form → form)
 * @param {Map}      deposits   remembered deposits by code (offline/emptiesDeposits.js)
 * @param {boolean}  [locked]
 * @param {object}   [errors]   emptiesErrors by row key (validateSivForm)
 * @param {Set}      [flagged]  field ids a mark points at (`empties:<key>:<field>`)
 * @param {object}   [printed]  the paper's Total Empties as read { empties_count, empties_amount }
 *                              — only on the review screen; shows "Paper: …" where it differs
 * @param {string}   [prefix]   test id prefix ('review' | 'siv')
 */
export function EmptiesBlock({
  form, onForm, deposits = new Map(), locked = false, errors = {}, flagged = new Set(), printed = null, prefix = 'siv',
}) {
  const rows = form.empties || [];
  const showPaper = printed !== null;
  const totals = emptiesTotals(form);
  const set = (key, field) => (value) => onForm((f) => ({
    ...f, empties: f.empties.map((e) => (e._key === key ? setEmptiesField(e, field, value, deposits) : e)),
  }));
  const add = () => onForm((f) => ({ ...f, empties: [...(f.empties || []), emptyEmptiesLine()] }));
  const remove = (key) => onForm((f) => ({ ...f, empties: f.empties.filter((e) => e._key !== key) }));
  const eCount = showPaper && String(printed.empties_count ?? '').trim() !== '' && Number(printed.empties_count) !== totals.count
    && totals.count !== null && totals.rows > 0 ? String(printed.empties_count) : null;
  const eAmount = showPaper ? paperAgainst(printed.empties_amount, totals.rows ? totals.amount : null) : null;

  return (
    <div data-testid={`${prefix}-empties-block`}>
      {rows.length === 0 && (
        <p className="text-base text-slate-700 mb-3" data-testid={`${prefix}-empties-none`}>No empties on this SIV.</p>
      )}
      <div className="space-y-3">
        {rows.map((e, i) => {
          const w = emptiesWorkedOut(e);
          const err = errors[e._key] || {};
          const f = (name) => flagged.has(`empties:${e._key}:${name}`);
          const label = `empties row ${i + 1}`;
          return (
            <div key={e._key} className="p-3 rounded-lg border border-slate-300 bg-white" data-testid={`${prefix}-empties`}>
              <div className="flex items-start gap-2">
                <div className="flex flex-wrap items-end gap-x-3 gap-y-1 flex-1 min-w-0">
                  <div className="w-28">
                    <Box label="Code" value={e.code} onChange={set(e._key, 'code')} testId={`${prefix}-empties-code`}
                         ariaLabel={`Code, ${label}`} />
                  </div>
                  {String(e.description || '').trim() && (
                    <p className="text-base text-slate-800 pb-3 min-w-0 break-words">{e.description}</p>
                  )}
                </div>
                {!locked && (
                  <button type="button" onClick={() => remove(e._key)} aria-label={`Remove ${label}`}
                          className="mt-7 w-12 h-12 shrink-0 flex items-center justify-center rounded-lg text-slate-500 hover:text-red-700 hover:bg-red-50
                                     focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600">
                    <NavIcon name="close" className="w-6 h-6" />
                  </button>
                )}
              </div>
              <div className="mt-2 grid grid-cols-2 sm:grid-cols-5 gap-3">
                <Box label="DEL" value={e.delivered} onChange={set(e._key, 'delivered')} flagged={f('delivered')} error={err.delivered}
                     testId={`${prefix}-empties-del`} ariaLabel={`DEL, ${label}`} />
                <Box label="RET" value={e.returned} onChange={set(e._key, 'returned')} flagged={f('returned')} error={err.returned}
                     testId={`${prefix}-empties-ret`} ariaLabel={`RET, ${label}`} />
                <WorkedOut label="NET" text={w.net === null ? '—' : String(w.net)}
                           paper={showPaper && w.netDiffers ? String(w.paperNet) : null} testId={`${prefix}-empties-net`} />
                <Box label="Deposit / case (₱)" inputMode="decimal" right value={e.deposit_per_case}
                     onChange={set(e._key, 'deposit_per_case')} flagged={f('deposit_per_case')} error={err.deposit_per_case}
                     hint={DEPOSIT_HINT[e.deposit_source]} testId={`${prefix}-empties-deposit`} ariaLabel={`Deposit per case, ${label}`} />
                <WorkedOut label="Amount" cents={w.amount}
                           paper={showPaper && w.amountDiffers ? (w.paperAmountCut ?? peso(w.paperAmount)) : null}
                           testId={`${prefix}-empties-amount`} />
              </div>
            </div>
          );
        })}
      </div>
      {!locked && (
        <Button variant="secondary" size="sm" className="mt-3" onClick={add} data-testid={`${prefix}-add-empties`}>+ Add empties row</Button>
      )}
      {rows.length > 0 && (
        <div className="mt-3 grid grid-cols-2 gap-3" data-testid={`${prefix}-empties-total`}>
          <WorkedOut label="Total Empties (cases)" text={totals.count === null ? '—' : String(totals.count)}
                     paper={eCount} testId={`${prefix}-empties-total-count`} />
          <WorkedOut label="Total Empties (₱)" cents={totals.amount}
                     paper={eAmount?.differs ? paperWords(eAmount) : null} testId={`${prefix}-empties-total-amount`} />
        </div>
      )}
    </div>
  );
}

/**
 * The Transaction summary, worked out: Sub Total (cases), Products, Discount, Containers
 * and the Total, then the Total as printed (a box) and its check. Containers is a box
 * only while the EMPTIES block holds no row.
 *
 * @param {object}   form, totals  the form and formTotals(form)
 * @param {Function} onField       (field) → (value) set a header field
 * @param {object}   [printed]     the paper's printed sums as read (review screen only)
 * @param {Set}      [flagged]     field ids a mark points at
 * @param {object}   [errors]      validateSivForm errors
 * @param {string}   [prefix]      test id prefix ('review' | 'siv')
 */
export function SummaryBlock({ form, totals, onField, printed = null, flagged = new Set(), errors = {}, prefix = 'siv' }) {
  const showPaper = printed !== null;
  const cases = filledLines(form).reduce((n, l) => n + (Number.isInteger(Number(l.cases)) ? Number(l.cases) : 0), 0);
  const subPaper = showPaper && String(printed.sub_total_cases ?? '').trim() !== '' && Number(printed.sub_total_cases) !== cases
    ? String(printed.sub_total_cases) : null;
  const products = showPaper ? paperAgainst(printed.products, totals.products) : null;
  const discount = showPaper ? paperAgainst(printed.discount, totals.discount, { size: true }) : null;
  // With no EMPTIES block on any page (sivForm.js containersOf) the printed Containers is
  // only a check on the 0, on the review and the SIV form alike.
  const containers = (showPaper || totals.containersNoEmpties) && totals.containersWorkedOut
    ? paperAgainst(form.containers_amount, totals.containers) : null;
  const cut = totals.printedCut;
  return (
    <div className="space-y-3" data-testid={`${prefix}-summary`}>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <WorkedOut label="Sub Total (cases)" text={String(cases)} paper={subPaper} testId={`${prefix}-summary-cases`} />
        <WorkedOut label="Products" cents={totals.products} paper={products?.differs ? paperWords(products) : null}
                   testId={`${prefix}-summary-products`} />
        <WorkedOut label="Discount" cents={-totals.discount} paper={discount?.differs ? paperWords(discount, { minus: true }) : null}
                   testId={`${prefix}-summary-discount`} />
        {totals.containersWorkedOut ? (
          <WorkedOut label="Containers" cents={totals.containers} paper={containers?.differs ? paperWords(containers) : null}
                     note={totals.containersEmptyBlock ? 'EMPTIES block has no row'
                       : totals.containersNoEmpties ? 'No EMPTIES block on any page' : null}
                     testId={`${prefix}-summary-containers`} />
        ) : (
          <Box label="Containers (₱)" inputMode="decimal" right value={form.containers_amount} onChange={onField('containers_amount')}
               flagged={flagged.has('containers_amount')} error={errors.containers_amount} testId={`${prefix}-containers`} />
        )}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <WorkedOut label="Total, worked out" cents={totals.plain} emphasis testId={`${prefix}-summary-total`} />
        <WorkedOut label="With the 1% deduction" cents={totals.withDeduction} testId={`${prefix}-summary-total-deduction`} />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Box label="Total as printed (₱)" inputMode="decimal" right value={form.printed_total} onChange={onField('printed_total')}
             flagged={flagged.has('printed_total')} error={errors.printed_total} testId={`${prefix}-printed-total`} />
      </div>
      {cut && cut.agrees && (
        <p className="text-base text-slate-800" data-testid={`${prefix}-total-cut-agrees`}>
          The printed Total is cut off at the paper&apos;s edge; its digits agree with {peso(totals.printed)}.
        </p>
      )}
      {cut && !cut.agrees && (
        <div role="alert" data-testid={`${prefix}-total-cut-differs`}
             className="p-3 rounded-lg border-2 border-amber-500 bg-amber-50 text-amber-900 text-base">
          <p className="font-semibold">Paper: {cut.text} — its digits do not agree with what is worked out.</p>
          <p className="mt-1">Worked out {peso(totals.plain)}, or {peso(totals.withDeduction)} with the 1% deduction.</p>
        </div>
      )}
      <TotalCheck totals={totals} />
    </div>
  );
}
