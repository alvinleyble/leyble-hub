-- 053 — SIV entry: one Incoming entry per Coca-Cola sales invoice (SIV).
--
-- The Incoming screen used to record a supplier, a date and per line a product, a
-- quantity and a unit cost. An SIV carries more: the paper's own numbers (Delivery No,
-- Ord.No, Load No, the date printed, payment terms, the printed Total), per line the
-- supplier's article number, cases, unit price, cash discount, and what did not go into
-- stock (BO, Cancelled), plus an EMPTIES block. This migration gives the existing tables
-- room for all of it. Nothing is deleted or rewritten: every row already stored keeps
-- its values, stays readable and stays voidable — the new columns are NULL on it.
--
-- Additive and correct standing alone (ADR 0014): a server still running the old code
-- inserts rows the new columns and checks accept (NULLs, BO/Cancelled at their 0
-- defaults), and the one relaxed CHECK below only accepts more than it did.
--
-- Every statement is guarded so a re-run is a no-op (reference: 040).

-- ── The SIV header ─────────────────────────────────────────────────────────────

ALTER TABLE supplier_deliveries ADD COLUMN IF NOT EXISTS delivery_no        TEXT;
ALTER TABLE supplier_deliveries ADD COLUMN IF NOT EXISTS order_no           TEXT;
ALTER TABLE supplier_deliveries ADD COLUMN IF NOT EXISTS load_no            TEXT;
-- The date printed on the paper. `received_at` (existing) stays the day the truck came;
-- the two usually differ by a day, so both are kept.
ALTER TABLE supplier_deliveries ADD COLUMN IF NOT EXISTS invoice_date       DATE;
-- "7 day from billing day" → 7. Any positive whole number.
ALTER TABLE supplier_deliveries ADD COLUMN IF NOT EXISTS payment_terms_days INT;
-- The Total as printed, and the figures the server works out from the lines. The
-- worked-out ones are stored (not recomputed on read) so the list can show a match
-- state without loading every line.
ALTER TABLE supplier_deliveries ADD COLUMN IF NOT EXISTS printed_total        NUMERIC(12,2);
ALTER TABLE supplier_deliveries ADD COLUMN IF NOT EXISTS products_amount      NUMERIC(12,2);
ALTER TABLE supplier_deliveries ADD COLUMN IF NOT EXISTS discount_amount      NUMERIC(12,2);
ALTER TABLE supplier_deliveries ADD COLUMN IF NOT EXISTS containers_amount    NUMERIC(12,2);
ALTER TABLE supplier_deliveries ADD COLUMN IF NOT EXISTS total_plain          NUMERIC(12,2);
ALTER TABLE supplier_deliveries ADD COLUMN IF NOT EXISTS total_with_deduction NUMERIC(12,2);
-- Which rule the printed Total matched: 'plain' (Products − Discount + Containers) or
-- 'one_percent' (the plain result less 1% of (Products − Discount) / 1.12, printed on
-- papers since early December 2026). NULL = no match, or no printed Total typed.
ALTER TABLE supplier_deliveries ADD COLUMN IF NOT EXISTS total_rule VARCHAR(20);

ALTER TABLE supplier_deliveries DROP CONSTRAINT IF EXISTS supplier_deliveries_total_rule_check;
ALTER TABLE supplier_deliveries ADD CONSTRAINT supplier_deliveries_total_rule_check
  CHECK (total_rule IS NULL OR total_rule IN ('plain', 'one_percent'));

ALTER TABLE supplier_deliveries DROP CONSTRAINT IF EXISTS supplier_deliveries_payment_terms_check;
ALTER TABLE supplier_deliveries ADD CONSTRAINT supplier_deliveries_payment_terms_check
  CHECK (payment_terms_days IS NULL OR payment_terms_days > 0);

