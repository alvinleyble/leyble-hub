// /api/v1/incoming/photo-sets — "To enter": the photo sets waiting to be entered
// (migration 071, lib/photoSets.js). Mounted ahead of /api/v1/incoming.
//
//   GET    /             { sets, kept_for_years }: every open set, the newest taken first,
//                        each { id, client_key, taken_at, created_by_name, holder, photos:
//                        [{ id, order, kind, added_at, removed_at }] }. kept_for_years: the
//                        photos are kept in R2 at full size (ADR 0026), so a device does not
//                        remove a waiting paper's photos after 14 days
//   POST   /             { client_key, taken_at, hold_device?, photo_count? } → { set }
//                        (201 new, 200 a retry under the same client_key). photo_count:
//                        how many photos the set has; sent again under the same key when
//                        it changes. Each set listed carries it, and `arriving` while
//                        fewer photos than that are in it (migration 072)
//   POST   /:id/hold     { device_key, take_over? } → { set }; 409 code held (holder) while
//                        another device holds it, 409 set_closed once it is closed
//   POST   /:id/close    { device_key, how: entered|thrown, discard?: [photo ids] }
//                        → { set, discarded }; 409 held when another device holds it
//   POST   /:id/drop-entered  { device_key, papers: [{ photo_ids, figures }] } → { set,
//                        removed: [photo ids], papers: [{ delivery_no, removed, why? }],
//                        closed }: take out the papers that are SIVs already entered, read
//                        the same by both readers and equal in every figure (migration
//                        075, lib/enteredDuplicate.js checks each again); a set left with
//                        nothing closes as thrown away. 409 held / set_closed as above;
//                        409 arriving while its photos are not all in (fewer than its
//                        photo_count, or no photo_count said): nothing is taken out
//
//   POST   /:id/join-pages  { device_key, wants: [{ delivery_nos, missing: [n], of }] }
//                        → { set, moved: [{ photo_id, page, of, delivery_no, from: { id,
//                        client_key, taken_at, closed } }], unread: [{ photo_id, kind }] }:
//                        the missing pages of this set's SIVs that wait in another set
//                        (read so by the second reader) move into this one, in one
//                        transaction; never from a set another device holds or one still
//                        arriving. A set left with no photo closes as thrown away, its
//                        photo kept (lib/photoSets.js joinPages). 409 held / set_closed
//
// Every set listed carries `entered_removed`, how many papers were taken out that way.
//
// A set's photos go up through POST /incoming/photos?set_id=&set_order= (paperPhotos.js).

const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');
const sets = require('../lib/photoSets');
const store = require('../lib/paperPhotoStore');
const { photoIdList } = require('../lib/paperPhotos');

const router = express.Router();
router.use(requireAuth);

const idParam = (v) => (/^\d{1,9}$/.test(String(v)) ? Number(v) : null);
const fail = (res) => res.status(500).json({ error: 'That did not work. Try again.' });

const HELD = 'These photos are open on another device.';
const CLOSED = 'These photos were already entered or thrown away.';
const ARRIVING = 'These photos are still arriving.';

function refused(res, r) {
  if (r.status === 404) return res.status(404).json({ error: 'Photo set not found', code: 'not_found' });
  if (r.code === 'held') return res.status(409).json({ error: HELD, code: 'held', holder: r.holder || null });
  if (r.code === 'arriving') return res.status(409).json({ error: ARRIVING, code: 'arriving' });
  return res.status(409).json({ error: CLOSED, code: 'set_closed' });
}

/** Run fn inside one transaction; it answers { refuse } or anything else. */
async function inTransaction(fn) {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query(out?.refuse ? 'ROLLBACK' : 'COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

router.get('/', async (req, res) => {
  try {
    return res.json({ sets: await sets.openSets(db), kept_for_years: store.mode() === 'r2' });
  } catch {
    return fail(res);
  }
});

router.post('/', async (req, res) => {
  const clientKey = sets.setKey(req.body?.client_key);
  if (!clientKey) return res.status(400).json({ error: 'client_key is required' });
  const hold = req.body?.hold_device == null ? null : sets.deviceKey(req.body.hold_device);
  if (req.body?.hold_device != null && !hold) return res.status(400).json({ error: 'hold_device is not a device key' });
  const count = sets.photoCount(req.body?.photo_count);
  if (count === undefined) return res.status(400).json({ error: 'photo_count must be a whole number from 0 to 10000' });
  try {
    const out = await sets.startSet(db, { clientKey, takenAt: req.body?.taken_at, userId: req.user.id, holdDevice: hold, count });
    return res.status(out.created ? 201 : 200).json({ set: out.set });
  } catch {
    return fail(res);
  }
});

router.post('/:id/hold', async (req, res) => {
  const id = idParam(req.params.id);
  const device = sets.deviceKey(req.body?.device_key);
  if (!id) return res.status(404).json({ error: 'Photo set not found', code: 'not_found' });
  if (!device) return res.status(400).json({ error: 'device_key is required' });
  try {
    const out = await inTransaction((c) => sets.holdSet(c, id, { device, userId: req.user.id, takeOver: req.body?.take_over === true }));
    if (out.refuse) return refused(res, out.refuse);
    return res.json({ set: out.set });
  } catch {
    return fail(res);
  }
});

router.post('/:id/close', async (req, res) => {
  const id = idParam(req.params.id);
  const device = sets.deviceKey(req.body?.device_key);
  const how = req.body?.how;
  if (!id) return res.status(404).json({ error: 'Photo set not found', code: 'not_found' });
  if (!device) return res.status(400).json({ error: 'device_key is required' });
  if (how !== 'entered' && how !== 'thrown') return res.status(400).json({ error: 'how must be entered or thrown' });
  const discard = Array.isArray(req.body?.discard) ? photoIdList(req.body.discard) : null;
  try {
    const out = await inTransaction((c) => sets.closeSet(c, id, { device, userId: req.user.id, how, discard }));
    if (out.refuse) return refused(res, out.refuse);
    return res.json({ set: out.set, discarded: out.discarded });
  } catch {
    return fail(res);
  }
});

router.post('/:id/drop-entered', async (req, res) => {
  const id = idParam(req.params.id);
  const device = sets.deviceKey(req.body?.device_key);
  if (!id) return res.status(404).json({ error: 'Photo set not found', code: 'not_found' });
  if (!device) return res.status(400).json({ error: 'device_key is required' });
  if (!Array.isArray(req.body?.papers)) return res.status(400).json({ error: 'papers must be a list' });
  try {
    const out = await inTransaction((c) => sets.dropEntered(c, id, { device, userId: req.user.id, papers: req.body.papers }));
    if (out.refuse) return refused(res, out.refuse);
    return res.json(out);
  } catch {
    return fail(res);
  }
});

router.post('/:id/join-pages', async (req, res) => {
  const id = idParam(req.params.id);
  const device = sets.deviceKey(req.body?.device_key);
  if (!id) return res.status(404).json({ error: 'Photo set not found', code: 'not_found' });
  if (!device) return res.status(400).json({ error: 'device_key is required' });
  if (!Array.isArray(req.body?.wants)) return res.status(400).json({ error: 'wants must be a list' });
  try {
    const out = await inTransaction((c) => sets.joinPages(c, id, { device, userId: req.user.id, wants: req.body.wants }));
    if (out.refuse) return refused(res, out.refuse);
    return res.json(out);
  } catch {
    return fail(res);
  }
});

module.exports = router;
