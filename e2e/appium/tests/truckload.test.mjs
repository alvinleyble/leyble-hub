// Incoming truckloads on two real devices against one throwaway LOCAL backend: the phone
// and the tablet each type one SIV of the same truck from the Incoming list, both with no
// connection. Neither starts a truckload: each SIV starts the truckload of its Load No on
// its own device. Once both sync they must be ONE truckload (joined by its Load No,
// leading zeros ignored) with each SIV's stock added once.
//
// Needs: an invented article match already remembered for TEST_ARTICLE_NO (any SIV
// entered with it once). Never point this at
// a shared or production database.
import { execFileSync } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createDriver, switchToWebview, assert } from '../helpers/driver.js';
import { loginAs, navigateTo, showEverything } from '../helpers/auth.js';
import { clickTestId, setInputValue, waitForTestId } from '../helpers/ui.js';

const serials = [process.env.DEVICE_A_UDID, process.env.DEVICE_B_UDID];
const apiBase = process.env.TEST_API_URL;
const output = process.env.TEST_OUTPUT_DIR;
const password = process.env.LOGIN_PASSWORD || 'leyble123';
const article = process.env.TEST_ARTICLE_NO;
if (serials[0] !== 'emulator-5556' || serials[1] !== 'emulator-5558') throw new Error('Set DEVICE_A_UDID=emulator-5556 DEVICE_B_UDID=emulator-5558 (dedicated test devices only).');
if (!apiBase || !['localhost', '127.0.0.1'].includes(new URL(apiBase).hostname)) throw new Error('TEST_API_URL must point at the throwaway localhost backend.');
if (!output) throw new Error('TEST_OUTPUT_DIR is required.');
if (!article) throw new Error('TEST_ARTICLE_NO is required (an article number with a remembered match).');
const adb = process.env.ANDROID_HOME ? `${process.env.ANDROID_HOME}/platform-tools/adb` : 'adb';

// Invented numbers, different on every run.
const seq = String(Date.now()).slice(-5);
const loadNo = `9${seq}`;
const deliveryNos = [`8${seq}1`, `8${seq}2`];
let token;

