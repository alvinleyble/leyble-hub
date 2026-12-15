-- 072 — How many photos a "To enter" set will have (lib/photoSets.js, ADR 0026).
--
-- The device that takes a set's photos sends them one at a time, and with no connection
-- it sends them all later. Until the last one is on the server, another device opening
-- the set would read it with a page missing.
--
--   paper_photo_sets.photo_count   NULL   not said (an older app): the set opens as before
--                                  n      the device says the set has n photos; until n
--                                         photos are in it, it is still arriving and no
--                                         other device opens it
--
-- While photos are still being taken the device says one more than it has, so a set is
-- never complete between two photos. It says the count again whenever it changes.
--
-- Additive and correct standing alone (ADR 0014): one nullable column and its CHECK. An
-- older server never reads it; an older app never sends it. Guarded so a re-run is a
-- no-op (reference: 040).

ALTER TABLE paper_photo_sets ADD COLUMN IF NOT EXISTS photo_count INT;
ALTER TABLE paper_photo_sets DROP CONSTRAINT IF EXISTS paper_photo_sets_photo_count;
ALTER TABLE paper_photo_sets ADD CONSTRAINT paper_photo_sets_photo_count
  CHECK (photo_count IS NULL OR (photo_count >= 0 AND photo_count <= 10000));
