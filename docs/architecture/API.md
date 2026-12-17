# API Reference

REST API under **`/api/v1`**. JSON in, JSON out. Source: `server/src/routes/`.

- **Auth:** every endpoint requires a valid session (cookie or `Bearer` token — see
  [Architecture](ARCHITECTURE.md#authentication-flow)) **except `POST /auth/login`, `POST /auth/signup`, `POST /auth/logout`, and `GET /version`**.
- **Errors:** `{ "error": "message" }` with an appropriate status (`400` validation,
  `401` unauth, `404` not found, `426` update required). Superseded sessions return `401` with `code: 'session_superseded'`. Minimum version rejections return `426` with `code: 'update_required'`, `min_version: '...'`. Central handler: `server/src/middleware/errorHandler.js`.
- Money is `NUMERIC` and serialized by `pg` as **strings** — coerce with `Number()` on the client.

---

## Auth — `auth.js`

Authentication enforces one session per user account ([ADR 0017](../adr/0017-receipt-numbers-keyed-to-user-accounts.md) #8, migration 044).

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/auth/login` | — | Body: `{ email, password, device_key? }`. Web: sets HTTP-only cookie. Native: returns `{ token, user, session_replaced }` to store as Bearer. Mints a fresh `session_id` (UUID), stores it in `users.session_id`, and signs it into the JWT as claim `sid`. Signing in here ends this account's session on any other device |
| POST | `/auth/logout` | — | Clears the auth cookie. If the caller presents the active session's token, clears `session_id` and `session_device` on the user row. Native client drops its stored token |
| POST | `/auth/signup` | — | [ADR 0024](../adr/0024-sign-up-guarded-by-a-store-code.md). Body: `{ full_name, email, password, store_code, device_key? }`. Off (`403 signup_off`, "Sign-up is switched off.") while `SIGNUP_CODE` is unset or empty. The store code is checked first, in constant time: wrong → `403 wrong_store_code`; five wrong from one address (last `X-Forwarded-For` entry) within 15 minutes → `429 signup_locked` for 15 minutes. Then: name required; email trimmed, lower-cased, ending `@leyblestore.com` and used by no account, active or not (`409`); password 6+ characters, at most 72 bytes. Answers exactly as `/auth/login` does and starts the session the same way. Behind the same minimum-version check as login |
| GET | `/auth/me` | ✔ | Current user, read from the row (so a changed name or email shows even under an older token). Returns `{ id, email, full_name, role }` |
| PATCH | `/auth/me` | ✔ | [ADR 0024](../adr/0024-sign-up-guarded-by-a-store-code.md). The signed-in person's own account only. Body: any of `{ full_name, email, new_password }`, plus `current_password` when `email` or `new_password` changes (missing → `400 current_password_required`, wrong → `403 wrong_current_password`, never 401). Email follows the sign-up rules (`409` when used). Answers `{ id, email, full_name, role, token }`: the same session (`sid`) signed into a fresh token, so nobody is signed out |

> **Single-Session Enforcement:** [`requireAuth`](../../server/src/middleware/auth.js) verifies that the JWT's `sid` claim matches `users.session_id`. If another sign-in has superseded the session, it returns `401` with `{ error: "This account was signed in on another device. Sign in again to keep using it here.", code: "session_superseded" }`. Offline tablets continue selling locally and only encounter this check on reconnect; outbox records waiting to sync survive session changes (ADR 0015 §3, ADR 0017 #8).

---

## Products — `products.js`

| Method | Path | Notes |
|---|---|---|
| GET | `/products` | List. Query: `include_inactive`, `updated_since` (watermark sync filter for keyset deltas, 035) |
| POST | `/products` | Create product. Optional `request_key` (migration 050): a key already spent on a product returns that product with `200`. A SKU already taken is `409` with `code: 'duplicate'` and the product holding it as `existing_product` (inactive rows included); the offline drain uses that body to adopt or ask ([drain outcomes](../product/proposals/v2-5-offline-accessibility.md)). |
| GET | `/products/:id` | One product. |
| PATCH | `/products/:id` | Update; field-level diffs logged to `activity_logs`. Enforces deposit rules vs `requires_bottle_return`. |
| DELETE | `/products/:id` | Soft-delete (`is_active=false`). |

---

## Customers — `customers.js`

| Method | Path | Notes |
|---|---|---|
| GET | `/customers` | List. Query: `include_inactive`, `search`, `updated_since` (watermark sync filter, 035) |
| POST | `/customers` | Create. `customer_type` ∈ `('regular','wholesaler','discounted','markup')` default `'regular'` (034). Descriptive label only; pricing is derived from saved prices (ADR 0009). Optional `request_key`: a key already spent on a customer returns that customer with `200` and makes none; spent on another kind of row, `409 request_key_reused` |
| GET | `/customers/:id` | One customer (with order history). |
| PATCH | `/customers/:id` | Update. Logs diffs to `activity_logs`. Accepts `delivery_fee` (nullable, `>= 0`; standing per-customer delivery charge, 049 — see [AGENTS.md's "Persistent delivery fee"](../../AGENTS.md#persistent-delivery-fee-see-proposal)). |
| DELETE | `/customers/:id` | Deactivate (`is_active=false`) if customer has orders; hard-delete (cascades custom prices) if 0 orders |
| POST | `/customers/:id/merge` | Merge source into target customer. Body: `{ target_customer_id }`. Reassigns orders and logs activity |
| GET | `/customers/:id/prices` | Active custom prices. Query: `order_type` (`delivery`/`pickup`, default `delivery`). Returns `DISTINCT ON (cpp.product_id)` most recent price per product |
| POST | `/customers/:id/prices` | Append a custom price row (append-only history). Body: `{ product_id, custom_unit_price, order_type, notes }`, optional `request_key`: a key already spent on this customer's price row returns that row with `200` and appends none; spent on anything else, `409 request_key_reused` |

---

## Personnel — `personnel.js`

| Method | Path | Notes |
|---|---|---|
| GET | `/personnel` | List. Query: `include_inactive`, `updated_since` (watermark sync filter, 035) |
| POST | `/personnel` | Create. Optional `id_image_base64` + `id_image_mime_type`. Optional `request_key`: a key already spent on a person returns that person with `200` and makes none; spent on another kind of row, `409 request_key_reused` |
| GET | `/personnel/:id` | One (with order history). |
| PATCH | `/personnel/:id` | Update. |
| DELETE | `/personnel/:id` | Soft-delete (`is_active=false`). |

---

## Orders — `orders.js`

See [Order Lifecycle](order-lifecycle.md) for status rules and stock/deposit behaviour.

| Method | Path | Notes |
|---|---|---|
| GET | `/orders` | List. Query: `status`, `customer_id`, `from_date`, `to_date`, `search` / `q`, `page`, `limit`. Drafts excluded unless `status=draft`. Supports bare-digit sequence search `42` matching `receipt_sequence` across all prefixes or legacy `id` (ADR 0017 #11). Returns `sold_by_name` (042) |
| GET | `/orders/sync` | Keyset-pagination sync endpoint for offline tablets (ADR 0015 §4, Slice 3.2). Query: `cursor` (`<updated_at>|<id>`), `direction` (`back` [newest→oldest] or `forward` [oldest→newest]), `limit` (1..200, default 100). Returns `{ records: [...], first_cursor, next_cursor, has_more }` with complete snapshots (line items, personnel, returned bottles, `sold_by_name`). Drafts included |
| POST | `/orders` | Create. Body: `customer_id`, `items[]`, `personnel[]`, `order_type`, optional `status:'draft'`. Optional `receipt_number` (`'1A-00042'`, device-issued), `request_key` (migration 039 retry key), `created_at` (device sale time). A real (non-draft) order takes its stock out when saved, unless `created_at` is before 12am Dec 7, 2026 ([ADR 0028](../adr/0028-stock-taken-out-when-an-order-is-saved.md)). Idempotent on `request_key` and `receipt_number`: a duplicate returns the stored order with `200` ([ADR 0006](../adr/0006-receipt-number-as-idempotency-key.md), ADR 0017 #9). Optional `delivery_fee_charged` (nullable, `>= 0`) — snapshots the customer's current `delivery_fee` itself when omitted, always forced `NULL` for `order_type !== 'delivery'` (049) |
| GET | `/orders/:id` | One order with items + personnel + `sold_by_name`. Resolves by row id or receipt number (`resolveOrderId`) |
| PATCH | `/orders/:id` | Edit items/notes/personnel (drafts may also change customer/order_type). Reconciles stock + recomputes total. Same `delivery_fee_charged` handling as create (049) |
| POST | `/orders/:id/finalize` | Draft → `pending` (writes the "created" activity log) and takes its stock out ([ADR 0028](../adr/0028-stock-taken-out-when-an-order-is-saved.md)). |
| DELETE | `/orders/:id` | Discard draft (only allowed for drafts). |
| PATCH | `/orders/:id/adjustment` | Set `adjustment` + `adjustment_reason`. |
| POST | `/orders/:id/receipt-printed` | Record a confirmed receipt print (pending vs delivered phase). Additive — exempt from ADR 0019's revision guard, but it still bumps `updated_at`/`revision`. Answers with the **full order row**, which is what lets the outbox drain adopt it (`ORDER_SNAPSHOT_ENTITY_TYPES`, [ADR 0019](../adr/0019-order-revision-and-delta-sync.md)); don't narrow the response to a partial |
| POST | `/orders/:id/status` | Transition status; validated by `getAllowedTransitions`. Only `→ cancelled` moves stock: it gives back what the order took ([ADR 0028](../adr/0028-stock-taken-out-when-an-order-is-saved.md)) |
| POST | `/orders/:id/close` | Record `bottles_returned` per item and move to `done`; folds deposit into total |

`PATCH /orders/:id`, `PATCH /orders/:id/adjustment` and `POST /orders/:id/{status,close,finalize,receipt-printed}` accept an optional `request_key` (migration 050). A key already spent on the same order returns the stored order with `200` and writes nothing; a key spent on a different order is `409 request_key_reused`. The key is checked before the revision and status checks. `DELETE /orders/:id` does not take one. See [DATABASE.md §18](DATABASE.md#18-request_keys-050).

---

## Stations — `stations.js`

Device registration and receipt identity allocation under [ADR 0017](../adr/0017-receipt-numbers-keyed-to-user-accounts.md) (migrations 033, 040, 043).

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/stations/register` | ✔ | Body: `{ device_key, label? }`. Idempotently registers or updates `stations` row. Ensures user has a permanent `receipt_person` (`users.receipt_person`, 1–999) and allocates/re-reads the per-person device letter (`user_devices.device_letter`, `A`..`Z`, `AA`..`ZZ`). Returns `{ device_key, label, registered_at, created, user_id, person, seller_name, device_letter, receipt_prefix, device_letter_allocated_at, next_pair_sequence, next_pair_delivery_sequence }` |

> **Removed Endpoints:** `GET /stations` and slot assignment endpoints (`POST /stations/slots/:slot/assign`) were deleted under ADR 0017 slice 6 when the slot concept and Devices screen were retired.

---

## Incoming (supplier deliveries) — `incoming.js`

| Method | Path | Notes |
|---|---|---|
| GET | `/incoming` | List deliveries. Query: `supplier_name`, `from_date`, `to_date`. Voided hidden |
| POST | `/incoming` | Log a delivery + items → auto-restock (writes `inventory_audit_logs`), unless `received_at` is before 12am Dec 7, 2026 ([ADR 0028](../adr/0028-stock-taken-out-when-an-order-is-saved.md)). Body: `supplier_name`, `notes`, `received_at`, `items[]`, optional `delivery_ref` (`'1A-DEL-00007'`, device-issued), optional `request_key` (039 retry key). Idempotent on `request_key` and `delivery_ref` |
| GET | `/incoming/:id` | One delivery with items. |
| PATCH | `/incoming/:id` | Edit; stock reconciles and logs `delivery_edit` to `inventory_audit_logs` (038), except for a delivery received before 12am Dec 7, 2026 (ADR 0028) |
| DELETE | `/incoming/:id` | **Void** (soft) — reverses the restock (nothing for a delivery received before 12am Dec 7, 2026, ADR 0028), keeps the row, logs `delivery_edit` to audit log (029, 038) |
| GET | `/incoming/sivs` | The list by SIV: one row per live SIV with what the AR should ask, its AR check as `pk_check`, and `reported_at` (070: when Report was last tapped, or `null`) |
| POST | `/incoming/:id/reported` | Report on an SIV that differs from the AR was tapped (070): it opened WhatsApp with the message for the person to send. Body: optional `reported_at` (the device's time of the tap; absent, the server's clock; never later than it). The day only moves forward, so a resend or an older queued tap changes nothing; a tap that moved it is kept in the SIV's history (`activity_logs` action `reported`). Returns `{ id, reported_at, reported_by, reported_by_name }`; `404` for no live SIV. Queued in the outbox when offline (`client/src/offline/sivReports.js`) |

---

## Paper photos — `paperPhotos.js`, `photoSets.js`

Photos of the supplier's papers (migration 059), and the sets of photos waiting in "To enter"
(migration 071, [ADR 0026](../adr/0026-paper-photos-in-r2-and-to-enter.md)). The bytes are read
and written only through `server/src/lib/paperPhotoStore.js`: Cloudflare R2 when all four `R2_*`
settings are present, the database when none is. Neither list nor offline download ever carries a photo's bytes.

| Method | Path | Notes |
|---|---|---|
| POST | `/incoming/photos` | Keep one photo. Body: the photo itself (`Content-Type: image/*`, at most 10 MB, else `413 too_large`). Query: `kind` (`siv`, `manifest`, or `page` for a photo not read yet), optional `page_n`/`page_of`, optional `set_id` + `set_order` (adds it to an open set; `404` no such set, `409 set_closed`). The same photo twice is one row: `201 {id}` new, `200 {id}` already kept, `410 photo_removed` if it was kept and removed |
| POST | `/incoming/photos/:id/reading` | Ask the second reader to read this photo. Body: optional `kind` + `page_n` + `page_of` (learnt by a `page` photo the first time it is read), `device_reading` for a manifest page. A photo already read is answered from the reading kept; asked again while it is being read, the second ask waits for the first, so a page is never sent to the reader twice. Optional `ahead: true` (a device reading a set ahead, ADR 0026 #9): a page the reader already answered unusably is answered `no_reading: 'unusable'` from that call, and the reader is not paid again. From the website only (ADR 0027 piece 3; ignored from any other client): `guess: true` reads an unread `page` photo as the `kind` named and leaves it unread, and `rekind: true` makes a photo no SIV or truckload holds the other paper (`kind`) and reads it as that. A reading kept is answered only for the paper asked |
| GET | `/incoming/photos?delivery_id=` | The photos of one SIV (ids and pages, no bytes) |
| GET | `/incoming/photos/:id` | The photo's bytes; `?size=thumb` a 320 px JPEG made on the spot. `410 photo_removed` once removed (ADR 0023, database store only) |
| DELETE | `/incoming/photos/:id` | Throw away a photo no SIV or truckload holds: `{ discarded }`. With `?set_count=lower` (the website's review), every open set it was in counts one photo fewer (`photo_count`), in the same transaction; a photo already gone (`discarded: false`) changes nothing. Without it (a tablet) the count is left as its device said it |
| GET | `/incoming/photo-sets` | `{ sets, kept_for_years }`: every open set, newest `taken_at` first, each `{ id, client_key, taken_at, created_by_name, holder, photo_count, arriving, entered_removed, photos[] }` (`holder` is `{ device, by, by_name, at }` or `null`; `photos` are `{ id, order, kind, added_at, removed_at }`; `arriving` is `true` while fewer photos are in it than the `photo_count` its device said — another device does not open it then; `entered_removed` is how many papers already entered were taken out of it). `kept_for_years` is `true` on a server keeping photos in R2 |
| POST | `/incoming/photo-sets` | Start a set. Body: `client_key` (the device's own id for it; the same key again answers the same set), `taken_at` (never later than now), optional `hold_device` (held by that device at once), optional `photo_count` (how many photos the set has, a whole number 0–10000; sent again under the same key it replaces the one said before, while the set is open; anything else is `400`). `201`/`200 { set }` |
| POST | `/incoming/photo-sets/:id/hold` | This device opens the set. Body: `device_key`, optional `take_over`. `409 held` (with `holder`) when another device holds it and `take_over` is not set; `409 set_closed` |
| POST | `/incoming/photo-sets/:id/drop-entered` | Take out of the set the papers already entered, nothing in doubt (ADR 0026 #9). Body: `device_key`, `papers[]` (at most 100), each `{ photo_ids, figures }` (`figures`: the paper's `delivery_no`, `order_no`, `load_no`, `invoice_date`, `payment_terms_days`, `printed_total`, `containers_amount`, `items[]` and `empties[]` as the form holds them). A paper is taken out only when its photos are all in the set, a live SIV holds its Delivery No., the second reader read that Delivery No. on every photo and every figure is the SIV's; else it stays, with `why` (`not_in_set`/`not_entered`/`readers_differ`/`figures_differ`, and for the last `differs`, the name of the first figure that differs). `200 { set, removed (photo ids), papers[{ delivery_no, removed, why?, differs? }], closed }`: a set left with no photo is closed as thrown away, and the set's `photo_count` comes down by the photos removed. `409 held` when another device holds it, `409 set_closed`, `409 arriving` while its photos are not all in (fewer than its `photo_count`, or no `photo_count` said): nothing is taken out |
| POST | `/incoming/photo-sets/:id/close` | Entered or thrown away. Body: `device_key`, `how` (`entered`/`thrown`), optional `discard` (photo ids to throw away; absent with `thrown`, every photo of the set no SIV holds). `409 held` when another device holds it; a set already closed answers as it is |

---

## PartnerKonnect — `partnerkonnect.js`

What was read off Coca-Cola's PartnerKonnect portal (migration 056), by a phone or by the server's
own daily reading (migration 061, [ADR 0021](../adr/0021-ar-daily-reading-on-the-server.md)), and the
check of it against the app's own SIVs. Validation of a reading lives in `server/src/lib/partnerKonnect.js`;
both kinds are saved through `server/src/lib/partnerKonnectReadings.js`.
The check's rules and every outcome it can give are written at the top of
`server/src/lib/partnerKonnectCheck.js`.

| Method | Path | Notes |
|---|---|---|
| POST | `/partnerkonnect/readings` | Save one reading. Body: `read_at`, `device_key`, `outcome` (`read` with `statement_as_of` (`mm/dd/yy`) + `rows[]` + optional `total_records` (the statement's own "Total Records" count), or `failed` with `failure_reason` and no rows), optional `offsetting` (`outcome` ∈ `all`/`first_page`/`not_read`/`failed`, `records[]`, `total_records`, `failure_reason`; omitted = `not_read`), optional `request_key`. `read_by` is the signed-in account. Upserts one row per Document No. and per Adjustment No., keeping first/last seen. `201` new; `200` with the stored reading when `request_key` is already held. A `read` reading with no document row is kept as `failed` ("No document lines were found on the statement") with no rows and no documents, unless it has no rows at all and `total_records` is `0` (a statement the page counts empty). Offsetting `status_date`/`date_adjusted` take `mm/dd/yy` or the list's own `Oct 14 2026 3:47PM` (stored as the date) |
| GET | `/partnerkonnect/readings/latest` | The latest reading by `read_at`, with its `rows` and `offsetting_rows` as read, or `{ reading: null }` |
| GET | `/partnerkonnect/check` | Every live SIV against every reading kept. Read-only: worked out on every read, nothing stored. Returns `{ today, statement, counts, pesos, bills }`. `statement` is the latest `read` reading, or `null`. `counts` holds `bills`, `checked`, `matches`, `differs`, `cant_compare`, `not_entered` (Delivery Nos. with no SIV still open to pay: "not in Hub"), `not_entered_other` (the rest of them: already ticked or paid, and credits), `others`, `not_seen`. An amount less than 1.00 peso apart counts as matching (`SMALL_GAP`); `gap` keeps the real difference. `pesos` is `{ pk_asks, should_ask, gap }` for the checked bills, or `null` when none is checked. `bills` is the full list, grouped as `differs`, `not_seen`, `cant_compare`, `matches`, `not_entered` (each with `open_to_pay`), `others`. Amounts are whole centavos (numbers), not `NUMERIC` strings. Each SIV's own outcome is not in this answer: it is `pk_check` on each row of `GET /incoming/sivs`, where `before_first_reading: true` marks a "Not checked" SIV whose bill should have been on the AR before the first reading |
| GET | `/partnerkonnect/daily` | The daily reading: `{ available, reason, login, stopped, latest, failure }`, never the login itself. `available` is `false` with `reason: 'no_secret'` when `AR_LOGIN_SECRET` is unset, and `false` when the AR address setting is refused. `login` is `{ saved_at, saved_by_name }` or `null`. `stopped` is `refused`/`unclear`/`no_answer`/`unreadable` while the job has stopped itself, else `null`. `latest` is the latest attempt (`started_by` `schedule`/`save`/`read_now`, `day`, `started_at`, `finished_at`, `result`, `running`, `read_at`, `document_count`) or `null`. `failure` is `{ day, kind }` (`no_connection`/`refused`/`page`/`did_not_run`/`login_unreadable`/`not_saved`) when the latest finished attempt did not read, `null` otherwise or once the login is removed |
| PUT | `/partnerkonnect/daily/login` | Save or replace the AR login. Body: `user`, `password`. Reads the AR once straight away in the background (that day's sign-in) and answers `202` with `GET /partnerkonnect/daily`'s shape. `400` with `code` `missing`/`too_long`/`invalid`; `409` `not_available` when the daily reading is off on this server; `409` `reading_running` ("A reading is running.") while any reading is unfinished, with the login left as it was. Nothing typed is ever answered, logged or audited |
| DELETE | `/partnerkonnect/daily/login` | Remove the saved login (and a stopped one's record), which stops the daily reading and clears its `failure`. Answers with `GET /partnerkonnect/daily`'s shape |
| POST | `/partnerkonnect/daily/read` | The website's "Read now" ([ADR 0027](../adr/0027-website-as-a-back-office-client.md) #10): read the AR on the spot with the saved login. **From a website request only** (the forwarder's mark, signed in by cookie); anything else is `403` `website_only`. No body. Starts the reading in the background and answers `202` with `GET /partnerkonnect/daily`'s shape, `latest` already running with `started_by: 'read_now'`. Starts nothing and answers `409` with `code` and that same shape under `status`: `reading_running` (any attempt is unfinished, the day's own included), `no_login`, `stopped` (readings have stopped until the login is typed again), `not_available`. Never claims the day: the daily reading still runs by its own rule |

---

## Tickets — `tickets.js`

| Method | Path | Notes |
|---|---|---|
| GET | `/tickets` | List. Query: `status`. |
| POST | `/tickets` | Create. |
| GET | `/tickets/:id` | One. |
| PATCH | `/tickets/:id` | Update / resolve (`status`, `resolution_notes`). |

---

## Audit — `audit.js`

| Method | Path | Notes |
|---|---|---|
| GET | `/audit` | Inventory stock changes (`inventory_audit_logs`). Query: `product_id`, `action_type`, `from_date`, `to_date`, `limit` (default 200) |
| GET | `/audit/activity` | Cross-entity activity (`activity_logs`). Query: `entity_type`, `from_date`, `to_date`, `limit` (default 200) |

---

## Dashboard — `dashboard.js`

| Method | Path | Notes |
|---|---|---|
| GET | `/dashboard` | Aggregated summary for the home page. Orders include `sold_by_name` |

---

## Version & Updates — `version.js`

Minimum version enforcement for Android tablets (migration 047). The client sends `X-App-Version` (versionName) and `X-App-Build` (versionCode) headers on all HTTP requests.

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/version` | — | Public endpoint polled on app launch and foreground resume. Returns `{ min_version: string \| null }`. Returns null when enforcement is dormant |

> **Minimum-Version Rejections:** Protected endpoints (`requireAuth`) and `POST /auth/login` verify that incoming client requests meet or exceed `app_settings.min_version`. Requests from an outdated version are rejected with `426 Upgrade Required` (`code: 'update_required'`). The client immediately blocks normal app use with a required-update screen directing the operator to the Google Play Store listing. If the device is offline, existing offline operation is preserved until reconnect.

---

## Health

`GET /health` → `{ "status": "ok" }` (unauthenticated; used by Render and Northflank health checks).

`GET /health/write` (`health.js`, auth required, `/api/v1` only) → `200 { "status": "ok", "writable": true }` when the
database accepts writes right now, `503` with `code: 'db_not_writable'` when it does not. Changes no data — the probe
is a temp-table insert that is always rolled back ([`writeCheck.js`](../../server/src/lib/writeCheck.js)). The offline
outbox asks it after a queued record gets a 5xx; see the drain outcome table in
[v2-5-offline-accessibility.md](../product/proposals/v2-5-offline-accessibility.md).
