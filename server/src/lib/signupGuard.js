const crypto = require('crypto');

// How sign-up is protected (ADR 0024): one store code, held as the server setting
// SIGNUP_CODE, checked before anything else about the request. No setting, or an empty
// one, and sign-up is off. Five wrong codes from one address inside 15 minutes refuse
// that address for 15 minutes.
//
// The code's value is a secret: it never goes into the app, a log line or a response.
// Nothing here prints it, and nothing here says whether an email already has an account
// — that question is only asked after the code was right.

const WINDOW_MS = 15 * 60 * 1000;
const LOCK_MS = 15 * 60 * 1000;
const MAX_WRONG = 5;

const SIGNUP_OFF = 'Sign-up is switched off.';
const WRONG_CODE = 'That store code is not right.';
const LOCKED_OUT = 'Too many wrong store codes. Wait 15 minutes, then try again.';

function configuredCode() {
  const value = process.env.SIGNUP_CODE;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

// Constant time: both sides are hashed to the same length first, so neither the length
// of the real code nor how many leading characters a guess got right shows in the
// response time.
function codeMatches(given, expected) {
  const a = crypto.createHash('sha256').update(typeof given === 'string' ? given : '').digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

// The caller's address, as this server can actually see it.
//
// Both hosts put a proxy in front of the app, so the socket's address is the proxy's —
// the same for every caller, which would make one person's wrong guesses lock the whole
// store out. Both hosts ADD the address they were connected from to the END of
// X-Forwarded-For and keep whatever the caller sent before it (Northflank documents
// this for its ingress; for Render it is what a user's 2024 test on Render's own feedback
// board reported, and Render does not document it). So the LAST entry is the one a
// caller cannot forge, and the first entries are whatever the caller chose to write.
// Express's `trust proxy = true` reads the first entry, which is why it is not used.
//
// Every tablet in the store shares the shop's one internet address, so in practice the
// lock-out is per shop, not per tablet; that is accepted (ADR 0024).
function callerAddress(req) {
  const header = req.headers['x-forwarded-for'];
  if (header) {
    const parts = String(header).split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  return req.socket?.remoteAddress || 'unknown';
}

// address → { wrong: [timestamps], lockedUntil }
// Kept in memory: one server process, and a restart forgetting a lock-out costs nothing
// the 15 minutes would not have given back anyway.
const attempts = new Map();

function prune(now) {
  for (const [address, entry] of attempts) {
    entry.wrong = entry.wrong.filter((t) => now - t < WINDOW_MS);
    if (!entry.wrong.length && !(entry.lockedUntil > now)) attempts.delete(address);
  }
}

function isLockedOut(address, now = Date.now()) {
  prune(now);
  const entry = attempts.get(address);
  return Boolean(entry && entry.lockedUntil > now);
}

// Records one wrong code. Answers true when this one starts a lock-out.
function recordWrongCode(address, now = Date.now()) {
  prune(now);
  const entry = attempts.get(address) || { wrong: [], lockedUntil: 0 };
  entry.wrong.push(now);
  let locked = false;
  if (entry.wrong.length >= MAX_WRONG) {
    entry.lockedUntil = now + LOCK_MS;
    entry.wrong = [];
    locked = true;
  }
  attempts.set(address, entry);
  return locked;
}

function clearWrongCodes(address) {
  attempts.delete(address);
}

function __resetSignupGuard() {
  attempts.clear();
}

module.exports = {
  SIGNUP_OFF,
  WRONG_CODE,
  LOCKED_OUT,
  MAX_WRONG,
  configuredCode,
  codeMatches,
  callerAddress,
  isLockedOut,
  recordWrongCode,
  clearWrongCodes,
  __resetSignupGuard,
};
