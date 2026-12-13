// The smaller copy of an archived SIV's photos (migration 062).
//
// Once an SIV is archived — sixty days after the truck came, lib/sivArchive.js — each of
// its photos kept on the server that is full size (its longer side more than 1,600 px)
// is replaced by a JPEG whose longer side is 1,600 px, sharp enough that the small
// printed text (article numbers, quantities) stays readable. A photo of 1,600 px or less
// is never touched. A load manifest's photos follow their truckload's day the same way.
//
// The photo keeps its row, id, page and link: only its bytes, mime_type and size_bytes
// change, and it is marked with the day (shrink_state, shrink_day) so it is never looked
// at twice. A photo that cannot be decoded is left exactly as it is and marked
// 'unreadable'. Nothing is deleted, and nothing here reads a paper.
//
// Safe to stop and to run twice at once: each photo is one transaction that locks its row
// (FOR UPDATE SKIP LOCKED) and writes the new bytes and the row together, so a restart
// midway leaves every photo whole-original or whole-copy, and a second server instance
// passes over a photo the first is working on. One photo is in memory at a time (the
// staging server has 512 MB), and the image library keeps no cache.
//
// Runs by itself on the server: a minute after it starts, then once a day
// (startPhotoShrink, from src/index.js).

const sharp = require('sharp');
const store = require('./paperPhotoStore');
const { archiveDayOf, isArchived, manilaDay } = require('./sivArchive');

sharp.cache(false);
sharp.concurrency(1);

const LONG_SIDE = 1600;
const JPEG_QUALITY = 82;
const BATCH = 10;
const BATCH_PAUSE_MS = 500;
const DAY_MS = 24 * 60 * 60 * 1000;

// A photo cut short is undecodable here: shrinking it would bake the missing part in.
const DECODE = { failOn: 'truncated' };

/**
 * The smaller copy of one photo, or word that it is small enough already. Pure apart
 * from the image library; throws when the photo cannot be decoded.
 * @returns {Promise<{state:'small', width, height} | {state:'shrunk', bytes:Buffer, width, height}>}
 */
async function shrinkImage(buffer) {
  const meta = await sharp(buffer, DECODE).metadata();
  if (!meta.width || !meta.height) throw new Error('no picture size');
  if (Math.max(meta.width, meta.height) <= LONG_SIDE) return { state: 'small', width: meta.width, height: meta.height };
  const { data, info } = await sharp(buffer, DECODE)
    .rotate() // upright by its camera's orientation: the copy carries no orientation tag
    .resize({ width: LONG_SIDE, height: LONG_SIDE, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: JPEG_QUALITY, mozjpeg: true })
    .toBuffer({ resolveWithObject: true });
  if (info.format !== 'jpeg' || Math.max(info.width, info.height) !== LONG_SIDE || !data.length) {
    throw new Error('the copy came out wrong');
  }
  return { state: 'shrunk', bytes: data, width: info.width, height: info.height };
}

// The facts the day that counts is worked out from, for a photo row `p`: an SIV page
// counts from its SIV's truckload (or the SIV's printed date when it is in none), a load
// manifest page from its truckload.
const FACTS = `
       CASE WHEN p.delivery_id IS NOT NULL THEN dt.received_at ELSE mt.received_at END AS truckload_received_at,
       CASE WHEN p.delivery_id IS NOT NULL THEN d.invoice_date::text END AS printed_date
  FROM paper_photos p
  LEFT JOIN supplier_deliveries d ON d.id = p.delivery_id
  LEFT JOIN supplier_truckloads dt ON dt.id = d.truckload_id
  LEFT JOIN supplier_truckloads mt ON mt.id = p.truckload_id`;

const dayOfFacts = (r) => archiveDayOf({ truckloadReceivedAt: r.truckload_received_at, printedDate: r.printed_date });

/** The photos still to look at whose paper is archived at `now`, oldest first: ids only. */
async function photosToShrink(runner, { now = new Date() } = {}) {
  const { rows } = await runner.query(
    `SELECT p.id, ${FACTS}
      WHERE p.shrink_state IS NULL AND (p.delivery_id IS NOT NULL OR p.truckload_id IS NOT NULL)
      ORDER BY p.id`
  );
  return rows.filter((r) => isArchived(dayOfFacts(r), now)).map((r) => r.id);
}

const note = (err) => String(err?.message || err || 'could not be decoded').replace(/\s+/g, ' ').slice(0, 200);

/**
 * Look at one photo: shrink it, or mark it small or unreadable. One transaction.
 * `hooks.afterBytes` runs between writing the new bytes and marking the row (tests use
 * it to stop midway).
 * @returns {Promise<{id, outcome:'shrunk'|'small'|'unreadable'|'skipped', before?, after?}>}
 */
