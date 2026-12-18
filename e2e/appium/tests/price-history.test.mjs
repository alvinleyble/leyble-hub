// Coca-Cola's price history on a real device, against one throwaway LOCAL backend: two
// SIVs of one article at different prices, then the up or down mark beside the item while
// the second is typed, the list of Coca-Cola articles, the product's Price history in
// Inventory, and a change to Our price showing on it.
//
// Every product, article and price is invented, and different on every run. The first
// SIV goes in through the API (dated a week back); the second is typed on the device.
// Never point this at a shared or production database.
import { mkdir } from 'node:fs/promises';
import { withSession, assert } from '../helpers/driver.js';
import { loginAs, navigateTo, showEverything } from '../helpers/auth.js';
import { clickTestId, setInputValue, visibleTexts, waitForTestId } from '../helpers/ui.js';

const apiBase = process.env.TEST_API_URL;
const output = process.env.TEST_OUTPUT_DIR;
const password = process.env.LOGIN_PASSWORD || 'leyble123';
if (!apiBase || !['localhost', '127.0.0.1'].includes(new URL(apiBase).hostname)) throw new Error('TEST_API_URL must point at the throwaway localhost backend.');
if (!output) throw new Error('TEST_OUTPUT_DIR is required.');

const seq = String(Date.now()).slice(-6);
const article = `77${seq}`;
const sku = `PH-${seq}`;
const dayAgo = (n) => new Date(Date.now() - n * 86400000).toLocaleDateString('en-CA');
let token;

