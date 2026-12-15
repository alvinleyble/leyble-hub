-- 071 — Photos kept in Cloudflare R2, and "To enter": the photo sets waiting to be entered.
--
-- Where a photo's bytes are (ADR 0026, lib/paperPhotoStore.js):
--
--   paper_photos.store_key   NULL   the bytes are in paper_photo_bytes (the database),
--                                   as every photo was before this migration
--                            set    the bytes are in R2 under this object key, kept at
--                                   full size for years: the daily photo job never
--                                   shrinks or removes them
--
-- A server given the R2 settings moves the photos still in the database there, one at a
-- time (lib/paperPhotoMove.js); a server without them keeps the database store exactly
-- as before.
--
-- "To enter" (lib/photoSets.js): every go of photos taken by "+ New SIV" → Camera or
-- Gallery is one set on the server that every device lists, until one device has read,
-- reviewed and confirmed it (or it is thrown away).
--
--   paper_photo_sets        one row per set: who took it and when (taken_at, the
--                           device's time of its first photo), the device that has it
--                           open (holder_*), and when it was closed and how
--   paper_photo_set_pages   the set's photos, in the order they were taken
--
-- A photo of a set is not read yet when it arrives, so a photo may now be of kind
-- 'page' until the device that reads it says which paper it is.
--
-- Additive and correct standing alone (ADR 0014): one nullable column, one wider CHECK,
-- two new tables. An older server never writes store_key, an older app never calls the
-- set routes or uploads a 'page'. Every statement is guarded so a re-run is a no-op
-- (reference: 040).

ALTER TABLE paper_photos ADD COLUMN IF NOT EXISTS store_key TEXT;

ALTER TABLE paper_photos DROP CONSTRAINT IF EXISTS paper_photos_kind;
ALTER TABLE paper_photos ADD CONSTRAINT paper_photos_kind CHECK (kind IN ('siv', 'manifest', 'page'));

CREATE TABLE IF NOT EXISTS paper_photo_sets (
  id             SERIAL PRIMARY KEY,
  client_key     TEXT NOT NULL,
  taken_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_by     INT REFERENCES users(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  holder_device  TEXT,
  holder_by      INT REFERENCES users(id) ON DELETE SET NULL,
  held_at        TIMESTAMPTZ,
  closed_at      TIMESTAMPTZ,
  closed_how     TEXT,
  closed_by      INT REFERENCES users(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS paper_photo_sets_client_key_uniq ON paper_photo_sets (client_key);
CREATE INDEX IF NOT EXISTS paper_photo_sets_open_idx ON paper_photo_sets (taken_at) WHERE closed_at IS NULL;
ALTER TABLE paper_photo_sets DROP CONSTRAINT IF EXISTS paper_photo_sets_closed_how;
ALTER TABLE paper_photo_sets ADD CONSTRAINT paper_photo_sets_closed_how
  CHECK (closed_how IS NULL OR closed_how IN ('entered', 'thrown'));
ALTER TABLE paper_photo_sets ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS paper_photo_set_pages (
  set_id      INT NOT NULL REFERENCES paper_photo_sets(id) ON DELETE CASCADE,
  photo_id    INT NOT NULL REFERENCES paper_photos(id) ON DELETE CASCADE,
  page_order  INT NOT NULL DEFAULT 0,
  added_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (set_id, photo_id)
);
CREATE INDEX IF NOT EXISTS paper_photo_set_pages_photo_idx ON paper_photo_set_pages (photo_id);
ALTER TABLE paper_photo_set_pages ENABLE ROW LEVEL SECURITY;
