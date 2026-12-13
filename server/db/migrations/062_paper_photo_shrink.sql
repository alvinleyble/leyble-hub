-- 062 — Archived SIVs: a full-size paper photo is shrunk once its SIV is past 60 days.
--
-- Sixty days after the truck came (lib/sivArchive.js holds the rule), an SIV is
-- archived: it leaves Incoming Supplies' first screen and is reached through a filter,
-- and each of its photos kept on the server that is full size — its longer side more
-- than 1,600 px — is replaced by a JPEG copy whose longer side is 1,600 px
-- (lib/paperPhotoShrink.js, once a day and when the server starts). A photo already
-- 1,600 px or less is never touched. Nothing is deleted.
--
-- The photo keeps its row, its id, its page and its link: only its bytes, mime_type and
-- size_bytes change. `sha256` stays the hash of the photo as it was sent, so the same
-- photo sent again is still recognised as kept.
--
--   shrink_state         NULL     not looked at yet
--                        'shrunk' replaced by the smaller copy
--                        'small'  1,600 px or less on its longer side: left as it is
--                        'unreadable' could not be decoded: left as it is
--   shrink_day           the Manila day it was looked at (any of the three)
--   size_bytes_original  the size before it was shrunk ('shrunk' only)
--   shrink_note          why it could not be decoded ('unreadable' only); never bytes
--
-- Additive and correct standing alone (ADR 0014): four nullable columns; a server that
-- does not know them never reads or writes them, and every existing photo starts as
-- not looked at. Every statement is guarded so a re-run is a no-op (reference: 040).

ALTER TABLE paper_photos ADD COLUMN IF NOT EXISTS shrink_state TEXT;
ALTER TABLE paper_photos ADD COLUMN IF NOT EXISTS shrink_day DATE;
ALTER TABLE paper_photos ADD COLUMN IF NOT EXISTS size_bytes_original INT;
ALTER TABLE paper_photos ADD COLUMN IF NOT EXISTS shrink_note TEXT;

ALTER TABLE paper_photos DROP CONSTRAINT IF EXISTS paper_photos_shrink_state;
ALTER TABLE paper_photos ADD CONSTRAINT paper_photos_shrink_state
  CHECK (shrink_state IS NULL OR shrink_state IN ('shrunk', 'small', 'unreadable'));

-- The photos still to look at: the daily pass reads only these.
CREATE INDEX IF NOT EXISTS paper_photos_shrink_todo_idx
  ON paper_photos (id) WHERE shrink_state IS NULL;