-- The comparison forms of the two paper numbers: trimmed, upper-cased, leading zeros
-- dropped ("00123" and "123" are the same SIV). GENERATED so they can never drift from
-- what was typed; the DO block keeps a re-run from failing on an existing column.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
     WHERE attrelid = 'supplier_deliveries'::regclass
       AND attname = 'delivery_no_key' AND NOT attisdropped
  ) THEN
    ALTER TABLE supplier_deliveries
      ADD COLUMN delivery_no_key TEXT GENERATED ALWAYS AS (
        CASE
          WHEN NULLIF(BTRIM(delivery_no), '') IS NULL THEN NULL
          ELSE COALESCE(NULLIF(LTRIM(UPPER(BTRIM(delivery_no)), '0'), ''), '0')
        END
      ) STORED;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_attribute
     WHERE attrelid = 'supplier_deliveries'::regclass
       AND attname = 'load_no_key' AND NOT attisdropped
  ) THEN
    ALTER TABLE supplier_deliveries
      ADD COLUMN load_no_key TEXT GENERATED ALWAYS AS (
        CASE
          WHEN NULLIF(BTRIM(load_no), '') IS NULL THEN NULL
          ELSE COALESCE(NULLIF(LTRIM(UPPER(BTRIM(load_no)), '0'), ''), '0')
        END
      ) STORED;
  END IF;
END $$;

