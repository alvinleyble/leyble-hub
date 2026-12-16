// The load manifest's papers check, silent, on one device against one throwaway LOCAL
// backend: a dump of one truck's papers — its load manifest and both its SIVs — is read
// and confirmed with nothing asked about the manifest, and the truckload then says
// "Load manifest · All papers in". A second truck's dump with one SIV missing says which
// articles are short and by how many cases. Nothing is typed or confirmed for the
// manifest; it never holds Confirm.
//
// Every paper is invented (client/test/fixtures/syntheticPapers.mjs, rendered by
// fixtures/make-photofill-papers.mjs) and its numbers differ on every run. The test
// creates four throwaway products on the backend for the match question, so never point
// it at a shared or production database. With SECOND_READER_STAND_IN_FILE (the file a
// backend started with SECOND_READER=stand-in answers from), the second reader reads
// every page too; without it the line rests on the device's reading alone.
//
//   DEVICE_UDID=emulator-5558 TEST_API_URL=http://localhost:3000 \
//     TEST_OUTPUT_DIR=/tmp/manifest-check npm run test:manifest-check
import { execFileSync } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDriver, switchToWebview, assert } from '../helpers/driver.js';
import { loginAs, navigateTo, showEverything } from '../helpers/auth.js';
import { clickTestId, waitForTestId } from '../helpers/ui.js';
import { backToIncoming, newSivFromGallery } from '../helpers/toEnter.js';
import { makeTruck } from '../../../client/test/fixtures/syntheticPapers.mjs';
import { addStandInAnswers, manifestAnswer, sivAnswers } from '../fixtures/second-reader-answers.mjs';

const serial = process.env.DEVICE_UDID || 'emulator-5558';
const apiBase = process.env.TEST_API_URL;
const output = process.env.TEST_OUTPUT_DIR;
const prefix = process.env.SHOT_PREFIX || 'device';
const password = process.env.LOGIN_PASSWORD || 'leyble123';
const standIn = process.env.SECOND_READER_STAND_IN_FILE || null;
if (!['emulator-5556', 'emulator-5558'].includes(serial)) throw new Error('DEVICE_UDID must be a dedicated test emulator (emulator-5556 or emulator-5558).');
if (!apiBase || !['localhost', '127.0.0.1'].includes(new URL(apiBase).hostname)) throw new Error('TEST_API_URL must point at the throwaway localhost backend.');
if (!output) throw new Error('TEST_OUTPUT_DIR is required.');
const adb = process.env.ANDROID_HOME ? `${process.env.ANDROID_HOME}/platform-tools/adb` : 'adb';
const here = path.dirname(fileURLToPath(import.meta.url));
const shots = `${output}/screenshots`;
const DEVICE_DIR = '/sdcard/Pictures/leyble-photofill-test';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (driver, name) => { await wait(800); await driver.saveScreenshot(`${shots}/${prefix}-${name}.png`); };
let token;

async function api(apiPath, { method = 'GET', body } = {}) {
  const res = await fetch(`${apiBase}/api/v1${apiPath}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${apiPath}: ${res.status} ${await res.text()}`);
  return res.json();
}
const noZeros = (v) => String(v ?? '').replace(/^0+/, '');

function onlyThesePhotos(files) {
  execFileSync(adb, ['-s', serial, 'shell', 'content', 'delete', '--uri', 'content://media/external/images/media',
    '--where', `"_data LIKE '%/Pictures/leyble-photofill-test/%'"`]);
  execFileSync(adb, ['-s', serial, 'shell', 'mkdir', '-p', DEVICE_DIR]);
  for (const f of files) execFileSync(adb, ['-s', serial, 'push', f, `${DEVICE_DIR}/${path.basename(f)}`]);
  execFileSync(adb, ['-s', serial, 'shell', 'content', 'call', '--method', 'scan_volume', '--uri', 'content://media', '--arg', 'external_primary']);
}
function removeTestPhotos() {
  try {
    execFileSync(adb, ['-s', serial, 'shell', 'content', 'delete', '--uri', 'content://media/external/images/media',
      '--where', `"_data LIKE '%/Pictures/leyble-photofill-test/%'"`]);
  } catch { /* nothing left to remove */ }
}

