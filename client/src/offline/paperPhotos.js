import { nativeStore } from './nativeStore.js';
import { PAPER_PHOTO_PREFIX, PHOTO_SESSION_PREFIX } from './keys.js';
import { paperNumberKey } from '../utils/sivTotals.js';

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
 * @param {Array<{ id, photo:{path,url,thumbUrl,w,h,turn}, page:{n,of},
 *                 paper:{kind:'siv'|'manifest', number, delivery_ref?},
 *                 truckload:{id?, client_key?, number?} }>} records
 */
export async function keepPhotos(records) {
  for (const r of records) {
    await nativeStore.setJson(photoKey(r.id), {
      ...r,
      paper: { ...r.paper, number_key: paperNumberKey(r.paper.number) },
      truckload: { ...r.truckload, number_key: paperNumberKey(r.truckload?.number) },
      kept_at: new Date().toISOString(),
    });
  }
  notify();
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
 * @returns {Promise<{ manifest: object[], sivs: Map<string, object[]>, count: number }>}
 */
export async function photosForTruckload({ shipment_no = null, sivs = [], truckload = null } = {}) {
  const all = await listKeptPhotos();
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
  const count = manifest.length + [...bySiv.values()].reduce((n, l) => n + l.length, 0);
  return { manifest, sivs: bySiv, count };
}
