import React, { useEffect, useState } from 'react';
import NavIcon from '../../components/layout/NavIcon';
import { api } from '../../api/client';
import { useToast } from '../../components/ui/Toast';
import Button from '../../components/ui/Button';
import Spinner from '../../components/ui/Spinner';
import OfflineBanner from '../../components/ui/OfflineBanner';
import { checkIsOnline } from '../../offline/status.js';
import { formatPeso } from '../../utils/money';
import { computeSivTotals, toCentavos } from '../../utils/sivTotals.js';
import SivTotals from './SivTotals';
import { cancelReasonLabel, hasHalfCases, unitLabel } from './sivForm.js';

// Money on screen: the shared formatter (design standard Q15) — "−₱96.00", not "₱-96.00".
const PHP = formatPeso;

const LABEL = 'text-sm font-semibold text-slate-600 uppercase tracking-widest mb-1';
const fmtDate = (v) => {
  if (!v) return '—';
  const s = String(v);
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T00:00:00`) : new Date(s);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-PH', { year: 'numeric', month: 'long', day: 'numeric' });
};
const fmtWhen = (v) => new Date(v).toLocaleString('en-PH', {
  month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit',
});
const cents = (v) => { try { return toCentavos(v) ?? 0; } catch { return 0; } };

// The worked-out Total for a saved SIV, from its own lines — the same arithmetic the
// server stored with it.
function savedTotals(d) {
  return computeSivTotals({
    lines: (d.items || []).map((it) => ({
      cases: it.cases, unit_price: it.unit_cost, discount_per_case: it.discount_per_case,
    })),
    containers_amount: d.containers_amount,
    printed_total: d.printed_total,
  });
}

const HISTORY_ACTION = { created: 'Entered', edited: 'Corrected', voided: 'Voided' };

export default function DeliveryDetailPanel({ deliveryId, onClose, onEdit, onDeleted, cachedDelivery = null }) {
  const { addToast } = useToast();
  const [delivery, setDelivery]     = useState(null);
  const [loading, setLoading]       = useState(true);
  const [confirming, setConfirming] = useState(false);
  const [voiding, setVoiding]       = useState(false);
  const [fromCache, setFromCache]   = useState(false);

  // ADR 0015 §9 — the panel used to answer a blind tap with "Delivery not found",
  // which is untrue: the row is right there in the list's own cached copy. It renders
  // that instead, read-only. Line items only show when the cached row carries them
  // (the list endpoint returns a count, not the lines), so the items block below has to
  // tolerate their absence rather than assume the full shape.
  useEffect(() => {
    api.get(`/incoming/${deliveryId}`)
      .then((data) => { setDelivery(data); setFromCache(false); })
      .catch(() => {
        if (cachedDelivery) { setDelivery(cachedDelivery); setFromCache(true); return; }
        addToast('Failed to load delivery.', 'error');
      })
      .finally(() => setLoading(false));
  }, [deliveryId]); // eslint-disable-line

  // §8 — voiding reverses stock movements on a shared record, and editing an
  // already-logged delivery reconciles them. Both stay online-only; only LOGGING a new
  // truck works blind.
  const mutationsBlocked = fromCache || !checkIsOnline();
  const halfCases = hasHalfCases(delivery);
  const blockedTip = mutationsBlocked ? 'Needs a connection' : undefined;

  const handleVoid = async () => {
    setVoiding(true);
    try {
      await api.del(`/incoming/${deliveryId}`);
      addToast(`${delivery?.delivery_no ? `SIV ${delivery.delivery_no}` : 'Delivery'} voided; its stock was taken back.`, 'success');
      onDeleted();
    } catch (err) {
      addToast(err.message || 'Failed to delete delivery.', 'error');
      setVoiding(false);
      setConfirming(false);
    }
  };

  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 z-40 bg-black/30"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Panel */}
      <div
        className="fixed right-0 top-0 h-full w-full max-w-lg z-50
                   bg-white shadow-2xl flex flex-col overflow-hidden"
        role="dialog"
        aria-modal="true"
        aria-labelledby="delivery-panel-title"
      >
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-5 border-b border-slate-400 shrink-0">
          <h2 id="delivery-panel-title" className="text-xl font-bold text-slate-900">
            {delivery ? (delivery.delivery_no ? `SIV ${delivery.delivery_no}` : `Delivery #${delivery.id}`) : 'SIV'}
          </h2>
          <button
            onClick={onClose}
            aria-label="Close panel"
            className="w-12 h-12 flex items-center justify-center rounded-lg text-slate-500
                       hover:text-slate-700 hover:bg-slate-100
                       focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <NavIcon name="close" className="w-6 h-6" />
          </button>
        </div>

        {loading ? (
          <div className="flex-1 flex items-center justify-center">
            <Spinner size="lg" />
          </div>
        ) : !delivery ? (
          <div className="flex-1 flex items-center justify-center">
            <p className="text-slate-500 text-base">Delivery not found.</p>
          </div>
        ) : (
          <div className="flex-1 overflow-y-auto">

            {fromCache && (
              <div className="px-6 pt-5">
                <OfflineBanner
                  className="mb-0"
                  message="Viewing offline data · Correcting or voiding an SIV needs a connection"
                />
              </div>
            )}

            {/* ── The paper ─────────────────────────────────────────── */}
            <div className="px-6 py-5 border-b border-slate-400 space-y-4">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <p className={LABEL}>Supplier</p>
                  <p className="text-base font-semibold text-slate-900">{delivery.supplier_name}</p>
                </div>
                {delivery.delivery_no && (
                  <div>
                    <p className={LABEL}>Delivery No</p>
                    <p className="text-base text-slate-900 tabular-nums">{delivery.delivery_no}</p>
                  </div>
                )}
                {delivery.order_no && (
                  <div>
                    <p className={LABEL}>Ord.No</p>
                    <p className="text-base text-slate-900 tabular-nums">{delivery.order_no}</p>
                  </div>
                )}
                {delivery.load_no && (
                  <div>
                    <p className={LABEL}>Load No</p>
                    <p className="text-base text-slate-900 tabular-nums">{delivery.load_no}</p>
                  </div>
                )}
                {delivery.invoice_date && (
                  <div>
                    <p className={LABEL}>Date on the paper</p>
                    <p className="text-base text-slate-800">{fmtDate(delivery.invoice_date)}</p>
                  </div>
                )}
                <div>
                  <p className={LABEL}>Truck came</p>
                  <p className="text-base text-slate-800">{fmtDate(delivery.received_at)}</p>
                </div>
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
            <div className="px-6 py-5 border-b border-slate-400">
              <p className="text-sm font-bold text-slate-600 uppercase tracking-widest mb-3">
                Items ({delivery.items?.length ?? delivery.item_count ?? 0})
              </p>

              {!delivery.items ? (
                <p className="text-slate-600 text-sm">
                  {delivery.item_count
                    ? `${delivery.item_count} item${delivery.item_count === 1 ? '' : 's'} — the lines need a connection to open.`
                    : 'Lines not available offline.'}
                </p>
              ) : delivery.items.length === 0 ? (
                <p className="text-slate-600 text-sm">No items on this entry.</p>
              ) : (
                <ul className="space-y-3">
                  {delivery.items.map((item) => {
                    const siv = item.cases != null;
                    const amount = siv ? item.cases * cents(item.unit_cost) : null;
                    const disc = siv ? item.cases * cents(item.discount_per_case) : 0;
                    const free = siv && cents(item.unit_cost) === 0;
                    return (
                      <li key={item.id} className="p-3 rounded-lg border border-slate-300 bg-slate-50" data-testid="siv-detail-line">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            {item.article_no && (
                              <p className="text-sm text-slate-600 tabular-nums">Article {item.article_no}{item.description ? ` · ${item.description}` : ''}</p>
                            )}
                            <p className="text-base font-semibold text-slate-900 break-words">
                              {item.sku ? `${item.sku} · ` : ''}{item.product_name}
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
                              {item.cases} cs × {PHP(item.unit_cost)}
                              {cents(item.discount_per_case) ? <> less {PHP(item.discount_per_case)}/cs</> : null}
                            </>
                          ) : (
                            <>{Number(item.quantity_received)} {unitLabel(item.quantity_received, item.unit)}{item.unit_cost != null ? <> × {PHP(item.unit_cost)}</> : null}</>
                          )}
                        </p>
                        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
                          {free && <span className="px-2.5 py-0.5 rounded-full font-semibold border bg-emerald-50 text-emerald-800 border-emerald-300">Free goods</span>}
                          {item.bo_cases > 0 && <span className="px-2.5 py-0.5 rounded-full font-semibold border bg-amber-50 text-amber-900 border-amber-400">BO {item.bo_cases}</span>}
                          {item.cancelled_cases > 0 && (
                            <span className="px-2.5 py-0.5 rounded-full font-semibold border bg-slate-100 text-slate-800 border-slate-300">
                              Cancelled {item.cancelled_cases} · {cancelReasonLabel(item.cancel_reason)}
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

            {delivery.empties?.length > 0 && (
              <div className="px-6 py-5 border-b border-slate-400">
                <p className="text-sm font-bold text-slate-600 uppercase tracking-widest mb-1">Empties</p>
                <p className="text-sm text-slate-600 mb-3">As printed. Not counted as stock.</p>
                <ul className="space-y-2">
                  {delivery.empties.map((e) => (
                    <li key={e.id} className="text-base text-slate-800 flex justify-between gap-3">
                      <span className="min-w-0 break-words">
                        {[e.code, e.description].filter(Boolean).join(' · ') || 'Empties'}
                        <span className="block text-sm text-slate-600">
                          Delivered {e.delivered ?? '—'} · Returned {e.returned ?? '—'} · Net {e.net ?? '—'}
                          {e.deposit_per_case != null ? ` · ${PHP(e.deposit_per_case)}/cs` : ''}
                        </span>
                      </span>
                      <span className="tabular-nums whitespace-nowrap">{e.amount != null ? PHP(e.amount) : '—'}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {delivery.delivery_no && delivery.items && (
              <div className="px-6 py-5 border-b border-slate-400">
                <p className="text-sm font-bold text-slate-600 uppercase tracking-widest mb-3">Transaction summary</p>
                <SivTotals totals={savedTotals(delivery)} />
              </div>
            )}

            {delivery.history?.length > 0 && (
              <div className="px-6 py-5 border-b border-slate-400" data-testid="siv-history">
                <p className="text-sm font-bold text-slate-600 uppercase tracking-widest mb-3">History</p>
                <ol className="space-y-3">
                  {delivery.history.map((h, i) => (
                    <li key={i} className="text-base">
                      {h.kind === 'change' ? (
                        <>
                          <p className="font-semibold text-slate-900">{HISTORY_ACTION[h.action] || h.action}</p>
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
            <div className="px-6 py-5 border-t border-slate-400">
              <Button
                variant="secondary"
                onClick={() => onEdit(delivery)}
                disabled={mutationsBlocked || halfCases}
                title={blockedTip}
                data-testid="siv-correct"
              >
                {delivery.delivery_no ? 'Correct SIV' : 'Correct entry'}
              </Button>
              {mutationsBlocked && (
                <p className="text-sm text-slate-600 mt-2">
                  Correcting an SIV moves stock on a record every tablet shares, so it needs a connection.
                </p>
              )}
              {halfCases && (
                <p className="text-sm text-slate-600 mt-2">
                  This entry has half cases from before SIV entry. Void it and enter it again to change it.
                </p>
              )}
            </div>

            {/* ── Danger Zone (delete = void + reverse stock) ───────── */}
            <div className="px-6 py-5 border-t border-slate-400">
              <p className="text-sm font-bold text-red-400 uppercase tracking-widest mb-3">Danger Zone</p>

              {!confirming ? (
                <>
                  <Button
                    variant="danger"
                    onClick={() => setConfirming(true)}
                    disabled={mutationsBlocked}
                    title={blockedTip}
                  >
                    Void this entry
                  </Button>
                  {mutationsBlocked && (
                    <p className="text-sm text-slate-600 mt-2">
                      Voiding takes stock back on a record every tablet shares — it needs a connection.
                    </p>
                  )}
                </>
              ) : (
                <div className="p-4 bg-red-50 rounded-lg border border-red-200">
                  <p className="text-base font-semibold text-red-900 mb-1">
                    Void this entry?
                  </p>
                  <p className="text-sm text-red-800 mb-4">
                    The stock it added will be taken back out of inventory. It stays in the
                    history and audit log but leaves this list, and its Delivery No can be entered again.
                    This can't be undone.
                  </p>
                  <div className="flex gap-2">
                    <Button variant="secondary" disabled={voiding} onClick={() => setConfirming(false)}>
                      Cancel
                    </Button>
                    <Button variant="danger" loading={voiding} onClick={handleVoid}>
                      Yes, void it
                    </Button>
                  </div>
                </div>
              )}
            </div>

          </div>
        )}
      </div>
    </>
  );
}
