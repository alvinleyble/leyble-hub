-- 073 — Deleting a voided SIV for good never touches the stock history.
--
-- Migration 065 let a voided SIV be deleted for good by turning the stock history's
-- pointer to it (inventory_audit_logs.related_delivery_id) into ON DELETE SET NULL. That
-- made the database UPDATE append-only rows: every "SIV … confirmed" / "SIV … voided"
-- movement lost its link to the SIV it came from, for good.
--
-- From here the SIV's header stays behind as a tombstone instead (lib/deleteForGood.js):
-- its lines, empties, what went back and its photos still go, it is taken out of its
-- truckload (so the truckload itself can still be deleted for good), and `deleted_at`
-- hides it from every screen. Every stock-history row keeps pointing at a row that
-- exists, so the pointer is back to the plain NO ACTION key migration 011 made, and the
-- database refuses any delete that would orphan one.
--
-- `deleted_at` is set only on a voided SIV (CHECK below): a live one is never deleted.
-- Every SIV still belongs to a truckload (054's NOT NULL) unless it is a tombstone: the
-- NOT NULL becomes a CHECK that says exactly that.
--
-- Already applied before 073: an SIV deleted for good under 065 has already lost its
-- links, and nothing here can bring them back (the rows' own words still name it).
--
-- Additive (ADR 0014): an older server reads no `deleted_at`; its own delete for good
-- would now be refused by the key, never orphan a row. Guarded so a re-run is a no-op
-- (reference: 040).

ALTER TABLE supplier_deliveries ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;
ALTER TABLE supplier_deliveries ADD COLUMN IF NOT EXISTS deleted_by INT REFERENCES users(id);

ALTER TABLE supplier_deliveries DROP CONSTRAINT IF EXISTS supplier_deliveries_deleted_is_voided;
ALTER TABLE supplier_deliveries ADD CONSTRAINT supplier_deliveries_deleted_is_voided
  CHECK (deleted_at IS NULL OR voided_at IS NOT NULL);

ALTER TABLE supplier_deliveries DROP CONSTRAINT IF EXISTS supplier_deliveries_truckload_unless_deleted;
ALTER TABLE supplier_deliveries ADD CONSTRAINT supplier_deliveries_truckload_unless_deleted
  CHECK (truckload_id IS NOT NULL OR deleted_at IS NOT NULL);
ALTER TABLE supplier_deliveries ALTER COLUMN truckload_id DROP NOT NULL;

ALTER TABLE inventory_audit_logs DROP CONSTRAINT IF EXISTS inventory_audit_logs_related_delivery_id_fkey;
ALTER TABLE inventory_audit_logs ADD CONSTRAINT inventory_audit_logs_related_delivery_id_fkey
  FOREIGN KEY (related_delivery_id) REFERENCES supplier_deliveries(id);
