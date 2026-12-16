// Deleting a voided SIV or a voided truckload for good (migration 065).
//
// Voiding is the everyday "delete": it takes the stock back and keeps the record. This
// is the step after it, for a voided record only, and it cannot be undone: the record
// goes with everything still in it — its lines, empties and what went back, its photos
// kept on the server and their bytes, and, for a truckload, every SIV in it (all
// voided) and its load manifest.
//
// What stays:
//   - stock: voiding already took it back, so nothing here moves it;
//   - the Inventory tab's stock history (inventory_audit_logs, append-only): every row,
//     untouched, still pointing at its SIV. So the SIV's header stays behind as a
//     tombstone (migration 073): `deleted_at` set, out of its truckload, nothing left in
//     it, and shown nowhere;
//   - the activity log (activity_logs, append-only): the lines already written about the
//     record stay where they are, and ONE more is appended naming what was deleted and
//     by whom — on the truckload, so a deleted SIV shows in its truckload's history;
//   - the second reader's calls (second_reader_calls): their cost stays in the month's
//     spending total; only their photo link is cleared (SET NULL, migration 059).
//
// Each function runs inside the caller's transaction and answers { refuse } when the
// record cannot be deleted (404, or 409 when it is not voided), else { deleted }.

const store = require('./paperPhotoStore');
const { logTruckload, lockTruckload } = require('./truckloads');

const refuse = (status, error, code) => ({ refuse: { status, body: { error, ...(code ? { code } : {}) } } });

const NOT_VOIDED_SIV = 'Only a voided SIV can be deleted for good. Void it first.';
const NOT_VOIDED_TRUCKLOAD = 'Only a voided truckload can be deleted for good. Void it first.';

/**
 * Empty these SIVs and leave their headers as tombstones (migration 073): their lines,
 * empties and what went back go; each is taken out of its truckload and marked deleted.
 * The stock history keeps pointing at them, so it is never touched.
 */
async function tombstoneSivs(client, ids, userId) {
  if (!ids.length) return;
  await client.query('DELETE FROM supplier_delivery_items WHERE delivery_id = ANY($1::int[])', [ids]);
  await client.query('DELETE FROM supplier_delivery_empties WHERE delivery_id = ANY($1::int[])', [ids]);
  await client.query('DELETE FROM supplier_delivery_returned_empties WHERE delivery_id = ANY($1::int[])', [ids]);
  await client.query(
    `UPDATE supplier_deliveries SET deleted_at = NOW(), deleted_by = $2, truckload_id = NULL
      WHERE id = ANY($1::int[])`,
    [ids, userId ?? null]
  );
}

const sivName = (d) => (d.delivery_no ? `SIV ${d.delivery_no}` : `the ${d.supplier_name || 'supplier'} entry from before SIVs`);

/**
 * How a truckload is named here: by its own number, as the sheet's voided line names it
 * (truckloadNumber in pages/incoming/truckloadStatus.js), else a Load No its SIVs carry.
 */
function truckloadName(t, sivs) {
  if (t.number_key) return `Load No ${t.number_key}`;
  const load = sivs.find((s) => s.load_no)?.load_no;
  if (load) return `Load No ${load}`;
  const d = t.received_at instanceof Date ? t.received_at : new Date(t.received_at);
  return Number.isNaN(d.getTime()) ? 'a truckload with no Load No' : `the truckload of ${d.toISOString().slice(0, 10)}`;
}

/** Throw away these photos: their bytes, then their rows. */
async function removePhotos(client, photoIds) {
  if (!photoIds.length) return;
  await store.removeBytes(client, photoIds);
  await client.query('DELETE FROM paper_photos WHERE id = ANY($1::int[])', [photoIds]);
}

async function photoIdsWhere(client, where, params) {
  const { rows } = await client.query(`SELECT id FROM paper_photos WHERE ${where}`, params);
  return rows.map((r) => r.id);
}

/** One voided SIV, alone. Its truckload stays, with one line in its history. */
async function deleteVoidedSiv(client, id, userId) {
  if (!/^\d+$/.test(String(id))) return refuse(404, 'SIV not found');
  const { rows: [d] } = await client.query(
    `SELECT id, delivery_no, load_no, supplier_name, truckload_id, voided_at FROM supplier_deliveries
      WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
    [id]
  );
  if (!d) return refuse(404, 'SIV not found');
  if (!d.voided_at) return refuse(409, NOT_VOIDED_SIV, 'not_voided');
  if (d.truckload_id) await lockTruckload(client, d.truckload_id);

  await removePhotos(client, await photoIdsWhere(client, 'delivery_id = $1', [d.id]));
  await tombstoneSivs(client, [d.id], userId);
  if (d.truckload_id) {
    // So a device holding this truckload opened sees it changed (offline/truckloads.js).
    await client.query('UPDATE supplier_truckloads SET updated_at = NOW() WHERE id = $1', [d.truckload_id]);
    await logTruckload(client, d.truckload_id, 'siv_deleted', `${sivName(d)} deleted for good`, userId);
  }
  return { deleted: { id: d.id, truckload_id: d.truckload_id, name: sivName(d) } };
}

/** One voided truckload, with every SIV in it, its manifest and its photos. */
async function deleteVoidedTruckload(client, id, userId) {
  if (!/^\d+$/.test(String(id))) return refuse(404, 'Truckload not found');
  const t = await lockTruckload(client, id);
  if (!t) return refuse(404, 'Truckload not found');
  if (!t.voided_at) return refuse(409, NOT_VOIDED_TRUCKLOAD, 'not_voided');
  const { rows: sivs } = await client.query(
    'SELECT id, delivery_no, load_no, supplier_name, voided_at FROM supplier_deliveries WHERE truckload_id = $1 ORDER BY id FOR UPDATE',
    [t.id]
  );
  // Voiding a truckload needs every SIV in it voided first; an SIV cannot be moved into
  // a voided one. Checked again here all the same: a live SIV is never deleted.
  if (sivs.some((s) => !s.voided_at)) return refuse(409, 'This truckload still has a live SIV. Void it first.', 'has_sivs');

  const sivIds = sivs.map((s) => s.id);
  await removePhotos(client, await photoIdsWhere(client, 'truckload_id = $1 OR delivery_id = ANY($2::int[])', [t.id, sivIds]));
  await tombstoneSivs(client, sivIds, userId);
  const { rows: manifests } = await client.query(
    'DELETE FROM supplier_load_manifests WHERE truckload_id = $1 RETURNING shipment_no', [t.id]);
  await client.query('DELETE FROM supplier_truckload_keys WHERE truckload_id = $1', [t.id]);
  await client.query('DELETE FROM supplier_truckloads WHERE id = $1', [t.id]);

  const name = truckloadName(t, sivs);
  const papers = [
    ...sivs.map(sivName),
    ...manifests.map((m) => `the load manifest (Shipment ${m.shipment_no})`),
  ];
  const summary = `Truckload ${name} deleted for good${papers.length ? `, with ${papers.join(', ')}` : ''}`;
  await logTruckload(client, t.id, 'deleted', summary, userId);
  return { deleted: { id: t.id, name, siv_ids: sivIds } };
}

module.exports = { deleteVoidedSiv, deleteVoidedTruckload, removePhotos, truckloadName, sivName };
