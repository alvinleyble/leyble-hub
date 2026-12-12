import React, { useEffect, useState } from 'react';
import NavIcon from '../../../components/layout/NavIcon';
import { photosForTruckload, subscribePhotoSessions } from '../../../offline/paperPhotos.js';
import { photoSrc, screenTurn } from './textReader.js';
import PhotoViewer from './PhotoViewer.jsx';

// The photos this device kept of a truckload's papers. Photos stay on the device that
// took them: another device shows the same truckload without them, and says so.

export const NOT_ON_THIS_DEVICE = 'No photos of these papers on this device. Photos are kept on the device that took them.';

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
