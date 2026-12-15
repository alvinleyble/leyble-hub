// ADR 0024 — sign-up on the sign-in screen, guarded by one store code, and a person
// changing their own name, email and password from Settings > Profile.
//
// The store code here is made up. The real one is a server setting (SIGNUP_CODE) and is
// never written into the repository.
const { describe, it, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const cookieParser = require('cookie-parser');
const bcrypt = require('bcrypt');
const http = require('node:http');

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://localhost/leyble_hub';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-32-chars-minimum!!';

const db = require('../src/db');
const authRoutes = require('../src/routes/auth');
const { requireAuth } = require('../src/middleware/auth');
const { errorHandler } = require('../src/middleware/errorHandler');
const guard = require('../src/lib/signupGuard');
const { callerAddress } = guard;

const MADE_UP_CODE = 'test-store-code-not-real';
const PASSWORD = 'secret1';

describe('ADR 0024 — sign-up and changing your own account', () => {
  let server;
  let baseUrl;
  const savedCode = process.env.SIGNUP_CODE;
  const tag = `${Date.now()}${Math.floor(Math.random() * 1e6)}`;
  let addressCounter = 0;
  // Each test signs up from its own address so one test's wrong guesses never lock
  // another out.
  const freshAddress = () => `203.0.113.${(addressCounter++ % 250) + 1}`;
  const email = (name) => `t${tag}-${name}@leyblestore.com`;

  const call = async (method, path, body, headers = {}) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json(), setCookie: res.headers.get('set-cookie') };
  };
  const signup = (body, address = freshAddress()) => call(
    'POST', '/auth/signup', body, { 'X-Forwarded-For': address }
  );
  const login = (body) => call('POST', '/auth/login', body);
  const bearer = (token) => ({ Authorization: `Bearer ${token}` });

  const validSignup = (name, extra = {}) => ({
    full_name: `Person ${name}`,
    email: email(name),
    password: PASSWORD,
    store_code: MADE_UP_CODE,
    ...extra,
  });

  before(async () => {
    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use('/api/v1/auth', authRoutes);
    app.get('/api/v1/guarded', requireAuth, (req, res) => res.json({ id: req.user.id }));
    app.use(errorHandler);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    baseUrl = `http://localhost:${server.address().port}/api/v1`;
  });

  beforeEach(() => {
    process.env.SIGNUP_CODE = MADE_UP_CODE;
    guard.__resetSignupGuard();
  });

  after(async () => {
    if (savedCode === undefined) delete process.env.SIGNUP_CODE;
    else process.env.SIGNUP_CODE = savedCode;
    await db.query('DELETE FROM users WHERE email LIKE $1', [`t${tag}-%`]);
    await new Promise((resolve) => server.close(resolve));
  });

  // ── Sign-up ──────────────────────────────────────────────────────────────

  it('is off when SIGNUP_CODE is not set, and makes no account', async () => {
    delete process.env.SIGNUP_CODE;
    const res = await signup(validSignup('off'));
    assert.equal(res.status, 403);
    assert.equal(res.body.error, 'Sign-up is switched off.');
    const { rows } = await db.query('SELECT 1 FROM users WHERE email = $1', [email('off')]);
    assert.equal(rows.length, 0);
  });

  it('is off when SIGNUP_CODE is empty — even an empty code from the caller is refused', async () => {
    process.env.SIGNUP_CODE = '';
    const res = await signup(validSignup('empty', { store_code: '' }));
    assert.equal(res.status, 403);
    assert.equal(res.body.error, 'Sign-up is switched off.');
  });

  it('refuses a wrong code and makes no account', async () => {
    const res = await signup(validSignup('wrong', { store_code: 'nope' }));
    assert.equal(res.status, 403);
    assert.equal(res.body.error, 'That store code is not right.');
    const { rows } = await db.query('SELECT 1 FROM users WHERE email = $1', [email('wrong')]);
    assert.equal(rows.length, 0);
  });

  it('checks the code before anything else: a wrong code never says whether an email is taken', async () => {
    assert.equal((await signup(validSignup('taken-probe'))).status, 200);
    const probe = await signup(validSignup('taken-probe', { store_code: 'nope' }));
    const unknown = await signup(validSignup('never-made', { store_code: 'nope' }));
    assert.equal(probe.status, 403);
    assert.deepEqual(probe.body, unknown.body);
    // And bad details behind a wrong code still get the code message, not the details'.
    const bad = await signup({ store_code: 'nope', email: 'x', password: '1' });
    assert.deepEqual(bad.body, unknown.body);
  });

  it('with the right code makes the account and signs it in exactly as login does', async () => {
    const res = await signup(validSignup('right', { device_key: 'SIGNUP-TABLET' }));
    assert.equal(res.status, 200);
    assert.deepEqual(
      Object.keys(res.body).sort(),
      ['email', 'full_name', 'id', 'role', 'session_replaced', 'token'],
    );
    assert.equal(res.body.email, email('right'));
    assert.equal(res.body.full_name, 'Person right');
    assert.equal(res.body.session_replaced, false);
    assert.match(res.setCookie || '', /jwt=/);

    // Same keys as a login answer for the same account.
    const again = await login({ email: email('right'), password: PASSWORD });
    assert.equal(again.status, 200);
    assert.deepEqual(Object.keys(again.body).sort(), Object.keys(res.body).sort());
    assert.equal(again.body.id, res.body.id);

    const { rows: [row] } = await db.query(
      'SELECT role, is_active, password_hash, session_id FROM users WHERE id = $1', [res.body.id]
    );
    // The role create-user.js gives by default, the same bcrypt cost, and active.
    assert.equal(row.role, 'admin');
    assert.equal(row.is_active, true);
    assert.equal(bcrypt.getRounds(row.password_hash), 12);
    assert.ok(row.session_id);
  });

  it('gives a token that works on a guarded route, and the account can sign in later', async () => {
    const res = await signup(validSignup('later'));
    const guarded = await call('GET', '/guarded', undefined, bearer(res.body.token));
    assert.equal(guarded.status, 200);
    assert.equal(guarded.body.id, res.body.id);
    const signin = await login({ email: email('later'), password: PASSWORD });
    assert.equal(signin.status, 200);
  });

  it('trims and lower-cases the email', async () => {
    const res = await signup(validSignup('case', { email: `  T${tag}-CASE@LeybleStore.com ` }));
    assert.equal(res.status, 200);
    assert.equal(res.body.email, email('case'));
  });

  it('refuses an email that does not end in @leyblestore.com', async () => {
    for (const bad of [`t${tag}-x@gmail.com`, `t${tag}-x@leyblestore.com.ph`, '@leyblestore.com', 'leyblestore.com']) {
      const res = await signup(validSignup('domain', { email: bad }));
      assert.equal(res.status, 400, bad);
      assert.equal(res.body.error, 'The email address must end in @leyblestore.com.');
    }
  });

  it('refuses an email an active account already uses', async () => {
    assert.equal((await signup(validSignup('dup'))).status, 200);
    const res = await signup(validSignup('dup', { full_name: 'Someone else' }));
    assert.equal(res.status, 409);
    assert.equal(res.body.error, 'An account already uses that email address.');
  });

  it('refuses an email an INACTIVE account still holds', async () => {
    await db.query(
      `INSERT INTO users (email, password_hash, full_name, role, is_active)
       VALUES ($1, 'x', 'Gone', 'admin', FALSE)`,
      [email('inactive')]
    );
    const res = await signup(validSignup('inactive'));
    assert.equal(res.status, 409);
    assert.equal(res.body.error, 'An account already uses that email address.');
  });

  it('refuses a missing name and a short or over-long password', async () => {
    const noName = await signup(validSignup('noname', { full_name: '   ' }));
    assert.equal(noName.status, 400);
    assert.equal(noName.body.error, 'Enter your name.');

    const short = await signup(validSignup('short', { password: '12345' }));
    assert.equal(short.status, 400);
    assert.equal(short.body.error, 'The password needs at least 6 characters.');

    const six = await signup(validSignup('six', { password: '123456' }));
    assert.equal(six.status, 200);

    const long = await signup(validSignup('long', { password: 'a'.repeat(73) }));
    assert.equal(long.status, 400);
  });

  it('locks an address out after five wrong codes, for every attempt, right code included', async () => {
    const address = '198.51.100.7';
    for (let i = 1; i <= 4; i++) {
      const res = await signup(validSignup('lock', { store_code: `guess-${i}` }), address);
      assert.equal(res.status, 403, `guess ${i}`);
    }
    const fifth = await signup(validSignup('lock', { store_code: 'guess-5' }), address);
    assert.equal(fifth.status, 429);
    assert.equal(fifth.body.error, 'Too many wrong store codes. Wait 15 minutes, then try again.');

    const rightButLocked = await signup(validSignup('lock'), address);
    assert.equal(rightButLocked.status, 429);
    const { rows } = await db.query('SELECT 1 FROM users WHERE email = $1', [email('lock')]);
    assert.equal(rows.length, 0);

    // Another address is not affected.
    assert.equal((await signup(validSignup('lock'), '198.51.100.8')).status, 200);
  });

  it('forgets wrong codes after 15 minutes, and a lock-out after 15 more', () => {
    const address = '198.51.100.9';
    const t0 = 1_000_000_000_000;
    for (let i = 0; i < 4; i++) guard.recordWrongCode(address, t0);
    // The fifth comes after the first four have aged out: no lock.
    assert.equal(guard.recordWrongCode(address, t0 + 15 * 60 * 1000), false);
    assert.equal(guard.isLockedOut(address, t0 + 15 * 60 * 1000), false);

    for (let i = 0; i < 4; i++) guard.recordWrongCode(address, t0 + 16 * 60 * 1000);
    const lockedAt = t0 + 16 * 60 * 1000;
    assert.equal(guard.isLockedOut(address, lockedAt), true);
    assert.equal(guard.isLockedOut(address, lockedAt + 15 * 60 * 1000 - 1), true);
    assert.equal(guard.isLockedOut(address, lockedAt + 15 * 60 * 1000), false);
  });

  it('reads the caller from the LAST X-Forwarded-For entry, the one the host adds', () => {
    const req = (xff, remote = '10.0.0.1') => ({
      headers: xff === undefined ? {} : { 'x-forwarded-for': xff },
      socket: { remoteAddress: remote },
    });
    // A caller who writes their own header only adds entries BEFORE the host's.
    assert.equal(callerAddress(req('1.2.3.4, 203.0.113.50')), '203.0.113.50');
    assert.equal(callerAddress(req('203.0.113.50')), '203.0.113.50');
    assert.equal(callerAddress(req(undefined, '10.9.9.9')), '10.9.9.9');
  });

  it('never echoes the store code or the password back', async () => {
    const wrong = await signup(validSignup('echo', { store_code: 'guess-echo' }));
    assert.ok(!JSON.stringify(wrong.body).includes('guess-echo'));
    const right = await signup(validSignup('echo'));
    const text = JSON.stringify(right.body);
    assert.ok(!text.includes(MADE_UP_CODE));
    assert.ok(!text.includes(PASSWORD));
  });

  // ── Changing your own account ────────────────────────────────────────────

  describe('PATCH /auth/me', () => {
    let account;
    let token;

    beforeEach(async () => {
      const name = `me${addressCounter}`;
      const res = await signup(validSignup(name));
      assert.equal(res.status, 200);
      account = res.body;
      token = res.body.token;
    });

    const patchMe = (body, t = token) => call('PATCH', '/auth/me', body, bearer(t));

    it('changes the name alone with nothing else asked', async () => {
      const res = await patchMe({ full_name: '  New Name  ' });
      assert.equal(res.status, 200);
      assert.equal(res.body.full_name, 'New Name');
      assert.equal(res.body.email, account.email);
      assert.ok(res.body.token);
      const me = await call('GET', '/auth/me', undefined, bearer(res.body.token));
      assert.equal(me.body.full_name, 'New Name');
    });

    it('refuses an email change without the current password', async () => {
      const res = await patchMe({ email: email(`new${addressCounter}`) });
      assert.equal(res.status, 400);
      assert.equal(res.body.error, 'Enter your current password to change your email or password.');
    });

    it('refuses a password change without the current password', async () => {
      const res = await patchMe({ new_password: 'another1' });
      assert.equal(res.status, 400);
      assert.equal(res.body.code, 'current_password_required');
    });

    it('refuses a wrong current password with 403, never 401', async () => {
      const res = await patchMe({ new_password: 'another1', current_password: 'wrong-one' });
      assert.equal(res.status, 403);
      assert.equal(res.body.error, 'Your current password is not right.');
      // The session is still live.
      assert.equal((await call('GET', '/guarded', undefined, bearer(token))).status, 200);
    });

    it('refuses an email another account uses, active or not', async () => {
      await db.query(
        `INSERT INTO users (email, password_hash, full_name, role, is_active)
         VALUES ($1, 'x', 'Gone', 'admin', FALSE)`,
        [email(`held${addressCounter}`)]
      );
      const res = await patchMe({ email: email(`held${addressCounter}`), current_password: PASSWORD });
      assert.equal(res.status, 409);
      assert.equal(res.body.error, 'An account already uses that email address.');
    });

    it('applies the same email rules as sign-up', async () => {
      const res = await patchMe({ email: 'someone@gmail.com', current_password: PASSWORD });
      assert.equal(res.status, 400);
      assert.equal(res.body.error, 'The email address must end in @leyblestore.com.');
    });

    it('changes the email and password, keeps the session live, and answers the new identity', async () => {
      const newEmail = email(`moved${addressCounter}`);
      const res = await patchMe({
        email: `  ${newEmail.toUpperCase()} `,
        new_password: 'brandnew1',
        current_password: PASSWORD,
      });
      assert.equal(res.status, 200);
      assert.equal(res.body.email, newEmail);
      assert.equal(res.body.id, account.id);

      // Both the old token and the new one still work: same session, nobody signed out.
      assert.equal((await call('GET', '/guarded', undefined, bearer(token))).status, 200);
      assert.equal((await call('GET', '/guarded', undefined, bearer(res.body.token))).status, 200);
      const me = await call('GET', '/auth/me', undefined, bearer(token));
      assert.equal(me.body.email, newEmail);

      // The old password no longer signs in; the new one does, under the new email.
      assert.equal((await login({ email: newEmail, password: PASSWORD })).status, 401);
      assert.equal((await login({ email: account.email, password: 'brandnew1' })).status, 401);
      assert.equal((await login({ email: newEmail, password: 'brandnew1' })).status, 200);
    });

    it('refuses a short new password', async () => {
      const res = await patchMe({ new_password: '123', current_password: PASSWORD });
      assert.equal(res.status, 400);
      assert.equal(res.body.error, 'The password needs at least 6 characters.');
    });

    it('needs a signed-in session', async () => {
      const res = await call('PATCH', '/auth/me', { full_name: 'Nobody' });
      assert.equal(res.status, 401);
    });
  });
});
