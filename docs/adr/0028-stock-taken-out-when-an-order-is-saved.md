# Stock Is Taken Out When an Order Is Saved, Counted From 12am Dec 7, 2026

**Status:** Settled (2026-12-17)  
**Origin:** The owner, 2026-12-17, asking about stock: "an app-wide concern: i also realized, we've started recognizing incoming stocks, but we never really started deducting stocks due to orders being stuck in pending. is this right". The answers to each question are quoted below.  
**Supersedes:** [ADR 0012: Stock Deducts at Dispatch, Not at Save](0012-stock-deducts-at-dispatch-not-at-save.md) (provisional, captain decision G4, 2026-08-25)  
**See also:** [ADR 0019: Order Revision and Delta Sync](0019-order-revision-and-delta-sync.md) (the request key that keeps an outbox replay from acting twice), [Order Lifecycle](../architecture/order-lifecycle.md#stock-movement)  
**Code:** the start [`server/src/lib/stockStart.js`](../../server/src/lib/stockStart.js) and its app mirror [`client/src/utils/stockStart.js`](../../client/src/utils/stockStart.js) (the words in [`OrderDetailPage.jsx`](../../client/src/pages/orders/OrderDetailPage.jsx), [`OrdersPage.jsx`](../../client/src/pages/orders/OrdersPage.jsx), [`ReviewQueueModal.jsx`](../../client/src/pages/orders/ReviewQueueModal.jsx), [`ProductDetailPanel.jsx`](../../client/src/pages/inventory/ProductDetailPanel.jsx), [`SivDetail.jsx`](../../client/src/pages/incoming/SivDetail.jsx), [`DeliveryFormModal.jsx`](../../client/src/pages/incoming/DeliveryFormModal.jsx)); the rule `settleOrderStock` in [`server/src/lib/inventory.js`](../../server/src/lib/inventory.js), applied in [`server/src/routes/orders.js`](../../server/src/routes/orders.js) (`POST /`, `PATCH /:id`, `POST /:id/finalize`, `POST /:id/status`); the start applied to SIVs in [`server/src/routes/incoming.js`](../../server/src/routes/incoming.js) (`POST /`, `PATCH /:id`, `DELETE /:id`); the one-time recount [`server/scripts/recount-stock.js`](../../server/scripts/recount-stock.js). Tests: [`server/test/stock-at-save.test.js`](../../server/test/stock-at-save.test.js), [`server/test/stock-recount.test.js`](../../server/test/stock-recount.test.js).

## Context

ADR 0012 took stock out only when a delivery moved to In Transit or a pickup to Completed.
The store leaves its orders at Pending: every order saved since late November was still
Pending, so no order had taken any stock out while every SIV entered since Incoming's
go-live had put stock in. The counts only ever went up.

On Dec 16 (Incoming's go-live) every production product had been set to 500, with one
stock-history row each; the SIVs entered on staging were then copied into production without
adding stock, and the SIVs entered on production since did add stock.

## Decision

Offered two ways — keep the rule and move each order forward by hand, or take stock out when
the order is saved — the owner chose the second, with a fresh start:

> "I want B on your question but I want to have a fresh start, remember when i said that the
> stocks in production gets reset into 500 each? I want that again, then let's implement
> deducting orders from the time we started inputting invoices. so, first: put stocks to 500
> to all products. then if SIV insertion started on december 9, we also start deducting
> products on december 9, go by date starting at 12am dec 9."

1. **An order takes its stock out when the server saves it**: created as Pending, a draft
   finalized, or an order arriving later from a tablet's outbox. Exactly once: a replay with
   the same request key is answered with the stored order and takes nothing more (ADR 0019's
   key, ADR 0017 #9's dedupe on create).
2. **Cancelling an order gives its stock back. Editing an order whose stock is out adjusts by
   the difference. A draft never moves stock.** Both are worked out from the order's own stock
   history (`settleOrderStock`): the order's movements are brought to exactly its current
   quantities taken out, or to nothing once cancelled, so a cancel gives back exactly what the
   order took and never more.
3. **No other stage moves stock.** In Transit, Delivered/Completed, Closed, and every step
   back, including back to Pending, change no count.
4. **The start: 12am Dec 7, 2026, Philippine time (`2026-12-07T00:00:00+08:00`).** The 500
   stands for each product's count at that moment ("A."). Every SIV delivered since adds its
   cases and every order saved since takes its stock out, so stock in and stock out cover the
   same days. An SIV counts by its delivery date (`received_at`, the day its truck came), not by
   when it was typed in. The first delivery on file is Nov 27, with none on file from Dec 1 to
   Dec 6 while the store took orders: "A., but wait, my dec 9 is just an example, you know when
   the first delivery happened. start from there" and then "dont consider november ones, start
   on december 7". The November SIVs add nothing.
   **Nothing from before the start moves stock again.** Cancelling, editing or moving an order
   saved (`created_at`) before it, and entering, correcting or voiding an SIV delivered before
   it, changes no count, whatever stock history that order or SIV already has.
   The start is a fixed value in code ([`lib/stockStart.js`](../../server/src/lib/stockStart.js),
   mirrored for the app's words in [`utils/stockStart.js`](../../client/src/utils/stockStart.js)),
   not a setting: the recount, the server and the app have to agree on one moment, and it is
   never meant to move.
5. **The one-time recount** ([`server/scripts/recount-stock.js`](../../server/scripts/recount-stock.js))
   sets every product to 500 + cases in − stock out, writing one stock-history row per product
   setting it to 500 dated at the start, then one row per order and per SIV since the start at
   its own date carrying whatever its own history is still short of, so nothing is counted
   twice and a later cancel or void moves exactly its own stock. No preview before it is
   written: "B. no need". It is written right after this rule goes live in production. It
   writes the list of every row it added and every count it changed; `--undo <list>` appends
   the opposite of each of those rows.

## Considered Options

- **Keep deduction at dispatch and move every order forward by hand (not chosen).** The store
  does not use the In Transit / Delivered stages day to day; every order since late November
  sat at Pending, so the rule never fired. Keeping it would have meant walking hundreds of
  orders forward and doing so for every order from then on, a step the store does not take.
- **Start at Nov 27, the first delivery on file (not chosen).** No delivery is on file from
  Dec 1 to Dec 6 while the store was taking orders, so counting orders from Nov 27 would have
  taken out a week of sales against deliveries that were never entered. "dont consider
  november ones, start on december 7".
- **Start at Dec 9 (not chosen).** The owner's first message used Dec 9 as an example only
  ("my dec 9 is just an example"); the start is the first delivery after the gap, Dec 7.

## Consequences

- Stock moves with the sale. A blind tablet's order takes its stock out when it reaches the
  server, which can be hours after the sale; its stock-history row is dated then, while the
  order keeps its sale time. This is the trade-off ADR 0012 refused, accepted now because a
  rule that never fires is worse than a late one.
- The tablet still computes nothing about stock offline (V2.5's "no offline stock
  reservations" stands): the server takes the stock out when it saves the order.
- The app's words about stock were wrong under this rule and were changed: the confirm boxes
  of Start Dispatch, Mark as Picked Up, Back to Pending and Cancel (and the bulk Dispatch /
  Picked Up on the Orders list, and Cancel in the review queue); the product panel's
  stock-movement label "Order Dispatched", and the Audit Log's "Order Fulfilled", became
  "Order Sold" (and the Audit Log's "Order Edit" became "Order Edited", as the panel says);
  voiding an SIV, confirming one typed in by hand, and entering papers by photo (where
  "Stock is up." stays for a truck from the start on), say "Stock not changed." for a truck
  from before Dec 7, 2026, and correcting one says it only when neither the day its truck had
  nor the day it now has is Dec 7, 2026 or later, as Back to Pending always does and Cancel
  does for an order saved before then, with no reason given; the Edit Order form's "This order has been
  dispatched — changing items will automatically adjust inventory." was removed, with
  nothing in its place. Those words are the only app change, so the tablets need an update
  for them to match; the rule itself is entirely on the server.
- An SIV's day can move after it is entered (its truckload's day corrected, the AR's Doc. Date,
  moving it to another truckload). An SIV counts by its delivery date, so a live SIV whose day
  moves from before the start to on or after it adds the cases its entry would have added, and
  one whose day moves the other way takes them back, each logged against the SIV like its other
  movements. A day that stays on one side moves nothing and a voided SIV moves nothing. It is a
  plain add or take-back of the SIV's stocked cases, not a settle against its stock history: a
  history from before the start is already counted in the 500.
- Orders and SIVs from before the start keep whatever stock history they have; it is simply
  never acted on again, and the 500 row at the start sets the count past it.
