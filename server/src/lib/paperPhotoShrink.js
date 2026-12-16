// The daily photo job (migrations 062, 068; ADR 0023): a paper photo kept on the server
// is shrunk 7 days after the day it was added and removed 14 days after it
// (lib/photoDays.js holds the rule). The real papers are kept on site.
//
// Shrinking: each photo whose longer side is more than 1,600 px is replaced by a JPEG
// whose longer side is 1,600 px, sharp enough that the small printed text (article
// numbers, quantities) stays readable. A photo of 1,600 px or less is never touched. The
// photo keeps its row, id, page and link: only its bytes, mime_type and size_bytes
// change, and it is marked with the day (shrink_state, shrink_day) so it is never looked
// at twice. A photo that cannot be decoded is left exactly as it is and marked
// 'unreadable'.
//
// Removing: the photo's bytes are thrown away for good (paperPhotoStore.removeBytes, the
// one way bytes are removed) and its row is kept, marked with the moment (removed_at), so
// the app can say there was a photo of this page and when it went. The SIV, its figures,
// the truckload, the load manifest's values and the second reader's stored answers and
// costs all stay, the answers still linked to the photo row.
//
// The day that counts is the day the photo was added (paper_photos.created_at), never the
// truck's day, and it is the same for every photo: an SIV's, a load manifest's, and one
// whose paper is not entered yet. A photo due both ways is removed, not shrunk first.
// Nothing here reads a paper.
//
// Safe to stop and to run twice at once: each photo is one transaction that locks its row
// (FOR UPDATE SKIP LOCKED) and writes the bytes and the row together, so a restart midway
// leaves every photo whole-original, whole-copy or removed, and a second server instance
// passes over a photo the first is working on. One photo is in memory at a time (the
// staging server has 512 MB), and the image library keeps no cache.
//
// Runs by itself on the server: a minute after it starts, then once a day
// (startPhotoShrink, from src/index.js). PAPER_PHOTO_SHRINK=off turns the whole daily
// photo job off — shrinking and removing both.
//
// Photos kept in R2 (ADR 0026, paperPhotoStore.js) are kept at full size for years: a
// server with the R2 settings does not run this job at all — not even for the photos
// still waiting to be moved there (paperPhotoMove.js) — and the job never looks at a
// photo whose row says it is in R2 (store_key), whichever server runs it.

const sharp = require('sharp');
const store = require('./paperPhotoStore');
const { manilaDay } = require('./sivArchive');
const { isShrinkDue, isRemoveDue } = require('./photoDays');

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

/** The photos still to look at that are 7 days past the day they were added, oldest first: ids only. */
async function photosToShrink(runner, { now = new Date() } = {}) {
  const { rows } = await runner.query(
    `SELECT id, created_at FROM paper_photos
      WHERE shrink_state IS NULL AND removed_at IS NULL AND store_key IS NULL
      ORDER BY id`
  );
  return rows.filter((r) => isShrinkDue(r.created_at, now) && !isRemoveDue(r.created_at, now)).map((r) => r.id);
}

