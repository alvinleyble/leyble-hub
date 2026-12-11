import React, { useCallback, useEffect, useMemo, useState } from 'react';
import NavIcon from '../../components/layout/NavIcon';
import { api } from '../../api/client';
import { useToast } from '../../components/ui/Toast';
import Button from '../../components/ui/Button';
import Spinner from '../../components/ui/Spinner';
import OfflineBanner from '../../components/ui/OfflineBanner';
import { TagBadge } from '../../components/ui/Badge';
import { checkIsOnline } from '../../offline/status.js';
import { patchQueuedPayload } from '../../offline/outbox.js';
import { heldTruckloadDetail, papersFor, rememberTruckloadDetail } from '../../offline/truckloads.js';
import { loadArticleMatches, matchFor } from '../../offline/articleMatches.js';
import { formatPeso } from '../../utils/money';
import { paperNumberKey } from '../../utils/sivTotals.js';
import { computeTruckloadCheck, describeCheckRow, describeGaps } from '../../utils/truckloadCheck.js';
import { SivDetail, fmtWhen, savedAmount } from './SivDetail.jsx';
import { NOT_ON_THIS_DEVICE, PaperPhotoStrip, usePaperPhotos } from './photo/PaperPhotos.jsx';
import DeliveryFormModal from './DeliveryFormModal';
import ManifestFormModal from './ManifestFormModal';
import { ConfirmPapersDialog, MoveDialog, TruckloadDayDialog, fmtDay } from './TruckloadDialogs.jsx';
import {
  MARKS, historyLabel, plural, statusLabel, statusTone, truckloadNumber,
} from './truckloadStatus.js';

const PILL = 'inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-sm font-semibold border whitespace-nowrap';
const SECTION = 'px-4 sm:px-6 py-5 border-b border-slate-400';
const SECTION_TITLE = 'text-sm font-bold text-slate-600 uppercase tracking-widest';

export function Pill({ tone, children, testId }) {
  return <span className={`${PILL} ${tone}`} data-testid={testId}>{children}</span>;
}

const sivTotal = (d) => (d.printed_total != null ? d.printed_total : d.total_with_deduction ?? d.total_plain);
const sivCases = (d) => (d.items
  ? d.items.reduce((n, it) => n + (Number(it.cases ?? it.quantity_received) || 0), 0)
  : Number(d.cases_total || 0));

/**
 * One truckload, opened: its load manifest, the papers check, its SIVs (each opening in
 * place, several at once), its history, and what can be done to it.
 *
 * @param {object}   target        a row of the Incoming list (server or `local-…`), or a
 *                                 truckload just started on this device
 * @param {object[]} truckloads    the whole list, for moving a paper and for finding this
 *                                 truckload's server row once a paper started blind syncs
 * @param {object}   queued        this device's waiting papers ({ sivs, manifests })
 * @param {Function} findDuplicate (exceptId) → (deliveryNoKey) → SIV already holding it
 * @param {Function} onChanged     something was saved; reload the list
 * @param {Function} [onPhotos]    (truckload) add papers to it by photo
 * @param {number}   [reloadKey]   changes when papers were added from outside (by photo):
 *                                 read the truckload again
 */
