-- 075 — How many already-entered SIVs were taken out of a "To enter" set (lib/photoSets.js).
--
-- A set is read on the devices while it waits, before anyone opens it. A paper in it whose
-- Delivery No a live SIV already holds, read the same by both readers and equal in every
-- figure to that SIV, is taken out of the set without asking (dropEntered): its photos go,
-- and the SIV keeps its own. Every device's "To enter" card says how many went in one line.
--
--   paper_photo_sets.entered_removed   0   none taken out (every set before this)
--                                      n   n papers taken out as already entered
--
-- Additive and correct standing alone (ADR 0014): one column with a default. An older
-- server never writes it; an older app never reads it. Guarded so a re-run is a no-op
-- (reference: 040).

ALTER TABLE paper_photo_sets ADD COLUMN IF NOT EXISTS entered_removed INT NOT NULL DEFAULT 0;
ALTER TABLE paper_photo_sets DROP CONSTRAINT IF EXISTS paper_photo_sets_entered_removed;
ALTER TABLE paper_photo_sets ADD CONSTRAINT paper_photo_sets_entered_removed
  CHECK (entered_removed >= 0);
