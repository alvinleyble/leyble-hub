// The start of stock counting (ADR 0028): 12am Dec 7, 2026, Philippine time. An order
// saved before it never moves stock again, so cancelling one gives nothing back.
//
// Server mirror: server/src/lib/stockStart.js. KEEP THE TWO IN STEP —
// server/test/stock-at-save.test.js checks both on the same cases.

export const STOCK_START = '2026-12-07T00:00:00+08:00';
const STOCK_START_MS = Date.parse(STOCK_START);

/** True when a moment (an order's created_at) is on or after the start. */
export function countsStock(when) {
  if (when === null || when === undefined || when === '') return false;
  const ms = when instanceof Date ? when.getTime() : Date.parse(when);
  return Number.isFinite(ms) && ms >= STOCK_START_MS;
}

/** What cancelling this order does to stock, in the words the confirm box shows. */
export function cancelStockMessage(order) {
  return countsStock(order?.created_at)
    ? 'The order will be cancelled and its stock will be put back into inventory.'
    : 'The order will be cancelled. Stock is not changed: this order was saved before stock counting started on Dec 7, 2026.';
}
