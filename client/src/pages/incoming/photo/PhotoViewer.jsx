import React, { useEffect, useRef, useState } from 'react';
import NavIcon from '../../../components/layout/NavIcon';
import { photoSrc } from './textReader.js';

// A photo of a paper, full screen: pinch or the + / − buttons to zoom, drag to move
// around, double-tap to zoom in on a spot and back. Shown the right way up — the turn
// the reader needed is applied for display only; the file itself is never changed.

const MIN = 1;
const MAX = 6;
const BTN = `w-12 h-12 flex items-center justify-center rounded-lg bg-white/10 text-white
             hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white`;

/**
 * @param {Array<{photo, label}>} items  the photos to step through
 * @param {number} [start]
 */
export default function PhotoViewer({ items, start = 0, onClose }) {
  const [index, setIndex] = useState(start);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [broken, setBroken] = useState(false);
  const pointers = useRef(new Map());
  const pinch = useRef(null);
  const drag = useRef(null);
  const item = items[index];
  const turn = Number(item?.photo?.turn) || 0;
  const sideways = turn === 90 || turn === 270;

  useEffect(() => { setZoom(1); setPan({ x: 0, y: 0 }); setBroken(false); }, [index]);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);

  const clamp = (z) => Math.min(MAX, Math.max(MIN, z));
  const setZoomTo = (z) => { const next = clamp(z); setZoom(next); if (next === 1) setPan({ x: 0, y: 0 }); };

  const onPointerDown = (e) => {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      pinch.current = { dist: Math.hypot(a.x - b.x, a.y - b.y), zoom };
      drag.current = null;
    } else {
      drag.current = { x: e.clientX, y: e.clientY, pan };
    }
  };
  const onPointerMove = (e) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch.current && pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      setZoomTo(pinch.current.zoom * (Math.hypot(a.x - b.x, a.y - b.y) / (pinch.current.dist || 1)));
    } else if (drag.current && zoom > 1) {
      setPan({ x: drag.current.pan.x + (e.clientX - drag.current.x), y: drag.current.pan.y + (e.clientY - drag.current.y) });
    }
  };
  const onPointerUp = (e) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size < 2) pinch.current = null;
    if (pointers.current.size === 0) drag.current = null;
  };

  const src = photoSrc(item?.photo);
  const fit = sideways
    ? { maxWidth: 'calc(100vh - 9rem)', maxHeight: '100vw' }
    : { maxWidth: '100vw', maxHeight: 'calc(100vh - 9rem)' };

  return (
    <div className="fixed inset-0 z-[80] bg-black flex flex-col" role="dialog" aria-modal="true"
         aria-label={item?.label || 'Photo'} data-testid="photo-viewer">
      <div className="flex items-center justify-between gap-2 px-3 py-2 bg-black/80 text-white shrink-0">
        <p className="min-w-0 text-base font-semibold break-words">
          {item?.label}{items.length > 1 ? <span className="text-slate-300"> · {index + 1} of {items.length}</span> : null}
        </p>
        <button type="button" onClick={onClose} aria-label="Close photo" className={BTN} data-testid="photo-viewer-close">
          <NavIcon name="close" className="w-6 h-6" />
        </button>
      </div>

      <div
        className="flex-1 overflow-hidden flex items-center justify-center touch-none select-none"
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
        onDoubleClick={() => setZoomTo(zoom > 1 ? 1 : 2.5)}
        onWheel={(e) => setZoomTo(zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2))}
      >
        {broken || !src ? (
          <p className="text-base text-white px-6 text-center">This photo is no longer on this device.</p>
        ) : (
          <img
            src={src} alt={item?.label || 'Photo of the paper'} draggable={false} onError={() => setBroken(true)}
            style={{ ...fit, transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom}) rotate(${turn}deg)`, transition: pinch.current ? 'none' : 'transform 80ms' }}
            data-testid="photo-viewer-image"
          />
        )}
      </div>

      <div className="flex items-center justify-center gap-3 px-3 py-3 bg-black/80 shrink-0">
        {items.length > 1 && (
          <button type="button" className={BTN} aria-label="Previous photo" disabled={index === 0}
                  onClick={() => setIndex((i) => Math.max(0, i - 1))}>
            <NavIcon name="chevronLeft" className="w-6 h-6" />
          </button>
        )}
        <button type="button" className={BTN} aria-label="Zoom out" onClick={() => setZoomTo(zoom / 1.5)} disabled={zoom <= MIN}>
          <NavIcon name="zoomOut" className="w-6 h-6" />
        </button>
        <span className="min-w-[4rem] text-center text-base text-white tabular-nums">{Math.round(zoom * 100)}%</span>
        <button type="button" className={BTN} aria-label="Zoom in" onClick={() => setZoomTo(zoom * 1.5)} disabled={zoom >= MAX}
                data-testid="photo-viewer-zoom-in">
          <NavIcon name="zoomIn" className="w-6 h-6" />
        </button>
        {items.length > 1 && (
          <button type="button" className={BTN} aria-label="Next photo" disabled={index === items.length - 1}
                  onClick={() => setIndex((i) => Math.min(items.length - 1, i + 1))}>
            <NavIcon name="chevronRight" className="w-6 h-6" />
          </button>
        )}
      </div>
    </div>
  );
}
