// Where the bytes of a paper photo live (migration 059). One job: keep, give back and
// throw away a photo's bytes, by the photo's id. Today that is the paper_photo_bytes
// table; moving the bytes to file storage later changes this file and nothing else.
//
// Every function takes the query runner to use (the pool, or a client inside a
// transaction), so a photo row and its bytes are written in one transaction.

/** Keep a photo's bytes. A second put for the same photo is a no-op. */
async function putBytes(q, photoId, buffer) {
  await q.query(
    `INSERT INTO paper_photo_bytes (photo_id, bytes) VALUES ($1, $2)
     ON CONFLICT (photo_id) DO NOTHING`,
    [photoId, buffer]);
}

/** A photo's bytes, or null when it is not kept. */
async function getBytes(q, photoId) {
  const { rows } = await q.query('SELECT bytes FROM paper_photo_bytes WHERE photo_id = $1', [photoId]);
  return rows[0] ? rows[0].bytes : null;
}

/** Throw away the bytes of these photos. */
async function removeBytes(q, photoIds) {
  if (!photoIds.length) return;
  await q.query('DELETE FROM paper_photo_bytes WHERE photo_id = ANY($1::int[])', [photoIds]);
}

module.exports = { putBytes, getBytes, removeBytes };
