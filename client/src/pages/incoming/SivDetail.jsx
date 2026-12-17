import React, { useEffect, useState } from 'react';
import { api } from '../../api/client';
import { useToast } from '../../components/ui/Toast';
import Button from '../../components/ui/Button';
import { formatPeso } from '../../utils/money';
import { computeSivTotals, toCentavos } from '../../utils/sivTotals.js';
import SivTotals from './SivTotals';
import AmountToPay from './AmountToPay';
import { computeAmountToPay, dueDate } from '../../utils/sivReturns.js';
import { cancelReasonLabel, hasHalfCases, unitLabel } from './sivForm.js';
import { SIV_HISTORY_ACTION, plural } from './truckloadStatus.js';
import { PaymentPill } from './partnerkonnect/PartnerKonnectCheckList.jsx';
import { canReport, reportMessage, reportedWords } from './sivReport.js';
import {
  canAttachPhotos, photosForReport, savePhotosToComputer, serverPhotosOf, shareToWhatsApp,
} from './whatsAppShare.js';
import { WEBSITE } from '../../config/website';
import { recordSivReported } from '../../offline/sivReports.js';
import WhatsAppMark from './WhatsAppMark.jsx';
import { countsStock } from '../../utils/stockStart.js';

// One SIV's detail: the paper, its items, the Total check, what went back and its
// history, with Correct / Void, and Report when the AR check says it differs
// (sivReport.js). Supplier, Ord.No, the date on the paper and the printed
// EMPTIES block are kept but not shown; a note entered by an older build still shows. Piece 1 showed this in a side panel of its own; since the
// truckload became the entry it opens in place inside its truckload
// (TruckloadPanel.jsx), several at once.
//
// On the website (ADR 0027 #7) Report opens WhatsApp in a new tab with the message typed
// in, and Save photos, beside it, saves the SIV's photos from the server to drag into the
// chat. An SIV with no photo has no Save photos and its message goes alone.

export const SAVE_PHOTOS = 'Save photos';
export const PHOTOS_NOT_READ = 'Photos could not be read.';
export const PHOTOS_NOT_SAVED = 'Photos could not be saved.';

// Money on screen: the shared formatter (design standard Q15) — "−₱96.00", not "₱-96.00".
const PHP = formatPeso;

