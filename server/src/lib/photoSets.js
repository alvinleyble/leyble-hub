// "To enter": the photo sets waiting to be entered (migration 071, ADR 0026).
//
// "+ New SIV" → Camera or Gallery does not read anything on the device that takes the
// photos. Each go of photos is one set here, which every device lists; the device takes
// each photo up as soon as it is taken or chosen (POST /incoming/photos with set_id).
// Whoever enters opens the set from "To enter": that device holds it, downloads its
// photos, reads them and reviews and confirms as before. A set closes when that device
// has finished with it ('entered') or it is thrown away ('thrown').
//
// One rule keeps a set from being confirmed twice from two devices: a set is held by the
// one device that opened it (holder_device). Another device cannot open it while it is
// held — only take it over, on purpose, which the holder then learns the next time it
// reaches the server (its Confirm is stopped, its copy closed). A device that holds a
// set and is offline still confirms what it holds; the server's own refusal of a second
// live SIV with the same Delivery No is what stands behind that one case.
//
// A set is still arriving while fewer of its photos are on the server than the device
// that takes them said it has (photo_count, migration 072): no other device opens it
// until they are all in. A set with no count said (an older app) opens as before.
//
// The devices read a waiting set ahead, before anyone opens it (client offline/readAhead.js).
// A paper of it that is an SIV already entered, nothing in doubt, is taken out of the set
// without asking (dropEntered, migration 075); a set left with nothing closes.
//
// The photos of a set are ordinary paper photos (paperPhotos.js): kind 'page' until the
// device that reads them says which paper each one is. A photo linked to an SIV or a
// truckload is never thrown away from here.

const store = require('./paperPhotoStore');
const entered = require('./enteredDuplicate');

const CLIENT_KEY = /^[A-Za-z0-9_-]{8,100}$/;
const DEVICE_KEY = /^[A-Za-z0-9_-]{8,100}$/;

const cleanKey = (v, re) => (typeof v === 'string' && re.test(v) ? v : null);
const setKey = (v) => cleanKey(v, CLIENT_KEY);
const deviceKey = (v) => cleanKey(v, DEVICE_KEY);

/** A device's time, never later than the server's. */
function takenAt(v, now = new Date()) {
  const d = v ? new Date(v) : null;
  if (!d || Number.isNaN(d.getTime())) return now;
  return d > now ? now : d;
}

const SET_COLUMNS = `s.id, s.client_key, s.taken_at, s.created_at, s.created_by, cu.full_name AS created_by_name,
  s.holder_device, s.holder_by, hu.full_name AS holder_by_name, s.held_at, s.closed_at, s.closed_how, s.photo_count,
  s.entered_removed`;
const SET_FROM = `paper_photo_sets s
  LEFT JOIN users cu ON cu.id = s.created_by
  LEFT JOIN users hu ON hu.id = s.holder_by`;

function shape(row, photos = []) {
  return {
    id: row.id,
    client_key: row.client_key,
    taken_at: row.taken_at,
    created_at: row.created_at,
    created_by: row.created_by,
    created_by_name: row.created_by_name || null,
    holder: row.holder_device ? {
      device: row.holder_device, by: row.holder_by, by_name: row.holder_by_name || null, at: row.held_at,
    } : null,
    closed_at: row.closed_at || null,
    closed_how: row.closed_how || null,
    photo_count: row.photo_count ?? null,
    // Papers taken out as already entered (migration 075, dropEntered).
    entered_removed: row.entered_removed ?? 0,
    // Every photo in it counts as arrived, one removed after its days included.
    arriving: row.photo_count != null && photos.length < row.photo_count,
    photos,
  };
}

async function photosOf(q, setIds) {
  if (!setIds.length) return new Map();
  const { rows } = await q.query(
    `SELECT sp.set_id, p.id, sp.page_order, p.kind, p.created_at AS added_at, p.removed_at
       FROM paper_photo_set_pages sp JOIN paper_photos p ON p.id = sp.photo_id
      WHERE sp.set_id = ANY($1::int[])
      ORDER BY sp.set_id, sp.page_order, p.id`, [setIds]);
  const out = new Map(setIds.map((id) => [id, []]));
  for (const r of rows) {
    out.get(r.set_id).push({ id: r.id, order: r.page_order, kind: r.kind, added_at: r.added_at, removed_at: r.removed_at });
  }
  return out;
}