async function api(method, path, body) {
  const res = await fetch(`${apiBase}/api/v1${path}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

const textOf = (driver, id) => driver.execute((sel) => document.querySelector(sel)?.textContent || '', `[data-testid="${id}"]`);

withSession(async (driver) => {
  await mkdir(`${output}/screenshots`, { recursive: true });
  const login = await fetch(`${apiBase}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'alvin@leyblestore.com', password }) });
  token = (await login.json()).token;
  if (!token) throw new Error(`Observer login failed: ${login.status}`);

  // An invented product and the first SIV of an invented article, a week back.
  const product = await api('POST', '/products', {
    name: `Test Cola ${seq}`, category: 'Softdrinks', unit: 'case', sku, base_wholesale_price: '650.00',
    deposit_fee: 0, current_stock: 0, units_per_case: 12, requires_bottle_return: false,
  });
  await api('POST', '/incoming', {
    supplier_name: 'Coca-Cola', delivery_no: `81${seq}`, load_no: `51${seq}`, received_at: dayAgo(7),
    containers_amount: '0.00',
    items: [{ product_id: product.id, article_no: article, description: `TEST COLA ${seq}`, cases: 10,
      unit_price: '600.00', discount_per_case: '20.00', match_source: 'asked' }],
  });

  await loginAs(driver);
  await showEverything(driver);

  // The second SIV, typed on the device today at a higher MSRP and a smaller discount.
  await navigateTo(driver, 'incoming');
  // No truckload is started first: the typed SIV starts the truckload of its Load No.
  await clickTestId(driver, 'new-siv');
  await clickTestId(driver, 'new-siv-type');
  await waitForTestId(driver, 'siv-form');
  await setInputValue(driver, 'siv-delivery-no', `82${seq}`);
  await setInputValue(driver, 'siv-load-no', `52${seq}`);
  await setInputValue(driver, 'siv-article-no', article);
  await setInputValue(driver, 'siv-cases', '5');
  await setInputValue(driver, 'siv-unit-price', '612.00');
  await setInputValue(driver, 'siv-discount', '15.00');
  const mark = await waitForTestId(driver, 'siv-price-mark', { timeout: 30000 });
  await driver.waitUntil(async () => (await mark.getAttribute('data-mark')) === 'up', { timeout: 15000, interval: 500 });
  const markText = await textOf(driver, 'siv-price-mark');
  assert(/MSRP up ₱12\.00/.test(markText) && /Discounted MSRP up ₱17\.00/.test(markText),
    `the item says MSRP up ₱12.00, Discounted MSRP up ₱17.00 while it is typed (${markText})`);
  await driver.execute(() => document.querySelector('[data-testid="siv-price-mark"]').scrollIntoView({ block: 'center' }));
  await driver.saveScreenshot(`${output}/screenshots/device-siv-form-mark.png`);
  await setInputValue(driver, 'siv-printed-total', '2985.00');
  await clickTestId(driver, 'siv-confirm');
  await driver.waitUntil(async () => !await (await driver.$('[data-testid="siv-form"]')).isExisting(),
    { timeout: 30000, interval: 1000, timeoutMsg: 'the SIV form did not close' });
  await driver.waitUntil(async () => (await api('GET', `/incoming/price-history/products/${product.id}`)).items.length === 2,
    { timeout: 60000, interval: 2000, timeoutMsg: 'the typed SIV never reached the server' });
  assert(true, 'the second SIV was entered');
  await driver.execute(() => document.querySelector('[aria-label="Close truckload"]')?.click());

  // The list of Coca-Cola articles: the article, its latest prices, up, and its pair.
  await clickTestId(driver, 'incoming-articles');
  await setInputValue(driver, 'articles-search', article);
  // The row on screen: the phone card (it carries article-row) or, on a wide tablet, the
  // table's row (no testid of its own), found by the article number it shows.
  const articleRow = async () => (await visibleTexts(driver, '[data-testid="article-row"], tbody tr'))
    .find((text) => text.includes(article));
  await driver.waitUntil(async () => Boolean(await articleRow()),
    { timeout: 20000, interval: 1000, timeoutMsg: 'the article is not on the list' });
  const row = await articleRow();
  assert(row.includes('₱612.00') && row.includes('₱597.00'), `the list shows MSRP ₱612.00 and Discounted MSRP ₱597.00 (${row})`);
  assert(/MSRP up ₱12\.00/.test(row), 'the list says MSRP up ₱12.00 since last time');
  assert(row.includes(sku), `the list says it is paired with ${sku}`);
  await driver.saveScreenshot(`${output}/screenshots/device-articles-list.png`);

  // The product's Price history in Inventory: two MSRP points, Our price flat at 650.
  await navigateTo(driver, 'inventory');
  await setInputValue(driver, 'inventory-search-input', sku);
  await driver.waitUntil(() => driver.execute((s) => [...document.querySelectorAll('[data-testid="inventory-row"]')]
    .some((r) => r.textContent.includes(s) && r.getBoundingClientRect().height > 0), sku), { timeout: 20000, interval: 1000 });
  await driver.execute((s) => [...document.querySelectorAll('[data-testid="inventory-row"]')]
    .find((r) => r.textContent.includes(s) && r.getBoundingClientRect().height > 0).click(), sku);
  await waitForTestId(driver, 'product-price-history', { timeout: 30000 });
  await driver.waitUntil(() => driver.execute(() => document.querySelectorAll('[data-testid="price-chart-point"][data-series="msrp"]').length === 2),
    { timeout: 20000, interval: 1000, timeoutMsg: 'the graph does not show two MSRP points' });
  const msrp = await driver.execute(() => [...document.querySelectorAll('[data-testid="price-chart-point"][data-series="msrp"]')].map((p) => p.dataset.cents));
  assert(msrp.join(',') === '60000,61200', `the graph's MSRP points are ₱600.00 then ₱612.00 (${msrp})`);
  const ourBefore = await driver.execute(() => [...document.querySelectorAll('[data-testid="price-chart-line"]')].map((l) => l.dataset.series));
  assert(ourBefore.join(',') === 'msrp,discounted,our', 'three lines: MSRP, Discounted MSRP, Our price');
  await driver.execute(() => document.querySelector('[data-testid="product-price-history"]').scrollIntoView());
  await driver.saveScreenshot(`${output}/screenshots/device-product-price-history.png`);

  // Change Our price on the product; the Price history shows it.
  await clickTestId(driver, 'product-edit-details');
  const set = await driver.execute(() => {
    const label = [...document.querySelectorAll('label')].find((l) => l.textContent.includes('Wholesale Price'));
    const input = label && (document.getElementById(label.htmlFor) || label.parentElement.querySelector('input'));
    if (!input) return false;
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, '668.00');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  });
  assert(set === true, 'typed Our price ₱668.00 on the product');
  await driver.execute(() => [...document.querySelectorAll('button')].find((b) => b.textContent === 'Save Changes').click());
  await driver.waitUntil(() => driver.execute(() => /Our price ₱668\.00/.test(document.querySelector('[data-testid="price-history-list"]')?.textContent || '')),
    { timeout: 30000, interval: 1000, timeoutMsg: 'the new Our price never showed on the Price history' });
  const entry = await driver.execute(() => [...document.querySelectorAll('[data-testid="price-history-entry"][data-kind="our"]')][0]?.textContent || '');
  assert(/Our price ₱668\.00 · ▲ up ₱18\.00 \(was ₱650\.00\)/.test(entry), `the dated list says Our price ₱668.00, up ₱18.00, was ₱650.00 (${entry})`);
  const ourPoints = await driver.execute(() => document.querySelectorAll('[data-testid="price-chart-point"][data-series="our"]').length);
  assert(ourPoints === 1, 'the graph shows Our price stepping up today');
  await driver.execute(() => document.querySelector('[data-testid="product-price-history"]').scrollIntoView());
  await driver.saveScreenshot(`${output}/screenshots/device-product-our-price-changed.png`);

  console.log('\nALL ASSERTIONS PASSED');
}).catch((err) => {
  console.error('TEST FAILED:', err);
  process.exitCode = 1;
});
