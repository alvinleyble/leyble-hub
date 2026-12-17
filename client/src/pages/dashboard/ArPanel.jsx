import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { lineWords, notInHubWords, shownLines, showMore, statusLine } from '../../utils/arDashboard';
import { WEBSITE } from '../../config/website';
import ArReadNow from './ArReadNow.jsx';

// The Dashboard's AR tab: one list of what is off between the AR and the SIVs, worst
// first, matches left out. The server works out every line and its order
// (server/src/lib/arDashboard.js); the words are the wording standard in
// utils/arDashboard.js.
//
// A reading that cannot be trusted (not read lately, the daily reading failed, never
// read) says so first, in amber, with Read AR now, and takes the place of the match line:
// never an all-clear on an old reading.
//
// AR bills still open to pay with no SIV in Hub, today's and yesterday's included, are
// counted in one amber line at the top that points to To enter, where the papers wait.
//
// On the website the tab opens with its own bar instead (ArReadNow.jsx, ADR 0027 #10):
// when the AR was last read and Read now, which has the server read it on the spot.

const CARD = 'bg-white rounded-xl border border-slate-200 overflow-hidden';

/**
 * Incoming › Check AR, where the app signs in to the AR and reads its statement. Not on
 * the website: the live AR opens only in the Android app (ADR 0027 #8).
 */
export function ReadArNow({ className = '', website = WEBSITE }) {
  if (website) return null;
  return (
    <Link to="/incoming" state={{ openAr: true }} data-testid="dashboard-ar-read-now"
          className={`inline-flex items-center min-h-[48px] text-base font-semibold text-blue-700 underline
                      underline-offset-2 rounded-lg focus-visible:outline-none focus-visible:ring-2
                      focus-visible:ring-blue-600 ${className}`}>
      Read AR now
    </Link>
  );
}

function Untrusted({ text }) {
  return (
    <div className="mb-3 rounded-xl border border-amber-300 bg-amber-50 px-4 md:px-5 py-2 flex flex-wrap items-center
                    justify-between gap-x-4" data-testid="dashboard-ar-untrusted">
      <p className="py-2 text-base font-semibold text-amber-900">{text}</p>
      <ReadArNow />
    </div>
  );
}

/** "3 AR bills not in Hub yet", in amber ("look at this"), with To enter beside it. */
function NotInHub({ text }) {
  return (
    <div className="mb-3 rounded-xl border border-amber-300 bg-amber-50 px-4 md:px-5 py-2 flex items-center
                    justify-between gap-3" data-testid="dashboard-ar-not-in-hub">
      <p className="min-w-0 py-2 text-base font-semibold text-amber-900">{text}</p>
      <Link to="/incoming/to-enter" data-testid="dashboard-ar-to-enter"
            className="shrink-0 inline-flex items-center min-h-[48px] text-base font-semibold text-blue-700 underline
                       underline-offset-2 rounded-lg focus-visible:outline-none focus-visible:ring-2
                       focus-visible:ring-blue-600">
        To enter
      </Link>
    </div>
  );
}

function Lines({ lines }) {
  const [open, setOpen] = useState(false);
  const { shown, more } = shownLines(lines, open);
  return (
    <section className={CARD}>
      <ul className="divide-y divide-slate-200" data-testid="dashboard-ar-lines">
        {shown.map((l, i) => {
          const w = lineWords(l);
          return (
            <li key={`${l.kind}-${l.delivery_no || l.label}-${i}`} data-testid="dashboard-ar-line" data-kind={l.kind}
                className="min-h-[48px] flex items-center justify-between gap-3 px-4 md:px-5 py-3">
              <span className="min-w-0">
                <span className="block text-base font-semibold text-slate-900">{w.text}</span>
                {w.sub && <span className="block text-sm text-slate-600 tabular-nums">{w.sub}</span>}
              </span>
              <span className="shrink-0 text-base font-bold text-slate-900 tabular-nums whitespace-nowrap">{w.figure}</span>
            </li>
          );
        })}
        {more > 0 && (
          <li>
            <button type="button" onClick={() => setOpen(true)} data-testid="dashboard-ar-show-more"
                    className="w-full min-h-[48px] px-4 md:px-5 py-3 text-left text-base font-semibold text-blue-700
                               hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset
                               focus-visible:ring-blue-600">
              {showMore(more)}
            </button>
          </li>
        )}
      </ul>
    </section>
  );
}

/**
 * @param {object|null} ar  arForNow(GET /dashboard/ar), or null when none could be had
 * @param {string} [error]  the website only: the line the AR's read left when it failed
 * @param {Function} [onRead]  the website only: a reading has ended, load the tab again
 */
export default function ArPanel({ ar, error = '', onRead, website = WEBSITE }) {
  if (!ar) {
    return (
      <section className={CARD} data-testid="dashboard-ar-unavailable">
        <p className="px-5 py-10 text-center text-slate-600 text-base">
          {website && error ? error : 'The AR check shows when online.'}
        </p>
      </section>
    );
  }
  const status = statusLine(ar);
  const lines = ar.lines || [];
  const notInHub = notInHubWords(ar);
  return (
    <div className="max-w-3xl" data-testid="dashboard-ar">
      {website && <ArReadNow readAt={ar.reading?.read_at || null} onRead={onRead} />}
      {status.tone === 'warn' && <Untrusted text={status.text} />}
      {notInHub && <NotInHub text={notInHub} />}
      {lines.length > 0 && <Lines lines={lines} />}
      {status.tone === 'ok' && (
        <p className="mt-3 text-base text-slate-600" data-testid="dashboard-ar-matches">{status.text}</p>
      )}
      {status.tone === 'clear' && (
        <div className={`${CARD} px-4 md:px-5 py-4 flex items-center gap-3`} data-testid="dashboard-ar-clear">
          <span aria-hidden="true" className="text-2xl font-bold text-green-700">✓</span>
          <p className="text-lg font-semibold text-slate-900">{status.text}</p>
        </div>
      )}
    </div>
  );
}
