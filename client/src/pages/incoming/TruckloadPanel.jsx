import React, { useCallback, useEffect, useMemo, useState } from 'react';
import NavIcon from '../../components/layout/NavIcon';
import { api } from '../../api/client';
import { useToast } from '../../components/ui/Toast';
import Button from '../../components/ui/Button';
import Spinner from '../../components/ui/Spinner';
import OfflineBanner from '../../components/ui/OfflineBanner';
import { TagBadge } from '../../components/ui/Badge';
import { useOfflineStatus } from '../../offline/status.js';
import { patchQueuedPayload } from '../../offline/outbox.js';
import { heldTruckloadDetail, papersFor, rememberTruckloadDetail } from '../../offline/truckloads.js';
import { formatPeso } from '../../utils/money';
import { paperNumberKey } from '../../utils/sivTotals.js';
import { SivDetail, fmtWhen, savedAmount } from './SivDetail.jsx';
import { PaymentPill } from './partnerkonnect/PartnerKonnectCheckList.jsx';
import {
  NOT_ON_THIS_DEVICE, PaperPhotoStrip, ServerPaperPhoto, ServerTruckloadPhotos, usePaperPhotos,
} from './photo/PaperPhotos.jsx';
import DeliveryFormModal from './DeliveryFormModal';
import { DeleteForGoodDialog, TruckloadDayDialog, fmtDay } from './TruckloadDialogs.jsx';
import { manifestLine } from '../../utils/truckloadCheck.js';
import {
  MANIFEST_LINE, MARKS, historyLabel, manifestLineWords, plural, statusLabel, statusTone, truckloadNumber,
} from './truckloadStatus.js';
import { WEBSITE } from '../../config/website';

const PILL = 'inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-sm font-semibold border whitespace-nowrap';
const SECTION = 'px-4 sm:px-6 py-5 border-b border-slate-400';
const SECTION_TITLE = 'text-sm font-bold text-slate-600 uppercase tracking-widest';
// Where the truckload's day came from (migration 060); a person's day says nothing.
const DAY_SOURCE_WORDS = { guess: 'From the SIV’s printed date', ar: 'From the AR' };

export function Pill({ tone, children, testId }) {
  return <span className={`${PILL} ${tone}`} data-testid={testId}>{children}</span>;
}

/**
 * The papers check's one line on the truckload: "Load manifest · All papers in", or the
 * article and the cases short. Nothing at all with no manifest read.
 */
export function ManifestLine({ line }) {
  if (!line) return null;
  const tone = line.all_in ? MANIFEST_LINE.allIn.tone : MANIFEST_LINE.gaps.tone;
  return (
    <p className="text-base text-slate-700 mt-1 break-words" data-testid="truckload-manifest-line"
       data-state={line.all_in ? 'all-in' : 'gaps'}>
      {MANIFEST_LINE.label} · <span className={`font-semibold ${tone}`}>{manifestLineWords(line)}</span>
    </p>
  );
}

const sivTotal = (d) => (d.printed_total != null ? d.printed_total : d.total_with_deduction ?? d.total_plain);
const sivCases = (d) => (d.items
  ? d.items.reduce((n, it) => n + (Number(it.cases ?? it.quantity_received) || 0), 0)
  : Number(d.cases_total || 0));

