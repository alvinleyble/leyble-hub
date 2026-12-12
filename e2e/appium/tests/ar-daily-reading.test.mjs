// The AR daily reading, on one device, against the MADE-UP AR (fixtures/partnerkonnect-site.mjs)
// and one throwaway LOCAL backend started with a throwaway AR_LOGIN_SECRET and
//   AR_TEST_ORIGINS=http://127.0.0.1:18007,http://127.0.0.1:18443
// so the server's own reading goes to the made-up site. Never the real AR, never a real login.
//
// Settings > AR daily reading: no login saved → a made-up login the site refuses is said
// in Settings, and the failed day shows in the Needs Attention details → the right login
// reads at once, and the AR sheet shows the reading without the AR screen ever opening →
// a sign-in page that is not as expected is a failed day of its own kind. The typed
// login is never in the phone's log.
//
//   DEVICE_UDID=emulator-5556 TEST_API_URL=http://localhost:3000 PK_SITE=http://localhost:18443 \
//     TEST_OUTPUT_DIR=/tmp/ard SHOT_PREFIX=phone npm run test:ar-daily-reading
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createDriver, switchToWebview, assert } from '../helpers/driver.js';
import { loginAs, navigateTo, showEverything } from '../helpers/auth.js';
import { clickTestId, waitForTestId, setInputValue } from '../helpers/ui.js';
import { TEST_USER, TEST_PASSWORD } from '../fixtures/partnerkonnect-login.mjs';

