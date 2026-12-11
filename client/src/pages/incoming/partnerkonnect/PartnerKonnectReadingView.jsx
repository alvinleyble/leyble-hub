import React from 'react';
import NavIcon from '../../../components/layout/NavIcon';
import { formatPeso } from '../../../utils/money';
import { parsePkAmount } from '../../../utils/partnerKonnect.js';
import { formatReadTime } from './visit.js';

// What was read off PartnerKonnect, plainly: the statement's lines (Doc. Date, Document
// No., Assignment No., Due Date, Invoice Amount) and the Offsetting Summary's records.
// It is there so the trial can be checked against the page. Comparing these lines with
// the app's own SIVs is a later change.

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A reading from this visit, or the latest one the server holds, in one shape. */
export function viewModel(reading) {
  if (!reading) return null;
  if ('read_by' in reading || 'offsetting_rows' in reading) {
    const ymd = reading.statement_as_of;
    return {
      readAt: reading.read_at,
      by: reading.read_by_name || null,
      outcome: reading.outcome,
      reason: reading.failure_reason,
      asOf: ymd ? `${ymd.slice(5, 7)}/${ymd.slice(8, 10)}/${ymd.slice(2, 4)}` : null,
      rows: reading.rows || [],
      offsetting: {
        outcome: reading.offsetting_outcome,
        records: reading.offsetting_rows || [],
        total: reading.offsetting_total_records,
        reason: reading.offsetting_failure_reason,
      },
      saved: true,
    };
  }
  return {
    readAt: reading.readAt,
    by: null,
    outcome: reading.status === 'read' ? 'read' : 'failed',
    reason: reading.reason,
    asOf: reading.statement?.asOf || null,
    rows: reading.statement?.rows || [],
    offsetting: reading.offsetting
      ? {
        outcome: reading.offsetting.outcome,
        records: reading.offsetting.records || [],
        total: reading.offsetting.total_records,
        reason: reading.offsetting.failure_reason,
      }
      : { outcome: 'not_read', records: [], total: null },
    sync: reading.sync,
    saved: reading.sync === 'sent',
  };
}

const money = (text) => {
  const v = parsePkAmount(text);
  return v === null ? (text || '—') : formatPeso(v);
};

function readWhen(at) {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return '';
  const day = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  return `${day}, ${formatReadTime(d)}`;
}

const TH = 'px-3 py-2 text-left text-base font-semibold text-slate-700 whitespace-nowrap';
const TD = 'px-3 py-2 text-base text-slate-900 whitespace-nowrap';

