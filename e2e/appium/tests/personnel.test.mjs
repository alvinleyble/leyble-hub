// Personnel — hidden from the app, kept underneath.
//
// The owners have no use for the Personnel screen, so it is never shown
// (PERSONNEL_SCREEN in client/src/config/features.js): no tab with Settings' "Show
// everything" off or on, and /personnel lands where any unknown address lands. The
// personnel data and its offline sync are kept, so this test now proves those directly
// on the device — the held catalogue copy of personnel is filled from the server —
// instead of through the screen. The screen's own list, search and detail panel stay
// covered by the component tests (client/test/round8-list-looks.test.mjs,
// client/test/personnel-offline-edit-create-sync-badge.test.mjs).

import { withSession, assert } from '../helpers/driver.js';
import { loginAs, showEverything } from '../helpers/auth.js';
import { waitForTestId } from '../helpers/ui.js';

const PERSONNEL_KEY = 'v25.catalogue.personnel';

const testIdExists = (driver, id) => driver.execute((sel) => Boolean(document.querySelector(sel)), `[data-testid="${id}"]`);
const pathname = (driver) => driver.execute(() => window.location.pathname);

// What the device holds of personnel, read straight from native storage.
async function heldPersonnel(driver) {
  return driver.executeAsync((key, done) => {
    window.Capacitor.Plugins.Preferences.get({ key })
      .then(({ value }) => done(value ? JSON.parse(value) : null))
      .catch((err) => done({ error: err.message }));
  }, PERSONNEL_KEY);
}

async function assertPersonnelUnreachable(driver, label) {
  assert(!(await testIdExists(driver, 'nav-link-personnel')), `${label}: no Personnel tab`);
  await driver.execute(() => {
    window.history.pushState({}, '', '/personnel');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });
  await driver.waitUntil(async () => (await pathname(driver)) === '/dashboard',
    { timeout: 10000, interval: 500, timeoutMsg: `${label}: /personnel did not land on the Dashboard` });
  assert(!(await testIdExists(driver, 'personnel-list')), `${label}: /personnel lands where any unknown address lands`);
}

withSession(async (driver) => {
  await loginAs(driver);
  await waitForTestId(driver, 'nav-link-dashboard');

  // 1. The screen is out of reach with Show everything off, and with it on.
  await assertPersonnelUnreachable(driver, 'Show everything off');
  await showEverything(driver);
  await assertPersonnelUnreachable(driver, 'Show everything on');
  await showEverything(driver, { on: false });

  // 2. The data is still synced to the device.
  let held = null;
  await driver.waitUntil(async () => {
    held = await heldPersonnel(driver);
    if (held && held.error) throw new Error(`reading ${PERSONNEL_KEY}: ${held.error}`);
    return Array.isArray(held) && held.length > 0;
  }, { timeout: 60000, interval: 2000, timeoutMsg: 'the device never received its personnel copy' });
  assert(held.every((p) => p.id != null && typeof p.full_name === 'string'),
    `the device holds ${held.length} personnel record(s), each with an id and a name`);

  console.log('\nALL ASSERTIONS PASSED');
}).catch((err) => {
  console.error('TEST FAILED:', err);
  process.exitCode = 1;
});
