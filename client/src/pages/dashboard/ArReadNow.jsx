import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useArDaily, refreshArDaily, readArNow } from '../../offline/arDaily.js';
import { readNowBar, READ_NOW } from '../../utils/arReadNow';
import { WEBSITE_NO_ANSWER_MESSAGE, WEBSITE_NO_CONNECTION_READ_MESSAGE } from '../../config/website';

// "Read now" on the website's AR tab (ADR 0027 #10): the server signs in to the AR with
// the login kept for the daily reading and reads on the spot. One line and one button:
// when the AR was last read, "Reading…" while a reading runs (this one, the day's own or
// anyone else's), or why the last one failed; with no login to read with, the way to
// Settings instead of the button. Only the website draws it (ArPanel.jsx): the tablet has
// its own AR screen.

const POLL_MS = 2000;

const ACTION = `shrink-0 inline-flex items-center justify-center min-h-[48px] px-5 rounded-lg text-base font-semibold
                focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-1`;

/**
 * @param {object}   p
 * @param {string|null} p.readAt  when the reading the tab shows was made
 * @param {Function} [p.onRead]   called when a reading has ended, to load the tab again
 */
export default function ArReadNow({ readAt = null, onRead, pollMs = POLL_MS }) {
  const { status } = useArDaily();
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState(null);
  const running = Boolean(status?.latest?.running);

  // While the server reads, ask again every few seconds until it is done.
  useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(refreshArDaily, pollMs);
    return () => clearInterval(timer);
  }, [running, pollMs]);

  // A reading has ended (whoever started it): the tab loads what it read. One that has
  // started makes an earlier request's own failure old news.
  const wasRunning = useRef(false);
  useEffect(() => {
    if (running) setProblem(null);
    if (wasRunning.current && !running) onRead?.();
    wasRunning.current = running;
  }, [running, onRead]);

  const read = async () => {
    if (asking || running) return;
    setAsking(true);
    setProblem(null);
    try {
      await readArNow();
    } catch (err) {
      // A refusal that came with the status is said by the status itself.
      if (!err?.data?.status) {
        setProblem(err?.status ? (err.message || 'The AR was not read.')
          : err?.timedOut ? WEBSITE_NO_ANSWER_MESSAGE : WEBSITE_NO_CONNECTION_READ_MESSAGE);
      }
    } finally {
      setAsking(false);
    }
  };

  const bar = readNowBar(status, { readAt, asking, problem });
  return (
    <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-1" data-testid="dashboard-ar-read-bar">
      <p role="status" data-testid="dashboard-ar-read-line"
         className={`py-2 text-base ${bar.tone === 'error' ? 'font-semibold text-red-800' : 'text-slate-600'}`}>
        {bar.text}
      </p>
      {bar.action === 'read' && (
        <button type="button" onClick={read} disabled={bar.busy} data-testid="dashboard-ar-read-now-web"
                className={`${ACTION} bg-blue-700 text-white hover:bg-blue-800 disabled:opacity-50`}>
          {READ_NOW}
        </button>
      )}
      {bar.action === 'settings' && (
        <Link to="/settings" data-testid="dashboard-ar-read-settings"
              className={`${ACTION} border border-slate-300 bg-white text-slate-800 hover:bg-slate-100`}>
          Settings
        </Link>
      )}
    </div>
  );
}
