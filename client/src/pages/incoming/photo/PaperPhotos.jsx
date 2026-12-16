import React, { useEffect, useState } from 'react';
import NavIcon from '../../../components/layout/NavIcon';
import { photosForTruckload, subscribePhotoSessions } from '../../../offline/paperPhotos.js';
import { photoSrc, screenTurn } from './textReader.js';
import PhotoViewer from './PhotoViewer.jsx';
import { api } from '../../../api/client';
import { checkIsOnline } from '../../../offline/status.js';
import { manilaDay } from '../../../utils/sivArchive.js';
import { fmtDay } from '../../../utils/priceHistory.js';

// The photos this device kept of a truckload's papers, and — for an SIV whose photos
// this device does not hold — the one the server kept (migration 059), fetched only
// when its SIV is opened, one photo at a time.
//
// A photo is kept 14 days after the day it was added (ADR 0023): after that its place
// shows one plain line saying so, never a broken picture. The paper itself is kept on site.

export const NOT_ON_THIS_DEVICE = 'No photos of these papers on this device.';
export const PHOTO_NEEDS_CONNECTION = 'The photo of this SIV needs a connection.';
export const NO_PHOTOS = 'No photos of these papers.';

/** "Photo removed 14 days after it was added (Dec 29, 2026)", or for several, "2 photos …". */
export function removedPhotoText(n, day) {
  const what = n === 1 ? 'Photo removed 14 days after it was added' : `${n} photos removed 14 days after they were added`;
  return day ? `${what} (${fmtDay(day)})` : what;
}

/** The line in place of removed photos: one per day they went. `days` holds each photo's day. */
export function RemovedPhotos({ days, testId = 'paper-photo-removed' }) {
  if (!days?.length) return null;
  const byDay = new Map();
  for (const d of days) byDay.set(d || '', (byDay.get(d || '') || 0) + 1);
  return (
    <div className="space-y-1">
      {[...byDay].sort(([a], [b]) => a.localeCompare(b)).map(([day, n]) => (
        <p key={day || 'none'} className="flex items-start gap-2 text-base text-slate-700" data-testid={testId}>
          <NavIcon name="photo" className="w-5 h-5 mt-0.5 shrink-0 text-slate-500" />
          <span>{removedPhotoText(n, day || null)}</span>
        </p>
      ))}
    </div>
  );
}

/** "Photo kept until Dec 28": on a paper not entered yet, the last day its photo is kept. */
export const keptUntilText = (day, n = 1) => `${n === 1 ? 'Photo' : 'Photos'} kept until ${fmtDay(day, { year: false })}`;

/**
 * The photos the server kept with one SIV (migration 059): [{ id, page_n, page_of,
 * added_at, removed_at }], [] for none or an older server without photos. Throws with no
 * connection. The one way the app asks the server for an SIV's photos: the strip below
 * and the Report button (sivReport.js) both go through it and fetchServerPhoto.
 */
export async function listServerPhotos(deliveryId) {
  try {
    const rows = await api.get(`/incoming/photos?delivery_id=${encodeURIComponent(deliveryId)}`);
    return Array.isArray(rows) ? rows : [];
  } catch (err) {
    if (err?.status) return [];
    throw err;
  }
}

/** One kept photo's bytes, as a Blob. Throws for a removed one (410) or no connection. */
export function fetchServerPhoto(photoId) {
  return api.request(`/incoming/photos/${photoId}`, { binary: true, timeoutMs: 30_000 });
}

/**
 * The server's photo of one SIV, for a device that does not hold it: nothing at all when
 * the server kept none (or is an older one without photos), a plain line with no
 * connection. Each page is fetched only when shown.
 */
