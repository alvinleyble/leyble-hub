const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');
const { requireMinVersion } = require('../middleware/version');
const rules = require('../lib/accountRules');
const guard = require('../lib/signupGuard');

const router = express.Router();

// No JWT_EXPIRES_IN in production — the session never expires, since the app only ships as
// an APK on a couple of shared devices and re-entering credentials adds no real security
// benefit there. Set JWT_EXPIRES_IN explicitly (e.g. '1y') if a bounded session is wanted.
const COOKIE_OPTS = {
  httpOnly: true,
  sameSite: 'strict',
  secure: process.env.NODE_ENV === 'production',
  maxAge: 10 * 365 * 24 * 60 * 60 * 1000, // ~10 years, for the local-dev cookie path
};

// What the client is allowed to see of a session. The `sid` claim (ADR 0017 #8) stays
// inside the signed token and is never handed back as data: nothing on the device needs
// to read it, and AuthContext persists whatever this returns.
function publicIdentity({ id, email, full_name, role }) {
  return { id, email, full_name, role };
}

function signToken(identity, sessionId) {
  const signOpts = process.env.JWT_EXPIRES_IN ? { expiresIn: process.env.JWT_EXPIRES_IN } : {};
  const claims = sessionId ? { ...identity, sid: sessionId } : { ...identity };
  return jwt.sign(claims, process.env.JWT_SECRET, signOpts);
}

// Signs `user` in on this request: a fresh one-session-per-account `sid`, the token, the
// dev-tier cookie, and the response shape the device files into its remembered accounts.
// Login and sign-up both end here, so a new account is signed in EXACTLY as an existing
// one is — the device then registers it and it takes its receipt number the ordinary way
// (POST /stations/register, ADR 0017).
async function startSession(res, user, device_key) {
  // ADR 0017 #8 — one session per account. Signing in here ends this account's session
  // on every other device, because `requireAuth` refuses any token carrying an older
  // `sid`. It cannot reach a device that is offline: that device never hears it, keeps
  // selling under the receipt numbers it already holds, and is asked to sign in again
  // on reconnect. Receipt uniqueness never depends on this (ADR 0017 #2), and the
  // receipts it is holding are device state that survive being signed out (ADR 0015 §3).
  //
  // A device_key is optional and purely descriptive — it records WHERE the live session
  // is, so a person whose session was ended can be told something better than "signed
  // out". A client that does not send one (an old APK, or a first run that has not
  // registered yet) is not treated differently in any way.
  const deviceKey = typeof device_key === 'string' && device_key.trim()
    ? device_key.trim().slice(0, 64)
    : null;
  const sessionId = crypto.randomUUID();
  const replacedSession = Boolean(user.session_id)
    && (!deviceKey || !user.session_device || user.session_device !== deviceKey);

  await db.query(
    `UPDATE users SET session_id = $2, session_device = $3, session_started_at = NOW()
      WHERE id = $1`,
    [user.id, sessionId, deviceKey]
  );

  const identity = publicIdentity(user);
  const token = signToken(identity, sessionId);

  // Cookie for the web (dev) client; `token` in the body for the native
  // Android app, which stores it and sends it as an Authorization header. Since
  // ADR 0017 #7 the device also keeps that token against this account in its
  // remembered-accounts list, which is what makes switching back to it offline two
  // taps and no password.
  res.cookie('jwt', token, COOKIE_OPTS)
     .json({ ...identity, token, session_replaced: replacedSession });
}

