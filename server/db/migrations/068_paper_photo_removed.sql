-- 068 — A paper photo is removed 14 days after it was added (ADR 0023).
--
-- The real papers are kept on site, so a photo of one is kept on the server for a while
-- only: shrunk 7 days after the day it was added, removed 14 days after it
-- (lib/photoDays.js holds the rule, lib/paperPhotoShrink.js the daily job). This is the
-- same for every photo — an SIV's, a load manifest's, and one whose paper is not entered
-- yet.
--
-- Removing a photo throws its bytes away for good (paper_photo_bytes, through
-- lib/paperPhotoStore.js) and keeps its row: that there was a photo of this page, the day
-- it was added (created_at) and the moment it was removed (removed_at). The SIV, its
-- lines and figures, the truckload, the load manifest's values and the second reader's
-- stored answers and costs all stay, and so does each answer's link to the photo row.
--
--   removed_at   NULL   the photo's bytes are kept
--                set    its bytes were removed then; nothing is kept but the row
--
-- Additive and correct standing alone (ADR 0014): one nullable column; a server that does
-- not know it never reads or writes it, and every existing photo starts as kept. Every
-- statement is guarded so a re-run is a no-op (reference: 040).

ALTER TABLE paper_photos ADD COLUMN IF NOT EXISTS removed_at TIMESTAMPTZ;

-- The photos still kept: the daily pass reads only these.
CREATE INDEX IF NOT EXISTS paper_photos_kept_idx
  ON paper_photos (created_at) WHERE removed_at IS NULL;
