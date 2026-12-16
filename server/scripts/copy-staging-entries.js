#!/usr/bin/env node
// Copy the Incoming Supplies entries from one database to another: staging → production,
// once, on the go-live day (checklist steps 1.9 and 2.8b).
//
//   SOURCE_DATABASE_URL=<staging> TARGET_DATABASE_URL=<production> \
//   SOURCE_API_URL=<staging server> node server/scripts/copy-staging-entries.js [--write] [--list <file>]
//
//   ... node server/scripts/copy-staging-entries.js --undo <list file> [--write]
//
// Without --write it only reports: what it would copy, kind by kind; SKUs and people it
// cannot find on the target; SIVs the target already has. With --write it copies, in one
// transaction on the target, and writes the list of every row it added (--list, or
// copied-staging-entries-<time>.json in the current folder). --undo deletes the rows a
// list names, again only with --write.
//
// What is copied: every truckload, its load manifests and their lines, every SIV with its
// lines, its EMPTIES block and the empties that went back, reported_at, the paper photos
// of all of these (and of every "To enter" photo set) with what the device and the second
// reader read from them. Products are matched by SKU and people by email, never by id. A
// SKU the target does not have stops the write; a person it does not have is left empty.
// An SIV the target already has (the same Delivery No, live; or the same retry key) is
// skipped, never replaced, and so is everything of a photo or a set the target already
// has. A second run copies nothing new.
//
// What is NOT copied: stock (a copied SIV changes no product's stock and writes no stock
// history, whatever confirming one normally does), the change history (activity_logs is
// append-only, and a copy has to be removable), AR readings and documents, article pairs
// and suggestions (step 2.8), remembered empties sizes and deposits, a photo that belongs
// to no entry and no set, the second reader's failed calls and their cost. See COLUMNS for
// the columns left out of each table on purpose, and why.
//
// The photos: on staging they are in R2 (paper_photos.store_key, ADR 0026), and no R2 key
// is on the machine that runs this. A photo in R2 is read through the source server's own
// API (GET /api/v1/incoming/photos/:id), signed in with an account asked for when the
// tool runs (SOURCE_API_EMAIL, or asked; the password is always asked, or read from the
// first line of stdin when stdin is not a terminal), never stored and never printed. A
// photo whose bytes are in the source database is read from there. Every photo is
// checked against its row (its size, and its SHA-256 unless it was shrunk) and written to
// the target as a photo in the database (store_key NULL, bytes in paper_photo_bytes); a
// target server with the R2 settings moves it to its own R2 store (lib/paperPhotoMove.js)
// on its next start.
//
// The source is only read: one READ ONLY, REPEATABLE READ transaction. Neither database
// address is ever printed, and the tool refuses two addresses that name the same
// database. No .env file is read.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const pg = require('pg');

const TOOL = 'copy-staging-entries';

// ── Which columns, table by table ─────────────────────────────────────────────
//
//   copy    copied as they are
//   people  a user id: matched by email on the target, NULL (and reported) when missing
//   refs    an id of another copied row (or a product): set by the tool
//   leave   on the source, deliberately not copied (the target's own default applies)
//
// Every column the source has must be in one of the four: a column this list does not
// know stops the tool, so a later migration can never be dropped silently.
const COLUMNS = {
  supplier_truckloads: {
    copy: ['received_at', 'number_key', 'status', 'confirmed_at', 'confirmed_signature', 'voided_at',
      'created_at', 'updated_at', 'day_source', 'day_guess', 'day_ar'],
    people: ['confirmed_by', 'voided_by', 'created_by'],
    refs: [],
    leave: ['id'],
  },
  supplier_truckload_keys: {
    copy: ['client_key', 'created_at'], people: [], refs: ['truckload_id'], leave: [],
  },
  supplier_load_manifests: {
    copy: ['shipment_no', 'delivery_date', 'printed_total_cases', 'removed_at', 'request_key',
      'created_at', 'updated_at'],
    people: ['removed_by', 'created_by'],
    refs: ['truckload_id'],
    leave: ['id', 'shipment_no_key'], // generated
  },
  supplier_load_manifest_lines: {
    copy: ['article_no', 'description', 'cases', 'position'], people: [], refs: ['manifest_id'], leave: ['id'],
  },
  supplier_deliveries: {
    copy: ['supplier_name', 'notes', 'received_at', 'created_at', 'voided_at', 'request_key',
      'delivery_no', 'order_no', 'load_no', 'invoice_date', 'payment_terms_days', 'printed_total',
      'products_amount', 'discount_amount', 'containers_amount', 'total_plain', 'total_with_deduction',
      'total_rule', 'reported_at'],
    people: ['created_by', 'voided_by', 'reported_by'],
    refs: ['truckload_id'],
    // The device-issued reference (1A-DEL-00007) is left out: the person number and the
    // device letter are allocated per server, so staging's 1A is not production's 1A, and
    // a copied reference could take one a production tablet will issue. The screens never
    // show it for an SIV. The three generated columns follow from what is copied.
    // An SIV deleted for good (migration 073) is a tombstone in no truckload, so it is
    // never copied: SIVs are copied truckload by truckload.
    leave: ['id', 'receipt_station', 'receipt_device', 'receipt_sequence', 'delivery_ref',
      'delivery_no_key', 'load_no_key', 'deleted_at', 'deleted_by'],
  },
  supplier_delivery_items: {
    copy: ['quantity_received', 'unit_cost', 'notes', 'created_at', 'article_no', 'description', 'cases',
      'bo_cases', 'cancelled_cases', 'cancel_reason', 'discount_per_case', 'return_deposit_per_case'],
    people: [],
    refs: ['delivery_id', 'product_id'],
    leave: ['id'],
  },
  supplier_delivery_empties: {
    copy: ['code', 'description', 'delivered', 'returned', 'net', 'deposit_per_case', 'amount', 'created_at'],
    people: [], refs: ['delivery_id'], leave: ['id'],
  },
  supplier_delivery_returned_empties: {
    copy: ['size_name', 'cases', 'deposit_per_case', 'position', 'created_at'],
    people: [], refs: ['delivery_id'], leave: ['id'],
  },
  paper_photos: {
    copy: ['sha256', 'mime_type', 'size_bytes', 'kind', 'page_n', 'page_of', 'linked_at', 'created_at',
      'shrink_state', 'shrink_day', 'size_bytes_original', 'shrink_note', 'device_reading', 'removed_at'],
    people: ['created_by'],
    refs: ['delivery_id', 'truckload_id'],
    // store_key: the photo arrives in the target's database, whatever store it was in.
    leave: ['id', 'store_key'],
  },
  paper_photo_sets: {
    copy: ['client_key', 'taken_at', 'created_at', 'closed_at', 'closed_how', 'photo_count', 'entered_removed'],
    people: ['created_by', 'closed_by'],
    refs: [],
    // Which device has a set open is a staging device: on the target nobody holds it yet.
    leave: ['id', 'holder_device', 'holder_by', 'held_at'],
  },
  paper_photo_set_pages: {
    copy: ['page_order', 'added_at'], people: [], refs: ['set_id', 'photo_id'], leave: [],
  },
  second_reader_calls: {
    copy: ['reader', 'model', 'outcome', 'reading', 'error_detail', 'created_at'],
    people: ['created_by'],
    refs: ['photo_id'],
    // A copied reading cost the target nothing: its tokens and cost stay 0, so the target
    // server's monthly limit for the second reader counts only its own calls.
    leave: ['id', 'input_tokens', 'output_tokens', 'cost_usd'],
  },
};

