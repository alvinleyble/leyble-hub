// The Dashboard's AR tab: its words. The server works out every line, its order and
// whether the reading can be trusted (server/src/lib/arDashboard.js); this file is the
// wording standard, a closed set — one fixed phrase per kind, never reworded per case.
//
// A line:   <day> · <what is off>[ · <reason>]          <figure>
//           Delivery No. <no>
//
// The day is the truck day for an SIV, the AR's Doc. Date for a line with no SIV.
import { formatDay } from './salesDashboard';
import { PHP } from './money';

const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000;

/** Today's Manila calendar day, 'YYYY-MM-DD'. */
export function manilaToday(now = new Date()) {
  return new Date(now.getTime() + MANILA_OFFSET_MS).toISOString().slice(0, 10);
}

/** What is off, one phrase per kind, in the order the list shows them. */
export const PHRASE = {
  more: 'AR asks more',
  not_in_ar: 'Not in AR',
  charge: 'Extra charge',
  not_in_hub: 'Not in Hub',
  less: 'AR asks less',
  due: 'Due date differs',
};

/** The credit the AR has not taken off: only on "AR asks more", only when it fits to the centavo. */
export const REASON = {
  empties: 'empties not taken off',
  bo: 'BO not taken off',
  cancelled: 'Cancelled not taken off',
  deposits: 'deposits not taken off',
  returns: 'returns not taken off',
};

/** Lines shown before "Show N more". */
export const SHOW = 6;

/** "Mon, Dec 14" */
export const longDay = (ymd) => formatDay(ymd);
/** "Dec 14" */
export const shortDay = (ymd) => formatDay(ymd, { month: 'short', day: 'numeric' });

// The server answers in whole centavos (the AR check's unit); the screen shows pesos.
const P = (centavos) => PHP(centavos / 100);

/**
 * One line's words.
 * @returns {{ text: string, sub: string, figure: string }}
 */
export function lineWords(line) {
  let text = `${shortDay(line.day)} · ${PHRASE[line.kind]}`;
  if (line.kind === 'charge') text += `: ${line.label}`;
  if (line.kind === 'more' && REASON[line.reason]) text += ` · ${REASON[line.reason]}`;
  const figure = line.kind === 'due'
    ? `AR ${shortDay(line.ar_due)} · SIV ${shortDay(line.siv_due)}`
    : P(line.amount);
  return { text, sub: line.delivery_no ? `Delivery No. ${line.delivery_no}` : '', figure };
}

/** The lines on screen: the first SHOW, or all of them once opened. */
export function shownLines(lines, open = false) {
  const list = Array.isArray(lines) ? lines : [];
  return { shown: open ? list : list.slice(0, SHOW), more: open ? 0 : Math.max(0, list.length - SHOW) };
}

/** "Show 3 more" */
export const showMore = (n) => `Show ${n} more`;

/** "N to check", on the tab button. */
export const badgeWords = (n) => `${n} to check`;

/**
 * The line at the top of the tab: AR bills still open to pay with no SIV in Hub, any day
 * (GET /dashboard/ar's `not_in_hub`). Null when there are none, or on an older answer
 * without the count.
 */
export function notInHubWords(ar) {
  const n = ar?.not_in_hub;
  if (!Number.isInteger(n) || n < 1) return null;
  return `${n} AR ${n === 1 ? 'bill' : 'bills'} not in Hub yet`;
}

const sivs = (n) => `${n} ${n === 1 ? 'SIV matches' : 'SIVs match'}`;

/**
 * The status sentence: what was checked, or why the check cannot be trusted.
 * @returns {{ tone: 'ok'|'clear'|'warn', text: string }|null}
 */
export function statusLine(ar) {
  const r = ar?.reading;
  if (!r) return { tone: 'warn', text: 'No reading of the AR yet' };
  if (r.state === 'failed') return { tone: 'warn', text: `AR reading failed on ${longDay(r.failed_on)} · last read ${longDay(r.read_day)}` };
  if (r.state !== 'ok') return { tone: 'warn', text: `AR not read since ${longDay(r.read_day)}` };
  const asOf = `AR as of ${longDay(r.statement_as_of)}`;
  if (!ar.lines?.length) {
    const n = ar.matches;
    const text = n > 1 ? `All ${n} SIVs match` : n === 1 ? '1 SIV matches' : 'No SIVs checked yet';
    return { tone: n ? 'clear' : 'ok', text: `${text} · ${asOf}` };
  }
  return { tone: 'ok', text: `${sivs(ar.matches)} · ${asOf}` };
}

/** A payload GET /dashboard/ar answers. Anything else (an older server or copy) draws no tab. */
export function isArPayload(p) {
  return Boolean(p) && typeof p === 'object' && typeof p.today === 'string' && Array.isArray(p.lines);
}

/**
 * The tab as the screen may trust it now. A reading turns old at its `old_from` with no
 * new one, so a copy held on the device (painted first, or the only one offline) stops
 * being trusted on its own: it says so, and loses its badge.
 */
export function arForNow(ar, now = new Date()) {
  if (!isArPayload(ar)) return null;
  const r = ar.reading;
  if (r?.state === 'ok' && r.old_from && now.getTime() >= Date.parse(r.old_from)) {
    return { ...ar, reading: { ...r, state: 'old' }, badge: null };
  }
  return ar;
}
