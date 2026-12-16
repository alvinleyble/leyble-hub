// What went back on the truck, on one device against one throwaway LOCAL backend: enter
// an SIV with a BO, a container deposit the paper cannot tell, and empties of a size never
// used before (asked once), and check what PartnerKonnect should ask, the due date, and
// the list by SIV — found by its Delivery No typed with PartnerKonnect's leading zero.
//
// Every number is invented and differs on every run. The test creates one throwaway
// product and its article match on the backend, so never point it at a shared or
// production database.
//
//   DEVICE_UDID=emulator-5556 TEST_API_URL=http://localhost:3000 \
//     TEST_OUTPUT_DIR=/tmp/siv-returns npm run test:siv-returns
import { mkdir } from 'node:fs/promises';
import { createDriver, switchToWebview, assert } from '../helpers/driver.js';
import { loginAs, navigateTo, showEverything } from '../helpers/auth.js';
import { clickTestId, setInputValue, waitForTestId } from '../helpers/ui.js';

const serial = process.env.DEVICE_UDID || 'emulator-5556';
const apiBase = process.env.TEST_API_URL;
const output = process.env.TEST_OUTPUT_DIR;
const password = process.env.LOGIN_PASSWORD || 'leyble123';
if (!['emulator-5556', 'emulator-5558'].includes(serial)) throw new Error('DEVICE_UDID must be a dedicated test emulator (emulator-5556 or emulator-5558).');
if (!apiBase || !['localhost', '127.0.0.1'].includes(new URL(apiBase).hostname)) throw new Error('TEST_API_URL must point at the throwaway localhost backend.');
if (!output) throw new Error('TEST_OUTPUT_DIR is required.');
let token;

// Invented, different on every run.
const seq = String(Date.now()).slice(-6);
const deliveryNo = `8${seq}`;
const article = `97${seq}`;
const sizeName = `Test size ${seq.slice(-3)}`;

async function api(apiPath, { method = 'GET', body } = {}) {
  const res = await fetch(`${apiBase}/api/v1${apiPath}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${apiPath}: ${res.status} ${await res.text()}`);
  return res.json();
}

// A <select>'s React value, set the way setInputValue sets an input's.
async function choose(driver, selector, value) {
  const ok = await driver.execute((sel, val) => {
    const node = document.querySelector(sel);
    if (!node) return false;
    Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set.call(node, val);
    node.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }, selector, value);
  assert(ok === true, `chose ${value} in ${selector}`);
}
const textOf = (driver, selector) => driver.execute((sel) => {
  const all = [...document.querySelectorAll(sel)].filter((n) => n.getBoundingClientRect().height > 0);
  return all.length ? all[0].textContent : null;
}, selector);

