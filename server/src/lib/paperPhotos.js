// Photos of the supplier's papers, kept on the server (migration 059): the photo rows,
// keeping a photo once however often it is sent, and linking photos to the SIV and the
// truckload they belong to. The bytes themselves go through paperPhotoStore.js.

const crypto = require('crypto');
const store = require('./paperPhotoStore');

const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const TOO_LARGE = 'This photo is larger than 10 MB, so it was not kept. Take it again, or choose a smaller one.';
const KINDS = new Set(['siv', 'manifest']);
const MAX_LINKED = 50;

const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

const smallInt = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n < 100 ? n : null;
};

/**
 * Keep a photo. The same bytes sent twice are kept once: the second time answers with
 * the photo already kept — or, when that one was removed 14 days after it was added
 * (migration 068), says so (`removed`): it is not kept again.
 * @returns {Promise<{ id, created, removed? }>}
 */
async function keepPhoto(pool, { buffer, mimeType, kind, pageN, pageOf, userId }) {
  const sha = sha256(buffer);
  const found = await pool.query('SELECT id, removed_at FROM paper_photos WHERE sha256 = $1', [sha]);
  if (found.rows[0]?.removed_at) return { id: found.rows[0].id, created: false, removed: true };
  if (found.rows[0]) return { id: found.rows[0].id, created: false };
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `INSERT INTO paper_photos (sha256, mime_type, size_bytes, kind, page_n, page_of, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (sha256) DO NOTHING
       RETURNING id`,
      [sha, mimeType, buffer.length, kind, smallInt(pageN), smallInt(pageOf), userId || null]);
    if (!rows[0]) {
      // Sent twice at the same moment: the other one kept it.
      await client.query('ROLLBACK');
      const again = await pool.query('SELECT id FROM paper_photos WHERE sha256 = $1', [sha]);
      return { id: again.rows[0].id, created: false };
    }
    await store.putBytes(client, rows[0].id, buffer);
    await client.query('COMMIT');
    return { id: rows[0].id, created: true };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Photo ids sent with a paper → a clean list (positive integers, at most MAX_LINKED). */
function photoIdList(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const v of value) {
    const n = Number(v);
    if (Number.isInteger(n) && n > 0 && n <= 2147483647 && !out.includes(n)) out.push(n);
    if (out.length >= MAX_LINKED) break;
  }
  return out;
}

/**
 * Link photos at Confirm, inside the SIV's own transaction, in one statement: its own
 * pages to the SIV, a load manifest's pages to its truckload. A photo already linked
 * keeps its link (an SIV sent again, or the same photo in a later set).
 */
async function linkPhotos(client, { deliveryId, truckloadId, photoIds = [], manifestPhotoIds = [] }) {
  const siv = photoIdList(photoIds);
  const manifest = photoIdList(manifestPhotoIds).filter((id) => !siv.includes(id));
  if (!siv.length && !manifest.length) return;
  await client.query(
    `UPDATE paper_photos p
        SET delivery_id  = CASE WHEN p.id = ANY($1::int[]) THEN $3::int ELSE p.delivery_id END,
            truckload_id = CASE WHEN p.id = ANY($2::int[]) THEN $4::int ELSE p.truckload_id END,
            linked_at    = NOW()
      WHERE p.delivery_id IS NULL AND p.truckload_id IS NULL
        AND (p.id = ANY($1::int[]) OR (p.id = ANY($2::int[]) AND $4::int IS NOT NULL))`,
    [siv, manifest, deliveryId, truckloadId || null]);
}

/**
 * The photos kept with one SIV, page order: ids, pages, the moment each was added and,
 * for one removed 14 days after (migration 068), the moment it was removed. Never the bytes.
 */
async function photosOfDelivery(q, deliveryId) {
  const { rows } = await q.query(
    `SELECT id, page_n, page_of, created_at AS added_at, removed_at FROM paper_photos WHERE delivery_id = $1
      ORDER BY page_n NULLS LAST, id`, [deliveryId]);
  return rows;
}

/** Throw away a photo that belongs to no SIV and no truckload. True when it went. */
async function discardUnlinked(pool, photoId) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT id FROM paper_photos WHERE id = $1 AND delivery_id IS NULL AND truckload_id IS NULL FOR UPDATE`,
      [photoId]);
    if (!rows[0]) { await client.query('ROLLBACK'); return false; }
    await store.removeBytes(client, [photoId]);
    await client.query('DELETE FROM paper_photos WHERE id = $1', [photoId]);
    await client.query('COMMIT');
    return true;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  MAX_PHOTO_BYTES, TOO_LARGE, KINDS, sha256, keepPhoto, photoIdList, linkPhotos, photosOfDelivery, discardUnlinked,
};
