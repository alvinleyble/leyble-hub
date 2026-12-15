// The "What's new" showcase (ADR 0025): the limits a showcase must keep, which fail the
// build when broken, and when the popup opens — once per account per device, only while
// its feature is visible, never over the sign-in screen, the first-time download or the
// must-update screen — plus the Settings > About row that opens it again.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { render, React, act } from './render.mjs';
import { MemoryRouter } from 'react-router-dom';
import { api } from '../src/api/client.js';
import { ToastProvider } from '../src/components/ui/Toast.jsx';
import { AuthProvider, useAuth, __setIsNativeForTest } from '../src/context/AuthContext.jsx';
import { nativeStore, __resetMemoryBackend } from '../src/offline/nativeStore.js';
import { SESSION_KEY, SYNC_STATE_KEY, WHATS_NEW_SEEN_KEY } from '../src/offline/keys.js';
import { rememberAccount } from '../src/offline/accounts.js';
import { __clearOutbox } from '../src/offline/outbox.js';
import { __resetSyncState } from '../src/offline/sync.js';
import { setShowEverything, __resetShowEverythingForTest } from '../src/config/showEverything.js';
import { setMockAppInfo } from '../src/version/appVersion.js';
import * as showcaseModule from '../src/whatsNew/showcase.js';

const { SHOWCASE } = showcaseModule;
const { WhatsNewProvider } = await import('../src/whatsNew/WhatsNew.jsx');
const VersionGate = (await import('../src/components/version/VersionGate.jsx')).default;
const AboutSection = (await import('../src/pages/settings/AboutSection.jsx')).default;
const { AppRoutes } = await import('../src/App.jsx');

const CLIPS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/whatsNew/clips');
const ANA = { id: 41, email: 'ana@example.com', full_name: 'Ana', role: 'admin' };
const BEN = { id: 42, email: 'ben@example.com', full_name: 'Ben', role: 'admin' };

// ── The limits ───────────────────────────────────────────────────────────────

// Sentences end at . ! or ? followed by a space or the end; "₱1,234.50" is not two.
const sentences = (text) => text.trim().split(/(?<=[.!?])\s+/).filter(Boolean);

test('limits: one showcase, and the clips folder holds its clips and nothing else', () => {
  assert.deepEqual(Object.keys(showcaseModule), ['SHOWCASE'], 'showcase.js exports one showcase only');
  assert.ok(SHOWCASE.id && typeof SHOWCASE.id === 'string');
  assert.equal(typeof SHOWCASE.isVisible, 'function');
  const used = SHOWCASE.slides.map((s) => path.basename(s.clip)).sort();
  assert.equal(new Set(used).size, used.length, 'no clip is used twice');
  assert.deepEqual(readdirSync(CLIPS).sort(), used, 'an older showcase’s clips are deleted, not kept beside it');
});

test('limits: 1 to 8 slides, each with a clip, a description and at most two sentences', () => {
  assert.ok(SHOWCASE.slides.length >= 1, 'at least one slide');
  assert.ok(SHOWCASE.slides.length <= 8, `at most 8 slides, has ${SHOWCASE.slides.length}`);
  for (const [i, s] of SHOWCASE.slides.entries()) {
    assert.ok(s.clip && statSync(s.clip).size > 0, `slide ${i + 1} has a clip`);
    assert.ok(typeof s.description === 'string' && s.description.trim().length > 20, `slide ${i + 1} has a description`);
    assert.ok(typeof s.text === 'string' && s.text.trim(), `slide ${i + 1} has text`);
    const n = sentences(s.text).length;
    assert.ok(n <= 2, `slide ${i + 1} has ${n} sentences: "${s.text}"`);
  }
});

test('limits: the whole showcase stays under 5 MB', () => {
  const total = SHOWCASE.slides.reduce((n, s) => n + statSync(s.clip).size, 0);
  assert.ok(total < 5 * 1024 * 1024, `the clips come to ${(total / 1024 / 1024).toFixed(2)} MB`);
});

