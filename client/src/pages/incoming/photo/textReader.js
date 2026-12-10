import { Capacitor, registerPlugin } from '@capacitor/core';

// The on-device reader: our own small native bridge, TextReaderPlugin.java (beside
// PrinterPlugin.java), over Google ML Kit text recognition with its Latin model built
// into the app. It reads with no connection from the first launch, and nothing from a
// photo or its text leaves the device.
//
// The bridge does four things and nothing else:
//   takePhoto()        the camera, in the app → one photo, or { cancelled: true }
//   pickPhotos()       photos already on the device, several at once → { photos: [...] }
//   read({ path })     read one photo at the size it was taken; if its lines lie
//                      sideways or upside-down, turn it and read again
//                      → { w, h, turn, ms, lines: [{ text, box, angle, elements }] }
//   removePhoto({ path })
// A photo is copied into the app's own storage (files/photos/) at the size taken, never
// shrunk, with a small copy beside it for lists: { id, path, url, thumbUrl, w, h }.
//
// Off the device (a browser during development, the test runner) there is no reader;
// `readerAvailable()` says so and the screens explain it. Tests put a fake in with
// __setTextReader.

const native = registerPlugin('TextReader');

let override = null;

/** Tests only: a stand-in reader with the same four methods. Pass null to reset. */
export function __setTextReader(fake) { override = fake; }

const reader = () => override || native;

export function readerAvailable() {
  return Boolean(override) || Capacitor.isNativePlatform();
}

// A photo under about 2,000 pixels on its long side reads badly (trial report §2.2).
export const MIN_LONG_SIDE = 2000;
export const tooSmall = (photo) => Math.max(Number(photo?.w) || 0, Number(photo?.h) || 0) < MIN_LONG_SIDE;

// The web view's address for a file the bridge saved. A small copy is rewritten the
// right way up once the photo is read (TextReaderPlugin's read), so it never needs
// turning on screen; `?v=` makes the web view load the new one.
export function photoSrc(photo, { thumb = false } = {}) {
  const u = thumb ? (photo?.thumbUrl || photo?.url) : photo?.url;
  if (!u) return null;
  if (/^(https?|data|blob):/.test(u)) return u;
  const src = Capacitor.convertFileSrc(u);
  return thumb && photo?.thumbUrl && photo?.turn ? `${src}?v=${photo.turn}` : src;
}

/** How far to turn a photo on screen so it shows upright: the small copy never needs it. */
export const screenTurn = (photo, { thumb = false } = {}) => (thumb && photo?.thumbUrl ? 0 : Number(photo?.turn) || 0);

export async function takePhoto() {
  return reader().takePhoto();
}

export async function pickPhotos() {
  const out = await reader().pickPhotos();
  return out?.photos || [];
}

export async function readPhoto(path) {
  return reader().read({ path });
}

export async function removePhoto(path) {
  if (!path) return;
  try { await reader().removePhoto({ path }); } catch { /* already gone */ }
}