async function pageStates(driver) {
  return driver.execute(() => [...document.querySelectorAll('[data-testid="photofill-page"]')]
    .map((p) => ({ state: p.dataset.state, caption: p.querySelector('[data-testid="photofill-page-caption"]')?.textContent.trim() })));
}
async function waitReadingDone(driver, count, label) {
  await driver.waitUntil(async () => {
    const pages = await pageStates(driver);
    return pages.length === count && pages.every((p) => p.state !== 'waiting' && p.state !== 'reading');
  }, { timeout: 180000, interval: 1500, timeoutMsg: `${label}: the photos were not all read` });
  await driver.waitUntil(async () => !(await driver.execute(() => Boolean(document.querySelector('[data-testid="review-second-waiting"]')))),
    { timeout: 120000, interval: 1500, timeoutMsg: `${label}: the second reading did not come in` });
  return pageStates(driver);
}
// `open: false` when the chooser is already open: "+ New SIV" → Gallery opens it itself.
async function pickAll(driver, count, { open = true } = {}) {
  if (open) await clickTestId(driver, 'photofill-pick');
  await driver.switchContext('NATIVE_APP');
  await driver.waitUntil(async () => (await driver.$$('//*[starts-with(@content-desc, "Photo taken")]')).length >= count,
    { timeout: 20000, interval: 1000, timeoutMsg: 'the photo picker did not list the test photos' });
  const listed = await driver.$$('//*[starts-with(@content-desc, "Photo taken")]');
  assert(listed.length === count, `the photo picker lists the ${count} test photos (${listed.length})`);
  for (const t of listed) await t.click();
  await (await driver.$('//*[@text="Done" or @text="Add"]')).click();
  await switchToWebview(driver);
}
// The match question, if Confirm asks one: each article answered with the SKU this run made for it.
async function answerMatchQuestion(driver, target) {
  const question = await driver.$('[data-testid="siv-match-question"]');
  if (!await question.waitForDisplayed({ timeout: 5000 }).then(() => true).catch(() => false)) return 0;
  const asked = await driver.execute(() => [...document.querySelectorAll('[data-testid="siv-match-question"] p.font-semibold')]
    .map((p) => p.textContent.replace(/\D/g, '')));
  for (const [i, article] of asked.entries()) {
    const sku = target[noZeros(article)]?.answer;
    assert(Boolean(sku), `the match question asks about article ${article}, one this run expects to answer`);
    const picked = await driver.executeAsync((index, term, doneCb) => {
      const input = document.querySelectorAll('[data-testid="siv-match-question"] input[role="combobox"]')[index];
      input.focus();
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
      setter.call(input, term);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      setTimeout(() => {
        const option = input.closest('div.rounded-lg').querySelector('li[role="option"] button');
        if (!option) { doneCb(false); return; }
        option.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        doneCb(true);
      }, 400);
    }, i, sku);
    assert(picked, `answered article ${article} with ${sku}`);
  }
  const confirmed = await driver.execute(() => {
    const b = [...document.querySelectorAll('[data-testid="siv-match-question"] button')].find((x) => /Remember and confirm/.test(x.textContent));
    if (!b || b.disabled) return false;
    b.click();
    return true;
  });
  assert(confirmed, 'Remember and confirm');
  return asked.length;
}

/**
 * One dump: pick these photos, read them, check nothing is asked about the manifest,
 * Confirm, Done. `screenshot` names the review's screenshot.
 */