test('limits: every clip is a looping animated WebP recorded 1280 × 800 (the tablet sideways)', () => {
  for (const s of SHOWCASE.slides) {
    const b = readFileSync(s.clip);
    assert.equal(b.toString('ascii', 0, 4), 'RIFF');
    assert.equal(b.toString('ascii', 8, 12), 'WEBP');
    assert.equal(b.toString('ascii', 12, 16), 'VP8X', `${path.basename(s.clip)} is an extended (animated) WebP`);
    assert.ok(b[20] & 0x02, `${path.basename(s.clip)} carries animation`);
    const w = 1 + b.readUIntLE(24, 3);
    const h = 1 + b.readUIntLE(27, 3);
    assert.deepEqual([w, h], [1280, 800], path.basename(s.clip));
  }
});

// ── When it opens ────────────────────────────────────────────────────────────

let saved;

beforeEach(async () => {
  saved = { get: api.get, post: api.post, request: api.request };
  __resetMemoryBackend();
  __setIsNativeForTest(false);
  await __clearOutbox();
  await __resetSyncState();
  __resetShowEverythingForTest();
  localStorage.clear();
  await nativeStore.setJson(SYNC_STATE_KEY, { setup_complete: true, orders_backfill_complete: true, last_sync_completed_at: Date.now() });
  api.get = async (p) => {
    if (p === '/auth/me') return ANA;
    if (p === '/version') return { min_version: null };
    return [];
  };
  api.post = async () => ({});
});

afterEach(() => {
  Object.assign(api, saved);
  setMockAppInfo(null);
  __resetShowEverythingForTest();
  for (const el of document.body.querySelectorAll('[data-testid="whats-new"]')) el.remove();
});

const settle = (ms = 0) => act(async () => {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
  if (ms) await new Promise((r) => setTimeout(r, ms));
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
});
const popup = () => document.body.querySelector('[data-testid="whats-new"]');
const $ = (id) => document.body.querySelector(`[data-testid="${id}"]`);
const seenMap = async () => (await nativeStore.getJson(WHATS_NEW_SEEN_KEY)) || {};

let auth = null;
function AuthProbe() { auth = useAuth(); return null; }

function mountShell(children = null, showcase = SHOWCASE) {
  return render(React.createElement(AuthProvider, null,
    React.createElement(AuthProbe),
    React.createElement(WhatsNewProvider, { showcase }, children)));
}

// The general rule (ADR 0025 decision 9), now that Incoming itself is never hidden: a
// showcase for a feature behind "Show everything".
const HIDDEN_SHOWCASE = { ...SHOWCASE, isVisible: ({ showEverything }) => Boolean(showEverything) };

test('opens once for a signed-in account with the feature visible, and is seen the moment it opens', async () => {
  await setShowEverything(true);
  const view = mountShell();
  await settle();
  assert.ok(popup(), 'the popup opened');
  assert.equal(document.getElementById('whats-new-title').textContent, 'What’s new');
  assert.deepEqual(await seenMap(), { [ANA.id]: SHOWCASE.id }, 'recorded as seen as it opened, before any slide');
  view.click($('whats-new-close'));
  assert.equal(popup(), null, 'closes from the first slide');
  view.unmount();

  // The app opened again on this device: not shown again.
  const again = mountShell();
  await settle();
  assert.equal(popup(), null);
  again.unmount();
});

test('a second account on the same device gets its own once, on switching', async () => {
  await setShowEverything(true);
  await nativeStore.setJson(WHATS_NEW_SEEN_KEY, { [ANA.id]: SHOWCASE.id });
  await rememberAccount(BEN, null);
  const view = mountShell();
  await settle();
  assert.equal(popup(), null, 'Ana has seen it');
  await act(async () => { await auth.switchAccount(BEN.email); });
  await settle();
  assert.ok(popup(), 'Ben has not');
  assert.deepEqual(await seenMap(), { [ANA.id]: SHOWCASE.id, [BEN.id]: SHOWCASE.id });
  view.click($('whats-new-close'));
  await act(async () => { await auth.switchAccount(ANA.email); });
  await settle();
  assert.equal(popup(), null, 'switching back does not show it again');
  view.unmount();
});

test('Incoming by photo opens with "Show everything" off: Incoming is shown either way', async () => {
  const view = mountShell();
  await settle();
  assert.ok(popup(), 'opens on a device with the switch off');
  assert.deepEqual(await seenMap(), { [ANA.id]: SHOWCASE.id });
  view.unmount();
});

