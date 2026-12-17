import { Capacitor } from '@capacitor/core';
import { Preferences } from '@capacitor/preferences';
import {
  NS, SESSION_KEY, LAST_IDENTITY_KEY, REMEMBERED_ACCOUNTS_KEY, WHATS_NEW_SEEN_KEY,
  SHOW_EVERYTHING_KEY, DASHBOARD_TAB_KEY, CUSTOMER_DUPLICATES_SEEN_KEY, PHOTO_SET_DEVICE_KEY,
} from './keys.js';
import { WEBSITE } from '../config/website.js';

// D17 — device state lives in the app's own NATIVE storage. Never localStorage, never
// IndexedDB: Android evicts WebView storage under pressure and a routine "clear data"
// tap wipes it, which is exactly the silent loss of unsent sales the release exists to
// prevent.
//
// The chosen mechanism is @capacitor/preferences — the same native, app-sandboxed
// store the auth token already uses (Android SharedPreferences underneath). What makes
// it hold 30 days of receipts (D9) rather than buckle under them is the layout: ONE
// KEY PER RECORD, never one growing JSON blob. A blob would be re-serialised and
// rewritten on every save and would tear if a write were interrupted mid-receipt; a
// key per record writes only the record that changed, and a torn write can lose at
// most that one key. Keys are enumerable (`Preferences.keys()`), so an ordered listing
// comes from sorting keys rather than from an index that could drift out of step with
// the records it indexes.
//
// Sizing: at the shop's volume, 30 days is on the order of a thousand receipts of a
// couple of KB each — low single-digit MB across a thousand-odd keys, well inside what
// SharedPreferences handles. If the local history ever outgrows that, D17's answer is
// a real native storage plugin (@capacitor-community/sqlite), never a fall back to
// WebView storage. This module is the seam for that swap: everything above it speaks
// only get/set/remove/keys, so replacing the backend is one file.
//
// Justification of record: docs/product/proposals/v2-5-offline-accessibility.md §D17.

const isNative = Capacitor.isNativePlatform();

// Local browser dev (`npm run dev`) has no native store, and D17 forbids reaching for
// the WebView one — that ban is about the production APK's WebView specifically
// (Android evicts it under pressure, "clear data" wipes it), not about a desktop
// browser tab that a developer controls. Round 2 Fix 3: without *some* persistence
// here, every reload during dev looked like a brand-new device to `station.js` and
// minted a fresh station number from the server — reproduced live as station
// numbers climbing past 40 from a single login. So dev prefers `window.localStorage`
// (same origin-scoped, per-tab-profile persistence Vite dev already relies on for
// the auth cookie's browser-only sibling path) and falls back to the in-memory map
// only when localStorage is unavailable or throws (private browsing, disabled
// storage, or the plain Node test runner). Test code forces the in-memory map via
// `__resetMemoryBackend()` regardless of what's available, so this never affects
// test isolation. Production is still the APK, where `preferencesBackend` is used
// unconditionally either way.
const memory = new Map();

const memoryBackend = {
  async get(key) { return memory.has(key) ? memory.get(key) : null; },
  async set(key, value) { memory.set(key, value); },
  async remove(key) { memory.delete(key); },
  async keys() { return [...memory.keys()]; },
};

const preferencesBackend = {
  async get(key) { const { value } = await Preferences.get({ key }); return value ?? null; },
  async set(key, value) { await Preferences.set({ key, value }); },
  async remove(key) { await Preferences.remove({ key }); },
  async keys() { const { keys } = await Preferences.keys(); return keys || []; },
};

// Kept on the website: the sign-in and account keys, and what this browser itself made
// or the person set on it (no server read in any of them): which "What's new" was
// shown, Settings' "Show everything", the Dashboard tab last open, the duplicate count
// already shown, and the browser's own id for holding a "To enter" set (ADR 0027,
// piece 3: a new id on every read would let go of the set it holds).
export const WEBSITE_KEPT_KEYS = Object.freeze([
  SESSION_KEY, LAST_IDENTITY_KEY, REMEMBERED_ACCOUNTS_KEY, WHATS_NEW_SEEN_KEY,
  SHOW_EVERYTHING_KEY, DASHBOARD_TAB_KEY, CUSTOMER_DUPLICATES_SEEN_KEY, PHOTO_SET_DEVICE_KEY,
]);
const keptOnWebsite = new Set(WEBSITE_KEPT_KEYS);

// The website's start, before anything reads or writes (ADR 0027): every copy an earlier
// website build left in this browser is removed straight from its storage, keeping only
// the keys above. Those builds kept the whole order history and the lists here, and a
// store's years of orders fill a browser's storage to the brim. A full storage refuses
// even the probe below, so this store used to fall back to memory: nothing it wrote
// outlasted a refresh — which "What's new" was shown, so it showed again on every
// refresh — and the start's own clean-up (removeWebsiteCopies) emptied memory, never the
// browser, so the storage stayed full for good. Done here, synchronously, the probe
// finds room. Returns how many keys it removed.
export function freeWebsiteStorage(ls) {
  const stale = [];
  try {
    for (let i = 0; i < ls.length; i++) {
      const k = ls.key(i);
      if (k && k.startsWith(NS) && !keptOnWebsite.has(k)) stale.push(k);
    }
    for (const k of stale) ls.removeItem(k);
  } catch {
    return 0;
  }
  return stale.length;
}

