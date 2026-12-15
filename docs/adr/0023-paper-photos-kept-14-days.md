# Paper Photos: Shrunk After 7 Days, Removed After 14

**Status:** Settled (2026-12-14). Supersedes the photo part of [ADR 0022](0022-archived-sivs-and-shrunk-paper-photos.md); its 60-day archive stands. Replaced by [ADR 0026](0026-paper-photos-in-r2-and-to-enter.md) for every photo kept in R2: it holds only on a server with no R2 settings.  
**Origin:** The owner, 2026-12-14: "honestly, the photos can be shrunk after 7 days, deleted after 14 days. we keep the papers real papers on site anyway." Asked whether a photo whose paper is not entered yet is an exception: "put the same days limit on a photo whose paper isnt entered yet, 14 days."  
**Code:** the rule in [`server/src/lib/photoDays.js`](../../server/src/lib/photoDays.js) ⇄ [`client/src/utils/photoDays.js`](../../client/src/utils/photoDays.js) (kept in step, [`server/test/paper-photo-days.test.js`](../../server/test/paper-photo-days.test.js) runs both), the daily job in [`server/src/lib/paperPhotoShrink.js`](../../server/src/lib/paperPhotoShrink.js), migration [`068_paper_photo_removed.sql`](../../server/db/migrations/068_paper_photo_removed.sql), the device's own copies in [`client/src/offline/photoExpiry.js`](../../client/src/offline/photoExpiry.js)  
**See also:** [CONTEXT.md, "Archived"](../../CONTEXT.md)

## Context

Since migration 059 every SIV page and load manifest page photographed in the app is kept
on the server, at the size the camera took it — about 0.8 MB a photo. ADR 0022 shrank a
photo only once its SIV was archived, 60 days after the truck came, and never removed one.
The papers themselves are kept on site, so the photo is only needed while the paper is
being entered and checked.

## Decision

- **The day that counts is the day the photo was added** — on the server
  `paper_photos.created_at`, on the device the moment it was taken or picked — in Manila
  time. Never the truck's day or the paper's printed date.
- **Shrunk after 7 days:** on the photo's day plus 7 it is not yet shrunk; from the next
  Manila day on, a photo whose longer side is more than 1,600 px is replaced on the server
  by a 1,600 px JPEG (ADR 0022's shrink, unchanged otherwise). The device keeps its own
  copy at the size taken until it is removed.
- **Removed after 14 days:** on the photo's day plus 14 it is still there; from the next
  Manila day on, its bytes are deleted for good. This holds for **every** photo: an SIV's,
  a load manifest's, and one whose paper is not entered yet.
- **Only the picture goes.** The SIV, its lines and figures, the truckload, the load
  manifest's values and the second reader's stored answers and costs all stay. The photo's
  row stays too, with `removed_at`, so the app says "Photo removed 14 days after it was
  added (Dec 29, 2026)" where the picture was, never a broken image. A removed photo is
  never sent to the second reader again; a reading kept from before is still answered.
- **A paper not entered yet goes with its photos.** On the device, a waiting paper is taken
  out of its set whole on the day after its oldest photo's fourteenth day, its photo files
  deleted and the server's copies thrown away as for a set thrown away; Incoming Supplies
  says in one line how many photos went ("3 photos not entered within 14 days were
  removed."). Until then its card says "Photo kept until Dec 28". No notification and no
  reminder is raised.
- The daily job removes first, then shrinks, one photo per transaction, as ADR 0022's did.
  `PAPER_PHOTO_SHRINK=off` turns the whole job off, shrinking and removing both.

The 60-day archive — an SIV leaving Incoming Supplies' first screen — does not change. It
no longer decides anything about photos.

## Considered

- **Counting from the truck's day.** Rejected: a paper entered late — an old SIV found in a
  drawer — would lose its photo the day it was added.
- **Keeping a photo until its paper is entered.** Rejected by the owner: one limit for every
  photo.
- **Keeping photos 60 days and never deleting them** (ADR 0022, what this replaces). The
  database grows by about 0.8 MB a photo, for pictures of papers the store keeps anyway.

## Consequences

- **On the first run after this reaches a server, every photo already older than 14 days is
  removed, and every photo older than 7 days is shrunk.** A device does the same with its
  own copies the first time Incoming Supplies opens.
- The same photo sent again after it was removed is not kept again (`410 photo_removed`).
- `second_reader_calls.photo_id` keeps pointing at the photo row: the row is not deleted,
  so the answer and its cost stay linked to the page they came from.
- Removing writes no activity-log line per photo; the server log gets one summary line per
  run that removed anything, as the shrink already did.
