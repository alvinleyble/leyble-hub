import React, { useState } from 'react';
import NavIcon from '../../components/layout/NavIcon';
import Button from '../../components/ui/Button';
import FormField from '../../components/ui/FormField';
import { formatPeso } from '../../utils/money';
import { depositsFromEmpties } from '../../utils/sivReturns.js';
import { toCentavos } from '../../utils/sivTotals.js';
import { sizeKey, sizeList } from '../../offline/emptySizes.js';
import { Dialog } from './TruckloadDialogs.jsx';
import { emptyReturnedRow, filledLines, fullBack } from './sivForm.js';

// Returns: what went back on the truck, as the family writes it in the SIV's RETURNS
// box after unloading. Typed, never read from a photo.
//
//   Full     the BO and Cancelled already typed on each item, shown again here and never
//            asked twice — with, where the EMPTIES block cannot tell it, the container
//            deposit per case of those cases
//   Empties  rows of a size in the family's words ("Kasalo", "8z") and a number of cases;
//            any size can go back on any SIV
//
// Used by the SIV form (typing and Correct SIV) and the photo review screen.

const INPUT = `w-full h-12 px-3 border border-slate-300 rounded-lg text-base text-slate-900 bg-white
               focus:outline-none focus:ring-2 focus:ring-blue-600`;
const INPUT_ERR = 'border-red-500';
const SUB = 'text-base font-semibold text-slate-900';
const NEW_SIZE = '__new__';

const centsOf = (v) => { try { return toCentavos(v); } catch { return undefined; } };
const itemName = (l) => [l.article_no, l.description].filter((x) => String(x || '').trim()).join(' · ') || 'Item';

function backWords(l) {
  const parts = [];
  const bo = Number(l.bo_cases) || 0;
  const cancelled = Number(l.cancelled_cases) || 0;
  if (bo) parts.push(`BO ${bo}`);
  if (cancelled) parts.push(`Cancelled ${cancelled}`);
  return parts.join(' · ');
}

/**
 * @param {object}   form        the SIV form state (sivForm.js)
 * @param {Function} onForm      (form → form) change it
 * @param {Map}      sizes       remembered sizes (offline/emptySizes.js)
 * @param {Function} onSizes     (Map → Map) remember a size on this screen
 * @param {object}  [errors]     { returnedErrors, lineErrors } from validateSivForm
 * @param {boolean} [locked]     read-only (a paper already entered)
 */