/**
 * One truckload, opened: its day, the photos of its papers, its SIVs (each opening in
 * place, several at once), its history, and voiding it. Once voided, it can be deleted
 * for good, and so can a voided SIV in a live one (migration 065); both need a
 * connection. Under its day, the papers
 * check's one line when a manifest photo of it was read (ManifestLine). A load manifest
 * stored by an older build stays in the database and in the history, unshown.
 *
 * @param {object}   target        a row of the Incoming list (server or `local-…`)
 * @param {object[]} truckloads    the whole list, for where a corrected Load No goes and
 *                                 for finding this truckload's server row once a paper
 *                                 started blind syncs
 * @param {object}   queued        this device's waiting papers ({ sivs, manifests })
 * @param {Function} findDuplicate (exceptId) → (deliveryNoKey) → SIV already holding it
 * @param {Function} onChanged     something was saved; reload the list
 * @param {Function} [onPhotos]    (truckload) add papers to it by photo
 * @param {Function} [paymentFor]  (siv id) → its payment state on the AR ('to_pay',
 *                                'on_way', 'paid'), or null when not known
 * @param {number}   [reloadKey]   changes when papers were added from outside (by photo):
 *                                 read the truckload again
 * @param {Function} [sivRowFor]   (siv id) → its row of GET /incoming/sivs (the AR check,
 *                                 for Report), or null
 * @param {Function} [reportedFor] (siv id) → when Report was last tapped, or null
 * @param {Function} [onReported]  (siv id, time) Report opened WhatsApp for it
 * @param {boolean}  [website]     the website build: a read that fails says its line in
 *                                 place of the truckload, nothing held (ADR 0027)
 */
