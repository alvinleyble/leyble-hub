import { nativeStore } from './nativeStore.js';
import { PAPER_PHOTO_PREFIX, PHOTO_SESSION_PREFIX } from './keys.js';
import { paperNumberKey } from '../utils/sivTotals.js';
import { isRemoveDue, removalDay } from '../utils/photoDays.js';
import { manilaDay } from '../utils/sivArchive.js';

// Photos of a truckload's papers, kept on the device that took them — device state, so
// native storage only (nativeStore), one key per record.
//
// Two kinds of record:
//
//  • A read session (`v25.photofill.<id>`): the photos taken or picked for one
//    truckload, what was read from each, and everything the person did on the review
//    screen, until Confirm. Saved after every step, so leaving the screen or closing the
//    app loses nothing.
//
//  • A kept photo (`v25.paperphoto.<id>`), written at Confirm: the photo file in the
//    app's own storage, at the size taken, tied to its truckload and to the SIV (by
//    Delivery No) or load manifest (by Shipment Number) it belongs to. Found again by
//    those numbers, so a paper moved to another truckload takes its photos with it.
//    Kept 14 days after the day the photo was added, like the server's copy (ADR 0023):
//    then its file goes and the record stays, `removed_at` set and no photo, so the
//    truckload can say a photo was there (offline/photoExpiry.js). The device keeps its
//    copy at the size taken until then: only the server shrinks.
//
// The server keeps a copy too (migration 059): each read page's photo is sent once, in
// the background, by offline/secondReadings.js, which reads the session's files and
// keeps its own records — nothing here is sent from this module.

const sessionKey = (id) => `${PHOTO_SESSION_PREFIX}${id}`;
const photoKey = (id) => `${PAPER_PHOTO_PREFIX}${id}`;

export function newId(prefix) {
  const rand = globalThis.crypto?.randomUUID
    ? globalThis.crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}-${rand}`;
}

// ── Read sessions ───────────────────────────────────────────────────────────

const listeners = new Set();
/** Called whenever a session is saved or removed. Returns an unsubscribe function. */
export function subscribePhotoSessions(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const notify = () => { for (const fn of listeners) { try { fn(); } catch { /* a listener's own problem */ } } };

export async function saveSession(session) {
  const next = { ...session, updated_at: new Date().toISOString() };
  await nativeStore.setJson(sessionKey(session.id), next);
  notify();
  return next;
}

export async function loadSession(id) {
  return nativeStore.getJson(sessionKey(id));
}

/** Every unfinished read session on this device, newest first. */
export async function listSessions() {
  const keys = await nativeStore.keysWithPrefix(PHOTO_SESSION_PREFIX);
  const out = [];
  for (const k of keys) {
    const s = await nativeStore.getJson(k);
    if (s) out.push(s);
  }
  return out.sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')));
}

export async function removeSession(id) {
  await nativeStore.remove(sessionKey(id));
  notify();
}

// ── Kept photos ─────────────────────────────────────────────────────────────

/**
 * Keep photos of entered papers.
 * @param {Array<{ id, photo:{path,url,thumbUrl,w,h,turn}, added_at, page:{n,of},
 *                 paper:{kind:'siv'|'manifest', number, delivery_ref?},
 *                 truckload:{id?, client_key?, number?} }>} records
 */
export async function keepPhotos(records) {
  const now = new Date().toISOString();
  for (const r of records) {
    await nativeStore.setJson(photoKey(r.id), {
      ...r,
      paper: { ...r.paper, number_key: paperNumberKey(r.paper.number) },
      truckload: { ...r.truckload, number_key: paperNumberKey(r.truckload?.number) },
      added_at: r.added_at || now,
      kept_at: now,
    });
  }
  notify();
}

/** A kept photo whose fourteen days are over: its file is gone, the record says when. */
export async function markKeptPhotoRemoved(record, now = new Date()) {
  const { photo: _photo, ...rest } = record;
  await nativeStore.setJson(photoKey(record.id), { ...rest, photo: null, removed_at: new Date(now).toISOString() });
  notify();
}

/** The moment a kept photo was added (an older record has only the moment it was kept). */
export const keptAddedAt = (p) => p?.added_at || p?.kept_at || null;

/**
 * The Manila day a kept photo was removed, or is removed by now; null while it is kept.
 * Shown as removed from its day on, even before photoExpiry.js has deleted the file.
 */
export function keptRemovedDay(p, now = new Date()) {
  if (p?.removed_at) return manilaDay(p.removed_at);
  return isRemoveDue(keptAddedAt(p), now) ? removalDay(keptAddedAt(p)) : null;
}

export async function listKeptPhotos() {
  const keys = await nativeStore.keysWithPrefix(PAPER_PHOTO_PREFIX);
  const out = [];
  for (const k of keys) {
    const p = await nativeStore.getJson(k);
    if (p) out.push(p);
  }
  return out;
}

const byPage = (a, b) => (a.page?.n ?? 99) - (b.page?.n ?? 99);

/**
 * This device's photos of one truckload's papers: each SIV's by its Delivery No, and a
 * load manifest's — set aside, never entered — by the truckload it was kept with, or by
 * its Shipment Number being this truckload's Load No (or a stored manifest's number).
 * A photo removed after its fourteen days stays in the lists with `removedDay` set and no
 * photo, so its place says so; `count` counts only the photos still here, `removed` the rest.
 * @returns {Promise<{ manifest: object[], sivs: Map<string, object[]>, count: number, removed: number }>}
 */
export async function photosForTruckload({ shipment_no = null, sivs = [], truckload = null, now = new Date() } = {}) {
  const all = (await listKeptPhotos()).map((p) => {
    const removedDay = keptRemovedDay(p, now);
    return removedDay ? { ...p, photo: null, removedDay } : p;
  });
  const numberKeys = new Set([shipment_no, ...sivs.map((s) => s.load_no)].map(paperNumberKey).filter(Boolean));
  const id = truckload?.id ? String(truckload.id) : null;
  const clientKeys = new Set((truckload?.client_keys || []).filter(Boolean));
  const keptHere = (p) => (id && p.truckload?.id != null && String(p.truckload.id) === id)
    || (p.truckload?.client_key && clientKeys.has(p.truckload.client_key));
  const manifest = all.filter((p) => p.paper?.kind === 'manifest'
    && (numberKeys.has(p.paper.number_key) || keptHere(p))).sort(byPage);
  const bySiv = new Map();
  for (const s of sivs) {
    const k = paperNumberKey(s.delivery_no);
    if (!k || bySiv.has(k)) continue;
    const mine = all.filter((p) => p.paper?.kind === 'siv' && p.paper.number_key === k).sort(byPage);
    if (mine.length) bySiv.set(k, mine);
  }
  const listed = [...manifest, ...[...bySiv.values()].flat()];
  const removed = listed.filter((p) => p.removedDay).length;
  return { manifest, sivs: bySiv, count: listed.length - removed, removed };
}