async function run() {
  await mkdir(`${output}/screenshots`, { recursive: true });
  const login = await fetch(`${apiBase}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'alvin@leyblestore.com', password }) });
  token = (await login.json()).token;
  if (!token) throw new Error(`Observer login failed: ${login.status}`);
  const created = await api('/products', { method: 'POST', body: { name: `Returns test ${seq}`, unit: 'case', sku: `RT-${seq}`, category: 'Test' } });
  const productId = (created.product || created).id;
  await api(`/incoming/article-matches/${article}`, { method: 'PUT', body: { product_id: productId } });

  const driver = await createDriver({ udid: serial });
  try {
    await switchToWebview(driver);
    await driver.waitUntil(() => driver.execute(() => Boolean(
      document.querySelector('input[type="email"]') || document.querySelector('[data-testid="nav-link-dashboard"]')
    )), { timeout: 60000, interval: 2000, timeoutMsg: 'the app did not paint its login or Dashboard route' });
    await loginAs(driver, { email: 'josie@leyblestore.com', password });
    await showEverything(driver);
    await navigateTo(driver, 'incoming');
    // Typed from the list: no truckload is started first.
    await clickTestId(driver, 'new-siv');
    await clickTestId(driver, 'new-siv-type');
    await waitForTestId(driver, 'siv-form');

    // The printed part. 40 cases at 300.00 less 10.00; Containers 6,000.00 with no
    // EMPTIES block typed; Total by the 1% rule: 11,600.00 − 103.57 + 6,000.00 = 17,496.43.
    await setInputValue(driver, 'siv-delivery-no', deliveryNo);
    await setInputValue(driver, 'siv-article-no', article);
    await setInputValue(driver, 'siv-cases', '40');
    await setInputValue(driver, 'siv-unit-price', '300.00');
    await setInputValue(driver, 'siv-discount', '10.00');
    await driver.execute(() => {
      const node = [...document.querySelectorAll('input')].find((i) => i.getAttribute('aria-label') === 'Containers');
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(node, '6000.00');
      node.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await driver.execute(() => {
      const label = [...document.querySelectorAll('label')].find((l) => l.textContent.startsWith('Payment terms'));
      const node = document.getElementById(label.htmlFor);
      Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(node, '7');
      node.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await setInputValue(driver, 'siv-printed-total', '17,496.43');
    assert((await textOf(driver, '[data-testid="siv-form-amount"] [data-testid="amount-result"]')).includes('₱17,496.43'),
      'nothing went back yet: PartnerKonnect should ask the printed Total');

    // What went back, all typed under Returns: a Full row of 1 case (BO unless changed;
    // its item is the SIV's only one), its deposit typed (the paper does not tell it), and
    // 30 cases of a size never used before.
    await clickTestId(driver, 'returns-full-add');
    await setInputValue(driver, 'returns-full-cases', '1');
    assert(await driver.execute(() => document.querySelector('[data-testid="returns-full-bo"]')?.getAttribute('aria-checked')) === 'true',
      'the Full row is BO unless changed');
    await waitForTestId(driver, 'returns-deposit-input');
    assert((await textOf(driver, '[data-testid="amount-missing"]')).includes('deposit per case is needed'),
      'a deposit it cannot tell is asked for, not taken as zero');
    await setInputValue(driver, 'returns-deposit-input', '150.00');
    await clickTestId(driver, 'returned-add');
    await choose(driver, '[data-testid="returned-size"]', '__new__');
    await waitForTestId(driver, 'size-new-dialog');
    await setInputValue(driver, 'size-new-name', sizeName);
    await setInputValue(driver, 'size-new-deposit', '150.00');
    await clickTestId(driver, 'size-new-save');
    await setInputValue(driver, 'returned-cases', '30');
    await driver.waitUntil(async () => (await textOf(driver, '[data-testid="siv-form-amount"] [data-testid="amount-result"]'))?.includes('₱12,559.02'),
      { timeout: 10000, interval: 500, timeoutMsg: 'the amount did not follow the typing' });
    assert(true, 'PartnerKonnect should ask ₱12,559.02 (17,496.43 − 4,500.00 − 287.41 − 150.00)');
    const expectedDue = await driver.execute(() => {
      const d = new Date();
      const due = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate() + 7));
      return new Date(`${due.toISOString().slice(0, 10)}T00:00:00`).toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' });
    });
    assert((await textOf(driver, '[data-testid="siv-form-amount"] [data-testid="amount-due"]')) === expectedDue,
      `the due date is the day the truck came + 7 days (${expectedDue})`);
    await driver.execute(() => document.querySelector('[data-testid="siv-form-amount"]').scrollIntoView());
    await driver.saveScreenshot(`${output}/screenshots/device-siv-form-amount.png`);

    await clickTestId(driver, 'siv-confirm');
    await driver.waitUntil(async () => !await (await driver.$('[data-testid="siv-form"]')).isExisting(),
      { timeout: 20000, interval: 1000, timeoutMsg: 'the SIV form did not close' });
    const rows = await api('/incoming/sivs');
    const row = rows.find((r) => r.delivery_no === deliveryNo);
    assert(row && row.amount === 1255902, `the server works out the same amount (${row?.amount})`);
    assert(row.empties_back_cases === 30 && row.bo_cases === 1, 'what went back was saved with the SIV');
    const sizes = await api('/incoming/empty-sizes');
    assert(sizes.some((s) => s.name === sizeName), 'the new size is remembered for every device');

    // The sheet, Incoming Supplies' first screen, which the form closed back to: found
    // with the AR's leading zero. A phone shows cards, a tablet a table; read the one shown.
    await waitForTestId(driver, 'siv-sheet');
    await setInputValue(driver, 'siv-list-search', `0${deliveryNo}`);
    await driver.waitUntil(async () => driver.execute(() => [...document.querySelectorAll('[data-testid="siv-list-row"]')]
      .filter((r) => r.getBoundingClientRect().height > 0).length === 1), { timeout: 15000, interval: 500, timeoutMsg: 'the search did not find exactly one SIV' });
    const shown = (id) => driver.execute((tid) => {
      const row = [...document.querySelectorAll('[data-testid="siv-list-row"]')].find((r) => r.getBoundingClientRect().height > 0);
      return tid ? row?.querySelector(`[data-testid="${tid}"]`)?.textContent.trim() : row?.dataset.deliveryNo;
    }, id);
    assert((await shown()) === deliveryNo, 'found by its Delivery No with a leading zero');
    // The AR writes a 9-digit Delivery No with a leading zero; this run's may be shorter.
    const assignmentNo = /^\d{9}$/.test(deliveryNo) ? `0${deliveryNo}` : deliveryNo;
    assert((await shown('siv-list-assignment')) === assignmentNo, `its Assignment No., as the AR writes it (${assignmentNo})`);
    assert((await shown('siv-list-amount')) === '12,559.02', 'the sheet shows what the AR should ask, as the AR writes it');
    const expectedDueAr = await driver.execute(() => {
      const d = new Date();
      const due = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 7);
      return `${String(due.getMonth() + 1).padStart(2, '0')}/${String(due.getDate()).padStart(2, '0')}/${String(due.getFullYear()).slice(-2)}`;
    });
    assert((await shown('siv-list-due')) === expectedDueAr, `and the due date, MM/DD/YY (${expectedDueAr})`);
    await driver.saveScreenshot(`${output}/screenshots/device-siv-list-found.png`);
  } finally {
    await driver.deleteSession().catch(() => {});
  }
  console.log('\nALL ASSERTIONS PASSED');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
