import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Button from '../components/ui/Button';
import NavIcon from '../components/layout/NavIcon';

// A horizontal swipe this long (px) changes the slide; anything shorter, or more up-down
// than sideways, is left alone so a tap or a scroll is never read as a swipe.
const SWIPE_PX = 40;

// The "What's new" popup (ADR 0025): the latest showcase's slides, one at a time. Nothing
// moves on its own — a slide changes only by a swipe, Next / Back or the arrow keys — and
// it can be closed from the first slide.
//
// Fit: each clip is an ordinary <img> shown whole inside the space there is, in its own
// proportions. `w-auto h-auto max-w-full` plus a height cap never stretches, crops or
// zooms it, and never draws it larger than its own size; a phone shows the same tablet
// recording, smaller.
export default function WhatsNewModal({ showcase, onClose }) {
  const slides = showcase.slides;
  const [index, setIndex] = useState(0);
  const last = index === slides.length - 1;
  const panelRef = useRef(null);
  const start = useRef(null);

  const go = useCallback((delta) => {
    setIndex((i) => Math.min(slides.length - 1, Math.max(0, i + delta)));
  }, [slides.length]);

  useEffect(() => { panelRef.current?.focus(); }, []);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowRight') go(1);
      else if (e.key === 'ArrowLeft') go(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, go]);

  const onPointerDown = (e) => { start.current = { x: e.clientX, y: e.clientY }; };
  const onPointerUp = (e) => {
    const from = start.current;
    start.current = null;
    if (!from) return;
    const dx = e.clientX - from.x;
    const dy = e.clientY - from.y;
    if (Math.abs(dx) < SWIPE_PX || Math.abs(dx) <= Math.abs(dy)) return;
    go(dx < 0 ? 1 : -1);
  };

  const slide = slides[index];

  const content = (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="whats-new-title"
      data-testid="whats-new"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        // Focused so a screen reader starts in the dialog; it is not a control, so no ring.
        className="my-auto flex w-full max-w-4xl flex-col overflow-hidden rounded-2xl bg-white shadow-2xl outline-none
                   focus-visible:ring-0 focus-visible:ring-offset-0"
      >
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 py-2 pl-4 pr-2 sm:pl-6">
          <h2 id="whats-new-title" className="text-xl font-bold text-slate-900">What&rsquo;s new</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            data-testid="whats-new-close"
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl text-slate-600
                       hover:bg-slate-100 hover:text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <NavIcon name="close" className="h-6 w-6" />
          </button>
        </div>

        <div
          className="select-none bg-slate-900 px-0 py-2 sm:px-2"
          style={{ touchAction: 'pan-y' }}
          onPointerDown={onPointerDown}
          onPointerUp={onPointerUp}
          onPointerCancel={() => { start.current = null; }}
          data-testid="whats-new-stage"
        >
          <img
            key={slide.clip}
            src={slide.clip}
            alt={slide.description}
            draggable={false}
            className="mx-auto block h-auto w-auto max-w-full"
            // Room for the title, text and buttons under it on a tablet held sideways; a
            // short phone held sideways keeps at least 60% of its height for the clip and
            // scrolls to the text.
            style={{ maxHeight: 'max(calc(100dvh - 16rem), 60dvh)' }}
            data-testid="whats-new-clip"
          />
        </div>

        <p
          className="px-4 pt-4 text-lg leading-snug text-slate-900 sm:px-6"
          aria-live="polite"
          data-testid="whats-new-text"
        >
          {slide.text}
        </p>

        {/* On a narrow phone the buttons wrap under the position rather than squeeze it out. */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <span className="flex items-center gap-1.5" aria-hidden="true">
              {slides.map((s, i) => (
                <span
                  key={s.clip}
                  className={`block h-2.5 rounded-full transition-all ${i === index ? 'w-6 bg-blue-700' : 'w-2.5 bg-slate-300'}`}
                  data-testid="whats-new-dot"
                  data-current={i === index ? 'true' : 'false'}
                />
              ))}
            </span>
            <span className="whitespace-nowrap text-sm text-slate-600" data-testid="whats-new-position">
              {index + 1} of {slides.length}
            </span>
          </div>
          <div className="ml-auto flex shrink-0 gap-2">
            {index > 0 && (
              <Button variant="secondary" onClick={() => go(-1)} data-testid="whats-new-back">Back</Button>
            )}
            <Button onClick={last ? onClose : () => go(1)} data-testid="whats-new-next">
              {last ? 'Done' : 'Next'}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );

  return createPortal(content, document.body);
}
