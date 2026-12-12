import React, { useEffect, useState } from 'react';
import NavIcon from '../../../components/layout/NavIcon';
import { photosForTruckload, subscribePhotoSessions } from '../../../offline/paperPhotos.js';
import { photoSrc, screenTurn } from './textReader.js';
import PhotoViewer from './PhotoViewer.jsx';
import { api } from '../../../api/client';
import { checkIsOnline } from '../../../offline/status.js';

// The photos this device kept of a truckload's papers, and — for an SIV whose photos
// this device does not hold — the one the server kept (migration 059), fetched only
// when its SIV is opened, one photo at a time.

export const NOT_ON_THIS_DEVICE = 'No photos of these papers on this device.';
export const PHOTO_NEEDS_CONNECTION = 'The photo of this SIV needs a connection.';

/**
 * The server's photo of one SIV, for a device that does not hold it: nothing at all when
 * the server kept none (or is an older one without photos), a plain line with no
 * connection. Each page is fetched only when shown.
 */
export function ServerPaperPhoto({ deliveryId, name }) {
  const [list, setList] = useState(null); // null loading · [] none · [{ id, page_n, page_of }]
  const [offline, setOffline] = useState(false);
  const [at, setAt] = useState(0);
  const [src, setSrc] = useState(null);
  const [viewing, setViewing] = useState(false);

  useEffect(() => {
    let alive = true;
    if (!checkIsOnline()) { setOffline(true); return undefined; }
    api.get(`/incoming/photos?delivery_id=${encodeURIComponent(deliveryId)}`)
      .then((rows) => { if (alive) setList(Array.isArray(rows) ? rows : []); })
      .catch((err) => { if (alive) { if (err?.status) setList([]); else setOffline(true); } });
    return () => { alive = false; };
  }, [deliveryId]);

  const shown = list?.[at] || null;
  useEffect(() => {
    if (!shown) return undefined;
    let alive = true;
    let url = null;
    setSrc(null);
    api.request(`/incoming/photos/${shown.id}`, { binary: true, timeoutMs: 30_000 })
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
  const label = shown.page_of > 1 && shown.page_n ? `${name} · page ${shown.page_n} of ${shown.page_of}` : name;
  return (
    <div data-testid="siv-server-photo">
      <button type="button" onClick={() => src && setViewing(true)} disabled={!src}
              className="relative w-24 h-24 rounded-lg overflow-hidden border border-slate-300 bg-slate-100 flex items-center justify-center
                         focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
              aria-label={`Open photo: ${label}`} data-testid="siv-server-photo-thumb">
        {src ? <img src={src} alt="" className="w-full h-full object-contain" /> : <NavIcon name="photo" className="w-6 h-6 text-slate-500" />}
      </button>
      {list.length > 1 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {list.map((p, i) => (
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

/** This device's photos of a truckload: { manifest, sivs: Map(deliveryNoKey → photos), count }. */
export function usePaperPhotos({ shipment_no, sivs, truckload = null }) {
  const [photos, setPhotos] = useState({ manifest: [], sivs: new Map(), count: 0 });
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
 * Thumbnails of one paper's photos; each opens full screen. Renders nothing when there
 * are none, unless `emptyNote` is given.
 */
export function PaperPhotoStrip({ photos, name, emptyNote = null, testId = 'paper-photos' }) {
  const [viewing, setViewing] = useState(null);
  if (!photos?.length) return emptyNote ? <p className="text-sm text-slate-600" data-testid={`${testId}-none`}>{emptyNote}</p> : null;
  const items = photos.map((p) => ({ photo: p.photo, label: pageLabel(p, p.paperName || name) }));
  return (
    <div data-testid={testId}>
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
      {viewing !== null && <PhotoViewer items={items} start={viewing} onClose={() => setViewing(null)} />}
    </div>
  );
}
