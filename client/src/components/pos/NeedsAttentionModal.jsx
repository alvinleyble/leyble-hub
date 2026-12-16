import React, { useState, useEffect, useMemo, useRef } from 'react';
import { api } from '../../api/client';
import {
  listNeedsAttention, repointRecord, isParkedForServerError, isProductCodeClash, isProductCreate,
  isRefusedPaper, removeRefusedPaper,
} from '../../offline/outbox';
import ProductCodeClashCard from './ProductCodeClashCard.jsx';
import { getReceipt } from '../../offline/receiptHistory';
import { useToast } from '../ui/Toast';
import Spinner from '../ui/Spinner';
import { customerMatches } from '../../utils/customerSearch';
import { useArDailyFailure, failureLine } from '../../offline/arDaily';

const PHP = (n) =>
  `₱${Number(n || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

const FIELD = `w-full h-11 rounded-lg border border-v2-border bg-v2-bg px-3 text-base text-v2-text
               placeholder:text-v2-muted focus:outline-none focus-visible:ring-2 focus-visible:ring-v2-accent`;

function formatRefusalReason(lastError) {
  const err = String(lastError || '').toLowerCase();
  if (err.includes('customer') || err.includes('not found') || err.includes('inactive')) {
    return 'This customer was merged or deactivated on the server — select destination customer to assign.';
  }
  if (err.includes('product') || err.includes('sku')) {
    return 'A product in this order was modified or removed on the server — review and re-point.';
  }
  return `Server refused this receipt: ${lastError || 'Unknown validation error'} — select customer to re-point.`;
}

function productRefusalReason(rec) {
  return `The server refused the new product “${rec.payload?.name || 'Product'}”: `
    + `${rec.last_error || 'Unknown validation error'} — send it again as is. If the same `
    + 'product is already on the server it is used; if anything differs, you will be asked.';
}

// An SIV or a load manifest has no customer: the server refused the paper itself (most
// often a Delivery No already entered), so it is sent again or removed. A Report tapped
// on an SIV is refused the same way when that SIV is no longer live.
const isReport = (rec) => rec.entity_type === 'siv_reported';
const paperName = (rec) => (rec.entity_type === 'load_manifest' ? 'load manifest' : isReport(rec) ? 'Report' : 'SIV');
const reportSiv = (rec) => (rec.display?.delivery_no ? ` on SIV ${rec.display.delivery_no}` : '');

function paperRefusalReason(rec) {
  if (isReport(rec)) {
    return `The server did not record this Report${reportSiv(rec)}: ${rec.last_error || 'Unknown validation error'}`;
  }
  return `The server did not take this ${paperName(rec)}: ${rec.last_error || 'Unknown validation error'}`;
}

const paperNote = (rec) => (isReport(rec)
  ? 'The SIV was voided or deleted first, so it is not marked Reported. Send it again to check, or remove it from this list.'
  : 'Nothing from it was added to stock. Send it again to check, or remove it from this list.');

const paperRemoveQuestion = (rec) => (isReport(rec)
  ? 'Remove this Report from the list? The SIV stays as it is.'
  : `Remove this ${paperName(rec)} from the list? Anything already entered stays as it is.`);

const recordLabel = (rec) => rec.receipt_number
  || (isReport(rec) ? `Report${rec.display?.delivery_no ? ` · SIV ${rec.display.delivery_no}` : ''}` : `#${rec.id}`);

const SERVER_ERROR_REASON =
  'The server kept having an error while saving this. It is not a problem with the sale’s details — '
  + 'once the server is fixed, send it again as is.';

// The customer currently on a parked order: a sale keeps it in its held receipt, a
// parked draft in the record's display blob.
async function withCustomerNames(list) {
  return Promise.all(list.map(async (rec) => {
    if (!isParkedForServerError(rec) || rec.entity_type !== 'order') return rec;
    const held = rec.display?.customer_name
      ? null
      : await getReceipt(rec.receipt_number).catch(() => null);
    return { ...rec, customer_name: rec.display?.customer_name || held?.customer_name || null };
  }));
}

