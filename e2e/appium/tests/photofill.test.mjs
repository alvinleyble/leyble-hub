// Incoming papers by photo, on one device against one throwaway LOCAL backend: start a
// truckload by photo, take one photo with the device camera (the emulator's made-up scene
// must come back as a photo and be refused), pick the synthetic papers of one truck in
// the system photo picker in any order (one page sideways, one SIV photographed twice, a
// photo too small, a page that is no paper), answer the match question, Confirm, and
// check that stock went up by the SIVs' cases and the truckload is Complete. Then reopen
// the truckload and open one of its photos full screen.
//
// Every paper is invented (client/test/fixtures/syntheticPapers.mjs, rendered by
// fixtures/make-photofill-papers.mjs) and its numbers differ on every run. The test
// creates four throwaway products on the backend for the match question, so never
// point it at a shared or production database.
//
//   DEVICE_UDID=emulator-5558 TEST_API_URL=http://localhost:3000 \
//     TEST_OUTPUT_DIR=/tmp/photofill npm run test:photofill
import { execFileSync } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDriver, switchToWebview, assert } from '../helpers/driver.js';
import { loginAs, navigateTo, showEverything } from '../helpers/auth.js';
import { clickTestId, waitForTestId } from '../helpers/ui.js';

const serial = process.env.DEVICE_UDID || 'emulator-5558';
const apiBase = process.env.TEST_API_URL;
const output = process.env.TEST_OUTPUT_DIR;
const password = process.env.LOGIN_PASSWORD || 'leyble123';
if (!['emulator-5556', 'emulator-5558'].includes(serial)) throw new Error('DEVICE_UDID must be a dedicated test emulator (emulator-5556 or emulator-5558).');
if (!apiBase || !['localhost', '127.0.0.1'].includes(new URL(apiBase).hostname)) throw new Error('TEST_API_URL must point at the throwaway localhost backend.');
if (!output) throw new Error('TEST_OUTPUT_DIR is required.');
const adb = process.env.ANDROID_HOME ? `${process.env.ANDROID_HOME}/platform-tools/adb` : 'adb';
const here = path.dirname(fileURLToPath(import.meta.url));
const shots = `${output}/screenshots`;
const DEVICE_DIR = '/sdcard/Pictures/leyble-photofill-test';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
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

// The system photo picker lists the newest photos first and names none of them, so the
// device's test folder holds exactly the photos of one pick at a time.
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
    .map((p) => ({ state: p.dataset.state, refusal: p.dataset.refusal || '', caption: p.querySelector('[data-testid="photofill-page-caption"]')?.textContent.trim() })));
}
async function waitReadingDone(driver, count, label, { onReading } = {}) {
  let shot = false;
  await driver.waitUntil(async () => {
    const pages = await pageStates(driver);
    if (!shot && onReading && pages.some((p) => p.state === 'reading')) { shot = true; await onReading(); }
    return pages.length === count && pages.every((p) => p.state !== 'waiting' && p.state !== 'reading');
  }, { timeout: 180000, interval: 1500, timeoutMsg: `${label}: the photos were not all read` });
  return pageStates(driver);
}

// Ticks every photo the picker shows, checking each tick took, then taps Done.
async function pickAll(driver, count) {
  await clickTestId(driver, 'photofill-pick');
  await driver.switchContext('NATIVE_APP');
  const thumbs = await driver.$$('//*[starts-with(@content-desc, "Photo taken")]');
  await driver.waitUntil(async () => (await driver.$$('//*[starts-with(@content-desc, "Photo taken")]')).length >= count,
    { timeout: 20000, interval: 1000, timeoutMsg: 'the photo picker did not list the test photos' });
  const listed = await driver.$$('//*[starts-with(@content-desc, "Photo taken")]');
  assert(listed.length === count, `the photo picker lists the ${count} test photos (${listed.length || thumbs.length})`);
  for (const t of listed) await t.click();
  const chosen = await driver.$(`//*[@content-desc="${count} photos or videos selected" or @content-desc="${count} photo or video selected" or @content-desc="${count} item selected" or @content-desc="${count} items selected"]`);
  assert(await chosen.isExisting() || count === 1, `ticked all ${count} photos`);
  await (await driver.$('//*[@text="Done" or @text="Add"]')).click();
  await switchToWebview(driver);
}

