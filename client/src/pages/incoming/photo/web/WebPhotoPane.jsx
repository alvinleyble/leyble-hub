import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import NavIcon from '../../../../components/layout/NavIcon';
import Spinner from '../../../../components/ui/Spinner';

// A paper's photo beside its form, on the website (ADR 0027 piece 3): shown from the
// server, as wide as the pane so a page reads at computer width, and scrolled like any
// page. + / − or a double click to zoom, drag (or scroll) to move around, Turn for a
// photo taken sideways, and the full-screen viewer the tablet has (PhotoViewer.jsx) one
// click away. Nothing here keeps the photo: it is an object URL held by the screen, gone
// when the screen closes.

const MIN = 0.5;
const MAX = 5;
const STEP = 1.5;
const BTN = `min-w-[48px] h-12 flex items-center justify-center rounded-lg bg-white/10 text-white hover:bg-white/20
             disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white`;

export const PHOTO_NOT_SHOWN = 'The photo did not load.';

/**
 * @param {Array<{ id, url, turn, label, failed }>} items  the paper's photos, in page order
 * @param {(id) => void} onTurn   turn that photo a quarter
 * @param {(index) => void} onFull  open the full-screen viewer at that photo
 * @param {(id) => void} [onRetry]  fetch a photo that did not load again
 */