const TABLES = Object.keys(COLUMNS);

// What the undo deletes, in this order (children first).
const UNDO_ORDER = [
  'second_reader_calls', 'paper_photo_set_pages', 'paper_photo_sets', 'paper_photo_bytes', 'paper_photos',
  'supplier_delivery_returned_empties', 'supplier_delivery_empties', 'supplier_delivery_items',
  'supplier_deliveries', 'supplier_load_manifest_lines', 'supplier_load_manifests',
  'supplier_truckload_keys', 'supplier_truckloads',
];

// ── Small helpers ─────────────────────────────────────────────────────────────

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

/** Timestamps and dates as the database's own text, so nothing is rounded on the way. */
const TEXT_TYPES = new Set([1082, 1114, 1184]); // date, timestamp, timestamptz
const types = {
  getTypeParser(oid, format) {
    if (TEXT_TYPES.has(oid)) return (v) => v;
    return pg.types.getTypeParser(oid, format);
  },
};

function urlParts(url) {
  let u;
  try {
    u = new URL(url);
  } catch {
    throw new Error('A database address could not be read as a postgres:// address');
  }
  if (!/^postgres(ql)?:$/.test(u.protocol)) throw new Error('A database address is not a postgres:// address');
  return {
    host: u.hostname.toLowerCase(),
    port: u.port || '5432',
    database: decodeURIComponent(u.pathname.replace(/^\//, '')) || 'postgres',
    user: decodeURIComponent(u.username),
  };
}

/** True when the two addresses name the same database (never prints either). */
function sameDatabaseAddress(a, b) {
  const x = urlParts(a);
  const y = urlParts(b);
  return x.host === y.host && x.port === y.port && x.database === y.database && x.user === y.user;
}

function isLocal(url) {
  const { host } = urlParts(url);
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

async function connect(url) {
  const client = new pg.Client({
    connectionString: url,
    ssl: isLocal(url) ? false : { rejectUnauthorized: false },
    types,
  });
  try {
    await client.connect();
  } catch (err) {
    // A connection error can name the host; say only what kind of failure it was.
    throw new Error(`Could not connect to a database (${err.code || 'connection failed'})`);
  }
  await client.query("SET TIME ZONE 'UTC'");
  return client;
}

/** The source, read only: one snapshot for every read. */
async function openSourceReadOnly(client) {
  await client.query('SET SESSION default_transaction_read_only = on');
  await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const { rows: [r] } = await client.query('SHOW transaction_read_only');
  if (r.transaction_read_only !== 'on') throw new Error('The source could not be opened read only; nothing was read');
}

/** A fingerprint of the database server itself, when the account may read it. */
async function databaseIdentity(client) {
  const { rows: [r] } = await client.query('SELECT current_database() AS db');
  let system = null;
  try {
    const { rows: [s] } = await client.query('SELECT system_identifier::text AS id FROM pg_control_system()');
    system = s.id;
  } catch {
    // Not allowed for this account (a pooled, non-superuser login): the address check stands.
  }
  return { db: r.db, system };
}

// ── Reading ───────────────────────────────────────────────────────────────────

async function tableColumns(client, table) {
  const { rows } = await client.query(
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = $1`, [table]);
  return new Set(rows.map((r) => r.column_name));
}

/** Every column on both sides must be one this tool knows how to treat. */
async function checkColumns(source, target) {
  const problems = [];
  for (const table of TABLES) {
    const spec = COLUMNS[table];
    const known = new Set([...spec.copy, ...spec.people, ...spec.refs, ...spec.leave]);
    const [src, tgt] = await Promise.all([tableColumns(source, table), tableColumns(target, table)]);
    if (!src.size) problems.push(`the source has no table ${table}`);
    if (!tgt.size) problems.push(`the target has no table ${table}`);
    for (const c of src) if (!known.has(c)) problems.push(`${table}.${c} is on the source and this tool does not know it`);
    for (const c of [...spec.copy, ...spec.people, ...spec.refs]) {
      if (src.size && !src.has(c)) problems.push(`${table}.${c} is not on the source`);
      if (tgt.size && !tgt.has(c)) problems.push(`${table}.${c} is not on the target`);
    }
  }
  return problems;
}

/** Everything of Incoming Supplies on the source, as plain rows (no photo bytes). */
async function readSource(client) {
  const q = async (sql) => (await client.query(sql)).rows;
  return {
    truckloads: await q('SELECT * FROM supplier_truckloads ORDER BY id'),
    truckloadKeys: await q('SELECT * FROM supplier_truckload_keys ORDER BY truckload_id, client_key'),
    manifests: await q('SELECT * FROM supplier_load_manifests ORDER BY id'),
    manifestLines: await q('SELECT * FROM supplier_load_manifest_lines ORDER BY id'),
    deliveries: await q('SELECT * FROM supplier_deliveries ORDER BY id'),
    items: await q('SELECT * FROM supplier_delivery_items ORDER BY id'),
    empties: await q('SELECT * FROM supplier_delivery_empties ORDER BY id'),
    returnedEmpties: await q('SELECT * FROM supplier_delivery_returned_empties ORDER BY id'),
    photos: await q(`SELECT p.*, EXISTS (SELECT 1 FROM paper_photo_bytes b WHERE b.photo_id = p.id) AS in_database
                       FROM paper_photos p ORDER BY p.id`),
    sets: await q('SELECT * FROM paper_photo_sets ORDER BY id'),
    setPages: await q('SELECT * FROM paper_photo_set_pages ORDER BY set_id, page_order, photo_id'),
    calls: await q("SELECT * FROM second_reader_calls WHERE outcome = 'read' AND photo_id IS NOT NULL ORDER BY id"),
    products: await q('SELECT id, sku, name FROM products'),
    users: await q('SELECT id, email FROM users'),
  };
}

/** What the target already has, as far as the copy needs to know. */
async function readTarget(client) {
  const q = async (sql) => (await client.query(sql)).rows;
  return {
    products: await q('SELECT id, sku FROM products WHERE sku IS NOT NULL'),
    users: await q('SELECT id, email FROM users'),
    deliveries: await q(`SELECT id, truckload_id, delivery_no, delivery_no_key, voided_at, request_key
                           FROM supplier_deliveries
                          WHERE delivery_no_key IS NOT NULL OR request_key IS NOT NULL`),
    truckloadKeys: await q('SELECT client_key, truckload_id FROM supplier_truckload_keys'),
    manifestKeys: await q('SELECT request_key FROM supplier_load_manifests WHERE request_key IS NOT NULL'),
    photoShas: await q('SELECT id, sha256 FROM paper_photos'),
    setKeys: await q('SELECT client_key FROM paper_photo_sets'),
  };
}

// ── The plan ──────────────────────────────────────────────────────────────────

const lower = (s) => String(s || '').trim().toLowerCase();

/**
 * What to copy, worked out from the two sides' rows alone (no database access).
 * @returns the plan: rows to insert keyed by source id, what is skipped and why, the
 *   SKUs and people missing on the target, and `blockers` (non-empty = no write).
 */
function buildPlan(src, tgt) {
  const plan = {
    truckloads: [], // { src }: copied as new truckloads (an SIV joining one the target has is in `deliveries`)
    truckloadKeys: [],
    manifests: [],
    manifestLines: [],
    deliveries: [],
    items: [],
    empties: [],
    returnedEmpties: [],
    photos: [],
    sets: [],
    setPages: [],
    calls: [],
    skipped: { deliveries: [], manifests: [], photos: [], sets: [], truckloadsJoined: [] },
    missingSkus: new Map(), // sku (or '(no SKU) <name>') → { name, lines, why }
    missingPeople: new Map(), // email → { fields: Map field → count }
    productMap: new Map(), // source product id → target product id
    blockers: [],
  };

  // People, by email.
  const tgtUserByEmail = new Map(tgt.users.map((u) => [lower(u.email), u.id]));
  const srcEmail = new Map(src.users.map((u) => [u.id, u.email]));
  plan.personFor = (srcUserId, field) => {
    if (srcUserId == null) return null;
    const email = srcEmail.get(srcUserId);
    const id = email ? tgtUserByEmail.get(lower(email)) : undefined;
    if (id) return id;
    const key = email || `(user ${srcUserId}, no such user on the source)`;
    const m = plan.missingPeople.get(key) || { fields: new Map() };
    m.fields.set(field, (m.fields.get(field) || 0) + 1);
    plan.missingPeople.set(key, m);
    return null;
  };

  // Products, by SKU.
  const tgtProductBySku = new Map();
  for (const p of tgt.products) tgtProductBySku.set(String(p.sku).trim(), [...(tgtProductBySku.get(String(p.sku).trim()) || []), p.id]);
  const srcProduct = new Map(src.products.map((p) => [p.id, p]));
  const productFor = (srcProductId) => {
    const p = srcProduct.get(srcProductId);
    const sku = p?.sku ? String(p.sku).trim() : '';
    const ids = sku ? tgtProductBySku.get(sku) : null;
    if (ids && ids.length === 1) { plan.productMap.set(srcProductId, ids[0]); return ids[0]; }
    const key = sku || `(no SKU) ${p?.name || `product ${srcProductId}`}`;
    const m = plan.missingSkus.get(key) || { name: p?.name || null, lines: 0, why: ids?.length > 1 ? 'more than one product' : 'not on the target' };
    m.lines += 1;
    plan.missingSkus.set(key, m);
    return null;
  };

  // SIVs the target already has: the same Delivery No (live with live; voided with the
  // same voided time), or the same retry key.
  const tgtLiveByKey = new Map();
  const tgtVoidedByKey = new Map();
  const tgtByRequestKey = new Map();
  for (const d of tgt.deliveries) {
    if (d.delivery_no_key && !d.voided_at) tgtLiveByKey.set(d.delivery_no_key, d);
    if (d.delivery_no_key && d.voided_at) tgtVoidedByKey.set(`${d.delivery_no_key}|${d.voided_at}`, d);
    if (d.request_key) tgtByRequestKey.set(d.request_key, d);
  }
  const existingDelivery = (d) => (d.request_key && tgtByRequestKey.get(d.request_key))
    || (d.delivery_no_key && !d.voided_at && tgtLiveByKey.get(d.delivery_no_key))
    || (d.delivery_no_key && d.voided_at && tgtVoidedByKey.get(`${d.delivery_no_key}|${d.voided_at}`))
    || null;

  const deliveriesOf = new Map();
  for (const d of src.deliveries) deliveriesOf.set(d.truckload_id, [...(deliveriesOf.get(d.truckload_id) || []), d]);
  const keysOf = new Map();
  for (const k of src.truckloadKeys) keysOf.set(k.truckload_id, [...(keysOf.get(k.truckload_id) || []), k]);
  const tgtTruckloadByKey = new Map(tgt.truckloadKeys.map((k) => [k.client_key, k.truckload_id]));
  const tgtManifestKeys = new Set(tgt.manifestKeys.map((m) => m.request_key));

  const newTruckloads = new Set(); // source ids copied as new truckloads
  const copiedDeliveries = new Set(); // source ids copied

  for (const t of src.truckloads) {
    const sivs = deliveriesOf.get(t.id) || [];
    const existing = sivs.map((d) => ({ d, on: existingDelivery(d) }));
    for (const { d, on } of existing) {
      if (on) plan.skipped.deliveries.push({ src: d, targetId: on.id, delivery_no: d.delivery_no });
    }
    const toCopy = existing.filter((x) => !x.on).map((x) => x.d);

    // Which truckload on the target: one this copy made before (its key), else the one
    // holding an SIV of it the target already has, else a new one.
    const byKey = (keysOf.get(t.id) || []).map((k) => tgtTruckloadByKey.get(k.client_key)).find(Boolean);
    const byDelivery = existing.find((x) => x.on)?.on.truckload_id;
    const targetId = byKey || byDelivery || null;
    if (targetId) {
      if (toCopy.length) plan.skipped.truckloadsJoined.push({ src: t, targetId, sivs: toCopy.length });
    } else {
      newTruckloads.add(t.id);
      plan.truckloads.push({ src: t });
      for (const k of keysOf.get(t.id) || []) plan.truckloadKeys.push({ src: k });
    }
    for (const d of toCopy) {
      copiedDeliveries.add(d.id);
      plan.deliveries.push({ src: d, truckload: targetId ? { existing: targetId } : { copied: t.id } });
    }
  }

  // Load manifests: with a truckload copied whole. Of a truckload the target already has,
  // none (the target's own stands).
  const copiedManifests = new Set();
  for (const m of src.manifests) {
    if (!newTruckloads.has(m.truckload_id)) {
      plan.skipped.manifests.push({ src: m, why: 'its truckload is already on the target' });
    } else if (m.request_key && tgtManifestKeys.has(m.request_key)) {
      plan.skipped.manifests.push({ src: m, why: 'already on the target' });
    } else {
      copiedManifests.add(m.id);
      plan.manifests.push({ src: m });
    }
  }
  for (const l of src.manifestLines) if (copiedManifests.has(l.manifest_id)) plan.manifestLines.push({ src: l });

  for (const i of src.items) {
    if (!copiedDeliveries.has(i.delivery_id)) continue;
    plan.items.push({ src: i, productId: productFor(i.product_id) });
  }
  for (const e of src.empties) if (copiedDeliveries.has(e.delivery_id)) plan.empties.push({ src: e });
  for (const e of src.returnedEmpties) if (copiedDeliveries.has(e.delivery_id)) plan.returnedEmpties.push({ src: e });

  // Photo sets ("To enter"), by their device key.
  const tgtSetKeys = new Set(tgt.setKeys.map((s) => s.client_key));
  const copiedSets = new Set();
  for (const s of src.sets) {
    if (tgtSetKeys.has(s.client_key)) plan.skipped.sets.push({ src: s, why: 'already on the target' });
    else { copiedSets.add(s.id); plan.sets.push({ src: s }); }
  }
  const setsOfPhoto = new Map();
  for (const p of src.setPages) setsOfPhoto.set(p.photo_id, [...(setsOfPhoto.get(p.photo_id) || []), p.set_id]);

  // Photos: of a copied SIV, of a truckload copied whole (its load manifest's pages), or
  // in a copied set. Never one the target already has (the same photo, by SHA-256).
  const tgtPhotoBySha = new Map(tgt.photoShas.map((p) => [p.sha256, p.id]));
  const copiedPhotos = new Set();
  for (const p of src.photos) {
    const ofDelivery = p.delivery_id != null && copiedDeliveries.has(p.delivery_id);
    const ofTruckload = p.truckload_id != null && newTruckloads.has(p.truckload_id);
    const inSet = (setsOfPhoto.get(p.id) || []).some((id) => copiedSets.has(id));
    let why = null;
    if (tgtPhotoBySha.has(p.sha256)) why = 'already on the target';
    else if (!ofDelivery && !ofTruckload && !inSet) {
      why = (p.delivery_id == null && p.truckload_id == null && !setsOfPhoto.has(p.id))
        ? 'belongs to no SIV, truckload or photo set'
        : 'belongs to an entry the target already has';
    }
    if (why) { plan.skipped.photos.push({ src: p, why }); continue; }
    copiedPhotos.add(p.id);
    plan.photos.push({ src: p, delivery: ofDelivery ? p.delivery_id : null, truckload: ofTruckload ? p.truckload_id : null });
  }
  for (const sp of src.setPages) {
    if (copiedSets.has(sp.set_id) && copiedPhotos.has(sp.photo_id)) plan.setPages.push({ src: sp });
  }
  for (const c of src.calls) if (copiedPhotos.has(c.photo_id)) plan.calls.push({ src: c });

  if (plan.missingSkus.size) {
    plan.blockers.push(`${plan.missingSkus.size} product SKU(s) the SIV lines need are not on the target`);
  }
  return plan;
}

// ── The photos' bytes ─────────────────────────────────────────────────────────

/** Check fetched bytes against the photo's row; throws on a mismatch. */
function checkPhotoBytes(photo, bytes) {
  if (!Buffer.isBuffer(bytes) || !bytes.length) throw new Error(`photo ${photo.id}: no bytes`);
  if (bytes.length !== Number(photo.size_bytes)) {
    throw new Error(`photo ${photo.id}: ${bytes.length} bytes arrived, its row says ${photo.size_bytes}`);
  }
  // A shrunk photo keeps the SHA-256 of the photo as it was first sent (migration 062).
  if (photo.shrink_state !== 'shrunk' && sha256(bytes) !== photo.sha256) {
    throw new Error(`photo ${photo.id}: the bytes that arrived are not the photo its row names`);
  }
}

/**
 * Signs in to the source server and reads photos through its API. The password is used
 * for the one sign-in and dropped; the session is signed out at close().
 */
async function apiPhotoReader({ baseUrl, email, password, fetchImpl = globalThis.fetch }) {
  let base;
  try { base = new URL(baseUrl); } catch { throw new Error('SOURCE_API_URL is not an address'); }
  if (!/^https?:$/.test(base.protocol)) throw new Error('SOURCE_API_URL must be an http(s) address');
  const url = (p) => new URL(p, base).toString();
  // 'dev' is the version the server lets through whatever its minimum app version is.
  const headers = { 'X-App-Version': 'dev' };
  const res = await fetchImpl(url('/api/v1/auth/login'), {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (!res.ok) throw new Error(`Signing in to the source server did not work (${res.status})`);
  const { token } = await res.json();
  if (!token) throw new Error('The source server signed in but gave no token');
  const auth = { ...headers, Authorization: `Bearer ${token}` };
  return {
    async get(photoId) {
      const r = await fetchImpl(url(`/api/v1/incoming/photos/${photoId}`), { headers: auth });
      if (!r.ok) throw new Error(`photo ${photoId}: the source server answered ${r.status}`);
      return Buffer.from(await r.arrayBuffer());
    },
    async close() {
      await fetchImpl(url('/api/v1/auth/logout'), { method: 'POST', headers: auth }).catch(() => {});
    },
  };
}

/**
 * The bytes of every photo the plan copies (a removed one has none): from the source
 * database when they are there, else from `reader` (the source server). Each is checked.
 */
async function fetchPhotoBytes(source, plan, reader) {
  const out = new Map();
  for (const { src: p } of plan.photos) {
    if (p.removed_at) continue;
    let bytes;
    if (p.in_database) {
      bytes = (await source.query('SELECT bytes FROM paper_photo_bytes WHERE photo_id = $1', [p.id])).rows[0]?.bytes;
    } else {
      if (!reader) throw new Error('Photos are in the source\'s R2 store and no source server to read them was given (SOURCE_API_URL)');
      bytes = await reader.get(p.id);
    }
    checkPhotoBytes(p, bytes);
    out.set(p.id, bytes);
  }
  return out;
}

// ── Writing ───────────────────────────────────────────────────────────────────

async function allocateIds(client, table, n) {
  if (!n) return [];
  const { rows } = await client.query(
    `SELECT nextval(pg_get_serial_sequence($1, 'id'))::int AS id FROM generate_series(1, $2)`, [table, n]);
  return rows.map((r) => r.id);
}

/** One INSERT for all of a table's rows, with the ids already chosen. */
async function insertRows(client, table, rows) {
  if (!rows.length) return;
  const cols = Object.keys(rows[0]);
  const list = cols.map((c) => `"${c}"`).join(', ');
  await client.query(
    `INSERT INTO ${table} (${list}) SELECT ${list} FROM json_populate_recordset(NULL::${table}, $1::json)`,
    [JSON.stringify(rows)]);
}

/** A row for `table`: its copied columns, its people mapped, plus `extra`. */
function rowFor(plan, table, src, extra) {
  const spec = COLUMNS[table];
  const row = {};
  for (const c of spec.copy) row[c] = src[c] ?? null;
  for (const c of spec.people) row[c] = plan.personFor(src[c], `${table}.${c}`);
  return { ...row, ...extra };
}

/**
 * Write the plan on the target, inside the caller's transaction. Returns the list of
 * every row added, table by table. Touches no product, no stock and no stock history.
 */
async function writePlan(client, plan, bytesByPhoto, { recomputeSignature } = {}) {
  const added = Object.fromEntries([...TABLES, 'paper_photo_bytes'].map((t) => [t, []]));
  const ids = async (table, list) => {
    const got = await allocateIds(client, table, list.length);
    list.forEach((x, i) => { x.newId = got[i]; });
    added[table].push(...got);
  };

  // People are mapped as rows are built; reset what an earlier pass of the same plan noted.
  plan.missingPeople.clear();

  await ids('supplier_truckloads', plan.truckloads);
  const truckloadId = new Map(plan.truckloads.map((x) => [x.src.id, x.newId]));
  await insertRows(client, 'supplier_truckloads', plan.truckloads.map((x) => rowFor(plan, 'supplier_truckloads', x.src, { id: x.newId })));

  await insertRows(client, 'supplier_truckload_keys', plan.truckloadKeys.map((x) => rowFor(plan, 'supplier_truckload_keys', x.src, { truckload_id: truckloadId.get(x.src.truckload_id) })));
  added.supplier_truckload_keys.push(...plan.truckloadKeys.map((x) => x.src.client_key));

  await ids('supplier_load_manifests', plan.manifests);
  const manifestId = new Map(plan.manifests.map((x) => [x.src.id, x.newId]));
  await insertRows(client, 'supplier_load_manifests', plan.manifests.map((x) => rowFor(plan, 'supplier_load_manifests', x.src, { id: x.newId, truckload_id: truckloadId.get(x.src.truckload_id) })));
  await ids('supplier_load_manifest_lines', plan.manifestLines);
  await insertRows(client, 'supplier_load_manifest_lines', plan.manifestLines.map((x) => rowFor(plan, 'supplier_load_manifest_lines', x.src, { id: x.newId, manifest_id: manifestId.get(x.src.manifest_id) })));

  await ids('supplier_deliveries', plan.deliveries);
  const deliveryId = new Map(plan.deliveries.map((x) => [x.src.id, x.newId]));
  await insertRows(client, 'supplier_deliveries', plan.deliveries.map((x) => rowFor(plan, 'supplier_deliveries', x.src, {
    id: x.newId,
    truckload_id: x.truckload.existing || truckloadId.get(x.truckload.copied),
  })));

  for (const [key, table] of [['items', 'supplier_delivery_items'], ['empties', 'supplier_delivery_empties'], ['returnedEmpties', 'supplier_delivery_returned_empties']]) {
    await ids(table, plan[key]);
    await insertRows(client, table, plan[key].map((x) => rowFor(plan, table, x.src, {
      id: x.newId,
      delivery_id: deliveryId.get(x.src.delivery_id),
      ...(table === 'supplier_delivery_items' ? { product_id: x.productId } : {}),
    })));
  }

  // A Complete truckload keeps what its check compared when it was confirmed; that names
  // its SIVs by id, so it is worked out again over the new ids — only when it still held
  // on the source (a stale one is copied as it was).
  if (recomputeSignature) {
    for (const x of plan.truckloads) {
      if (x.src.status !== 'complete' || !x.src.confirmed_signature) continue;
      const fresh = await recomputeSignature(x);
      if (fresh) await client.query('UPDATE supplier_truckloads SET confirmed_signature = $2 WHERE id = $1', [x.newId, fresh]);
    }
  }

  await ids('paper_photos', plan.photos);
  const photoId = new Map(plan.photos.map((x) => [x.src.id, x.newId]));
  await insertRows(client, 'paper_photos', plan.photos.map((x) => rowFor(plan, 'paper_photos', x.src, {
    id: x.newId,
    delivery_id: x.delivery == null ? null : deliveryId.get(x.delivery),
    truckload_id: x.truckload == null ? null : truckloadId.get(x.truckload),
  })));
  for (const x of plan.photos) {
    const bytes = bytesByPhoto.get(x.src.id);
    if (!bytes) {
      if (x.src.removed_at) continue;
      throw new Error(`photo ${x.src.id}: its bytes were not read`);
    }
    await client.query('INSERT INTO paper_photo_bytes (photo_id, bytes) VALUES ($1, $2)', [x.newId, bytes]);
    added.paper_photo_bytes.push(x.newId);
  }

  await ids('paper_photo_sets', plan.sets);
  const setId = new Map(plan.sets.map((x) => [x.src.id, x.newId]));
  await insertRows(client, 'paper_photo_sets', plan.sets.map((x) => rowFor(plan, 'paper_photo_sets', x.src, { id: x.newId })));
  await insertRows(client, 'paper_photo_set_pages', plan.setPages.map((x) => rowFor(plan, 'paper_photo_set_pages', x.src, {
    set_id: setId.get(x.src.set_id), photo_id: photoId.get(x.src.photo_id),
  })));
  added.paper_photo_set_pages.push(...plan.setPages.map((x) => [setId.get(x.src.set_id), photoId.get(x.src.photo_id)]));

  await ids('second_reader_calls', plan.calls);
  await insertRows(client, 'second_reader_calls', plan.calls.map((x) => rowFor(plan, 'second_reader_calls', x.src, {
    id: x.newId, photo_id: photoId.get(x.src.photo_id),
  })));

  return added;
}

// ── Counting, for the report and the proof ────────────────────────────────────

/** Row counts of every table the copy writes, plus the photos and the stock. */
async function counts(client) {
  const { rows: [r] } = await client.query(`
    SELECT (SELECT count(*) FROM supplier_truckloads)::int                     AS truckloads,
           (SELECT count(*) FROM supplier_truckloads WHERE voided_at IS NULL)::int AS truckloads_live,
           (SELECT count(*) FROM supplier_load_manifests)::int                 AS manifests,
           (SELECT count(*) FROM supplier_load_manifest_lines)::int            AS manifest_lines,
           (SELECT count(*) FROM supplier_deliveries)::int                     AS sivs,
           (SELECT count(*) FROM supplier_deliveries WHERE voided_at IS NULL)::int AS sivs_live,
           (SELECT count(*) FROM supplier_delivery_items)::int                 AS siv_lines,
           (SELECT count(*) FROM supplier_delivery_empties)::int               AS empties_rows,
           (SELECT count(*) FROM supplier_delivery_returned_empties)::int      AS returns_rows,
           (SELECT count(*) FROM supplier_deliveries WHERE reported_at IS NOT NULL)::int AS sivs_reported,
           (SELECT count(*) FROM paper_photos)::int                            AS photos,
           (SELECT count(*) FROM paper_photo_sets)::int                        AS photo_sets,
           (SELECT count(*) FROM paper_photo_sets WHERE closed_at IS NULL)::int AS photo_sets_open,
           (SELECT count(*) FROM second_reader_calls WHERE outcome = 'read' AND photo_id IS NOT NULL)::int AS readings,
           (SELECT COALESCE(sum(current_stock), 0)::text FROM products)          AS stock_total,
           (SELECT count(*) FROM inventory_audit_logs)::int                    AS stock_history_rows`);
  return r;
}

// ── The report ────────────────────────────────────────────────────────────────

function report(plan, { write }) {
  const lines = [];
  const n = (k) => plan[k].length;
  lines.push(write ? 'Copied to the target:'
    : `Would copy to the target (nothing is written ${plan.blockers.length ? 'until the problems below are fixed' : 'without --write'}):`);
  lines.push(`  truckloads            ${n('truckloads')}  (with ${n('truckloadKeys')} device key(s))`);
  lines.push(`  load manifests        ${n('manifests')}  (${n('manifestLines')} line(s))`);
  lines.push(`  SIVs                  ${n('deliveries')}  (${plan.deliveries.filter((x) => x.src.voided_at).length} voided, ${plan.deliveries.filter((x) => x.src.reported_at).length} reported)`);
  lines.push(`  SIV lines             ${n('items')}`);
  lines.push(`  EMPTIES rows          ${n('empties')}`);
  lines.push(`  Returns (empties back) ${n('returnedEmpties')}`);
  lines.push(`  paper photos          ${n('photos')}  (${plan.photos.filter((x) => !x.src.in_database && !x.src.removed_at).length} read through the source server, ${plan.photos.filter((x) => x.src.in_database).length} from the source database, ${plan.photos.filter((x) => x.src.removed_at).length} removed, row only)`);
  lines.push(`  photo sets            ${n('sets')}  (${plan.sets.filter((x) => !x.src.closed_at).length} still open in To enter; ${n('setPages')} page(s))`);
  lines.push(`  second readings       ${n('calls')}`);
  lines.push('  stock                 none: no product\'s stock and no stock history is touched');

  if (plan.skipped.deliveries.length) {
    lines.push(`SIVs the target already has (skipped, never replaced): ${plan.skipped.deliveries.length}`);
    for (const s of plan.skipped.deliveries) lines.push(`  Delivery No ${s.delivery_no || '(none)'}${s.src.voided_at ? ' (voided)' : ''}`);
  }
  if (plan.skipped.truckloadsJoined.length) {
    lines.push(`Truckloads the target already has, given only their missing SIVs: ${plan.skipped.truckloadsJoined.length}`);
  }
  if (plan.skipped.manifests.length) {
    lines.push(`Load manifests not copied: ${plan.skipped.manifests.length}`);
    for (const s of plan.skipped.manifests) lines.push(`  Shipment ${s.src.shipment_no}: ${s.why}`);
  }
  if (plan.skipped.photos.length) {
    lines.push(`Photos not copied: ${plan.skipped.photos.length}`);
    const why = new Map();
    for (const s of plan.skipped.photos) why.set(s.why, (why.get(s.why) || 0) + 1);
    for (const [w, c] of why) lines.push(`  ${c}: ${w}`);
  }
  if (plan.skipped.sets.length) lines.push(`Photo sets already on the target: ${plan.skipped.sets.length}`);

  if (plan.missingSkus.size) {
    lines.push(`SKUs not on the target (the copy is NOT written until each is there): ${plan.missingSkus.size}`);
    for (const [sku, m] of plan.missingSkus) lines.push(`  ${sku}${m.name ? ` (${m.name})` : ''}: ${m.lines} SIV line(s); ${m.why}`);
  } else if (plan.productMap.size) {
    lines.push(`SKUs: all ${plan.productMap.size} found on the target`);
  }
  if (plan.missingPeople.size) {
    lines.push(`People not on the target (left empty on the copied rows): ${plan.missingPeople.size}`);
    for (const [email, m] of plan.missingPeople) {
      lines.push(`  ${email}: ${[...m.fields].map(([f, c]) => `${c} × ${f}`).join(', ')}`);
    }
  } else if (rowsToAdd(plan)) {
    lines.push('People: everyone found on the target');
  }
  if (!rowsToAdd(plan)) lines.push('Nothing new to copy: the target already has every entry. Nothing was written.');
  return lines.join('\n');
}

/** Note every person missing, by building the rows once without writing them. */
function notePeople(plan) {
  plan.missingPeople.clear();
  const each = (key, table) => plan[key].forEach((x) => rowFor(plan, table, x.src, {}));
  each('truckloads', 'supplier_truckloads');
  each('manifests', 'supplier_load_manifests');
  each('deliveries', 'supplier_deliveries');
  each('photos', 'paper_photos');
  each('sets', 'paper_photo_sets');
  each('calls', 'second_reader_calls');
}

// ── The copy, start to end ────────────────────────────────────────────────────

const PLANNED = ['truckloads', 'truckloadKeys', 'manifests', 'manifestLines', 'deliveries', 'items', 'empties',
  'returnedEmpties', 'photos', 'sets', 'setPages', 'calls'];

/** How many rows the plan would add, all kinds together. */
const rowsToAdd = (plan) => PLANNED.reduce((n, k) => n + plan[k].length, 0);

/**
 * Plan (and with `write`, do) the copy between two connected clients. `photoReader`
 * is asked for once, only when a photo has to come through the source server.
 * @returns {{ plan, added, report, before, after }}
 */
async function runCopy({ source, target, write = false, photoReader = null, onListReady = null }) {
  await openSourceReadOnly(source);
  try {
    const columnProblems = await checkColumns(source, target);
    if (columnProblems.length) throw new Error(`The two databases are not the shape this tool copies:\n  ${columnProblems.join('\n  ')}`);

    const src = await readSource(source);
    const { truckloadCheck } = require('../src/lib/truckloads');
    const sourceSignature = new Map();
    for (const t of src.truckloads) {
      if (t.status === 'complete' && t.confirmed_signature) {
        sourceSignature.set(t.id, (await truckloadCheck(source, t.id)).signature);
      }
    }

    // A first plan, read-only on the target, to know which photos to fetch.
    await target.query('BEGIN TRANSACTION READ ONLY');
    let plan;
    try {
      plan = buildPlan(src, await readTarget(target));
      notePeople(plan);
    } finally {
      await target.query('ROLLBACK');
    }
    const before = await counts(target);
    if (!write || plan.blockers.length || !rowsToAdd(plan)) {
      const wrote = write && !plan.blockers.length; // a write with nothing new to add
      return { plan, added: null, before, after: before, report: report(plan, { write: wrote }) };
    }

    const needsServer = plan.photos.some((x) => !x.src.in_database && !x.src.removed_at);
    const reader = needsServer ? await photoReader() : null;
    let bytes;
    try {
      bytes = await fetchPhotoBytes(source, plan, reader);
    } finally {
      if (reader) await reader.close();
    }

    await target.query('BEGIN');
    try {
      // Planned again inside the write: the target may have moved while photos arrived.
      const again = buildPlan(src, await readTarget(target));
      const missing = again.photos.filter((x) => !x.src.removed_at && !bytes.has(x.src.id));
      if (again.blockers.length || missing.length) {
        throw new Error('The target changed while the photos were read; nothing was written. Run the copy again.');
      }
      const added = await writePlan(target, again, bytes, {
        recomputeSignature: async (x) => {
          const held = sourceSignature.get(x.src.id) === x.src.confirmed_signature;
          return held ? (await truckloadCheck(target, x.newId)).signature : null;
        },
      });
      if (onListReady) await onListReady(added, false);
      await target.query('COMMIT');
      if (onListReady) await onListReady(added, true);
      const after = await counts(target);
      return { plan: again, added, before, after, report: report(again, { write: true }) };
    } catch (err) {
      await target.query('ROLLBACK').catch(() => {});
      throw err;
    }
  } finally {
    await source.query('ROLLBACK').catch(() => {});
  }
}

// ── Undo, by the list ─────────────────────────────────────────────────────────

/**
 * Delete the rows a list names, in one transaction. Refuses, deleting nothing, when stock
 * history names a listed SIV (stock moved for it on the target since) or when a row the
 * list does not name still points at a listed one.
 */
async function runUndo({ target, list, write = false }) {
  const rows = list.rows || {};
  const idsOf = (t) => (rows[t] || []).filter((x) => Number.isInteger(x));
  await target.query(write ? 'BEGIN' : 'BEGIN TRANSACTION READ ONLY');
  try {
    const deliveries = idsOf('supplier_deliveries');
    const { rows: [h] } = await target.query(
      'SELECT count(*)::int AS n FROM inventory_audit_logs WHERE related_delivery_id = ANY($1::int[])', [deliveries]);
    if (h.n) throw new Error(`Stock history names ${h.n} time(s) an SIV this list added: stock moved for it on the target. Nothing was deleted.`);
    const { rows: [r2] } = await target.query(
      'SELECT count(*)::int AS n FROM paper_photos WHERE id = ANY($1::int[]) AND store_key IS NOT NULL', [idsOf('paper_photos')]);

    // Without --write the same rows are only counted.
    const deleted = {};
    for (const table of UNDO_ORDER) {
      let where;
      let params;
      if (table === 'paper_photo_set_pages') {
        const pairs = (rows[table] || []).filter((p) => Array.isArray(p) && p.length === 2);
        where = '(set_id, photo_id) IN (SELECT * FROM unnest($1::int[], $2::int[]))';
        params = [pairs.map((p) => p[0]), pairs.map((p) => p[1])];
      } else if (table === 'supplier_truckload_keys') {
        where = 'client_key = ANY($1::text[])';
        params = [(rows[table] || []).map(String)];
      } else if (table === 'paper_photo_bytes') {
        where = 'photo_id = ANY($1::int[])';
        params = [idsOf(table)];
      } else {
        where = 'id = ANY($1::int[])';
        params = [idsOf(table)];
      }
      if (write) {
        deleted[table] = (await target.query(`DELETE FROM ${table} WHERE ${where}`, params)).rowCount;
      } else {
        deleted[table] = (await target.query(`SELECT count(*)::int AS n FROM ${table} WHERE ${where}`, params)).rows[0].n;
      }
    }
    await target.query(write ? 'COMMIT' : 'ROLLBACK');
    return { deleted, photosInR2: r2.n };
  } catch (err) {
    await target.query('ROLLBACK').catch(() => {});
    if (err.code === '23503') {
      throw new Error(`A row the list does not name still points at one it does (${err.table || 'a table'}): something was added to a copied entry on the target. Nothing was deleted.`);
    }
    throw err;
  }
}

// ── The command line ──────────────────────────────────────────────────────────

function parseArgs(argv) {
  const out = { write: false, list: null, undo: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--write') out.write = true;
    else if (a === '--list') out.list = argv[i += 1];
    else if (a === '--undo') out.undo = argv[i += 1];
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  return out;
}

/** Ask on the terminal; `hidden` echoes nothing. Without a terminal, reads a line of stdin. */
function ask(question, { hidden = false } = {}) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY });
    if (hidden && process.stdin.isTTY) {
      rl._writeToOutput = (s) => { if (s.startsWith(question)) rl.output.write(question); };
    }
    rl.question(question, (answer) => {
      rl.close();
      if (hidden && process.stdin.isTTY) process.stdout.write('\n');
      resolve(answer);
    });
  });
}

const USAGE = `Usage:
  SOURCE_DATABASE_URL=… TARGET_DATABASE_URL=… [SOURCE_API_URL=…] [SOURCE_API_EMAIL=…] \\
    node server/scripts/copy-staging-entries.js [--write] [--list <file>]
  TARGET_DATABASE_URL=… node server/scripts/copy-staging-entries.js --undo <list file> [--write]`;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { console.log(USAGE); return; }
  const targetUrl = process.env.TARGET_DATABASE_URL;
  if (!targetUrl) throw new Error(`TARGET_DATABASE_URL is required.\n${USAGE}`);
  urlParts(targetUrl);

  if (args.undo) {
    const list = JSON.parse(fs.readFileSync(args.undo, 'utf8'));
    if (list.tool !== TOOL || !list.committed) throw new Error('That file is not a committed list written by this tool');
    const target = await connect(targetUrl);
    try {
      const out = await runUndo({ target, list, write: args.write });
      console.log(args.write ? 'Deleted from the target:' : 'Would delete from the target (nothing is deleted without --write):');
      for (const [t, n] of Object.entries(out.deleted)) console.log(`  ${t.padEnd(36)} ${n}`);
      if (out.photosInR2) console.log(`  ${out.photosInR2} of the photos had moved to the target's R2 store; their objects stay in the bucket.`);
    } finally {
      await target.end();
    }
    return;
  }

  const sourceUrl = process.env.SOURCE_DATABASE_URL;
  if (!sourceUrl) throw new Error(`SOURCE_DATABASE_URL is required.\n${USAGE}`);
  if (sameDatabaseAddress(sourceUrl, targetUrl)) throw new Error('SOURCE_DATABASE_URL and TARGET_DATABASE_URL name the same database. Nothing was done.');

  const source = await connect(sourceUrl);
  const target = await connect(targetUrl);
  try {
    const [a, b] = await Promise.all([databaseIdentity(source), databaseIdentity(target)]);
    if (a.system && b.system && a.system === b.system && a.db === b.db) {
      throw new Error('The source and the target are the same database. Nothing was done.');
    }
    const listPath = path.resolve(args.list || `copied-staging-entries-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    const photoReader = async () => {
      if (!process.env.SOURCE_API_URL) throw new Error('Photos are in the source\'s R2 store: SOURCE_API_URL (the source server) is required to read them');
      const email = process.env.SOURCE_API_EMAIL || await ask('Sign in to the source server. Email: ');
      const password = await ask('Password (not shown, not kept): ', { hidden: true });
      return apiPhotoReader({ baseUrl: process.env.SOURCE_API_URL, email, password });
    };
    const out = await runCopy({
      source, target, write: args.write, photoReader,
      onListReady: async (added, committed) => {
        fs.writeFileSync(listPath, `${JSON.stringify({ tool: TOOL, written_at: new Date().toISOString(), committed, rows: added }, null, 2)}\n`);
      },
    });
    console.log(out.report);
    if (out.plan.blockers.length) {
      console.log(`\nNOT WRITTEN: ${out.plan.blockers.join('; ')}.`);
      process.exitCode = 2;
    } else if (args.write && out.added) {
      console.log(`\nThe list of every row added: ${listPath}`);
      console.log(`Target before → after: truckloads ${out.before.truckloads} → ${out.after.truckloads}, SIVs ${out.before.sivs} → ${out.after.sivs}, SIV lines ${out.before.siv_lines} → ${out.after.siv_lines}, Returns ${out.before.returns_rows} → ${out.after.returns_rows}, photos ${out.before.photos} → ${out.after.photos}; stock total ${out.before.stock_total} → ${out.after.stock_total}, stock history rows ${out.before.stock_history_rows} → ${out.after.stock_history_rows}`);
    }
  } finally {
    await Promise.all([source.end().catch(() => {}), target.end().catch(() => {})]);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}

module.exports = {
  COLUMNS, buildPlan, checkPhotoBytes, apiPhotoReader, runCopy, runUndo, counts, sameDatabaseAddress,
  checkColumns, readSource, readTarget, connect,
};