test('a showcase for a feature hidden behind "Show everything" waits for it, then opens once', async () => {
  const view = mountShell(null, HIDDEN_SHOWCASE);
  await settle();
  assert.equal(popup(), null, 'the feature is hidden on this device');
  assert.deepEqual(await seenMap(), {}, 'and nothing is recorded');

  await act(async () => { await setShowEverything(true); });
  await settle();
  assert.ok(popup(), 'the first time the feature is visible, it opens');
  view.click($('whats-new-close'));

  await act(async () => { await setShowEverything(false); });
  await act(async () => { await setShowEverything(true); });
  await settle();
  assert.equal(popup(), null, 'flipping the switch again does not');
  view.unmount();
});

test('not before this device has finished its first-time download', async () => {
  await setShowEverything(true);
  await nativeStore.setJson(SYNC_STATE_KEY, { setup_complete: true, orders_backfill_complete: false });
  const view = mountShell();
  await settle();
  assert.equal(popup(), null);
  assert.deepEqual(await seenMap(), {});
  view.unmount();
});

// The real routes and gates around the shell (App.jsx), in a router of their own.
const { createRoot } = await import('react-dom/client');
function mountApp(at) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(React.createElement(AuthProvider, null,
      React.createElement(ToastProvider, null,
        React.createElement(VersionGate, null,
          React.createElement(MemoryRouter, { initialEntries: [at] }, React.createElement(AppRoutes))))));
  });
  return { unmount: () => { act(() => root.unmount()); container.remove(); } };
}

test('never over the sign-in screen', async () => {
  await setShowEverything(true);
  api.get = async (p) => {
    if (p === '/auth/me') { const e = new Error('Unauthenticated'); e.status = 401; throw e; }
    if (p === '/version') return { min_version: null };
    return [];
  };
  const view = mountApp('/login');
  await settle(20);
  assert.ok(document.body.querySelector('input[type="email"]'), 'the sign-in screen is up');
  assert.equal(popup(), null);
  view.unmount();
});

test('never over the first-time download', async () => {
  await setShowEverything(true);
  await nativeStore.remove(SYNC_STATE_KEY);
  // The first pull never answers: the device stays on "Setting up this tablet".
  api.get = async (p) => {
    if (p === '/auth/me') return ANA;
    if (p === '/version') return { min_version: null };
    return new Promise(() => {});
  };
  const view = mountApp('/dashboard');
  await settle(30);
  assert.match(document.body.textContent, /Setting up this tablet/, 'the first-time download is up');
  assert.equal(popup(), null);
  assert.deepEqual(await seenMap(), {});
  view.unmount();
  await __resetSyncState();
});

test('never over the must-update screen, and not recorded as seen there', async () => {
  await setShowEverything(true);
  setMockAppInfo({ version: '1.2.1', build: '30', id: 'com.leyble.hub' });
  api.get = async (p) => {
    if (p === '/auth/me') return ANA;
    if (p === '/version') return { min_version: '99' };
    return [];
  };
  const view = mountApp('/settings');
  await settle(30);
  assert.match(document.body.textContent, /Update Required/, 'the must-update screen is up');
  assert.equal(popup(), null);
  assert.deepEqual(await seenMap(), {});
  view.unmount();
});

test('inside the app, once the gates are past, it opens', async () => {
  await setShowEverything(true);
  const view = mountApp('/settings');
  await settle(30);
  assert.ok(popup());
  view.unmount();
});

// ── The popup ────────────────────────────────────────────────────────────────

test('slides change by Next and Back, the last reads Done, and nothing moves on its own', async () => {
  await setShowEverything(true);
  const view = mountShell();
  await settle();
  const n = SHOWCASE.slides.length;
  const position = () => $('whats-new-position').textContent;
  assert.equal(position(), `1 of ${n}`);
  assert.equal($('whats-new-text').textContent, SHOWCASE.slides[0].text);
  assert.equal($('whats-new-clip').getAttribute('alt'), SHOWCASE.slides[0].description);
  assert.equal($('whats-new-back'), null, 'no Back on the first slide');
  assert.equal(document.body.querySelectorAll('[data-testid="whats-new-dot"]').length, n);

  await settle(50);
  assert.equal(position(), `1 of ${n}`, 'nothing advances on its own');

  for (let i = 1; i < n; i += 1) {
    assert.equal($('whats-new-next').textContent, 'Next');
    view.click($('whats-new-next'));
  }
  assert.equal(position(), `${n} of ${n}`);
  assert.equal($('whats-new-next').textContent, 'Done');
  assert.equal($('whats-new-text').textContent, SHOWCASE.slides[n - 1].text);
  view.click($('whats-new-back'));
  assert.equal(position(), `${n - 1} of ${n}`);
  view.click($('whats-new-next'));
  view.click($('whats-new-next'));
  assert.equal(popup(), null, 'Done closes it');
  view.unmount();
});

