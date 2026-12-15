import { listKeptPhotos, listSessions, markKeptPhotoRemoved, keptAddedAt, saveSession } from './paperPhotos.js';
import { discardServerPhotos } from './secondReadings.js';
import {
  expirePages, expiringPageIds, keptPageIds, pageAddedAt,
} from '../pages/incoming/photo/photoSession.js';
import { removePhoto } from '../pages/incoming/photo/textReader.js';
import { isRemoveDue } from '../utils/photoDays.js';
import { photosKeptForYears } from './photoSets.js';

// This device's photos of papers, kept 14 days after the day each was added — the same
// limit as the server's copy (ADR 0023, utils/photoDays.js). The real papers are kept on
// site. Run when Incoming Supplies opens and before a set of papers by photo is opened.
//
//   a kept photo (an entered SIV's, a load manifest's)   its file goes; the record stays,
//                                                         marked removed_at, so the truck-
//                                                         load says a photo was there
//   a waiting paper (in a set, not entered yet)           goes with its photos, whole
//                                                         (photoSession.js expiringPageIds);
//                                                         the set counts them, Incoming
//                                                         says how many in one line, and
//                                                         the server's copies of them are
//                                                         thrown away as for a set thrown
//                                                         away (the server removes them on
//                                                         its own day 15 if it cannot be
//                                                         reached)
//
// The device does not shrink its copies at 7 days: only the server does. No reminder and
// no notification is ever raised about any of this.
//
// A server that keeps its photos for years (R2, ADR 0026 — "To enter" says so) keeps a
// waiting paper's photos too: then a waiting paper is never removed here, and only this
// device's own copies of entered papers go after 14 days (the truckload then shows the
// server's copy, PaperPhotos.jsx).

const io = { removeFile: removePhoto, discardServer: discardServerPhotos };
/** Tests only: stand-ins for the photo files and the server. */
export function __setPhotoExpiryIo(over) {
  Object.assign(io, over || { removeFile: removePhoto, discardServer: discardServerPhotos });
}

let chain = Promise.resolve();

// The set open on the photo screen holds its own copy and saves it: it is left alone
// while it is open (the screen applies the 14 days itself when it opens one).
const open = new Set();
/** The photo screen has this set open. Returns the function that lets it go. */
export function holdOpenSession(id) {
  if (!id) return () => {};
  open.add(id);
  return () => { open.delete(id); };
}

/**
 * Apply the 14 days to every photo on this device. Safe to call often: calls run one
 * after another, never at once. → { kept, waiting }: how many of each went this time.
 */
export function expireOldPhotos({ now = new Date() } = {}) {
  const run = chain.then(() => expire(now));
  chain = run.catch(() => {});
  return run;
}

async function expire(now) {
  let kept = 0;
  for (const p of await listKeptPhotos()) {
    if (p.removed_at || !isRemoveDue(keptAddedAt(p), now)) continue;
    await io.removeFile(p.photo?.path);
    await markKeptPhotoRemoved(p, now);
    kept += 1;
  }

  let waiting = 0;
  if (await photosKeptForYears().catch(() => false)) return { kept, waiting };
  for (const s of await listSessions()) {
    if (s._done || open.has(s.id)) continue;
    const ids = expiringPageIds(s, now);
    const keptHere = keptPageIds(s);
    const marks = (s.pages || []).filter((p) => keptHere.has(p.id) && !p.removed_at && isRemoveDue(pageAddedAt(s, p), now))
      .map((p) => p.id);
    if (!ids.length && !marks.length) continue;
    const byId = new Map(s.pages.map((p) => [p.id, p]));
    for (const id of [...ids, ...marks]) await io.removeFile(byId.get(id)?.photo?.path);
    let next = expirePages(s, ids, now);
    if (marks.length) {
      const at = new Date(now).toISOString();
      next = { ...next, pages: next.pages.map((p) => (marks.includes(p.id) ? { ...p, removed_at: at } : p)) };
    }
    await saveSession(next);
    if (ids.length) await io.discardServer(ids, next.pages.map((p) => p.id)).catch(() => {});
    waiting += ids.length;
  }
  return { kept, waiting };
}
