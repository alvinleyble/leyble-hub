// The website's "Read now" on the Dashboard's AR tab (ADR 0027 #10): what the bar shows,
// worked out from the server's answer about its own readings (GET /partnerkonnect/daily,
// offline/arDaily.js) and the tab's reading. Pure, and the wording standard for the bar:
// one fixed short line per case, never reworded.
import { momentWords } from '../offline/arDaily.js';

/** Why a reading failed, by its result. A refused login is said by `stopped` instead. */
export const NOT_READ = {
  no_connection: 'Not read: the AR did not answer.',
  page: "Not read: the AR's page was not as expected.",
  unclear: "Not read: the AR's page was not as expected.",
  did_not_run: 'Not read: the reading did not run.',
  not_saved: 'Not read: the reading could not be saved.',
};

/** Why nothing will be read until the login is typed again, by the server's stop reason. */
export const STOPPED = {
  refused: 'The AR refused the login. Type it again in Settings.',
  other: 'AR readings have stopped. Type the AR login again in Settings.',
};

export const NO_LOGIN = 'No AR login saved.';
export const NOT_AVAILABLE = 'AR reading is off on this server.';
export const READING = 'Reading…';
export const READ_NOW = 'Read now';

/** "Read Thu, Dec 17, 4:37 PM" */
export const readAtWords = (at) => { const w = momentWords(at); return w ? `Read ${w}` : ''; };

/**
 * The bar.
 * @param {object|null} status   GET /partnerkonnect/daily's answer, or null before it is known
 * @param {object}  [o]
 * @param {string|null} [o.readAt]   when the reading the tab shows was made
 * @param {boolean} [o.asking]       the request to start a reading is on its way
 * @param {string|null} [o.problem]  why that request got no answer, in its own words
 * @returns {{ action: 'read'|'settings'|null, busy: boolean, tone: 'plain'|'error', text: string }}
 */
export function readNowBar(status, { readAt = null, asking = false, problem = null } = {}) {
  const lastRead = readAtWords(readAt);
  if (!status) return { action: null, busy: false, tone: 'plain', text: lastRead };
  if (!status.available) return { action: null, busy: false, tone: 'plain', text: NOT_AVAILABLE };
  if (asking || status.latest?.running) return { action: 'read', busy: true, tone: 'plain', text: READING };
  if (status.stopped) {
    return { action: 'settings', busy: false, tone: 'error', text: STOPPED[status.stopped] || STOPPED.other };
  }
  if (!status.login) return { action: 'settings', busy: false, tone: 'error', text: NO_LOGIN };
  if (problem) return { action: 'read', busy: false, tone: 'error', text: problem };
  // The latest attempt failed, and nothing has read the AR since.
  const latest = status.latest;
  if (latest?.result && latest.result !== 'read') {
    const since = Date.parse(latest.finished_at);
    const read = Date.parse(readAt);
    if (Number.isNaN(read) || Number.isNaN(since) || since > read) {
      return { action: 'read', busy: false, tone: 'error', text: NOT_READ[latest.result] || NOT_READ.page };
    }
  }
  return { action: 'read', busy: false, tone: 'plain', text: lastRead };
}
