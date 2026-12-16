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
};

// The truckload's own history (activity_logs, entity 'truckload').
export const HISTORY_ACTION = {
  created:            'Truckload started',
  edited:             'Day changed',
  siv_added:          'SIV added',
  siv_corrected:      'SIV corrected',
  siv_voided:         'SIV voided',
  siv_deleted:        'SIV deleted for good',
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
  // Migration 065: the one line left once a voided truckload is deleted for good.
  deleted:            'Deleted for good',
};
export const historyLabel = (action) => HISTORY_ACTION[action] || action;

// The SIV's own history (piece 1), with the one action this piece adds.
export const SIV_HISTORY_ACTION = { created: 'Entered', edited: 'Corrected', voided: 'Voided', moved: 'Moved', reported: 'Reported' };

/** "Load No 0051001" / "No Load No" — how a truckload is named: by the Load No its SIVs carry. */
export function truckloadNumber(t) {
  const load = (t?.sivs || []).find((s) => s.load_no)?.load_no;
  if (load) return `Load No ${load}`;
  // Waiting to sync: the Load No it was entered with. Voided: its stored number remains.
  if (t?.number_hint) return `Load No ${t.number_hint}`;
  return t?.number_key ? `Load No ${t.number_key}` : 'No Load No';
}

export const plural = (n, one, many = `${one}s`) => `${n} ${Number(n) === 1 ? one : many}`;

// The papers check's one line (utils/truckloadCheck.js manifestLine), in words: the
// truckload's load manifest(s) against its SIVs. Never a status and never a step.
export const MANIFEST_LINE = {
  label: 'Load manifest',
  allIn: { words: 'All papers in', tone: 'text-emerald-800' },
  gaps:  { tone: 'text-amber-900' },
};

/** "All papers in", or "900001 · 2 cases short, 900002 · 1 case short". */
export function manifestLineWords(line) {
  if (!line) return null;
  if (line.all_in) return MANIFEST_LINE.allIn.words;
  return [
    ...line.short.map((s) => `${s.article_no} · ${plural(s.cases, 'case')} short`),
    ...line.over.map((s) => `${s.article_no} · ${plural(s.cases, 'case')} over`),
  ].join(', ');
}