// D8 — Attention list for refused receipts.
//
// When a receipt is refused by the server (e.g. customer merged while offline),
// it lands in this list. The store owner points it at the right record in a couple
// of taps.
//
// A record moved aside because the server kept failing on it (not refused for its
// data) gets no picker: nothing about it needs changing, so it is sent again as is.
//
// An SIV or load manifest the server refused gets no picker either: it has no customer.
// It is sent again as is (a resend of a save that did go in is recognised and clears
// itself) or removed — the server refused it, so it holds nothing of it and added
// nothing to stock.
//
// Invariants:
// - Never discard, never auto-resolve. (Two exceptions: a fixed set of five, removed on
//   three named devices at the owner's instruction of 2026-11-25 — ADR 0020,
//   offline/stuckRecordCleanup.js; and a refused paper a person chooses to remove here,
//   removeRefusedPaper in offline/outbox.js. Nothing else in this list removes anything.)
//
// `onShowSyncDetails`, when given, adds a footer button that opens the read-only sync
// details (StatusLight passes it: a red light opens this list, not the popup).
export default function NeedsAttentionModal({ onClose, onShowSyncDetails }) {
  const { addToast } = useToast();
  // The AR daily reading's latest failed day, or its stop.
  const arFailure = useArDailyFailure();
  const [records, setRecords] = useState([]);
  const [loading, setLoading] = useState(true);
  const [customers, setCustomers] = useState([]);
  const [loadingCustomers, setLoadingCustomers] = useState(true);

  // Per-record selected target customer and query state: { [recordId]: customer }
  const [selectedTargets, setSelectedTargets] = useState({});
  const [queries, setQueries] = useState({});
  const [openDropdownId, setOpenDropdownId] = useState(null);
  const [savingId, setSavingId] = useState(null);
  // The refused paper whose Remove is waiting for its second tap.
  const [confirmRemoveId, setConfirmRemoveId] = useState(null);
  const blurTimerRef = useRef(null);

  const loadAttentionList = async () => {
    setLoading(true);
    try {
      setRecords(await withCustomerNames(await listNeedsAttention()));
    } catch {
      setRecords([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAttentionList();
    api.get('/customers')
      .then((data) => {
        const active = (data || []).filter((c) => c.is_active);
        setCustomers(active);
      })
      .catch(() => {})
      .finally(() => setLoadingCustomers(false));
  }, []);

  const closeSoon = () => {
    blurTimerRef.current = setTimeout(() => setOpenDropdownId(null), 150);
  };
  const cancelClose = () => {
    if (blurTimerRef.current) {
      clearTimeout(blurTimerRef.current);
      blurTimerRef.current = null;
    }
  };

  const handleSelectCustomer = (recordId, customer) => {
    setSelectedTargets((prev) => ({ ...prev, [recordId]: customer }));
    setQueries((prev) => ({ ...prev, [recordId]: '' }));
    setOpenDropdownId(null);
  };

  const requeue = async (record, updates, successMessage, failureMessage) => {
    setSavingId(record.id);
    try {
      await repointRecord(record.id, updates);
      addToast(successMessage, 'success');
      const updated = await withCustomerNames(await listNeedsAttention());
      setRecords(updated);
      if (updated.length === 0 && !arFailure) {
        onClose?.();
      }
    } catch (err) {
      addToast(err.message || failureMessage, 'error');
    } finally {
      setSavingId(null);
    }
  };

  const handleRepoint = (record) => {
    const target = selectedTargets[record.id];
    if (!target) return;
    return requeue(
      record,
      { customerId: target.id },
      `Receipt ${record.receipt_number || record.id} re-pointed to ${target.name} and queued to sync.`,
      'Failed to re-point receipt.',
    );
  };

  const handleSendAgain = (record) => requeue(
    record,
    undefined,
    isProductCreate(record)
      ? `${record.payload?.name || 'Product'} queued to send again as is.`
      : isRefusedPaper(record)
        ? `${record.receipt_number || paperName(record)} queued to send again as is.`
        : `Receipt ${record.receipt_number || record.id} queued to send again as is.`,
    'Failed to send the receipt again.',
  );

  const handleRemovePaper = async (record) => {
    setSavingId(record.id);
    try {
      await removeRefusedPaper(record.id);
      setConfirmRemoveId(null);
      addToast(`${record.receipt_number || paperName(record)} removed from this list.`, 'success');
      const updated = await withCustomerNames(await listNeedsAttention());
      setRecords(updated);
      if (updated.length === 0 && !arFailure) onClose?.();
    } catch (err) {
      addToast(err.message || 'Failed to remove it.', 'error');
    } finally {
      setSavingId(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="attention-list-title"
      onClick={(e) => { if (e.target === e.currentTarget && !savingId) onClose?.(); }}
    >
      <div className="my-8 flex w-full max-w-2xl flex-col rounded-2xl border border-v2-border bg-v2-surface shadow-2xl">
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-v2-border px-6 py-5">
          <div className="flex items-center gap-2">
            <span className="text-xl">⚠️</span>
            <h2 id="attention-list-title" className="text-xl font-bold text-v2-text">
              {arFailure ? `Needs Attention (${records.length + 1})` : `Receipts Needing Attention (${records.length})`}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            disabled={savingId !== null}
            className="flex h-12 w-12 items-center justify-center rounded-lg text-2xl text-v2-muted
                       hover:bg-v2-raised hover:text-v2-text disabled:opacity-40
                       focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v2-accent"
          >
            ✕
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 space-y-4 overflow-y-auto px-6 py-5 max-h-[75vh]">
          {arFailure && (
            <div
              data-testid="attention-ar-daily"
              data-kind={arFailure.kind || undefined}
              data-stopped={arFailure.stopped || undefined}
              className="rounded-xl border border-amber-500/30 bg-v2-bg p-4"
            >
              <p className="text-sm font-bold uppercase tracking-wider text-v2-muted">AR daily reading</p>
              <p className="mt-1 text-base font-semibold text-amber-200" data-testid="attention-ar-daily-line">
                {failureLine(arFailure)}
              </p>
            </div>
          )}
          {loading ? (
            <div className="flex h-40 items-center justify-center">
              <Spinner size="md" />
            </div>
          ) : records.length === 0 ? (arFailure ? null : (
            <div className="py-12 text-center text-v2-muted">
              <p className="text-base font-semibold text-v2-text">No receipts need attention.</p>
              <p className="mt-1 text-sm">All offline receipts have successfully synced or are queued.</p>
            </div>
          )) : (
            records.map((rec) => {
              if (isProductCodeClash(rec)) {
                return <ProductCodeClashCard key={rec.id} record={rec} onResolved={loadAttentionList} />;
              }
              const query = queries[rec.id] || '';
              const matchedCustomers = customers.filter((c) => customerMatches(c, query)).slice(0, 30);
              const target = selectedTargets[rec.id];
              const isDropdownOpen = openDropdownId === rec.id;
              const items = rec.payload?.items || [];
              const total = items.reduce((sum, item) => sum + (Number(item.quantity || 0) * Number(item.unit_price || 0)), 0);
              const serverError = isParkedForServerError(rec);
              const productCreate = isProductCreate(rec);
              const refusedPaper = isRefusedPaper(rec);

              return (
                <div
                  key={rec.id}
                  data-testid={`attention-record-${rec.id}`}
                  className="rounded-xl border border-amber-500/30 bg-v2-bg p-4 space-y-3"
                >
                  {/* Top Bar of Record */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-base font-black text-amber-300">
                        {recordLabel(rec)}
                      </span>
                      <span className="rounded bg-v2-raised px-2 py-0.5 text-xs text-v2-muted font-medium">
                        Saved by: {rec.profile_key || 'Unknown'}
                      </span>
                    </div>
                    <div className="text-xs text-v2-muted">
                      {new Date(rec.created_at).toLocaleString('en-PH', {
                        month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
                      })}
                      {total > 0 && ` · ${PHP(total)} (${items.length} ${items.length === 1 ? 'item' : 'items'})`}
                    </div>
                  </div>

                  {rec.customer_name && (
                    <p className="text-sm font-semibold text-v2-text">Customer: {rec.customer_name}</p>
                  )}

                  {/* Plain-English Reason Banner */}
                  <div className="rounded-lg border border-amber-500/40 bg-amber-950/30 p-3 text-sm font-semibold text-amber-200">
                    {serverError ? SERVER_ERROR_REASON
                      : productCreate ? productRefusalReason(rec)
                        : refusedPaper ? paperRefusalReason(rec)
                          : formatRefusalReason(rec.last_error)}
                  </div>

                  {refusedPaper ? (
                  <div className="space-y-3" data-testid={`attention-paper-${rec.id}`}>
                    <p className="text-base text-v2-text">
                      {paperNote(rec)}
                    </p>
                    {confirmRemoveId === rec.id ? (
                      <div className="space-y-2 rounded-lg border border-v2-border p-3">
                        <p className="text-base font-semibold text-v2-text">
                          {paperRemoveQuestion(rec)}
                        </p>
                        <div className="flex flex-wrap items-center justify-end gap-3">
                          <button
                            type="button"
                            disabled={savingId === rec.id}
                            onClick={() => setConfirmRemoveId(null)}
                            className="flex min-h-[48px] items-center rounded-xl border border-v2-border px-5 text-sm font-bold
                                       text-v2-text hover:bg-v2-raised disabled:opacity-40
                                       focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v2-accent"
                          >
                            Keep it
                          </button>
                          <button
                            type="button"
                            disabled={savingId === rec.id}
                            onClick={() => handleRemovePaper(rec)}
                            className="flex min-h-[48px] items-center rounded-xl bg-red-700 px-5 text-sm font-bold
                                       text-white hover:bg-red-600 disabled:opacity-40
                                       focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v2-accent"
                          >
                            {savingId === rec.id ? 'Removing…' : 'Yes, remove'}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center justify-end gap-3">
                        <button
                          type="button"
                          disabled={savingId === rec.id}
                          onClick={() => setConfirmRemoveId(rec.id)}
                          className="flex min-h-[48px] items-center rounded-xl border border-v2-border px-5 text-sm font-bold
                                     text-v2-text hover:bg-v2-raised disabled:opacity-40
                                     focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v2-accent"
                        >
                          Remove
                        </button>
                        <button
                          type="button"
                          disabled={savingId === rec.id}
                          onClick={() => handleSendAgain(rec)}
                          className="flex min-h-[48px] items-center gap-2 rounded-xl bg-amber-600 px-5 text-sm font-bold
                                     text-white hover:bg-amber-500 disabled:opacity-40 shadow-sm
                                     focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v2-accent"
                        >
                          {savingId === rec.id ? 'Sending…' : 'Send again as is'}
                        </button>
                      </div>
                    )}
                  </div>
                  ) : serverError || productCreate ? (
                  <div className="flex items-center justify-end pt-1">
                    <button
                      type="button"
                      disabled={savingId === rec.id}
                      onClick={() => handleSendAgain(rec)}
                      className="flex min-h-[48px] items-center gap-2 rounded-xl bg-amber-600 px-5 text-sm font-bold
                                 text-white hover:bg-amber-500 disabled:opacity-40 shadow-sm
                                 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v2-accent"
                    >
                      {savingId === rec.id ? 'Sending…' : 'Send again as is'}
                    </button>
                  </div>
                  ) : (
                  <>
                  {/* Re-point Customer Picker */}
                  <div className="space-y-2">
                    <label className="block text-xs font-bold uppercase tracking-wider text-v2-muted">
                      Assign to Active Customer:
                    </label>

                    {target ? (
                      <div className="flex items-center justify-between gap-2 rounded-lg border border-emerald-500/40 bg-emerald-950/20 p-2.5">
                        <div className="min-w-0">
                          <span className="font-bold text-sm text-emerald-200">{target.name}</span>
                          <span className="ml-2 font-mono text-xs text-v2-muted">#{target.id}</span>
                          {target.address && (
                            <span className="block truncate text-xs text-v2-muted">{target.address}</span>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => setSelectedTargets((prev) => ({ ...prev, [rec.id]: null }))}
                          disabled={savingId === rec.id}
                          className="h-8 rounded bg-v2-raised px-2.5 text-xs font-bold text-v2-text hover:bg-v2-border"
                        >
                          Change
                        </button>
                      </div>
                    ) : (
                      <div className="relative">
                        <input
                          type="text"
                          value={query}
                          onChange={(e) => {
                            setQueries((prev) => ({ ...prev, [rec.id]: e.target.value }));
                            setOpenDropdownId(rec.id);
                          }}
                          onFocus={() => {
                            cancelClose();
                            setOpenDropdownId(rec.id);
                          }}
                          onBlur={closeSoon}
                          placeholder={loadingCustomers ? 'Loading customers…' : 'Search destination customer…'}
                          disabled={loadingCustomers || savingId === rec.id}
                          className={FIELD}
                        />

                        {isDropdownOpen && (
                          <ul
                            role="listbox"
                            className="absolute left-0 right-0 z-30 mt-1 max-h-48 overflow-y-auto rounded-xl border border-v2-border
                                       bg-v2-surface shadow-2xl"
                          >
                            {matchedCustomers.length === 0 ? (
                              <li className="px-3 py-2 text-xs text-v2-muted">No active customers found.</li>
                            ) : (
                              matchedCustomers.map((c) => (
                                <li key={c.id}>
                                  <button
                                    type="button"
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={() => handleSelectCustomer(rec.id, c)}
                                    className="flex min-h-[40px] w-full items-center justify-between px-3 py-2 text-left text-xs
                                               hover:bg-v2-raised focus-visible:outline-none"
                                  >
                                    <span className="font-semibold text-v2-text">{c.name}</span>
                                    <span className="font-mono text-v2-muted">#{c.id}</span>
                                  </button>
                                </li>
                              ))
                            )}
                          </ul>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Actions */}
                  <div className="flex items-center justify-end pt-1">
                    <button
                      type="button"
                      disabled={!target || savingId === rec.id}
                      onClick={() => handleRepoint(rec)}
                      className="flex min-h-[44px] items-center gap-2 rounded-xl bg-amber-600 px-5 text-sm font-bold
                                 text-white hover:bg-amber-500 disabled:opacity-40 shadow-sm
                                 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v2-accent"
                    >
                      {savingId === rec.id ? 'Re-pointing…' : 'Confirm & Re-point'}
                    </button>
                  </div>
                  </>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-end gap-3 border-t border-v2-border px-6 py-4">
          {onShowSyncDetails && (
            <button
              type="button"
              onClick={onShowSyncDetails}
              disabled={savingId !== null}
              data-testid="attention-sync-details"
              className="flex min-h-tablet items-center justify-center rounded-xl border border-v2-border px-5 text-base
                         font-bold text-v2-text hover:bg-v2-raised disabled:opacity-40
                         focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-v2-accent"
            >
              Sync details
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="flex min-h-tablet items-center justify-center rounded-xl bg-v2-raised px-5 text-base
                       font-bold text-v2-text hover:bg-v2-border focus-visible:outline-none"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