function Lines({ rows }) {
  const docs = rows.filter((r) => r.kind === 'document');
  if (!docs.length) return <p className="text-base text-slate-700">No lines.</p>;
  return (
    <>
      {/* Phone width: one card per line. */}
      <ul className="sm:hidden space-y-2" data-testid="pk-read-lines-cards">
        {docs.map((r, i) => (
          <li key={i} className="rounded-lg border border-slate-300 bg-white p-3" data-testid="pk-read-line">
            <div className="flex items-baseline justify-between gap-3">
              <span className="text-base font-semibold text-slate-900 break-all">{r.document_no}</span>
              <span className="text-base font-bold tabular-nums whitespace-nowrap">{money(r.invoice_amount)}</span>
            </div>
            <p className="text-base text-slate-700 break-all">Assignment No. {r.assignment_no || '—'}</p>
            <p className="text-sm text-slate-600">Doc. Date {r.doc_date || '—'} · Due {r.due_date || '—'}</p>
          </li>
        ))}
      </ul>
      <div className="hidden sm:block overflow-x-auto rounded-lg border border-slate-300 bg-white">
        <table className="min-w-full divide-y divide-slate-200" data-testid="pk-read-lines-table">
          <thead className="bg-slate-50">
            <tr>
              <th className={TH}>Doc. Date</th>
              <th className={TH}>Document No.</th>
              <th className={TH}>Assignment No.</th>
              <th className={TH}>Due Date</th>
              <th className={`${TH} text-right`}>Invoice Amount</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {docs.map((r, i) => (
              <tr key={i}>
                <td className={TD}>{r.doc_date}</td>
                <td className={TD}>{r.document_no}</td>
                <td className={TD}>{r.assignment_no}</td>
                <td className={TD}>{r.due_date}</td>
                <td className={`${TD} text-right tabular-nums`}>{money(r.invoice_amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function Offsets({ offsetting }) {
  const { outcome, records, total, reason } = offsetting;
  if (outcome === 'not_read') return <p className="text-base text-slate-700">Not read with this reading.</p>;
  if (outcome === 'failed') {
    return <p className="text-base text-amber-900" data-testid="pk-read-offsets-failed">The Offsetting Summary could not be read{reason ? `: ${reason}` : '.'}</p>;
  }
  return (
    <>
      {outcome === 'first_page' && (
        <p className="mb-2 text-base text-amber-900" data-testid="pk-read-offsets-partial">
          Only the first page was read{total ? ` (${records.length} of ${total} records)` : ''}. The rest were not read.
        </p>
      )}
      {!records.length ? <p className="text-base text-slate-700">No records.</p> : (
        <ul className="space-y-2">
          {records.map((r, i) => (
            <li key={i} className="rounded-lg border border-slate-300 bg-white p-3" data-testid="pk-read-offset">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="text-base font-semibold text-slate-900 break-all">{r.adjustment_no}</span>
                <span className="text-base text-slate-800">{r.status}</span>
              </div>
              <p className="text-sm text-slate-600">
                Status Date {r.status_date || '—'} · Date Adjusted {r.date_adjusted || '—'}
              </p>
              {(r.clearing_document_no || r.ara_remarks) && (
                <p className="text-base text-slate-700 break-all">
                  {r.clearing_document_no ? `Clearing Document No. ${r.clearing_document_no}` : ''}
                  {r.clearing_document_no && r.ara_remarks ? ' · ' : ''}
                  {r.ara_remarks ? `ARA Remarks ${r.ara_remarks}` : ''}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export default function PartnerKonnectReadingView({ reading, onBack }) {
  const v = viewModel(reading);
  if (!v) return null;
  const docs = v.rows.filter((r) => r.kind === 'document').length;
  return (
    <div className="absolute inset-0 z-10 flex flex-col bg-slate-100" data-testid="pk-read-view">
      <div className="flex items-center gap-2 border-b border-slate-300 bg-white px-2 sm:px-4 py-2 shrink-0">
        <button
          onClick={onBack}
          className="inline-flex min-h-[48px] items-center gap-1 rounded-lg px-2 text-base font-semibold text-blue-700
                     hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          data-testid="pk-read-back"
        >
          <NavIcon name="chevronLeft" className="h-5 w-5" />
          PartnerKonnect
        </button>
      </div>
      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-5">
        <div>
          <h2 className="text-xl font-bold text-slate-900">What was read</h2>
          <p className="text-base text-slate-700" data-testid="pk-read-when">
            Read {readWhen(v.readAt)}{v.by ? ` by ${v.by}` : ''}
            {v.asOf ? ` · Statement of Account as of ${v.asOf}` : ''}
          </p>
          {v.sync === 'kept' && (
            <p className="text-base text-amber-900">Kept on this phone. It will be sent the next time this screen opens.</p>
          )}
          {v.sync === 'refused' && (
            <p className="text-base text-red-800">Leyble Hub's server did not accept this reading.</p>
          )}
        </div>

        {v.outcome === 'failed' ? (
          <div className="rounded-lg border border-amber-300 bg-amber-50 p-3" data-testid="pk-read-failed">
            <p className="text-base font-semibold text-amber-950">Couldn't read the statement</p>
            {v.reason && <p className="text-base text-amber-950">{v.reason}</p>}
          </div>
        ) : (
          <section>
            <h3 className="mb-2 text-lg font-semibold text-slate-900">Statement · {plural(docs, 'line')}</h3>
            <Lines rows={v.rows} />
          </section>
        )}

        <section>
          <h3 className="mb-2 text-lg font-semibold text-slate-900">Offsetting Summary</h3>
          <Offsets offsetting={v.offsetting} />
        </section>
      </div>
    </div>
  );
}
