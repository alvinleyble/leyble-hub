import React, { useState } from 'react';
import NavIcon from '../../../components/layout/NavIcon';
import { formatPeso } from '../../../utils/money';
import { plural } from '../truckloadStatus.js';
import { fmtDay } from '../TruckloadDialogs.jsx';

// Where an SIV stands against the AR (arStanding.js), on the review screen: one line on
// the card's closed face, in words and colour, never colour alone — and the SIVs that
// agree gathered under one heading, one short line each, each still opened with a tap.
// An SIV with something open to check says nothing here: its marks speak for it.

const peso = (c) => formatPeso(c / 100);

export const NOT_ON_AR_TEXT = 'Not in AR yet.';
export const MATCHES_AR_TEXT = 'Matches the AR';
export const NO_LONGER_MATCHES_TEXT = 'No longer matches the AR';

const MATCHES_ONLY = {
  second: 'without the second reading. Check it against the paper.',
  // The website, where the server's reading is the only one (photo/web/WebSetScreen.jsx).
  one: 'on one reading. Check it against the paper.',
  product: 'An article on it has no product of ours yet.',
  'ar-returns': 'only with Returns worked out from the AR. Check the Returns against the paper.',
};

/** The words and tone of a standing, or null when the card says nothing about the AR. */
export function standingWords(ar) {
  if (!ar || ar.kind === 'check') return null;
  if (ar.kind === 'agrees') return { tone: 'green', text: `${MATCHES_AR_TEXT} (${peso(ar.ar)}).` };
  if (ar.kind === 'absent') return { tone: 'slate', text: NOT_ON_AR_TEXT };
  if (ar.kind === 'matchesOnly') {
    const tail = MATCHES_ONLY[ar.why] || '';
    return {
      tone: 'amber',
      text: ar.why === 'product' ? `${MATCHES_AR_TEXT} (${peso(ar.ar)}). ${tail}` : `${MATCHES_AR_TEXT} (${peso(ar.ar)}) ${tail}`,
    };
  }
  if (ar.gap === null || ar.gap === undefined) {
    return { tone: 'amber', text: `The AR asks ${peso(ar.ar)}. What it should ask cannot be worked out yet.` };
  }
  const more = ar.gap > 0;
  return {
    tone: 'amber',
    text: `Differs from the AR by ${peso(Math.abs(ar.gap))}: the AR asks ${peso(ar.ar)}, ${more ? 'more' : 'less'} than this works out (${peso(ar.would)}).`,
    note: 'Confirm still enters it: the difference may be the AR’s.',
  };
}

const TONE = {
  green: 'border-green-300 bg-green-50 text-green-900',
  amber: 'border-amber-500 bg-amber-50 text-amber-950',
  slate: 'border-slate-300 bg-slate-50 text-slate-800',
};

/** One line on the card's closed face. */
export function ArStandingLine({ ar }) {
  const w = standingWords(ar);
  if (!w) return null;
  return (
    <div className={`p-3 rounded-lg border ${TONE[w.tone]}`} data-testid="review-ar-standing" data-standing={ar.kind}
         data-why={ar.why || ''}>
      <p className="flex items-start gap-2 text-base font-medium">
        <NavIcon name={w.tone === 'green' ? 'check' : (w.tone === 'amber' ? 'warning' : 'clock')} className="w-5 h-5 shrink-0 mt-0.5" />
        <span className="min-w-0 break-words">{w.text}</span>
      </p>
      {w.note && <p className="mt-1 pl-7 text-base">{w.note}</p>}
    </div>
  );
}

/**
 * The SIVs that agree with the AR, under one heading: how many, and that there is
 * nothing to check on them. Each is one short line — Delivery No, the truck's day, the
 * amount, "Matches the AR" — and opens to its card with a tap.
 *
 * @param {object[]} views       the agreeing papers' views
 * @param {Function} dayOf       (paper) → the day its truck came
 * @param {Function} renderCard  (view) → its review card
 */
export function AgreedGroup({ views, dayOf, renderCard }) {
  const [open, setOpen] = useState(() => new Set());
  if (!views.length) return null;
  // A card is held in the group while a person works on it (placeByStanding): one changed
  // so that it no longer matches says so on its own line, and is not counted as matching.
  const agreeing = views.filter((v) => v.ar?.kind === 'agrees').length;
  const changed = views.length - agreeing;
  const toggle = (id) => setOpen((s) => {
    const next = new Set(s);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  return (
    <section className="px-4 sm:px-6 pb-5 space-y-3" aria-labelledby="photofill-agreed-title" data-testid="photofill-agreed">
      <div>
        <h3 id="photofill-agreed-title" className="text-sm font-bold text-slate-600 uppercase tracking-widest">
          {`Match the AR · ${plural(agreeing, 'SIV')}`}
        </h3>
        <p className="text-base text-slate-800" data-testid="photofill-agreed-count">
          {changed === 0
            ? (agreeing === 1
              ? 'It matches the AR, read by both readers. Nothing to check on it.'
              : `All ${agreeing} match the AR, read by both readers. Nothing to check on them.`)
            : `${agreeing === 0 ? '' : `${agreeing === 1 ? 'One matches' : `${agreeing} match`} the AR, read by both readers. `}${changed === 1
              ? 'One was changed and no longer matches: its card says why.'
              : `${changed} were changed and no longer match: their cards say why.`}`}
        </p>
      </div>
      <ul className="space-y-2">
        {views.map((v) => {
          const id = v.paper.id;
          const isOpen = open.has(id);
          const no = String(v.paper.form.delivery_no || '').trim() || '—';
          return (
            <li key={id} className="rounded-xl border border-green-300 bg-white overflow-hidden" data-testid="photofill-agreed-row"
                data-delivery-no={no}>
              <button type="button" onClick={() => toggle(id)} aria-expanded={isOpen}
                      className="w-full min-h-[48px] px-4 py-2 flex items-center justify-between gap-3 text-left
                                 hover:bg-green-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-600"
                      data-testid="photofill-agreed-open">
                <span className="min-w-0 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                  <span className="text-base font-bold tabular-nums text-slate-900">SIV {no}</span>
                  <span className="text-sm text-slate-700">came {fmtDay(dayOf(v.paper))}</span>
                  {Number.isFinite(v.ar?.ar) && (
                    <span className="text-base font-semibold tabular-nums text-slate-900 whitespace-nowrap">{peso(v.ar.ar)}</span>
                  )}
                  {v.ar?.kind === 'agrees' ? (
                    <span className="inline-flex items-center gap-1 text-base font-semibold text-green-800 whitespace-nowrap">
                      <NavIcon name="check" className="w-5 h-5" /> {MATCHES_AR_TEXT}
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-base font-semibold text-amber-900 whitespace-nowrap"
                          data-testid="photofill-agreed-changed">
                      <NavIcon name="warning" className="w-5 h-5" /> {NO_LONGER_MATCHES_TEXT}
                    </span>
                  )}
                </span>
                <NavIcon name="chevronRight" className={`w-5 h-5 shrink-0 text-slate-600 transition-transform ${isOpen ? 'rotate-90' : ''}`} />
              </button>
              {isOpen && <div className="border-t border-green-200 p-2 bg-slate-50">{renderCard(v)}</div>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
