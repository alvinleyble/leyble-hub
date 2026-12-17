// Photos of the supplier's papers, kept on the server (migration 059): the photo rows,
// keeping a photo once however often it is sent, and linking photos to the SIV and the
// truckload they belong to. The bytes themselves go through paperPhotoStore.js (the
// database, or R2: ADR 0026).
//
// A photo's kind is the paper it shows: 'siv' or 'manifest' once a device has read it,
// 'page' while it waits in "To enter" unread (migration 071, lib/photoSets.js). The
// device that reads a 'page' says which it is (keepPhoto again, the second reading, or
// Confirm's link).

const crypto = require('crypto');
const store = require('./paperPhotoStore');

const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const TOO_LARGE = 'This photo is larger than 10 MB, so it was not kept. Take it again, or choose a smaller one.';
// What an upload may say a photo is; what the second reader reads.
const KINDS = new Set(['siv', 'manifest', 'page']);
const READ_KINDS = new Set(['siv', 'manifest']);
const MAX_LINKED = 50;

const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

const smallInt = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n < 100 ? n : null;
};

/**
 * A photo kept unread ('page') learns which paper it is. A photo already read keeps its
 * kind; a page number already kept stays.
 */
async function learnKind(q, photoId, { kind, pageN = null, pageOf = null }) {
  if (!READ_KINDS.has(kind)) return;
  await q.query(
    `UPDATE paper_photos SET kind = $2, page_n = COALESCE(page_n, $3), page_of = COALESCE(page_of, $4)
      WHERE id = $1 AND kind = 'page'`,
    [photoId, kind, smallInt(pageN), smallInt(pageOf)]);
}

/**
 * A photo read as one paper is the other (the website's person said so, ADR 0027 piece
 * 3): only while no SIV and no truckload holds it. Its page number belonged to the
 * reading it had, so it goes. True when it changed.
 */
async function changeKind(q, photoId, kind) {
  if (!READ_KINDS.has(kind)) return false;
  const { rowCount } = await q.query(
    `UPDATE paper_photos SET kind = $2, page_n = NULL, page_of = NULL
      WHERE id = $1 AND kind <> $2 AND kind <> 'page' AND delivery_id IS NULL AND truckload_id IS NULL`,
    [photoId, kind]);
  return rowCount > 0;
}

/**
 * Keep a photo. The same bytes sent twice are kept once: the second time answers with
 * the photo already kept (and, sent as an SIV or manifest page, tells a 'page' kept
 * unread which it is) — or, when that one was removed 14 days after it was added
 * (migration 068), says so (`removed`): it is not kept again.
 * @returns {Promise<{ id, created, removed? }>}
 */
async function keepPhoto(pool, { buffer, mimeType, kind, pageN, pageOf, userId }) {
  const sha = sha256(buffer);
  const found = await pool.query('SELECT id, removed_at FROM paper_photos WHERE sha256 = $1', [sha]);
  if (found.rows[0]?.removed_at) return { id: found.rows[0].id, created: false, removed: true };
  if (found.rows[0]) {
    await learnKind(pool, found.rows[0].id, { kind, pageN, pageOf });
    return { id: found.rows[0].id, created: false };
  }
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
 * keeps its link (an SIV sent again, or the same photo in a later set). A photo still
 * kept as an unread 'page' (a set from "To enter") becomes the paper it was linked as.
 */
async function linkPhotos(client, { deliveryId, truckloadId, photoIds = [], manifestPhotoIds = [] }) {
  const siv = photoIdList(photoIds);
  const manifest = photoIdList(manifestPhotoIds).filter((id) => !siv.includes(id));
  if (!siv.length && !manifest.length) return;
  await client.query(
    `UPDATE paper_photos p
        SET delivery_id  = CASE WHEN p.id = ANY($1::int[]) THEN $3::int ELSE p.delivery_id END,
            truckload_id = CASE WHEN p.id = ANY($2::int[]) THEN $4::int ELSE p.truckload_id END,
            kind         = CASE WHEN p.kind <> 'page' THEN p.kind
                                WHEN p.id = ANY($1::int[]) THEN 'siv' ELSE 'manifest' END,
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

/**
 * Throw away a photo that belongs to no SIV and no truckload. True when it went.
 *
 * With `lowerSetCount` (the website's review removing a page), every open set it is in
 * counts one photo fewer, in the same transaction, so the set's count and its photos
 * never come apart: a set never reads as still arriving for want of a photo thrown away.
 * A photo already gone changes nothing, so a retry is safe. The sets are locked before
 * the photo, the order closing a set and dropEntered take. Without it the count is left
 * alone: the tablet taking the set says its count itself (offline/photoSets.js tellCount).
 */
async function discardUnlinked(pool, photoId, { lowerSetCount = false } = {}) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (lowerSetCount) {
      await client.query(
        `UPDATE paper_photo_sets SET photo_count = GREATEST(photo_count - 1, 0)
          WHERE closed_at IS NULL AND photo_count IS NOT NULL
            AND id IN (SELECT set_id FROM paper_photo_set_pages WHERE photo_id = $1)
            AND EXISTS (SELECT 1 FROM paper_photos WHERE id = $1 AND delivery_id IS NULL AND truckload_id IS NULL)`,
        [photoId]);
    }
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
  MAX_PHOTO_BYTES, TOO_LARGE, KINDS, READ_KINDS, sha256, keepPhoto, learnKind, changeKind, photoIdList, linkPhotos, photosOfDelivery, discardUnlinked,
};
