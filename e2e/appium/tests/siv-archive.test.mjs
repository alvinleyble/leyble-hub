// Archived SIVs (ADR 0022), on one device against one throwaway LOCAL backend: an SIV
// whose truck came more than 60 days ago is off Incoming Supplies' first screen, found
// through the filter (SIVs → Archived), and opens as any SIV does, with its photo — which
// the server has replaced by its 1,600 px copy.
//
// The test enters, through the API, two invented SIVs: one whose truck came 75 days ago
// with a made-up photo of its paper (rendered from client/test/fixtures/
// syntheticPapers.mjs at 1800 × 2600 px), and one from today. The server shrinks the photo
// on its own pass — a minute after it starts, then once a day — so the test waits for it
// (WAIT_SHRUNK_S, default 300): restart the API once the test prints "SEEDED" to have it
// run now. It creates one throwaway product and article match, so never point it at a
// shared or production database.
//
//   DEVICE_UDID=emulator-5556 TEST_API_URL=http://localhost:3000 \
//     TEST_OUTPUT_DIR=/tmp/siv-archive npm run test:siv-archive
import { mkdir } from 'node:fs/promises';
import sharp from 'sharp';
import { createDriver, switchToWebview, assert } from '../helpers/driver.js';
import { loginAs, navigateTo, showEverything } from '../helpers/auth.js';
import { clickTestId, waitForTestId } from '../helpers/ui.js';
import { makeTruck, paperSvg, sivPages } from '../../../client/test/fixtures/syntheticPapers.mjs';

const serial = process.env.DEVICE_UDID || 'emulator-5556';
const apiBase = process.env.TEST_API_URL;
const output = process.env.TEST_OUTPUT_DIR;
const password = process.env.LOGIN_PASSWORD || 'leyble123';
const waitShrunkMs = Number(process.env.WAIT_SHRUNK_S || 300) * 1000;
if (!['emulator-5556', 'emulator-5558'].includes(serial)) throw new Error('DEVICE_UDID must be a dedicated test emulator (emulator-5556 or emulator-5558).');
if (!apiBase || !['localhost', '127.0.0.1'].includes(new URL(apiBase).hostname)) throw new Error('TEST_API_URL must point at the throwaway localhost backend.');
if (!output) throw new Error('TEST_OUTPUT_DIR is required.');
let token;

// Invented, different on every run.
const seq = String(Date.now()).slice(-6);
const n = Number(seq.slice(-5));
const truck = makeTruck(n);
const oldNo = truck.sivA.delivery_no;
const newNo = truck.sivB.delivery_no;
const article = `96${seq}`;
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

// A Manila day `back` days before today, 'YYYY-MM-DD'.
const manilaDayAgo = (back) => new Date(Date.now() + 8 * 3600000 - back * 86400000).toISOString().slice(0, 10);