async function shrinkPhoto(pool, photoId, { now = new Date(), image = shrinkImage, hooks = {} } = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [p] } = await client.query(
      `SELECT p.id, p.size_bytes, ${FACTS}
        WHERE p.id = $1 AND p.shrink_state IS NULL
          FOR UPDATE OF p SKIP LOCKED`,
      [photoId]
    );
    // Gone, already looked at, being looked at by another instance, or no longer
    // archived (the AR moved its truck's day since the list was read).
    if (!p || !isArchived(dayOfFacts(p), now)) {
      await client.query('ROLLBACK');
      return { id: photoId, outcome: 'skipped' };
    }
    const day = manilaDay(now);
    const mark = (state, extra = '', params = []) => client.query(
      `UPDATE paper_photos SET shrink_state = $2, shrink_day = $3${extra} WHERE id = $1`,
      [photoId, state, day, ...params]
    );

    const bytes = await store.getBytes(client, photoId);
    let out;
    try {
      if (!bytes) throw new Error('no bytes kept');
      out = await image(bytes);
    } catch (err) {
      await mark('unreadable', ', shrink_note = $4', [note(err)]);
      await client.query('COMMIT');
      console.error(`Paper photos: photo ${photoId} could not be decoded and was left as it is`);
      return { id: photoId, outcome: 'unreadable' };
    }
    if (out.state === 'small') {
      await mark('small');
      await client.query('COMMIT');
      return { id: photoId, outcome: 'small' };
    }
    if (!(await store.replaceBytes(client, photoId, out.bytes))) throw new Error('the photo\'s bytes went missing');
    if (hooks.afterBytes) await hooks.afterBytes(photoId);
    await mark('shrunk', `, mime_type = 'image/jpeg', size_bytes_original = size_bytes, size_bytes = $4`, [out.bytes.length]);
    await client.query('COMMIT');
    return { id: photoId, outcome: 'shrunk', before: p.size_bytes, after: out.bytes.length };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/**
 * One pass: every photo of an archived paper not looked at yet, one at a time, in
 * batches with a short pause between them. A photo that fails for any reason other than
 * its own decoding stays as it was and is tried again on the next pass.
 * @returns {Promise<{ shrunk, small, unreadable, skipped, failed, savedBytes, ids: object }>}
 */
async function runShrink(pool, { now = new Date(), image, hooks, pauseMs = BATCH_PAUSE_MS, batch = BATCH } = {}) {
  const tally = { shrunk: 0, small: 0, unreadable: 0, skipped: 0, failed: 0, savedBytes: 0, ids: { shrunk: [] } };
  const ids = await photosToShrink(pool, { now });
  for (let i = 0; i < ids.length; i += batch) {
    if (i > 0 && pauseMs) await pause(pauseMs);
    for (const id of ids.slice(i, i + batch)) {
      try {
        const r = await shrinkPhoto(pool, id, { now, image, hooks });
        tally[r.outcome] += 1;
        if (r.outcome === 'shrunk') {
          tally.savedBytes += r.before - r.after;
          tally.ids.shrunk.push(id);
        }
      } catch (err) {
        tally.failed += 1;
        console.error(`Paper photos: photo ${id} was not shrunk this time (${err?.code || err?.name || 'error'})`);
      }
    }
  }
  return tally;
}

/** Shrink on start (after `firstDelayMs`) and then once a day. Returns a stop function. */
function startPhotoShrink(pool, { everyMs = DAY_MS, firstDelayMs = 60_000, env = process.env } = {}) {
  if (String(env.PAPER_PHOTO_SHRINK || '').toLowerCase() === 'off') return () => {};
  let busy = false;
  const run = async () => {
    if (busy) return;
    busy = true;
    try {
      const t = await runShrink(pool);
      if (t.shrunk || t.unreadable || t.failed) {
        console.log(`Paper photos: ${t.shrunk} shrunk (${Math.round(t.savedBytes / 1024)} KB saved), `
          + `${t.small} already small, ${t.unreadable} could not be decoded, ${t.failed} to try again`);
      }
    } catch (err) {
      console.error(`Paper photos: the daily shrink did not run (${err?.code || err?.name || 'error'})`);
    } finally {
      busy = false;
    }
  };
  const first = setTimeout(run, firstDelayMs);
  first.unref?.();
  const timer = setInterval(run, everyMs);
  timer.unref?.();
  return () => { clearTimeout(first); clearInterval(timer); };
}

module.exports = { LONG_SIDE, JPEG_QUALITY, shrinkImage, photosToShrink, shrinkPhoto, runShrink, startPhotoShrink };