async function run() {
  await mkdir(shots, { recursive: true });
  const login = await fetch(`${apiBase}/api/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'alvin@leyblestore.com', password }) });
  token = (await login.json()).token;
  if (!token) throw new Error(`Observer login failed: ${login.status}`);

  // The papers, invented and different on every run.
  const n = Number(String(Date.now()).slice(-5));
  const made = JSON.parse(execFileSync('node', [path.join(here, '../fixtures/make-photofill-papers.mjs'), `${output}/papers`, String(n)], { encoding: 'utf8' }));
  const file = (name) => made.files.find((f) => f.endsWith(name));

  // What each article on these papers should land on: a match the backend already
  // remembers, or a throwaway product this run answers the question with.
  const ARTICLES = { 900101: 30, 900102: 12, 900103: 10, 900104: 8 };
  const remembered = await api('/incoming/article-matches');
  const target = {};
  for (const article of Object.keys(ARTICLES)) {
    const m = remembered.find((r) => noZeros(r.article_no) === article);
    if (m) { target[article] = { id: m.product_id, answer: null }; continue; }
    const sku = `PF${n}-${article.slice(-1)}`;
    const p = await api('/products', { method: 'POST', body: { name: `Photo test ${article.slice(-1)}`, unit: 'case', sku, category: 'Test' } });
    target[article] = { id: (p.product || p).id, answer: sku };
  }
  const stockOf = async () => Object.fromEntries((await api('/products?include_inactive=true')).map((p) => [p.id, Number(p.current_stock)]));
  const before = await stockOf();

  const driver = await createDriver({ udid: serial });
  try {
    await switchToWebview(driver);
    await driver.waitUntil(() => driver.execute(() => Boolean(
      document.querySelector('input[type="email"]') || document.querySelector('[data-testid="nav-link-dashboard"]')
    )), { timeout: 90000, interval: 2000, timeoutMsg: 'the app did not paint its login or Dashboard route' });
    await loginAs(driver, { email: 'josie@leyblestore.com', password });
    await showEverything(driver);
    await navigateTo(driver, 'incoming');
    await clickTestId(driver, 'truckload-photo');
    await waitForTestId(driver, 'photofill-screen');
    await driver.saveScreenshot(`${shots}/photofill-start.png`);

    // The camera: whatever the device's camera app returns comes back as a photo. The
    // emulator's made-up scene is no paper and smaller than 2,000 px, so it is refused.
    await clickTestId(driver, 'photofill-take');
    await driver.switchContext('NATIVE_APP');
    const shutter = await driver.$('id=com.android.camera2:id/shutter_button');
    await shutter.waitForDisplayed({ timeout: 30000 });
    await shutter.click();
    const done = await driver.$('id=com.android.camera2:id/done_button');
    await done.waitForDisplayed({ timeout: 30000 });
    await done.click();
    await switchToWebview(driver);
    let pages = await waitReadingDone(driver, 1, 'camera');
    assert(pages[0].state === 'refused' && ['small', 'not-paper'].includes(pages[0].refusal),
      `the camera's photo came back and was refused with a request to take it again (${pages[0].refusal}: "${pages[0].caption}")`);
    await driver.saveScreenshot(`${shots}/photofill-camera-refused.png`);
    await clickTestId(driver, 'photofill-page-remove');
    await driver.waitUntil(async () => (await pageStates(driver)).length === 0, { timeout: 10000, timeoutMsg: 'the refused photo was not removed' });

    // The truck's papers, out of order, one page sideways.
    onlyThesePhotos([file('clean/1-manifest.jpg'), file('clean/2-siv-a-page2.jpg'), file('clean/3-siv-b.jpg'), file('clean/4-siv-a-page1-sideways.jpg')]);
    await pickAll(driver, 4);
    pages = await waitReadingDone(driver, 4, 'first pick', {
      onReading: async () => {
        const progress = await driver.$('[data-testid="photofill-progress"]');
        if (await progress.isDisplayed()) await driver.saveScreenshot(`${shots}/photofill-reading.png`);
      },
    });
    assert(pages.every((p) => p.state === 'read'), `all four pages were read (${pages.map((p) => p.caption).join(' | ')})`);

    // SIV B again, a photo too small, and a page that is no paper.
    onlyThesePhotos([file('clean/5-siv-b-again.jpg'), file('refuse/1-too-small.jpg'), file('refuse/2-not-a-paper.jpg')]);
    await pickAll(driver, 3);
    pages = await waitReadingDone(driver, 7, 'second pick');
    const refusals = pages.filter((p) => p.state === 'refused').map((p) => p.refusal).sort();
    assert(JSON.stringify(refusals) === JSON.stringify(['not-paper', 'small']), `the small photo and the page that is no paper were refused (${refusals.join(', ')})`);
    const repeats = await driver.$('[data-testid="photofill-repeats"]');
    assert(await repeats.isDisplayed(), `the person is told SIV B was photographed twice: "${(await repeats.getText()).trim()}"`);
    await driver.execute(() => document.querySelector('[data-testid="photofill-page"][data-state="refused"]')?.scrollIntoView({ block: 'center' }));
    await driver.saveScreenshot(`${shots}/photofill-refused.png`);

    // The review: the two SIVs and the manifest, read clean, and the papers check agrees.
    const statuses = await driver.execute(() => [...document.querySelectorAll('[data-testid="review-paper-status"]')].map((e) => e.textContent.trim()));
    assert(statuses.length === 3 && statuses.every((s) => s === 'Ready'), `the load manifest and both SIVs are Ready (${statuses.join(', ')})`);
    const deliveryNos = await driver.execute(() => [...document.querySelectorAll('[data-testid="review-delivery-no"]')].map((e) => e.value));
    assert(made.delivery_nos.every((d) => deliveryNos.includes(d)), `both Delivery Nos were read (${deliveryNos.join(', ')})`);
    assert(await (await driver.$('[data-testid="photofill-check-agree"]')).isExisting(), 'the load manifest and the SIVs agree');
    await driver.execute(() => document.querySelector('[data-testid="photofill-check"]')?.scrollIntoView({ block: 'start' }));
    await driver.saveScreenshot(`${shots}/photofill-review-clean.png`);

    // Confirm, answering the match question for any article this store has not matched.
    await clickTestId(driver, 'photofill-confirm');
    const question = await driver.$('[data-testid="siv-match-question"]');
    if (await question.waitForDisplayed({ timeout: 5000 }).then(() => true).catch(() => false)) {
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
      if (asked.length) await driver.saveScreenshot(`${shots}/photofill-match-question.png`);
      const confirmed = await driver.execute(() => {
        const b = [...document.querySelectorAll('[data-testid="siv-match-question"] button')].find((x) => /Remember and confirm/.test(x.textContent));
        if (!b || b.disabled) return false;
        b.click();
        return true;
      });
      assert(confirmed, 'Remember and confirm');
    }
    const complete = await driver.$('[data-testid="photofill-result-complete"]');
    await complete.waitForDisplayed({ timeout: 60000 });
    assert(true, `the result says: "${(await complete.getText()).trim()}"`);
    await driver.saveScreenshot(`${shots}/photofill-confirmed.png`);

    // The backend: one truckload, Complete, and stock up by each article's cases.
    const list = await api(`/incoming/truckloads?q=${made.shipment_no}`);
    const rows = (Array.isArray(list) ? list : list.truckloads || list.rows || []).filter((t) => noZeros(t.shipment_no) === noZeros(made.shipment_no));
    assert(rows.length === 1, `one truckload holds Shipment Number ${made.shipment_no}`);
    assert(rows[0].status === 'complete', `that truckload is Complete (${rows[0].status})`);
    assert(Number(rows[0].siv_count) === 2, `it holds both SIVs (${rows[0].siv_count})`);
    const after = await stockOf();
    const expected = {};
    for (const [article, cases] of Object.entries(ARTICLES)) expected[target[article].id] = (expected[target[article].id] || 0) + cases;
    for (const [id, cases] of Object.entries(expected)) {
      assert(after[id] - before[id] === cases, `product ${id}: stock went up by ${cases} cases (${before[id]} → ${after[id]})`);
    }

    // Reopen the truckload: its photos are on this device and open full screen.
    await clickTestId(driver, 'photofill-done');
    await driver.waitUntil(async () => !(await (await driver.$('[data-testid="photofill-screen"]')).isExisting()), { timeout: 10000 });
    const opened = await driver.execute((ship) => {
      const row = [...document.querySelectorAll('[data-testid="truckload-row"]')].find((r) => r.offsetParent && r.textContent.includes(ship));
      if (!row) return false;
      row.click();
      return true;
    }, made.shipment_no);
    assert(opened, 'the truckload is on the Incoming list');
    await waitForTestId(driver, 'truckload-photos');
    const thumbs = await driver.$$('[data-testid="truckload-photo-strip"] [data-testid="paper-photo-thumb"]');
    assert(thumbs.length === 4, `the truckload shows the 4 photos its papers were read from (${thumbs.length})`);
    await driver.execute(() => document.querySelector('[data-testid="truckload-photos"]')?.scrollIntoView({ block: 'start' }));
    await driver.saveScreenshot(`${shots}/photofill-truckload-photos.png`);
    await driver.execute(() => document.querySelector('[data-testid="truckload-photo-strip"] [data-testid="paper-photo-thumb"]').click());
    await waitForTestId(driver, 'photo-viewer');
    await clickTestId(driver, 'photo-viewer-zoom-in');
    await wait(500);
    await driver.saveScreenshot(`${shots}/photofill-photo-full-screen.png`);
    await clickTestId(driver, 'photo-viewer-close');
    assert(true, 'a photo opened full screen and zoomed');
  } finally {
    await driver.deleteSession().catch(() => {});
    removeTestPhotos();
  }
}

run().then(() => console.log('photofill: all passed')).catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
