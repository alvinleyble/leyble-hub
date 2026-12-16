-- 063 — The device's own reading of a load manifest page, kept beside its photo.
--
-- A load manifest page in "Add papers by photo" is read twice, like an SIV page: on the
-- device, and by the server's second reader (whose reading is kept in
-- second_reader_calls, migration 059). The device sends its reading with the request for
-- the second one; it is kept here. The truckload's papers check — "All papers in", or
-- the article and the cases short — is worked out on every read from the two readings
-- of its manifest photos and its SIVs as they are then (lib/manifestCheck.js), and
-- never stored.
--
--   paper_photos.device_reading   the device's reading of a manifest page, in the same
--                                 shape as the second reader's; NULL for every SIV page
--                                 and for a manifest page an older app sent
--
-- Additive and correct standing alone (ADR 0014): one nullable column, nothing existing
-- changes, and an older app never sends it. Guarded so a re-run is a no-op (reference:
-- 040).

ALTER TABLE paper_photos ADD COLUMN IF NOT EXISTS device_reading JSONB;
