// Incoming papers by photo, on one device against one throwaway LOCAL backend: "+ New SIV"
// → Camera or Gallery takes photos to "To enter" (ADR 0026), and each set is opened from
// there on this same device and read: take one photo with the device camera (the emulator's
// made-up scene must come back as a photo and be refused), pick the synthetic papers of
// one truck in the system photo picker in any order (one page sideways, one SIV
// photographed twice, a page that is no paper, the load manifest — set aside, never
// entered); no day is asked (the truck's day is the papers' printed date minus one, a first
// guess); answer the match question, Confirm, and check that stock went up by the SIVs'
// cases and both SIVs are on one truckload, the truckload of their Load No, dated the day
// before its papers. Then reopen the truckload and open one of its photos full screen.
//
// Then a second truck: one SIV from the list starts its truckload; inside that truckload,
// Add papers by photo must be what a tap reaches (on top of the truckload, not under it),
// and Done must land back on the same truckload showing the paper just added. Last, a set
// of photos with no paper read: "Throw these photos away" is offered and takes its card
// off To enter; removing its only photo does too; and a card the old screen left
// behind (its photo file already gone) opens and is thrown away.
//
// Then a dump: three trucks' SIVs at once. No day is asked; the truck nobody can date (its
// SIV has no date printed) is marked alone; Confirm enters the clean SIVs into their
// trucks and leaves that one; its day picked, the same Confirm enters it.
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
import { testDevice } from '../helpers/devices.js';
import { loginAs, navigateTo, showEverything } from '../helpers/auth.js';
import { clickTestId, waitForTestId } from '../helpers/ui.js';
import {
  backToIncoming, finishTaking, newSivFromGallery as takeAndOpen, openNewestSet, openToEnter, toEnterCount,
} from '../helpers/toEnter.js';
import { dayBefore, makeTruck, printedDate } from '../../../client/test/fixtures/syntheticPapers.mjs';
import { addStandInAnswers, sivAnswers } from '../fixtures/second-reader-answers.mjs';

// The server's second reader. With a backend started with SECOND_READER=stand-in and
// SECOND_READER_STAND_IN_FILE=<file>, give the same <file> here: every SIV photo this test
// pushes is answered from it, and the second reader's part of the test runs. Without it
// the backend's reader is off and the test runs as before there was one.
const standIn = process.env.SECOND_READER_STAND_IN_FILE || null;
// The second reader's answers for a truck's clean papers, read exactly as printed.
function answerCleanTruck(made) {
  if (!standIn) return;
  const truck = makeTruck(made.n, { printed: printedDate(made.days.main) });
  const a = sivAnswers(truck.sivA);
  const [b] = sivAnswers(truck.sivB);
  const f = (name) => made.files.find((x) => x.endsWith(name));
  addStandInAnswers(standIn, [
    [f('clean/2-siv-a-page2.jpg'), a[1]], [f('clean/4-siv-a-page1-sideways.jpg'), a[0]],
    [f('clean/3-siv-b.jpg'), b], [f('clean/5-siv-b-again.jpg'), b],
  ]);
}
function connection(enabled) {
  execFileSync(adb, ['-s', serial, 'shell', 'svc', 'wifi', enabled ? 'enable' : 'disable']);
  // Wi-Fi-only AVDs (including tablets) do not expose the telephony service.
  const phoneService = execFileSync(adb, ['-s', serial, 'shell', 'service', 'check', 'phone'], { encoding: 'utf8' });
  if (phoneService.includes(': found')) execFileSync(adb, ['-s', serial, 'shell', 'svc', 'data', enabled ? 'enable' : 'disable']);
}

const serial = testDevice();
const apiBase = process.env.TEST_API_URL;
const output = process.env.TEST_OUTPUT_DIR;
const password = process.env.LOGIN_PASSWORD || 'leyble123';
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
async function waitReadingDone(driver, count, label, { onReading, second = Boolean(standIn) } = {}) {
  let shot = false;
  await driver.waitUntil(async () => {
    const pages = await pageStates(driver);
    if (!shot && onReading && pages.some((p) => p.state === 'reading')) { shot = true; await onReading(); }
    return pages.length === count && pages.every((p) => p.state !== 'waiting' && p.state !== 'reading');
  }, { timeout: 180000, interval: 1500, timeoutMsg: `${label}: the photos were not all read` });
  if (second) await waitSecondReadings(driver, label);
  return pageStates(driver);
}
// Every paper's second reading is in: no paper says it is waiting for it.
async function waitSecondReadings(driver, label) {
  await driver.waitUntil(async () => !(await driver.execute(() => Boolean(document.querySelector('[data-testid="review-second-waiting"]')))),
    { timeout: 120000, interval: 1500, timeoutMsg: `${label}: the second reading did not come in` });
}