function connection(index, enabled) {
  execFileSync(adb, ['-s', serials[index], 'shell', 'svc', 'wifi', enabled ? 'enable' : 'disable']);
  const phoneService = execFileSync(adb, ['-s', serials[index], 'shell', 'service', 'check', 'phone'], { encoding: 'utf8' });
  if (phoneService.includes(': found')) execFileSync(adb, ['-s', serials[index], 'shell', 'svc', 'data', enabled ? 'enable' : 'disable']);
}
async function api(path) {
  const res = await fetch(`${apiBase}/api/v1${path}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json();
}
async function deviceRecords(driver) {
  return driver.executeAsync((done) => {
    const preferences = window.Capacitor.Plugins.Preferences;
    preferences.keys().then(async ({ keys }) => {
      const values = await Promise.all(keys.filter(k => /^v25\.outbox\.\d+$/.test(k)).map(async key => JSON.parse((await preferences.get({ key })).value)));
      done(values);
    }).catch(err => done({ error: err.message }));
  });
}
async function waitQueueEmpty(driver, label) {
  await driver.waitUntil(async () => {
    const records = await deviceRecords(driver);
    if (!Array.isArray(records)) throw new Error(JSON.stringify(records));
    if (records.some(r => r.status === 'needs_attention')) throw new Error(`${label}: a record went to Needs attention: ${JSON.stringify(records)}`);
    return records.length === 0;
  }, { timeout: 90000, interval: 2000, timeoutMsg: `${label}: device outbox did not empty` });
  assert(true, `${label}: its papers synced with nothing in Needs attention`);
}
// One SIV typed from the Incoming list, blind: it goes to the truckload of its Load No.
async function typeSiv(driver, { deliveryNo, load }) {
  await clickTestId(driver, 'new-siv');
  await clickTestId(driver, 'new-siv-type');
  await setInputValue(driver, 'siv-delivery-no', deliveryNo);
  await setInputValue(driver, 'siv-load-no', load);
  await setInputValue(driver, 'siv-article-no', article);
  await setInputValue(driver, 'siv-cases', '7');
  await setInputValue(driver, 'siv-unit-price', '100.00');
  await setInputValue(driver, 'siv-printed-total', '700.00');
  await clickTestId(driver, 'siv-confirm');
  await driver.waitUntil(async () => !await (await driver.$('[data-testid="siv-form"]')).isExisting(),
    { timeout: 20000, interval: 1000, timeoutMsg: 'the SIV form did not close (a question or an error is showing)' });
  const queued = await deviceRecords(driver);
  assert(queued.some(r => r.entity_type === 'delivery' && r.payload.delivery_no === deliveryNo && r.status === 'queued'
    && r.payload.truckload_number === load), `${deliveryNo} saved with no connection, carrying its Load No`);
}

async function run() {
  await mkdir(`${output}/screenshots`, { recursive: true });
  const login = await fetch(`${apiBase}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'alvin@leyblestore.com', password }) });
  token = (await login.json()).token;
  if (!token) throw new Error(`Observer login failed: ${login.status}`);
  const product = (await api('/incoming/article-matches')).find((m) => String(m.article_no).replace(/^0+/, '') === article.replace(/^0+/, ''));
  if (!product) throw new Error(`No remembered match for ${article}`);
  const stockBefore = Number((await api('/products?include_inactive=true')).find((p) => p.id === product.product_id).current_stock);

  const drivers = [];
  try {
    for (const [index, email] of ['josie@leyblestore.com', 'luis@leyblestore.com'].entries()) {
      connection(index, true);
      const driver = await createDriver({ udid: serials[index] });
      drivers.push(driver);
      await switchToWebview(driver);
      await driver.waitUntil(() => driver.execute(() => Boolean(
        document.querySelector('input[type="email"]') || document.querySelector('[data-testid="nav-link-dashboard"]')
      )), { timeout: 60000, interval: 2000, timeoutMsg: 'the app did not paint its login or Dashboard route' });
      await loginAs(driver, { email, password });
      await showEverything(driver);
      // Online once, so the device holds the list and the remembered matches.
      await navigateTo(driver, 'incoming');
      await waitForTestId(driver, 'new-siv');
    }
    const [phone, tablet] = drivers;

    // Phone and tablet: one SIV each of the same truck, blind — the tablet types the Load
    // No with its leading zeros. Neither can know the other's.
    connection(0, false);
    await typeSiv(phone, { deliveryNo: deliveryNos[0], load: loadNo });
    await phone.saveScreenshot(`${output}/screenshots/device-phone-siv-waiting.png`);
    connection(1, false);
    await typeSiv(tablet, { deliveryNo: deliveryNos[1], load: `000${loadNo}` });

    // Back online, phone first.
    connection(0, true);
    await waitQueueEmpty(phone, 'phone');
    connection(1, true);
    await waitQueueEmpty(tablet, 'tablet');

    const found = await api(`/incoming/truckloads?q=${encodeURIComponent(loadNo)}`);
    assert(found.length === 1, `the Load No is on exactly one truckload (found ${found.length})`);
    const detail = await api(`/incoming/truckloads/${found[0].id}`);
    assert(detail.sivs.length === 2 && deliveryNos.every((d) => detail.sivs.some((x) => x.delivery_no === d)),
      'one truckload holds both SIVs');
    const stockAfter = Number((await api('/products?include_inactive=true')).find((p) => p.id === product.product_id).current_stock);
    assert(stockAfter === stockBefore + 14, `stock went up by each SIV's 7 cases once (${stockBefore} → ${stockAfter})`);

    // With no refresh by hand, the tablet's sheet shows both SIVs, each once and neither
    // waiting any more; a line opens the one truckload they share.
    await tablet.waitUntil(async () => tablet.execute((nos) => {
      const rows = [...document.querySelectorAll('[data-testid="siv-list-row"]')]
        .filter((r) => nos.includes(r.dataset.deliveryNo) && r.getBoundingClientRect().height > 0);
      return rows.length === 2 && rows.every((r) => !r.textContent.includes('Waiting to sync'));
    }, deliveryNos), { timeout: 60000, interval: 2000, timeoutMsg: 'the tablet sheet never showed both synced SIVs' });
    await tablet.execute((no) => [...document.querySelectorAll('[data-testid="siv-list-row"]')]
      .find((r) => r.dataset.deliveryNo === no && r.getBoundingClientRect().height > 0).click(), deliveryNos[0]);
    await waitForTestId(tablet, 'truckload-panel');
    await tablet.saveScreenshot(`${output}/screenshots/device-tablet-joined-truckload.png`);
    assert(await tablet.execute(() => document.querySelectorAll('[data-testid="truckload-siv"]').length) === 2,
      'tablet shows the joined truckload with both SIVs');
  } finally {
    connection(0, true);
    connection(1, true);
    for (const driver of drivers) await driver.deleteSession().catch(() => {});
  }
  console.log('\nALL ASSERTIONS PASSED');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
