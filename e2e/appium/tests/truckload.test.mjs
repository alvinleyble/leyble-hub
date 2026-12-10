// Incoming truckloads on two real devices against one throwaway LOCAL backend: the phone
// enters a truck's load manifest and the tablet one of its SIVs, both with no connection,
// each starting its own truckload. Once both sync they must be ONE truckload (joined by
// number, leading zeros ignored) with the SIV's stock added once.
//
// Needs: an invented article match already remembered for TEST_ARTICLE_NO (any SIV
// entered with it once) and the Incoming screen (Show everything). Never point this at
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
const shipment = `9${seq}`;
const loadNo = `000${shipment}`;
const deliveryNo = `8${seq}`;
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
async function startTruckload(driver) {
  await clickTestId(driver, 'truckload-new');
  await clickTestId(driver, 'truckload-day-save');
  await waitForTestId(driver, 'truckload-panel');
}
async function closePanel(driver) {
  await driver.execute(() => document.querySelector('[aria-label="Close truckload"]').click());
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
      await waitForTestId(driver, 'truckload-new');
    }
    const [phone, tablet] = drivers;

    // Phone: the load manifest, blind, in a truckload it starts itself.
    connection(0, false);
    await startTruckload(phone);
    await clickTestId(phone, 'manifest-add');
    await setInputValue(phone, 'manifest-shipment-no', shipment);
    await setInputValue(phone, 'manifest-article-no', article);
    await setInputValue(phone, 'manifest-cases', '7');
    await clickTestId(phone, 'manifest-save');
    await phone.waitUntil(async () => !await (await phone.$('[data-testid="manifest-form"]')).isExisting(), { timeout: 20000, interval: 1000 });
    let queued = await deviceRecords(phone);
    assert(queued.some(r => r.entity_type === 'load_manifest' && r.payload.shipment_no === shipment && r.status === 'queued'), 'phone saved the load manifest with no connection');
    await phone.saveScreenshot(`${output}/screenshots/device-phone-manifest-waiting.png`);
    await closePanel(phone);

    // Tablet: an SIV of the same truck (Load No with its leading zeros), blind, in a
    // truckload it starts itself — it cannot know the phone's.
    connection(1, false);
    await startTruckload(tablet);
    await clickTestId(tablet, 'truckload-add-siv');
    await setInputValue(tablet, 'siv-delivery-no', deliveryNo);
    await setInputValue(tablet, 'siv-load-no', loadNo);
    await setInputValue(tablet, 'siv-article-no', article);
    await setInputValue(tablet, 'siv-cases', '7');
    await setInputValue(tablet, 'siv-unit-price', '100.00');
    await setInputValue(tablet, 'siv-printed-total', '700.00');
    await clickTestId(tablet, 'siv-confirm');
    await tablet.waitUntil(async () => !await (await tablet.$('[data-testid="siv-form"]')).isExisting(), { timeout: 20000, interval: 1000, timeoutMsg: 'the SIV form did not close (a question or an error is showing)' });
    queued = await deviceRecords(tablet);
    assert(queued.some(r => r.entity_type === 'delivery' && r.payload.delivery_no === deliveryNo && r.status === 'queued'), 'tablet saved the SIV with no connection');
    await closePanel(tablet);

    // Back online, phone first.
    connection(0, true);
    await waitQueueEmpty(phone, 'phone');
    connection(1, true);
    await waitQueueEmpty(tablet, 'tablet');

    const found = await api(`/incoming/truckloads?q=${encodeURIComponent(deliveryNo)}`);
    assert(found.length === 1, `the SIV is on exactly one truckload (found ${found.length})`);
    const byShipment = await api(`/incoming/truckloads?q=${encodeURIComponent(shipment)}`);
    assert(byShipment.length === 1 && byShipment[0].id === found[0].id, 'the load manifest and the SIV ended on the same truckload');
    const detail = await api(`/incoming/truckloads/${found[0].id}`);
    assert(detail.manifest?.shipment_no === shipment && detail.sivs.length === 1, 'one truckload: its load manifest and its one SIV');
    assert(detail.check.rows.length === 1 && detail.check.rows[0].state === 'agree', 'the papers check agrees: Manifest 7 · SIVs 7');
    const stockAfter = Number((await api('/products?include_inactive=true')).find((p) => p.id === product.product_id).current_stock);
    assert(stockAfter === stockBefore + 7, `stock went up by the SIV's 7 cases once (${stockBefore} → ${stockAfter})`);

    // With no refresh by hand, the tablet's list swaps its waiting row for the synced
    // truckload; open it.
    await tablet.waitUntil(async () => tablet.execute((s) => [...document.querySelectorAll('[data-testid="truckload-row"]')]
      .some((r) => r.textContent.includes(`Shipment ${s}`) && r.getBoundingClientRect().height > 0), shipment),
      { timeout: 60000, interval: 2000, timeoutMsg: 'the tablet list never showed the joined truckload' });
    await tablet.execute((s) => [...document.querySelectorAll('[data-testid="truckload-row"]')]
      .find((r) => r.textContent.includes(`Shipment ${s}`) && r.getBoundingClientRect().height > 0).click(), shipment);
    await waitForTestId(tablet, 'truckload-check');
    await tablet.saveScreenshot(`${output}/screenshots/device-tablet-joined-truckload.png`);
    assert(true, 'tablet shows the joined truckload');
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