test('a sideways swipe changes the slide; a tap or an up-down drag does not', async () => {
  await setShowEverything(true);
  const view = mountShell();
  await settle();
  const stage = $('whats-new-stage');
  const swipe = (x0, x1, y0 = 100, y1 = 100) => {
    view.pointerDown(stage, { clientX: x0, clientY: y0 });
    view.pointerUp(stage, { clientX: x1, clientY: y1 });
  };
  const position = () => $('whats-new-position').textContent.split(' ')[0];
  swipe(300, 100);
  assert.equal(position(), '2', 'right to left: the next slide');
  swipe(100, 300);
  assert.equal(position(), '1', 'left to right: the one before');
  swipe(100, 300);
  assert.equal(position(), '1', 'nothing before the first');
  swipe(200, 190);
  assert.equal(position(), '1', 'a tap is not a swipe');
  swipe(200, 120, 100, 400);
  assert.equal(position(), '1', 'mostly up-down is a scroll, not a swipe');
  view.press('ArrowRight');
  assert.equal(position(), '2', 'the arrow keys work too');
  view.press('Escape');
  assert.equal(popup(), null, 'Escape closes it');
  view.unmount();
});

test('fit: the clip is shown whole, in its own proportions, never larger than itself', async () => {
  await setShowEverything(true);
  const view = mountShell();
  await settle();
  const cls = $('whats-new-clip').className;
  for (const c of ['w-auto', 'h-auto', 'max-w-full']) assert.ok(cls.split(/\s+/).includes(c), `has ${c}`);
  const banned = cls.split(/\s+/).filter((c) => /^(object-cover|w-full|h-full|w-screen|h-screen|scale-.*)$/.test(c));
  assert.deepEqual(banned, [], 'never cropped, stretched or zoomed');
  view.unmount();
});

// ── Settings > About ─────────────────────────────────────────────────────────

test('About: one tap on the version row opens it again, and the row says so', async () => {
  await setShowEverything(true);
  await nativeStore.setJson(WHATS_NEW_SEEN_KEY, { [ANA.id]: SHOWCASE.id });
  setMockAppInfo({ version: '1.2.1', build: '31', id: 'com.leyble.hub' });
  const view = mountShell(React.createElement(AboutSection, { native: true }));
  await settle();
  assert.equal(popup(), null, 'already seen');
  assert.equal($('settings-about-version').textContent, 'Version 1.2.1 · build 31');
  assert.equal($('settings-about-whats-new-hint').textContent, 'Tap to see what’s new');
  view.click($('settings-about-whats-new'));
  assert.ok(popup(), 'one tap opens it');
  assert.equal($('whats-new-position').textContent.split(' ')[0], '1', 'from its first slide');
  view.click($('whats-new-close'));
  view.click($('settings-about-whats-new'));
  assert.ok(popup(), 'and again, as often as asked');
  view.unmount();
});

test('About: with the feature hidden on this device the row is as before and a tap does nothing', async () => {
  setMockAppInfo({ version: '1.2.1', build: '31', id: 'com.leyble.hub' });
  const view = mountShell(React.createElement(AboutSection, { native: true }), HIDDEN_SHOWCASE);
  await settle();
  assert.equal($('settings-about-whats-new'), null, 'not a button');
  assert.equal($('settings-about-whats-new-hint'), null, 'no hint');
  view.click($('settings-about-version'));
  await settle();
  assert.equal(popup(), null);
  view.unmount();
});

test('the session key the popup follows is the account, kept across sign-out', async () => {
  await setShowEverything(true);
  const view = mountShell();
  await settle();
  view.click($('whats-new-close'));
  await act(async () => { await auth.logout(); });
  assert.equal(await nativeStore.getJson(SESSION_KEY), null, 'signed out');
  assert.deepEqual(await seenMap(), { [ANA.id]: SHOWCASE.id }, 'what was seen survives sign-out');
  view.unmount();
});