/** The photos still kept that are 14 days past the day they were added, oldest first: ids only. */
async function photosToRemove(runner, { now = new Date() } = {}) {
  const { rows } = await runner.query(
    'SELECT id, created_at FROM paper_photos WHERE removed_at IS NULL AND store_key IS NULL ORDER BY id'
  );
  return rows.filter((r) => isRemoveDue(r.created_at, now)).map((r) => r.id);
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
      `SELECT id, size_bytes, created_at FROM paper_photos
        WHERE id = $1 AND shrink_state IS NULL AND removed_at IS NULL AND store_key IS NULL
          FOR UPDATE SKIP LOCKED`,
      [photoId]
    );
    // Gone, already looked at, removed, being looked at by another instance, or not due.
    if (!p || !isShrinkDue(p.created_at, now) || isRemoveDue(p.created_at, now)) {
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

/**
 * Remove one photo: its bytes go for good, its row stays marked with the moment. One
 * transaction. `hooks.afterBytes` runs between removing the bytes and marking the row
 * (tests use it to stop midway).
 * @returns {Promise<{id, outcome:'removed'|'skipped'}>}
 */
async function removePhoto(pool, photoId, { now = new Date(), hooks = {} } = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [p] } = await client.query(
      `SELECT id, created_at FROM paper_photos
        WHERE id = $1 AND removed_at IS NULL AND store_key IS NULL
          FOR UPDATE SKIP LOCKED`,
      [photoId]
    );
    // Gone, already removed, being worked on by another instance, or not due.
    if (!p || !isRemoveDue(p.created_at, now)) {
      await client.query('ROLLBACK');
      return { id: photoId, outcome: 'skipped' };
    }
    await store.removeBytes(client, [photoId]);
    if (hooks.afterBytes) await hooks.afterBytes(photoId);
    await client.query('UPDATE paper_photos SET removed_at = $2 WHERE id = $1', [photoId, now]);
    await client.query('COMMIT');
    return { id: photoId, outcome: 'removed' };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Each id through `one`, in batches with a short pause between them; a failure is counted, not thrown. */
async function eachPhoto(ids, one, { pauseMs, batch, onFail }) {
  for (let i = 0; i < ids.length; i += batch) {
    if (i > 0 && pauseMs) await pause(pauseMs);
    for (const id of ids.slice(i, i + batch)) {
      try {
        await one(id);
      } catch (err) {
        onFail(id, err);
      }
    }
  }
}

/**
 * One shrink pass: every photo 7 days past the day it was added and not looked at yet,
 * one at a time. A photo that fails for any reason other than its own decoding stays as
 * it was and is tried again on the next pass.
 * @returns {Promise<{ shrunk, small, unreadable, skipped, failed, savedBytes, ids: object }>}
 */
async function runShrink(pool, { now = new Date(), image, hooks, pauseMs = BATCH_PAUSE_MS, batch = BATCH } = {}) {
  const tally = { shrunk: 0, small: 0, unreadable: 0, skipped: 0, failed: 0, savedBytes: 0, ids: { shrunk: [] } };
  const ids = await photosToShrink(pool, { now });
  await eachPhoto(ids, async (id) => {
    const r = await shrinkPhoto(pool, id, { now, image, hooks });
    tally[r.outcome] += 1;
    if (r.outcome === 'shrunk') {
      tally.savedBytes += r.before - r.after;
      tally.ids.shrunk.push(id);
    }
  }, {
    pauseMs, batch,
    onFail: (id, err) => {
      tally.failed += 1;
      console.error(`Paper photos: photo ${id} was not shrunk this time (${err?.code || err?.name || 'error'})`);
    },
  });
  return tally;
}

/**
 * One removal pass: every photo still kept 14 days past the day it was added, one at a
 * time. A photo that fails stays as it was and is tried again on the next pass.
 * @returns {Promise<{ removed, skipped, failed, ids: { removed: number[] } }>}
 */
async function runRemoval(pool, { now = new Date(), hooks, pauseMs = BATCH_PAUSE_MS, batch = BATCH } = {}) {
  const tally = { removed: 0, skipped: 0, failed: 0, ids: { removed: [] } };
  const ids = await photosToRemove(pool, { now });
  await eachPhoto(ids, async (id) => {
    const r = await removePhoto(pool, id, { now, hooks });
    tally[r.outcome] += 1;
    if (r.outcome === 'removed') tally.ids.removed.push(id);
  }, {
    pauseMs, batch,
    onFail: (id, err) => {
      tally.failed += 1;
      console.error(`Paper photos: photo ${id} was not removed this time (${err?.code || err?.name || 'error'})`);
    },
  });
  return tally;
}

/** The daily job: remove first (a photo due both ways is never shrunk on its way out), then shrink. */
async function runPhotoDays(pool, opts = {}) {
  const removal = await runRemoval(pool, opts);
  const shrinking = await runShrink(pool, opts);
  return { removal, shrink: shrinking };
}

/**
 * Run the daily job on start (after `firstDelayMs`) and then once a day. Returns a stop
 * function. PAPER_PHOTO_SHRINK=off turns it off whole: nothing is shrunk or removed. So
 * does keeping photos in R2 (`storeMode` 'r2'): they are kept at full size for years.
 */
function startPhotoShrink(pool, {
  everyMs = DAY_MS, firstDelayMs = 60_000, env = process.env, job = runPhotoDays, storeMode = store.mode(),
} = {}) {
  if (String(env.PAPER_PHOTO_SHRINK || '').toLowerCase() === 'off') return () => {};
  if (storeMode === 'r2') return () => {};
  let busy = false;
  const run = async () => {
    if (busy) return;
    busy = true;
    try {
      const { removal: r, shrink: t } = await job(pool);
      // One line a run, and only when something happened: no log line per photo.
      if (r.removed || r.failed) {
        console.log(`Paper photos: ${r.removed} removed 14 days after they were added, ${r.failed} to try again`);
      }
      if (t.shrunk || t.unreadable || t.failed) {
        console.log(`Paper photos: ${t.shrunk} shrunk (${Math.round(t.savedBytes / 1024)} KB saved), `
          + `${t.small} already small, ${t.unreadable} could not be decoded, ${t.failed} to try again`);
      }
    } catch (err) {
      console.error(`Paper photos: the daily photo job did not run (${err?.code || err?.name || 'error'})`);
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

module.exports = {
  LONG_SIDE, JPEG_QUALITY, shrinkImage, photosToShrink, photosToRemove, shrinkPhoto, removePhoto,
  runShrink, runRemoval, runPhotoDays, startPhotoShrink,
};