export default function TruckloadPanel({
  target, truckloads, queued, findDuplicate, onClose, onChanged, onPhotos, reloadKey = 0, paymentFor = () => null,
  sivRowFor = () => null, reportedFor = () => null, onReported, website = WEBSITE,
}) {
  const { addToast } = useToast();

  // A truckload started here has no server id until its first paper syncs; then the
  // list carries this device's key on the server's row, and the panel follows it.
  const serverRow = useMemo(() => {
    if (!target) return null;
    if (!target._local) return truckloads.find((t) => String(t.id) === String(target.id)) || target;
    return (target.client_key && truckloads.find((t) => !t._local && (t.client_keys || []).includes(target.client_key))) || null;
  }, [target, truckloads]);
  const localRow = !serverRow
    ? (truckloads.find((t) => t._local && t.client_key && t.client_key === target?.client_key)
       || truckloads.find((t) => String(t.id) === String(target?.id)) || target)
    : null;
  const serverId = serverRow ? serverRow.id : null;

  const [detail, setDetail]       = useState(null);
  const [loading, setLoading]     = useState(Boolean(serverId));
  const [fromCache, setFromCache] = useState(false);
  const [cachedAt, setCachedAt]   = useState(null);
  const [loadError, setLoadError] = useState('');
  const [open, setOpen]           = useState(() => new Set());
  const [dialog, setDialog]       = useState(null); // see the bottom of this component
  const [busy, setBusy]           = useState(false);
  const [confirmVoid, setConfirmVoid]     = useState(false);
  const [showVoided, setShowVoided]       = useState(false);
  // Deleting a voided record for good: { kind: 'truckload' } or { kind: 'siv', siv }.
  const [toDelete, setToDelete]           = useState(null);
  const [deleting, setDeleting]           = useState(false);

  const load = useCallback(async ({ quiet = false } = {}) => {
    if (!serverId) { setDetail(null); setLoading(false); return; }
    if (!quiet) setLoading(true);
    try {
      const d = await api.get(`/incoming/truckloads/${serverId}`);
      setDetail(d);
      setFromCache(false);
      setCachedAt(null);
      setLoadError('');
      if (!website) rememberTruckloadDetail(d);
    } catch (err) {
      if (website) { setLoadError(err?.message || 'Failed to load the truckload.'); return; }
      const held = await heldTruckloadDetail(serverId);
      if (held) {
        setDetail(held.value);
        setCachedAt(held.cachedAt);
      } else {
        // Nothing held: what the list knows, without the lines.
        setDetail({ ...serverRow, manifest: null, sivs: [], voided_sivs: [], history: [], _partial: true });
      }
      setFromCache(true);
    } finally {
      setLoading(false);
    }
  }, [serverId, website]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (reloadKey) load({ quiet: true }); }, [reloadKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // The connection, followed live: what needs one turns on when it comes back (a copy
  // held from offline is read again then) and off when it drops, with the panel open.
  const { isOnline } = useOfflineStatus();
  useEffect(() => { if (isOnline && fromCache) load({ quiet: true }); }, [isOnline]); // eslint-disable-line react-hooks/exhaustive-deps

  const base = detail || localRow || {};
  const waiting = papersFor(serverRow ? { ...serverRow, client_keys: detail?.client_keys || serverRow.client_keys } : localRow, queued);
  const voided = base.status === 'voided';
  const blocked = fromCache || !isOnline;
  const isLocal = !serverId;

  // What is on the truckload as far as this device knows: the server's papers and the
  // ones still waiting here. A stored load manifest is kept, unshown.
  const manifest = detail?.manifest || waiting.manifests[0] || null;
  const sivs = [...(detail?.sivs || []), ...waiting.sivs];
  const totalDiffers = sivs.some((d) => d.delivery_no && d.printed_total != null && !d.total_rule);
  // The papers check's one line, from the readings of its manifest photos the server
  // put together (`manifest_check`, migration 063), worked out again here with every
  // SIV this device sees on it, waiting ones included. An older server sends none: no
  // line. With the SIVs not held (`_partial`), the server's own line.
  const mc = detail?.manifest_check;
  const manifestLineNow = !mc || voided ? null
    : (detail._partial || !Array.isArray(mc.lines) ? mc.line || null : manifestLine({ lines: mc.lines, sivs }));
  const waitingCount = waiting.sivs.length + waiting.manifests.length;
  const title = truckloadNumber({ sivs, number_key: base.number_key, number_hint: base.number_hint });
  // Photos of its papers on the device that took them — a load manifest photographed
  // with the SIVs is kept with them, never entered. Another device shows an opened SIV's
  // photo from the server (ServerPaperPhoto).
  const photos = usePaperPhotos({
    shipment_no: manifest?.shipment_no, sivs,
    truckload: { id: serverId, client_keys: [localRow?.client_key, target?.client_key, ...(detail?.client_keys || serverRow?.client_keys || [])].filter(Boolean) },
  });
  const hasPapers = sivs.length > 0;
  const photoTarget = serverId
    ? { id: serverId, received_at: base.received_at }
    : { _local: true, client_key: localRow?.client_key || target?.client_key, received_at: base.received_at };

  const changed = async () => { await onChanged?.(); await load({ quiet: true }); };
  const toggle = (id) => setOpen((s) => {
    const next = new Set(s);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const run = async (fn, ok) => {
    setBusy(true);
    try {
      await fn();
      if (ok) addToast(ok, 'success');
      setDialog(null);
      await changed();
      return true;
    } catch (err) {
      addToast(err.message || 'That did not save.', 'error');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const changeDay = async (day) => {
    if (isLocal) {
      // Not on the server yet: the day rides each waiting paper of this truckload.
      for (const p of [...waiting.sivs, ...waiting.manifests]) {
        await patchQueuedPayload(p._outboxId, { received_at: day, day_source: 'person' });
      }
      setDialog(null);
      await onChanged?.();
      addToast('Day the truck came changed.', 'success');
      return;
    }
    await run(() => api.patch(`/incoming/truckloads/${serverId}`, { received_at: day }), 'Day the truck came changed for every SIV on this truckload.');
  };

  const voidTruckload = () => run(() => api.post(`/incoming/truckloads/${serverId}/void`, {}), 'Truckload voided.')
    .then((ok) => { if (ok) setConfirmVoid(false); });

  const sivName = (d) => (d.delivery_no ? `SIV ${d.delivery_no}` : `${d.supplier_name} (before SIV entry)`);
  const voidedSivs = detail?.voided_sivs || [];

  // Online only, like void. The server refuses anything not voided, whatever is sent.
  const deleteForGood = async () => {
    setDeleting(true);
    try {
      if (toDelete.kind === 'truckload') {
        await api.del(`/incoming/truckloads/${serverId}`);
        addToast(`${title} deleted for good.`, 'success');
        setToDelete(null);
        onClose();
        return;
      }
      await api.del(`/incoming/sivs/${toDelete.siv.id}`);
      addToast(`${sivName(toDelete.siv)} deleted for good.`, 'success');
      setToDelete(null);
      await changed();
    } catch (err) {
      addToast(err.message || 'That was not deleted.', 'error');
    } finally {
      setDeleting(false);
    }
  };

  const savedPaper = async (result) => {
    setDialog(null);
    await changed();
    // A corrected Load No moved the SIV to another truckload: follow it to the list.
    if (result?.movedTo) onClose();
  };

  const canEdit = !voided;
  const connectionNote = 'Correcting and voiding need a connection.';

  return (
    <>
      <div className="fixed inset-0 z-40 bg-black/30" onClick={onClose} aria-hidden="true" />
      <div
        className="fixed right-0 top-0 h-full w-full max-w-2xl z-50 bg-white shadow-2xl flex flex-col overflow-hidden"
        role="dialog" aria-modal="true" aria-labelledby="truckload-panel-title" data-testid="truckload-panel"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-4 sm:px-6 py-4 border-b border-slate-400 shrink-0">
          <div className="min-w-0">
            <p className="text-sm font-semibold text-slate-600 uppercase tracking-widest">Truckload</p>
            <h2 id="truckload-panel-title" className="text-xl font-bold text-slate-900 break-words">{title}</h2>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {voided && <Pill tone={statusTone(base.status)} testId="truckload-status">{statusLabel(base.status)}</Pill>}
              {totalDiffers && <Pill tone={MARKS.totalDiffers.tone}>{MARKS.totalDiffers.label}</Pill>}
              {waitingCount > 0 && <TagBadge kind="unsynced" />}
            </div>
          </div>
          <button
            onClick={onClose} aria-label="Close truckload"
            className="w-12 h-12 shrink-0 flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-700
                       hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <NavIcon name="close" className="w-6 h-6" />
          </button>
        </div>

        {loading ? (
          <div className="flex-1 flex items-center justify-center"><Spinner size="lg" /></div>
        ) : loadError ? (
          <div className="flex-1 flex items-center justify-center p-6">
            <p role="alert" data-testid="truckload-load-error" className="text-base text-slate-700 text-center">{loadError}</p>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto">
            {fromCache && (
              <div className="px-4 sm:px-6 pt-4">
                <OfflineBanner className="mb-0" cachedAt={cachedAt}
                               message={`Viewing offline data · ${connectionNote}`} />
              </div>
            )}

            {/* ── The truck ─────────────────────────────────────── */}
            <div className={SECTION}>
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <p className={SECTION_TITLE}>Truck came</p>
                  <p className="text-lg font-semibold text-slate-900" data-testid="truckload-day">{fmtDay(base.received_at)}</p>
                  {DAY_SOURCE_WORDS[base.day_source] && (
                    <p className="text-sm text-slate-600" data-testid="truckload-day-source" data-source={base.day_source}>
                      {DAY_SOURCE_WORDS[base.day_source]}
                    </p>
                  )}
                  <p className="text-base text-slate-700 mt-1">
                    {plural(sivs.length, 'SIV')} · {plural(sivs.reduce((n, d) => n + sivCases(d), 0), 'case')}
                  </p>
                  <ManifestLine line={manifestLineNow} />
                </div>
                {canEdit && (
                  <Button variant="secondary" size="sm" onClick={() => setDialog({ kind: 'day' })}
                          disabled={!isLocal && blocked} title={!isLocal && blocked ? 'Needs a connection' : undefined}
                          data-testid="truckload-change-day">
                    Change day
                  </Button>
                )}
              </div>
              {voided && (
                <p className="mt-3 text-base text-slate-700">
                  Voided {base.voided_at ? fmtDay(base.voided_at) : ''}{base.voided_by_name ? ` by ${base.voided_by_name}` : ''}.
                </p>
              )}
            </div>

            {/* ── Photos of the papers ─────────────────────────── */}
            {(hasPapers || (canEdit && onPhotos)) && (
              <div className={SECTION} data-testid="truckload-photos">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className={SECTION_TITLE}>Photos of the papers</p>
                  {canEdit && onPhotos && (
                    <Button variant="secondary" size="sm" onClick={() => onPhotos(photoTarget)} data-testid="truckload-add-photo">
                      <NavIcon name="camera" className="w-5 h-5" /> Add papers by photo
                    </Button>
                  )}
                </div>
                {/* None on this device: the ones the server kept, as an opened SIV shows them. */}
                {hasPapers && photos.count === 0 && !photos.removed && (isOnline ? (
                  <ServerTruckloadPhotos sivs={sivs.filter((d) => !d._unsynced && /^\d+$/.test(String(d.id || '')))} />
                ) : (
                  <p className="mt-2 text-base text-slate-700" data-testid="truckload-photos-none">{NOT_ON_THIS_DEVICE}</p>
                ))}
                {photos.count + photos.removed > 0 && (
                  <>
                    {photos.count > 0 ? (
                      <p className="mt-2 mb-3 text-base text-slate-700">
                        {photos.count === 1 ? '1 photo' : `${photos.count} photos`} on this device
                      </p>
                    ) : <div className="mt-2" />}
                    <PaperPhotoStrip
                      photos={[
                        ...photos.manifest.map((p) => ({ ...p, paperName: 'Load manifest' })),
                        ...sivs.filter((d, i) => sivs.findIndex((x) => paperNumberKey(x.delivery_no) === paperNumberKey(d.delivery_no)) === i)
                          .flatMap((d) => (photos.sivs.get(paperNumberKey(d.delivery_no)) || [])
                          .map((p) => ({ ...p, paperName: `SIV ${d.delivery_no}` }))),
                      ]}
                      name="Photo" testId="truckload-photo-strip"
                    />
                  </>
                )}
              </div>
            )}

            {/* ── SIVs ──────────────────────────────────────────── */}
            <div className={SECTION} data-testid="truckload-sivs">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
                <p className={SECTION_TITLE}>SIVs ({sivs.length})</p>
                {canEdit && (
                  <Button size="sm" onClick={() => setDialog({ kind: 'siv' })} data-testid="truckload-add-siv">+ Add SIV</Button>
                )}
              </div>
              {sivs.length === 0 ? (
                <p className="text-base text-slate-700">
                  {detail?._partial ? 'The SIVs need a connection to open.' : 'No SIVs yet.'}
                </p>
              ) : (
                <ul className="space-y-3">
                  {sivs.map((d) => {
                    const isOpen = open.has(String(d.id));
                    const total = sivTotal(d);
                    const check_ = d.delivery_no && d.printed_total != null
                      ? (d.total_rule ? 'match' : 'differs') : null;
                    const paying = d.delivery_no && !d._unsynced ? paymentFor(d.id) : null;
                    return (
                      <li key={d.id} className="rounded-lg border border-slate-300 overflow-hidden" data-testid="truckload-siv">
                        <button
                          type="button" onClick={() => toggle(String(d.id))} aria-expanded={isOpen}
                          className="w-full text-left px-4 py-3 min-h-[48px] bg-slate-50 hover:bg-blue-50 flex items-start gap-3
                                     focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600"
                          data-testid="truckload-siv-toggle"
                        >
                          <NavIcon name="chevronRight" className={`w-5 h-5 mt-0.5 shrink-0 text-slate-600 transition-transform ${isOpen ? 'rotate-90' : ''}`} />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-start justify-between gap-3">
                              <p className="text-base font-semibold text-slate-900 break-words">
                                {d.delivery_no ? `SIV ${d.delivery_no}` : `${d.supplier_name} (before SIV entry)`}
                              </p>
                              {total != null && <p className="text-base font-bold text-slate-900 tabular-nums whitespace-nowrap">{formatPeso(total)}</p>}
                            </div>
                            <p className="text-sm text-slate-600 break-words">
                              {[d.load_no ? `Load No ${d.load_no}` : null, plural(sivCases(d), 'case'),
                                d.items ? plural(d.items.length, 'item') : null].filter(Boolean).join(' · ')}
                            </p>
                            {d.delivery_no && d.items && (() => {
                              const a = savedAmount(d);
                              return (
                                <p className="text-base text-slate-800 break-words" data-testid="truckload-siv-amount">
                                  The AR should ask{' '}
                                  <span className="font-semibold tabular-nums whitespace-nowrap">
                                    {a.amount !== null ? formatPeso(a.amount / 100) : '— not worked out yet, open the SIV'}
                                  </span>
                                  {a.due ? <span className="whitespace-nowrap"> · due {fmtDay(a.due)}</span> : null}
                                </p>
                              );
                            })()}
                            {(check_ || d._unsynced || paying) && (
                              <div className="mt-2 flex flex-wrap gap-1.5">
                                {paying && <PaymentPill state={paying} data-testid="truckload-siv-payment" />}
                                {check_ === 'match' && <Pill tone="bg-emerald-50 text-emerald-800 border-emerald-300">Total matches</Pill>}
                                {check_ === 'differs' && <Pill tone={MARKS.totalDiffers.tone}>{MARKS.totalDiffers.label}</Pill>}
                                {d._unsynced && <TagBadge kind="unsynced" />}
                              </div>
                            )}
                          </div>
                        </button>
                        {isOpen && (
                          <div className="border-t border-slate-300">
                            {/* This device's copy, while it has one; once its 14 days are over, the
                                server's (kept for years in R2, ADR 0026), which says itself if it went too. */}
                            {photos.sivs.get(paperNumberKey(d.delivery_no))?.some((p) => !p.removedDay)
                              || (photos.sivs.get(paperNumberKey(d.delivery_no))?.length > 0 && (d._unsynced || !/^\d+$/.test(String(d.id || '')))) ? (
                              <div className="px-4 pt-4">
                                <PaperPhotoStrip photos={photos.sivs.get(paperNumberKey(d.delivery_no))} name={`SIV ${d.delivery_no}`} testId="siv-photos" />
                              </div>
                            ) : !d._unsynced && /^\d+$/.test(String(d.id || '')) && (
                              // Not on this device: the photo the server kept, fetched now.
                              <div className="px-4 pt-4">
                                <ServerPaperPhoto deliveryId={d.id} name={`SIV ${d.delivery_no}`} />
                              </div>
                            )}
                            <SivDetail
                              delivery={d}
                              payment={paying}
                              blocked={blocked || voided}
                              onCorrect={(siv) => setDialog({ kind: 'siv', delivery: siv })}
                              onVoided={changed}
                              sheetRow={d.delivery_no && !d._unsynced ? sivRowFor(d.id) : null}
                              reportedAt={d.delivery_no && !d._unsynced ? reportedFor(d.id) : null}
                              devicePhotos={photos.sivs.get(paperNumberKey(d.delivery_no)) || []}
                              onReported={onReported}
                            />
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              {detail?.voided_sivs?.length > 0 && (
                <div className="mt-4">
                  <Button variant="ghost" size="sm" onClick={() => setShowVoided((v) => !v)} aria-expanded={showVoided}>
                    {showVoided ? 'Hide' : 'Show'} voided SIVs ({detail.voided_sivs.length})
                  </Button>
                  {showVoided && (
                    <ul className="mt-2 space-y-2">
                      {detail.voided_sivs.map((d) => (
                        <li key={d.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-base text-slate-600"
                            data-testid="truckload-voided-siv">
                          <span className="min-w-0">
                            {d.delivery_no ? `SIV ${d.delivery_no}` : d.supplier_name} — voided {fmtDay(d.voided_at)}
                            {d.voided_by_name ? ` by ${d.voided_by_name}` : ''}
                          </span>
                          {/* A voided SIV in a live truckload; in a voided one the whole
                              truckload is what is deleted. */}
                          {!voided && (
                            <Button variant="danger" size="sm" onClick={() => setToDelete({ kind: 'siv', siv: d })}
                                    disabled={blocked} title={blocked ? 'Needs a connection' : undefined}
                                    data-testid="voided-siv-delete">
                              Delete for good
                            </Button>
                          )}
                        </li>
                      ))}
                      {!voided && blocked && <li className="text-sm text-slate-600">Deleting needs a connection.</li>}
                    </ul>
                  )}
                </div>
              )}
            </div>

            {/* ── History ───────────────────────────────────────── */}
            {detail?.history?.length > 0 && (
              <div className={SECTION} data-testid="truckload-history">
                <p className={`${SECTION_TITLE} mb-3`}>History</p>
                <ol className="space-y-3">
                  {[...detail.history].reverse().map((h, i) => (
                    <li key={i} className="text-base">
                      <p className="font-semibold text-slate-900">{historyLabel(h.action)}</p>
                      <p className="text-slate-700 break-words">{h.summary}</p>
                      <p className="text-sm text-slate-600">{fmtWhen(h.at)}{h.by ? ` · ${h.by}` : ''}</p>
                    </li>
                  ))}
                </ol>
              </div>
            )}

            {/* ── Delete for good: a voided truckload, where Void was ── */}
            {voided && !isLocal && (
              <div className="px-4 sm:px-6 py-5">
                <p className="text-sm font-bold text-red-700 uppercase tracking-widest mb-3">Danger Zone</p>
                <Button variant="danger" onClick={() => setToDelete({ kind: 'truckload' })}
                        disabled={blocked} data-testid="truckload-delete">
                  Delete for good
                </Button>
                <p className="text-sm text-slate-600 mt-2">
                  {blocked ? 'Deleting needs a connection.'
                    : 'Takes this truckload away with everything still in it: its voided SIVs, their photos and any load manifest. It cannot be undone.'}
                </p>
              </div>
            )}

            {/* ── Void ──────────────────────────────────────────── */}
            {!voided && !isLocal && (
              <div className="px-4 sm:px-6 py-5">
                <p className="text-sm font-bold text-red-700 uppercase tracking-widest mb-3">Danger Zone</p>
                {!confirmVoid ? (
                  <>
                    <Button variant="danger" onClick={() => setConfirmVoid(true)}
                            disabled={blocked || sivs.length > 0} data-testid="truckload-void">
                      Void this truckload
                    </Button>
                    <p className="text-sm text-slate-600 mt-2 empty:hidden">
                      {sivs.length > 0
                        ? `Only a truckload with no SIVs can be voided. Void its ${plural(sivs.length, 'SIV')} first.`
                        : blocked ? 'Voiding needs a connection.' : null}
                    </p>
                  </>
                ) : (
                  <div className="p-4 bg-red-50 rounded-lg border border-red-200">
                    <p className="text-base font-semibold text-red-900 mb-1">Void this truckload?</p>
                    <p className="text-sm text-red-800 mb-4">It leaves the working list and stays in the history. This can't be undone.</p>
                    <div className="flex gap-2">
                      <Button variant="secondary" onClick={() => setConfirmVoid(false)} disabled={busy}>Cancel</Button>
                      <Button variant="danger" onClick={voidTruckload} loading={busy}>Yes, void it</Button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {toDelete && (
        <DeleteForGoodDialog
          name={toDelete.kind === 'truckload' ? title : sivName(toDelete.siv)}
          goes={toDelete.kind === 'truckload'
            ? [
              voidedSivs.length ? `its ${plural(voidedSivs.length, 'voided SIV')} (${voidedSivs.map(sivName).join(', ')})` : null,
              voidedSivs.length ? 'their lines and photos' : null,
              detail?.manifest ? `its load manifest (Shipment ${detail.manifest.shipment_no})` : null,
            ].filter(Boolean)
            : ['its lines and its photos']}
          deleting={deleting}
          onClose={() => setToDelete(null)}
          onDelete={deleteForGood}
        />
      )}
      {dialog?.kind === 'day' && (
        <TruckloadDayDialog
          title="Change the day the truck came" initial={base.received_at} confirmLabel="Save day"
          saving={busy}
          onClose={() => setDialog(null)} onSave={changeDay}
        />
      )}
      {dialog?.kind === 'siv' && (
        <DeliveryFormModal
          delivery={dialog.delivery || null}
          truckloads={truckloads}
          truckload={serverRow
            ? { ...serverRow, received_at: base.received_at, sivs, manifest: detail?.manifest || null }
            : { ...localRow, sivs }}
          findDuplicate={findDuplicate(dialog.delivery?.id ?? null)}
          onClose={() => setDialog(null)}
          onSaved={savedPaper}
        />
      )}
    </>
  );
}