// Ticks every photo the picker shows, checking each tick took, then taps Done.
// "+ New SIV" → Gallery: the photo screen opens straight into the chooser; tick these.
// "+ New SIV" → Gallery takes the photos to To enter (ADR 0026); the set is then opened
// from To enter on this same device, where it is read and reviewed.
async function newSivFromGallery(driver, count) {
  await takeAndOpen(driver, count, pickAll);
}

// `open: false` when the chooser is already open: "+ New SIV" → Gallery opens it itself.
async function pickAll(driver, count, { open = true } = {}) {
  if (open) await clickTestId(driver, 'photofill-pick');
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
// The sets waiting in To enter (its screen must be open).
const cardCount = toEnterCount;
// The day the truck came is never asked of papers that carry their printed date.
async function assertNoDayAsked(driver, where) {
  const marks = await driver.execute(() => document.querySelectorAll('[data-testid="photofill-day-mark"]').length);
  assert(marks === 0, `no day is asked (${where}: ${marks})`);
}
const statusOf = (driver) => driver.execute(() => Object.fromEntries([...document.querySelectorAll('[data-testid="review-siv"]')]
  .map((c) => [c.dataset.deliveryNo, c.querySelector('[data-testid="review-paper-status"]')?.textContent.trim()])));
const summaryText = (driver) => driver.execute(() => document.querySelector('[data-testid="photofill-summary"]')?.textContent.trim() || '');
const truckDayOf = (row) => new Date(row.received_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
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
  if (asked.length) await driver.saveScreenshot(`${shots}/photofill-match-question.png`);
  const confirmed = await driver.execute(() => {
    const b = [...document.querySelectorAll('[data-testid="siv-match-question"] button')].find((x) => /Remember and confirm/.test(x.textContent));
    if (!b || b.disabled) return false;
    b.click();
    return true;
  });
  assert(confirmed, 'Remember and confirm');
  return asked.length;
}
// Confirm, then Done: back to whatever the photo screen was opened from.
async function confirmAndDone(driver) {
  await clickTestId(driver, 'photofill-confirm');
  await waitForTestId(driver, 'photofill-result', { timeout: 60000 });
  await clickTestId(driver, 'photofill-done');
  await driver.waitUntil(async () => !(await (await driver.$('[data-testid="photofill-screen"]')).isExisting()), { timeout: 10000 });
  await backToIncoming(driver);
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
  // Both readers read the first truck alike: the papers are Ready with no mark, as before.
  answerCleanTruck(made);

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
    // "+ New SIV" → Camera: the photo screen opens straight into the camera. Whatever
    // the device's camera app returns comes back as a photo, and goes to To enter; opened
    // from there, the emulator's made-up scene is read like any photo, whatever its size,
    // and refused as no paper.
    await clickTestId(driver, 'new-siv');
    await driver.saveScreenshot(`${shots}/photofill-start.png`);
    await clickTestId(driver, 'new-siv-camera');
    await driver.switchContext('NATIVE_APP');
    const shutter = await driver.$('id=com.android.camera2:id/shutter_button');
    await shutter.waitForDisplayed({ timeout: 30000 });
    await shutter.click();
    const done = await driver.$('id=com.android.camera2:id/done_button');
    await done.waitForDisplayed({ timeout: 30000 });
    await done.click();
    await switchToWebview(driver);
    await finishTaking(driver, 1);
    await openToEnter(driver);
    await openNewestSet(driver);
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
    assert(await driver.execute(() => document.querySelectorAll('[data-testid="review-siv"]').length) === 2,
      'SIV B photographed twice is counted once: still two SIVs to review');
    const repeats = await driver.$('[data-testid="photofill-repeats"]');
    assert(await repeats.isDisplayed() && /was chosen twice\. It is counted once\./.test(await repeats.getText()),
      `the person is told SIV B was photographed twice: "${(await repeats.getText()).trim()}"`);
    await driver.execute(() => document.querySelector('[data-testid="photofill-page"][data-state="refused"]')?.scrollIntoView({ block: 'center' }));
    await driver.saveScreenshot(`${shots}/photofill-refused.png`);

    // The review: the two SIVs read clean; the load manifest set aside in one line.
    const statuses = await driver.execute(() => [...document.querySelectorAll('[data-testid="review-paper-status"]')].map((e) => e.textContent.trim()));
    assert(statuses.length === 2 && statuses.every((s) => s === 'Clean'), `both SIVs are Clean (${statuses.join(', ')})`);
    const deliveryNos = await driver.execute(() => [...document.querySelectorAll('[data-testid="review-delivery-no"]')].map((e) => e.value));
    assert(made.delivery_nos.every((d) => deliveryNos.includes(d)), `both Delivery Nos were read (${deliveryNos.join(', ')})`);
    assert(await (await driver.$('[data-testid="photofill-set-aside"]')).isExisting(), 'the load manifest is set aside, not entered');
    assert(await driver.execute(() => document.querySelectorAll('[data-testid="review-mark"]').length) === 0, 'a clean read raises no mark');
    // Today is not the day after the papers' printed date, and still nothing is asked.
    await assertNoDayAsked(driver, 'one truck, papers entered days later');
    assert(!await driver.execute(() => document.querySelector('[data-testid="photofill-confirm"]').disabled), 'Confirm is on');
    await driver.saveScreenshot(`${shots}/photofill-review-clean.png`);

    // Confirm, answering the match question for any article this store has not matched.
    await clickTestId(driver, 'photofill-confirm');
    await answerMatchQuestion(driver, target);
    const where = await driver.$('[data-testid="photofill-result-truckload"]');
    await where.waitForDisplayed({ timeout: 60000 });
    const whereText = (await where.getText()).trim();
    assert(whereText.includes(made.shipment_no), `the result says where the SIVs went: "${whereText}"`);
    await driver.saveScreenshot(`${shots}/photofill-confirmed.png`);

    // The backend: one truckload, the one of their Load No, and stock up by each article's cases.
    const list = await api(`/incoming/truckloads?q=${made.shipment_no}`);
    const rows = list.filter((t) => (t.sivs || []).some((x) => noZeros(x.load_no) === noZeros(made.shipment_no)));
    assert(rows.length === 1, `one truckload holds Load No ${made.shipment_no}`);
    assert(Number(rows[0].siv_count) === 2, `it holds both SIVs (${rows[0].siv_count})`);
    // The papers are printed on made.days.main (worked out from today, after the day stock
    // starts moving): the truck came the day before, a first guess.
    const truckDay = truckDayOf(rows[0]);
    assert(truckDay === dayBefore(made.days.main), `the truckload is dated the day before its papers' printed date, not today (${truckDay})`);
    assert(rows[0].day_source === 'guess', `and it is a first guess the AR may replace (${rows[0].day_source})`);
    const after = await stockOf();
    const expected = {};
    for (const [article, cases] of Object.entries(ARTICLES)) expected[target[article].id] = (expected[target[article].id] || 0) + cases;
    for (const [id, cases] of Object.entries(expected)) {
      assert(after[id] - before[id] === cases, `product ${id}: stock went up by ${cases} cases (${before[id]} → ${after[id]})`);
    }

    // Reopen the truckload: its photos are on this device and open full screen.
    await clickTestId(driver, 'photofill-done');
    await driver.waitUntil(async () => !(await (await driver.$('[data-testid="photofill-screen"]')).isExisting()), { timeout: 10000 });
    await backToIncoming(driver);
    // A line of the sheet opens its SIV's truckload.
    const opened = await driver.execute((nos) => {
      const row = [...document.querySelectorAll('[data-testid="siv-list-row"]')].find((r) => r.offsetParent && nos.includes(r.dataset.deliveryNo));
      if (!row) return false;
      row.click();
      return true;
    }, made.delivery_nos);
    assert(opened, 'its SIVs are on the Incoming sheet');
    await waitForTestId(driver, 'truckload-photos');
    const thumbs = await driver.$$('[data-testid="truckload-photo-strip"] [data-testid="paper-photo-thumb"]');
    assert(thumbs.length === 4, `the truckload shows the 4 photos its papers were read from, the set-aside load manifest's included (${thumbs.length})`);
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
    answerCleanTruck(made2);
    const [sivA2, sivB2] = made2.delivery_nos;

    // One SIV from the list: no truckload is started first, the SIV starts the truckload
    // of its Load No.
    onlyThesePhotos([file2('clean/3-siv-b.jpg')]);
    await newSivFromGallery(driver, 1);
    pages = await waitReadingDone(driver, 1, 'one SIV, from the list');
    assert(pages[0].state === 'read', `the SIV was read (${pages[0].caption})`);
    await assertNoDayAsked(driver, 'one SIV, from the list');
    await confirmAndDone(driver);
    const openedSecond = await driver.waitUntil(async () => driver.execute((no) => {
      const row = [...document.querySelectorAll('[data-testid="siv-list-row"]')].find((r) => r.offsetParent && r.dataset.deliveryNo === no);
      if (!row) return false;
      row.click();
      return true;
    }, sivB2), { timeout: 60000, interval: 2000, timeoutMsg: 'the second truck\'s SIV is not on the Incoming sheet' });
    assert(openedSecond, `SIV ${sivB2} started the truckload of Load No ${made2.shipment_no}`);
    await waitForTestId(driver, 'truckload-panel');
    await driver.waitUntil(async () => (await panelText(driver)).includes(sivB2), { timeout: 30000, interval: 1000, timeoutMsg: `the truckload does not show SIV ${sivB2}` });

    // Inside it: papers by photo lies on top, and closing it goes back to the same truckload.
    await clickTestId(driver, 'truckload-add-photo');
    await waitForTestId(driver, 'photofill-take');
    await assertOnTop(driver, 'photofill-take', 'opened inside a truckload');
    await assertOnTop(driver, 'photofill-pick', 'opened inside a truckload');
    await assertOnTop(driver, 'photofill-close', 'opened inside a truckload');
    assert(await (await driver.$('[data-testid="truckload-panel"]')).isExisting(), 'the truckload stays open underneath');
    await driver.saveScreenshot(`${shots}/photofill-from-truckload.png`);
    await clickTestId(driver, 'photofill-close');
    await driver.waitUntil(async () => !(await (await driver.$('[data-testid="photofill-screen"]')).isExisting()), { timeout: 10000 });
    assert((await panelText(driver)).includes(sivB2), 'X goes back to the same truckload, still open');

    // The other SIV by photo from inside it; Confirm, Done: back on the truckload, both SIVs on it.
    await clickTestId(driver, 'truckload-add-photo');
    await waitForTestId(driver, 'photofill-take');
    await assertOnTop(driver, 'photofill-pick', 'opened again');
    onlyThesePhotos([file2('clean/2-siv-a-page2.jpg'), file2('clean/4-siv-a-page1-sideways.jpg')]);
    await pickAll(driver, 2);
    pages = await waitReadingDone(driver, 2, 'the other SIV, inside the truckload');
    assert(pages.every((p) => p.state === 'read'), `both pages were read (${pages.map((p) => p.caption).join(' | ')})`);
    await assertNoDayAsked(driver, 'joining a truckload');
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
    // Its card is on To enter, held here, until it is thrown away.
    await openToEnter(driver);
    const before2 = await cardCount(driver);
    await clickTestId(driver, 'nav-link-incoming');
    await waitForTestId(driver, 'incoming-to-enter');
    const startNoPaper = async () => {
      await backToIncoming(driver);
      onlyThesePhotos([file2('refuse/2-not-a-paper.jpg')]);
      await newSivFromGallery(driver, 1);
      pages = await waitReadingDone(driver, 1, 'a page that is no paper');
      assert(pages[0].state === 'refused', 'the page that is no paper was refused');
      await clickTestId(driver, 'photofill-close');
      await driver.waitUntil(async () => (await cardCount(driver)) === before2 + 1, { timeout: 10000, timeoutMsg: 'the unfinished set is not on To enter' });
      await driver.execute(() => [...document.querySelectorAll('[data-testid="toenter-set-status"]')]
        .find((x) => x.textContent === 'Open here').closest('[data-testid="toenter-set"]').querySelector('[data-testid="toenter-open"]').click());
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
    await driver.waitUntil(async () => (await cardCount(driver)) === before2, { timeout: 10000, timeoutMsg: 'the thrown-away set is still on To enter' });
    assert(true, 'thrown away: its card is gone from To enter');
    await driver.saveScreenshot(`${shots}/photofill-thrown-away-list.png`);

    // Its only photo removed.
    await startNoPaper();
    await clickTestId(driver, 'photofill-page-remove');
    await driver.waitUntil(async () => (await pageStates(driver)).length === 0, { timeout: 10000 });
    await clickTestId(driver, 'photofill-close');
    await driver.waitUntil(async () => (await cardCount(driver)) === before2, { timeout: 10000, timeoutMsg: 'the set whose only photo was removed is still on To enter' });
    assert(true, 'its only photo removed: its card is gone from To enter');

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
    // An older build's set: the new version puts it in To enter, held here.
    await navigateTo(driver, 'dashboard');
    await navigateTo(driver, 'incoming');
    await openToEnter(driver);
    await driver.waitUntil(async () => (await cardCount(driver)) === before2 + 1, { timeout: 15000, timeoutMsg: 'the left-behind card is not on To enter' });
    await driver.execute(() => [...document.querySelectorAll('[data-testid="toenter-set-status"]')]
      .find((x) => x.textContent === 'Open here').closest('[data-testid="toenter-set"]').querySelector('[data-testid="toenter-open"]').click());
    await waitForTestId(driver, 'photofill-discard-open');
    await clickTestId(driver, 'photofill-discard-open');
    await clickTestId(driver, 'photofill-discard-yes');
    await driver.waitUntil(async () => (await cardCount(driver)) === before2, { timeout: 10000, timeoutMsg: 'the left-behind card is still on To enter' });
    await backToIncoming(driver);
    assert(true, 'a card left behind with its photo file gone opens and is thrown away');

    await dumpOfTrucks(driver, made, target);
    if (standIn) await secondReader(driver, n);
  } finally {
    await driver.deleteSession().catch(() => {});
    removeTestPhotos();
  }
}

// ── A dump: several trucks' papers at once ─────────────────────────────────────
// Three trucks: two SIVs printed made.days.dumpA, one made.days.dumpB, and one SIV with no date
// printed. No day is asked of the first two; the third is marked alone. Confirm enters
// the three clean SIVs and leaves it; its day picked, the same Confirm enters it.
async function dumpOfTrucks(driver, made, target) {
  const [d1, d2, d3, d4] = made.dump;
  if (standIn) addStandInAnswers(standIn, made.dump.map((spec, i) => [made.files.find((f) => f.endsWith(`dump/${i + 1}-siv.jpg`)), sivAnswers(spec)[0]]));
  onlyThesePhotos(made.dump.map((_, i) => made.files.find((f) => f.endsWith(`dump/${i + 1}-siv.jpg`))));
  await newSivFromGallery(driver, 4);
  const pages = await waitReadingDone(driver, 4, 'a dump of three trucks');
  assert(pages.every((p) => p.state === 'read'), `the four SIVs were read (${pages.map((p) => p.caption).join(' | ')})`);

  // Only the truck nobody could date is marked; the others are clean with no day asked.
  const marks = await driver.execute(() => [...document.querySelectorAll('[data-testid="photofill-day-mark"]')]
    .map((m) => ({ load: m.dataset.loadNo, reason: m.dataset.reason, text: m.textContent })));
  assert(marks.length === 1 && marks[0].load === d4.load_no && marks[0].reason === 'unread',
    `the undatable truck alone is marked for its day (${JSON.stringify(marks)})`);
  const status = await statusOf(driver);
  assert(status[d4.delivery_no] === 'Day to pick', `its SIV waits for its day (${status[d4.delivery_no]})`);
  assert([d1, d2, d3].every((d) => status[d.delivery_no] === 'Clean'), `the other trucks' SIVs are clean (${JSON.stringify(status)})`);
  assert(/^3 SIVs clean · 1 not yet/.test(await summaryText(driver)), `the Confirm area counts them (${await summaryText(driver)})`);
  await driver.execute(() => document.querySelector('[data-testid="photofill-day-mark"]')?.scrollIntoView({ block: 'start' }));
  await driver.saveScreenshot(`${shots}/photofill-dump-marked.png`);

  // Confirm: the three clean SIVs are entered; the marked one stays.
  await clickTestId(driver, 'photofill-confirm');
  await answerMatchQuestion(driver, target);
  await waitForTestId(driver, 'photofill-entered-some', { timeout: 60000 });
  const said = await driver.execute(() => document.querySelector('[data-testid="photofill-entered-some"]').textContent.trim());
  assert(/^Entered: 3 SIVs\. 1 SIV still to enter\./.test(said), `the screen says what was entered and what remains ("${said}")`);
  assert(await driver.execute(() => document.querySelector('[data-testid="photofill-confirm"]').disabled), 'nothing clean is left to Confirm');
  await driver.execute(() => document.querySelector('[data-testid="photofill-entered-some"]')?.scrollIntoView({ block: 'start' }));
  await driver.saveScreenshot(`${shots}/photofill-dump-entered-some.png`);
  const truckOf = async (loadNo) => {
    const list = await api(`/incoming/truckloads?q=${loadNo}`);
    return list.find((t) => (t.sivs || []).some((x) => noZeros(x.load_no) === noZeros(loadNo))) || null;
  };
  let t1 = null;
  await driver.waitUntil(async () => { t1 = await truckOf(d1.load_no); return Number(t1?.siv_count) === 2; },
    { timeout: 60000, interval: 2000, timeoutMsg: `the truckload of Load No ${d1.load_no} does not hold its two SIVs` });
  assert(truckDayOf(t1) === dayBefore(made.days.dumpA) && t1.day_source === 'guess', `Load No ${d1.load_no}: the day before its SIVs' date, a first guess (${truckDayOf(t1)}, ${t1.day_source})`);
  const t2 = await truckOf(d3.load_no);
  assert(t2 && truckDayOf(t2) === dayBefore(made.days.dumpB) && t2.day_source === 'guess', `Load No ${d3.load_no}: its own day (${t2 && truckDayOf(t2)}, ${t2?.day_source})`);
  assert(!(await truckOf(d4.load_no)), `Load No ${d4.load_no} is not entered yet`);

  // Its day picked, the same Confirm enters it.
  await clickTestId(driver, 'photofill-day-pick');
  await waitForTestId(driver, 'truckload-day-save');
  await driver.execute((day) => {
    const input = document.querySelector('[data-testid="truckload-day"] input[type="date"]');
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input, day);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, made.days.picked);
  await clickTestId(driver, 'truckload-day-save');
  await driver.waitUntil(async () => (await statusOf(driver))[d4.delivery_no] === 'Clean', { timeout: 10000, timeoutMsg: 'the SIV did not become clean once its day was picked' });
  await assertNoDayAsked(driver, 'its day picked');
  await clickTestId(driver, 'photofill-confirm');
  await waitForTestId(driver, 'photofill-result', { timeout: 60000 });
  const result = await driver.execute(() => document.querySelector('[data-testid="photofill-result"]').textContent);
  assert(/Entered: 4 SIVs\./.test(result), 'the result names the whole set, whichever Confirm entered it');
  await driver.saveScreenshot(`${shots}/photofill-dump-result.png`);
  let t3 = null;
  await driver.waitUntil(async () => { t3 = await truckOf(d4.load_no); return Boolean(t3); }, { timeout: 60000, interval: 2000, timeoutMsg: `Load No ${d4.load_no} was not entered` });
  assert(truckDayOf(t3) === made.days.picked && t3.day_source === 'person', `Load No ${d4.load_no}: the day picked, a person's (${truckDayOf(t3)}, ${t3.day_source})`);
  assert(Number((await truckOf(d1.load_no)).siv_count) === 2, 'nothing was entered twice');
  await clickTestId(driver, 'photofill-done');
  await driver.waitUntil(async () => !(await (await driver.$('[data-testid="photofill-screen"]')).isExisting()), { timeout: 10000 });
  await backToIncoming(driver);

  // The truckload's page says where its day came from.
  await driver.waitUntil(async () => driver.execute((no) => {
    const row = [...document.querySelectorAll('[data-testid="siv-list-row"]')].find((r) => r.offsetParent && r.dataset.deliveryNo === no);
    if (!row) return false;
    row.click();
    return true;
  }, d1.delivery_no), { timeout: 30000, interval: 2000, timeoutMsg: 'the dump\'s first SIV is not on the Incoming sheet' });
  await waitForTestId(driver, 'truckload-day-source');
  const source = await driver.execute(() => document.querySelector('[data-testid="truckload-day-source"]').textContent.trim());
  assert(source === 'From the SIV’s printed date', `the truckload says its day is from the printed date ("${source}")`);
  await driver.saveScreenshot(`${shots}/photofill-dump-truckload-day.png`);
  await driver.execute(() => document.querySelector('[aria-label="Close truckload"]')?.click());
  await driver.waitUntil(async () => !(await (await driver.$('[data-testid="truckload-panel"]')).isExisting()), { timeout: 10000 });
}

// ── The second reader ─────────────────────────────────────────────────────────
// A third truck. SIV B: the second reader reads a price otherwise, and the paper's own
// sums settle it on the device's reading — no mark. The SIV of another truck: the two
// read its Load No differently and nothing settles it — one mark with the two values to
// tap. Then the photo the server kept is shown on the SIV's page when this device no
// longer holds it. Last, SIV A read with no connection: the paper waits, says so, Confirm
// waits, and it finishes by itself when the connection is back.
async function secondReader(driver, n) {
  const n3 = (n + 25000) % 100000;
  const made3 = JSON.parse(execFileSync('node', [path.join(here, '../fixtures/make-photofill-papers.mjs'), `${output}/papers3`, String(n3)], { encoding: 'utf8' }));
  const file3 = (name) => made3.files.find((f) => f.endsWith(name));
  const truck = makeTruck(made3.n, { printed: printedDate(made3.days.main) });
  const otherLoad = `57${String(made3.n).padStart(5, '0')}`;
  addStandInAnswers(standIn, [
    [file3('clean/3-siv-b.jpg'), sivAnswers(truck.sivB, ([p]) => [{ ...p, items: p.items.map((it, i) => (i === 0 ? { ...it, unit_price: '430.00', amount: null } : it)) }])[0]],
    [file3('marks/3-siv-other-truck.jpg'), sivAnswers(truck.sivOther, ([p]) => [{ ...p, load_no: otherLoad }])[0]],
  ]);

  onlyThesePhotos([file3('clean/3-siv-b.jpg'), file3('marks/3-siv-other-truck.jpg')]);
  await newSivFromGallery(driver, 2);
  await waitReadingDone(driver, 2, 'second reader: two SIVs');
  const cards = await driver.execute(() => [...document.querySelectorAll('[data-testid="review-siv"]')].map((c) => ({
    no: c.dataset.deliveryNo,
    marks: [...c.querySelectorAll('[data-testid="review-mark"]')].map((m) => m.dataset.mark),
    choices: [...c.querySelectorAll('[data-testid="review-mark-choice"]')].map((b) => b.textContent.trim()),
  })));
  const b = cards.find((c) => c.no === truck.sivB.delivery_no);
  const other = cards.find((c) => c.no === truck.sivOther.delivery_no);
  assert(b && b.marks.length === 0, `a price the two read differently, settled by the paper's sums: no mark (${JSON.stringify(b)})`);
  // The phone's own reading is usually the printed Load No; now and then it drops a digit
  // of a made-up number, which is the case the second reader is for. Either way: two values.
  const phoneLoad = other?.choices.find((c) => c !== otherLoad);
  assert(other && other.marks.join() === 'differ' && other.choices.length === 2 && other.choices[1] === otherLoad && phoneLoad,
    `a Load No the two read differently: one mark, its two values to tap (${JSON.stringify(other)}; printed ${truck.sivOther.load_no})`);
  await driver.execute((no) => document.querySelector(`[data-testid="review-siv"][data-delivery-no="${no}"]`)?.scrollIntoView({ block: 'start' }), truck.sivOther.delivery_no);
  await driver.saveScreenshot(`${shots}/photofill-second-two-values.png`);
  // Tap the phone's value: the one that is not the second reader's.
  await driver.execute((no, value) => {
    const card = document.querySelector(`[data-testid="review-siv"][data-delivery-no="${no}"]`);
    [...card.querySelectorAll('[data-testid="review-mark-choice"]')].find((x) => x.textContent.trim() === value).click();
  }, truck.sivOther.delivery_no, phoneLoad);
  await driver.waitUntil(async () => !(await driver.execute(() => Boolean(document.querySelector('[data-testid="review-mark-choice"]')))),
    { timeout: 10000, timeoutMsg: 'the tapped value did not settle the mark' });
  // SIV B's price is the device's — the one the paper's Total adds up with.
  await driver.execute((no) => document.querySelector(`[data-testid="review-siv"][data-delivery-no="${no}"] [data-testid="review-siv-toggle"]`).click(), truck.sivB.delivery_no);
  const prices = await driver.execute((no) => [...document.querySelectorAll(`[data-testid="review-siv"][data-delivery-no="${no}"] [data-testid="review-unit-price"]`)].map((i) => i.value), truck.sivB.delivery_no);
  assert(prices[0] === '480.00', `the price the sums settle is the one filled (${prices.join(', ')})`);
  await driver.execute((no) => document.querySelector(`[data-testid="review-siv"][data-delivery-no="${no}"] [data-testid="review-siv-toggle"]`).click(), truck.sivB.delivery_no);
  await assertNoDayAsked(driver, 'second reader: two trucks');
  await driver.saveScreenshot(`${shots}/photofill-second-clean.png`);
  await confirmAndDone(driver);

  // The server kept SIV B's photo, linked at Confirm, with its own second reading.
  let sivB = null;
  await driver.waitUntil(async () => {
    const list = await api(`/incoming/truckloads?q=${truck.sivB.load_no}`);
    sivB = list.flatMap((t) => t.sivs || []).find((s) => s.delivery_no === truck.sivB.delivery_no) || null;
    return Boolean(sivB?.id);
  }, { timeout: 60000, interval: 2000, timeoutMsg: 'SIV B did not reach the server' });
  const kept = await api(`/incoming/photos?delivery_id=${sivB.id}`);
  assert(kept.length === 1, `the server holds SIV B's photo, linked to it at Confirm (${kept.length})`);
  const reread = await api(`/incoming/photos/${kept[0].id}/reading`, { method: 'POST', body: {} });
  assert(reread.reading?.items?.[0]?.unit_price === 43000, 'and the second reading it kept is the one that read the price otherwise');

  // On a device that does not hold the photo, the SIV's page shows the server's.
  await driver.executeAsync((done) => {
    const prefs = window.Capacitor.Plugins.Preferences;
    prefs.keys().then(({ keys }) => Promise.all(keys.filter((k) => k.startsWith('v25.paperphoto.')).map((key) => prefs.remove({ key }))))
      .then(() => done(true), () => done(false));
  });
  await navigateTo(driver, 'dashboard');
  await navigateTo(driver, 'incoming');
  await driver.waitUntil(async () => driver.execute((no) => {
    const row = [...document.querySelectorAll('[data-testid="siv-list-row"]')].find((r) => r.offsetParent && r.dataset.deliveryNo === no);
    if (!row) return false;
    row.click();
    return true;
  }, truck.sivB.delivery_no), { timeout: 30000, interval: 2000, timeoutMsg: 'SIV B is not on the Incoming sheet' });
  await waitForTestId(driver, 'truckload-panel');
  await driver.execute((no) => {
    const li = [...document.querySelectorAll('[data-testid="truckload-siv"]')].find((x) => x.textContent.includes(no));
    if (li && !li.querySelector('[data-testid="siv-server-photo"], [data-testid="siv-photos"]')) li.querySelector('[data-testid="truckload-siv-toggle"]').click();
  }, truck.sivB.delivery_no);
  await driver.waitUntil(async () => driver.execute(() => Boolean(document.querySelector('[data-testid="siv-server-photo-thumb"] img'))),
    { timeout: 30000, interval: 1000, timeoutMsg: 'the SIV page did not show the photo kept on the server' });
  await driver.execute(() => document.querySelector('[data-testid="siv-server-photo"]')?.scrollIntoView({ block: 'center' }));
  await driver.saveScreenshot(`${shots}/photofill-second-kept-photo.png`);
  assert(true, 'the SIV page shows its photo from the server, fetched when opened');
  await driver.execute(() => document.querySelector('[aria-label="Close truckload"]')?.click());
  await driver.waitUntil(async () => !(await (await driver.$('[data-testid="truckload-panel"]')).isExisting()), { timeout: 10000 });

  // No connection: read on the device at once; the paper waits for its second reading.
  const a = sivAnswers(truck.sivA);
  addStandInAnswers(standIn, [[file3('clean/2-siv-a-page2.jpg'), a[1]], [file3('clean/4-siv-a-page1-sideways.jpg'), a[0]]]);
  onlyThesePhotos([file3('clean/2-siv-a-page2.jpg'), file3('clean/4-siv-a-page1-sideways.jpg')]);
  connection(false);
  try {
    await newSivFromGallery(driver, 2);
    await waitReadingDone(driver, 2, 'second reader: no connection', { second: false });
    await waitForTestId(driver, 'review-second-waiting');
    const waitingText = await driver.execute(() => document.querySelector('[data-testid="review-second-waiting"]').textContent.trim());
    assert(waitingText === 'Waiting for the second reading.', `the paper says it waits for its second reading ("${waitingText}")`);
    const filled = await driver.execute(() => document.querySelector('[data-testid="review-siv"]')?.dataset.deliveryNo);
    assert(filled === truck.sivA.delivery_no, `the device's own reading shows at once (${filled})`);
    await driver.saveScreenshot(`${shots}/photofill-second-waiting.png`);
    const summary = await driver.execute(() => document.querySelector('[data-testid="photofill-summary"]').textContent.trim());
    assert(/Waiting for the second reading of 1 SIV/.test(summary), `the Confirm area says what it waits for ("${summary}")`);
    assert(await driver.execute(() => document.querySelector('[data-testid="photofill-confirm"]').disabled), 'Confirm waits');
    await driver.execute(() => document.querySelector('[data-testid="photofill-confirm"]').scrollIntoView({ block: 'end' }));
    await driver.saveScreenshot(`${shots}/photofill-second-confirm-waits.png`);
  } finally {
    connection(true);
  }
  // Back: it is sent by itself, and the paper is Clean.
  await waitSecondReadings(driver, 'second reader: connection back');
  await driver.waitUntil(async () => !(await driver.execute(() => document.querySelector('[data-testid="photofill-confirm"]').disabled)),
    { timeout: 30000, interval: 1000, timeoutMsg: 'Confirm did not open once the second reading came in' });
  const status = await driver.execute(() => document.querySelector('[data-testid="review-paper-status"]').textContent.trim());
  assert(status === 'Clean', `with the connection back the second reading came in by itself: ${status}`);
  await confirmAndDone(driver);
}

run().then(() => console.log('photofill: all passed')).catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