export default function TruckloadPanel({ target, truckloads, queued, findDuplicate, onClose, onChanged, onPhotos, reloadKey = 0 }) {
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
  const [open, setOpen]           = useState(() => new Set());
  const [matches, setMatches]     = useState(new Map());
  const [dialog, setDialog]       = useState(null); // see the bottom of this component
  const [busy, setBusy]           = useState(false);
  const [moveError, setMoveError] = useState(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [confirmVoid, setConfirmVoid]     = useState(false);
  const [showVoided, setShowVoided]       = useState(false);

  const load = useCallback(async ({ quiet = false } = {}) => {
    if (!serverId) { setDetail(null); setLoading(false); return; }
    if (!quiet) setLoading(true);
    try {
      const d = await api.get(`/incoming/truckloads/${serverId}`);
      setDetail(d);
      setFromCache(false);
      setCachedAt(null);
      rememberTruckloadDetail(d);
    } catch {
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
  }, [serverId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { load(); }, [load]);
  useEffect(() => { if (reloadKey) load({ quiet: true }); }, [reloadKey]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { loadArticleMatches().then(setMatches).catch(() => {}); }, []);

  const base = detail || localRow || {};
  const waiting = papersFor(serverRow ? { ...serverRow, client_keys: detail?.client_keys || serverRow.client_keys } : localRow, queued);
  const voided = base.status === 'voided';
  const blocked = fromCache || !checkIsOnline();
  const isLocal = !serverId;

  // What is on the truckload as far as this device knows: the server's papers and the
  // ones still waiting here.
  const manifest = detail?.manifest || waiting.manifests[0] || null;
  const extraManifests = (detail?.manifest ? waiting.manifests : waiting.manifests.slice(1));
  const sivs = [...(detail?.sivs || []), ...waiting.sivs];
  const check = computeTruckloadCheck({ manifest, sivs });
  const gaps = describeGaps(check);
  const totalDiffers = sivs.some((d) => d.delivery_no && d.printed_total != null && !d.total_rule);
  const waitingCount = waiting.sivs.length + waiting.manifests.length;
  const shipmentKey = paperNumberKey(manifest?.shipment_no);
  const title = truckloadNumber({ shipment_no: manifest?.shipment_no, sivs, number_key: base.number_key });
  // Photos of its papers are kept only on the device that took them.
  const photos = usePaperPhotos({ shipment_no: manifest?.shipment_no, sivs });
  const hasPapers = Boolean(manifest) || sivs.length > 0;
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
        await patchQueuedPayload(p._outboxId, { received_at: day });
      }
      setDialog(null);
      await onChanged?.();
      addToast('Day the truck came changed.', 'success');
      return;
    }
    await run(() => api.patch(`/incoming/truckloads/${serverId}`, { received_at: day }), 'Day the truck came changed for every SIV on this truckload.');
  };

  const confirmPapers = () => run(async () => {
    try {
      await api.post(`/incoming/truckloads/${serverId}/confirm`, { accept_gaps: gaps.length > 0 });
    } catch (err) {
      // Another tablet changed the papers since this screen read them: show what the
      // server found and ask again.
      if (err?.data?.code === 'check_gaps') {
        setDialog({ kind: 'confirm', gaps: err.data.gaps });
        const e = new Error('The papers changed on another device. Look again before confirming.');
        throw e;
      }
      throw err;
    }
  }, `Truckload confirmed: ${statusLabel('complete')}.`);

  const reopen = () => run(() => api.post(`/incoming/truckloads/${serverId}/reopen`, {}), `Reopened: ${statusLabel('incomplete')}.`);

  const voidTruckload = () => run(() => api.post(`/incoming/truckloads/${serverId}/void`, {}), 'Truckload voided.')
    .then((ok) => { if (ok) setConfirmVoid(false); });

  const removeManifest = () => run(() => api.del(`/incoming/manifests/${manifest.id}`), 'Load manifest removed from this truckload.')
    .then((ok) => { if (ok) setConfirmRemove(false); });

  const move = async (where) => {
    setMoveError(null);
    const { kind, paper } = dialog;
    const url = kind === 'move-manifest' ? `/incoming/manifests/${paper.id}/move` : `/incoming/${paper.id}/move`;
    setBusy(true);
    try {
      await api.post(url, where);
      addToast(kind === 'move-manifest' ? 'Load manifest moved.' : `SIV ${paper.delivery_no || ''} moved. Stock did not change.`, 'success');
      setDialog(null);
      await changed();
    } catch (err) {
      setMoveError(err.message || 'It was not moved.');
    } finally {
      setBusy(false);
    }
  };

  const savedPaper = async () => {
    setDialog(null);
    await changed();
  };

  const canEdit = !voided;
  const connectionNote = 'Moving, removing, correcting, confirming and voiding need a connection.';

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
              <Pill tone={statusTone(base.status)} testId="truckload-status">{statusLabel(base.status)}</Pill>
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
        ) : (
          <div className="flex-1 overflow-y-auto">
            {fromCache && (
              <div className="px-4 sm:px-6 pt-4">
                <OfflineBanner className="mb-0" cachedAt={cachedAt}
                               message={`Viewing offline data · ${connectionNote} Adding papers works offline.`} />
              </div>
            )}

            {/* ── The truck ─────────────────────────────────────── */}
            <div className={SECTION}>
              <div className="flex flex-wrap items-end justify-between gap-3">
                <div>
                  <p className={SECTION_TITLE}>Truck came</p>
                  <p className="text-lg font-semibold text-slate-900" data-testid="truckload-day">{fmtDay(base.received_at)}</p>
                  <p className="text-base text-slate-700 mt-1">
                    {plural(sivs.length, 'SIV')} · {plural(sivs.reduce((n, d) => n + sivCases(d), 0), 'case')}
                    {' · '}{manifest ? 'load manifest in' : 'no load manifest'}
                  </p>
                </div>
                {canEdit && (
                  <Button variant="secondary" size="sm" onClick={() => setDialog({ kind: 'day' })}
                          disabled={!isLocal && blocked} title={!isLocal && blocked ? 'Needs a connection' : undefined}
                          data-testid="truckload-change-day">
                    Change day
                  </Button>
                )}
              </div>
              {isLocal && (
                <p className="mt-3 text-sm text-slate-700">
                  Started on this device. It is saved with its first paper and syncs when connected.
                </p>
              )}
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
                {hasPapers && photos.count === 0 && (
                  <p className="mt-2 text-base text-slate-700" data-testid="truckload-photos-none">{NOT_ON_THIS_DEVICE}</p>
                )}
                {photos.count > 0 && (
                  <>
                    <p className="mt-2 mb-3 text-base text-slate-700">
                      {photos.count === 1 ? '1 photo' : `${photos.count} photos`} on this device. Tap one to see it full size.
                    </p>
                    <PaperPhotoStrip
                      photos={[
                        ...photos.manifest.map((p) => ({ ...p, paperName: `Load manifest ${manifest?.shipment_no || ''}`.trim() })),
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

            {/* ── Status ───────────────────────────────────────── */}
            {!voided && !isLocal && (
              <div className={SECTION}>
                {base.status === 'complete' ? (
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className="text-base text-slate-800">
                      All papers confirmed in{base.confirmed_by_name ? ` by ${base.confirmed_by_name}` : ''}
                      {base.confirmed_at ? `, ${fmtWhen(base.confirmed_at)}` : ''}.
                    </p>
                    <Button variant="secondary" onClick={reopen} disabled={blocked || busy} data-testid="truckload-reopen">
                      Reopen
                    </Button>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className="text-base text-slate-800">When every paper of this truck is entered, confirm it.</p>
                    <Button onClick={() => setDialog({ kind: 'confirm', gaps })}
                            disabled={blocked || busy || waitingCount > 0} data-testid="truckload-confirm">
                      Confirm all papers are in
                    </Button>
                  </div>
                )}
                {!blocked && waitingCount > 0 && base.status !== 'complete' && (
                  <p className="text-sm text-slate-600 mt-2">Some papers are still waiting to sync. Confirm once they have.</p>
                )}
                {blocked && <p className="text-sm text-slate-600 mt-2">Confirming and reopening need a connection.</p>}
              </div>
            )}

            {/* ── Are all the papers in? ───────────────────────── */}
            <div className={SECTION} data-testid="truckload-check">
              <p className={`${SECTION_TITLE} mb-3`}>Are all the papers in?</p>
              {!manifest ? (
                <p className="text-base text-slate-700">No load manifest yet. Add it to compare its cases with the SIVs.</p>
              ) : check.rows.length === 0 ? (
                <p className="text-base text-slate-700">The load manifest has no product rows.</p>
              ) : (
                <>
                  {check.allAgree && (
                    <p className="mb-3 text-base font-semibold text-green-800 flex items-center gap-2">
                      <NavIcon name="check" className="w-5 h-5" /> The load manifest and the SIVs agree.
                    </p>
                  )}
                  <ul className="divide-y divide-slate-200 border border-slate-300 rounded-lg">
                    {check.rows.map((row) => {
                      const ours = matchFor(matches, row.article_no);
                      return (
                        <li key={row.article_key} className="flex items-start gap-3 px-3 py-3" data-testid="check-row" data-state={row.state}>
                          <span className={`mt-0.5 w-6 h-6 shrink-0 flex items-center justify-center rounded-full
                                            ${row.state === 'agree' ? 'bg-green-100 text-green-800' : 'bg-amber-100 text-amber-900'}`}>
                            <NavIcon name={row.state === 'agree' ? 'check' : 'warning'} className="w-4 h-4" />
                          </span>
                          <div className="min-w-0 flex-1">
                            <p className="text-base font-semibold text-slate-900 break-words">
                              {row.article_no}{row.description ? ` · ${row.description}` : ''}
                            </p>
                            {ours?.product_name && <p className="text-sm text-slate-600 break-words">Our product: {ours.sku ? `${ours.sku} · ` : ''}{ours.product_name}</p>}
                            <p className={`text-base ${row.state === 'agree' ? 'text-slate-700' : 'text-amber-900 font-semibold'}`}>
                              {describeCheckRow(row)}
                            </p>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
              {check.extra.length > 0 && (
                <div className="mt-4">
                  <p className="text-base font-semibold text-amber-900">On an SIV, not on the load manifest</p>
                  <ul className="mt-1 space-y-1">
                    {check.extra.map((e) => (
                      <li key={e.article_key} className="text-base text-slate-800 break-words" data-testid="check-extra">
                        {e.article_no}{e.description ? ` · ${e.description}` : ''} — {plural(e.sivs, 'case')}
                        {e.delivery_nos.length ? <span className="text-slate-600"> (SIV {e.delivery_nos.join(', ')})</span> : null}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {check.loadNoDiffers.length > 0 && (
                <p className="mt-3 text-base text-amber-900">
                  {plural(check.loadNoDiffers.length, 'SIV has', 'SIVs have')} a Load No that differs from the Shipment Number. Marked below.
                </p>
              )}
              {check.unnumberedLines > 0 && (
                <p className="mt-3 text-sm text-slate-600">
                  {plural(check.unnumberedLines, 'line has', 'lines have')} no article number (entered before SIV entry) and {check.unnumberedLines === 1 ? 'is' : 'are'} not compared.
                </p>
              )}
            </div>

            {/* ── Load manifest ─────────────────────────────────── */}
            <div className={SECTION} data-testid="truckload-manifest">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
                <p className={SECTION_TITLE}>Load manifest</p>
                {!manifest && canEdit && (
                  <Button variant="secondary" size="sm" onClick={() => setDialog({ kind: 'manifest' })} data-testid="manifest-add">
                    + Add load manifest
                  </Button>
                )}
              </div>
              {!manifest ? (
                <p className="text-base text-slate-700">None yet.</p>
              ) : (
                <ManifestView
                  manifest={manifest} matches={matches}
                  photos={photos.manifest.length > 0 && (
                    <PaperPhotoStrip photos={photos.manifest} name={`Load manifest ${manifest.shipment_no || ''}`.trim()} testId="manifest-photos" />
                  )}
                  actions={!manifest._unsynced && canEdit && (
                    <>
                      <div className="flex flex-wrap gap-2">
                        <Button variant="secondary" size="sm" disabled={blocked}
                                onClick={() => setDialog({ kind: 'manifest', manifest })} data-testid="manifest-correct">
                          Correct
                        </Button>
                        <Button variant="secondary" size="sm" disabled={blocked}
                                onClick={() => { setMoveError(null); setDialog({ kind: 'move-manifest', paper: manifest }); }}
                                data-testid="manifest-move">
                          Move to another truckload
                        </Button>
                        {!confirmRemove && (
                          <Button variant="secondary" size="sm" disabled={blocked} onClick={() => setConfirmRemove(true)}
                                  className="text-red-700" data-testid="manifest-remove">
                            Remove
                          </Button>
                        )}
                      </div>
                      {confirmRemove && (
                        <div className="mt-3 p-4 bg-red-50 rounded-lg border border-red-200">
                          <p className="text-base font-semibold text-red-900 mb-1">Remove this load manifest from the truckload?</p>
                          <p className="text-sm text-red-800 mb-3">It stays in the history. Stock is not affected.</p>
                          <div className="flex gap-2">
                            <Button variant="secondary" onClick={() => setConfirmRemove(false)} disabled={busy}>Cancel</Button>
                            <Button variant="danger" onClick={removeManifest} loading={busy}>Yes, remove it</Button>
                          </div>
                        </div>
                      )}
                      {blocked && <p className="text-sm text-slate-600 mt-2">Correcting, moving or removing it needs a connection.</p>}
                    </>
                  )}
                />
              )}
              {extraManifests.map((m) => (
                <div key={m.id} className="mt-4 p-3 rounded-lg border border-amber-400 bg-amber-50">
                  <p className="text-base text-amber-900">
                    Another load manifest (Shipment {m.shipment_no}) is waiting to sync for this truckload. A truckload has one;
                    if it is still here after syncing, look in Needs attention.
                  </p>
                </div>
              ))}
            </div>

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
                    const loadDiffers = shipmentKey && paperNumberKey(d.load_no) && paperNumberKey(d.load_no) !== shipmentKey;
                    const total = sivTotal(d);
                    const check_ = d.delivery_no && d.printed_total != null
                      ? (d.total_rule ? 'match' : 'differs') : null;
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
                                  PartnerKonnect should ask{' '}
                                  <span className="font-semibold tabular-nums whitespace-nowrap">
                                    {a.amount !== null ? formatPeso(a.amount / 100) : '— not worked out yet, open the SIV'}
                                  </span>
                                  {a.due ? <span className="whitespace-nowrap"> · due {fmtDay(a.due)}</span> : null}
                                </p>
                              );
                            })()}
                            {(check_ || loadDiffers || d._unsynced) && (
                              <div className="mt-2 flex flex-wrap gap-1.5">
                                {check_ === 'match' && <Pill tone="bg-emerald-50 text-emerald-800 border-emerald-300">Total matches</Pill>}
                                {check_ === 'differs' && <Pill tone={MARKS.totalDiffers.tone}>{MARKS.totalDiffers.label}</Pill>}
                                {loadDiffers && <Pill tone={MARKS.loadNoDiffers.tone} testId="siv-load-differs">{MARKS.loadNoDiffers.label}</Pill>}
                                {d._unsynced && <TagBadge kind="unsynced" />}
                              </div>
                            )}
                          </div>
                        </button>
                        {isOpen && (
                          <div className="border-t border-slate-300">
                            {photos.sivs.get(paperNumberKey(d.delivery_no))?.length > 0 && (
                              <div className="px-4 pt-4">
                                <PaperPhotoStrip photos={photos.sivs.get(paperNumberKey(d.delivery_no))} name={`SIV ${d.delivery_no}`} testId="siv-photos" />
                              </div>
                            )}
                            <SivDetail
                              delivery={d}
                              blocked={blocked || voided}
                              onCorrect={(siv) => setDialog({ kind: 'siv', delivery: siv })}
                              onMove={(siv) => { setMoveError(null); setDialog({ kind: 'move-siv', paper: siv }); }}
                              onVoided={changed}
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
                    <ul className="mt-2 space-y-1">
                      {detail.voided_sivs.map((d) => (
                        <li key={d.id} className="text-base text-slate-600">
                          {d.delivery_no ? `SIV ${d.delivery_no}` : d.supplier_name} — voided {fmtDay(d.voided_at)}
                          {d.voided_by_name ? ` by ${d.voided_by_name}` : ''}
                        </li>
                      ))}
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
                    <p className="text-sm text-slate-600 mt-2">
                      {sivs.length > 0
                        ? `Only a truckload with no SIVs can be voided. Void its ${plural(sivs.length, 'SIV')} or move ${sivs.length === 1 ? 'it' : 'them'} to another truckload first.`
                        : blocked ? 'Voiding needs a connection.' : 'Use this for a truckload entered by mistake.'}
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

      {dialog?.kind === 'day' && (
        <TruckloadDayDialog
          title="Change the day the truck came" initial={base.received_at} confirmLabel="Save day"
          note="Every SIV on this truckload follows it." saving={busy}
          onClose={() => setDialog(null)} onSave={changeDay}
        />
      )}
      {dialog?.kind === 'siv' && (
        <DeliveryFormModal
          delivery={dialog.delivery || null}
          truckload={serverRow ? { ...serverRow, received_at: base.received_at } : localRow}
          findDuplicate={findDuplicate(dialog.delivery?.id ?? null)}
          onClose={() => setDialog(null)}
          onSaved={savedPaper}
        />
      )}
      {dialog?.kind === 'manifest' && (
        <ManifestFormModal
          manifest={dialog.manifest || null}
          truckload={serverRow ? { ...serverRow, received_at: base.received_at } : localRow}
          onClose={() => setDialog(null)}
          onSaved={savedPaper}
        />
      )}
      {(dialog?.kind === 'move-siv' || dialog?.kind === 'move-manifest') && (
        <MoveDialog
          what={dialog.kind === 'move-manifest' ? `load manifest ${dialog.paper.shipment_no}` : `SIV ${dialog.paper.delivery_no || ''}`.trim()}
          truckloads={truckloads} currentId={serverId} forManifest={dialog.kind === 'move-manifest'}
          saving={busy} error={moveError}
          onClose={() => setDialog(null)} onMove={move}
        />
      )}
      {dialog?.kind === 'confirm' && (
        <ConfirmPapersDialog gaps={dialog.gaps} saving={busy} onClose={() => setDialog(null)} onConfirm={confirmPapers} />
      )}
    </>
  );
}

function ManifestView({ manifest, matches, actions, photos = null }) {
  const sum = (manifest.lines || []).reduce((n, l) => n + (Number(l.cases) || 0), 0);
  const printed = manifest.printed_total_cases;
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-4">
        <div>
          <p className="text-sm font-semibold text-slate-600 uppercase tracking-widest mb-1">Shipment Number</p>
          <p className="text-base text-slate-900 tabular-nums break-all" data-testid="manifest-shipment">{manifest.shipment_no}</p>
        </div>
        <div>
          <p className="text-sm font-semibold text-slate-600 uppercase tracking-widest mb-1">Delivery Date</p>
          <p className="text-base text-slate-800">{fmtDay(manifest.delivery_date)}</p>
        </div>
      </div>
      {manifest._unsynced && <TagBadge kind="unsynced" />}
      {photos}
      <ul className="divide-y divide-slate-200 border border-slate-300 rounded-lg">
        {(manifest.lines || []).map((l) => {
          const ours = l.match || matchFor(matches, l.article_no);
          return (
            <li key={l.id} className="flex items-start justify-between gap-3 px-3 py-2" data-testid="manifest-row">
              <div className="min-w-0">
                <p className="text-base text-slate-900 break-words">
                  <span className="tabular-nums">{l.article_no}</span>{l.description ? ` · ${l.description}` : ''}
                </p>
                {ours?.product_name && (
                  <p className="text-sm text-slate-600 break-words">Our product: {ours.sku ? `${ours.sku} · ` : ''}{ours.product_name}</p>
                )}
              </div>
              <p className="text-base font-semibold text-slate-900 tabular-nums whitespace-nowrap">{plural(l.cases, 'case')}</p>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap items-center gap-2 text-base">
        <span className="text-slate-800">Total For Delivered Products: </span>
        {printed != null ? (
          <>
            <span className="font-semibold tabular-nums">{plural(printed, 'case')}</span>
            {Number(printed) === sum
              ? <Pill tone="bg-emerald-50 text-emerald-800 border-emerald-300">Total matches</Pill>
              : <Pill tone={MARKS.totalDiffers.tone}>Rows add up to {sum}</Pill>}
          </>
        ) : <span className="text-slate-600">not typed (rows add up to {plural(sum, 'case')})</span>}
      </div>
      {actions}
    </div>
  );
}