/** One set, with its photos; null when there is none. */
async function getSet(q, id) {
  const { rows: [row] } = await q.query(`SELECT ${SET_COLUMNS} FROM ${SET_FROM} WHERE s.id = $1`, [id]);
  if (!row) return null;
  return shape(row, (await photosOf(q, [row.id])).get(row.id));
}

/** Every set still to enter, the newest taken first, each with its photos in order. */
async function openSets(q) {
  const { rows } = await q.query(
    `SELECT ${SET_COLUMNS} FROM ${SET_FROM} WHERE s.closed_at IS NULL ORDER BY s.taken_at DESC, s.id DESC`);
  const photos = await photosOf(q, rows.map((r) => r.id));
  return rows.map((r) => shape(r, photos.get(r.id)));
}

/** A photo count as sent: a whole number 0–10000, null when not sent; undefined when not one. */
function photoCount(v) {
  if (v == null) return null;
  return Number.isInteger(v) && v >= 0 && v <= 10000 ? v : undefined;
}

/**
 * Start a set, or answer the one already started under this device's key (a retry).
 * `holdDevice`: the device starts it held — a set it was already reading on itself.
 * `count`: how many photos the set has (photo_count); sent again under the same key, it
 * replaces the one said before, while the set is open.
 * @returns {Promise<{ set, created }>}
 */
async function startSet(q, { clientKey, takenAt: at, userId, holdDevice = null, count = null, now = new Date() }) {
  const { rows: [made] } = await q.query(
    `INSERT INTO paper_photo_sets (client_key, taken_at, created_by, holder_device, holder_by, held_at, photo_count)
     VALUES ($1, $2, $3, $4::text, CASE WHEN $4::text IS NULL THEN NULL ELSE $3::int END,
             CASE WHEN $4::text IS NULL THEN NULL ELSE NOW() END, $5::int)
     ON CONFLICT (client_key) DO NOTHING
     RETURNING id`,
    [clientKey, takenAt(at, now), userId || null, holdDevice, count]);
  if (made) return { set: await getSet(q, made.id), created: true };
  const { rows: [had] } = count == null
    ? await q.query('SELECT id FROM paper_photo_sets WHERE client_key = $1', [clientKey])
    : await q.query(
      `UPDATE paper_photo_sets SET photo_count = CASE WHEN closed_at IS NULL THEN $2::int ELSE photo_count END
        WHERE client_key = $1 RETURNING id`, [clientKey, count]);
  return { set: await getSet(q, had.id), created: false };
}

/** The open set a photo may be added to, or why not: { set } | { refuse: 404|409 }. */
async function setForUpload(q, id) {
  const { rows: [s] } = await q.query('SELECT id, closed_at FROM paper_photo_sets WHERE id = $1', [id]);
  if (!s) return { refuse: 404 };
  if (s.closed_at) return { refuse: 409 };
  return { set: s };
}

/** Put a kept photo in a set, at its place in the order. A photo already in it stays where it is. */
async function addPage(q, setId, photoId, order = 0) {
  const n = Number(order);
  await q.query(
    `INSERT INTO paper_photo_set_pages (set_id, photo_id, page_order) VALUES ($1, $2, $3)
     ON CONFLICT (set_id, photo_id) DO NOTHING`,
    [setId, photoId, Number.isInteger(n) && n >= 0 && n < 10000 ? n : 0]);
}

/**
 * Open a set on one device: it holds it from now on. Refused while another device holds
 * it, unless `takeOver`.
 * @returns {Promise<{ set } | { refuse: { status, code, holder? } }>}
 */
