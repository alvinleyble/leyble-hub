import React, { useCallback, useEffect, useRef, useState } from 'react';
import NavIcon from '../../../components/layout/NavIcon';
import Button from '../../../components/ui/Button';
import { useToast } from '../../../components/ui/Toast';
import { checkIsOnline } from '../../../offline/status.js';
import {
  addTakenPhotos, finishTaking, loadRecord, newTakenSet, removeTakenPhoto, runPhotoSets, subscribePhotoSets,
} from '../../../offline/photoSets.js';
import { pickPhotos, photoSrc, readerAvailable, screenTurn, takePhoto } from './textReader.js';
import PhotoViewer from './PhotoViewer.jsx';

// "+ New SIV" → Camera or Gallery: take or choose the photos of the papers, and nothing
// else. Nothing is read here. The photos are one set in "To enter" (offline/photoSets.js),
// each sent as soon as it is taken or chosen — or, with no connection, kept here and sent
// when the line is back. Whoever enters opens the set from "To enter", on any device.

function photoCaption(p, online) {
  if (p.state === 'sent') return { text: 'Sent', tone: 'text-green-800 font-semibold' };
  if (p.state === 'gone') return { text: p.why === 'too_large' ? 'Over 10 MB. Not sent.' : 'Not sent.', tone: 'text-red-800 font-semibold' };
  return online ? { text: 'Sending…', tone: 'text-blue-800' } : { text: 'Not sent yet', tone: 'text-slate-700' };
}

/**
 * @param {'camera'|'pick'} [start]  open the camera or the chooser at once
 * @param {Function} onClose
 */
export default function PhotoTakeScreen({ start = null, byName = null, onClose }) {
  const { addToast } = useToast();
  const [set, setSet] = useState(() => newTakenSet({ byName }));
  const setRef = useRef(set);
  const [adding, setAdding] = useState(false);
  const [online, setOnline] = useState(() => checkIsOnline());
  const [viewer, setViewer] = useState(null);

  const reload = useCallback(async () => {
    const held = await loadRecord(setRef.current.key);
    if (held) { setRef.current = held; setSet(held); }
  }, []);
  useEffect(() => subscribePhotoSets(() => { reload().catch(() => {}); }), [reload]);
  useEffect(() => {
    const on = () => { setOnline(checkIsOnline()); runPhotoSets().catch(() => {}); };
    window.addEventListener('online', on);
    window.addEventListener('offline', on);
    return () => { window.removeEventListener('online', on); window.removeEventListener('offline', on); };
  }, []);

  const add = async (source) => {
    if (!readerAvailable()) {
      addToast('Photos are taken in the app on a device.', 'error');
      return;
    }
    setAdding(source);
    try {
      const photos = source === 'camera'
        ? await takePhoto().then((r) => (r?.cancelled || !r?.photo ? [] : [r.photo]))
        : await pickPhotos();
      if (!photos.length) return;
      const next = await addTakenPhotos(setRef.current, photos);
      setRef.current = next;
      setSet(next);
      setOnline(checkIsOnline());
    } catch (err) {
      addToast(err?.message || 'No photo was added.', 'error');
    } finally {
      setAdding(false);
    }
  };

  // Straight into the camera or the chooser, once.
  const started = useRef(false);
  useEffect(() => {
    if (started.current || !start) return;
    started.current = true;
    add(start === 'camera' ? 'camera' : 'pick');
  }, [start]); // eslint-disable-line react-hooks/exhaustive-deps

  const done = async () => {
    await finishTaking(setRef.current).catch(() => {});
    onClose();
  };

  const remove = async (photoId) => {
    const next = await removeTakenPhoto(setRef.current, photoId);
    setRef.current = next;
    setSet(next);
  };

  const photos = set.photos || [];
  const live = photos.filter((p) => p.state !== 'gone');
  const sent = live.filter((p) => p.state === 'sent').length;
  const status = !photos.length ? 'Take a photo of each page.'
    : sent === live.length ? 'Sent to To enter.'
      : online ? `Sending ${sent + 1} of ${live.length}…`
        : 'No connection. They send when connected.';

  return (
    <div className="fixed inset-0 z-50 bg-slate-100 flex flex-col" role="dialog" aria-modal="true" aria-labelledby="phototake-title"
         data-testid="phototake-screen">
      <div className="flex items-start justify-between gap-3 px-4 sm:px-6 py-3 border-b border-slate-400 bg-white shrink-0">
        <div className="min-w-0">
          <h2 id="phototake-title" className="text-xl font-bold text-slate-900">New photos</h2>
          <p className="text-base text-slate-700">They go to To enter.</p>
        </div>
        <button onClick={done} aria-label="Close" data-testid="phototake-close"
                className="w-12 h-12 shrink-0 flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-700
                           hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600">
          <NavIcon name="close" className="w-6 h-6" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5">
        <p className="text-base font-semibold text-slate-900 mb-4" role="status" data-testid="phototake-status">{status}</p>
        {photos.length > 0 && (
          <ul className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3" data-testid="phototake-photos">
            {photos.map((p, i) => {
              const cap = photoCaption(p, online);
              return (
                <li key={p.id} className="rounded-lg border-2 border-slate-300 overflow-hidden bg-white" data-testid="phototake-photo" data-state={p.state}>
                  {p.photo && p.state !== 'sent' ? (
                    <button type="button" onClick={() => setViewer({ items: [{ photo: p.photo, label: `Photo ${i + 1}` }], start: 0 })}
                            className="block w-full h-32 bg-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600"
                            aria-label={`Open photo ${i + 1}`}>
                      <img src={photoSrc(p.photo, { thumb: true })} alt="" className="w-full h-full object-contain"
                           style={{ transform: `rotate(${screenTurn(p.photo, { thumb: true })}deg)` }} />
                    </button>
                  ) : (
                    // Sent: the file left this device; the server has it.
                    <div className="w-full h-32 bg-slate-100 flex items-center justify-center">
                      <NavIcon name="check" className="w-10 h-10 text-green-700" />
                    </div>
                  )}
                  <div className="p-2 flex items-center justify-between gap-1">
                    <p className={`text-base ${cap.tone}`} data-testid="phototake-photo-caption">Photo {i + 1} · {cap.text}</p>
                    <button type="button" onClick={() => remove(p.id)} aria-label={`Remove photo ${i + 1}`}
                            className="w-12 h-12 shrink-0 flex items-center justify-center rounded-lg text-slate-500 hover:text-red-700 hover:bg-red-50
                                       focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                            data-testid="phototake-photo-remove">
                      <NavIcon name="close" className="w-5 h-5" />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="shrink-0 border-t border-slate-400 bg-white px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          <Button variant={photos.length ? 'secondary' : 'primary'} onClick={() => add('camera')} loading={adding === 'camera'}
                  disabled={Boolean(adding)} data-testid="phototake-take">
            <NavIcon name="camera" className="w-5 h-5" /> Take a photo
          </Button>
          <Button variant="secondary" onClick={() => add('pick')} loading={adding === 'pick'} disabled={Boolean(adding)} data-testid="phototake-pick">
            <NavIcon name="photo" className="w-5 h-5" /> Choose photos
          </Button>
        </div>
        <Button size="lg" variant={photos.length ? 'primary' : 'secondary'} onClick={done} data-testid="phototake-done">Done</Button>
      </div>
      {viewer && <PhotoViewer items={viewer.items} start={viewer.start} onClose={() => setViewer(null)} />}
    </div>
  );
}