export default function WebPhotoPane({ items, onTurn, onFull, onRetry, className = '' }) {
  const [index, setIndex] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [size, setSize] = useState(null); // { id, w, h } of the photo shown, once loaded
  const scroller = useRef(null);
  const drag = useRef(null);
  const keep = useRef(null); // the point to keep in the middle across a zoom
  const at = Math.min(index, Math.max(0, items.length - 1));
  const item = items[at];
  const turn = Number(item?.turn) || 0;
  const sideways = turn === 90 || turn === 270;

  // Another photo starts at 100%. Its size is kept by its id, never reset here: a photo
  // shown from memory can finish loading before this runs.
  useEffect(() => { setZoom(1); }, [at, item?.id]);
  const natural = size && size.id === item?.id ? size : null;

  const setZoomTo = (z) => {
    const next = Math.min(MAX, Math.max(MIN, z));
    const el = scroller.current;
    if (el && el.scrollWidth) {
      keep.current = {
        x: (el.scrollLeft + el.clientWidth / 2) / el.scrollWidth,
        y: (el.scrollTop + el.clientHeight / 2) / el.scrollHeight,
      };
    }
    setZoom(next);
  };
  // After a zoom, the same part of the paper stays in the middle.
  useLayoutEffect(() => {
    const el = scroller.current;
    const k = keep.current;
    keep.current = null;
    if (!el || !k) return;
    el.scrollLeft = k.x * el.scrollWidth - el.clientWidth / 2;
    el.scrollTop = k.y * el.scrollHeight - el.clientHeight / 2;
  }, [zoom]);

  const onPointerDown = (e) => {
    const el = scroller.current;
    if (!el || e.button > 0) return;
    drag.current = { x: e.clientX, y: e.clientY, left: el.scrollLeft, top: el.scrollTop };
  };
  const onPointerMove = (e) => {
    const el = scroller.current;
    if (!drag.current || !el) return;
    el.scrollLeft = drag.current.left - (e.clientX - drag.current.x);
    el.scrollTop = drag.current.top - (e.clientY - drag.current.y);
  };
  const onPointerUp = () => { drag.current = null; };

  if (!item) return null;
  // The photo as wide as the pane at 100%. Turned a quarter, its box is its height by its
  // width, so the paper still fills the pane's width and nothing is cut off.
  const ratio = natural ? natural.w / natural.h : null;
  const boxRatio = ratio ? (sideways ? 1 / ratio : ratio) : null;
  return (
    <div className={`flex flex-col rounded-xl overflow-hidden border border-slate-400 bg-slate-900 ${className}`}
         data-testid="webset-photo" data-photo-id={item.id}>
      <div className="flex flex-wrap items-center justify-center gap-2 px-3 py-2 bg-black/60 shrink-0">
        {items.length > 1 && (
          <>
            <button type="button" className={BTN} aria-label="Previous photo" disabled={at === 0}
                    onClick={() => setIndex(Math.max(0, at - 1))} data-testid="webset-photo-prev">
              <NavIcon name="chevronLeft" className="w-6 h-6" />
            </button>
            <span className="min-w-[4.5rem] text-center text-base text-white tabular-nums" data-testid="webset-photo-count">
              {at + 1} of {items.length}
            </span>
            <button type="button" className={BTN} aria-label="Next photo" disabled={at === items.length - 1}
                    onClick={() => setIndex(Math.min(items.length - 1, at + 1))} data-testid="webset-photo-next">
              <NavIcon name="chevronRight" className="w-6 h-6" />
            </button>
          </>
        )}
        <button type="button" className={BTN} aria-label="Zoom out" onClick={() => setZoomTo(zoom / STEP)} disabled={zoom <= MIN}
                data-testid="webset-photo-zoom-out">
          <NavIcon name="zoomOut" className="w-6 h-6" />
        </button>
        <span className="min-w-[4rem] text-center text-base text-white tabular-nums" data-testid="webset-photo-zoom">{Math.round(zoom * 100)}%</span>
        <button type="button" className={BTN} aria-label="Zoom in" onClick={() => setZoomTo(zoom * STEP)} disabled={zoom >= MAX}
                data-testid="webset-photo-zoom-in">
          <NavIcon name="zoomIn" className="w-6 h-6" />
        </button>
        <button type="button" className={`${BTN} px-3 text-base font-semibold`} onClick={() => onTurn(item.id)} data-testid="webset-photo-turn">
          Turn
        </button>
        <button type="button" className={`${BTN} px-3 text-base font-semibold`} onClick={() => onFull(at)} disabled={!item.url}
                data-testid="webset-photo-full">
          Full screen
        </button>
      </div>

      <div
        ref={scroller}
        className="relative flex-1 min-h-0 overflow-auto select-none cursor-grab active:cursor-grabbing"
        onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
        onPointerLeave={onPointerUp} onPointerCancel={onPointerUp}
        onDoubleClick={() => setZoomTo(zoom > 1 ? 1 : 2)}
        data-testid="webset-photo-scroll"
      >
        {item.url ? (
          <div className="relative mx-auto" style={{ width: `${zoom * 100}%`, ...(boxRatio ? { aspectRatio: String(boxRatio) } : {}) }}>
            <img
              key={item.id} src={item.url} alt={item.label || 'Photo of the paper'} draggable={false}
              onLoad={(e) => setSize({ id: item.id, w: e.currentTarget.naturalWidth || 1, h: e.currentTarget.naturalHeight || 1 })}
              className={boxRatio ? 'absolute top-1/2 left-1/2 max-w-none' : 'block w-full'}
              style={boxRatio ? {
                width: sideways ? `${ratio * 100}%` : '100%',
                transform: `translate(-50%, -50%) rotate(${turn}deg)`,
              } : undefined}
              data-testid="webset-photo-image"
            />
          </div>
        ) : item.failed ? (
          <div className="h-full flex flex-col items-center justify-center px-6 text-center gap-3">
            <p className="text-base text-white" role="alert" data-testid="webset-photo-failed">{PHOTO_NOT_SHOWN}</p>
            {onRetry && (
              <button type="button" onClick={() => onRetry(item.id)}
                      className="min-h-[48px] px-4 rounded-lg bg-white/10 text-white text-base font-semibold hover:bg-white/20
                                 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white">
                Try again
              </button>
            )}
          </div>
        ) : <div className="h-full flex items-center justify-center"><Spinner size="lg" /></div>}
      </div>
    </div>
  );
}