async function holdSet(client, id, { device, userId, takeOver = false }) {
  const { rows: [s] } = await client.query(
    'SELECT id, holder_device, closed_at FROM paper_photo_sets WHERE id = $1 FOR UPDATE', [id]);
  if (!s) return { refuse: { status: 404, code: 'not_found' } };
  if (s.closed_at) return { refuse: { status: 409, code: 'set_closed' } };
  if (s.holder_device && s.holder_device !== device && !takeOver) {
    const held = await getSet(client, id);
    return { refuse: { status: 409, code: 'held', holder: held.holder } };
  }
  await client.query(
    `UPDATE paper_photo_sets SET holder_device = $2, holder_by = $3,
            held_at = CASE WHEN holder_device = $2 THEN held_at ELSE NOW() END
      WHERE id = $1`, [id, device, userId || null]);
  return { set: await getSet(client, id) };
}

/**
 * Throw away photos of a set that belong to no SIV and no truckload and to no other open
 * set: their bytes, then their rows. Returns how many went.
 */
async function discardSetPhotos(client, setId, onlyIds = null) {
  const { rows } = await client.query(
    `SELECT p.id FROM paper_photo_set_pages sp JOIN paper_photos p ON p.id = sp.photo_id
      WHERE sp.set_id = $1 AND p.delivery_id IS NULL AND p.truckload_id IS NULL
        AND ($2::int[] IS NULL OR p.id = ANY($2::int[]))
        AND NOT EXISTS (
          SELECT 1 FROM paper_photo_set_pages o JOIN paper_photo_sets os ON os.id = o.set_id
           WHERE o.photo_id = p.id AND o.set_id <> $1 AND os.closed_at IS NULL)
      FOR UPDATE OF p`,
    [setId, onlyIds]);
  const ids = rows.map((r) => r.id);
  if (!ids.length) return 0;
  await store.removeBytes(client, ids);
  await client.query('DELETE FROM paper_photos WHERE id = ANY($1::int[])', [ids]);
  return ids.length;
}

/**
 * Close a set. `how`:
 *   'entered'  the device that held it has finished with it; `discard` lists the photos
 *              of it not kept with an entered SIV, thrown away now (a photo an SIV or a
 *              truckload holds is kept whatever the list says)
 *   'thrown'   thrown away: `discard` as above when the device read it; with no list
 *              every photo of it that nothing holds goes
 * Refused (409 held) when another device holds it. Closing a closed set is a no-op.
 * @returns {Promise<{ set, discarded } | { refuse: { status, code, holder? } }>}
 */
async function closeSet(client, id, { device, userId, how, discard = null }) {
  const { rows: [s] } = await client.query(
    'SELECT id, holder_device, closed_at FROM paper_photo_sets WHERE id = $1 FOR UPDATE', [id]);
  if (!s) return { refuse: { status: 404, code: 'not_found' } };
  if (s.closed_at) return { set: await getSet(client, id), discarded: 0 };
  if (s.holder_device && s.holder_device !== device) {
    const held = await getSet(client, id);
    return { refuse: { status: 409, code: 'held', holder: held.holder } };
  }
  const list = Array.isArray(discard) ? discard : null;
  const discarded = how === 'thrown' && !list ? await discardSetPhotos(client, id)
    : list && list.length ? await discardSetPhotos(client, id, list) : 0;
  await client.query(
    'UPDATE paper_photo_sets SET closed_at = NOW(), closed_how = $2, closed_by = $3 WHERE id = $1',
    [id, how, userId || null]);
  return { set: await getSet(client, id), discarded };
}

const MAX_DROP_PAPERS = 100;