// POST /api/v1/auth/login  { email, password, device_key? }
router.post('/login', requireMinVersion, async (req, res, next) => {
  try {
    const { email, password, device_key } = req.body;
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const { rows: [user] } = await db.query(
      'SELECT * FROM users WHERE email = $1 AND is_active = TRUE',
      [email.toLowerCase().trim()]
    );

    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    await startSession(res, user, device_key);
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/auth/signup  { full_name, email, password, store_code, device_key? }
//
// ADR 0024 — sign-up sits on the sign-in screen and is guarded by ONE store code the
// owner sets as the server setting SIGNUP_CODE. Unset or empty: sign-up is off. The code
// is checked before anything else about the request, so a wrong code never reveals
// whether an email already has an account, and a lock-out stops an address that keeps
// guessing. On success the person is signed in exactly as POST /login signs them in.
router.post('/signup', requireMinVersion, async (req, res, next) => {
  try {
    const expected = guard.configuredCode();
    if (!expected) return res.status(403).json({ error: guard.SIGNUP_OFF, code: 'signup_off' });

    const address = guard.callerAddress(req);
    if (guard.isLockedOut(address)) {
      return res.status(429).json({ error: guard.LOCKED_OUT, code: 'signup_locked' });
    }

    const body = req.body || {};
    if (!guard.codeMatches(body.store_code, expected)) {
      const nowLocked = guard.recordWrongCode(address);
      return nowLocked
        ? res.status(429).json({ error: guard.LOCKED_OUT, code: 'signup_locked' })
        : res.status(403).json({ error: guard.WRONG_CODE, code: 'wrong_store_code' });
    }
    guard.clearWrongCodes(address);

    const fullName = rules.normalizeName(body.full_name);
    const email = rules.normalizeEmail(body.email);
    const problem = rules.nameProblem(fullName)
      || rules.emailProblem(email)
      || rules.passwordProblem(body.password);
    if (problem) return res.status(400).json({ error: problem });

    if (await rules.emailInUse(db, email)) {
      return res.status(409).json({ error: rules.EMAIL_TAKEN });
    }

    // The same role `server/db/create-user.js` gives by default. Nothing reads it
    // (ADR 0017), so a new account behaves exactly like the existing ones.
    const hash = await bcrypt.hash(body.password, rules.BCRYPT_COST);
    let user;
    try {
      ({ rows: [user] } = await db.query(
        `INSERT INTO users (email, password_hash, full_name, role, is_active)
         VALUES ($1, $2, $3, 'admin', TRUE)
         RETURNING *`,
        [email, hash, fullName]
      ));
    } catch (err) {
      // Two sign-ups racing for one email: the unique index decides, and the loser is
      // told the same thing the check above would have told it.
      if (err.code === '23505') return res.status(409).json({ error: rules.EMAIL_TAKEN });
      throw err;
    }

    await startSession(res, user, body.device_key);
  } catch (err) {
    next(err);
  }
});

// POST /api/v1/auth/logout
//
// Deliberately unauthenticated — a logout must work even when the token is already
// refused (a superseded session is exactly that case). The session row is cleared only
// when the caller actually holds the live session's token, so signing out on the tablet
// you just left cannot end the session you have since started somewhere else.
router.post('/logout', async (req, res, next) => {
  try {
    const header = req.headers.authorization || '';
    const bearer = header.startsWith('Bearer ') ? header.slice(7) : null;
    const token = bearer || req.cookies?.jwt;
    if (token) {
      try {
        const claims = jwt.verify(token, process.env.JWT_SECRET);
        if (claims?.sid) {
          await db.query(
            'UPDATE users SET session_id = NULL, session_device = NULL WHERE id = $1 AND session_id = $2',
            [claims.id, claims.sid]
          );
        }
      } catch {
        // An unreadable or already-superseded token still logs the device out locally.
      }
    }
    res.clearCookie('jwt', { ...COOKIE_OPTS, maxAge: 0 }).json({ message: 'Logged out' });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/auth/me
//
// Read from the row, not the token's claims: a person can change their own name and
// email (PATCH below), and a token minted before that still carries the old ones. Falls
// back to the claims if the read fails, the same fail-open rule requireAuth follows.
router.get('/me', requireAuth, async (req, res) => {
  try {
    const { rows: [row] } = await db.query(
      'SELECT id, email, full_name, role FROM users WHERE id = $1', [req.user.id]
    );
    res.json(publicIdentity(row || req.user));
  } catch {
    res.json(publicIdentity(req.user));
  }
});

// PATCH /api/v1/auth/me  { full_name?, email?, new_password?, current_password? }
//
// The signed-in person changes their OWN name, email or password — never anyone else's;
// there is no id in the path. A name alone needs nothing more. An email or a password
// needs the current password, so a tablet left signed in cannot be used to take the
// account over.
//
// The session stays live: the same `sid` is signed into a fresh token carrying the new
// identity, so nothing the device is holding or sending stops working, and the device
// swaps the new token in. A wrong current password answers 403, never 401 — a 401 is
// what signs a device out.
router.patch('/me', requireAuth, async (req, res, next) => {
  try {
    const body = req.body || {};
    const { rows: [current] } = await db.query(
      'SELECT id, email, full_name, role, password_hash FROM users WHERE id = $1',
      [req.user.id]
    );
    if (!current) return res.status(404).json({ error: 'Account not found.' });

    const changes = {};
    if (body.full_name !== undefined) {
      const fullName = rules.normalizeName(body.full_name);
      const problem = rules.nameProblem(fullName);
      if (problem) return res.status(400).json({ error: problem });
      if (fullName !== current.full_name) changes.full_name = fullName;
    }
    if (body.email !== undefined) {
      const email = rules.normalizeEmail(body.email);
      const problem = rules.emailProblem(email);
      if (problem) return res.status(400).json({ error: problem });
      if (email !== current.email) changes.email = email;
    }
    if (body.new_password !== undefined && body.new_password !== '') {
      const problem = rules.passwordProblem(body.new_password);
      if (problem) return res.status(400).json({ error: problem });
      changes.password = body.new_password;
    }

    if (changes.email !== undefined || changes.password !== undefined) {
      if (typeof body.current_password !== 'string' || !body.current_password) {
        return res.status(400).json({
          error: 'Enter your current password to change your email or password.',
          code: 'current_password_required',
        });
      }
      if (!(await bcrypt.compare(body.current_password, current.password_hash))) {
        return res.status(403).json({
          error: 'Your current password is not right.',
          code: 'wrong_current_password',
        });
      }
    }

    if (changes.email !== undefined && await rules.emailInUse(db, changes.email, current.id)) {
      return res.status(409).json({ error: rules.EMAIL_TAKEN });
    }

    let user = current;
    if (Object.keys(changes).length) {
      const hash = changes.password !== undefined
        ? await bcrypt.hash(changes.password, rules.BCRYPT_COST)
        : null;
      try {
        ({ rows: [user] } = await db.query(
          `UPDATE users
              SET full_name = COALESCE($2, full_name),
                  email = COALESCE($3, email),
                  password_hash = COALESCE($4, password_hash),
                  updated_at = NOW()
            WHERE id = $1
            RETURNING id, email, full_name, role`,
          [current.id, changes.full_name ?? null, changes.email ?? null, hash]
        ));
      } catch (err) {
        if (err.code === '23505') return res.status(409).json({ error: rules.EMAIL_TAKEN });
        throw err;
      }
    }

    const identity = publicIdentity(user);
    const token = signToken(identity, req.user.sid || null);
    res.cookie('jwt', token, COOKIE_OPTS).json({ ...identity, token });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
