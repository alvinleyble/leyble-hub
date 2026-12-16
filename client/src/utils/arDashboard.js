// Pure helpers for the Dashboard's AR tab. The server works out every figure and every
// date (server/src/lib/arDashboard.js, lib/bankDays.js); these only word and page them.
import { formatDay } from './salesDashboard';

const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000;

/** Today's Manila calendar day, 'YYYY-MM-DD'. */
export function manilaToday(now = new Date()) {
  return new Date(now.getTime() + MANILA_OFFSET_MS).toISOString().slice(0, 10);
}

/** A payload GET /dashboard/ar answers. Anything else (an older server) draws no tab. */
export function isArPayload(p) {
  return Boolean(p) && typeof p === 'object' && typeof p.today === 'string' && Array.isArray(p.weeks);
}

/**
 * The tab as the screen may show it today. A copy worked out on an earlier day (the held
 * copy the Dashboard paints first, or the only one offline) keeps its amounts but loses
 * every word that depends on the day: the week's deadline, past due, the badge, "old".
 */
export function arForToday(ar, today = manilaToday()) {
  if (!isArPayload(ar)) return null;
  if (ar.today === today) return { ...ar, stale: false };
  return {
    ...ar,
    stale: true,
    week: null,
    next_week: null,
    past_due: null,
    badge: null,
    reading: ar.reading ? { ...ar.reading, old: false } : null,
  };
}

/** "Mon, Dec 14" */
export const longDay = (ymd) => formatDay(ymd);
/** "Dec 14" */
export const shortDay = (ymd) => formatDay(ymd, { month: 'short', day: 'numeric' });

/** "AR as of Mon, Dec 14" */
export function arAsOf(reading) {
  return reading?.statement_as_of ? `AR as of ${longDay(reading.statement_as_of)}` : 'AR';
}

/** "Fri, Dec 25 · Christmas Day · banks closed", or several days on one line. */
export function closedLine(closed) {
  if (!closed?.length) return '';
  if (closed.length === 1) return `${longDay(closed[0].day)} · ${closed[0].name} · banks closed`;
  const days = closed.map((c) => longDay(c.day));
  return `Banks closed ${days.slice(0, -1).join(', ')} and ${days[days.length - 1]}`;
}

/** "N bill" / "N bills" */
export const billCount = (n) => `${n} ${n === 1 ? 'bill' : 'bills'}`;

const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** "Dec 7 – 13", "Dec 28 – Jan 3" */
export function weekLabel(monday) {
  const end = addDays(monday, 6);
  const same = monday.slice(5, 7) === end.slice(5, 7);
  return `${shortDay(monday)} – ${same ? Number(end.slice(8, 10)) : shortDay(end)}`;
}

export const WEEKS_PER_PAGE = 8;

/**
 * The weeks one page shows, oldest first: page 0 is the newest eight, page 1 the eight
 * before them. Always eight slots wide, so the chart keeps its scale of a week as it
 * fills.
 * @returns {{ weeks: object[], slots: number, pages: number, page: number }}
 */
export function weekPage(weeks, page = 0) {
  const list = Array.isArray(weeks) ? weeks : [];
  const pages = Math.max(1, Math.ceil(list.length / WEEKS_PER_PAGE));
  const p = Math.min(Math.max(0, page), pages - 1);
  const end = list.length - p * WEEKS_PER_PAGE;
  const start = Math.max(0, end - WEEKS_PER_PAGE);
  return { weeks: list.slice(start, end), slots: WEEKS_PER_PAGE, pages, page: p };
}