/**
 * Take out of a set the papers a device found to be SIVs already entered, nothing in
 * doubt (migration 075, lib/enteredDuplicate.js) — the server checks each one again and
 * keeps any it cannot prove. A paper taken out loses its photos from the set, and they
 * go as a thrown-away set's photos go (a photo an SIV or a truckload holds stays). A set
 * left with no photo is closed as thrown away; it leaves "To enter".
 *
 * Refused while another device holds the set (that device reads and decides it), once
 * the set is closed, and while its photos are not all in (409 arriving: fewer in it than
 * the count said, or no count said at all). Any device may take papers out of a set
 * nobody holds: the devices read a waiting set ahead, and the answer is the same
 * whichever asks.
 *
 * The queries do not grow with the papers asked about: the app gives a request 5 seconds,
 * and one that ran past it would still take the photos out behind an app told it failed.
 *
 * @param {object[]} papers  [{ photo_ids: [ids], figures: { delivery_no, …, items, empties } }]
 * @returns {Promise<{ set, removed: number[], papers: Array<{ delivery_no, removed, why?, differs? }>, closed }
 *                   | { refuse: { status, code, holder? } }>}
 */
async function dropEntered(client, id, { device, userId, papers }) {
  const { rows: [s] } = await client.query(
    'SELECT id, holder_device, closed_at, photo_count FROM paper_photo_sets WHERE id = $1 FOR UPDATE', [id]);
  if (!s) return { refuse: { status: 404, code: 'not_found' } };
  if (s.closed_at) return { refuse: { status: 409, code: 'set_closed' } };
  if (s.holder_device && s.holder_device !== device) {
    const held = await getSet(client, id);
    return { refuse: { status: 409, code: 'held', holder: held.holder } };
  }
  const { rows: pages } = await client.query('SELECT photo_id FROM paper_photo_set_pages WHERE set_id = $1', [id]);
  const inSet = new Set(pages.map((r) => r.photo_id));
  // Nothing is taken out of a set until its photos are all in: emptied while one is still
  // to come, the set would close, that photo would be refused and its paper never reach
  // "To enter". A set whose count was never said (an older app) cannot be known to be all
  // in, so it is left alone too, and read in the review as before.
  if (s.photo_count == null || inSet.size < s.photo_count) return { refuse: { status: 409, code: 'arriving' } };

  // Which papers could go, before any query: their photos are all in the set, none twice.
  const asked = (Array.isArray(papers) ? papers : []).slice(0, MAX_DROP_PAPERS).map((paper) => {
    const figures = paper?.figures || null;
    const ids = [...new Set((Array.isArray(paper?.photo_ids) ? paper.photo_ids : []).map(Number))];
    return { figures, deliveryNo: figures?.delivery_no ?? null, ids, inSet: ids.length > 0 && ids.every((x) => Number.isInteger(x) && inSet.has(x)) };
  });
  // Everything the check needs, for all of them at once: never a query per paper (each is
  // a round trip to the database, inside this transaction, with the set's row locked).
  const mayGo = asked.filter((a) => a.inSet);
  const sivs = await entered.liveSivsFor(client, mayGo.map((a) => a.deliveryNo));
  const secondRead = await entered.secondReadDeliveryNos(client, [...new Set(mayGo.flatMap((a) => a.ids))]);

  const removed = new Set();
  const answers = [];
  for (const { figures, deliveryNo, ids, inSet: allIn } of asked) {
    const keep = (why, extra = {}) => answers.push({ delivery_no: deliveryNo, removed: false, why, ...extra });
    if (!allIn || ids.some((x) => removed.has(x))) { keep('not_in_set'); continue; }
    const key = entered.deliveryNoKey(deliveryNo);
    const siv = key ? sivs.get(key) : null;
    if (!siv) { keep('not_entered'); continue; }
    if (!ids.every((x) => secondRead.get(x) === key)) { keep('readers_differ'); continue; }
    // Which figure first differs, by name only (never a value): for the log of a device run.
    const differs = entered.firstDifference(figures, siv);
    if (differs) { keep('figures_differ', { differs }); continue; }
    ids.forEach((x) => removed.add(x));
    answers.push({ delivery_no: deliveryNo, removed: true });
  }
  const gone = [...removed];
  let closed = false;
  if (gone.length) {
    await discardSetPhotos(client, id, gone);
    await client.query('DELETE FROM paper_photo_set_pages WHERE set_id = $1 AND photo_id = ANY($2::int[])', [id, gone]);
    // The count said comes down with the photos taken out, so the set never reads as
    // still arriving for want of them. A set left with no photo closes as thrown away —
    // its photos were all in (above), so none is still to come.
    closed = inSet.size === gone.length;
    await client.query(
      `UPDATE paper_photo_sets
          SET entered_removed = entered_removed + $2::int,
              photo_count = GREATEST(photo_count - $3::int, 0),
              closed_at = CASE WHEN $4::boolean THEN NOW() ELSE closed_at END,
              closed_how = CASE WHEN $4::boolean THEN 'thrown' ELSE closed_how END,
              closed_by = CASE WHEN $4::boolean THEN $5::int ELSE closed_by END
        WHERE id = $1`, [id, answers.filter((a) => a.removed).length, gone.length, closed, userId || null]);
  }
  return { set: await getSet(client, id), removed: gone, papers: answers, closed };
}

