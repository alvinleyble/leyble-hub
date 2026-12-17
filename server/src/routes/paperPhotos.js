// /api/v1/incoming/photos — photos of the supplier's papers, and their second reading
// (migration 059). Mounted ahead of /api/v1/incoming so "photos" is never read as an id.
//
//   POST   /                 the photo's bytes as the body (Content-Type image/…),
//                            ?kind=siv|manifest|page&page_n=&page_of= → { id }. Kept once
//                            however often it is sent; over 10 MB is refused (413). The
//                            same photo sent again after it was removed is not kept
//                            again (410, code photo_removed). With &set_id=&set_order= it
//                            goes into that "To enter" set (lib/photoSets.js), as an
//                            unread 'page'; a set already closed is refused before the
//                            photo is kept (409, code set_closed).
//   POST   /:id/reading      the second reading of a kept SIV or load manifest page →
//                            { photo_id, reading } or { photo_id, reading: null,
//                            no_reading, error }. A photo already read is answered from
//                            what was kept, at no cost. The reading carries
//                            `concluded`: each value the reader settled from the rest
//                            of the page rather than copied, with its reason
//                            (lib/secondReader/index.js). An SIV page's reading also
//                            carries `returns`, the rows written by hand in its RETURNS
//                            box (absent from a reading kept before that box was read:
//                            not read, never nothing went back). A manifest page may carry
//                            { device_reading }, the device's own reading, kept with
//                            the photo for the papers check (migration 063). Both kinds
//                            count against the same monthly limit. A photo removed 14
//                            days after it was added (migration 068, ADR 0023) is never
//                            sent to the reader: it answers with the reading already
//                            kept, or no_reading 'removed'. A photo kept unread from a
//                            "To enter" set ('page') is read as the { kind, page_n,
//                            page_of } the body names (siv or manifest), and kept so.
//                            Asked again while it is being read (two devices reading a
//                            set ahead at once), it waits for that one reading: a page
//                            is never sent to the reader twice. With { ahead: true } (a
//                            device reading a set ahead, before anyone opened it) a page
//                            the reader already answered unusably is answered no_reading
//                            'unusable' from that call, and the reader is not paid again.
//                            The website (ADR 0027 piece 3) has no reader of its own,
//                            so it cannot tell which paper an unread page is. With
//                            { guess: true } from the website an unread page is read as
//                            the { kind } named and stays unread ('page'): a guess
//                            teaches the server nothing. With { rekind: true } from the
//                            website (a person said which paper it is) a photo no SIV or
//                            truckload holds becomes the { kind } named, and is read as
//                            that. A reading kept is answered only for the paper asked.
//   GET    /?delivery_id=    the photos kept with one SIV: ids, page numbers, added_at,
//                            and removed_at for a photo removed (no bytes behind it)
//   GET    /:id              one photo's bytes; 410 (code photo_removed, removed_at) for
//                            a removed one. ?size=thumb: a small copy (320 px on its
//                            longer side, made now, never kept) for lists
//   DELETE /:id              throw away a photo that belongs to no SIV (a set thrown
//                            away on the tablet) → { discarded }
//
// A photo is never part of any other answer, and never part of what a device downloads
// to work offline. Nothing here logs a photo, a reading or a key; a call with no reading
// logs one line of why (the reader API's status, type, message and request id).

const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');
const photos = require('../lib/paperPhotos');
const store = require('../lib/paperPhotoStore');
const secondReader = require('../lib/secondReader');
const spending = require('../lib/secondReader/spending');
const { knownArticles, knownEmptySizes } = require('../lib/secondReader/knownArticles');
const manifestCheck = require('../lib/manifestCheck');
const photoSets = require('../lib/photoSets');
const { isWebsiteRequest } = require('../lib/websiteClient');
const sharp = require('sharp');

const THUMB_SIDE = 320;

const router = express.Router();
router.use(requireAuth);

// The readings under way, by photo id: a second request for the same photo waits for the
// first one's answer (POST /:id/reading).
const reading = new Map();
function readOnce(id, fn) {
  if (reading.has(id)) return reading.get(id);
  const p = Promise.resolve().then(fn).finally(() => reading.delete(id));
  reading.set(id, p);
  return p;
}

const NO_READING_WORDS = {
  off: 'The second reader is off on this server.',
  limit: 'This month\'s limit for the second reader is reached.',
  key_refused: 'The second reader refused the key.',
  unreachable: 'The second reader could not be reached, or took too long.',
  unusable: 'The second reader\'s answer could not be used.',
  removed: 'This photo was removed 14 days after it was added, so it cannot be read.',
};

const PHOTO_REMOVED = 'This photo was removed 14 days after it was added. The paper itself is kept on site.';
const removedAnswer = (res, removedAt) => res.status(410).json({ code: 'photo_removed', error: PHOTO_REMOVED, removed_at: removedAt });

const idParam = (v) => (/^\d{1,9}$/.test(String(v)) ? Number(v) : null);

