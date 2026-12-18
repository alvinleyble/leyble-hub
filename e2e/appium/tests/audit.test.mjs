// Audit Log screen — basic coverage per e2e/appium/README.md "Adding a new test".
//
// Audit Log is read-only (CLAUDE.md's module table) — an inventory-tab row has no click
// handler and opens nothing. The closest equivalent to "opening an item's detail view" is
// the Activity tab's order reference link, which always navigates to that order's real
// detail view. This substitution is called out here and in the PR description, matching
// the task brief's allowance for a screen without a literal match to a required check.

import { withSession, assert } from '../helpers/driver.js';
import { loginAs, navigateTo, showEverything } from '../helpers/auth.js';
import {
  waitForTestId, clickTestId, allTestId, assertCount, waitForCountSettled, textsOfTestId, clickFirstVisibleTestId,
} from '../helpers/ui.js';

// Since #153 every filter on this screen sits in a collapsed "Filters" panel behind one
// button (SearchFilterBar). Each tab mounts its own bar, so the Activity tab's panel
// starts closed again. Opens it — by a JS click, as clickTestId does — only if closed.
async function openFiltersPanel(driver) {
  const selector = 'button[aria-expanded][aria-label^="Filters"]';
  await (await driver.$(selector)).waitForDisplayed({ timeout: 15000 });
  const opened = await driver.execute((sel) => {
    const button = document.querySelector(sel);
    if (!button) return false;
    if (button.getAttribute('aria-expanded') !== 'true') button.click();
    return true;
  }, selector);
  assert(opened === true, 'opened the Audit Log "Filters" panel');
  await waitForTestId(driver, 'filters-panel');
}

withSession(async (driver) => {
  await loginAs(driver);
  // Audit Log is hidden until Settings' "Show everything" is on.
  await showEverything(driver);
  await navigateTo(driver, 'audit');

  // 1. The Inventory tab's list loads with real data (default tab).
  await waitForTestId(driver, 'audit-list');
  await assertCount(driver, 'audit-row', (n) => n > 0, 'Audit Log (Inventory tab) shows at least one entry');

  // 2. The action-type filter narrows the list — every visible row's action badge must
  // read "Restock" once that filter is selected. Restock entries come from Incoming
  // Supplies' auto-restock, a long-shipped, actively-used module (CLAUDE.md), so this is
  // the action type most likely to be non-empty in any dev/QA database. The badge's
  // testid is on the phone card only, hidden on a wide tablet, so it is read by its
  // textContent (helpers/ui.js textsOfTestId), which holds at every width.
  await openFiltersPanel(driver);
  const actionFilter = await waitForTestId(driver, 'audit-filter-action');
  await actionFilter.selectByAttribute('value', 'restock');
  await waitForCountSettled(driver, 'audit-row');
  const badges = await textsOfTestId(driver, 'audit-action-badge');
  assert(badges.length > 0, `"Restock" filter narrows the Audit Log to at least one entry (found ${badges.length})`);
  for (const text of badges) {
    assert(text === 'Restock', `audit row action badge reads "Restock" under the Restock filter (got "${text}")`);
  }

  // 3. Opening an item from the list shows its detail view (via the Activity tab's order
  // reference link — see file header for why this is the closest equivalent here).
  await clickTestId(driver, 'audit-tab-activity');
  await waitForTestId(driver, 'audit-list');
  await openFiltersPanel(driver);
  const entityFilter = await waitForTestId(driver, 'audit-filter-entity');
  await entityFilter.selectByAttribute('value', 'order');
  await waitForCountSettled(driver, 'audit-row');

  const orderLinks = await allTestId(driver, 'audit-order-ref-link');
  assert(orderLinks.length > 0, `Activity tab filtered to "Order" shows at least one order reference (found ${orderLinks.length})`);
  await clickFirstVisibleTestId(driver, 'audit-order-ref-link');

  await waitForTestId(driver, 'order-detail', { timeout: 20000 });
  assert(true, 'clicking an audit activity order reference opened the order detail view');

  console.log('\nALL ASSERTIONS PASSED');
}).catch((err) => {
  console.error('TEST FAILED:', err);
  process.exitCode = 1;
});
