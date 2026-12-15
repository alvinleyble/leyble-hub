// ADR 0024 — the sign-up form on the sign-in screen, and changing your own name, email
// and password in Settings > Profile. The server's own rules are tested in
// server/test/account-signup-and-profile.test.js; these check what the two forms send,
// what they show, and what the tablet keeps afterwards.
//
// The store code below is made up. The real one is a server setting and never appears in
// the app or the repository.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, React, act } from './render.mjs';
import { api, SIGNED_OUT_PATHS } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { AuthProvider, setStoredSession, getStoredSession, __setIsNativeForTest } from '../src/context/AuthContext.jsx';
import { __resetMemoryBackend } from '../src/offline/nativeStore.js';
import { rememberAccount, listRememberedAccounts } from '../src/offline/accounts.js';
import { enqueue, listRecords, __clearOutbox } from '../src/offline/outbox.js';

const LoginPage = (await import('../src/pages/LoginPage.jsx')).default;
const SignupPage = (await import('../src/pages/SignupPage.jsx')).default;
const ProfileSection = (await import('../src/pages/settings/ProfileSection.jsx')).default;
const { profileChanges } = await import('../src/pages/settings/ProfileSection.jsx');

const MADE_UP_CODE = 'made-up-store-code';
const ROSA = { id: 41, email: 'rosa@leyblestore.com', full_name: 'Rosa Cruz', role: 'admin' };

let saved;
beforeEach(async () => {
  saved = { get: api.get, post: api.post, patch: api.patch };
  __resetMemoryBackend();
  __setIsNativeForTest(false);
  await __clearOutbox();
  localStorage.clear();
  // AuthProvider's mount-time /auth/me: answer as nobody, quietly.
  api.get = async () => { throw new TypeError('Failed to fetch'); };
});

afterEach(async () => {
  Object.assign(api, saved);
  await api.forgetAccountToken(ROSA.email);
  await api.forgetAccountToken('rosa.cruz@leyblestore.com');
});

const settle = () => act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); });

// React's own onChange, called with the value set (same as ar-daily-reading.test.mjs).
function type(el, value) {
  act(() => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, value);
    const key = Object.keys(el).find((k) => k.startsWith('__reactProps'));
    if (key && el[key]?.onChange) el[key].onChange({ target: { value } });
  });
}

const mount = (element) => render(
  React.createElement(AuthProvider, null, React.createElement(ToastProvider, null, element))
);

// ── The sign-in screen ──────────────────────────────────────────────────────

test('the sign-in screen links to sign-up, without adding anything the Appium login locators match', async () => {
  const view = mount(React.createElement(LoginPage));
  await settle();

  const link = view.container.querySelector('[data-testid="login-create-account"]');
  assert.ok(link, 'a Create an account link');
  assert.equal(link.textContent.trim(), 'Create an account');
  assert.equal(link.getAttribute('href'), '/signup');
  assert.ok(link.className.includes('min-h-[48px]'), '48px tap target');

  // e2e/appium/helpers/auth.js finds these by type and by a button containing "Sign in".
  assert.equal(view.all('input[type="email"]').length, 1);
  assert.equal(view.all('input[type="password"]').length, 1);
  const signInButtons = view.all('button').filter((b) => b.textContent.includes('Sign in'));
  assert.equal(signInButtons.length, 1);
  view.unmount();
});

// ── The sign-up form ────────────────────────────────────────────────────────

test('the sign-up screen is a signed-out screen: the start-up 401 does not bounce it to /login', () => {
  assert.ok(SIGNED_OUT_PATHS.includes('/signup'));
  assert.ok(SIGNED_OUT_PATHS.includes('/login'));
});

function fillSignup(view, { name = 'Rosa Cruz', email = 'rosa@leyblestore.com', password = 'secret1', code = MADE_UP_CODE } = {}) {
  type(view.container.querySelector('input[name="full_name"]'), name);
  type(view.container.querySelector('input[name="email"]'), email);
  type(view.container.querySelector('input[name="new_password"]'), password);
  type(view.container.querySelector('input[name="store_code"]'), code);
}

test('the sign-up form has labelled fields and sends exactly what was typed', async () => {
  let sent = null;
  api.post = async (path, body) => {
    assert.equal(path, '/auth/signup');
    sent = body;
    return { ...ROSA, token: 'token-rosa', session_replaced: false };
  };
  const view = mount(React.createElement(SignupPage));
  await settle();

  const labels = view.all('label').map((l) => l.textContent.replace('*', '').trim());
  assert.deepEqual(labels, ['Your name', 'Email address', 'Password', 'Store code']);
  // The store code is typed hidden, like a password.
  assert.equal(view.container.querySelector('input[name="store_code"]').type, 'password');

  fillSignup(view);
  await act(async () => { view.click(view.container.querySelector('[data-testid="signup-submit"]')); });
  await settle();

  assert.deepEqual(
    { ...sent, device_key: undefined },
    { full_name: 'Rosa Cruz', email: 'rosa@leyblestore.com', password: 'secret1', store_code: MADE_UP_CODE, device_key: undefined },
  );

  // Signed in exactly as a login would leave the tablet: session, remembered account, token.
  assert.deepEqual(await getStoredSession(), ROSA);
  const remembered = await listRememberedAccounts();
  assert.deepEqual(remembered.map((a) => a.email), [ROSA.email]);
  assert.equal(await api.getAccountToken(ROSA.email), 'token-rosa');
  view.unmount();
});

