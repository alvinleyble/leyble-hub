// "+ New SIV" → Camera or Gallery only takes photos now: they go to "To enter" (ADR 0026),
// and a set is read and reviewed on whichever device opens it from there. These helpers
// take a set and open it again on the same device, which is what the photo tests used to
// get from "+ New SIV" directly.

import { assert } from './driver.js';
import { clickTestId, waitForTestId } from './ui.js';

const statusText = (driver) => driver.execute(() => document.querySelector('[data-testid="phototake-status"]')?.textContent.trim() || '');

/** The photo screen of "+ New SIV": waits until every photo is sent, then Done. */
export async function finishTaking(driver, count) {
  await waitForTestId(driver, 'phototake-screen');
  await driver.waitUntil(async () => {
    const states = await driver.execute(() => [...document.querySelectorAll('[data-testid="phototake-photo"]')].map((p) => p.dataset.state));
    return states.length === count && states.every((s) => s === 'sent');
  }, { timeout: 90000, interval: 1000, timeoutMsg: `the ${count} photo(s) were not all sent to To enter (${await statusText(driver)})` });
  assert(true, `${count} photo(s) sent to To enter`);
  await clickTestId(driver, 'phototake-done');
  await driver.waitUntil(async () => !(await (await driver.$('[data-testid="phototake-screen"]')).isExisting()), { timeout: 10000 });
}

/** From Incoming Supplies: open "To enter" and wait for its list. */
export async function openToEnter(driver) {
  await clickTestId(driver, 'incoming-to-enter');
  await driver.waitUntil(() => driver.execute(() => Boolean(
    document.querySelector('[data-testid="toenter-list"]') || document.querySelector('[data-testid="toenter-empty"]'))),
  { timeout: 30000, interval: 1000, timeoutMsg: 'To enter did not open' });
}

/** The number of sets listed on To enter (the screen must be open). */
export const toEnterCount = (driver) => driver.execute(() => document.querySelectorAll('[data-testid="toenter-set"]').length);

/** On To enter: open the newest set (the first card) and wait for its review screen. */
export async function openNewestSet(driver) {
  await waitForTestId(driver, 'toenter-open', { timeout: 30000 });
  await driver.execute(() => document.querySelector('[data-testid="toenter-open"]').click());
  await waitForTestId(driver, 'photofill-screen', { timeout: 60000 });
}

/** Incoming → "+ New SIV" → Gallery, these `count` photos, then To enter and open the set. */
export async function newSivFromGallery(driver, count, pickAll) {
  await clickTestId(driver, 'new-siv');
  await clickTestId(driver, 'new-siv-gallery');
  await pickAll(driver, count, { open: false });
  await finishTaking(driver, count);
  await openToEnter(driver);
  await openNewestSet(driver);
}

/** After Done on a set opened from To enter: back to Incoming Supplies, if not there already. */
export async function backToIncoming(driver) {
  const onToEnter = await driver.execute(() => Boolean(
    document.querySelector('[data-testid="toenter-list"]') || document.querySelector('[data-testid="toenter-empty"]')));
  if (!onToEnter) return;
  await clickTestId(driver, 'nav-link-incoming');
  await waitForTestId(driver, 'incoming-to-enter', { timeout: 30000 });
}
