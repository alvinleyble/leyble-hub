import React from 'react';
import NavIcon from '../../../components/layout/NavIcon';
import Button from '../../../components/ui/Button';
import { checkWords } from './photoCheck.js';
import { photoSrc, screenTurn } from './textReader.js';

// The summary of what was picked, at the top of the photo screen: what needs doing now
// while the papers are still at hand, then one line for the rest (photoCheck.js). It never
// blocks reviewing or Confirm.

const TODO = new Set(['missing', 'unread', 'poor']);

/**
 * @param {object[]} items       chosenCheck(session, state)
 * @param {object[]} pages       the session's pages, for the thumbnails
 * @param {string|false} adding  the photo source being added, or false
 * @param {Function} onAdd       open the photo picker to add to this set
 * @param {Function} onAgain     (pageId, source) choose or take this photo again
 * @param {Function} onLeaveOut  (pageId) take this photo out of the set
 * @param {Function} onView      (pageId) open this photo
 */
export default function PhotoCheck({ items, pages, adding, onAdd, onAgain, onLeaveOut, onView }) {
  const todo = items.filter((i) => TODO.has(i.kind));
  const told = items.filter((i) => !TODO.has(i.kind) && i.kind !== 'ready');
  const ready = items.find((i) => i.kind === 'ready');
  const busy = Boolean(adding);
  return (
    <section className="px-4 sm:px-6 pt-5" aria-labelledby="photofill-picked-title" data-testid="photofill-picked">
      <div className="rounded-xl border border-slate-300 bg-white p-4 space-y-3">
        <h3 id="photofill-picked-title" className="text-sm font-bold text-slate-600 uppercase tracking-widest">What was picked</h3>
        {todo.length > 0 && (
          <ul className="space-y-3">
            {todo.map((item) => {
              const w = checkWords(item);
              const page = item.pageId ? pages.find((p) => p.id === item.pageId) : null;
              return (
                <li key={item.key} className="p-3 rounded-lg border-2 border-amber-500 bg-amber-50"
                    data-testid={`photofill-picked-${item.kind}`}>
                  <div className="flex items-start gap-3">
                    {page?.photo && (
                      <button type="button" onClick={() => onView(item.pageId)} aria-label={`Open photo ${item.photo}`}
                              className="w-12 h-16 shrink-0 rounded border border-slate-300 bg-slate-200 overflow-hidden
                                         focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                              data-testid="photofill-picked-thumb">
                        <img src={photoSrc(page.photo, { thumb: true })} alt="" className="w-full h-full object-cover"
                             style={{ transform: `rotate(${screenTurn(page.photo, { thumb: true })}deg)` }} />
                      </button>
                    )}
                    <div className="min-w-0 flex-1">
                      {w.title && <p className="text-base font-semibold text-amber-950 break-words">{w.title}</p>}
                      <p className="text-base text-amber-950 break-words flex items-start gap-2" data-testid="photofill-picked-text">
                        {!w.title && <NavIcon name="warning" className="w-5 h-5 shrink-0 mt-0.5" />}
                        <span>{w.text}</span>
                      </p>
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {item.kind === 'missing' ? (
                      <Button size="sm" variant="secondary" onClick={onAdd} disabled={busy} loading={adding === 'pick'}
                              data-testid="photofill-picked-add">
                        <NavIcon name="photo" className="w-5 h-5" /> {w.action}
                      </Button>
                    ) : (
                      <>
                        <Button size="sm" variant="secondary" onClick={() => onAgain(item.pageId, item.source)} disabled={busy}
                                data-testid="photofill-picked-again">
                          <NavIcon name={item.source === 'camera' ? 'camera' : 'photo'} className="w-5 h-5" /> {w.action}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => onLeaveOut(item.pageId)} disabled={busy}
                                data-testid="photofill-picked-leave-out">
                          Leave it out
                        </Button>
                      </>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {told.length > 0 && (
          <ul className="space-y-1">
            {told.map((item) => (
              <li key={item.key} className="text-base text-slate-800 break-words"
                  data-testid={item.kind === 'repeat' ? 'photofill-repeats' : `photofill-picked-${item.kind}`}>
                {checkWords(item).text}
              </li>
            ))}
          </ul>
        )}
        {ready && (
          <p className="text-base text-slate-900 font-semibold flex items-start gap-2" data-testid="photofill-picked-ready">
            {todo.length === 0 && <NavIcon name="check" className="w-5 h-5 shrink-0 mt-0.5 text-green-700" />}
            <span>{checkWords(ready).text}</span>
          </p>
        )}
      </div>
    </section>
  );
}