const LABEL = 'text-sm font-semibold text-slate-600 uppercase tracking-widest mb-1';
const SECTION = 'px-4 py-4 border-t border-slate-300';
const SECTION_TITLE = 'text-sm font-bold text-slate-600 uppercase tracking-widest mb-3';
export const fmtDate = (v) => {
  if (!v) return '—';
  const s = String(v);
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00`) : new Date(s);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-PH', { year: 'numeric', month: 'long', day: 'numeric' });
};
export const fmtWhen = (v) => new Date(v).toLocaleString('en-PH', {
  month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
});
const cents = (v) => { try { return toCentavos(v) ?? 0; } catch { return 0; } };
const item_label = (it) => [it.article_no, it.product_name || it.description].filter(Boolean).join(' · ') || 'Item';

// The worked-out Total for a saved SIV, from its own lines — the same arithmetic the
// server stored with it.
function savedTotals(d) {
  return computeSivTotals({
    lines: (d.items || []).map((it) => ({
      cases: it.cases, unit_price: it.unit_cost ?? it.unit_price, discount_per_case: it.discount_per_case,
    })),
    containers_amount: d.containers_amount,
    printed_total: d.printed_total,
  });
}

// The day the truck came, as the device's calendar reads it.
export const truckDayOf = (v) => {
  if (!v) return null;
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString('en-CA');
};

/**
 * What PartnerKonnect should ask for a saved (or waiting) SIV, with its parts and due
 * date (utils/sivReturns.js — the same rule the server's list by SIV runs).
 */
export function savedAmount(d) {
  const result = computeAmountToPay({
    printed_total: d.printed_total,
    containers_amount: d.containers_amount,
    lines: (d.items || []).map((it) => ({
      article_no: it.article_no, description: it.description, cases: it.cases,
      unit_price: it.unit_cost ?? it.unit_price, discount_per_case: it.discount_per_case,
      bo_cases: it.bo_cases, cancelled_cases: it.cancelled_cases,
      return_deposit_per_case: it.return_deposit_per_case,
    })),
    empties: d.empties || [],
    returned_empties: d.returned_empties || [],
  });
  return { ...result, due: dueDate(truckDayOf(d.received_at), d.payment_terms_days) };
}

/**
 * @param {object}   delivery      the SIV (GET /incoming/:id shape, or a waiting one)
 * @param {string}  [payment]      its payment state on the AR (to_pay, on_way, paid), or
 *                                 null when it is not on the AR or not known: no label
 * @param {boolean} [blocked]      no connection: correcting and voiding need one
 * @param {Function}[onCorrect]    (delivery) → open piece 1's correction form
 * @param {Function}[onVoided]     after a successful void
 * @param {object}  [sheetRow]     its row of GET /incoming/sivs: `pk_check` (the AR check),
 *                                 `truck_day`, `due_date`. Report shows only when the check
 *                                 says Differs
 * @param {string}  [reportedAt]   when Report was last tapped (the server's, or one still
 *                                 waiting in this device's outbox): "Reported <day>"
 * @param {object[]}[devicePhotos] this device's photos of the SIV, attached first
 * @param {Function}[onReported]   (siv id, time) after Report opened WhatsApp
 * @param {boolean} [website]      the website build (ADR 0027): Save photos beside Report
 */
export function SivDetail({
  delivery, payment = null, blocked = false, onCorrect, onVoided,
  sheetRow = null, reportedAt = null, devicePhotos = [], onReported, website = WEBSITE,
}) {
  const { addToast } = useToast();
  const [confirming, setConfirming] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [reporting, setReporting] = useState(false);
  const check = sheetRow?.pk_check || null;
  const reportable = canReport(check) && !delivery?._unsynced && !delivery?.voided_at;
  const waiting = Boolean(delivery?._unsynced);
  const halfCases = hasHalfCases(delivery);
  const blockedTip = blocked ? 'Needs a connection' : undefined;
  const name = delivery?.delivery_no ? `SIV ${delivery.delivery_no}` : 'Entry';
  // The website's photos of a reportable SIV: null while read, [] none, or the list.
  const [webPhotos, setWebPhotos] = useState(null);
  const [webPhotosFailed, setWebPhotosFailed] = useState(false);
  const [savingPhotos, setSavingPhotos] = useState(false);
  const webReport = website && reportable;

  useEffect(() => {
    if (!webReport) return undefined;
    let live = true;
    setWebPhotosFailed(false);
    serverPhotosOf(delivery?.id)
      .then((list) => { if (live) setWebPhotos(list); })
      .catch(() => { if (live) { setWebPhotos([]); setWebPhotosFailed(true); } });
    return () => { live = false; };
  }, [webReport, delivery?.id]);

  const handleSavePhotos = async () => {
    setSavingPhotos(true);
    try {
      const out = await savePhotosToComputer({ photos: webPhotos || [], deliveryNo: delivery.delivery_no });
      if (!out.ok) addToast(PHOTOS_NOT_SAVED, 'error');
    } finally {
      setSavingPhotos(false);
    }
  };

  const handleVoid = async () => {
    setVoiding(true);
    try {
      await api.del(`/incoming/${delivery.id}`);
      addToast(countsStock(delivery.received_at)
        ? `${name} voided; its stock was taken back.`
        : `${name} voided; stock not changed (delivered before Dec 7, 2026).`, 'success');
      onVoided?.();
    } catch (err) {
      addToast(err.message || 'Failed to void the SIV.', 'error');
    } finally {
      setVoiding(false);
      setConfirming(false);
    }
  };

  // Report: WhatsApp opens with the message and the photos; the person picks the group
  // and sends it. The tap is recorded (offline too); the Hub cannot know it was sent.
  const handleReport = async () => {
    setReporting(true);
    try {
      const files = !website && canAttachPhotos() ? await photosForReport({ devicePhotos, deliveryId: delivery.id }) : [];
      const text = reportMessage({
        siv: { ...delivery, truck_day: sheetRow?.truck_day || truckDayOf(delivery.received_at) },
        check: { ...check, due_date: sheetRow?.due_date ?? null },
        amount: delivery.items ? savedAmount(delivery) : null,
        // The website: the photos go by hand, dragged in from Save photos.
        attached: website ? (webPhotos?.length || 0) > 0 : files.length > 0,
      });
      const out = await shareToWhatsApp({ text, files });
      if (!out.ok) {
        addToast(out.reason === 'not_installed' ? 'WhatsApp is not on this device.' : 'WhatsApp could not be opened.', 'error');
        return;
      }
      const at = await recordSivReported(delivery.id, { deliveryNo: delivery.delivery_no }).catch(() => null);
      onReported?.(delivery.id, at || new Date().toISOString());
    } finally {
      setReporting(false);
    }
  };

  if (!delivery) return null;
  return (
    <div data-testid="siv-detail">
      {/* ── The paper ─────────────────────────────────────────── */}
      <div className="px-4 py-4 space-y-4">
        <div className="grid grid-cols-2 gap-4">
          {/* An entry from before SIVs has no Delivery No: its supplier is what names it. */}
          {!delivery.delivery_no && delivery.supplier_name && (
            <div className="col-span-2">
              <p className={LABEL}>Supplier</p>
              <p className="text-base font-semibold text-slate-900 break-words">{delivery.supplier_name}</p>
            </div>
          )}
          {delivery.delivery_no && (
            <div>
              <p className={LABEL}>Delivery No</p>
              <p className="text-base text-slate-900 tabular-nums break-all">{delivery.delivery_no}</p>
              {payment && <PaymentPill state={payment} className="mt-1" data-testid="siv-detail-payment" />}
              {reportedAt && (
                <p className="mt-1 text-sm font-semibold text-slate-700" data-testid="siv-detail-reported">{reportedWords(reportedAt)}</p>
              )}
            </div>
          )}
          {delivery.load_no && (
            <div>
              <p className={LABEL}>Load No</p>
              <p className="text-base text-slate-900 tabular-nums break-all">{delivery.load_no}</p>
            </div>
          )}
          {delivery.payment_terms_days != null && (
            <div>
              <p className={LABEL}>Payment terms</p>
              <p className="text-base text-slate-800">{delivery.payment_terms_days} days from billing</p>
            </div>
          )}
          <div>
            <p className={LABEL}>Entered By</p>
            <p className="text-base text-slate-800">{delivery.created_by_name ?? '—'}</p>
          </div>
        </div>
        {delivery.notes && (
          <div>
            <p className={LABEL}>Notes</p>
            <p className="text-base text-slate-700 whitespace-pre-wrap">{delivery.notes}</p>
          </div>
        )}
      </div>

      {/* ── Items ─────────────────────────────────────────────── */}
      <div className={SECTION}>
        <p className={SECTION_TITLE}>Items ({delivery.items?.length ?? delivery.item_count ?? 0})</p>
        {!delivery.items ? (
          <p className="text-slate-600 text-sm">
            {delivery.item_count
              ? `${plural(delivery.item_count, 'item')} — the lines need a connection to open.`
              : 'Lines not available offline.'}
          </p>
        ) : delivery.items.length === 0 ? (
          <p className="text-slate-600 text-sm">No items on this entry.</p>
        ) : (
          <ul className="space-y-3">
            {delivery.items.map((item, i) => {
              const siv = item.cases != null;
              const price = item.unit_cost ?? item.unit_price;
              const amount = siv ? item.cases * cents(price) : null;
              const disc = siv ? item.cases * cents(item.discount_per_case) : 0;
              const free = siv && cents(price) === 0;
              return (
                <li key={item.id ?? i} className="p-3 rounded-lg border border-slate-300 bg-slate-50" data-testid="siv-detail-line">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      {item.article_no && (
                        <p className="text-sm text-slate-600 tabular-nums break-words">Article {item.article_no}{item.description ? ` · ${item.description}` : ''}</p>
                      )}
                      <p className="text-base font-semibold text-slate-900 break-words">
                        {item.product_name ? <>{item.sku ? `${item.sku} · ` : ''}{item.product_name}</> : (item.description || 'Item')}
                      </p>
                    </div>
                    {amount != null && (
                      <p className="text-base text-slate-900 tabular-nums whitespace-nowrap text-right">
                        {PHP(amount / 100)}
                        {disc ? <span className="block text-sm text-slate-600">{PHP(-disc / 100)}</span> : null}
                      </p>
                    )}
                  </div>
                  <p className="text-base text-slate-800 mt-1">
                    {siv ? (
                      <>
                        {item.cases} cs × {PHP(price)}
                        {cents(item.discount_per_case) ? <> less {PHP(item.discount_per_case)}/cs</> : null}
                      </>
                    ) : (
                      <>{Number(item.quantity_received)} {unitLabel(item.quantity_received, item.unit)}{price != null ? <> × {PHP(price)}</> : null}</>
                    )}
                  </p>
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                    {free && <span className="px-2.5 py-0.5 rounded-full font-semibold border bg-emerald-50 text-emerald-800 border-emerald-300">Free goods</span>}
                    {item.bo_cases > 0 && <span className="px-2.5 py-0.5 rounded-full font-semibold border bg-amber-50 text-amber-900 border-amber-400">BO {item.bo_cases}</span>}
                    {item.cancelled_cases > 0 && (
                      <span className="px-2.5 py-0.5 rounded-full font-semibold border bg-slate-100 text-slate-800 border-slate-300">
                        Cancelled {item.cancelled_cases}{item.cancel_reason ? ` · ${cancelReasonLabel(item.cancel_reason)}` : ''}
                      </span>
                    )}
                    <span className="text-slate-700">Into stock: <span className="font-semibold">{Number(item.quantity_received)}</span> {unitLabel(item.quantity_received, item.unit)}</span>
                  </div>
                  {item.notes && <p className="text-sm text-slate-600 mt-1">{item.notes}</p>}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {delivery.delivery_no && delivery.items && (
        <div className={SECTION}>
          <p className={SECTION_TITLE}>Transaction summary</p>
          <SivTotals totals={savedTotals(delivery)} />
        </div>
      )}

      {delivery.delivery_no && delivery.items && (() => {
        const amount = savedAmount(delivery);
        const full = delivery.items.filter((it) => (it.bo_cases || 0) + (it.cancelled_cases || 0) > 0);
        const returned = delivery.returned_empties || [];
        return (
          <>
            <div className={SECTION} data-testid="siv-returns">
              <p className={SECTION_TITLE}>Returns — what went back on the truck</p>
              {!full.length && !returned.length ? (
                <p className="text-base text-slate-700" data-testid="siv-returns-none">Nothing went back.</p>
              ) : (
                <div className="space-y-3">
                  <div>
                    <p className="text-base font-semibold text-slate-900">Full</p>
                    {full.length ? (
                      <ul className="mt-1 space-y-1">
                        {full.map((it, i) => (
                          <li key={it.id ?? i} className="text-base text-slate-800 flex justify-between gap-3">
                            <span className="min-w-0 break-words">{item_label(it)}</span>
                            <span className="whitespace-nowrap font-semibold">
                              {[it.bo_cases ? `BO ${it.bo_cases}` : null, it.cancelled_cases ? `Cancelled ${it.cancelled_cases}` : null].filter(Boolean).join(' · ')}
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : <p className="text-base text-slate-700">None.</p>}
                  </div>
                  <div>
                    <p className="text-base font-semibold text-slate-900">Empties</p>
                    {returned.length ? (
                      <ul className="mt-1 space-y-1">
                        {returned.map((e, i) => (
                          <li key={e.id ?? i} className="text-base text-slate-800 flex justify-between gap-3" data-testid="siv-returned-row">
                            <span className="min-w-0 break-words">{e.size_name}</span>
                            <span className="whitespace-nowrap">
                              <span className="font-semibold">{plural(Number(e.cases), 'case')}</span>
                              <span className="text-slate-600"> · {PHP(e.deposit_per_case)} a case</span>
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : <p className="text-base text-slate-700">None.</p>}
                  </div>
                </div>
              )}
            </div>
            <div className={SECTION}>
              <p className={SECTION_TITLE}>What the AR should ask</p>
              <AmountToPay result={amount} truckDay={truckDayOf(delivery.received_at)} terms={delivery.payment_terms_days} />
            </div>
          </>
        );
      })()}

      {delivery.history?.length > 0 && (
        <div className={SECTION} data-testid="siv-history">
          <p className={SECTION_TITLE}>History</p>
          <ol className="space-y-3">
            {delivery.history.map((h, i) => (
              <li key={i} className="text-base">
                {h.kind === 'change' ? (
                  <>
                    <p className="font-semibold text-slate-900">{SIV_HISTORY_ACTION[h.action] || h.action}</p>
                    <p className="text-slate-700 break-words">{h.summary}</p>
                  </>
                ) : (
                  <p className="text-slate-800">
                    Stock {Number(h.delta) > 0 ? '+' : '−'}{Math.abs(Number(h.delta))} {unitLabel(h.delta, h.unit)} · {h.product}
                    <span className="text-slate-600"> ({Number(h.previous_value)} → {Number(h.new_value)})</span>
                  </p>
                )}
                <p className="text-sm text-slate-600">{fmtWhen(h.at)}{h.by ? ` · ${h.by}` : ''}</p>
              </li>
            ))}
          </ol>
        </div>
      )}

      {/* ── Actions ───────────────────────────────────────────── */}
      {waiting ? (
        <div className={SECTION}>
          <p className="text-sm text-slate-700">
            Waiting to sync. It can be corrected or voided once it has reached the server.
          </p>
        </div>
      ) : !delivery.voided_at && (
        <div className={SECTION}>
          <div className="flex flex-wrap gap-2">
            {reportable && (
              <Button variant="secondary" onClick={handleReport} loading={reporting}
                      disabled={webReport && webPhotos === null} data-testid="siv-report">
                <WhatsAppMark />
                Report
              </Button>
            )}
            {webReport && webPhotos?.length > 0 && (
              <Button variant="secondary" onClick={handleSavePhotos} loading={savingPhotos} data-testid="siv-save-photos">
                {SAVE_PHOTOS}
              </Button>
            )}
            <Button variant="secondary" onClick={() => onCorrect?.(delivery)} disabled={blocked || halfCases}
                    title={blockedTip} data-testid="siv-correct">
              {delivery.delivery_no ? 'Correct SIV' : 'Correct entry'}
            </Button>
            {!confirming && (
              <Button variant="danger" onClick={() => setConfirming(true)} disabled={blocked}
                      title={blockedTip} data-testid="siv-void">
                Void this SIV
              </Button>
            )}
          </div>
          {webReport && webPhotosFailed && (
            <p className="text-sm text-red-700 mt-2" data-testid="siv-photos-not-read">{PHOTOS_NOT_READ}</p>
          )}
          {blocked && (
            <p className="text-sm text-slate-600 mt-2">
              Correcting or voiding an SIV needs a connection.
            </p>
          )}
          {halfCases && (
            <p className="text-sm text-slate-600 mt-2">
              This entry has half cases from before SIV entry. Void it and enter it again to change it.
            </p>
          )}
          {confirming && (
            <div className="mt-3 p-4 bg-red-50 rounded-lg border border-red-200">
              <p className="text-base font-semibold text-red-900 mb-1">Void {name}?</p>
              <p className="text-sm text-red-800 mb-4">
                {countsStock(delivery.received_at)
                  ? 'The stock it added will be taken back out of inventory.'
                  : 'Stock is not changed: this truck came before stock counting started on Dec 7, 2026.'}
                {' '}It stays in the history and audit log, and its Delivery No can be entered again.
                This can't be undone.
              </p>
              <div className="flex gap-2">
                <Button variant="secondary" disabled={voiding} onClick={() => setConfirming(false)}>Cancel</Button>
                <Button variant="danger" loading={voiding} onClick={handleVoid}>Yes, void it</Button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default SivDetail;