async function dumpAndConfirm(driver, files, { label, sivCount, target, screenshot, shipmentNo }) {
  onlyThesePhotos(files);
  // "+ New SIV" → Gallery takes them to To enter; the set is opened there (ADR 0026).
  await newSivFromGallery(driver, files.length, pickAll);
  const pages = await waitReadingDone(driver, files.length, label);
  assert(pages.every((p) => p.state === 'read'), `${label}: every photo was read (${pages.map((p) => p.caption).join(' | ')})`);
  assert(pages.some((p) => /Load manifest/.test(p.caption)), `${label}: the load manifest page is recognised`);
  assert(await (await driver.$('[data-testid="photofill-set-aside"]')).isExisting(), `${label}: the load manifest is set aside, not entered`);
  // Nothing of the manifest is put in a box to check: outside the SIVs' own cards (whose
  // Load No is the same number), no field holds its Shipment No.
  const asked = await driver.execute((ship) => ({
    cards: document.querySelectorAll('[data-testid="review-siv"]').length,
    marks: document.querySelectorAll('[data-testid="review-mark"]').length,
    days: document.querySelectorAll('[data-testid="photofill-day-mark"]').length,
    confirmOff: document.querySelector('[data-testid="photofill-confirm"]')?.disabled ?? true,
    boxes: [...document.querySelectorAll('[data-testid="photofill-screen"] input')]
      .filter((i) => i.value === ship && !i.closest('[data-testid="review-siv"]')).length,
  }), shipmentNo);
  assert(asked.cards === sivCount, `${label}: only the SIVs are papers to review (${asked.cards})`);
  assert(asked.marks === 0 && asked.days === 0 && asked.boxes === 0, `${label}: nothing is asked (${JSON.stringify(asked)})`);
  assert(!asked.confirmOff, `${label}: Confirm is on — the manifest does not hold it`);
  await driver.execute(() => document.querySelector('[data-testid="photofill-set-aside"]')?.scrollIntoView({ block: 'center' }));
  await shot(driver, screenshot);
  await clickTestId(driver, 'photofill-confirm');
  await answerMatchQuestion(driver, target);
  await waitForTestId(driver, 'photofill-result', { timeout: 60000 });
  await clickTestId(driver, 'photofill-done');
  await driver.waitUntil(async () => !(await (await driver.$('[data-testid="photofill-screen"]')).isExisting()), { timeout: 10000 });
  await backToIncoming(driver);
}

/** The truckload of a Load No, once its manifest's reading has reached the server. */
async function waitManifestCheck(loadNo) {
  let detail = null;
  for (let i = 0; i < 60; i += 1) {
    const rows = (await api(`/incoming/truckloads?q=${loadNo}`))
      .filter((t) => (t.sivs || []).some((x) => noZeros(x.load_no) === noZeros(loadNo)));
    if (rows.length === 1) {
      detail = await api(`/incoming/truckloads/${rows[0].id}`);
      if (detail.manifest_check) return detail;
    }
    await wait(2000);
  }
  return detail;
}

/** Open the truckload from the sheet by one of its SIVs, and read its manifest line. */
async function openAndReadLine(driver, deliveryNo, screenshot) {
  const opened = await driver.waitUntil(async () => driver.execute((no) => {
    const row = [...document.querySelectorAll('[data-testid="siv-list-row"]')].find((r) => r.offsetParent && r.dataset.deliveryNo === no);
    if (!row) return false;
    row.click();
    return true;
  }, deliveryNo), { timeout: 60000, interval: 2000, timeoutMsg: `SIV ${deliveryNo} is not on the Incoming sheet` });
  assert(opened, `SIV ${deliveryNo} opens its truckload`);
  await waitForTestId(driver, 'truckload-panel');
  await driver.waitUntil(async () => driver.execute(() => Boolean(document.querySelector('[data-testid="truckload-day"]'))),
    { timeout: 30000, interval: 1000 });
  await wait(1500);
  const line = await driver.execute(() => {
    const el = document.querySelector('[data-testid="truckload-manifest-line"]');
    return el ? { text: el.textContent.trim(), state: el.dataset.state, button: Boolean(el.querySelector('button')) } : null;
  });
  await shot(driver, screenshot);
  await driver.execute(() => document.querySelector('[aria-label="Close truckload"]')?.click());
  await driver.waitUntil(async () => !(await (await driver.$('[data-testid="truckload-panel"]')).isExisting()), { timeout: 10000 });
  return line;
}

