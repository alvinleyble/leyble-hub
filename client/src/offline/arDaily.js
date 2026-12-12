import { useEffect, useSyncExternalStore } from 'react';
import { api } from '../api/client.js';
import { loadWithCache, AR_DAILY_CACHE } from './backOfficeCache.js';
import { useShowEverything } from '../config/showEverything.js';

// The daily reading (ADR 0021): the server's own reading of the AR each weekday. This
// module holds the server's last answer about it — on or off, whether a login is saved
// and when, whether it has stopped itself, the latest attempt and the latest failed
// day — for Settings' row and the
// Needs Attention details. It reaches every device like any other server fact (GET
// /partnerkonnect/daily), and offline the copy held on this device is shown.
//
// The login itself goes to the server once, straight from Settings (saveArLogin), and
// nowhere else: never the outbox, never native storage, never the sync. Nothing the
// server answers carries it.

const REFRESH_MS = 5 * 60 * 1000;

// What an older server answers: it has no daily reading.
export const NOT_OFFERED = Object.freeze({
  available: false, reason: 'not_offered', login: null, stopped: null, latest: null, failure: null,
});

const listeners = new Set();
let state = { status: null, fromCache: false, loaded: false };
let inFlight = null;

function publish(next) {
  state = next;
  for (const l of listeners) l();
}

async function fetchStatus() {
  try {
    return await api.get('/partnerkonnect/daily');
  } catch (err) {
    if (err?.status === 404) return NOT_OFFERED;
    throw err;
  }
}

/** Ask the server again; offline, the held copy. Never throws. */
export function refreshArDaily() {
  if (!inFlight) {
    inFlight = loadWithCache(AR_DAILY_CACHE, fetchStatus)
      .then(({ data, fromCache }) => publish({ status: data || null, fromCache, loaded: true }))
      .catch(() => publish({ ...state, loaded: true }))
      .finally(() => { inFlight = null; });
  }
  return inFlight;
}

/** Put an answer the server just gave in place (a save or a removal answers with the status). */
export function setArDailyStatus(status) {
  publish({ status, fromCache: false, loaded: true });
}

/**
 * Send the typed login to the server, once. The caller has already dropped the typed
 * values from its own state; nothing here keeps them.
 */
export async function saveArLogin(user, password) {
  const status = await api.put('/partnerkonnect/daily/login', { user, password });
  setArDailyStatus(status);
  return status;
}

export async function removeArLogin() {
  const status = await api.del('/partnerkonnect/daily/login');
  setArDailyStatus(status);
  return status;
}

const subscribe = (l) => { listeners.add(l); return () => listeners.delete(l); };
const getSnapshot = () => state;

/**
 * `{ status, fromCache, loaded }`, kept fresh while a screen uses it: on mount, every few
 * minutes, and when the line comes back. `enabled: false` reads nothing.
 */
export function useArDaily({ enabled = true } = {}) {
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  useEffect(() => {
    if (!enabled) return undefined;
    refreshArDaily();
    const timer = setInterval(refreshArDaily, REFRESH_MS);
    const onOnline = () => refreshArDaily();
    window.addEventListener('online', onOnline);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', onOnline);
    };
  }, [enabled]);
  return snapshot;
}

/**
 * What needs attention in a server answer, or null: the latest failed day, and the
 * server's own stop reason when the daily reading has stopped itself until the AR login
 * is typed again. A stopped reading needs attention even with no failed day on record.
 */
export function arDailyAttention(status) {
  if (!status?.failure && !status?.stopped) return null;
  return { day: status.failure?.day || null, kind: status.failure?.kind || null, stopped: status.stopped || null };
}

/**
 * What needs attention for the Needs Attention details and the status light, or null.
 * Hidden — and nothing asked of the server — while Settings' "Show everything" is off,
 * like the rest of Incoming Supplies.
 */
export function useArDailyFailure() {
  const { showEverything } = useShowEverything();
  const { status } = useArDaily({ enabled: showEverything });
  return showEverything ? arDailyAttention(status) : null;
}

// ── Words ────────────────────────────────────────────────────────────────────

const DAY_WORDS = { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'Asia/Manila' };

/** 'Mon, Dec 14' for a Manila day 'YYYY-MM-DD'. */
export function dayWords(day) {
  const t = Date.parse(`${day}T12:00:00+08:00`);
  return Number.isNaN(t) ? String(day || '') : new Date(t).toLocaleDateString('en-US', DAY_WORDS);
}

/** 'Mon, Dec 14, 4:37 PM' for a moment. */
export function momentWords(at) {
  const t = Date.parse(at);
  if (Number.isNaN(t)) return '';
  return new Date(t).toLocaleString('en-US', { ...DAY_WORDS, hour: 'numeric', minute: '2-digit' });
}

/** What went wrong, by kind, in a few words. */
export const FAILURE_WORDS = {
  no_connection: 'no connection to the AR',
  refused: 'the AR refused the password',
  page: "the AR's page was not as expected",
  did_not_run: 'the daily reading did not run',
  login_unreadable: 'the saved AR login could not be read',
};

/** Why the daily reading stopped itself, by the server's stop reason, in a few words. */
export const STOPPED_WORDS = {
  refused: 'the AR refused the password',
  unclear: 'the AR gave no clear answer to the sign-in',
  no_answer: 'the AR did not answer the sign-in',
  unreadable: 'the saved AR login can no longer be read',
};

/** The one line the Needs Attention details show, for arDailyAttention's answer. */
export function failureLine(attention) {
  if (!attention) return '';
  const what = attention.stopped
    ? `the daily reading has stopped (${STOPPED_WORDS[attention.stopped] || STOPPED_WORDS.unclear}). Type the AR login again in Settings, AR daily reading`
    : FAILURE_WORDS[attention.kind] || FAILURE_WORDS.page;
  return attention.day ? `${dayWords(attention.day)}: ${what}` : `${what[0].toUpperCase()}${what.slice(1)}`;
}

// Test seam.
export function __resetArDailyForTest() {
  inFlight = null;
  publish({ status: null, fromCache: false, loaded: false });
}
