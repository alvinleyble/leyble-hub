# Archived SIVs: Off the First Screen After 60 Days, Their Full-Size Photos Shrunk

**Status:** Settled (2026-12-13). Its photo part is superseded by [ADR 0023](0023-paper-photos-kept-14-days.md) (2026-12-14): a photo is shrunk 7 days and removed 14 days after the day it was added, whatever its SIV's day. The 60-day archive stands.  
**Origin:** Owner's answer B to "What do 'archive' and 'compression after 60 days' do?", 2026-12-13  
**Code:** the rule in [`server/src/lib/sivArchive.js`](../../server/src/lib/sivArchive.js) ⇄ [`client/src/utils/sivArchive.js`](../../client/src/utils/sivArchive.js) (kept in step, [`server/test/siv-archive.test.js`](../../server/test/siv-archive.test.js) runs both), the shrink in [`server/src/lib/paperPhotoShrink.js`](../../server/src/lib/paperPhotoShrink.js), migration [`062_paper_photo_shrink.sql`](../../server/db/migrations/062_paper_photo_shrink.sql), the filter in [`IncomingPage.jsx`](../../client/src/pages/incoming/IncomingPage.jsx)  
**See also:** [CONTEXT.md, "Archived"](../../CONTEXT.md)

## Context

Since migration 059 every SIV page and load manifest page photographed in the app is
kept on the server, at the size the camera took it. Incoming Supplies' first screen lists
every SIV ever entered.

## Decision

Sixty days after the truck came, an SIV is **archived**:

- It leaves Incoming Supplies' first screen and is listed through a filter there
  ("SIVs: Archived"), newest truck first, opening as any SIV does. Everything else — the
  AR check, the "no papers yet" line, Returns, stock, price history — still counts it.
- Each of its photos whose longer side is more than 1,600 px is replaced on the server by
  a JPEG copy 1,600 px on its longer side. A photo of 1,600 px or less is never touched.
  This cannot be undone: the original is not kept.

The day that counts is its truckload's day, whatever set it (so it follows the AR when the
AR moves the day); an SIV in no truckload counts from its printed date; one with neither
is never archived. The 60 days are counted in Manila time: archived from the 61st day.

## Considered

- **A.** The shrink alone, nothing leaves the first screen. Not chosen.
- **C.** Every photo shrunk, small ones too. Not chosen: a chat-size photo (about 1,080 px
  wide) is already as small as it can be and stay readable.

## Consequences

- Nothing is deleted. A shrunk photo keeps its row, id, page and link, and its `sha256`
  stays the hash of the photo as sent, so the same photo sent again is still recognised.
- The server list (`GET /incoming/sivs`) still sends every SIV, each with the day it counts
  from (`archive_day`); the device decides. An older app keeps listing them all; the new
  app against an older server, which sends no such day, archives nothing.
- The image library is `sharp` (prebuilt for Linux x64, no build step on the servers).
