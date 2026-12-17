// The start of stock counting (ADR 0028): 12am Dec 7, 2026, Philippine time.
//
// Every product's count was set to 500 as of this moment, then every SIV delivered since
// added its cases and every order saved since took its stock out
// (server/scripts/recount-stock.js). Nothing from before it moves stock again: an order
// saved before it (orders.created_at) is cancelled, edited or moved on with no count
// changing, and an SIV delivered before it (supplier_deliveries.received_at, the day its
// truck came) is entered, corrected or voided with no count changing, whatever stock
// history either already has.
//
// A fixed value in code, not a setting: the recount, the server and the app's words all
// have to agree on the same moment, and it is never meant to move.
//
// Client mirror: client/src/utils/stockStart.js. KEEP THE TWO IN STEP —
// server/test/stock-at-save.test.js checks both on the same cases.

const STOCK_START = '2026-12-07T00:00:00+08:00';
const STOCK_START_MS = Date.parse(STOCK_START);

/** True when a moment (an order's created_at, an SIV's received_at) is on or after the start. */
function countsStock(when) {
  if (when === null || when === undefined || when === '') return false;
  const ms = when instanceof Date ? when.getTime() : Date.parse(when);
  return Number.isFinite(ms) && ms >= STOCK_START_MS;
}

module.exports = { STOCK_START, STOCK_START_MS, countsStock };
