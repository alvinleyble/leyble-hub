import { ensureStationRegistered, getReceiptIdentity } from './station.js';
import { drainOutbox, waitingCount } from './outbox.js';
import { resetOfflineAdvisory } from './advisory.js';
import { nativeStore } from './nativeStore.js';
import { runSync, removeStoredOrderHistory } from './sync.js';
import { loadCatalogue } from './catalogue.js';
import { screenProductMutations } from './productMutations.js';
import { startForegroundOrderSync, stopForegroundOrderSync } from './foregroundOrderSync.js';
import { startStuckRecordCleanup } from './stuckRecordCleanup.js';
import { runSecondReadings } from './secondReadings.js';
import { runPhotoSets } from './photoSets.js';
import { runReadAhead } from './readAhead.js';
import { WEBSITE } from '../config/website.js';

// The V2.5 offline core's entry point. startOfflineCore() itself runs unconditionally
// (G30); individual UI surfaces (the marker, orderRef's receipt-number display) still
// read VITE_V25_OFFLINE_CORE on their own to decide what to show.

export * from './station.js';
export * from './outbox.js';
export * from './receiptHistory.js';
export * from './receiptNumbers.js';
export * from './posSave.js';
export * from './parkedOrders.js';
export * from './catalogue.js';
export * from './advisory.js';
export * from './status.js';
export * from './drainNotifier.js';
export * from './sync.js';
export * from './foregroundOrderSync.js';
export * from './queuedCustomers.js';
export * from './queuedPersonnel.js';
export * from './backOfficeCache.js';
export * from './reconcile.js';
export * from './productMutations.js';
export * from './deliveries.js';
export { nativeStore } from './nativeStore.js';

const DRAIN_INTERVAL_MS = 30_000;

// How often a device that already has what it needs re-asks the server anyway. Only ever
// costs one small request, and it keeps the device's `last_seen_at` honest for a tablet
// left running for days — which is the only way anyone can tell which physical device a
// letter belongs to now that there is no Devices screen to ask.
const RECONFIRM_INTERVAL_MS = 10 * 60_000;

let timer = null;
let lastConfirmedAt = 0;
let lifecycleGeneration = 0;

// What a start and a reconnect bring up to date. A tablet syncs (Slice 3.2): its first
// setup, then deltas. The website (ADR 0027 #15) has no first setup and keeps no order
// history, so all it does is refresh the held catalogue copy the way that sync used to,
// in the background, with nothing waiting on it.
function bringUpToDate(trigger, website) {
  if (website) return loadCatalogue().catch(() => {});
  return runSync({ trigger }).catch(() => {});
}

/**
 * Called once the user is signed in and a profile is chosen.
 *
 * Allocates this person's device letter if they do not hold one on this device yet
 * (ADR 0017 #2), kicks off this login's sync (Slice 3.2), and starts the background
 * drain. Registration failing is not an error worth surfacing here: a device that is
 * offline simply has not registered yet, and a brand-new device installed during an
 * outage cannot issue receipts at all — an accepted corner, covered by paper.
 *
 * G30 — Unconditional Engine Boot. Registration and the drain loop run in every
 * standard build, not only ones compiled with VITE_V25_OFFLINE_CORE=on: V1's rehosted
 * OrderCreateModal calls saveOrderLocalFirst() unconditionally (G27), so the engine
 * that actually issues receipt numbers and drains the outbox must be running
 * unconditionally too, in production Android builds included — the release switch
 * left gates UI surfaces (the marker, orderRef's display fallback), not the engine.
 */
