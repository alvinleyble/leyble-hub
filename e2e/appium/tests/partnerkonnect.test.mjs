// PartnerKonnect inside the app, on one device, against a MADE-UP PartnerKonnect
// (fixtures/partnerkonnect-site.mjs) and one throwaway LOCAL backend. Never the real
// PartnerKonnect: the debug APK must be built with
//   PK_TEST_LOGIN_ORIGIN=http://10.0.2.2:18007 PK_TEST_APP_ORIGIN=http://10.0.2.2:18443
// and the device needs a PIN and an enrolled emulator fingerprint (README).
//
// Sign in by typing on the made-up site's own page → save it (fingerprint) → open the
// statement: it is read by itself and saved with the Offsetting Summary → close the
// screen (signed out) → sign in with one tap and the fingerprint → the statement is read
// again. Then: a saved login the site turns down is forgotten and never submitted again;
// a statement whose header changed is "Couldn't read the statement"; Settings forgets a
// saved login; and the invented password never appears in the phone's log.
// With PK_NO_LOCK=1 (run after removing the PIN) it checks only the no-screen-lock line.
//
//   DEVICE_UDID=emulator-5556 TEST_API_URL=http://localhost:3000 PK_SITE=http://localhost:18443 \
//     TEST_OUTPUT_DIR=/tmp/pk SHOT_PREFIX=phone npm run test:partnerkonnect
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createDriver, switchToWebview, assert } from '../helpers/driver.js';
import { loginAs, navigateTo, showEverything } from '../helpers/auth.js';
import { clickTestId, waitForTestId } from '../helpers/ui.js';
import { TEST_USER, TEST_PASSWORD } from '../fixtures/partnerkonnect-login.mjs';

const serial = process.env.DEVICE_UDID || 'emulator-5556';
const apiBase = process.env.TEST_API_URL;
const site = process.env.PK_SITE || 'http://localhost:18443';
const output = process.env.TEST_OUTPUT_DIR;
const prefix = process.env.SHOT_PREFIX || 'phone';
const password = process.env.LOGIN_PASSWORD || 'leyble123';
const noLock = process.env.PK_NO_LOCK === '1';
if (!['emulator-5556', 'emulator-5558'].includes(serial)) throw new Error('DEVICE_UDID must be a dedicated test emulator (emulator-5556 or emulator-5558).');
if (!apiBase || !['localhost', '127.0.0.1'].includes(new URL(apiBase).hostname)) throw new Error('TEST_API_URL must point at the throwaway localhost backend.');
if (!['localhost', '127.0.0.1'].includes(new URL(site).hostname)) throw new Error('PK_SITE must be the made-up site on localhost.');
if (!output) throw new Error('TEST_OUTPUT_DIR is required.');

