import { Capacitor, registerPlugin } from '@capacitor/core';

// The native PartnerKonnect screen: our own bridge, PartnerKonnectPlugin.java (beside
// TextReaderPlugin.java). It lays Coca-Cola's live PartnerKonnect site over the space
// the PartnerKonnect screen leaves for it, signs in with the login saved on this phone
// (encrypted by Android, behind the fingerprint or screen lock), and runs the page
// reader in the open page. The login itself never comes to this side: it is filled and
// stored by the native code only.
//
//   status({ userId })               → { saved, secure }
//   open({ userId, x, y, width, height })   the sign-in page, at that place (CSS pixels)
//   setBounds({ x, y, width, height }) · setVisible({ visible })
//   signInWithSaved()                → { started } | { cancelled } | { noLogin } | { unusable } | { failed }
//   typeDifferentLogin() · discardTypedLogin()
//   saveTypedLogin()                 → { saved } | { cancelled } | { nothing } | { needScreenLock } | { failed }
//   forgetLogin({ userId })
//   openStatement()
//   readStatement({ script }) · readOffsetting({ script })  → { json }
//   close() · signOut()
// Events: 'page' { kind }, 'signIn' { result, replacing? }, 'loadError' { kind }.
//
// Off the device (a browser during development, the test runner) there is no screen;
// `portalAvailable()` says so. Tests put a fake in with __setPortal.

const native = registerPlugin('PartnerKonnect');

let override = null;

/** Tests only: a stand-in with the same methods. Pass null to reset. */
export function __setPortal(fake) { override = fake; }

const portal = () => override || native;

export function portalAvailable() {
  return Boolean(override) || Capacitor.isNativePlatform();
}

const uid = (userId) => (userId === null || userId === undefined ? null : String(userId));

export const portalStatus = (userId) => portal().status({ userId: uid(userId) });
export const openPortal = (userId, rect) => portal().open({ userId: uid(userId), ...rect });
export const setPortalBounds = (rect) => portal().setBounds(rect);
export const setPortalVisible = (visible) => portal().setVisible({ visible });
export const signInWithSaved = () => portal().signInWithSaved({});
export const typeDifferentLogin = () => portal().typeDifferentLogin({});
export const saveTypedLogin = () => portal().saveTypedLogin({});
export const discardTypedLogin = () => portal().discardTypedLogin({});
export const forgetSavedLogin = (userId) => portal().forgetLogin({ userId: uid(userId) });
export const openStatement = () => portal().openStatement({});
export const closePortal = () => portal().close({});

export async function readStatementPage(script) {
  const out = await portal().readStatement({ script });
  return JSON.parse(out.json);
}

export async function readOffsettingPage(script) {
  const out = await portal().readOffsetting({ script });
  return JSON.parse(out.json);
}

/** Listen to the screen's events; returns the function that stops listening. */
export function onPortal(event, fn) {
  let handle = null;
  let stopped = false;
  Promise.resolve(portal().addListener(event, fn)).then((h) => {
    if (stopped) h?.remove?.(); else handle = h;
  }).catch(() => {});
  return () => {
    stopped = true;
    handle?.remove?.();
  };
}

/** Is a PartnerKonnect login saved for this user on this phone? (Settings' Forget line.) */
export async function hasSavedLogin(userId) {
  if (!portalAvailable() || userId === null || userId === undefined) return false;
  try {
    return Boolean((await portalStatus(userId))?.saved);
  } catch {
    return false;
  }
}

/** Signing out of Leyble Hub signs out of PartnerKonnect in the app too. */
export async function signOutOfPortal() {
  if (!portalAvailable()) return;
  try { await portal().signOut({}); } catch { /* nothing open */ }
}
