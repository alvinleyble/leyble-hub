-- 065 — A voided SIV or truckload can be deleted for good.
--
-- Voiding stays the everyday "delete": it takes the stock back and keeps the record.
-- Deleting for good (routes/incoming.js DELETE /sivs/:id, routes/truckloads.js
-- DELETE /truckloads/:id, both in lib/deleteForGood.js) then takes the voided record
-- itself away, with its lines, empties, photos and load manifest.
--
-- One foreign key stood in the way: the Inventory tab's stock history
-- (inventory_audit_logs, append-only) points at the SIV whose stock it moved, with no
-- ON DELETE rule, so the SIV could never go. The stock history is kept — every row,
-- with its own delta and its own words ("SIV 0123 confirmed", "SIV 0123 voided") — and
-- only its now-dangling pointer is cleared: ON DELETE SET NULL. Nothing else about any
-- stock-history row changes, and no row is removed.
--
-- Every other key that points at an SIV, a truckload or a photo already had its rule:
--   supplier_delivery_items / _empties / _returned_empties → the SIV   CASCADE
--   supplier_load_manifest_lines → the manifest                      CASCADE
--   paper_photo_bytes → the photo                                    CASCADE
--   paper_photos → the SIV / the truckload                           SET NULL (the route
--                                                                    deletes them first)
--   second_reader_calls → the photo                                  SET NULL (its cost
--                                                                    stays in the month)
--   supplier_deliveries / supplier_load_manifests /
--   supplier_truckload_keys → the truckload                          NO ACTION (the route
--                                                                    deletes them first)
--
-- Additive and correct standing alone (ADR 0014): an older server never deletes an SIV,
-- so the new rule never fires for it. Guarded so a re-run is a no-op (reference: 040).

ALTER TABLE inventory_audit_logs DROP CONSTRAINT IF EXISTS inventory_audit_logs_related_delivery_id_fkey;
ALTER TABLE inventory_audit_logs ADD CONSTRAINT inventory_audit_logs_related_delivery_id_fkey
  FOREIGN KEY (related_delivery_id) REFERENCES supplier_deliveries(id) ON DELETE SET NULL;
