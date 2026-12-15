// Where the bytes of a paper photo live. One job: keep, give back, replace (with its
// smaller copy, migration 062) and throw away a photo's bytes (a voided record deleted
// for good, migration 065; a photo 14 days old, migration 068; a set thrown away,
// migration 071), by the photo's id. Nothing else reads or writes the bytes.
//
// Two stores (ADR 0026):
//
//   R2          Cloudflare R2, a private bucket, through this server only — chosen when
//               all four R2_* settings are present (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID,
//               R2_SECRET_ACCESS_KEY, R2_BUCKET). Every new photo goes there, kept at
//               full size for years: the daily job (paperPhotoShrink.js) is off. Each
//               object's key is the photo's SHA-256, which nobody can guess without the
//               photo itself; no link to an object ever leaves this server.
//   database    the paper_photo_bytes table (migration 059) — with none of the R2_*
//               settings, as on a developer's machine and in the tests.
//
// Some of them but not all is a mistake in the server's settings, not a reason to fall
// back quietly: configure() throws at start, naming the settings missing (never a
// setting's value). Which store holds ONE photo is on its row (paper_photos.store_key,
// migration 071), so a server given R2 still serves the photos that are in the database
// until paperPhotoMove.js has moved them.
//
// Order across the two stores, which cannot share a transaction: a write puts the object
// in R2 first and only then writes the row's key (inside the caller's transaction, which
// commits after the object exists); a removal deletes the object first and only then
// lets the caller delete or mark the row. A stray object is possible (a commit that fails
// after the upload); a row pointing at nothing is not.
//
// Every function takes the query runner to use (the pool, or a client inside a
// transaction), so a photo row and its bytes in the database are written in one
// transaction.

const R2_SETTINGS = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET'];
const KEY_PREFIX = 'paper-photos/';

let state = null; // { mode: 'database' } | { mode: 'r2', bucket, client }

/**
 * The R2 settings, or null when none is set. Throws when only some are set, or when the
 * account id cannot be part of an address; the message names settings, never values.
 */
function r2Settings(env = process.env) {
  const value = (k) => String(env[k] || '').trim();
  const present = R2_SETTINGS.filter((k) => value(k));
  if (!present.length) return null;
  const missing = R2_SETTINGS.filter((k) => !value(k));
  if (missing.length) {
    throw new Error(`Paper photos: R2 is only partly set up (missing ${missing.join(', ')}). `
      + 'Set all four R2_* settings to keep photos in R2, or none to keep them in the database.');
  }
  if (!/^[A-Za-z0-9]{1,64}$/.test(value('R2_ACCOUNT_ID'))) {
    throw new Error('Paper photos: R2_ACCOUNT_ID is not an account id (letters and digits only).');
  }
  return {
    accountId: value('R2_ACCOUNT_ID'),
    accessKeyId: value('R2_ACCESS_KEY_ID'),
    secretAccessKey: value('R2_SECRET_ACCESS_KEY'),
    bucket: value('R2_BUCKET'),
  };
}

function r2Client(s) {
  // Loaded only when R2 is set up: a server on the database store never needs the SDK.
  const { S3Client } = require('@aws-sdk/client-s3');
  return new S3Client({
    region: 'auto',
    endpoint: `https://${s.accountId}.r2.cloudflarestorage.com`,
    credentials: { accessKeyId: s.accessKeyId, secretAccessKey: s.secretAccessKey },
    // The SDK's default CRC32 checksums (from 3.729) are refused by R2 on some uploads.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
  });
}

/**
 * Choose the store from the settings. Called once at the server's start (src/index.js),
 * where a partial R2 setup stops the start. Returns 'r2' or 'database'.
 */
function configure(env = process.env) {
  const s = r2Settings(env);
  state = s ? { mode: 'r2', bucket: s.bucket, client: r2Client(s) } : { mode: 'database' };
  return state.mode;
}

function current() {
  if (!state) configure();
  return state;
}

/** 'r2' or 'database': where new photos go. */
const mode = () => current().mode;

/** Tests only: a stand-in for the S3 client (anything with `send(command)`), or back to the database. */
function __useR2(client, bucket = 'test-bucket') { state = { mode: 'r2', bucket, client }; }
function __useDatabase() { state = { mode: 'database' }; }