// Errors here are answered without the error object reaching the shared handler's log:
// a failed insert could otherwise carry a photo's bytes into it.
const fail = (res) => res.status(500).json({ error: 'That did not work. Try again.' });

const rawPhoto = express.raw({ type: () => true, limit: photos.MAX_PHOTO_BYTES });

router.post('/', (req, res, next) => rawPhoto(req, res, (err) => {
  if (err) {
    if (err.type === 'entity.too.large' || err.status === 413) {
      return res.status(413).json({ code: 'too_large', error: photos.TOO_LARGE });
    }
    return res.status(400).json({ error: 'The photo did not arrive whole. Try again.' });
  }
  return next();
}), async (req, res) => {
  const buffer = req.body;
  const mimeType = String(req.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  const kind = String(req.query.kind || '');
  if (!Buffer.isBuffer(buffer) || !buffer.length) return res.status(400).json({ error: 'No photo was sent.' });
  if (buffer.length > photos.MAX_PHOTO_BYTES) return res.status(413).json({ code: 'too_large', error: photos.TOO_LARGE });
  if (!mimeType.startsWith('image/')) return res.status(400).json({ error: 'Only a photo can be kept.' });
  if (!photos.KINDS.has(kind)) return res.status(400).json({ error: 'kind must be siv, manifest or page' });
  const setId = req.query.set_id == null ? null : idParam(req.query.set_id);
  if (req.query.set_id != null && !setId) return res.status(404).json({ error: 'Photo set not found', code: 'not_found' });
  try {
    if (setId) {
      const open = await photoSets.setForUpload(db, setId);
      if (open.refuse === 404) return res.status(404).json({ error: 'Photo set not found', code: 'not_found' });
      if (open.refuse) return res.status(409).json({ code: 'set_closed', error: 'These photos were already entered or thrown away.' });
    }
    const out = await photos.keepPhoto(db, {
      buffer, mimeType, kind, pageN: req.query.page_n, pageOf: req.query.page_of, userId: req.user.id,
    });
    if (out.removed) return res.status(410).json({ code: 'photo_removed', error: PHOTO_REMOVED, id: out.id });
    if (setId) await photoSets.addPage(db, setId, out.id, req.query.set_order);
    return res.status(out.created ? 201 : 200).json({ id: out.id });
  } catch {
    return fail(res);
  }
});

router.post('/:id/reading', async (req, res) => {
  const id = idParam(req.params.id);
  if (!id) return res.status(404).json({ error: 'Photo not found' });
  const noReading = (kind) => res.json({ photo_id: id, reading: null, no_reading: kind, error: NO_READING_WORDS[kind] });
  try {
    const { rows: [found] } = await db.query('SELECT id, kind, mime_type, removed_at FROM paper_photos WHERE id = $1', [id]);
    if (!found) return res.status(404).json({ error: 'Photo not found' });
    let photo = found;
    const website = isWebsiteRequest(req);
    const named = photos.READ_KINDS.has(req.body?.kind) ? req.body.kind : null;
    // The website's guess at an unread page (ADR 0027 piece 3: it has no reader to tell
    // the two papers apart): read as the paper named, and the photo stays unread.
    const guess = website && req.body?.guess === true && photo.kind === 'page' && named;
    // A page from a "To enter" set, read on a device (the one that opened it, or one
    // reading it ahead while it waits): now it is a paper.
    if (photo.kind === 'page' && named && !guess) {
      await photos.learnKind(db, id, { kind: named, pageN: req.body.page_n, pageOf: req.body.page_of });
      photo = { ...photo, kind: named };
    }
    // The website's person said which paper it is: only the website, only for a photo
    // nothing holds yet, and only to the other of the two papers.
    if (req.body?.rekind === true && website && named && photos.READ_KINDS.has(photo.kind) && photo.kind !== named) {
      if (await photos.changeKind(db, id, named)) photo = { ...photo, kind: named };
    }
    // The paper this request reads the photo as.
    const readAs = guess ? named : photo.kind;
    if (!photos.READ_KINDS.has(readAs)) return res.status(400).json({ error: 'Only an SIV or a load manifest page is read.' });

    // A load manifest page carries the device's own reading of it (migration 063): kept
    // first, whatever the second reader then answers, so the papers check has it even
    // when the second reader is off or at its limit.
    if (readAs === 'manifest') {
      const deviceReading = manifestCheck.deviceReadingToKeep(req.body?.device_reading);
      if (deviceReading) {
        await db.query('UPDATE paper_photos SET device_reading = $2 WHERE id = $1', [id, JSON.stringify(deviceReading)]);
      }
    }

    // The last reading kept of the paper asked for: one read as the other paper (the
    // website's guess, or before its person said which it is) is never answered as this one.
    const keptReading = async () => (await db.query(
      `SELECT reading FROM second_reader_calls WHERE photo_id = $1 AND outcome = 'read'
          AND (reading->>'kind' IS NULL OR reading->>'kind' = $2)
        ORDER BY id DESC LIMIT 1`, [id, readAs])).rows[0]?.reading || null;

    const readUnusable = async () => (await db.query(
      "SELECT 1 FROM second_reader_calls WHERE photo_id = $1 AND outcome = 'unusable' LIMIT 1", [id])).rows.length > 0;

    // A removed photo has nothing left to read: the reading kept from before it went, or
    // none. The reader is never asked.
    if (photo.removed_at) {
      const reading = await keptReading();
      return reading ? res.json({ photo_id: id, reading }) : noReading('removed');
    }

    const adapter = secondReader.currentAdapter();
    if (!adapter) return noReading('off');

    // One reading per photo, however many devices ask at once: the devices read a waiting
    // set ahead (client offline/readAhead.js), so two may ask for the same page together.
    // Asked again while it is being read, a request waits for that reading instead of
    // sending the page to the reader a second time.
    const got = await readOnce(readAs === photo.kind ? id : `${id}:${readAs}`, async () => {
      const kept = await keptReading();
      if (kept) return { reading: kept };
      // A device reading a set ahead, before anyone opened it: a page the reader was
      // already paid for and whose answer could not be used is answered with that, at no
      // cost. Every device reads ahead, so each would otherwise pay for the same failure.
      // The device that opens the set asks without `ahead`, and the reader is asked again.
      if (req.body?.ahead === true && await readUnusable()) return { no: secondReader.NO_READING.unusable };

      if (await spending.limitReached(db)) return { no: 'limit' };

      const bytes = await store.getBytes(db, id);
      if (!bytes) return { notFound: true };
      // The articles the store knows go with the instruction; without them the page is
      // still read, from the page alone.
      // On an SIV page, so do the remembered sizes of empties, for its handwritten RETURNS box.
      const known = await knownArticles(db).catch(() => []);
      const emptySizes = readAs === 'siv' ? await knownEmptySizes(db).catch(() => []) : [];
      const out = await secondReader.readPage(readAs, { bytes, mimeType: photo.mime_type },
        { adapter, knownArticles: known, emptySizes });
      const cost = spending.costUsd(out.usage, spending.pricesFor(adapter));
      const call = {
        photoId: id, reader: adapter.name || 'reader', model: out.model, outcome: out.ok ? 'read' : out.kind,
        usage: out.usage, cost, reading: out.ok ? out.reading : null, detail: out.ok ? null : out.detail || null,
        userId: req.user.id,
      };
      await spending.recordCall(db, call);
      if (!out.ok) {
        console.warn(spending.failureLine(call)); // why, for Render's log: never the photo, a reading or a key
        return { no: out.kind };
      }
      return { reading: out.reading };
    });
    if (got.notFound) return res.status(404).json({ error: 'Photo not found' });
    if (got.no) return noReading(got.no);
    return res.json({ photo_id: id, reading: got.reading });
  } catch {
    return fail(res);
  }
});

router.get('/', async (req, res) => {
  const deliveryId = idParam(req.query.delivery_id);
  if (!deliveryId) return res.status(400).json({ error: 'delivery_id is required' });
  try {
    return res.json(await photos.photosOfDelivery(db, deliveryId));
  } catch {
    return fail(res);
  }
});

router.get('/:id', async (req, res) => {
  const id = idParam(req.params.id);
  if (!id) return res.status(404).json({ error: 'Photo not found' });
  try {
    const { rows: [photo] } = await db.query('SELECT mime_type, removed_at FROM paper_photos WHERE id = $1', [id]);
    if (photo?.removed_at) return removedAnswer(res, photo.removed_at);
    const bytes = photo ? await store.getBytes(db, id) : null;
    if (!bytes) return res.status(404).json({ error: 'Photo not found' });
    res.set('Cache-Control', 'private, max-age=86400');
    if (req.query.size === 'thumb') {
      // Made now and never kept: a list of a few photos, not worth storing twice.
      const small = await sharp(bytes).rotate()
        .resize({ width: THUMB_SIDE, height: THUMB_SIDE, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 70 }).toBuffer().catch(() => null);
      if (small) {
        res.set('Content-Type', 'image/jpeg');
        return res.send(small);
      }
    }
    res.set('Content-Type', photo.mime_type);
    return res.send(bytes);
  } catch {
    return fail(res);
  }
});

router.delete('/:id', async (req, res) => {
  const id = idParam(req.params.id);
  if (!id) return res.status(404).json({ error: 'Photo not found' });
  try {
    return res.json({
      discarded: await photos.discardUnlinked(db, id, { lowerSetCount: req.query.set_count === 'lower' }),
    });
  } catch {
    return fail(res);
  }
});

module.exports = router;
module.exports.NO_READING_WORDS = NO_READING_WORDS;
module.exports.PHOTO_REMOVED = PHOTO_REMOVED;
