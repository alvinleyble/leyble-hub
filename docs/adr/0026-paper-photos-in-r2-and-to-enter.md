# Paper Photos in R2, Kept for Years; Photos Taken Wait in "To enter"

**Status:** Settled (2026-12-16). Replaces [ADR 0023](0023-paper-photos-kept-14-days.md) for every photo kept in R2; ADR 0023 still holds for a server with no R2 settings.  
**Origin:** The owner, 2026-12-16 (piece 3 of the set): the SIV photos kept in Cloudflare R2 for years, and the photos taken by "+ New SIV" waiting in one list every device sees, to be read and entered on any of them.  
**Code:** the store [`server/src/lib/paperPhotoStore.js`](../../server/src/lib/paperPhotoStore.js), the move of the database's photos [`server/src/lib/paperPhotoMove.js`](../../server/src/lib/paperPhotoMove.js), the sets [`server/src/lib/photoSets.js`](../../server/src/lib/photoSets.js) and [`server/src/routes/photoSets.js`](../../server/src/routes/photoSets.js), migrations [`071_photo_sets_and_r2.sql`](../../server/db/migrations/071_photo_sets_and_r2.sql) and [`072_photo_set_count.sql`](../../server/db/migrations/072_photo_set_count.sql), the device's half [`client/src/offline/photoSets.js`](../../client/src/offline/photoSets.js), the screens [`PhotoTakeScreen.jsx`](../../client/src/pages/incoming/photo/PhotoTakeScreen.jsx) and [`ToEnterPage.jsx`](../../client/src/pages/incoming/ToEnterPage.jsx); tests [`server/test/paper-photo-r2-and-sets.test.js`](../../server/test/paper-photo-r2-and-sets.test.js), [`client/test/photo-sets.test.mjs`](../../client/test/photo-sets.test.mjs)  
**See also:** [CONTEXT.md, "To enter"](../../CONTEXT.md), [API.md, Paper photos](../architecture/API.md#paper-photos--paperphotosjs-photosetsjs)

## Context

Since migration 059 a paper photo is kept in the database, and ADR 0023 shrinks it after 7
days and removes it after 14, because the database is small and costly per gigabyte. R2 is
cheap per gigabyte and costs nothing to read from, so the photos can be kept as proof for
years. Separately, the photos of a set were read on the device that took them and could be
entered only there: whoever took them had to be the one to enter them.

## Decision

1. **The store is chosen by the server's settings, once, at start.** With all four of
   `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` and `R2_BUCKET`, photos go to
   R2; with none, to the database as before. Some but not all is an error that stops the
   server, naming only the missing settings, never a value. The bucket stays private: no
   presigned links, no public bucket, no `r2.dev`, no custom domain. Every photo goes through
   the server, which checks the sign-in.
2. **An object's key is `paper-photos/<sha256 of the photo>`**: never guessable, and the same
   photo sent twice is one object. `paper_photos.store_key` names it; `NULL` means the bytes
   are in `paper_photo_bytes`. A photo is written to R2 first and its row second, so a row
   never points at nothing; it is deleted from R2 first and its row marked second, so a
   failed delete leaves the row to try again.
3. **A photo in R2 is kept at full size for years.** The daily job of ADR 0023 never touches
   a row with a `store_key`, and does not start at all on a server set up for R2. The device
   learns this from `kept_for_years` on `GET /incoming/photo-sets` and stops removing its
   own waiting photos after 14 days too. Without R2 settings nothing changes.
4. **The photos already in the database move to R2 by themselves**, one at a time, in the
   background (30 s after start, then every 6 hours until a pass leaves none): each is
   written, read back, compared by size and SHA-256, and only then are its database bytes
   deleted, in one transaction holding the row. Stopped at any point, the next pass picks up
   where it was. A photo already shrunk moves as it is; a removed photo has nothing to move.
5. **"+ New SIV" → Camera or Gallery only takes the photos.** Each go is one set on the
   server (`paper_photo_sets`, its pages in `paper_photo_set_pages`), each photo sent as soon
   as it is taken or chosen, as kind `page` (unread). Offline the device keeps them and sends
   them when the line is back; the set shows as not sent until then. "+ New SIV" → Type, and
   "Add papers by photo" inside a truckload, are unchanged.
6. **"To enter" lists every open set**, grouped by the Manila day the photos were taken, the
   newest day first. Opening one downloads its photos to that device and runs the reading and
   review exactly as before; Confirm enters the clean SIVs and closes the set (its photos not
   kept with an SIV are thrown away); throwing a set away removes its photos. The sets left
   unfinished on a device by an older build become sets in "To enter", held by that device.
   The website opens a set too, without downloading it or reading it itself
   ([ADR 0027](0027-website-as-a-back-office-client.md), piece 3): it holds the set the same
   way and fills each form from the server's reading alone.
7. **One device holds a set at a time.** Opening a set marks it held by that device. Another
   device sees "Open on <name>'s device" and can only Take over, after a question; then the
   first device's Confirm is refused before anything is entered, its copy is dropped, and it
   is told who took over. A set closed elsewhere is likewise never entered again. A holder
   that is offline at Confirm still enters what it holds, and the server's existing refusal of
   a second live SIV with the same Delivery No. stops that being entered twice.
8. **A set opens on another device only once all its photos are on the server** (migration
   072, added 2026-12-16 after the on-device check saw a set sent after an offline spell
   listed as "1 photo" for 15 s before its second photo arrived). The device that takes the
   photos tells the server how many the set has (`photo_count`) before any of them goes up,
   and again whenever that changes: the photos not gone, plus one while the photo screen is
   still adding to it, so a set is never complete between two photos. Until that many are in
   it, every other device lists the set as "Still arriving" with Open off. The device that
   took them opens it as before, since its unsent photos come from its own files. A set with
   no count (an older app) opens as before. An app closed mid-photo has its set marked done
   on its next start, so the count it said does not hold the set back for ever; a set that
   never completes (its device lost) can still be thrown away.
9. **A set is read while it waits** (added 2026-12-17, captain: the photos should be read
   while they wait, not when someone taps Open). Opening a set used to download each photo,
   read each page on the tablet and then wait for the second reading of each SIV page, one
   after another; the second reading is the long part. Now every device that has the
   tablet's reader and a connection reads each complete, unheld open set ahead
   (`offline/readAhead.js`, from the drain loop and while "To enter" is open): the photos
   downloaded, the pages read, the second readings asked for, all kept in a copy of its own
   (`v25.readahead.<set>`, `offline/readAheadStore.js`) that holds nobody's place. The card
   then says "Read — ready to check", and Open makes that copy the session, so the review is
   there at once. Nothing else changes: Open still holds the set; a set still arriving, held
   by a device or seen offline is not read ahead and reads on open as before; a set past the
   monthly limit reads as far as it can and finishes on open. Two devices reading one set
   ahead ask for the same page's second reading: the server reads a page once (it answers
   from the reading kept, and a second ask while the first is still being read waits for
   it), so it is never paid for twice. A page the reader answered but whose answer could
   not be used is not paid for again by the next device reading ahead either: a request
   from a set read ahead says so (`ahead`), and is answered from that call. The device that
   opens the set asks the reader itself, as before. A page whose photo has left its set on
   the server (404) is never sent again from a device's copy.
   **A paper already entered, with nothing in doubt, leaves the set without asking.** Once
   a set is read, an SIV page marked "Already entered" whose Delivery No. both readers read
   the same, with no other mark, nothing unread, nothing the readers read differently and no
   number put right, is sent to `POST /incoming/photo-sets/:id/drop-entered`. The server
   checks it again — a live SIV holds that Delivery No., the second reader read it on every
   photo, and every figure on the paper is the entered SIV's (`lib/enteredDuplicate.js`) —
   and only then takes its photos out of the set and counts it (`entered_removed`,
   migration 075). The card and the review say "1 SIV already entered was removed."; a set
   left with nothing is closed as thrown away and leaves "To enter". The entered SIV keeps
   its own photos. Anything short of that stays in the review exactly as before.
   **Nothing is taken out of a set until its photos are all in.** The server refuses
   (`409 arriving`) while fewer photos are in the set than its count says, and for a set
   whose count was never said (an older app): emptied early, the set would close and the
   photo still to come would be refused. A device does not ask while it still has a photo
   of the set to send, and it does not ask again about a paper the server looked at and
   kept. The check costs the same number of queries however many papers are asked about.
   The server lowers the set's photo count by the photos taken out, and the device holding
   the set stops counting them too, so the two never disagree. A photo the website's
   review removes (`DELETE /incoming/photos/:id?set_count=lower`) lowers the count of every
   open set it was in, in the same transaction, so a set never reads as still arriving for
   want of it (fixed 2026-12-17: the website used to lower it in a second call whose
   failure was dropped); a photo already gone lowers nothing. A tablet's own removal sends
   no `set_count` and leaves the count alone: the tablet taking the set says its count
   itself, and a second lowering would let the set read as complete while still being
   photographed.

## Consequences

- R2 is in the server's settings only. A test never needs a key or the network: the store
  takes a stand-in S3 client.
- A photo uploaded but never linked (a set whose close did not reach the server) stays
  unlinked; nothing lists it, and it is removed with the set when the set is thrown away.
- Copying photos between the staging and production buckets is not part of this.
