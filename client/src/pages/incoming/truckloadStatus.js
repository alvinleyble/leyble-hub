// A truckload's status, its marks and its history, in words — the ONE place they live.
//
// The three status words are firstmate's proposal and may change at review: change them
// here and every screen follows. The server stores only the codes ('incomplete',
// 'complete', 'voided', migration 054) and the history's action codes, never these words.

export const TRUCKLOAD_STATUS = {
  incomplete: { label: 'Papers incomplete', tone: 'bg-amber-100 text-amber-900 border-amber-400' },
  complete:   { label: 'Complete',          tone: 'bg-green-100 text-green-800 border-green-300' },
  voided:     { label: 'Voided',            tone: 'bg-slate-100 text-slate-700 border-slate-400' },
};

export const statusLabel = (code) => TRUCKLOAD_STATUS[code]?.label ?? TRUCKLOAD_STATUS.incomplete.label;
export const statusTone = (code) => TRUCKLOAD_STATUS[code]?.tone ?? TRUCKLOAD_STATUS.incomplete.tone;

// Marks sit beside the status; they are not statuses of their own.
export const MARKS = {
  totalDiffers: { label: 'Total differs',   tone: 'bg-amber-50 text-amber-900 border-amber-400' },
  waiting:      { label: 'Waiting to sync', tone: 'bg-amber-50 text-amber-900 border-amber-400' },
  loadNoDiffers: { label: 'Load No differs', tone: 'bg-amber-50 text-amber-900 border-amber-400' },
};

// The truckload's own history (activity_logs, entity 'truckload').
export const HISTORY_ACTION = {
  created:            'Truckload started',
  edited:             'Day changed',
  siv_added:          'SIV added',
  siv_corrected:      'SIV corrected',
  siv_voided:         'SIV voided',
  siv_moved_in:       'SIV moved here',
  siv_moved_out:      'SIV moved away',
  manifest_added:     'Load manifest added',
  manifest_edited:    'Load manifest corrected',
  manifest_removed:   'Load manifest removed',
  manifest_moved_in:  'Load manifest moved here',
  manifest_moved_out: 'Load manifest moved away',
  confirmed:          `Confirmed: ${TRUCKLOAD_STATUS.complete.label}`,
  reopened:           `Reopened: ${TRUCKLOAD_STATUS.incomplete.label}`,
  papers_changed:     `Back to ${TRUCKLOAD_STATUS.incomplete.label}`,
  voided:             TRUCKLOAD_STATUS.voided.label,
};
export const historyLabel = (action) => HISTORY_ACTION[action] || action;

// The SIV's own history (piece 1), with the one action this piece adds.
export const SIV_HISTORY_ACTION = { created: 'Entered', edited: 'Corrected', voided: 'Voided', moved: 'Moved' };

/** "Shipment 51001" / "Load No 0051001" / "No number yet" — how a truckload is named. */
export function truckloadNumber(t) {
  if (t?.shipment_no) return `Shipment ${t.shipment_no}`;
  const load = (t?.sivs || []).find((s) => s.load_no)?.load_no;
  if (load) return `Load No ${load}`;
  // A voided truckload has no live SIV left to read it from; its stored number remains.
  return t?.number_key ? `Load No ${t.number_key}` : 'No number yet';
}

export const plural = (n, one, many = `${one}s`) => `${n} ${Number(n) === 1 ? one : many}`;
