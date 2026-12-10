import React, { useMemo, useState } from 'react';
import NavIcon from '../../components/layout/NavIcon';
import Button from '../../components/ui/Button';
import FormField from '../../components/ui/FormField';
import { paperNumberKey } from '../../utils/sivTotals.js';
import { plural, statusLabel, statusTone, truckloadNumber } from './truckloadStatus.js';

// The truckload's small dialogs: its day, moving a paper to another truckload, and
// confirming that all of its papers are in.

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
 * Move an SIV or a load manifest to another truckload: one picked from a searchable
 * list, or a new one. `forManifest` leaves out truckloads that already have a manifest.
 */
export function MoveDialog({
  what, truckloads, currentId, forManifest = false, onClose, onMove, saving = false, error = null,
}) {
  const [query, setQuery] = useState('');
  const [choice, setChoice] = useState(null); // truckload id, or 'new'
  const candidates = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const key = paperNumberKey(query);
    return truckloads
      .filter((t) => !t._local && String(t.id) !== String(currentId) && t.status !== 'voided')
      .filter((t) => !forManifest || !t.shipment_no)
      .filter((t) => {
        if (!needle) return true;
        const numbers = [t.shipment_no, ...(t.sivs || []).flatMap((s) => [s.delivery_no, s.load_no])].filter(Boolean);
        return numbers.some((n) => String(n).toLowerCase().includes(needle) || (key && paperNumberKey(n) === key))
          || fmtDay(t.received_at).toLowerCase().includes(needle);
      });
  }, [truckloads, currentId, forManifest, query]);

  return (
    <Dialog
      title={`Move ${what}`} onClose={onClose} testId="move-dialog" wide
      footer={(
        <>
          {error && <p role="alert" className="w-full text-sm text-red-700 font-medium">{error}</p>}
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button>
          <Button onClick={() => onMove(choice === 'new' ? { new_truckload: true } : { truckload_id: choice })}
                  loading={saving} disabled={choice === null} data-testid="move-confirm">
            Move it
          </Button>
        </>
      )}
    >
      <p className="text-base text-slate-700 mb-3">
        {forManifest
          ? 'Choose a truckload that has no load manifest yet, or a new one.'
          : 'Choose the truckload it came on, or a new one. Stock does not change.'}
      </p>
      <FormField label="Find a truckload">
        <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} className={INPUT}
               placeholder="Shipment Number, Load No, Delivery No or day" data-testid="move-search" />
      </FormField>
      <div className="mt-3 space-y-2" role="radiogroup" aria-label="Truckload to move it to">
        <Choice selected={choice === 'new'} onSelect={() => setChoice('new')} testId="move-new">
          <p className="text-base font-semibold text-slate-900">A new truckload</p>
          <p className="text-sm text-slate-600">Same day the truck came as now; change it there if needed.</p>
        </Choice>
        {candidates.map((t) => (
          <Choice key={t.id} selected={String(choice) === String(t.id)} onSelect={() => setChoice(t.id)} testId="move-candidate">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <p className="text-base font-semibold text-slate-900 break-words">{truckloadNumber(t)}</p>
              <span className={`inline-flex px-2.5 py-0.5 rounded-full text-sm font-semibold border ${statusTone(t.status)}`}>
                {statusLabel(t.status)}
              </span>
            </div>
            <p className="text-sm text-slate-600">
              Came {fmtDay(t.received_at)} · {plural(t.siv_count || 0, 'SIV')} · {plural(t.cases_total || 0, 'case')}
              {t.shipment_no ? '' : ' · no load manifest'}
            </p>
          </Choice>
        ))}
        {candidates.length === 0 && (
          <p className="text-base text-slate-600 py-2">
            {query.trim() ? 'No truckload matches that.' : 'No other truckload to move it to.'}
          </p>
        )}
      </div>
    </Dialog>
  );
}

function Choice({ selected, onSelect, children, testId }) {
  return (
    <button
      type="button" role="radio" aria-checked={selected} onClick={onSelect} data-testid={testId}
      className={`w-full text-left min-h-[48px] px-4 py-3 rounded-lg border-2 transition-colors
                  focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600
                  ${selected ? 'border-blue-700 bg-blue-50' : 'border-slate-300 bg-white hover:bg-slate-50'}`}
    >
      {children}
    </button>
  );
}

/**
 * "Are all of this truckload's papers in?" With gaps it lists them and asks once more;
 * confirming is still allowed, and the gaps go into the history.
 */
export function ConfirmPapersDialog({ gaps, onClose, onConfirm, saving = false }) {
  const hasGaps = gaps.length > 0;
  return (
    <Dialog
      title="Confirm all papers are in" onClose={onClose} testId="confirm-papers" wide
      footer={(
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Not yet</Button>
          <Button variant={hasGaps ? 'warning' : 'primary'} onClick={onConfirm} loading={saving}
                  data-testid="confirm-papers-yes">
            {hasGaps ? 'Confirm anyway' : 'Yes, all papers are in'}
          </Button>
        </>
      )}
    >
      {hasGaps ? (
        <>
          <p className="text-base text-slate-800 mb-3">
            The load manifest and the SIVs do not all agree yet:
          </p>
          <ul className="space-y-2 mb-4" data-testid="confirm-papers-gaps">
            {gaps.map((g) => (
              <li key={g} className="flex gap-2 text-base text-amber-900">
                <NavIcon name="warning" className="w-5 h-5 shrink-0 mt-0.5" />
                <span className="min-w-0 break-words">{g}</span>
              </li>
            ))}
          </ul>
          <p className="text-base text-slate-800">
            Confirm anyway if this is how the truck really came. These differences will be kept in the
            truckload's history.
          </p>
        </>
      ) : (
        <p className="text-base text-slate-800">
          The load manifest and the SIVs agree. Confirm that every paper of this truckload is entered?
        </p>
      )}
    </Dialog>
  );
}