export default function ReturnsSection({ form, onForm, sizes, onSizes, errors = {}, locked = false }) {
  const [asking, setAsking] = useState(null);     // { rowKey } — a new size
  const [changing, setChanging] = useState(null); // { rowKey, name, deposit } — a size's deposit
  const [typing, setTyping] = useState(() => new Set()); // line keys whose deposit is being typed over

  const lines = filledLines(form);
  const back = lines.filter((l) => fullBack(l) > 0);
  const inferred = depositsFromEmpties({
    lines: lines.map((l) => ({ cases: Number(l.cases) })),
    empties: form.empties,
    containers_amount: form.containers_amount,
  });
  const inferredFor = (l) => inferred[lines.indexOf(l)] || { known: false };
  const rows = form.returned_empties || [];
  const rowErrors = errors.returnedErrors || {};
  const lineErrors = errors.lineErrors || {};

  const setLine = (key, field, value) => onForm((f) => ({
    ...f, lines: f.lines.map((l) => (l._key === key ? { ...l, [field]: value } : l)),
  }));
  const setRow = (key, patch) => onForm((f) => ({
    ...f, returned_empties: (f.returned_empties || []).map((r) => (r._key === key ? { ...r, ...patch } : r)),
  }));
  const addRow = () => onForm((f) => ({ ...f, returned_empties: [...(f.returned_empties || []), emptyReturnedRow()] }));
  const removeRow = (key) => onForm((f) => ({ ...f, returned_empties: (f.returned_empties || []).filter((r) => r._key !== key) }));

  const offered = sizeList(sizes);
  const pickSize = (row, value) => {
    if (value === NEW_SIZE) { setAsking({ rowKey: row._key }); return; }
    const size = sizes.get(value);
    if (!size) { setRow(row._key, { size_name: '', deposit_per_case: '', size_source: '' }); return; }
    setRow(row._key, { size_name: size.name, deposit_per_case: String(size.deposit_per_case ?? ''), size_source: '' });
  };

  const saveNewSize = ({ name, deposit }) => {
    const key = sizeKey(name);
    const known = sizes.get(key);
    const size = known || { name_key: key, name: name.trim().replace(/\s+/g, ' '), deposit_per_case: deposit, _local: true };
    if (!known) onSizes((m) => new Map(m).set(key, size));
    setRow(asking.rowKey, { size_name: size.name, deposit_per_case: String(size.deposit_per_case), size_source: '' });
    setAsking(null);
  };

  const saveChangedDeposit = (deposit) => {
    const key = sizeKey(changing.name);
    onSizes((m) => {
      const next = new Map(m);
      next.set(key, { ...(m.get(key) || { name_key: key, name: changing.name }), deposit_per_case: deposit });
      return next;
    });
    // Every row of that size on this SIV takes the corrected rate.
    onForm((f) => ({
      ...f,
      returned_empties: (f.returned_empties || []).map((r) => (sizeKey(r.size_name) === key
        ? { ...r, deposit_per_case: deposit, size_source: 'changed' } : r)),
    }));
    setChanging(null);
  };

  return (
    <div className="space-y-5" data-testid="returns-section">
      {/* ── Full ───────────────────────────────────────────── */}
      <div>
        <p className={SUB}>Full</p>
        {back.length === 0 ? (
          <p className="text-base text-slate-700 mt-1" data-testid="returns-full-none">
            No BO or Cancelled on the items. Type them on each item above.
          </p>
        ) : (
          <>
            <p className="text-sm text-slate-600 mt-1 mb-2">The BO and Cancelled typed on the items. Change them on the item.</p>
            <ul className="space-y-3">
              {back.map((l) => {
                const inf = inferredFor(l);
                const typed = String(l.return_deposit_per_case ?? '').trim() !== '';
                const showInput = typed || typing.has(l._key) || !inf.known;
                const err = lineErrors[l._key]?.return_deposit_per_case;
                return (
                  <li key={l._key} className="p-3 rounded-lg border border-slate-300 bg-white" data-testid="returns-full-item">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <p className="text-base text-slate-900 min-w-0 break-words">{itemName(l)}</p>
                      <p className="text-base font-semibold text-slate-900 whitespace-nowrap">{backWords(l)}</p>
                    </div>
                    {showInput ? (
                      <div className="mt-2">
                        <FormField
                          label="Deposit per case for these (₱)"
                          hint={inf.known
                            ? `From the paper it would be ${formatPeso((inf.deposit || 0) / 100)}. Clear the box to use that.`
                            : 'The EMPTIES block does not tell it. Type it from the paper — 0.00 if it comes in plastic.'}
                          error={err}
                        >
                          <input type="text" inputMode="decimal" value={l.return_deposit_per_case ?? ''} disabled={locked}
                                 onChange={(e) => setLine(l._key, 'return_deposit_per_case', e.target.value)}
                                 className={`${INPUT} text-right tabular-nums sm:max-w-[12rem] ${err ? INPUT_ERR : (!inf.known && !typed ? 'border-amber-500 bg-amber-50' : '')}`}
                                 data-testid="returns-deposit-input" />
                        </FormField>
                      </div>
                    ) : (
                      <div className="mt-1 flex flex-wrap items-center justify-between gap-x-3">
                        <p className="text-base text-slate-700" data-testid="returns-deposit-known">
                          Deposit {formatPeso(inf.deposit / 100)} a case
                          <span className="text-sm text-slate-600">
                            {inf.source === 'empties'
                              ? ` · from the EMPTIES line ${[inf.empties?.code, inf.empties?.description].filter(Boolean).join(' ')}`.trimEnd()
                              : inf.source === 'no_containers' ? ' · nothing on this SIV carries a deposit' : ' · not in the EMPTIES block'}
                          </span>
                        </p>
                        {!locked && (
                          <Button variant="ghost" size="sm" className="text-blue-800 underline"
                                  onClick={() => setTyping((s) => new Set(s).add(l._key))} data-testid="returns-deposit-type">
                            Type a different deposit
                          </Button>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </>
        )}
      </div>

      {/* ── Empties ────────────────────────────────────────── */}
      <div>
        <p className={SUB}>Empties</p>
        <p className="text-sm text-slate-600 mt-1 mb-2">
          Empties written on this SIV as going back, of any Coca-Cola product. They do not change stock.
        </p>
        {rows.length === 0 && <p className="text-base text-slate-700 mb-2" data-testid="returned-none">None.</p>}
        <div className="space-y-3">
          {rows.map((r, i) => {
            const re = rowErrors[r._key] || {};
            const key = sizeKey(r.size_name);
            const inList = key && sizes.has(key);
            const dep = centsOf(r.deposit_per_case);
            return (
              <div key={r._key} className="p-3 rounded-lg border border-slate-300 bg-white" data-testid="returned-row">
                <div className="flex items-start gap-2">
                  <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1fr)_minmax(0,7rem)] gap-3 flex-1 min-w-0">
                    <FormField label="Size" error={re.size_name}>
                      <select value={key || ''} onChange={(e) => pickSize(r, e.target.value)} disabled={locked}
                              className={`${INPUT} ${re.size_name ? INPUT_ERR : ''}`} aria-label={`Size, empties row ${i + 1}`}
                              data-testid="returned-size">
                        <option value="">Choose…</option>
                        {offered.map((s) => <option key={s.name_key} value={s.name_key}>{s.name}</option>)}
                        {key && !inList && <option value={key}>{r.size_name}</option>}
                        <option value={NEW_SIZE}>+ New size…</option>
                      </select>
                    </FormField>
                    <FormField label="Cases" error={re.cases} className="max-w-[10rem] sm:max-w-none">
                      <input type="number" min="1" step="1" inputMode="numeric" value={r.cases} disabled={locked}
                             onChange={(e) => setRow(r._key, { cases: e.target.value })}
                             className={`${INPUT} ${re.cases ? INPUT_ERR : ''}`} aria-label={`Cases, empties row ${i + 1}`}
                             data-testid="returned-cases" />
                    </FormField>
                  </div>
                  {!locked && (
                    <button type="button" onClick={() => removeRow(r._key)} aria-label={`Remove empties row ${i + 1}`}
                            className="mt-7 w-12 h-12 shrink-0 flex items-center justify-center rounded-lg text-slate-500
                                       hover:text-red-700 hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600">
                      <NavIcon name="close" className="w-6 h-6" />
                    </button>
                  )}
                </div>
                {r.size_name && (
                  <div className="mt-1 flex flex-wrap items-center justify-between gap-x-3">
                    <p className="text-base text-slate-700" data-testid="returned-deposit">
                      {dep !== null && dep !== undefined ? `Deposit ${formatPeso(dep / 100)} a case` : 'No deposit yet'}
                      {r.size_source === 'changed' && <span className="text-sm text-slate-600"> (changed)</span>}
                    </p>
                    {!locked && (
                      <Button variant="ghost" size="sm" className="text-blue-800 underline"
                              onClick={() => setChanging({ rowKey: r._key, name: r.size_name, deposit: r.deposit_per_case })}
                              data-testid="returned-change-deposit">
                        Change deposit
                      </Button>
                    )}
                  </div>
                )}
                {re.deposit_per_case && <p role="alert" className="text-sm text-red-600 font-medium mt-1">{re.deposit_per_case}</p>}
              </div>
            );
          })}
        </div>
        {!locked && (
          <Button variant="secondary" className="mt-3 w-full sm:w-auto" onClick={addRow} data-testid="returned-add">
            + Add empties
          </Button>
        )}
      </div>

      {asking && <NewSizeDialog sizes={sizes} onClose={() => setAsking(null)} onSave={saveNewSize} />}
      {changing && (
        <ChangeDepositDialog name={changing.name} initial={changing.deposit}
                             onClose={() => setChanging(null)} onSave={saveChangedDeposit} />
      )}
    </div>
  );
}

const depositError = (v) => {
  const c = centsOf(v);
  return c === null || c === undefined || c < 0 ? 'Type the deposit per case, e.g. 100.00.' : null;
};

/** A size not used before: asked once, name and deposit per case. */
export function NewSizeDialog({ sizes, onClose, onSave }) {
  const [name, setName] = useState('');
  const [deposit, setDeposit] = useState('');
  const [errors, setErrors] = useState({});
  const known = sizes.get(sizeKey(name));
  const save = () => {
    const e = {};
    if (!name.trim()) e.name = 'Type the size, the way you call it.';
    else if (name.trim().length > 40) e.name = 'Keep it short.';
    if (!known) { const d = depositError(deposit); if (d) e.deposit = d; }
    setErrors(e);
    if (Object.keys(e).length) return;
    onSave({ name, deposit: known ? String(known.deposit_per_case) : deposit.trim() });
  };
  return (
    <Dialog
      title="New size of empties" onClose={onClose} testId="size-new-dialog"
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={save} data-testid="size-new-save">Remember this size</Button>
        </>
      )}
    >
      <div className="space-y-4">
        <p className="text-base text-slate-700">Asked once. Every device will offer it after this.</p>
        <FormField label="Size" required hint='The way you call it, e.g. "Kasalo"' error={errors.name}>
          <input type="text" value={name} onChange={(e) => setName(e.target.value)} className={`${INPUT} ${errors.name ? INPUT_ERR : ''}`}
                 autoFocus data-testid="size-new-name" />
        </FormField>
        {known ? (
          <p className="text-base text-slate-800">
            {known.name} is already remembered, at {formatPeso((centsOf(known.deposit_per_case) ?? 0) / 100)} a case.
          </p>
        ) : (
          <FormField label="Deposit per case (₱)" required error={errors.deposit}>
            <input type="text" inputMode="decimal" value={deposit} onChange={(e) => setDeposit(e.target.value)}
                   className={`${INPUT} text-right tabular-nums ${errors.deposit ? INPUT_ERR : ''}`} data-testid="size-new-deposit" />
          </FormField>
        )}
      </div>
    </Dialog>
  );
}

/** Correct a remembered size's deposit per case, from this SIV on. */
export function ChangeDepositDialog({ name, initial, onClose, onSave }) {
  const [deposit, setDeposit] = useState(String(initial ?? ''));
  const [error, setError] = useState(null);
  const save = () => {
    const e = depositError(deposit);
    setError(e);
    if (!e) onSave(deposit.trim());
  };
  return (
    <Dialog
      title={`Deposit for ${name}`} onClose={onClose} testId="size-change-dialog"
      footer={(
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={save} data-testid="size-change-save">Use this deposit</Button>
        </>
      )}
    >
      <div className="space-y-4">
        <FormField label="Deposit per case (₱)" required error={error}>
          <input type="text" inputMode="decimal" value={deposit} onChange={(e) => setDeposit(e.target.value)}
                 className={`${INPUT} text-right tabular-nums ${error ? INPUT_ERR : ''}`} autoFocus data-testid="size-change-deposit" />
        </FormField>
        <p className="text-base text-slate-700">
          Used for this SIV and every SIV entered after. SIVs already entered keep the deposit they were entered with.
        </p>
      </div>
    </Dialog>
  );
}