const MAX_JOIN_WANTS = 50;
// A photo nobody has read yet is named back (`unread`) only from a set taken this close
// to the one asking: the pages of one SIV are photographed the same day, and reading a
// photo costs the second reader's money.
const UNREAD_WITHIN_MS = 2 * 86400000;
const MAX_UNREAD = 12;

/** The pages a device says are missing, cleaned: [{ keys: Set, missing: Set, of }]. */
function joinWants(wants) {
  const pageNo = (v) => (Number.isInteger(v) && v >= 1 && v <= 99 ? v : null);
  return (Array.isArray(wants) ? wants : []).slice(0, MAX_JOIN_WANTS).map((w) => ({
    keys: new Set((Array.isArray(w?.delivery_nos) ? w.delivery_nos : []).slice(0, 10)
      .map((v) => entered.deliveryNoKey(typeof v === 'string' || typeof v === 'number' ? v : null)).filter(Boolean)),
    missing: new Set((Array.isArray(w?.missing) ? w.missing : []).map(pageNo).filter(Boolean)),
    of: pageNo(w?.of),
  })).filter((w) => w.keys.size && w.missing.size);
}

/**
 * Bring into a set the missing pages of its SIVs that wait in another set (two goes of
 * photos, one SIV across them). The device reviewing the set says which pages it lacks:
 * each SIV's Delivery No as either reader read it, and the page numbers missing from its
 * "Page n of n". A photo answers when its second reading (the reading the server keeps)
 * reads one of those Delivery Nos and that page — its page number by either reader —
 * and nothing else of the same "of".
 *
 * The photo MOVES, it is never thrown away: out of the set it was in, into this one, in
 * this one transaction. Only from an open set that no other device holds, whose photos
 * are all in (as dropEntered), and only a photo no SIV or truckload holds. The set it
 * left counts one photo less; a set left with no photo closes as thrown away, and leaves
 * "To enter" (its photo went on, nothing of it is discarded).
 *
 * Refused (409 held) when another device holds this set, and once it is closed.
 *
 * `unread`: photos that could still be one of the pages, never sent to the second reader
 * yet (one it already answered, even unusably, is not named again: it would be paid for
 * again) — from open sets taken within two days of this one; the device may ask for
 * their reading and ask again.
 *
 * A set that holds every page of the SIV (it was photographed whole again) gives none of
 * them: the page would only be asked back when that set is opened.
 *
 * @param {object[]} wants  [{ delivery_nos: [..], missing: [n], of }]
 * @returns {Promise<{ set, moved: Array<{ photo_id, page, of, delivery_no, from: { id, client_key, taken_at, closed } }>,
 *                    unread: Array<{ photo_id, kind }> } | { refuse: { status, code, holder? } }>}
 */
