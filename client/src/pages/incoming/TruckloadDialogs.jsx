import React, { useState } from 'react';
import NavIcon from '../../components/layout/NavIcon';
import Button from '../../components/ui/Button';
import FormField from '../../components/ui/FormField';

// The truckload's small dialog: the day the truck came.

const INPUT = `w-full h-12 px-3 border border-slate-300 rounded-lg text-base text-slate-900 bg-white
               focus:outline-none focus:ring-2 focus:ring-blue-600`;

export const fmtDay = (v) => {
  if (!v) return '—';
  const s = String(v);
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00`) : new Date(s);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' });
};

const dayValue = (v) => (!v ? '' : /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? String(v) : new Date(v).toLocaleDateString('en-CA'));

export function Dialog({ title, onClose, children, footer, testId, wide = false }) {
  return (
    <div
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/50"
      role="dialog" aria-modal="true" aria-label={title}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      data-testid={testId}
    >
      <div className={`bg-white w-full sm:rounded-xl ${wide ? 'sm:max-w-xl' : 'sm:max-w-md'} max-h-[90vh] flex flex-col shadow-2xl`}>
        <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-4 border-b border-slate-400 shrink-0">
          <h2 className="text-xl font-bold text-slate-900">{title}</h2>
          <button
            onClick={onClose} aria-label="Close"
            className="w-12 h-12 shrink-0 flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-700
                       hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <NavIcon name="close" className="w-6 h-6" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5">{children}</div>
        <div className="flex flex-wrap gap-3 justify-end px-4 sm:px-6 py-4 border-t border-slate-400 shrink-0">{footer}</div>
      </div>
    </div>
  );
}

/** The day the truck came — to start a truckload, or to change one. */
export function TruckloadDayDialog({ title, initial, confirmLabel, note, onClose, onSave, saving = false }) {
  const [day, setDay] = useState(() => dayValue(initial) || new Date().toLocaleDateString('en-CA'));
  return (
    <Dialog
      title={title} onClose={onClose} testId="truckload-day"
      footer={(
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={() => onSave(day)} loading={saving} disabled={!day} data-testid="truckload-day-save">
            {confirmLabel}
          </Button>
        </>
      )}
    >
      <FormField label="Day the truck came" required>
        <input type="date" value={day} onChange={(e) => setDay(e.target.value)} className={INPUT} autoFocus />
      </FormField>
      {note && <p className="mt-3 text-sm text-slate-600">{note}</p>}
    </Dialog>
  );
}

/**
 * The plain question before deleting a voided record for good (migration 065): it names
 * the record, says what goes with it and that it cannot be undone. Nothing is deleted
 * until "Delete for good" is tapped.
 *
 * @param {string}   name    "Load No 0051001" / "SIV 0123456789"
 * @param {string[]} goes    what goes with it, in words ("its 2 voided SIVs", …)
 */
export function DeleteForGoodDialog({ name, goes = [], onClose, onDelete, deleting = false }) {
  return (
    <Dialog
      title={`Delete ${name} for good?`} onClose={deleting ? () => {} : onClose} testId="delete-for-good-dialog"
      footer={(
        <>
          <Button variant="secondary" onClick={onClose} disabled={deleting}>Keep it</Button>
          <Button variant="danger" onClick={onDelete} loading={deleting} data-testid="delete-for-good-confirm">
            Delete for good
          </Button>
        </>
      )}
    >
      <p className="text-base text-slate-900">
        <span className="font-semibold">{name}</span>
        {goes.length ? `, ${goes.join(', ')},` : ''} will be deleted for good.
      </p>
      <p className="mt-3 text-base font-semibold text-red-800">This cannot be undone.</p>
      <p className="mt-3 text-base text-slate-700">
        Stock does not change: voiding already took it back.
      </p>
    </Dialog>
  );
}