export async function startOfflineCore({ label, website = WEBSITE } = {}) {
  const generation = ++lifecycleGeneration;
  // G30 — Android Production Guard. A dev-only label (e.g. "dev — <hostname>") must
  // never reach a real station registration on a native Capacitor tablet — its WebView
  // origin is https://localhost, so an unguarded label would mislabel or clobber a
  // real store station's name. Labelling is a desktop-dev-only convenience (G2).
  const effectiveLabel = nativeStore.isNative ? undefined : label;

  // ADR 0027 — the website is never a station: it skips registration here and in the
  // retry loop below, so it never asks POST /stations/register for a device letter.
  if (!website) {
    try {
      await ensureStationRegistered({ label: effectiveLabel });
      lastConfirmedAt = Date.now();
    } catch {
      // Offline, or the server refused. Retried on the next start and by the drain loop.
    }
  }
  // React StrictMode and logout can stop this async start while registration is in
  // flight. Never let an obsolete continuation resurrect app-wide timers afterwards.
  if (generation !== lifecycleGeneration) return { enabled: false, waiting: 0 };

  // ADR 0020 — the removal of five stuck attention records on three named devices: a
  // pass at every start, and another whenever a drain moves a record to Needs attention.
  // Placed after registration so a device that has only just learned its own code still
  // gets it; not awaited, so it never holds up the start. A pass does nothing on any
  // other device, before the device knows its code, or once the five are gone.
  startStuckRecordCleanup().catch(() => {});

  // ADR 0015 §4 replaced V2.5 D9's rolling 30-day window with "no age limit", so
  // pruneReceipts() is deliberately NOT called here any more — this is the line that
  // would otherwise delete the history the sync below spends its first setup pulling.
  //
  // Slice 3.2 — sync on login. Fire-and-forget: the app is not held up by it (a first
  // setup gates only its own reference pull, via useSyncGate in App.jsx), and a device
  // with no line yet simply syncs nothing and tries again on the next reconnect.
  bringUpToDate('login', website);
  if (website) {
    // ADR 0027 #15 — a browser that ran the first setup before the website stopped having
    // one: what it stored is removed. Nothing reads it, so nothing waits on this.
    removeStoredOrderHistory().catch(() => {});
  } else {
    // ADR 0019 — app-wide, orders-only foreground delta. This starts at the signed-in
    // shell, so Inventory/Customers/etc. stay just as aware as the Orders screen.
    startForegroundOrderSync();
  }

  async function runDrainPass() {
    try {
      // ADR 0015 §6 — nothing guarded is sent unscreened. A queued stock count or
      // price edit is checked against the server first, and any value another tablet
      // corrected in the meantime is lifted out into a question for a human rather
      // than quietly overwriting theirs. Offline this is a no-op and everything
      // simply stays queued.
      await screenProductMutations().catch(() => {});
      const res = await drainOutbox();
      if (res && res.sent > 0) resetOfflineAdvisory();
    } catch {}
    // Photos of papers waiting to go to the server, and their second readings
    // (secondReadings.js): sent by themselves once the line is back. Not awaited — a
    // reading takes a while, and nothing else here waits on it.
    runSecondReadings().catch(() => {});
    // "To enter": photos taken here and not on the server yet, and sets closed here
    // (photoSets.js) — sent the same way.
    runPhotoSets().catch(() => {});
    // "To enter" read while it waits (readAhead.js): each set whose photos are all in is
    // downloaded and read here, so opening it shows its reading at once.
    runReadAhead().catch(() => {});
  }

  if (!timer && typeof setInterval === 'function') {
    timer = setInterval(() => {
      // Registration is retried here too, on every tick, until the SIGNED-IN PERSON
      // holds a device letter (ADR 0017 #2). Gating that retry on "can this device issue
      // anything at all" instead would leave a real gap during the switchover window: a
      // tablet still carrying a pre-letter number can sell the moment someone signs in,
      // but it sells under a number that belongs to whoever that device was set up for —
      // so a sign-in whose registration call did not get through would put Josie's sales
      // out under Luis's number until the slow re-confirm below came round.
      //
      // Once the letter is held, the slow cadence takes over. There is nothing urgent
      // left to learn from the server — a letter is permanent and no admin action can
      // move it — so this is only the keep-alive described on RECONFIRM_INTERVAL_MS.
      (website ? Promise.resolve(null) : getReceiptIdentity()
        .then((identity) => {
          if (!identity) return ensureStationRegistered({ label: effectiveLabel });
          if (Date.now() - lastConfirmedAt < RECONFIRM_INTERVAL_MS) return null;
          return ensureStationRegistered({ label: effectiveLabel })
            .then((station) => { lastConfirmedAt = Date.now(); return station; });
        }))
        .catch(() => {})
        .then(runDrainPass)
        .catch(() => {});
    }, DRAIN_INTERVAL_MS);
    // G30 — Node Test Liveness: without unref(), this interval keeps `node --test`
    // runners alive indefinitely. No-op in a browser (timer is a plain number there).
    timer.unref?.();
  }

  // Nudge the drain whenever the browser/WebView says the line is back, rather than
  // waiting out the interval — and check in for anything that changed elsewhere while
  // we were blind. runSync throttles the reconnect trigger itself (Slice 3.2): a link
  // that flaps fires `online` repeatedly, and two of those inside 90s must cost one
  // sync, not two.
  if (typeof window !== 'undefined' && !startOfflineCore.listening) {
    startOfflineCore.listening = true;
    window.addEventListener('online', () => {
      runDrainPass();
      bringUpToDate('reconnect', website);
    });
  }

  return { enabled: true, waiting: await waitingCount() };
}

export function stopOfflineCore() {
  lifecycleGeneration += 1;
  if (timer) { clearInterval(timer); timer = null; }
  stopForegroundOrderSync();
  lastConfirmedAt = 0;
}
