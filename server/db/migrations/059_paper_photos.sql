-- 059 — Photos of the supplier's papers, kept on the server, and what the second reader
-- read from them.
--
-- "Add papers by photo" reads each page on the tablet. A page that is an SIV or a load
-- manifest is also sent here, kept, and (an SIV page only) passed to the server's second
-- reader. At Confirm the SIV links its own pages and its truckload's load manifest pages.
--
--   paper_photos          one row per distinct photo (by its SHA-256): what it is and
--                         which SIV (delivery_id) or truckload (truckload_id, a load
--                         manifest page) it belongs to; NULL until Confirm
--   paper_photo_bytes     the photo itself, one row per photo. Read and written only by
--                         server/src/lib/paperPhotoStore.js, so the bytes can move to
--                         file storage later without touching anything else
--   second_reader_calls   one row per call to the second reader: which reader and model,
--                         the outcome, the tokens it used and what that cost. The spending
--                         guard sums it per month. A call that read the page keeps the
--                         reading, so asking again for the same photo costs nothing
--
-- Nothing here is in any list or in what a device downloads to work offline: a photo is
-- fetched one at a time, by id.
--
-- Additive and correct standing alone (ADR 0014): three new tables, nothing existing
-- changes, and an older app never calls the routes that use them. Every statement is
-- guarded so a re-run is a no-op (reference: 040).

CREATE TABLE IF NOT EXISTS paper_photos (
  id            SERIAL PRIMARY KEY,
  sha256        TEXT NOT NULL,
  mime_type     TEXT NOT NULL,
  size_bytes    INT NOT NULL,
  kind          TEXT NOT NULL,
  page_n        INT,
  page_of       INT,
  delivery_id   INT REFERENCES supplier_deliveries(id) ON DELETE SET NULL,
  truckload_id  INT REFERENCES supplier_truckloads(id) ON DELETE SET NULL,
  linked_at     TIMESTAMPTZ,
  created_by    INT REFERENCES users(id),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE paper_photos DROP CONSTRAINT IF EXISTS paper_photos_kind;
ALTER TABLE paper_photos ADD CONSTRAINT paper_photos_kind CHECK (kind IN ('siv', 'manifest'));
ALTER TABLE paper_photos DROP CONSTRAINT IF EXISTS paper_photos_size;
ALTER TABLE paper_photos ADD CONSTRAINT paper_photos_size CHECK (size_bytes > 0);
CREATE UNIQUE INDEX IF NOT EXISTS paper_photos_sha256_uniq ON paper_photos (sha256);
CREATE INDEX IF NOT EXISTS paper_photos_delivery_idx ON paper_photos (delivery_id) WHERE delivery_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS paper_photos_truckload_idx ON paper_photos (truckload_id) WHERE truckload_id IS NOT NULL;
ALTER TABLE paper_photos ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS paper_photo_bytes (
  photo_id  INT PRIMARY KEY REFERENCES paper_photos(id) ON DELETE CASCADE,
  bytes     BYTEA NOT NULL
);
ALTER TABLE paper_photo_bytes ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS second_reader_calls (
  id             SERIAL PRIMARY KEY,
  photo_id       INT REFERENCES paper_photos(id) ON DELETE SET NULL,
  reader         TEXT NOT NULL,
  model          TEXT,
  outcome        TEXT NOT NULL,
  input_tokens   INT NOT NULL DEFAULT 0,
  output_tokens  INT NOT NULL DEFAULT 0,
  cost_usd       NUMERIC(12,6) NOT NULL DEFAULT 0,
  reading        JSONB,
  created_by     INT REFERENCES users(id),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE second_reader_calls DROP CONSTRAINT IF EXISTS second_reader_calls_outcome;
ALTER TABLE second_reader_calls ADD CONSTRAINT second_reader_calls_outcome
  CHECK (outcome IN ('read', 'key_refused', 'unreachable', 'unusable'));
CREATE INDEX IF NOT EXISTS second_reader_calls_created_idx ON second_reader_calls (created_at);
CREATE INDEX IF NOT EXISTS second_reader_calls_photo_idx ON second_reader_calls (photo_id) WHERE outcome = 'read';
ALTER TABLE second_reader_calls ENABLE ROW LEVEL SECURITY;