async function run() {
  await mkdir(shots, { recursive: true });
  const login = await fetch(`${apiBase}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'alvin@leyblestore.com', password }) });
  token = (await login.json()).token;
  if (!token) throw new Error(`Observer login failed: ${login.status}`);

  // Two trucks of invented papers, their numbers apart.
  const n = Number(String(Date.now()).slice(-5));
  const make = (k, dir) => JSON.parse(execFileSync('node', [path.join(here, '../fixtures/make-photofill-papers.mjs'), `${output}/${dir}`, String(k)], { encoding: 'utf8' }));
  const one = make(n, 'papers-all-in');
  const two = make((n + 50000) % 100000, 'papers-short');
  const fileOf = (made, name) => made.files.find((f) => f.endsWith(name));
  if (standIn) {
    for (const made of [one, two]) {
      const truck = makeTruck(made.n);
      const a = sivAnswers(truck.sivA);
      const [b] = sivAnswers(truck.sivB);
      addStandInAnswers(standIn, [
        [fileOf(made, 'clean/1-manifest.jpg'), manifestAnswer(truck.manifest)],
        [fileOf(made, 'clean/2-siv-a-page2.jpg'), a[1]], [fileOf(made, 'clean/4-siv-a-page1-sideways.jpg'), a[0]],
        [fileOf(made, 'clean/3-siv-b.jpg'), b],
      ]);
    }
  }

  // What each article lands on: a remembered match, or a throwaway product this run names.
  const remembered = await api('/incoming/article-matches');
  const target = {};
  for (const article of ['900101', '900102', '900103', '900104']) {
    const m = remembered.find((r) => noZeros(r.article_no) === article);
    if (m) { target[article] = { id: m.product_id, answer: null }; continue; }
    const sku = `MC${n}-${article.slice(-1)}`;
    const p = await api('/products', { method: 'POST', body: { name: `Manifest test ${article.slice(-1)}`, unit: 'case', sku, category: 'Test' } });
    target[article] = { id: (p.product || p).id, answer: sku };
  }

  const driver = await createDriver({ udid: serial });
  try {
    await switchToWebview(driver);
    await driver.waitUntil(() => driver.execute(() => Boolean(
      document.querySelector('input[type="email"]') || document.querySelector('[data-testid="nav-link-dashboard"]')
    )), { timeout: 90000, interval: 2000, timeoutMsg: 'the app did not paint its login or Dashboard route' });
    await loginAs(driver, { email: 'josie@leyblestore.com', password });
    await showEverything(driver);
    await navigateTo(driver, 'incoming');

    // ── One truck, every paper in ──────────────────────────────────────────────
    await dumpAndConfirm(driver, [
      fileOf(one, 'clean/1-manifest.jpg'), fileOf(one, 'clean/2-siv-a-page2.jpg'),
      fileOf(one, 'clean/3-siv-b.jpg'), fileOf(one, 'clean/4-siv-a-page1-sideways.jpg'),
    ], { label: 'every paper', sivCount: 2, target, screenshot: 'dump-review-manifest', shipmentNo: one.shipment_no });
    const d1 = await waitManifestCheck(one.shipment_no);
    assert(Boolean(d1?.manifest_check), `the server holds the manifest's reading for truck ${one.shipment_no}`);
    const all = await openAndReadLine(driver, one.delivery_nos[1], 'line-all-papers-in');
    assert(all?.text === 'Load manifest · All papers in', `the truckload says all papers are in ("${all?.text}")`);
    assert(all.state === 'all-in' && !all.button, 'a line, not a step');

    // ── Another truck, SIV B missing ──────────────────────────────────────────
    await dumpAndConfirm(driver, [
      fileOf(two, 'clean/1-manifest.jpg'), fileOf(two, 'clean/2-siv-a-page2.jpg'), fileOf(two, 'clean/4-siv-a-page1-sideways.jpg'),
    ], { label: 'SIV B missing', sivCount: 1, target, screenshot: 'dump-review-manifest-short', shipmentNo: two.shipment_no });
    const d2 = await waitManifestCheck(two.shipment_no);
    assert(Boolean(d2?.manifest_check), `the server holds the manifest's reading for truck ${two.shipment_no}`);
    const short = await openAndReadLine(driver, two.delivery_nos[0], 'line-article-short');
    assert(short?.text === 'Load manifest · 900103 · 4 cases short, 900104 · 8 cases short',
      `the truckload names the articles short and their cases ("${short?.text}")`);
    assert(short.state === 'gaps' && !short.button, 'a line, not a step');
    const serverLine = d2.manifest_check.line;
    assert(serverLine.all_in === false && serverLine.short.length === 2, `the server says the same (${JSON.stringify(serverLine)})`);
  } finally {
    removeTestPhotos();
    await driver.deleteSession();
  }
}

run().then(() => { console.log('manifest-check: done'); }, (err) => { console.error(err); process.exit(1); });