async function api(apiPath, { method = 'GET', body, raw } = {}) {
  const res = await fetch(`${apiBase}/api/v1${apiPath}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}), ...(raw ? { 'Content-Type': 'image/jpeg' } : {}) },
    body: raw || (body ? JSON.stringify(body) : undefined),
  });
  if (!res.ok) throw new Error(`${method} ${apiPath}: ${res.status} ${await res.text()}`);
  return res.headers.get('content-type')?.startsWith('image/') ? Buffer.from(await res.arrayBuffer()) : res.json();
}

const enterSiv = (deliveryNo, loadNo, day, productId, photoIds = []) => api('/incoming', {
  method: 'POST',
  body: {
    supplier_name: 'Coca-Cola', delivery_no: deliveryNo, load_no: loadNo, received_at: day, payment_terms_days: 7,
    printed_total: '1,000.00', total_rule: 'plain', photo_ids: photoIds,
    items: [{ product_id: productId, article_no: article, cases: 10, unit_price: '100.00' }],
  },
});

const visibleRows = (driver) => driver.execute(() => [...document.querySelectorAll('[data-testid="siv-list-row"]')]
  .filter((r) => r.getBoundingClientRect().height > 0).map((r) => r.dataset.deliveryNo || ''));

async function run() {
  await mkdir(`${output}/screenshots`, { recursive: true });
  const login = await fetch(`${apiBase}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'alvin@leyblestore.com', password }) });
  token = (await login.json()).token;
  if (!token) throw new Error(`Observer login failed: ${login.status}`);
  const created = await api('/products', { method: 'POST', body: { name: `Archive test ${seq}`, unit: 'case', sku: `AR-${seq}`, category: 'Test' } });
  const productId = (created.product || created).id;
  await api(`/incoming/article-matches/${article}`, { method: 'PUT', body: { product_id: productId } });

  // The made-up photo, as a camera takes it: longer than 1,600 px.
  const photo = await sharp(Buffer.from(paperSvg(sivPages(truck.sivA)[0])), { density: 72 }).jpeg({ quality: 92 }).toBuffer();
  const sent = await sharp(photo).metadata();
  assert(Math.max(sent.width, sent.height) > 1600, `the photo sent is full size (${sent.width} × ${sent.height}, ${photo.length} bytes)`);
  const { id: photoId } = await api('/incoming/photos?kind=siv&page_n=1&page_of=1', { method: 'POST', raw: photo });
  const oldDay = manilaDayAgo(75);
  await enterSiv(oldNo, truck.sivA.load_no, oldDay, productId, [photoId]);
  await enterSiv(newNo, `${truck.sivA.load_no}9`, manilaDayAgo(0), productId);
  const rows = await api('/incoming/sivs');
  assert(rows.find((r) => r.delivery_no === oldNo)?.archive_day === oldDay, `the server counts the old SIV from its truck's day (${oldDay})`);

  // The server's own pass shrinks it.
  console.log(`SEEDED: photo ${photoId}; waiting up to ${waitShrunkMs / 1000}s for the server's pass (restart the API to run it now)`);
  const started = Date.now();
  let kept = null;
  while (Date.now() - started < waitShrunkMs) {
    try {
      const bytes = await api(`/incoming/photos/${photoId}`);
      const m = await sharp(bytes).metadata();
      if (Math.max(m.width, m.height) === 1600) { kept = { ...m, size: bytes.length }; break; }
    } catch { /* the API restarting */ }
    await wait(5000);
  }
  assert(kept, 'the server replaced the photo by its 1,600 px copy');
  assert(kept.format === 'jpeg' && kept.size < photo.length,
    `a JPEG ${kept.width} × ${kept.height}, ${kept.size} bytes (was ${photo.length})`);

  const driver = await createDriver({ udid: serial });
  try {
    await switchToWebview(driver);
    await driver.waitUntil(() => driver.execute(() => Boolean(
      document.querySelector('input[type="email"]') || document.querySelector('[data-testid="nav-link-dashboard"]')
    )), { timeout: 60000, interval: 2000, timeoutMsg: 'the app did not paint its login or Dashboard route' });
    await loginAs(driver, { email: 'josie@leyblestore.com', password });
    await showEverything(driver);
    await navigateTo(driver, 'incoming');
    await waitForTestId(driver, 'siv-sheet');

    await driver.waitUntil(async () => (await visibleRows(driver)).includes(newNo),
      { timeout: 30000, interval: 1000, timeoutMsg: 'today\'s SIV is not on the first screen' });
    assert(!(await visibleRows(driver)).includes(oldNo), 'the SIV whose truck came 75 days ago is off the first screen');
    await driver.saveScreenshot(`${output}/screenshots/first-screen.png`);

    // The filter.
    await driver.execute(() => [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label')?.startsWith('Filters'))?.click());
    await waitForTestId(driver, 'siv-list-archived-filter');
    const ok = await driver.execute(() => {
      const node = document.querySelector('[data-testid="siv-list-archived-filter"]');
      Object.getOwnPropertyDescriptor(window.HTMLSelectElement.prototype, 'value').set.call(node, 'archived');
      node.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    });
    assert(ok, 'chose SIVs → Archived');
    await driver.waitUntil(async () => (await visibleRows(driver)).includes(oldNo),
      { timeout: 15000, interval: 500, timeoutMsg: 'the archived SIV is not listed by the filter' });
    assert(!(await visibleRows(driver)).includes(newNo), 'the filter lists the archived SIVs only');
    await driver.saveScreenshot(`${output}/screenshots/archived-filter.png`);

    // Opens as any SIV does, with its photo.
    await driver.execute((no) => [...document.querySelectorAll('[data-testid="siv-list-row"]')]
      .find((r) => r.getBoundingClientRect().height > 0 && r.dataset.deliveryNo === no)?.click(), oldNo);
    await clickTestId(driver, 'truckload-siv-toggle', { timeout: 30000 });
    await driver.waitUntil(() => driver.execute(() => {
      const img = document.querySelector('[data-testid="siv-server-photo-thumb"] img');
      return Boolean(img && img.complete && img.naturalWidth > 0);
    }), { timeout: 30000, interval: 1000, timeoutMsg: 'the archived SIV\'s photo did not show' });
    const size = await driver.execute(() => {
      const img = document.querySelector('[data-testid="siv-server-photo-thumb"] img');
      return [img.naturalWidth, img.naturalHeight];
    });
    assert(Math.max(...size) === 1600, `the archived SIV opens with its photo, the 1,600 px copy (${size.join(' × ')})`);
    await driver.execute(() => document.querySelector('[data-testid="siv-server-photo"]')?.scrollIntoView({ block: 'center' }));
    await driver.saveScreenshot(`${output}/screenshots/archived-siv.png`);
    await clickTestId(driver, 'siv-server-photo-thumb');
    await wait(1500);
    await driver.saveScreenshot(`${output}/screenshots/archived-siv-photo.png`);
  } finally {
    await driver.deleteSession().catch(() => {});
  }
  console.log('\nALL ASSERTIONS PASSED');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
