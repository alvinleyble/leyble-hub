-- 055 — What went back on the truck, written on the SIV.
--
-- After unloading, the store writes in the SIV's RETURNS box what goes back on the
-- truck: a BO with its count under Full, and empties as a size in the family's own
-- words ("Kasalo", "8z") with a number of cases under Empties. Coca-Cola takes all of
-- it off that one SIV's Total, and PartnerKonnect asks for what is left. Full goods
-- that went back are already kept per item (BO and Cancelled, migration 053). This
-- migration keeps the rest:
--
--   supplier_empty_sizes                 the remembered sizes, each with a deposit per
--                                        case, shared by every device
--   supplier_delivery_returned_empties   the empties that went back on one SIV, each
--                                        row keeping the size's name and the deposit
--                                        per case it was entered with
--   supplier_delivery_items.return_deposit_per_case
--                                        the container deposit per case of an item's BO
--                                        and Cancelled cases, typed where the EMPTIES
--                                        block cannot tell it (NULL = not typed)
--
-- The amount PartnerKonnect should ask and the due date are worked out on read from
-- these (lib/sivReturns.js), never stored, so a correction made by any server version
-- can never leave a stale amount behind.
--
-- Additive and correct standing alone (ADR 0014): a server still running the previous
-- code never reads or writes the new tables, and inserts items without the new column,
-- which is NULL ("not typed"). Rows already stored keep every value. Every statement is
-- guarded so a re-run is a no-op (reference: 040).

-- ── Remembered sizes ──────────────────────────────────────────────────────────
--
-- A short list in the family's words. Asked once, name and deposit per case, the first
-- time a size is used, then offered on every device — the way article matches are
-- (supplier_article_matches, migration 053). The deposit can be corrected later; each
-- SIV keeps the rate it was entered with, so a correction never rewrites one.
-- Keyed by the name trimmed and lower-cased, so "Kasalo" and "kasalo " are one size.
-- Nothing is seeded: the list starts empty and is filled by the person.
CREATE TABLE IF NOT EXISTS supplier_empty_sizes (
  name_key         TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  deposit_per_case NUMERIC(10,2) NOT NULL,
  created_by       INT REFERENCES users(id),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by       INT REFERENCES users(id),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE supplier_empty_sizes DROP CONSTRAINT IF EXISTS supplier_empty_sizes_deposit_nonneg;
ALTER TABLE supplier_empty_sizes ADD CONSTRAINT supplier_empty_sizes_deposit_nonneg
  CHECK (deposit_per_case >= 0);
ALTER TABLE supplier_empty_sizes ENABLE ROW LEVEL SECURITY;

-- ── Empties that went back, per SIV ───────────────────────────────────────────
--
-- Any size can go back on any SIV, including one that delivered only plastic: the
-- store hands back whatever Coca-Cola empties it holds. They never change product
-- stock. The size is kept by name, not by a reference to the list, so renaming or
-- re-pricing a remembered size leaves every SIV as it was entered.
CREATE TABLE IF NOT EXISTS supplier_delivery_returned_empties (
  id               SERIAL PRIMARY KEY,
  delivery_id      INT NOT NULL REFERENCES supplier_deliveries(id) ON DELETE CASCADE,
  size_name        TEXT NOT NULL,
  cases            INT NOT NULL,
  deposit_per_case NUMERIC(10,2) NOT NULL,
  position         INT NOT NULL DEFAULT 0,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE supplier_delivery_returned_empties DROP CONSTRAINT IF EXISTS supplier_delivery_returned_empties_values;
ALTER TABLE supplier_delivery_returned_empties ADD CONSTRAINT supplier_delivery_returned_empties_values
  CHECK (cases > 0 AND deposit_per_case >= 0 AND BTRIM(size_name) <> '');
CREATE INDEX IF NOT EXISTS supplier_delivery_returned_empties_delivery_idx
  ON supplier_delivery_returned_empties (delivery_id);
ALTER TABLE supplier_delivery_returned_empties ENABLE ROW LEVEL SECURITY;

-- ── The container deposit of a BO item, where the paper cannot tell it ─────────
ALTER TABLE supplier_delivery_items ADD COLUMN IF NOT EXISTS return_deposit_per_case NUMERIC(10,2);
ALTER TABLE supplier_delivery_items DROP CONSTRAINT IF EXISTS supplier_delivery_items_return_deposit_nonneg;
ALTER TABLE supplier_delivery_items ADD CONSTRAINT supplier_delivery_items_return_deposit_nonneg
  CHECK (return_deposit_per_case IS NULL OR return_deposit_per_case >= 0);
