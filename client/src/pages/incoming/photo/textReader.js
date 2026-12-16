import { Capacitor, registerPlugin } from '@capacitor/core';

// The on-device reader: our own small native bridge, TextReaderPlugin.java (beside
// PrinterPlugin.java), over Google ML Kit text recognition with its Latin model built
// into the app. It reads with no connection from the first launch, and this bridge sends
// nothing anywhere. (The photo itself also goes to the server afterwards, for the second
// reader — offline/secondReadings.js — and the tablet's reading never waits on it.)
//
// The bridge does five things and nothing else:
//   takePhoto()        the camera, in the app → one photo, or { cancelled: true }
//   pickPhotos()       photos already on the device, several at once → { photos: [...] }
//   savePhoto({ data }) a photo downloaded from the server ("To enter", base64 bytes),
//                      written byte for byte into the app's own storage → { photo }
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

/** Tests only: a stand-in reader with the same five methods. Pass null to reset. */
export function __setTextReader(fake) { override = fake; }

const reader = () => override || native;

export function readerAvailable() {
  return Boolean(override) || Capacitor.isNativePlatform();
}

// Every photo is read, whatever its size. A photo shared in a chat comes down to about
// 1,080 px wide, and close-cropped ones read well like that (the SIV OCR trial, §2.1–2.2:
// 1,080 × 1,221, 1,374 and 1,385 gave 79/86, 22/24 and 18/18, with no wrong value the
// checks let through). Near 1,000 px and below, whole regions go unread and wrong values
// that still pass the checks start to appear, so a photo under 1,200 px on its long side
// is read anyway and its form says to check the figures against the paper.
export const SMALL_LONG_SIDE = 1200;
export const isSmallPhoto = (photo) => {
  const long = Math.max(Number(photo?.w) || 0, Number(photo?.h) || 0);
  return long > 0 && long < SMALL_LONG_SIDE;
};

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

/** A photo's bytes (base64) into the app's own storage, as a photo like the camera's. */
export async function savePhoto(base64) {
  const out = await reader().savePhoto({ data: base64 });
  if (!out?.photo?.path) throw new Error('The photo could not be saved on this device.');
  return out.photo;
}

export async function readPhoto(path) {
  return reader().read({ path });
}

export async function removePhoto(path) {
  if (!path) return;
  try { await reader().removePhoto({ path }); } catch { /* already gone */ }
}
