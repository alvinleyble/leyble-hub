// PartnerKonnect inside the app, on one device, against a MADE-UP PartnerKonnect
// (fixtures/partnerkonnect-site.mjs) and one throwaway LOCAL backend. Never the real
// PartnerKonnect: the debug APK must be built with
//   PK_TEST_LOGIN_ORIGIN=http://10.0.2.2:18007 PK_TEST_APP_ORIGIN=http://10.0.2.2:18443
// and the device needs a PIN and an enrolled emulator fingerprint (README).
//
// Sign in by typing on the made-up site's own page → save it (fingerprint) → open the
// statement: it is read by itself and saved with the Offsetting Summary → close the
// screen (signed out) → sign in with one tap and the fingerprint → the statement is read
// again. Then: a saved login the site turns down is forgotten and never submitted again;
// a statement whose header changed is "Couldn't read the statement"; Settings forgets a
// saved login; and the invented password never appears in the phone's log.
//
// The PartnerKonnect check: the first reading, with none of the statement's SIVs in the
// app, shows the bar's "Checked 0 of 5 bills". Then invented SIVs are entered through the
// API (two that PartnerKonnect bills, one without its printed Total, one entered under
// another Delivery No. than its bill's, one whose truck came today) and the one-tap
// reading shows the bar with its counts and pesos; the full list opens, "Not entered"
// (the bill that may be the mistyped SIV's, and what an offset left, which never is) and
// "Others" unfold, the differing bill shows its working and the reason, and the sheet
// (Incoming Supplies' first screen) shows each SIV's outcome and one Total. A changed
// SIV then differs by a gap no part explains, and shows only the gap.
// The truck's day: two of those SIVs come in with a first-guess day; the reading sets each
// to the AR's Doc. Date and leaves the person's day of another alone; the full list counts
// the guesses ("N of M"); and Incoming Supplies' first screen shows no line before any
// reading, then one line of how many bills on the AR have no papers yet.
// With PK_NO_LOCK=1 (run after removing the PIN) it checks only the no-screen-lock line.
//
//   DEVICE_UDID=emulator-5556 TEST_API_URL=http://localhost:3000 PK_SITE=http://localhost:18443 \
//     TEST_OUTPUT_DIR=/tmp/pk SHOT_PREFIX=phone npm run test:partnerkonnect
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createDriver, switchToWebview, assert } from '../helpers/driver.js';
import { loginAs, navigateTo, showEverything } from '../helpers/auth.js';
import { clickTestId, waitForTestId } from '../helpers/ui.js';
import { TEST_USER, TEST_PASSWORD } from '../fixtures/partnerkonnect-login.mjs';

const serial = process.env.DEVICE_UDID || 'emulator-5556';
const apiBase = process.env.TEST_API_URL;
const site = process.env.PK_SITE || 'http://localhost:18443';
const output = process.env.TEST_OUTPUT_DIR;
const prefix = process.env.SHOT_PREFIX || 'phone';
const password = process.env.LOGIN_PASSWORD || 'leyble123';
const noLock = process.env.PK_NO_LOCK === '1';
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