for (const message of [
  'Sign-up is switched off.',
  'That store code is not right.',
  'Too many wrong store codes. Wait 15 minutes, then try again.',
  'An account already uses that email address.',
  'The email address must end in @leyblestore.com.',
  'The password needs at least 6 characters.',
]) {
  test(`the sign-up form shows the server's message: "${message}"`, async () => {
    api.post = async () => {
      const err = new Error(message);
      err.status = 400;
      throw err;
    };
    const view = mount(React.createElement(SignupPage));
    await settle();
    fillSignup(view);
    await act(async () => { view.click(view.container.querySelector('[data-testid="signup-submit"]')); });
    await settle();
    const alert = view.container.querySelector('[data-testid="signup-error"]');
    assert.ok(alert, 'an error box');
    assert.equal(alert.getAttribute('role'), 'alert');
    assert.equal(alert.textContent, message);
    assert.equal(await getStoredSession(), null, 'nobody signed in');
    view.unmount();
  });
}

test('the sign-up form says plainly that it needs a connection', async () => {
  api.post = async () => { throw new TypeError('Failed to fetch'); };
  const view = mount(React.createElement(SignupPage));
  await settle();
  fillSignup(view);
  await act(async () => { view.click(view.container.querySelector('[data-testid="signup-submit"]')); });
  await settle();
  assert.equal(
    view.container.querySelector('[data-testid="signup-error"]').textContent,
    "You're offline. Connect to the internet to create an account.",
  );
  assert.equal((await listRecords()).length, 0, 'nothing queued');
  view.unmount();
});

// ── Changing your own account ───────────────────────────────────────────────

async function signInAsRosa() {
  await setStoredSession(ROSA);
  await rememberAccount(ROSA, 'token-rosa');
  api.get = async (path) => {
    if (path === '/auth/me') return ROSA;
    throw new TypeError('Failed to fetch');
  };
}

async function openEdit() {
  const view = mount(React.createElement(ProfileSection));
  await settle();
  view.click(view.container.querySelector('[data-testid="profile-edit-button"]'));
  await settle();
  return view;
}

const save = async (view) => {
  await act(async () => { view.click(view.container.querySelector('[data-testid="profile-save-button"]')); });
  await settle();
};

test('Profile opens read-only, and Edit details shows the form with the past-orders note under the name', async () => {
  await signInAsRosa();
  const view = mount(React.createElement(ProfileSection));
  await settle();
  assert.equal(view.container.querySelector('[data-testid="profile-edit-form"]'), null);
  assert.equal(view.container.querySelector('[data-testid="settings-profile-name"]').textContent, 'Rosa Cruz');

  view.click(view.container.querySelector('[data-testid="profile-edit-button"]'));
  await settle();
  const form = view.container.querySelector('[data-testid="profile-edit-form"]');
  assert.ok(form);
  const nameInput = form.querySelector('input[name="full_name"]');
  assert.equal(nameInput.value, 'Rosa Cruz');
  const note = form.querySelector('#profile-name-note');
  assert.equal(note.textContent.trim(), 'Past orders will show the new name.');
  assert.equal(nameInput.getAttribute('aria-describedby'), 'profile-name-note');
  // The note sits after the name field, not before it.
  assert.ok(nameInput.compareDocumentPosition(note) & 4 /* FOLLOWING */);
  assert.equal(form.querySelector('input[name="email"]').value, ROSA.email);

  // Cancel puts the read-only view back.
  view.click(view.all('button').find((b) => b.textContent === 'Cancel'));
  await settle();
  assert.equal(view.container.querySelector('[data-testid="profile-edit-form"]'), null);
  view.unmount();
});

test('a name change alone sends only the name, and every place showing the name updates at once', async () => {
  await signInAsRosa();
  let sent = null;
  api.patch = async (path, body) => {
    assert.equal(path, '/auth/me');
    sent = body;
    return { ...ROSA, full_name: 'Rosa Santos', token: 'token-rosa-2' };
  };
  const view = await openEdit();
  type(view.container.querySelector('input[name="full_name"]'), 'Rosa Santos');
  await save(view);

  assert.deepEqual(sent, { full_name: 'Rosa Santos' });
  assert.equal(view.container.querySelector('[data-testid="profile-edit-form"]'), null, 'back to read-only');
  assert.equal(view.container.querySelector('[data-testid="settings-profile-name"]').textContent, 'Rosa Santos');
  // The session an offline receipt and the top bar read, and the Switch account list.
  assert.equal((await getStoredSession()).full_name, 'Rosa Santos');
  const remembered = await listRememberedAccounts();
  assert.equal(remembered.length, 1);
  assert.equal(remembered[0].full_name, 'Rosa Santos');
  assert.equal(await api.getAccountToken(ROSA.email), 'token-rosa-2');
  view.unmount();
});