-- The same Delivery No can never be two LIVE SIVs that both add stock — including two
-- tablets entering it blind, which only meet here when their outboxes drain. The
-- second to arrive is refused (409) and its outbox record goes to Needs attention, the
-- same path a duplicated receipt number takes (ADR 0017 #9). A voided SIV releases its
-- number, so a wrongly entered one can be voided and entered again.
CREATE UNIQUE INDEX IF NOT EXISTS supplier_deliveries_delivery_no_live_uniq
  ON supplier_deliveries (delivery_no_key)
  WHERE delivery_no_key IS NOT NULL AND voided_at IS NULL;

-- The Incoming list groups SIVs of one truck by Load No.
CREATE INDEX IF NOT EXISTS supplier_deliveries_load_no_key_idx
  ON supplier_deliveries (load_no_key)
  WHERE load_no_key IS NOT NULL;

-- ── The SIV lines ──────────────────────────────────────────────────────────────
--
-- `unit_cost` (existing, per case) holds the SIV's unit price per case; a 0.00 line is
-- free goods. `quantity_received` keeps meaning what went INTO stock, which is what
-- every stock reconciliation already reads: on an SIV line it is cases − BO − Cancelled,
-- and the CHECK below pins that so the two can never disagree.

ALTER TABLE supplier_delivery_items ADD COLUMN IF NOT EXISTS article_no        TEXT;
ALTER TABLE supplier_delivery_items ADD COLUMN IF NOT EXISTS description       TEXT;
ALTER TABLE supplier_delivery_items ADD COLUMN IF NOT EXISTS cases             INT;
ALTER TABLE supplier_delivery_items ADD COLUMN IF NOT EXISTS bo_cases          INT NOT NULL DEFAULT 0;
ALTER TABLE supplier_delivery_items ADD COLUMN IF NOT EXISTS cancelled_cases   INT NOT NULL DEFAULT 0;
ALTER TABLE supplier_delivery_items ADD COLUMN IF NOT EXISTS cancel_reason     VARCHAR(20);
-- Cash discount per case, stored as a positive amount; the paper prints it negative and
-- so does the screen.
ALTER TABLE supplier_delivery_items ADD COLUMN IF NOT EXISTS discount_per_case NUMERIC(10,2);

-- A line whose cases are all BO or Cancelled puts nothing into stock, so the old
-- `quantity_received > 0` becomes `>= 0`. Dropped by lookup: migration 009 declared it
-- inline, so its name is Postgres-generated (same approach as 038).
DO $$
DECLARE
  con_name TEXT;
BEGIN
  FOR con_name IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'supplier_delivery_items'::regclass
       AND contype = 'c'
       AND conname <> 'supplier_delivery_items_siv_cases'
       AND pg_get_constraintdef(oid) LIKE '%quantity_received > %'
  LOOP
    EXECUTE format('ALTER TABLE supplier_delivery_items DROP CONSTRAINT %I', con_name);
  END LOOP;
END $$;

ALTER TABLE supplier_delivery_items DROP CONSTRAINT IF EXISTS supplier_delivery_items_quantity_nonneg;
ALTER TABLE supplier_delivery_items ADD CONSTRAINT supplier_delivery_items_quantity_nonneg
  CHECK (quantity_received >= 0);

ALTER TABLE supplier_delivery_items DROP CONSTRAINT IF EXISTS supplier_delivery_items_siv_cases;
ALTER TABLE supplier_delivery_items ADD CONSTRAINT supplier_delivery_items_siv_cases
  CHECK (
    bo_cases >= 0 AND cancelled_cases >= 0
    AND (
      -- A line from before SIV entry: no case breakdown, nothing held back.
      (cases IS NULL AND bo_cases = 0 AND cancelled_cases = 0 AND quantity_received > 0)
      OR
      (cases > 0
       AND bo_cases + cancelled_cases <= cases
       AND quantity_received = cases - bo_cases - cancelled_cases)
    )
  );

ALTER TABLE supplier_delivery_items DROP CONSTRAINT IF EXISTS supplier_delivery_items_cancel_reason;
ALTER TABLE supplier_delivery_items ADD CONSTRAINT supplier_delivery_items_cancel_reason
  CHECK (
    (cancel_reason IS NULL OR cancel_reason IN ('wrong_item', 'wrong_booking', 'sotex', 'other'))
    AND (cancelled_cases = 0 OR cancel_reason IS NOT NULL)
  );

-- NOT VALID: the old form never refused a negative unit cost, and a stored row must
-- not be able to fail this migration. Every new or re-written line is checked.
ALTER TABLE supplier_delivery_items DROP CONSTRAINT IF EXISTS supplier_delivery_items_money_nonneg;
ALTER TABLE supplier_delivery_items ADD CONSTRAINT supplier_delivery_items_money_nonneg
  CHECK ((unit_cost IS NULL OR unit_cost >= 0) AND (discount_per_case IS NULL OR discount_per_case >= 0))
  NOT VALID;

-- ── The EMPTIES block ──────────────────────────────────────────────────────────
--
-- Saved as typed and nothing else: no stock, no balance. Empties are not tracked as
-- stock in this piece.
CREATE TABLE IF NOT EXISTS supplier_delivery_empties (
  id               SERIAL PRIMARY KEY,
  delivery_id      INT NOT NULL REFERENCES supplier_deliveries(id) ON DELETE CASCADE,
  code             TEXT,
  description      TEXT,
  delivered        INT,
  returned         INT,
  net              INT,
  deposit_per_case NUMERIC(10,2),
  amount           NUMERIC(12,2),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS supplier_delivery_empties_delivery_idx
  ON supplier_delivery_empties (delivery_id);
ALTER TABLE supplier_delivery_empties ENABLE ROW LEVEL SECURITY;

-- ── Article number → our product, remembered ───────────────────────────────────
--
-- Asked once, at the first confirmation that carries an unseen article number, then
-- applied on every device without asking. Mutable on purpose (it can be changed later);
-- each SIV line keeps its own product_id, so changing a match never rewrites history.
-- Keyed like delivery_no_key: trimmed, upper-cased, leading zeros dropped. A product
-- that is permanently deleted takes its matches with it (they are asked again); one
-- with stock history is only ever deactivated, never deleted.
CREATE TABLE IF NOT EXISTS supplier_article_matches (
  article_key TEXT PRIMARY KEY,
  article_no  TEXT NOT NULL,
  description TEXT,
  product_id  INT  NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  created_by  INT  REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by  INT  REFERENCES users(id),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE supplier_article_matches ENABLE ROW LEVEL SECURITY;

-- ── History ────────────────────────────────────────────────────────────────────
--
-- Stock movements of an SIV are already kept (inventory_audit_logs, `restock` and
-- `delivery_edit`). What was corrected on the paper side — a price, a BO count, a
-- Delivery No — goes to the change log as entity 'delivery'. Widening the CHECK only
-- ever accepts more, so an older server keeps working unchanged.
ALTER TABLE activity_logs DROP CONSTRAINT IF EXISTS activity_logs_entity_type_check;
ALTER TABLE activity_logs ADD CONSTRAINT activity_logs_entity_type_check
  CHECK (entity_type IN ('order', 'customer', 'product', 'personnel', 'ticket', 'station', 'delivery'));