async function joinPages(client, id, { device, userId, wants }) {
  const { rows: [s] } = await client.query(
    'SELECT id, holder_device, closed_at, taken_at FROM paper_photo_sets WHERE id = $1 FOR UPDATE', [id]);
  if (!s) return { refuse: { status: 404, code: 'not_found' } };
  if (s.closed_at) return { refuse: { status: 409, code: 'set_closed' } };
  if (s.holder_device && s.holder_device !== device) {
    const held = await getSet(client, id);
    return { refuse: { status: 409, code: 'held', holder: held.holder } };
  }
  const asked = joinWants(wants);
  if (!asked.length) return { set: await getSet(client, id), moved: [], unread: [] };

  // Every photo that could be one of the pages: in another open set no other device
  // holds, held by no SIV and no truckload, with its last second reading of an SIV page.
  const { rows } = await client.query(
    `SELECT p.id AS photo_id, p.kind, p.page_n, p.page_of, sp.set_id, os.client_key, os.taken_at, os.photo_count,
            (SELECT COUNT(*)::int FROM paper_photo_set_pages x WHERE x.set_id = os.id) AS in_set,
            EXISTS (SELECT 1 FROM second_reader_calls a WHERE a.photo_id = p.id) AS asked,
            r.reading
       FROM paper_photo_sets os
       JOIN paper_photo_set_pages sp ON sp.set_id = os.id
       JOIN paper_photos p ON p.id = sp.photo_id
       LEFT JOIN LATERAL (
         SELECT c.reading FROM second_reader_calls c
          WHERE c.photo_id = p.id AND c.outcome = 'read' AND (c.reading->>'kind' IS NULL OR c.reading->>'kind' = 'siv')
          ORDER BY c.id DESC LIMIT 1) r ON TRUE
      WHERE os.closed_at IS NULL AND os.id <> $1
        AND (os.holder_device IS NULL OR os.holder_device = $2)
        AND p.removed_at IS NULL AND p.delivery_id IS NULL AND p.truckload_id IS NULL
        AND p.kind IN ('page', 'siv')
        AND NOT EXISTS (SELECT 1 FROM paper_photo_set_pages o WHERE o.set_id = $1 AND o.photo_id = p.id)
      ORDER BY os.taken_at, os.id, sp.page_order, p.id`, [id, device]);
  // A set whose photos are not all in is left alone, as dropEntered leaves it.
  const candidates = rows.filter((r) => r.photo_count != null && r.in_set >= r.photo_count);

  // Each read candidate as a page of an SIV: its Delivery No's key, its page and its "of".
  const pageOf = (c) => {
    const h = c.reading?.header || {};
    return {
      key: c.reading ? entered.deliveryNoKey(h.delivery_no) : null,
      n: Number.isInteger(h.page?.n) ? h.page.n : c.page_n,
      of: Number.isInteger(h.page?.of) ? h.page.of : c.page_of,
    };
  };
  const sameSiv = (w, pg) => Boolean(pg.key) && w.keys.has(pg.key) && (!w.of || !pg.of || pg.of === w.of);
  // A set that holds every page of the SIV (photographed whole again) keeps them: taking
  // one would leave it short, and opening it would take the page back.
  const wholeIn = (w, setId) => {
    if (!w.of) return false;
    const have = new Set(candidates.filter((c) => c.set_id === setId).map(pageOf).filter((pg) => sameSiv(w, pg)).map((pg) => pg.n));
    for (let i = 1; i <= w.of; i += 1) if (!have.has(i)) return false;
    return true;
  };

  const chosen = [];
  const taken = new Set();
  for (const w of asked) {
    for (const n of w.missing) {
      const hit = candidates.find((c) => {
        if (taken.has(c.photo_id) || !c.reading) return false;
        const pg = pageOf(c);
        return sameSiv(w, pg) && pg.n === n && !wholeIn(w, c.set_id);
      });
      if (!hit) continue;
      taken.add(hit.photo_id);
      const h = hit.reading.header || {};
      chosen.push({
        photo_id: hit.photo_id, set_id: hit.set_id, page: n,
        of: Number.isInteger(h.page?.of) ? h.page.of : (hit.page_of ?? w.of ?? null), delivery_no: h.delivery_no,
      });
    }
  }

  const moved = [];
  if (chosen.length) {
    // The sets they leave, locked in one order, and asked again: held or closed meanwhile,
    // their photos stay.
    const fromIds = [...new Set(chosen.map((c) => c.set_id))];
    const { rows: from } = await client.query(
      `SELECT id, holder_device, closed_at, client_key, taken_at FROM paper_photo_sets
        WHERE id = ANY($1::int[]) ORDER BY id FOR UPDATE`, [fromIds]);
    const free = new Map(from.filter((f) => !f.closed_at && (!f.holder_device || f.holder_device === device)).map((f) => [f.id, f]));
    const go = chosen.filter((c) => free.has(c.set_id));
    if (go.length) {
      const { rows: out } = await client.query(
        `DELETE FROM paper_photo_set_pages sp USING unnest($1::int[], $2::int[]) AS u(set_id, photo_id)
          WHERE sp.set_id = u.set_id AND sp.photo_id = u.photo_id
        RETURNING sp.set_id, sp.photo_id`, [go.map((c) => c.set_id), go.map((c) => c.photo_id)]);
      const gone = new Set(out.map((r) => r.photo_id));
      const went = go.filter((c) => gone.has(c.photo_id));
      if (went.length) {
        await client.query(
          `INSERT INTO paper_photo_set_pages (set_id, photo_id, page_order)
           SELECT $1, u.photo_id,
                  COALESCE((SELECT MAX(page_order) FROM paper_photo_set_pages WHERE set_id = $1), 0) + u.ord
             FROM unnest($2::int[]) WITH ORDINALITY AS u(photo_id, ord)
           ON CONFLICT (set_id, photo_id) DO NOTHING`, [id, went.map((c) => c.photo_id)]);
        await client.query(
          'UPDATE paper_photo_sets SET photo_count = photo_count + $2::int WHERE id = $1 AND photo_count IS NOT NULL',
          [id, went.length]);
        const perSet = new Map();
        for (const c of went) perSet.set(c.set_id, (perSet.get(c.set_id) || 0) + 1);
        // Each set left counts the photos that went; one left with none closes as thrown
        // away — its photos were all in, so none is still to come — and nothing of it is
        // discarded: its photo went on.
        const { rows: closed } = await client.query(
          `UPDATE paper_photo_sets os
              SET photo_count = GREATEST(os.photo_count - u.n, 0),
                  closed_at = CASE WHEN e.empty THEN NOW() ELSE os.closed_at END,
                  closed_how = CASE WHEN e.empty THEN 'thrown' ELSE os.closed_how END,
                  closed_by = CASE WHEN e.empty THEN $3::int ELSE os.closed_by END
             FROM unnest($1::int[], $2::int[]) AS u(set_id, n),
                  LATERAL (SELECT NOT EXISTS (SELECT 1 FROM paper_photo_set_pages x WHERE x.set_id = u.set_id) AS empty) e
            WHERE os.id = u.set_id
          RETURNING os.id, e.empty`, [[...perSet.keys()], [...perSet.values()], userId || null]);
        const emptied = new Set(closed.filter((r) => r.empty).map((r) => r.id));
        for (const c of went) {
          const f = free.get(c.set_id);
          moved.push({
            photo_id: c.photo_id, page: c.page, of: c.of, delivery_no: c.delivery_no,
            from: { id: f.id, client_key: f.client_key, taken_at: f.taken_at, closed: emptied.has(f.id) },
          });
        }
      }
    }
  }

  // Pages still missing: the photos nobody has read yet that could be one of them.
  const found = new Set(moved.map((m) => m.photo_id));
  const stillMissing = moved.length < asked.reduce((n, w) => n + w.missing.size, 0);
  const near = (at) => Math.abs(new Date(at).getTime() - new Date(s.taken_at).getTime()) <= UNREAD_WITHIN_MS;
  const unread = stillMissing
    ? candidates.filter((c) => !c.reading && !c.asked && !found.has(c.photo_id) && near(c.taken_at)).slice(0, MAX_UNREAD)
      .map((c) => ({ photo_id: c.photo_id, kind: c.kind }))
    : [];
  return { set: await getSet(client, id), moved, unread };
}

module.exports = {
  setKey, deviceKey, takenAt, photoCount, getSet, openSets, startSet, setForUpload, addPage, holdSet, closeSet, discardSetPhotos,
  dropEntered, joinPages,
};
