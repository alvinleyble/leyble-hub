// Moving the photos still in the database into R2 (ADR 0026, migration 071).
//
// Runs only on a server given the R2 settings (paperPhotoStore.js), by itself in the
// background — never inside a request: half a minute after the server starts, then every
// few hours until nothing is left to move. The keys live only on the servers, so it is
// the server that moves the photos.
//
// One photo at a time, one transaction each, the row locked (FOR UPDATE SKIP LOCKED):
//   1. its bytes are read from the database;
//   2. put into R2 under its key;
//   3. read back from R2 and compared, byte for byte by SHA-256, with what was put;
//   4. only then is the row given its key and its bytes deleted from the database.
// A failure at any step rolls the row back to "in the database", whole; the next pass
// tries again and overwrites whatever half-object step 2 left. Safe to stop at any
// moment and to run on two servers at once: no photo is lost, and none is removed.
//
// A photo already shrunk (paperPhotoShrink.js) moves as it is; one already removed has
// no bytes left and is not looked at. Nothing here logs a photo or a setting: one line a
// pass, only when something moved or failed.

const crypto = require('crypto');
const store = require('./paperPhotoStore');

const EVERY_MS = 6 * 60 * 60 * 1000;
const PAUSE_MS = 200;

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** The photos whose bytes are still in the database, oldest first: ids only. */
async function photosToMove(runner) {
  const { rows } = await runner.query(
    `SELECT p.id FROM paper_photos p
       JOIN paper_photo_bytes b ON b.photo_id = p.id
      WHERE p.store_key IS NULL
      ORDER BY p.id`);
  return rows.map((r) => r.id);
}

/**
 * Move one photo into R2. `hooks.afterPut` runs between the upload and the read-back
 * (tests use it to spoil the copy or stop midway).
 * @returns {Promise<{ id, outcome: 'moved'|'skipped' }>}
 */
async function movePhoto(pool, photoId, { hooks = {} } = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [p] } = await client.query(
      `SELECT id, sha256, mime_type FROM paper_photos
        WHERE id = $1 AND store_key IS NULL
          FOR UPDATE SKIP LOCKED`,
      [photoId]);
    const bytes = p ? (await client.query('SELECT bytes FROM paper_photo_bytes WHERE photo_id = $1', [photoId])).rows[0]?.bytes : null;
    // Gone, moved already, being moved by another server, or no bytes left.
    if (!p || !bytes) {
      await client.query('ROLLBACK');
      return { id: photoId, outcome: 'skipped' };
    }
    const key = store.keyFor(p.sha256);
    await store.putObject(key, bytes, p.mime_type);
    if (hooks.afterPut) await hooks.afterPut(photoId, key);
    const back = await store.getObject(key);
    if (!back || back.length !== bytes.length || sha(back) !== sha(bytes)) {
      throw Object.assign(new Error('the copy in R2 does not match'), { code: 'copy_differs' });
    }
    await client.query('UPDATE paper_photos SET store_key = $2 WHERE id = $1', [photoId, key]);
    await client.query('DELETE FROM paper_photo_bytes WHERE photo_id = $1', [photoId]);
    await client.query('COMMIT');
    return { id: photoId, outcome: 'moved' };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** One pass over every photo still in the database. A failure is counted, not thrown. */
async function runMove(pool, { hooks, pauseMs = PAUSE_MS } = {}) {
  const tally = { moved: 0, skipped: 0, failed: 0 };
  if (store.mode() !== 'r2') return tally;
  for (const id of await photosToMove(pool)) {
    try {
      const r = await movePhoto(pool, id, { hooks });
      tally[r.outcome] += 1;
    } catch (err) {
      tally.failed += 1;
      console.error(`Paper photos: photo ${id} was not moved to R2 this time (${err?.code || err?.name || 'error'})`);
    }
    if (pauseMs) await pause(pauseMs);
  }
  return tally;
}

/**
 * Start moving, on a server with R2 set up: after `firstDelayMs`, then every `everyMs`
 * while photos remain. Returns a stop function. With the database store, nothing runs.
 */
function startPhotoMove(pool, { firstDelayMs = 30_000, everyMs = EVERY_MS, job = runMove } = {}) {
  if (store.mode() !== 'r2') return () => {};
  let busy = false;
  let timer = null;
  const run = async () => {
    if (busy) return;
    busy = true;
    try {
      const t = await job(pool);
      if (t.moved || t.failed) {
        console.log(`Paper photos: ${t.moved} moved to R2, ${t.failed} to try again`);
      }
      if (!t.failed && timer) { clearInterval(timer); timer = null; }
    } catch (err) {
      console.error(`Paper photos: moving photos to R2 did not run (${err?.code || err?.name || 'error'})`);
    } finally {
      busy = false;
    }
  };
  const first = setTimeout(run, firstDelayMs);
  first.unref?.();
  timer = setInterval(run, everyMs);
  timer.unref?.();
  return () => { clearTimeout(first); if (timer) clearInterval(timer); };
}

module.exports = { photosToMove, movePhoto, runMove, startPhotoMove };
