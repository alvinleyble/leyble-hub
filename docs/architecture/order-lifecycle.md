# Order Lifecycle (deep-dive)

The most intricate part of the system: order status transitions, when stock moves, and how
deposits / bottle returns affect the total. Source of truth:
[`server/src/routes/orders.js`](../../server/src/routes/orders.js) and
[`server/src/lib/inventory.js`](../../server/src/lib/inventory.js).

## Statuses

`draft → pending → in_transit → completed → done` (delivery), plus `cancelled` from any open
state. Pickup orders skip `in_transit`.

- **draft** — parked, possibly incomplete. Moves no stock; excluded from all lists/totals/
  history except the Drafts tab. Finalizing (`POST /:id/finalize`) turns it into `pending`.
- **pending** — confirmed order, not yet dispatched. Its stock is already out (taken at save).
- **in_transit** — out for delivery (delivery orders only).
- **completed** — delivered / picked up, bottle returns not yet counted.
- **done** — closed; bottle returns counted and credited off the total.
- **cancelled** — voided; the order gives back exactly the stock it took (nothing for an order
  saved before 12am Dec 7, 2026).

## Allowed transitions

From `getAllowedTransitions(status, orderType)`:

**Delivery**
| From | To |
|---|---|
| pending | in_transit, cancelled |
| in_transit | pending, completed, cancelled |
| completed | in_transit, done, cancelled |
| done | completed |

**Pickup**
| From | To |
|---|---|
| pending | completed, cancelled |
| completed | pending, done, cancelled |
| done | completed |

Any other transition → `400`. Backward steps (e.g. `in_transit → pending`) null out the relevant
timestamps; `done`/`cancelled` set `closed_at`.

## Stock movement

Stock changes only through `applyDeltaMap` (`lib/inventory.js`), inside a transaction, and always
write an `inventory_audit_logs` row.

**Stock moves when the order is saved** ([ADR 0028](../adr/0028-stock-taken-out-when-an-order-is-saved.md),
which supersedes [ADR 0012](../adr/0012-stock-deducts-at-dispatch-not-at-save.md)'s deduction at
dispatch: the store leaves its orders at Pending, so that rule never fired).

- **Take out** when the server saves a real order: `POST /orders` (Pending, including one
  arriving hours later from a tablet's outbox, whose stock-history row is dated when it
  arrives) and `POST /:id/finalize`. Exactly once: a resend with the same request key is
  answered with the stored order before anything moves.
- **Give back** on `→ cancelled`.
- **Reconcile** on item edits (`PATCH /:id`): the order's own movements are brought to the new
  quantities, which is the difference between old and new for an order whose stock is out.
- **No stage moves stock.** In Transit, Completed, Done and every step back (Pending included)
  leave the count alone.
- **Drafts never touch stock.**

All three are worked out by `settleOrderStock` (`lib/inventory.js`) from the order's own
audit-log deltas per product: its history is brought to exactly its current lines taken out,
or to nothing once cancelled. So a cancel gives back exactly what the order took, whatever it
went through before (an order dispatched under ADR 0012, one the recount topped up, one emptied
and filled again).

**The start of stock counting is 12am Dec 7, 2026, Manila** (`lib/stockStart.js`). Every count
was set to 500 at that moment by the one-time recount (`server/scripts/recount-stock.js`), plus
every SIV delivered since, minus every order saved since. An order saved (`created_at`) before
it never moves stock again — not on save, edit, any status change or cancel — and an SIV
delivered (`received_at`) before it neither adds on entry nor moves on correction or void,
whatever stock history either already has. A live SIV whose day moves across the start (its
truckload's day, the AR's Doc. Date, a move to another truckload) adds its stocked cases as it
moves on or after it and takes them back as it moves before it (`stockForDayMoves` in
`lib/truckloads.js`).

## Totals, deposits & bottle returns

`order_items.line_total` is a **generated column** (never written directly):
```
quantity*unit_price − bottles_returned*unit_deposit_fee
```
The listed price already includes every bottle's deposit (migration 051); each returned
bottle is credited at the deposit fee.

`recomputeTotal(orderId)` sets `orders.total_amount` differently by status:
- **While open** (not `done`): `SUM(quantity * unit_price)` — the listed price.
- **When `done`:** `SUM(line_total)` — the returned-bottle credit is now taken off. With no
  bottles returned the two are equal.

The separate `orders.adjustment` (± manual correction, with `adjustment_reason`) and
`orders.delivery_fee_charged` (snapshotted from `customers.delivery_fee` — see
[AGENTS.md's "Persistent delivery fee"](../../AGENTS.md#persistent-delivery-fee-see-proposal))
are stored alongside and surfaced in the UI/receipt as client-computed grand-total terms
(`itemsSubtotal − bottle credit + delivery_fee_charged + adjustment`); neither is part of
`recomputeTotal`'s goods sum.

## Closing an order

`POST /:id/close` accepts an `items[]` array of `{ id, bottles_returned }`, writes
`bottles_returned` on each line, moves the order to `done`, and recomputes the total (now
net of the returned-bottle credit). Only products with `requires_bottle_return = true` and a non-zero
`unit_deposit_fee` participate. This is driven from the **Review Deliveries** batch queue in the
UI.

## Personnel

Assigned via the `order_personnel` join table, not FK columns. **At most one Driver per order** —
the order modal auto-demotes a previous Driver to Helper when a new Driver is picked, and
`syncPersonnel` returns `400` on more than one Driver.

## Receipts

80mm thermal receipts (`client/src/pages/orders/receiptTemplate.js`, printed via
`usePrintReceipt()`). Confirmed prints are recorded with `POST /:id/receipt-printed`, tracked
separately for the pending phase and the delivered/done phase
(`pending_receipt_printed_at`, `delivered_receipt_printed_at`).

See also: [Database Reference](DATABASE.md) · [API Reference](API.md).