const adb = (...args) => execFileSync('adb', ['-s', serial, ...args], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

async function shot(name) {
  const png = execFileSync('adb', ['-s', serial, 'exec-out', 'screencap', '-p'], { maxBuffer: 64 * 1024 * 1024 });
  await writeFile(`${output}/screenshots/${prefix}-${name}.png`, png);
}

async function siteState() {
  return (await fetch(`${site}/__test/state`)).json();
}
async function siteConfig(body) {
  await fetch(`${site}/__test/config`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

let token;
async function api(p) {
  const res = await fetch(`${apiBase}/api/v1${p}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`GET ${p}: ${res.status}`);
  return res.json();
}

// The app's own page, and the made-up PartnerKonnect page in the screen's WebView, are
// two windows of the same WebView context.
let appWindow;
async function inPortal(driver, fn) {
  let found = null;
  await driver.waitUntil(async () => {
    for (const h of await driver.getWindowHandles()) {
      if (h === appWindow) continue;
      await driver.switchToWindow(h);
      const url = await driver.getUrl().catch(() => '');
      if (/:18007\/login\.aspx/i.test(url)) { found = h; return true; }
    }
    await driver.switchToWindow(appWindow);
    return false;
  }, { timeout: 30000, interval: 1500, timeoutMsg: 'the made-up PartnerKonnect sign-in page never showed in the screen' });
  try {
    return await fn();
  } finally {
    await driver.switchToWindow(appWindow);
  }
}

/** The person types the login on PartnerKonnect's own page and presses Submit. */
async function typeLogin(driver, user = TEST_USER, pass = TEST_PASSWORD) {
  await inPortal(driver, async () => {
    const u = await driver.$('#txtUserID');
    await u.waitForExist({ timeout: 15000 });
    await u.setValue(user);
    await (await driver.$('#txtPassword')).setValue(pass);
    await pause(800);
    await (await driver.$('#btnSubmit')).click();
  });
}

/** The fingerprint, on the system prompt. */
async function fingerprint() {
  await pause(2500);
  adb('emu', 'finger', 'touch', '1');
  await pause(2500);
}

const textOf = (driver, id) => driver.execute((tid) => {
  const n = [...document.querySelectorAll(`[data-testid="${tid}"]`)].find((x) => x.getBoundingClientRect().height > 0);
  return n ? n.textContent : null;
}, id);

async function waitText(driver, id, pattern, timeout = 30000) {
  let last = null;
  await driver.waitUntil(async () => {
    last = await textOf(driver, id);
    return last !== null && pattern.test(last);
  }, { timeout, interval: 1000, timeoutMsg: `${id} never read ${pattern} (last: ${last})` });
  return last;
}

async function openScreen(driver) {
  await clickTestId(driver, 'partnerkonnect-open');
  await waitForTestId(driver, 'pk-screen');
  await pause(3000);
}
async function closeScreen(driver) {
  await clickTestId(driver, 'pk-close');
  await driver.waitUntil(async () => (await textOf(driver, 'pk-screen')) === null, { timeout: 10000 });
}

async function run() {
  await mkdir(`${output}/screenshots`, { recursive: true });
  const login = await fetch(`${apiBase}/api/v1/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'alvin@leyblestore.com', password }),
  });
  token = (await login.json()).token;
  if (!token) throw new Error(`Observer login failed: ${login.status}`);
  await siteConfig({ password: TEST_PASSWORD, statement: 'normal', reset: true });
  adb('logcat', '-c');

  const driver = await createDriver({ udid: serial });
  try {
    await switchToWebview(driver);
    appWindow = await driver.getWindowHandle();
    await driver.waitUntil(() => driver.execute(() => Boolean(
      document.querySelector('input[type="email"]') || document.querySelector('[data-testid="nav-link-dashboard"]')
    )), { timeout: 60000, interval: 2000, timeoutMsg: 'the app did not paint its login or Dashboard route' });
    await loginAs(driver, { email: 'josie@leyblestore.com', password });
    await showEverything(driver);
    await navigateTo(driver, 'incoming');
    await waitForTestId(driver, 'partnerkonnect-open');
    await shot('01-incoming-button');

    if (noLock) {
      await openScreen(driver);
      await typeLogin(driver);
      await waitText(driver, 'pk-no-lock', /Set a screen lock on this phone to use one-tap sign-in\./);
      assert(true, 'no screen lock: no offer to save, and the line saying why');
      await shot('05-no-screen-lock');
      await closeScreen(driver);
      return;
    }

    // ── Typed, then saved ───────────────────────────────────────────────────
    await openScreen(driver);
    await shot('02-screen-type-hint');
    await typeLogin(driver);
    await waitText(driver, 'pk-save-question', /Save this login for one-tap sign-in on this phone\?/);
    assert(true, 'a typed login that worked asks to be saved');
    await shot('03-save-question');
    await clickTestId(driver, 'pk-save');
    await fingerprint();
    await driver.waitUntil(async () => (await textOf(driver, 'pk-save-question')) === null,
      { timeout: 20000, timeoutMsg: 'the save question stayed after the fingerprint' });
    assert(true, 'saved with the fingerprint');

    // ── The statement, read by itself ─────────────────────────────────────────
    await clickTestId(driver, 'pk-open-statement');
    const line = await waitText(driver, 'pk-reading-line', /^Read \d{1,2}:\d{2} [AP]M · 8 lines · 3 offsetting records$/, 45000);
    assert(true, `the reading line: "${line}"`);
    await shot('06-reading-line');
    const latest = (await api('/partnerkonnect/readings/latest')).reading;
    assert(latest.outcome === 'read' && latest.document_count === 8, 'the server holds the reading: 8 lines');
    assert(latest.offsetting_outcome === 'all' && latest.offsetting_record_count === 3, 'and the 3 offsetting records');
    assert(latest.read_by_name === 'Josie', 'read by the signed-in Leyble Hub user');
    assert(!JSON.stringify(latest).includes(TEST_PASSWORD), 'the reading carries nothing of the login');
    await clickTestId(driver, 'pk-reading-line');
    await waitForTestId(driver, 'pk-read-view');
    await pause(1000);
    await shot('07-what-was-read');
    await driver.execute(() => document.querySelector('[data-testid="pk-read-offset"]')?.scrollIntoView({ block: 'center' }));
    await pause(800);
    await shot('07b-offsetting-records-read');
    await clickTestId(driver, 'pk-read-back');

    // ── Close: signed out ─────────────────────────────────────────────────────
    await closeScreen(driver);
    let before = (await siteState()).requests.length;
    await openScreen(driver);
    await waitForTestId(driver, 'pk-sign-in');
    const firstLoad = (await siteState()).requests.slice(before).find((r) => /login\.aspx/i.test(r.path));
    assert(firstLoad && firstLoad.session === 'none', 'reopened on the sign-in page with no PartnerKonnect session left');
    assert(/Uses your fingerprint or screen lock/.test(await textOf(driver, 'pk-one-tap')), 'the one-tap button and its small print');
    await shot('04-one-tap-button');

    // ── One tap and the fingerprint ───────────────────────────────────────────
    let signIns = (await siteState()).signIns.length;
    await clickTestId(driver, 'pk-sign-in');
    await fingerprint();
    await waitText(driver, 'pk-reading-line', /^Read .* · 8 lines · 3 offsetting records$/, 45000);
    let after = (await siteState()).signIns;
    assert(after.length === signIns + 1 && after.at(-1).ok, 'one tap: one sign-in, and it worked; the statement was read');

    // ── A saved login that is turned down ─────────────────────────────────────
    await closeScreen(driver);
    await siteConfig({ password: 'Changed-Elsewhere-0000' });
    await openScreen(driver);
    signIns = (await siteState()).signIns.length;
    await clickTestId(driver, 'pk-sign-in');
    await fingerprint();
    await waitText(driver, 'pk-saved-failed', /The saved login did not work and was forgotten/);
    await pause(6000);
    after = (await siteState()).signIns;
    assert(after.length === signIns + 1 && !after.at(-1).ok, 'turned down once, and never submitted again by itself');
    assert((await textOf(driver, 'pk-sign-in')) === null, 'no one-tap button: the saved login is gone');
    await shot('08-saved-login-failed');
    await closeScreen(driver);
    await openScreen(driver);
    assert((await textOf(driver, 'pk-sign-in')) === null, 'still gone after reopening');

    // ── A statement that does not read ────────────────────────────────────────
    await siteConfig({ password: TEST_PASSWORD, statement: 'changed-header' });
    await typeLogin(driver);
    await waitText(driver, 'pk-save-question', /Save this login/);
    await clickTestId(driver, 'pk-not-now');
    await clickTestId(driver, 'pk-open-statement');
    await waitText(driver, 'pk-reading-line', /Couldn't read the statement/, 45000);
    const failed = (await api('/partnerkonnect/readings/latest')).reading;
    assert(failed.outcome === 'failed' && failed.document_count === 0, 'a changed header: no documents kept, the reason kept');
    await shot('09-could-not-read');
    await closeScreen(driver);

    // ── Settings forgets a saved login ────────────────────────────────────────
    await siteConfig({ statement: 'normal' });
    await openScreen(driver);
    await typeLogin(driver);
    await waitText(driver, 'pk-save-question', /Save this login/);
    await clickTestId(driver, 'pk-save');
    await fingerprint();
    await closeScreen(driver);
    await navigateTo(driver, 'settings');
    await waitText(driver, 'settings-pk-forget', /Forget the saved PartnerKonnect login/);
    await driver.execute(() => document.querySelector('[data-testid="settings-pk-forget"]')?.scrollIntoView({ block: 'center' }));
    await pause(800);
    await shot('10-settings-forget');
    await clickTestId(driver, 'settings-pk-forget');
    await driver.waitUntil(async () => (await textOf(driver, 'settings-pk-forget')) === null, { timeout: 10000 });
    assert(true, 'Settings forgot the saved login');

    // ── Nothing about the login in the phone's log ────────────────────────────
    const log = adb('logcat', '-d');
    assert(!log.includes(TEST_PASSWORD), 'the invented password is nowhere in the phone\'s log');
    assert(!log.includes(TEST_USER), 'nor the invented USER ID');
  } finally {
    await driver.deleteSession();
  }
}

run().then(() => { console.log('partnerkonnect: all passed'); }, (err) => { console.error(err); process.exit(1); });
