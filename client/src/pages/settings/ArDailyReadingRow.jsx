import React, { useEffect, useState } from 'react';
import NavIcon from '../../components/layout/NavIcon';
import { useToast } from '../../components/ui/Toast';
import { checkIsOnline } from '../../offline/status.js';
import {
  useArDaily, refreshArDaily, saveArLogin, removeArLogin, failureLine, momentWords,
} from '../../offline/arDaily.js';

// "AR daily reading" (ADR 0021): the AR login the SERVER keeps, for its own reading each
// weekday. Its own row, apart from "Forget the saved AR login" (the one-tap login kept on
// this phone), which it never touches.
//
// The login is typed here once and sent straight to the server: never queued, never kept
// on the device, and dropped from this screen the moment it is sent. The server never
// sends it back; this row shows only that one is saved, when and by whom.

const POLL_MS = 2000;

const FIELD = `mt-1 block w-full min-h-[48px] rounded-lg border border-slate-300 bg-white px-3 text-base text-slate-900
               focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:bg-slate-100`;
const BUTTON = `inline-flex min-h-[48px] items-center justify-center rounded-lg px-4 text-base font-semibold
                focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50`;

function stateWords({ status, loaded, saving }) {
  if (saving) return 'Saving…';
  if (!status) return loaded ? 'Needs a connection' : 'Checking…';
  if (!status.available) return status.reason === 'not_offered' ? 'Not available on this server' : 'Off on this server';
  if (status.latest?.running) return 'Reading the AR…';
  if (status.login) return `Login saved ${momentWords(status.login.saved_at)}${status.login.saved_by_name ? ` by ${status.login.saved_by_name}` : ''}`;
  if (status.stopped === 'refused') return "The AR refused this login. Check it on the AR's own page, then type it again.";
  if (status.stopped === 'unreadable') return 'Type the AR login again.';
  return 'No login saved';
}

function LoginForm({ onSend, onCancel, sending }) {
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const online = checkIsOnline();

  const submit = (e) => {
    e.preventDefault();
    if (!user.trim() || !password) return;
    const typedUser = user;
    const typedPassword = password;
    // Gone from the screen before it is sent.
    setUser('');
    setPassword('');
    onSend(typedUser, typedPassword);
  };

  return (
    <form onSubmit={submit} className="mt-3 flex flex-col gap-3" autoComplete="off" data-testid="settings-ar-daily-form">
      <label className="block text-base font-semibold text-slate-800">
        User ID
        <input
          type="text"
          value={user}
          onChange={(e) => setUser(e.target.value)}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={100}
          disabled={sending}
          className={FIELD}
          data-testid="settings-ar-daily-user"
        />
      </label>
      <label className="block text-base font-semibold text-slate-800">
        Password
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="new-password"
          maxLength={200}
          disabled={sending}
          className={FIELD}
          data-testid="settings-ar-daily-password"
        />
      </label>
      {!online && (
        <p className="text-base font-semibold text-amber-900" data-testid="settings-ar-daily-offline">Needs a connection</p>
      )}
      <div className="flex flex-wrap gap-3">
        <button
          type="submit"
          disabled={sending || !online || !user.trim() || !password}
          className={`${BUTTON} bg-blue-700 text-white hover:bg-blue-800`}
          data-testid="settings-ar-daily-save"
        >
          Save and read now
        </button>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            disabled={sending}
            className={`${BUTTON} border border-slate-300 bg-white text-slate-800 hover:bg-slate-100`}
            data-testid="settings-ar-daily-cancel"
          >
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

export default function ArDailyReadingRow({ pollMs = POLL_MS }) {
  const { addToast } = useToast();
  const { status, loaded } = useArDaily();
  const [saving, setSaving] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const running = Boolean(status?.latest?.running);

  // While the server reads, ask again every few seconds until it is done.
  useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(refreshArDaily, pollMs);
    return () => clearInterval(timer);
  }, [running, pollMs]);

  const send = async (user, password) => {
    setSaving(true);
    try {
      await saveArLogin(user, password);
      setReplacing(false);
    } catch (err) {
      addToast(err?.status ? (err.message || 'The AR login was not saved.') : 'The AR login was not saved: no connection.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    try {
      await removeArLogin();
      setReplacing(false);
      addToast('The AR login was removed from the server.', 'success');
    } catch {
      addToast('The AR login was not removed: no connection.', 'error');
    }
  };

  const available = Boolean(status?.available);
  const showForm = available && !running && !saving && (!status.login || replacing);
  const latest = status?.latest;
  const stoppedUnclear = status?.login && (status.stopped === 'unclear' || status.stopped === 'no_answer');
  const lastLine = !available || running ? null
    : stoppedUnclear ? 'Stopped: the AR gave no clear answer to the sign-in. Type the login again.'
      : status.failure && status.login ? failureLine(status.failure)
        : latest?.result === 'read' && latest.read_at ? `Read ${momentWords(latest.read_at)}`
          : null;

  return (
    <section
      className="mt-4 max-w-3xl rounded-xl border border-slate-200 bg-white px-5 py-3 shadow-sm md:mt-6"
      aria-labelledby="ar-daily-title"
      data-testid="settings-ar-daily"
    >
      <div className="flex min-h-[48px] items-center gap-4">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-blue-50 text-blue-700">
          <NavIcon name="clock" className="h-6 w-6" />
        </span>
        <span className="min-w-0 flex-1">
          <span id="ar-daily-title" className="block text-lg font-semibold text-slate-900">AR daily reading</span>
          <span className="block break-words text-base text-slate-600" data-testid="settings-ar-daily-state">
            {stateWords({ status, loaded, saving })}
          </span>
          {lastLine && (
            <span className="block break-words text-base text-slate-800" data-testid="settings-ar-daily-latest">{lastLine}</span>
          )}
        </span>
      </div>
      {available && status.login && !replacing && !running && !saving && (
        <div className="mt-3 flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => setReplacing(true)}
            className={`${BUTTON} border border-slate-300 bg-white text-slate-800 hover:bg-slate-100`}
            data-testid="settings-ar-daily-replace"
          >
            Replace
          </button>
          <button
            type="button"
            onClick={remove}
            className={`${BUTTON} border border-red-300 bg-white text-red-800 hover:bg-red-50`}
            data-testid="settings-ar-daily-remove"
          >
            Remove
          </button>
        </div>
      )}
      {showForm && (
        <LoginForm onSend={send} sending={saving} onCancel={status.login ? () => setReplacing(false) : null} />
      )}
    </section>
  );
}
