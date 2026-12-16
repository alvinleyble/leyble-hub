import { Capacitor, registerPlugin } from '@capacitor/core';
import { fetchServerPhoto, listServerPhotos } from './photo/PaperPhotos.jsx';

// Handing the Report message and the SIV's photos to WhatsApp (sivReport.js). Nothing is
// sent from here: WhatsApp opens on the device with everything ready, the person picks
// the Coca-Cola group and taps send, from their own WhatsApp.
//
// In the Android app: our own small bridge, WhatsAppSharePlugin.java, hands Android's
// share straight to the WhatsApp app (WhatsApp Business if that is the one on the
// device) with the text and every photo. WhatsApp puts the text as the caption of the
// first photo; the bridge also puts the text on the clipboard, so if a WhatsApp version
// leaves it off, a long press in the chat pastes it. With no WhatsApp on the device it
// answers `not_installed` and the screen says so.
//
// Off the device (a browser during development): WhatsApp's own link, with the text
// only, in a new tab. A browser link cannot carry a photo.
//
// The photos are the SIV's pages the app can show: the ones this device holds, else the
// ones the server kept, through the same calls the photo strip uses (PaperPhotos.jsx),
// so a change to where photos are kept needs no change here. A removed photo, or a
// typed SIV with none, and the message goes alone.

const native = registerPlugin('WhatsAppShare');
let override = null;

/** Tests only: a stand-in for the bridge, { share({ text, files }) }. Pass null to reset. */
export function __setWhatsAppShare(fake) { override = fake; }

const isNative = () => Boolean(override) || Capacitor.isNativePlatform();

/** True when a photo can go with the message: only the Android app can attach one. */
export const canAttachPhotos = () => isNative();

const pageOf = (p) => Number(p?.page?.n ?? p?.page_n) || 0;

async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/**
 * The SIV's photos to attach, in page order: [{ path }] for the ones this device holds,
 * else [{ data, mime }] fetched from the server. [] when there are none or they cannot
 * be had (no connection, removed): the message then goes alone.
 *
 * @param {object}   o
 * @param {object[]} [o.devicePhotos]  this device's photos of the SIV (usePaperPhotos)
 * @param {number|string} [o.deliveryId] the SIV's server id
 */
export async function photosForReport({ devicePhotos = [], deliveryId = null } = {}) {
  const held = (devicePhotos || []).filter((p) => !p.removedDay && p.photo?.path)
    .sort((a, b) => pageOf(a) - pageOf(b));
  if (held.length) return held.map((p) => ({ path: p.photo.path }));
  if (!/^\d+$/.test(String(deliveryId ?? ''))) return [];
  try {
    const kept = (await listServerPhotos(deliveryId)).filter((p) => !p.removed_at)
      .sort((a, b) => pageOf(a) - pageOf(b));
    const out = [];
    for (const p of kept) {
      try {
        const blob = await fetchServerPhoto(p.id);
        if (blob instanceof Blob) out.push({ data: await blobToBase64(blob), mime: blob.type || 'image/jpeg' });
      } catch { /* this page is gone or unreachable: the others still go */ }
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Open WhatsApp with the message (and the photos, in the app).
 * @returns {Promise<{ ok: true } | { ok: false, reason: 'not_installed' | 'failed' }>}
 */
export async function shareToWhatsApp({ text, files = [] }) {
  if (isNative()) {
    try {
      await (override || native).share({ text, files });
      return { ok: true };
    } catch (err) {
      const code = err?.code || err?.data?.code;
      return { ok: false, reason: code === 'not_installed' ? 'not_installed' : 'failed' };
    }
  }
  if (typeof window === 'undefined' || typeof window.open !== 'function') return { ok: false, reason: 'failed' };
  window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
  return { ok: true };
}