const serial = process.env.DEVICE_UDID || 'emulator-5556';
const apiBase = process.env.TEST_API_URL;
const site = process.env.PK_SITE || 'http://localhost:18443';
const output = process.env.TEST_OUTPUT_DIR;
const prefix = process.env.SHOT_PREFIX || 'phone';
const password = process.env.LOGIN_PASSWORD || 'leyble123';
const WRONG = 'Not-The-Made-Up-0000';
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
const siteState = async () => (await fetch(`${site}/__test/state`)).json();
async function siteConfig(body) {
  await fetch(`${site}/__test/config`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

let token;
async function api(method, p) {
  const res = await fetch(`${apiBase}/api/v1${p}`, { method, headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`${method} ${p}: ${res.status}`);
  return res.json();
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
const tone = (driver) => driver.execute(() => document.querySelector('[data-testid="status-light"]')?.dataset.tone || null);
async function waitTone(driver, want) {
  await driver.waitUntil(async () => (await tone(driver)) === want,
    { timeout: 20000, interval: 1000, timeoutMsg: `the status light never turned ${want}` });
}
const scrollTo = (driver, id) => driver.execute((tid) => document.querySelector(`[data-testid="${tid}"]`)?.scrollIntoView({ block: 'center' }), id);

async function typeAndSave(driver, user, pass) {
  await setInputValue(driver, 'settings-ar-daily-user', user);
  await setInputValue(driver, 'settings-ar-daily-password', pass);
  await pause(500);
  await clickTestId(driver, 'settings-ar-daily-save');
}

async function openAttention(driver) {
  await clickTestId(driver, 'status-light');
  await waitForTestId(driver, 'attention-ar-daily');
}
async function closeAttention(driver) {
  await driver.execute(() => document.querySelector('[aria-labelledby="attention-list-title"] [aria-label="Close"]')?.click());
  await pause(800);
}

async function run() {
  await mkdir(`${output}/screenshots`, { recursive: true });
  const login = await fetch(`${apiBase}/api/v1/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'alvin@leyblestore.com', password }),
  });
  token = (await login.json()).token;
  if (!token) throw new Error(`Observer login failed: ${login.status}`);
  const status = await api('GET', '/partnerkonnect/daily');
  if (!status.available) throw new Error(`the local backend has no daily reading (${status.reason}): start it with AR_LOGIN_SECRET and AR_TEST_ORIGINS`);
  await api('DELETE', '/partnerkonnect/daily/login');
  await siteConfig({ password: TEST_PASSWORD, statement: 'normal', reset: true });
  adb('logcat', '-c');

  const driver = await createDriver({ udid: serial });
  try {
    await switchToWebview(driver);
    await loginAs(driver, { email: 'josie@leyblestore.com', password });
    await showEverything(driver);

    // ── No login saved ────────────────────────────────────────────────────────
    await waitText(driver, 'settings-ar-daily-state', /^No login saved$/);
    await scrollTo(driver, 'settings-ar-daily');
    await pause(800);
    await shot('01-settings-none-saved');

    // ── A login the AR refuses ────────────────────────────────────────────────
    await typeAndSave(driver, TEST_USER, WRONG);
    await waitText(driver, 'settings-ar-daily-state', /^The AR refused this login\. Check it on the AR's own page, then type it again\.$/);
    const typed = await driver.execute(() => [...document.querySelectorAll('input')].map((i) => i.value).join('|'));
    assert(!typed.includes(WRONG) && !typed.includes(TEST_USER), 'what was typed is gone from the screen');
    let state = await siteState();
    assert(state.signIns.length === 1 && !state.signIns[0].ok, 'the server signed in once, and was refused');
    await scrollTo(driver, 'settings-ar-daily');
    await pause(800);
    await shot('02-settings-refused');
    await waitTone(driver, 'red');
    await openAttention(driver);
    const refusedLine = await waitText(driver, 'attention-ar-daily-line', /^[A-Z][a-z]{2}, [A-Z][a-z]{2} \d{1,2}: the daily reading has stopped \(the AR refused the password\)\. Type the AR login again in Settings, AR daily reading$/);
    assert(true, `Needs Attention: "${refusedLine}"`);
    await shot('03-attention-refused');
    await closeAttention(driver);

    // ── The right login: read at once, onto the AR sheet ──────────────────────
    await typeAndSave(driver, TEST_USER, TEST_PASSWORD);
    await waitText(driver, 'settings-ar-daily-state', /^Login saved .+ by Josie$/, 45000);
    await waitText(driver, 'settings-ar-daily-latest', /^Read /, 45000);
    await waitTone(driver, 'green').catch(async () => assert((await tone(driver)) !== 'red', 'the light is no longer red'));
    state = await siteState();
    assert(state.signIns.length === 2 && state.signIns[1].ok, 'signed in once more, and read');
    assert(state.signOuts >= 1, 'and signed out');
    const reading = (await api('GET', '/partnerkonnect/readings/latest')).reading;
    assert(reading?.read_by_server === true && reading.outcome === 'read', 'the reading is the server\'s own');
    assert(!JSON.stringify(await api('GET', '/partnerkonnect/daily')).includes(TEST_PASSWORD), 'the server never sends the login back');
    await scrollTo(driver, 'settings-ar-daily');
    await pause(800);
    await shot('04-settings-read');

    await navigateTo(driver, 'incoming');
    const line = await waitText(driver, 'incoming-ar-not-entered',
      /^\d+ bills? on the AR (has|have) no papers yet · daily reading of [A-Z][a-z]{2} \d{1,2}, \d{4}$/, 30000);
    assert(true, `the AR sheet, with the AR screen never opened: "${line}"`);
    await shot('05-sheet-daily-reading');

    // ── A sign-in page that is not as expected: a failed day of its own kind ──
    await siteConfig({ signInPage: 'changed' });
    await navigateTo(driver, 'settings');
    await clickTestId(driver, 'settings-ar-daily-replace');
    const posts = (await siteState()).posts.length;
    await typeAndSave(driver, TEST_USER, TEST_PASSWORD);
    await waitText(driver, 'settings-ar-daily-latest', /: the AR's page was not as expected$/, 45000);
    assert((await siteState()).posts.length === posts, 'nothing posted to a sign-in page the app does not know');
    await waitText(driver, 'settings-ar-daily-state', /^Login saved /);
    await waitTone(driver, 'red');
    await openAttention(driver);
    await waitText(driver, 'attention-ar-daily-line', /: the AR's page was not as expected$/);
    await shot('06-attention-page');
    await closeAttention(driver);
    await siteConfig({ reset: true, password: TEST_PASSWORD });

    // ── Nothing of the login in the phone's log ───────────────────────────────
    const log = adb('logcat', '-d');
    assert(!log.includes(TEST_PASSWORD) && !log.includes(WRONG), 'the made-up passwords are nowhere in the phone\'s log');
    assert(!log.includes(TEST_USER), 'nor the made-up user ID');
  } finally {
    await api('DELETE', '/partnerkonnect/daily/login').catch(() => {});
    await driver.deleteSession();
  }
}

run().then(() => { console.log('ar-daily-reading: all passed'); }, (err) => { console.error(err); process.exit(1); });