export function ServerPaperPhoto({ deliveryId, name, onList }) {
  const [list, setList] = useState(null); // null loading · [] none · [{ id, page_n, page_of }]
  const [offline, setOffline] = useState(false);
  const [at, setAt] = useState(0);
  const [src, setSrc] = useState(null);
  const [viewing, setViewing] = useState(false);

  useEffect(() => {
    let alive = true;
    if (!checkIsOnline()) { setOffline(true); return undefined; }
    listServerPhotos(deliveryId)
      .then((rows) => { if (alive) { setList(rows); onList?.(rows); } })
      .catch((err) => { if (alive) { if (err?.status) { setList([]); onList?.([]); } else setOffline(true); } });
    return () => { alive = false; };
  }, [deliveryId]);

  // Removed 14 days after they were added: listed, never fetched.
  const kept = (list || []).filter((p) => !p.removed_at);
  const gone = (list || []).filter((p) => p.removed_at);
  const shown = kept[at] || null;
  useEffect(() => {
    if (!shown) return undefined;
    let alive = true;
    let url = null;
    setSrc(null);
    fetchServerPhoto(shown.id)
      .then((blob) => {
        if (!alive || !(blob instanceof Blob)) return;
        url = URL.createObjectURL(blob);
        setSrc(url);
      })
      .catch((err) => { if (alive && !err?.status) setOffline(true); });
    return () => { alive = false; if (url) URL.revokeObjectURL(url); };
  }, [shown?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (offline) return <p className="text-base text-slate-700" data-testid="siv-server-photo-offline">{PHOTO_NEEDS_CONNECTION}</p>;
  if (!list?.length) return null;
  const removedLine = <RemovedPhotos days={gone.map((p) => manilaDay(p.removed_at))} testId="siv-server-photo-removed" />;
  if (!shown) return <div data-testid="siv-server-photo">{removedLine}</div>;
  const label = shown.page_of > 1 && shown.page_n ? `${name} · page ${shown.page_n} of ${shown.page_of}` : name;
  return (
    <div data-testid="siv-server-photo" className="space-y-2">
      {gone.length > 0 && removedLine}
      <button type="button" onClick={() => src && setViewing(true)} disabled={!src}
              className="relative w-24 h-24 rounded-lg overflow-hidden border border-slate-300 bg-slate-100 flex items-center justify-center
                         focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              aria-label={`Open photo: ${label}`} data-testid="siv-server-photo-thumb">
        {src ? <img src={src} alt="" className="w-full h-full object-contain" /> : <NavIcon name="photo" className="w-6 h-6 text-slate-500" />}
      </button>
      {kept.length > 1 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {kept.map((p, i) => (
            <button key={p.id} type="button" onClick={() => setAt(i)} aria-pressed={i === at}
                    className={`min-w-12 h-12 px-3 rounded-lg border text-base font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600
                                ${i === at ? 'border-blue-700 bg-blue-50 text-blue-900' : 'border-slate-300 bg-white text-slate-800'}`}>
              {p.page_n || i + 1}
            </button>
          ))}
        </div>
      )}
      {viewing && src && <PhotoViewer items={[{ photo: { url: src }, label }]} start={0} onClose={() => setViewing(false)} />}
    </div>
  );
}

/**
 * A truckload's photos the server kept, for a device holding none of its own: each SIV's,
 * under its name, as an opened SIV shows them (ServerPaperPhoto). One plain line when the
 * server kept none either.
 * @param {object[]} sivs  the truckload's SIVs on the server ({ id, delivery_no })
 */
export function ServerTruckloadPhotos({ sivs }) {
  const [counts, setCounts] = useState({}); // siv id → photos the server kept
  const ids = sivs.map((d) => String(d.id)).join(',');
  useEffect(() => { setCounts({}); }, [ids]);
  const none = sivs.length === 0 || sivs.every((d) => counts[d.id] === 0);
  return (
    <div className="mt-2 space-y-3" data-testid="truckload-server-photos">
      {none && <p className="text-base text-slate-700" data-testid="truckload-photos-none">{NO_PHOTOS}</p>}
      {sivs.map((d) => (
        <div key={d.id} hidden={!counts[d.id]} className="space-y-1" data-testid="truckload-server-siv-photos">
          <p className="text-sm font-semibold text-slate-700">SIV {d.delivery_no}</p>
          <ServerPaperPhoto deliveryId={d.id} name={`SIV ${d.delivery_no}`}
                            onList={(rows) => setCounts((c) => ({ ...c, [d.id]: rows.length }))} />
        </div>
      ))}
    </div>
  );
}

/** This device's photos of a truckload: { manifest, sivs: Map(deliveryNoKey → photos), count, removed }. */
export function usePaperPhotos({ shipment_no, sivs, truckload = null }) {
  const [photos, setPhotos] = useState({ manifest: [], sivs: new Map(), count: 0, removed: 0 });
  const sivKey = (sivs || []).map((s) => `${s.delivery_no}:${s.load_no || ''}`).join('|');
  const truckKey = `${truckload?.id || ''}|${(truckload?.client_keys || []).join(',')}`;
  useEffect(() => {
    let alive = true;
    const load = () => photosForTruckload({ shipment_no, sivs, truckload }).then((p) => { if (alive) setPhotos(p); }).catch(() => {});
    load();
    const off = subscribePhotoSessions(load);
    return () => { alive = false; off(); };
  }, [shipment_no, sivKey, truckKey]); // eslint-disable-line react-hooks/exhaustive-deps
  return photos;
}

const pageLabel = (p, name) => (p.page?.of > 1 && p.page?.n ? `${name} · page ${p.page.n} of ${p.page.of}` : name);

/**
 * Thumbnails of one paper's photos; each opens full screen. A photo removed after its
 * fourteen days (`removedDay`) is one plain line instead. Renders nothing when there are
 * none, unless `emptyNote` is given.
 */
export function PaperPhotoStrip({ photos: all, name, emptyNote = null, testId = 'paper-photos' }) {
  const [viewing, setViewing] = useState(null);
  if (!all?.length) return emptyNote ? <p className="text-sm text-slate-600" data-testid={`${testId}-none`}>{emptyNote}</p> : null;
  const photos = all.filter((p) => !p.removedDay && p.photo);
  const gone = all.filter((p) => p.removedDay || !p.photo);
  const items = photos.map((p) => ({ photo: p.photo, label: pageLabel(p, p.paperName || name) }));
  return (
    <div data-testid={testId} className="space-y-2">
      {gone.length > 0 && <RemovedPhotos days={gone.map((p) => p.removedDay || null)} />}
      {photos.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {photos.map((p, i) => (
            <button
              key={p.id} type="button" onClick={() => setViewing(i)}
              className="relative w-24 h-24 rounded-lg overflow-hidden border border-slate-300 bg-slate-100
                         focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              aria-label={`Open photo: ${items[i].label}`} data-testid="paper-photo-thumb"
            >
              <img src={photoSrc(p.photo, { thumb: true })} alt="" className="w-full h-full object-contain"
                   style={{ transform: `rotate(${screenTurn(p.photo, { thumb: true })}deg)` }} />
              <span className="absolute bottom-0 inset-x-0 bg-black/60 text-white text-sm py-0.5 flex items-center justify-center gap-1">
                <NavIcon name="photo" className="w-4 h-4" />{p.page?.n && p.page?.of > 1 ? `${p.page.n}/${p.page.of}` : 'Photo'}
              </span>
            </button>
          ))}
        </div>
      )}
      {viewing !== null && <PhotoViewer items={items} start={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
}
