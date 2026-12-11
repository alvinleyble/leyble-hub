// Incoming papers by photo, on one device against one throwaway LOCAL backend: start a
// truckload by photo, take one photo with the device camera (the emulator's made-up scene
// must come back as a photo and be refused), pick the synthetic papers of one truck in
// the system photo picker in any order (one page sideways, one SIV photographed twice, a
// page that is no paper), answer the match question, Confirm, and
// check that stock went up by the SIVs' cases and the truckload is Complete. Then reopen
// the truckload and open one of its photos full screen.
//
// Then, inside an open truckload: Add papers by photo must be what a tap reaches (on top
// of the truckload, not under it), and Done must land back on the same truckload showing
// the paper just added — twice, once while the truckload is still only on this device and
// once after it synced. Last, a set of photos with no paper read: "Throw these photos
// away" is offered and takes its card off the Incoming list; removing its only photo does
// too; and a card the old screen left behind (its photo file already gone) opens and is
// thrown away.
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

// What a tap at the centre of a control reaches. A WebView click succeeds even on a
// covered element, so this asks the page which element is really on top there.
async function tapReaches(driver, id) {
  return driver.execute((tid) => {
    const el = document.querySelector(`[data-testid="${tid}"]`);
    if (!el) return { found: false };
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return {
      found: true,
      itself: Boolean(top && el.contains(top)),
      inScreen: Boolean(top?.closest('[data-testid="photofill-screen"]')),
      inPanel: Boolean(top?.closest('[data-testid="truckload-panel"]')),
    };
  }, id);
}
async function assertOnTop(driver, id, where) {
  const hit = await tapReaches(driver, id);
  assert(hit.found && hit.itself && hit.inScreen && !hit.inPanel,
    `a tap on ${id} reaches it, on the photo screen, not the truckload underneath (${where}: ${JSON.stringify(hit)})`);
}
const panelText = (driver) => driver.execute(() => document.querySelector('[data-testid="truckload-panel"]')?.textContent || '');
const cardCount = (driver) => driver.execute(() => document.querySelectorAll('[data-testid="photofill-continue"]').length);
async function clickButton(driver, text) {
  const clicked = await driver.execute((t) => {
    const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === t && x.offsetParent);
    if (!b) return false;
    b.click();
    return true;
  }, text);
  assert(clicked, `tapped "${text}"`);
}
// Confirm, then Done: back to whatever the photo screen was opened from.
async function confirmAndDone(driver) {
  await clickTestId(driver, 'photofill-confirm');
  await waitForTestId(driver, 'photofill-result', { timeout: 60000 });
  await clickTestId(driver, 'photofill-done');
  await driver.waitUntil(async () => !(await (await driver.$('[data-testid="photofill-screen"]')).isExisting()), { timeout: 10000 });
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
    // emulator's made-up scene is read like any photo, whatever its size, and refused as
    // no paper.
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
    assert(pages[0].state === 'refused' && pages[0].refusal === 'not-paper',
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

    // SIV B again, and a page that is no paper.
    onlyThesePhotos([file('clean/5-siv-b-again.jpg'), file('refuse/2-not-a-paper.jpg')]);
    await pickAll(driver, 2);
    pages = await waitReadingDone(driver, 6, 'second pick');
    const refusals = pages.filter((p) => p.state === 'refused').map((p) => p.refusal).sort();
    assert(JSON.stringify(refusals) === JSON.stringify(['not-paper']), `the page that is no paper was refused, and nothing for its size (${refusals.join(', ')})`);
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
    await driver.execute(() => document.querySelector('[aria-label="Close truckload"]')?.click());
    await driver.waitUntil(async () => !(await (await driver.$('[data-testid="truckload-panel"]')).isExisting()), { timeout: 10000 });

    // ── Inside an open truckload: Add papers by photo ──────────────────────────
    // A second truck, its numbers apart from the first's. Its articles are matched now.
    const n2 = (n + 50000) % 100000;
    const made2 = JSON.parse(execFileSync('node', [path.join(here, '../fixtures/make-photofill-papers.mjs'), `${output}/papers2`, String(n2)], { encoding: 'utf8' }));
    const file2 = (name) => made2.files.find((f) => f.endsWith(name));
    const [sivA2, sivB2] = made2.delivery_nos;

    // A truckload started on this device, open, and papers by photo opened from it.
    await clickTestId(driver, 'truckload-new');
    await clickButton(driver, 'Start truckload');
    await waitForTestId(driver, 'truckload-add-photo');
    await clickTestId(driver, 'truckload-add-photo');
    await waitForTestId(driver, 'photofill-take');
    await assertOnTop(driver, 'photofill-take', 'opened inside a truckload');
    await assertOnTop(driver, 'photofill-pick', 'opened inside a truckload');
    await assertOnTop(driver, 'photofill-close', 'opened inside a truckload');
    assert(await (await driver.$('[data-testid="truckload-panel"]')).isExisting(), 'the truckload stays open underneath');
    await driver.saveScreenshot(`${shots}/photofill-from-truckload.png`);

    // Close it: back on the same truckload.
    await clickTestId(driver, 'photofill-close');
    await driver.waitUntil(async () => !(await (await driver.$('[data-testid="photofill-screen"]')).isExisting()), { timeout: 10000 });
    assert(/Started on this device/.test(await panelText(driver)), 'X goes back to the same truckload, still open');

    // One SIV by photo; Confirm, Done: back on the truckload, the SIV on it.
    await clickTestId(driver, 'truckload-add-photo');
    await waitForTestId(driver, 'photofill-take');
    await assertOnTop(driver, 'photofill-pick', 'opened again');
    onlyThesePhotos([file2('clean/3-siv-b.jpg')]);
    await pickAll(driver, 1);
    pages = await waitReadingDone(driver, 1, 'one SIV, inside the truckload');
    assert(pages[0].state === 'read', `the SIV was read (${pages[0].caption})`);
    await confirmAndDone(driver);
    await waitForTestId(driver, 'truckload-panel');
    await driver.waitUntil(async () => (await panelText(driver)).includes(sivB2), { timeout: 30000, interval: 1000, timeoutMsg: `the truckload does not show SIV ${sivB2}` });
    assert(true, `Done lands back on the same truckload, showing SIV ${sivB2} just added`);

    // Once it synced it is the server's truckload: add the other SIV the same way.
    await driver.waitUntil(async () => !/Started on this device/.test(await panelText(driver)), { timeout: 60000, interval: 2000, timeoutMsg: 'the truckload did not sync' });
    await clickTestId(driver, 'truckload-add-photo');
    await waitForTestId(driver, 'photofill-take');
    await assertOnTop(driver, 'photofill-take', 'opened inside the synced truckload');
    onlyThesePhotos([file2('clean/2-siv-a-page2.jpg'), file2('clean/4-siv-a-page1-sideways.jpg')]);
    await pickAll(driver, 2);
    pages = await waitReadingDone(driver, 2, 'the other SIV, inside the synced truckload');
    assert(pages.every((p) => p.state === 'read'), `both pages were read (${pages.map((p) => p.caption).join(' | ')})`);
    await confirmAndDone(driver);
    await waitForTestId(driver, 'truckload-panel');
    await driver.waitUntil(async () => { const t = await panelText(driver); return t.includes(sivA2) && t.includes(sivB2); },
      { timeout: 30000, interval: 1000, timeoutMsg: `the truckload does not show both SIVs ${sivA2} and ${sivB2}` });
    assert(true, `back on the same truckload, showing both SIVs (${sivA2}, ${sivB2})`);
    await driver.execute(() => document.querySelector('[data-testid="truckload-photos"]')?.scrollIntoView({ block: 'start' }));
    await driver.saveScreenshot(`${shots}/photofill-back-on-truckload.png`);
    await driver.execute(() => document.querySelector('[aria-label="Close truckload"]')?.click());
    await driver.waitUntil(async () => !(await (await driver.$('[data-testid="truckload-panel"]')).isExisting()), { timeout: 10000 });

    // ── A set with no paper read can always be removed ─────────────────────────
    const before2 = await cardCount(driver);
    const startNoPaper = async () => {
      await clickTestId(driver, 'truckload-photo');
      await waitForTestId(driver, 'photofill-take');
      onlyThesePhotos([file2('refuse/2-not-a-paper.jpg')]);
      await pickAll(driver, 1);
      pages = await waitReadingDone(driver, 1, 'a page that is no paper');
      assert(pages[0].state === 'refused', 'the page that is no paper was refused');
      await clickTestId(driver, 'photofill-close');
      await driver.waitUntil(async () => (await cardCount(driver)) === before2 + 1, { timeout: 10000, timeoutMsg: 'the unfinished set is not on the Incoming list' });
      await driver.execute(() => [...document.querySelectorAll('[data-testid="photofill-continue"]')][0].click());
      await waitForTestId(driver, 'photofill-screen');
      await driver.waitUntil(async () => (await pageStates(driver)).length === 1, { timeout: 10000 });
    };

    // Thrown away.
    await startNoPaper();
    assert(await (await driver.$('[data-testid="photofill-discard-open"]')).isDisplayed(), '"Throw these photos away" is offered for a set with no paper read');
    await driver.saveScreenshot(`${shots}/photofill-throw-away-offered.png`);
    await clickTestId(driver, 'photofill-discard-open');
    await waitForTestId(driver, 'photofill-discard-yes');
    await driver.execute(() => document.querySelector('[data-testid="photofill-discard-yes"]').scrollIntoView({ block: 'center' }));
    await driver.saveScreenshot(`${shots}/photofill-throw-away-confirm.png`);
    await clickTestId(driver, 'photofill-discard-yes');
    await driver.waitUntil(async () => !(await (await driver.$('[data-testid="photofill-screen"]')).isExisting()), { timeout: 10000 });
    await driver.waitUntil(async () => (await cardCount(driver)) === before2, { timeout: 10000, timeoutMsg: 'the thrown-away set is still on the Incoming list' });
    assert(true, 'thrown away: its card is gone from the Incoming list');
    await driver.saveScreenshot(`${shots}/photofill-thrown-away-list.png`);

    // Its only photo removed.
    await startNoPaper();
    await clickTestId(driver, 'photofill-page-remove');
    await driver.waitUntil(async () => (await pageStates(driver)).length === 0, { timeout: 10000 });
    await clickTestId(driver, 'photofill-close');
    await driver.waitUntil(async () => (await cardCount(driver)) === before2, { timeout: 10000, timeoutMsg: 'the set whose only photo was removed is still on the Incoming list' });
    assert(true, 'its only photo removed: its card is gone from the Incoming list');

    // A card the old screen left behind: kept, its photo file already deleted.
    await driver.executeAsync((done) => {
      const id = `ps-left-${Date.now()}`;
      const session = {
        id, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), day: new Date().toISOString().slice(0, 10),
        target: { kind: 'new', client_key: `tl-${id}` }, papers: [], repeats: [],
        pages: [{ id: 'pg-gone', state: 'refused', refusal: 'not-paper', kind: null, placed: null,
          photo: { id: 'gone', path: '/data/user/0/com.leyble.hub/files/photos/left-behind-test.jpg', url: null, thumbUrl: null, w: 1800, h: 2600 } }],
      };
      window.Capacitor.Plugins.Preferences.set({ key: `v25.photofill.${id}`, value: JSON.stringify(session) }).then(() => done(true), () => done(false));
    });
    await navigateTo(driver, 'dashboard');
    await navigateTo(driver, 'incoming');
    await driver.waitUntil(async () => (await cardCount(driver)) === before2 + 1, { timeout: 15000, timeoutMsg: 'the left-behind card is not on the Incoming list' });
    await driver.execute(() => [...document.querySelectorAll('[data-testid="photofill-continue"]')][0].click());
    await waitForTestId(driver, 'photofill-discard-open');
    await clickTestId(driver, 'photofill-discard-open');
    await clickTestId(driver, 'photofill-discard-yes');
    await driver.waitUntil(async () => (await cardCount(driver)) === before2, { timeout: 10000, timeoutMsg: 'the left-behind card is still on the Incoming list' });
    assert(true, 'a card left behind with its photo file gone opens and is thrown away');
  } finally {
    await driver.deleteSession().catch(() => {});
    removeTestPhotos();
  }
}

run().then(() => console.log('photofill: all passed')).catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