test('an email change moves the account, its token and its waiting records to the new email', async () => {
  await signInAsRosa();
  const NEW_EMAIL = 'rosa.cruz@leyblestore.com';
  await enqueue({
    entityType: 'order', endpoint: '/orders', method: 'POST',
    payload: { customer_id: 1 }, profileKey: ROSA.email,
  });
  await enqueue({
    entityType: 'order', endpoint: '/orders', method: 'POST',
    payload: { customer_id: 2 }, profileKey: 'someone-else@leyblestore.com',
  });

  let sent = null;
  api.patch = async (path, body) => {
    sent = body;
    return { ...ROSA, email: NEW_EMAIL, token: 'token-rosa-2' };
  };
  const view = await openEdit();
  type(view.container.querySelector('input[name="email"]'), NEW_EMAIL);
  type(view.container.querySelector('input[name="current_password"]'), 'secret1');
  await save(view);

  assert.deepEqual(sent, { email: NEW_EMAIL, current_password: 'secret1' });
  assert.equal((await getStoredSession()).email, NEW_EMAIL);
  assert.equal(await api.getActiveProfile(), NEW_EMAIL);
  const remembered = await listRememberedAccounts();
  assert.deepEqual(remembered.map((a) => a.email), [NEW_EMAIL], 'one entry, updated in place');
  assert.equal(await api.getAccountToken(NEW_EMAIL), 'token-rosa-2');
  assert.equal(await api.getAccountToken(ROSA.email), null);

  const records = await listRecords();
  assert.equal(records.length, 2, 'nothing queued is lost');
  assert.deepEqual(
    records.map((r) => [r.payload.customer_id, r.profile_key]),
    [[1, NEW_EMAIL], [2, 'someone-else@leyblestore.com']],
  );
  view.unmount();
});

test("Profile shows the server's refusal and changes nothing on the tablet", async () => {
  await signInAsRosa();
  api.patch = async () => {
    const err = new Error('Your current password is not right.');
    err.status = 403;
    throw err;
  };
  const view = await openEdit();
  type(view.container.querySelector('input[name="new_password"]'), 'another1');
  type(view.container.querySelector('input[name="current_password"]'), 'wrong');
  await save(view);

  assert.equal(
    view.container.querySelector('[data-testid="profile-edit-error"]').textContent,
    'Your current password is not right.',
  );
  assert.ok(view.container.querySelector('[data-testid="profile-edit-form"]'), 'still editing');
  assert.deepEqual(await getStoredSession(), ROSA);
  assert.equal(await api.getAccountToken(ROSA.email), 'token-rosa');
  view.unmount();
});

test('Profile says plainly that a change needs a connection, and queues nothing', async () => {
  await signInAsRosa();
  api.patch = async () => { throw new TypeError('Failed to fetch'); };
  const view = await openEdit();
  type(view.container.querySelector('input[name="full_name"]'), 'Rosa Santos');
  await save(view);

  assert.equal(
    view.container.querySelector('[data-testid="profile-edit-error"]').textContent,
    "You're offline. Connect to the internet to change your account. Nothing was saved.",
  );
  assert.equal((await listRecords()).length, 0, 'nothing queued');
  assert.deepEqual(await getStoredSession(), ROSA);
  view.unmount();
});

test('profileChanges sends only what changed, and the current password only with an email or password', () => {
  const base = { fullName: ROSA.full_name, email: ROSA.email, newPassword: '', currentPassword: '' };
  assert.deepEqual(profileChanges(ROSA, base), {});
  assert.deepEqual(profileChanges(ROSA, { ...base, currentPassword: 'x' }), {});
  assert.deepEqual(profileChanges(ROSA, { ...base, fullName: 'New' }), { full_name: 'New' });
  assert.deepEqual(
    profileChanges(ROSA, { ...base, fullName: 'New', currentPassword: 'x' }),
    { full_name: 'New' },
  );
  assert.deepEqual(profileChanges(ROSA, { ...base, email: ' ROSA@leyblestore.com ' }), {});
  assert.deepEqual(
    profileChanges(ROSA, { ...base, newPassword: 'abcdef', currentPassword: 'x' }),
    { new_password: 'abcdef', current_password: 'x' },
  );
  // Without the current password the change is still sent: the server says what is missing.
  assert.deepEqual(profileChanges(ROSA, { ...base, newPassword: 'abcdef' }), { new_password: 'abcdef' });
});