async function siteState() {
  return (await fetch(`${site}/__test/state`)).json();
}
async function siteConfig(body) {
  await fetch(`${site}/__test/config`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

let token;
async function api(p) {
  const res = await fetch(`${apiBase}/api/v1${p}`, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`GET ${p}: ${res.status}`);
  return res.json();
}
async function apiSend(method, p, body) {
  const res = await fetch(`${apiBase}/api/v1${p}`, {
    method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = res.status === 204 ? null : await res.json().catch(() => null);
  if (!res.ok) throw new Error(`${method} ${p}: ${res.status} ${JSON.stringify(json)}`);
  return json;
}

// ── Invented SIVs for the check, against the made-up statement ────────────────
// The statement bills 0819000101 (₱48,250.00), 0819000102 (₱31,780.50), 0819000103
// (₱22,400.00 less a ₱1,920.00 credit line) and 0819000104 (₱7,315.00), and shows
// 0819000099 (₱7,315.00 an offset left, on the same day as 0819000104), plus a penalty,
// an incentive credit and a payment.
const manilaToday = () => new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
const daysSince = (day) => Math.round((Date.parse(manilaToday()) - Date.parse(day)) / (24 * 3600 * 1000));
const SEEDED = ['819000101', '819000102', '819000103', '819000098', '819000097'];
let productId;

function sivBody(dn, { day, terms, cases, price, printed = true, empties = [], daySource }) {
  const total = (cases * Number(price)).toFixed(2);
  return {
    // day_source 'guess': the truck's day as papers by photo sets it, a first guess the AR
    // may replace. None: a person's day, as typing an SIV sets it.
    ...(daySource ? { day_source: daySource } : {}),
    supplier_name: 'Coca-Cola', delivery_no: dn, load_no: `PKL${dn.slice(-3)}`, received_at: day,
    payment_terms_days: terms, containers_amount: '0.00', printed_total: printed ? total : null,
    items: [{ product_id: productId, article_no: '990001', cases, unit_price: price, discount_per_case: '0.00' }],
    empties: [], returned_empties: empties,
  };
}

/** Void any SIV a run before left with one of these Delivery Nos. */
async function voidSeeded() {
  for (const s of await api('/incoming/sivs')) {
    if (SEEDED.includes(String(s.delivery_no))) await apiSend('DELETE', `/incoming/${s.id}`);
  }
}

async function seedSivs() {
  const products = await api('/products');
  productId = (products.find((p) => p.is_active !== false) || products[0])?.id;
  if (!productId) {
    productId = (await apiSend('POST', '/products', {
      name: 'TEST PK Cola 1L', category: 'Softdrinks', unit: 'case', sku: 'TEST-PK-1L', base_wholesale_price: 100,
    })).id;
  }
  const ids = {};
  // Matches: PartnerKonnect asks the printed Total, nothing went back. Its truck's day a
  // first guess a day early: the AR's Doc. Date (11/03/26) replaces it.
  ids['819000101'] = (await apiSend('POST', '/incoming', sivBody('819000101', { day: '2026-11-02', terms: 30, cases: 25, price: '1930.00', daySource: 'guess' }))).id;
  // Differs by exactly the empties that went back: PartnerKonnect has not taken them off.
  // Its truck's day a person's, not the AR's Doc. Date (11/07/26): it stays.
  ids['819000102'] = (await apiSend('POST', '/incoming', sivBody('819000102', {
    day: '2026-11-05', terms: 30, cases: 10, price: '3178.05',
    empties: [{ size_name: 'Test PK Kasalo', cases: 40, deposit_per_case: '100.00' }],
  }))).id;
  // Can't compare yet: no printed Total. Its truck's day a first guess the AR confirms.
  ids['819000103'] = (await apiSend('POST', '/incoming', sivBody('819000103', { day: '2026-11-10', terms: 30, cases: 10, price: '2240.00', printed: false, daySource: 'guess' }))).id;
  // Not seen on PartnerKonnect: entered under another Delivery No. than its bill's,
  // 0819000104, with that bill's day and amount (which are also those of what an offset
  // left under 0819000099). Its terms reach past today, so its bill is still open
  // whatever day this runs.
  ids['819000098'] = (await apiSend('POST', '/incoming', sivBody('819000098', {
    day: '2026-10-28', terms: daysSince('2026-10-28') + 30, cases: 5, price: '1463.00',
  }))).id;
  // Not checked: the truck came today.
  ids['819000097'] = (await apiSend('POST', '/incoming', sivBody('819000097', { day: manilaToday(), terms: 7, cases: 4, price: '1250.00' }))).id;
  return ids;
}

// The app's own page, and the made-up PartnerKonnect page in the screen's WebView, are
// two windows of the same WebView context.
let appWindow;
async function inPortal(driver, fn) {
  let found = null;
  await driver.waitUntil(async () => {
    for (const h of await driver.getWindowHandles()) {
      if (h === appWindow) continue;
      await driver.switchToWindow(h);
      const url = await driver.getUrl().catch(() => '');
      if (/:18007\/login\.aspx/i.test(url)) { found = h; return true; }
    }
    await driver.switchToWindow(appWindow);
    return false;
  }, { timeout: 30000, interval: 1500, timeoutMsg: 'the made-up PartnerKonnect sign-in page never showed in the screen' });
  try {
    return await fn();
  } finally {
    await driver.switchToWindow(appWindow);
  }
}

/** The person types the login on PartnerKonnect's own page and presses Submit. */
async function typeLogin(driver, user = TEST_USER, pass = TEST_PASSWORD) {
  await inPortal(driver, async () => {
    const u = await driver.$('#txtUserID');
    await u.waitForExist({ timeout: 15000 });
    await u.setValue(user);
    await (await driver.$('#txtPassword')).setValue(pass);
    await pause(800);
    await (await driver.$('#btnSubmit')).click();
  });
}

/** The fingerprint, on the system prompt. */
async function fingerprint() {
  await pause(2500);
  adb('emu', 'finger', 'touch', '1');
  await pause(2500);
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

async function openScreen(driver) {
  await clickTestId(driver, 'partnerkonnect-open');
  await waitForTestId(driver, 'pk-screen');
  await pause(3000);
}
async function closeScreen(driver) {
  await clickTestId(driver, 'pk-close');
  await driver.waitUntil(async () => (await textOf(driver, 'pk-screen')) === null, { timeout: 10000 });
}

async function run() {
  await mkdir(`${output}/screenshots`, { recursive: true });
  const login = await fetch(`${apiBase}/api/v1/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'alvin@leyblestore.com', password }),
  });
  token = (await login.json()).token;
  if (!token) throw new Error(`Observer login failed: ${login.status}`);
  await siteConfig({ password: TEST_PASSWORD, statement: 'normal', reset: true });
  if (!noLock) await voidSeeded();
  adb('logcat', '-c');

  const driver = await createDriver({ udid: serial });
  try {
    await switchToWebview(driver);
    appWindow = await driver.getWindowHandle();
    await driver.waitUntil(() => driver.execute(() => Boolean(
      document.querySelector('input[type="email"]') || document.querySelector('[data-testid="nav-link-dashboard"]')
    )), { timeout: 60000, interval: 2000, timeoutMsg: 'the app did not paint its login or Dashboard route' });
    await loginAs(driver, { email: 'josie@leyblestore.com', password });
    await showEverything(driver);
    await navigateTo(driver, 'incoming');
    await waitForTestId(driver, 'partnerkonnect-open');
    await shot('01-incoming-button');
    if (!noLock && !(await api('/partnerkonnect/check')).statement) {
      assert((await textOf(driver, 'incoming-ar-not-entered')) === null, 'before any reading of the AR: no line of bills with no papers');
    }

    if (noLock) {
      await openScreen(driver);
      await typeLogin(driver);
      await waitText(driver, 'pk-no-lock', /Set a screen lock on this phone to use one-tap sign-in\./);
      assert(true, 'no screen lock: no offer to save, and the line saying why');
      await shot('05-no-screen-lock');
      await closeScreen(driver);
      return;
    }

    // ── Typed, then saved ───────────────────────────────────────────────────
    await openScreen(driver);
    await shot('02-screen-type-hint');
    await typeLogin(driver);
    await waitText(driver, 'pk-save-question', /Save this login for one-tap sign-in on this phone\?/);
    assert(true, 'a typed login that worked asks to be saved');
    await shot('03-save-question');
    await clickTestId(driver, 'pk-save');
    await fingerprint();
    await driver.waitUntil(async () => (await textOf(driver, 'pk-save-question')) === null,
      { timeout: 20000, timeoutMsg: 'the save question stayed after the fingerprint' });
    assert(true, 'saved with the fingerprint');

    // ── The statement, read by itself ─────────────────────────────────────────
    await clickTestId(driver, 'pk-open-statement');
    const line = await waitText(driver, 'pk-reading-line', /^Read \d{1,2}:\d{2} [AP]M · 9 lines · 3 offsetting records$/, 45000);
    assert(true, `the reading line: "${line}"`);
    // None of the statement's SIVs is in the app yet: the check's bar says so plainly.
    const none = await waitText(driver, 'pk-check-counts', /^Checked 0 of 5 bills$/, 20000);
    assert(none, 'the bar: "Checked 0 of 5 bills"');
    assert((await textOf(driver, 'pk-check-pesos')) === null, 'and no peso line');
    await shot('06-bar-nothing-checked');
    const latest = (await api('/partnerkonnect/readings/latest')).reading;
    assert(latest.outcome === 'read' && latest.document_count === 9, 'the server holds the reading: 9 lines');
    assert(latest.offsetting_outcome === 'all' && latest.offsetting_record_count === 3, 'and the 3 offsetting records');
    assert(latest.read_by_name === 'Josie', 'read by the signed-in Leyble Hub user');
    assert(!JSON.stringify(latest).includes(TEST_PASSWORD), 'the reading carries nothing of the login');
    // The bar opens the full list; the lines as read are a plain link from it.
    await clickTestId(driver, 'pk-check-bar');
    await waitForTestId(driver, 'pk-check-list');
    await clickTestId(driver, 'pk-check-show-lines');
    await waitForTestId(driver, 'pk-read-view');
    await pause(1000);
    await shot('07-what-was-read');
    await driver.execute(() => document.querySelector('[data-testid="pk-read-offset"]')?.scrollIntoView({ block: 'center' }));
    await pause(800);
    await shot('07b-offsetting-records-read');
    await clickTestId(driver, 'pk-read-back');
    await waitForTestId(driver, 'pk-check-list');
    await clickTestId(driver, 'pk-check-back');

    // ── Close: signed out ─────────────────────────────────────────────────────
    await closeScreen(driver);
    // The first screen: one line, the check's own "not entered" count and the reading's day.
    const notEntered = (await api('/partnerkonnect/check')).counts.not_entered;
    const firstLine = await waitText(driver, 'incoming-ar-not-entered',
      new RegExp(`^${notEntered} bills? on the AR (has|have) no papers yet · reading of [A-Z][a-z]{2} \\d{1,2}, \\d{4}$`), 20000);
    assert(notEntered > 0, `the first screen: "${firstLine}"`);
    await shot('06b-first-screen-not-entered');
    let before = (await siteState()).requests.length;
    await openScreen(driver);
    await waitForTestId(driver, 'pk-sign-in');
    const firstLoad = (await siteState()).requests.slice(before).find((r) => /login\.aspx/i.test(r.path));
    assert(firstLoad && firstLoad.session === 'none', 'reopened on the sign-in page with no PartnerKonnect session left');
    assert(/Uses your fingerprint or screen lock/.test(await textOf(driver, 'pk-one-tap')), 'the one-tap button and its small print');
    await shot('04-one-tap-button');

    // ── One tap and the fingerprint ───────────────────────────────────────────
    let signIns = (await siteState()).signIns.length;
    await clickTestId(driver, 'pk-sign-in');
    await fingerprint();
    await waitText(driver, 'pk-reading-line', /^Read .* · 9 lines · 3 offsetting records$/, 45000);
    let after = (await siteState()).signIns;
    assert(after.length === signIns + 1 && after.at(-1).ok, 'one tap: one sign-in, and it worked; the statement was read');

    // ── The PartnerKonnect check, with SIVs in the app ────────────────────────
    await closeScreen(driver);
    const ids = await seedSivs();
    await openScreen(driver);
    await clickTestId(driver, 'pk-sign-in');
    await fingerprint();
    await waitText(driver, 'pk-check-counts', /^Checked 2 of 5 bills: 1 matches, 1 differs$/, 45000);
    assert(true, 'the bar: "Checked 2 of 5 bills: 1 matches, 1 differs"');
    const pesos = await textOf(driver, 'pk-check-pesos');
    assert(/The AR asks ₱80,030\.50/.test(pesos) && /The AR should ask ₱76,030\.50/.test(pesos),
      `the pesos of the checked bills: "${pesos}"`);
    assert((await textOf(driver, 'pk-check-gap')) === '₱4,000.00 more than it should', 'the gap in words');
    const counts = await textOf(driver, 'pk-check-others');
    assert(/2 not entered/.test(counts) && /not seen/.test(counts) && /1 can't compare yet/.test(counts) && /2 others/.test(counts),
      `the other counts: "${counts}"`);
    await shot('11-bar-with-pesos');

    // The reading answered the two first guesses: one a day early, now the AR's Doc. Date;
    // one right. The person's day is left as it was.
    const truckOf = async (dn) => {
      const list = await api('/incoming/truckloads');
      return list.find((t) => (t.sivs || []).some((s) => String(s.delivery_no) === dn)) || null;
    };
    const dayOf = (t) => new Date(t.received_at).toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
    const [t101, t102, t103] = [await truckOf('819000101'), await truckOf('819000102'), await truckOf('819000103')];
    assert(dayOf(t101) === '2026-11-03' && t101.day_source === 'ar', `a guessed day replaced by the AR's (${dayOf(t101)}, ${t101.day_source})`);
    assert(dayOf(t103) === '2026-11-10' && t103.day_source === 'ar', `a guess the AR confirms (${dayOf(t103)}, ${t103.day_source})`);
    assert(dayOf(t102) === '2026-11-05' && t102.day_source === 'person', `a person's day left alone (${dayOf(t102)}, ${t102.day_source})`);
    const sheetDue = (await api('/incoming/sivs')).find((s) => String(s.delivery_no) === '819000101');
    assert(sheetDue.truck_day === '2026-11-03', `the sheet's download carries the AR's day (${sheetDue.truck_day})`);

    await clickTestId(driver, 'pk-check-bar');
    await waitForTestId(driver, 'pk-check-list');
    await pause(800);
    assert((await textOf(driver, 'pk-check-bar')) === null, 'the bar steps aside while the list is open');
    const guesses = await waitText(driver, 'pk-check-guesses', /^Day the truck came, first guess right: \d+ of \d+$/, 10000);
    const g = (await api('/partnerkonnect/check')).guesses;
    assert(guesses === `Day the truck came, first guess right: ${g.right} of ${g.answered}` && g.answered >= 2,
      `the full list counts the first guesses the AR answered: "${guesses}"`);
    await shot('12-full-list');
    const groups = await driver.execute(() => [...document.querySelectorAll('[data-testid="pk-check-list"] section')]
      .map((s) => s.dataset.testid));
    assert(JSON.stringify(groups) === JSON.stringify(['pk-check-differs', 'pk-check-not-seen', 'pk-check-cant-compare',
      'pk-check-matches', 'pk-check-not-entered', 'pk-check-others-group']), `the groups in order: ${groups}`);
    const notSeen = await driver.execute(() => document.querySelector('[data-testid="pk-check-not-seen"]')?.textContent || '');
    assert(/819000098/.test(notSeen)
      && /may have been typed wrong: the AR has 819000104 on the same day for the same amount/.test(notSeen),
      'not seen, with the Delivery No. that may have been typed wrong');
    assert(/If this bill was already paid, the AR has cleared it\./.test(notSeen),
      'and the line that a bill already paid has been cleared');
    assert(!/819000099/.test(notSeen), 'what an offset left is not offered as its bill');

    await clickTestId(driver, 'pk-check-not-entered-toggle');
    await waitForTestId(driver, 'pk-check-not-entered-rows');
    const notEnteredRow = (dn) => driver.execute((d) => {
      const row = [...document.querySelectorAll('[data-testid="pk-check-not-entered-row"]')]
        .find((x) => x.textContent.startsWith(d));
      return row ? {
        text: row.textContent,
        maybe: row.querySelector('[data-testid="pk-check-maybe"]')?.textContent || null,
        onlyRemainder: row.querySelector('[data-testid="pk-check-only-remainder"]')?.textContent || null,
      } : null;
    }, dn);
    const bill = await notEnteredRow('819000104');
    assert(bill && /₱7,315\.00/.test(bill.text) && /May be SIV 819000098/.test(bill.maybe || '') && bill.onlyRemainder === null,
      'Not entered unfolds: the bill names the SIV it may be');
    const left = await notEnteredRow('819000099');
    assert(left && /₱7,315\.00/.test(left.text)
      && /This is what is left of a bill after an offset, not a bill to enter\./.test(left.onlyRemainder || ''),
      'what an offset left says so');
    assert(left.maybe === null, 'and carries no suggestion, though its day and amount are the same');
    await driver.execute(() => document.querySelector('[data-testid="pk-check-not-entered"]')?.scrollIntoView({ block: 'start' }));
    await pause(800);
    await shot('13-not-entered-unfolded');
    await clickTestId(driver, 'pk-check-others-group-toggle');
    const otherRows = await textOf(driver, 'pk-check-others-group-rows');
    assert(/LPP_2610_GT/.test(otherRows) && /2610 VIP/.test(otherRows) && !/7000999/.test(otherRows),
      'Others unfolds with PartnerKonnect\'s own labels; the payment stays out');
    await driver.execute(() => document.querySelector('[data-testid="pk-check-others-group"]')?.scrollIntoView({ block: 'start' }));
    await pause(800);
    await shot('14-others-unfolded');

    const openBill = (dn) => driver.execute((d) => {
      const b = document.querySelector(`[data-testid="pk-check-bill"][data-delivery-no="${d}"] [data-testid="pk-check-bill-toggle"]`);
      if (b) { b.click(); b.scrollIntoView({ block: 'start' }); }
      return Boolean(b);
    }, dn);
    const billText = (dn, id) => driver.execute((d, t) => document.querySelector(
      `[data-testid="pk-check-bill"][data-delivery-no="${d}"] [data-testid="${t}"]`)?.textContent || null, dn, id);
    assert(await openBill('819000102'), 'the differing bill opens');
    await pause(800);
    assert((await billText('819000102', 'pk-check-reason'))
      === 'The gap equals the empties written on this SIV. The AR has not taken them off so far.', 'the reason that fits');
    assert((await billText('819000102', 'pk-check-working-should')) === '₱27,780.50', 'the working: what PartnerKonnect should ask');
    await shot('15-differs-with-reason');
    assert(await openBill('819000103'), "the can't-compare bill opens");
    await pause(800);
    assert((await billText('819000103', 'pk-check-working-asks')) === '₱20,480.00', 'what PartnerKonnect asks, with its credit line');
    assert(/Needs the printed Total/.test(await driver.execute(() => document.querySelector(
      '[data-testid="pk-check-bill"][data-delivery-no="819000103"]')?.textContent || '')), 'and what is missing');
    await shot('16-cant-compare-opened');
    await clickTestId(driver, 'pk-check-back');

    // The sheet, Incoming Supplies' first screen: each SIV's outcome in the AR's columns,
    // and one Total over the SIVs the AR has a figure for. A phone shows cards, a tablet
    // a table; read the one shown.
    await closeScreen(driver);
    await waitForTestId(driver, 'siv-sheet');
    await pause(1500);
    // The first screen's line: the bar's "2 not entered", stated once.
    await waitText(driver, 'incoming-ar-not-entered', /^2 bills on the AR have no papers yet · reading of /, 20000);
    assert(true, 'the first screen: 2 bills on the AR with no papers yet');
    await shot('17a-first-screen-line');
    const lineOf = (dn) => driver.execute((d) => {
      const row = [...document.querySelectorAll(`[data-testid="siv-list-row"][data-delivery-no="${d}"]`)]
        .find((x) => x.getBoundingClientRect().height > 0);
      return row ? {
        outcome: row.querySelector('[data-testid="siv-list-pk-outcome"]')?.textContent || '',
        details: row.querySelector('[data-testid="siv-list-pk"]')?.textContent || '',
        assignment: row.querySelector('[data-testid="siv-list-assignment"]')?.textContent || '',
      } : null;
    }, dn);
    const matches = await lineOf('819000101');
    assert(matches?.outcome === 'Matches' && matches.assignment === '0819000101', 'the sheet: Matches, under its Assignment No.');
    const differs = await lineOf('819000102');
    assert(differs?.outcome === 'Differs' && /The AR asks 4,000\.00 more\./.test(differs.details), 'Differs, with the gap as the AR writes it');
    assert((await lineOf('819000103'))?.outcome === "Can't compare yet", "Can't compare yet");
    const notOnAr = await lineOf('819000098');
    assert(notOnAr?.outcome === 'Not on the AR' && /If this bill was already paid, the AR has cleared it\./.test(notOnAr.details),
      'Not on the AR, with the line about a bill already paid');
    const tooEarly = await lineOf('819000097');
    assert(tooEarly?.outcome === 'Not checked' && /Too early/.test(tooEarly.details), 'Not checked: too early');
    assert(!/PartnerKonnect|₱/.test(await driver.execute(() => document.querySelector('[data-testid="siv-sheet"]')?.textContent || '')),
      'no peso sign and no PartnerKonnect on the sheet');
    const total = await textOf(driver, 'siv-list-total');
    assert(/Total, the 2 SIVs on the AR/.test(total) && /76,030\.50/.test(total) && /80,030\.50/.test(total)
      && /4,000\.00 more than it should/.test(total), `one Total over the SIVs on the AR: "${total}"`);
    await shot('17-sheet');
    await driver.execute(() => [...document.querySelectorAll('[data-testid="siv-list-total"]')]
      .find((x) => x.getBoundingClientRect().height > 0)?.scrollIntoView({ block: 'center' }));
    await pause(800);
    await shot('17b-sheet-total');

    // A gap no part explains: only the gap shows.
    const changed = sivBody('819000102', { day: '2026-11-07', terms: 30, cases: 10, price: '3178.00' });
    await apiSend('PATCH', `/incoming/${ids['819000102']}`, changed);
    await openScreen(driver);
    await clickTestId(driver, 'pk-sign-in');
    await fingerprint();
    await waitText(driver, 'pk-check-gap', /^₱0\.50 more than it should$/, 45000);
    await clickTestId(driver, 'pk-check-bar');
    await waitForTestId(driver, 'pk-check-list');
    assert(await openBill('819000102'), 'the changed bill opens');
    await pause(800);
    assert((await billText('819000102', 'pk-check-reason')) === null, 'no reason fits, so none is named');
    assert((await billText('819000102', 'pk-check-working-gap')) === '₱0.50 more than it should', 'only the gap');
    await shot('18-differs-only-gap');
    await clickTestId(driver, 'pk-check-back');

    // ── A saved login that is turned down ─────────────────────────────────────
    await closeScreen(driver);
    await siteConfig({ password: 'Changed-Elsewhere-0000' });
    await openScreen(driver);
    signIns = (await siteState()).signIns.length;
    await clickTestId(driver, 'pk-sign-in');
    await fingerprint();
    await waitText(driver, 'pk-saved-failed', /The saved login did not work and was forgotten/);
    await pause(6000);
    after = (await siteState()).signIns;
    assert(after.length === signIns + 1 && !after.at(-1).ok, 'turned down once, and never submitted again by itself');
    assert((await textOf(driver, 'pk-sign-in')) === null, 'no one-tap button: the saved login is gone');
    await shot('08-saved-login-failed');
    await closeScreen(driver);
    await openScreen(driver);
    assert((await textOf(driver, 'pk-sign-in')) === null, 'still gone after reopening');

    // ── A statement that does not read ────────────────────────────────────────
    await siteConfig({ password: TEST_PASSWORD, statement: 'changed-header' });
    await typeLogin(driver);
    await waitText(driver, 'pk-save-question', /Save this login/);
    await clickTestId(driver, 'pk-not-now');
    await clickTestId(driver, 'pk-open-statement');
    await waitText(driver, 'pk-reading-line', /Couldn't read the statement/, 45000);
    // The line shows before the reading reaches the server; wait for it to land.
    let failed = null;
    await driver.waitUntil(async () => {
      failed = (await api('/partnerkonnect/readings/latest')).reading;
      return failed?.outcome === 'failed';
    }, { timeout: 15000, interval: 500 }).catch(() => {});
    assert(failed.outcome === 'failed' && failed.document_count === 0, 'a changed header: no documents kept, the reason kept');
    await shot('09-could-not-read');
    await closeScreen(driver);

    // ── Settings forgets a saved login ────────────────────────────────────────
    await siteConfig({ statement: 'normal' });
    await openScreen(driver);
    await typeLogin(driver);
    await waitText(driver, 'pk-save-question', /Save this login/);
    await clickTestId(driver, 'pk-save');
    await fingerprint();
    await closeScreen(driver);
    await navigateTo(driver, 'settings');
    await waitText(driver, 'settings-pk-forget', /Forget the saved AR login/);
    await driver.execute(() => document.querySelector('[data-testid="settings-pk-forget"]')?.scrollIntoView({ block: 'center' }));
    await pause(800);
    await shot('10-settings-forget');
    await clickTestId(driver, 'settings-pk-forget');
    await driver.waitUntil(async () => (await textOf(driver, 'settings-pk-forget')) === null, { timeout: 10000 });
    assert(true, 'Settings forgot the saved login');

    // ── Nothing about the login in the phone's log ────────────────────────────
    const log = adb('logcat', '-d');
    assert(!log.includes(TEST_PASSWORD), 'the invented password is nowhere in the phone\'s log');
    assert(!log.includes(TEST_USER), 'nor the invented USER ID');
  } finally {
    await driver.deleteSession();
  }
}

run().then(() => { console.log('partnerkonnect: all passed'); }, (err) => { console.error(err); process.exit(1); });