// `ls` and `website` are stand-ins for tests; left out, they read as the build does. The
// tablet build (website off) never takes the website step.
export function detectLocalStorageBackend(
  ls = typeof window === 'undefined' ? undefined : window.localStorage,
  { website: onWebsite = WEBSITE } = {},
) {
  if (!ls) return null;
  if (onWebsite) freeWebsiteStorage(ls);
  try {
    const probeKey = `${NS}__probe__`;
    ls.setItem(probeKey, '1');
    ls.removeItem(probeKey);
  } catch {
    return null;
  }
  return {
    async get(key) { try { return ls.getItem(key); } catch { return null; } },
    async set(key, value) { try { ls.setItem(key, value); } catch { /* quota/private-mode: degrade silently, same as an unreachable native store */ } },
    async remove(key) { try { ls.removeItem(key); } catch {} },
    async keys() {
      try {
        const out = [];
        for (let i = 0; i < ls.length; i++) {
          const k = ls.key(i);
          // Only ever return this store's own keys — localStorage is shared with
          // unrelated app state (authToken, activeProfile, preferred_ui, ...).
          if (k && k.startsWith(NS)) out.push(k);
        }
        return out;
      } catch { return []; }
    },
  };
}

const localStorageBackend = detectLocalStorageBackend();

let backend = isNative ? preferencesBackend : (localStorageBackend || memoryBackend);

// ADR 0027 — the website keeps no copies. A website page reads the server when it is
// opened and, when that read fails, says so and shows nothing old ("just no
// connection", the owner, 2026-12-17). So on the website this store writes nothing read
// from the server and reads nothing back: a key not kept below is never written, reads
// as absent, and is left out of `keys()`. Every writer in the app goes through here, so
// none can keep a copy, and none can bring back a copy an earlier build left (those are
// removed at the start, `removeWebsiteCopies`). The tablet build never takes this
// branch. Which keys are kept: WEBSITE_KEPT_KEYS, above.

let website = WEBSITE;
const blocked = (key) => website && !keptOnWebsite.has(key);

// Test seam only — lets a test drive the layer without Capacitor. Production code
// never calls this.
export function __setBackend(next) {
  backend = next || (isNative ? preferencesBackend : (localStorageBackend || memoryBackend));
}

export function __resetMemoryBackend() {
  memory.clear();
  backend = memoryBackend;
  website = WEBSITE;
}

// Test seam only — runs this store as the website build's (true) or the tablet's
// (false). The test loader reads the build switch as off, so a test turns it on here.
export function __setWebsiteStore(on) {
  website = Boolean(on);
}

/**
 * The website's start (ADR 0027): removes everything an earlier build kept in this
 * browser — lists, a customer's prices, the parked drafts, the back-office screens'
 * copies, the order history and its sync state — leaving only the keys kept above.
 * Does nothing in the tablet build. Returns how many keys it removed.
 */
export async function removeWebsiteCopies({ website: on = website } = {}) {
  if (!on) return 0;
  let removed = 0;
  for (const key of await backend.keys()) {
    if (!key.startsWith(NS) || keptOnWebsite.has(key)) continue;
    await backend.remove(key);
    removed += 1;
  }
  return removed;
}

// Test seam only — opts into the real (non-native) browser-dev default so a test can
// verify it actually persists to window.localStorage rather than the in-memory map
// every other test forces via __resetMemoryBackend() above.
export function __useLocalStorageBackendForTest() {
  if (!localStorageBackend) throw new Error('window.localStorage is unavailable in this test environment');
  backend = localStorageBackend;
}

export const nativeStore = {
  isNative,
  getString: async (key) => (blocked(key) ? null : backend.get(key)),
  setString: async (key, value) => { if (!blocked(key)) await backend.set(key, String(value)); },
  remove: (key) => backend.remove(key),
  keys: async () => (await backend.keys()).filter((k) => !blocked(k)),

  async getJson(key) {
    if (blocked(key)) return null;
    const raw = await backend.get(key);
    if (raw == null) return null;
    try {
      return JSON.parse(raw);
    } catch {
      // A record that cannot be parsed is corrupt, not absent. Do not delete it —
      // a silently dropped receipt is the failure mode this whole release is about.
      // Leave it in place for the attention list (piece 4) to surface.
      return null;
    }
  },

  async setJson(key, value) {
    if (blocked(key)) return;
    await backend.set(key, JSON.stringify(value));
  },

  async keysWithPrefix(prefix) {
    const all = (await backend.keys()).filter((k) => !blocked(k));
    return all.filter((k) => k.startsWith(prefix)).sort();
  },
};