// ── R2 objects ────────────────────────────────────────────────────────────────

const keyFor = (sha256) => `${KEY_PREFIX}${sha256}`;

function r2() {
  const s = current();
  if (s.mode !== 'r2') {
    // A row says its photo is in R2, and this server has no R2 settings.
    const err = new Error('This photo is kept in R2, and this server has no R2 settings.');
    err.code = 'r2_not_set_up';
    throw err;
  }
  return s;
}

function command(name, input) {
  const sdk = require('@aws-sdk/client-s3');
  return new sdk[name](input);
}

async function putObject(key, buffer, mimeType = 'image/jpeg') {
  const { client, bucket } = r2();
  await client.send(command('PutObjectCommand', {
    Bucket: bucket, Key: key, Body: buffer, ContentType: mimeType, ContentLength: buffer.length,
  }));
}

/** An object's bytes, or null when there is no such object. */
async function getObject(key) {
  const { client, bucket } = r2();
  try {
    const out = await client.send(command('GetObjectCommand', { Bucket: bucket, Key: key }));
    return Buffer.from(await out.Body.transformToByteArray());
  } catch (err) {
    if (err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404) return null;
    throw err;
  }
}

async function deleteObject(key) {
  const { client, bucket } = r2();
  // Deleting an object that is not there succeeds: a removal re-run is a no-op.
  await client.send(command('DeleteObjectCommand', { Bucket: bucket, Key: key }));
}

// ── By photo id ───────────────────────────────────────────────────────────────

/**
 * Keep a new photo's bytes: in R2 (the object first, then the row's key) or in the
 * database. A second put for the same photo is a no-op.
 */
async function putBytes(q, photoId, buffer) {
  if (mode() === 'r2') {
    const { rows: [p] } = await q.query('SELECT sha256, mime_type, store_key FROM paper_photos WHERE id = $1', [photoId]);
    if (!p || p.store_key) return;
    const key = keyFor(p.sha256);
    await putObject(key, buffer, p.mime_type);
    await q.query('UPDATE paper_photos SET store_key = $2 WHERE id = $1', [photoId, key]);
    return;
  }
  await q.query(
    `INSERT INTO paper_photo_bytes (photo_id, bytes) VALUES ($1, $2)
     ON CONFLICT (photo_id) DO NOTHING`,
    [photoId, buffer]);
}

/** A photo's bytes, or null when it is not kept. */
async function getBytes(q, photoId) {
  const { rows: [p] } = await q.query('SELECT store_key FROM paper_photos WHERE id = $1', [photoId]);
  if (p?.store_key) return getObject(p.store_key);
  const { rows } = await q.query('SELECT bytes FROM paper_photo_bytes WHERE photo_id = $1', [photoId]);
  return rows[0] ? rows[0].bytes : null;
}

/**
 * Put new bytes in place of a kept photo's (its smaller copy, lib/paperPhotoShrink.js).
 * True when the photo was kept and is now the new bytes. Run it inside the transaction
 * that records the change on the photo row, so the two land together or not at all.
 * Only a photo in the database is ever shrunk: one in R2 is kept at full size.
 */
async function replaceBytes(q, photoId, buffer) {
  const { rowCount } = await q.query(
    `UPDATE paper_photo_bytes b SET bytes = $2
       FROM paper_photos p
      WHERE b.photo_id = $1 AND p.id = b.photo_id AND p.store_key IS NULL`,
    [photoId, buffer]);
  return rowCount === 1;
}

/** Throw away the bytes of these photos: their R2 objects first, then the database's. */
async function removeBytes(q, photoIds) {
  if (!photoIds.length) return;
  const { rows } = await q.query(
    'SELECT store_key FROM paper_photos WHERE id = ANY($1::int[]) AND store_key IS NOT NULL', [photoIds]);
  for (const r of rows) await deleteObject(r.store_key);
  await q.query('DELETE FROM paper_photo_bytes WHERE photo_id = ANY($1::int[])', [photoIds]);
}

module.exports = {
  R2_SETTINGS, KEY_PREFIX, configure, mode, r2Settings, keyFor, putObject, getObject, deleteObject,
  putBytes, getBytes, replaceBytes, removeBytes, __useR2, __useDatabase,
};
