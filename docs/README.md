# Leyble Hub — Documentation

Internal admin app for **Leyble General Merchandise**, a wholesale beverage distributor in
Antipolo, Philippines. This folder is the single home for project documentation.

## Start here

- 🤖 **[AI_CONTEXT.md](AI_CONTEXT.md)** — orientation primer. Read this first (humans and AI) to
  understand the whole system before touching the code.
- For agent *working rules* (git policy, conventions, reporting), see [../CLAUDE.md](../CLAUDE.md).

## Map

### Product
- [product/PRD.md](product/PRD.md) — what the app is, who uses it, goals, modules, business rules.
- [product/glossary.md](product/glossary.md) — domain & codebase terms.
- [product/proposals/v3-0-pos-order-creation-in-v1.md](product/proposals/v3-0-pos-order-creation-in-v1.md) — V3.0 POS-style order creation in V1, settled decisions and re-hosted offline core.
- [product/proposals/v2-5-offline-accessibility.md](product/proposals/v2-5-offline-accessibility.md) — V2.5 offline / local-first POS, all eighteen settled decisions.

### Design
- [design/design-standard.md](design/design-standard.md) — the UI rules every screen follows (page header, search + filters, chips, badges, cards, text size, touch targets, icons, money) and the four-size screenshot check each UI change ships with.

### Architecture & technical
- [architecture/ARCHITECTURE.md](architecture/ARCHITECTURE.md) — stack, topology, 3-tier environments, auth, layout.
- [architecture/DATABASE.md](architecture/DATABASE.md) — current schema, reconciled to whatever is in `server/db/migrations/` (that directory, not this line, is the count).
- [architecture/API.md](architecture/API.md) — REST endpoint reference.
- [architecture/order-lifecycle.md](architecture/order-lifecycle.md) — order status, stock, deposit/bottle-return math.

### Decision records (ADRs)
- [adr/](adr/) — one file per settled architectural decision.
  - Offline core & receipt numbering:
    [0003](adr/0003-device-issued-receipt-numbers.md) device-issued receipt numbers,
    [0004](adr/0004-local-first-pos.md) local-first POS,
    [0005](adr/0005-offline-scope-by-operation.md) offline scope by operation *(partially superseded by 0015)*,
    [0006](adr/0006-receipt-number-as-idempotency-key.md) receipt number as idempotency key *(revised by 0017)*,
    [0007](adr/0007-native-storage-for-device-state.md) native storage for device state,
    [0008](adr/0008-release-switch-for-the-offline-core.md) release switch *(superseded by 0013)*.
  - V3.0 architecture:
    [0009](adr/0009-custom-pricing-derived-from-saved-prices.md) custom pricing derived from saved prices *(supersedes 0001)*,
    [0010](adr/0010-receipt-number-addresses-order-across-sync-boundary.md) receipt number addresses order across sync boundary,
    [0011](adr/0011-tablets-as-stations-browser-as-dev-tier.md) tablets as stations / browser as dev tier,
    [0012](adr/0012-stock-deducts-at-dispatch-not-at-save.md) stock deducts at dispatch *(superseded by 0028)*,
    [0013](adr/0013-unswitched-offline-core-no-flag-rollback.md) unswitched offline core *(supersedes 0008)*,
    [0014](adr/0014-v3-release-sequencing.md) release sequencing (database before server/APK).
  - Full-app offline accessibility:
    [0015](adr/0015-full-app-offline-accessibility-and-mutation-boundaries.md) full-app offline accessibility & mutation boundaries *(partially supersedes 0005)*.
  - Receipt numbering, current:
    [0016](adr/0016-three-fixed-station-slots.md) three fixed station slots *(superseded by 0017)*,
    [0017](adr/0017-receipt-numbers-keyed-to-user-accounts.md) receipt numbers keyed to user accounts *(supersedes 0016, revises 0006)*.
  - Database security:
    [0018](adr/0018-supabase-rls-lockdown.md) Supabase Row Level Security (RLS) lockdown across all tables.
  - Order concurrency:
    [0019](adr/0019-order-revision-and-delta-sync.md) server-authoritative order revision & delta sync.
  - Outbox exceptions:
    [0020](adr/0020-one-time-removal-of-five-stuck-attention-records.md) one-time removal of five stuck Needs attention records *(narrow exception to V2.5 D8)*.
  - Incoming Supplies:
    [0021](adr/0021-ar-daily-reading-on-the-server.md) the AR daily reading runs on the server, with the AR login kept there.
  - What's new:
    [0025](adr/0025-whats-new-showcase.md) one showcase packed in the app, shown once per person per device.
  - The website:
    [0027](adr/0027-website-as-a-back-office-client.md) a back-office client on Cloudflare, sign-in only, never a station *(amends 0011)*.
  - Stock:
    [0028](adr/0028-stock-taken-out-when-an-order-is-saved.md) stock is taken out when an order is saved, counted from 12am Dec 7, 2026 *(supersedes 0012)*.

### Operations
- [operations/local-development.md](operations/local-development.md) — run it locally (3-tier model).
- [operations/development-database.md](operations/development-database.md) — development database replica, staging environment & isolation rules.
- [operations/android.md](operations/android.md) — build & sideload the Android APK; cloud setup.
- [operations/website.md](operations/website.md) — the website on Cloudflare: the owner's one-time steps and the test print.
- [operations/whats-new-showcase.md](operations/whats-new-showcase.md) — make the next "What's new" showcase.

### Archive (historical, not maintained)
- [archive/SPECIFICATION.md](archive/SPECIFICATION.md) — original spec (superseded; predates migrations 012–029).
- [archive/ORDERS_AUDIT.md](archive/ORDERS_AUDIT.md) — one-off Orders bug-sweep snapshot.

## Source of truth

When docs and code disagree, the **code wins** — specifically the migrations in
`server/db/migrations/`, the route files in `server/src/routes/`, and `CLAUDE.md`. These docs are
derived from those and should be updated alongside them.
