import { nativeStore } from '../offline/nativeStore.js';
import { WHATS_NEW_SEEN_KEY } from '../offline/keys.js';

// Which showcase each account has been shown on this device (ADR 0025, decision 1).
//
// `{ [account]: showcaseId }` in the device's own storage (ADR 0007), never on the
// server: a person sees a showcase once on each device they sign in on, and that has to
// hold with no connection. Only the latest showcase exists (decision 2), so one id per
// account is all there is to remember. Kept through sign-out and account switching —
// it is device state, like the remembered accounts beside it.

export function accountKey(user) {
  if (!user) return null;
  const key = user.id ?? user.email;
  return key === undefined || key === null || key === '' ? null : String(key);
}

async function readSeen() {
  const value = await nativeStore.getJson(WHATS_NEW_SEEN_KEY).catch(() => null);
  return value && typeof value === 'object' ? value : {};
}

export async function hasSeenShowcase(user, showcaseId) {
  const key = accountKey(user);
  if (!key || !showcaseId) return true;
  return (await readSeen())[key] === showcaseId;
}

export async function markShowcaseSeen(user, showcaseId) {
  const key = accountKey(user);
  if (!key || !showcaseId) return;
  const seen = await readSeen();
  if (seen[key] === showcaseId) return;
  await nativeStore.setJson(WHATS_NEW_SEEN_KEY, { ...seen, [key]: showcaseId });
}
