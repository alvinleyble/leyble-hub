// Returns suggested from the photo — pure functions, no React.
//
// After unloading, the store writes by pen in the SIV's RETURNS box what went back on the
// truck. The server's second reader reads that box (server/src/lib/secondReader, its
// reading's `returns`: one row per written line, as written). Here those rows become
// SUGGESTED Returns on the review card. Nothing is entered as a Return until a person taps
// "Use these returns" (takeSuggestedReturns); until then the suggestion is only shown.
//
//   a FULL row     a Full return of the item of this SIV it names — by article number,
//                  else by the written words against the SIV's own items (every word
//                  found in exactly one item's description) — BO unless the reason says
//                  cancelled
//   an EMPTIES row an Empties return of the remembered size its words name
//                  (supplier_empty_sizes, offline/emptySizes.js), at that size's deposit
//   neither found  shown as read, and the person picks which item or size it is; a row
//                  still unpicked is entered blank, so the form asks for it
//
// The check against the AR: when this device holds a bill on the AR for the paper's
// Delivery No (the PartnerKonnect check, as last read), what the AR asks is compared with
// "What the AR should ask" as the yardstick works it out WITH the suggested Returns in
// place (sivForm.js formAmount → utils/sivReturns.js). Every amount here comes from that
// one function; nothing is worked out a second way.
//
// Nothing read from the box (a blank box, or a reading from before the box was read) and
// the AR asking less than the paper: when exactly one remembered size, in a whole number
// of cases, makes the yardstick come out at what the AR asks, that is suggested too —
// marked as worked out from the AR, not read from the paper (`source: 'ar'`). When several
// fit, only the difference is said.
//
// A person's typed Returns always win: with any Return on the paper, nothing is suggested.
// What was used is kept on the paper (`returnsTaken: { source }`, and `suggested` on each
// row it added), so a later piece can tell Returns read from the paper from Returns worked
// out from the AR.

import { paperNumberKey, toCentavos } from '../../../utils/sivTotals.js';
import { sizeKey, sizeList } from '../../../offline/emptySizes.js';
import { emptyFullRow, emptyReturnedRow, filledLines, filledReturned, formAmount, withFullRows } from '../sivForm.js';
import { gapDiffers } from '../partnerkonnect/checkWords.js';

const cents = (v) => { try { return toCentavos(v); } catch { return undefined; } };
const blank = (v) => v === null || v === undefined || String(v).trim() === '';

/**
 * The RETURNS rows the second reader read, joined across the SIV's pages, or null when
 * none of its readings read the box (the reader off, or a reading kept before the box was
 * read): that is "not read", never "nothing went back".
 * @param {object[]|null} placed  the second reading of each page (secondRead.js secondFor)
 */
export function returnsReadFrom(placed) {
  const read = (placed || []).filter((p) => p && Array.isArray(p.returns));
  if (!read.length) return null;
  return read.flatMap((p) => p.returns).filter((r) => r && typeof r === 'object')
    .map((r) => ({
      article_no: blank(r.article_no) ? null : String(r.article_no),
      description: blank(r.description) ? null : String(r.description),
      full: Number.isInteger(r.full) && r.full > 0 ? r.full : null,
      empties: Number.isInteger(r.empties) && r.empties > 0 ? r.empties : null,
      reason: blank(r.reason) ? null : String(r.reason),
    }))
    .filter((r) => (r.full || r.empties) && (r.article_no || r.description));
}

/** Anything typed (or already used) under Returns: a Full row or an Empties row holding anything. */
export function hasReturns(rawForm) {
  const form = withFullRows(rawForm);
  return (form.full_rows || []).some((r) => r.line_key || !blank(r.cases)) || filledReturned(form).length > 0;
}

/**
 * The AR's bill for this Delivery No, as the device last read it, or null. Only a bill on
 * the AR with no SIV yet, and never what an offset left of one or a bill that may be one
 * (the PartnerKonnect check's own rule, server/src/lib/partnerKonnectCheck.js).
 * @returns {{ delivery_no: string, total: number }|null}  total in centavos
 */
export function arBillFor(arCheck, deliveryNo) {
  const key = paperNumberKey(deliveryNo);
  if (!key || !arCheck?.statement) return null;
  const bill = (arCheck.bills?.not_entered || [])
    .find((b) => paperNumberKey(b.delivery_no) === key && !b.only_remainder && !b.maybe_remainder);
  return bill && Number.isInteger(bill.total) ? { delivery_no: String(bill.delivery_no), total: bill.total } : null;
}

const words = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9.]+/g, ' ').trim().split(' ').filter(Boolean);
const squeeze = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9.]/g, '');

/** The item of this SIV a FULL row names: its line key, or null when not exactly one. */
export function itemFor(row, lines) {
  const k = paperNumberKey(row.article_no);
  if (k) {
    const byNo = lines.filter((l) => paperNumberKey(l.article_no) === k);
    if (byNo.length === 1) return byNo[0]._key;
  }
  const said = words(row.description);
  if (!said.length) return null;
  const hits = lines.filter((l) => {
    const desc = squeeze(l.description);
    return desc && said.every((w) => desc.includes(w));
  });
  return hits.length === 1 ? hits[0]._key : null;
}

/** The remembered size an EMPTIES row names, or null when not exactly one. */
export function sizeFor(row, sizes) {
  const said = squeeze(row.description).replace(/\./g, '');
  if (!said) return null;
  const exact = sizes.get(sizeKey(row.description));
  if (exact) return exact;
  const hits = sizeList(sizes).filter((s) => squeeze(s.name).replace(/\./g, '') === said);
  return hits.length === 1 ? hits[0] : null;
}

const cancelled = (reason) => /cancel/i.test(String(reason || ''));

/**
 * The read rows → suggested rows, in written order. A row with a count under FULL and one
 * under EMPTIES is both. `answers` holds what the person picked for a row it asked about
 * ({ [row id]: line key | size key }).
 *
 * @returns {Array<{ id, kind: 'full'|'empties', read, cases, line_key?, full_kind?,
 *                   size?, ask: null|'item'|'size' }>}
 */
export function suggestedRows(read, { form, sizes = new Map(), answers = {} } = {}) {
  const lines = filledLines(withFullRows(form));
  const out = [];
  (read || []).forEach((r, i) => {
    if (r.full) {
      const id = `${i}:full`;
      const picked = lines.some((l) => l._key === answers[id]) ? answers[id] : null;
      const lineKey = picked || itemFor(r, lines);
      out.push({
        id, kind: 'full', read: r, cases: r.full, line_key: lineKey || '',
        full_kind: cancelled(r.reason) ? 'cancelled' : 'bo', ask: lineKey ? null : 'item', picked: Boolean(picked),
      });
    }
    if (r.empties) {
      const id = `${i}:empties`;
      const picked = answers[id] ? sizes.get(answers[id]) || null : null;
      const size = picked || sizeFor(r, sizes);
      out.push({ id, kind: 'empties', read: r, cases: r.empties, size: size || null, ask: size ? null : 'size', picked: Boolean(picked) });
    }
  });
  return out;
}

const readAs = (r) => [r.article_no, r.description].filter(Boolean).join(' ');

/** The form with these suggested rows added under Returns, each marked where it came from. */
export function withSuggested(rawForm, rows, source) {
  const form = withFullRows(rawForm);
  const full = rows.filter((r) => r.kind === 'full').map((r) => emptyFullRow({
    line_key: r.line_key || '', cases: String(r.cases), kind: r.full_kind || 'bo',
    suggested: source, read_as: r.read ? readAs(r.read) : '',
  }));
  const empties = rows.filter((r) => r.kind === 'empties').map((r) => emptyReturnedRow({
    size_name: r.size?.name || '', deposit_per_case: r.size ? String(r.size.deposit_per_case ?? '') : '',
    cases: String(r.cases), suggested: source, read_as: r.read ? readAs(r.read) : '',
  }));
  return withFullRows({
    ...form,
    full_rows: [...(form.full_rows || []), ...full],
    returned_empties: [...(form.returned_empties || []), ...empties],
  });
}

const amountOf = (form, truckDay) => formAmount(form, truckDay || form.received_at).amount;

/**
 * The one way, if there is exactly one, of making what the AR asks from the paper with a
 * whole number of cases of one remembered size going back: [{ size, cases }] — each
 * checked by the yardstick itself.
 */
export function fitsFromSizes(form, arTotal, sizes, truckDay = null) {
  const bare = amountOf(form, truckDay);
  if (bare === null || bare === undefined) return [];
  const gap = bare - arTotal;
  if (gap <= 0) return [];
  const fits = [];
  for (const size of sizeList(sizes)) {
    const dep = cents(size.deposit_per_case);
    if (!dep || dep <= 0) continue;
    const n = Math.round(gap / dep);
    if (n < 1) continue;
    const trial = withSuggested(form, [{ kind: 'empties', size, cases: n }], 'ar');
    if (amountOf(trial, truckDay) === arTotal) fits.push({ size, cases: n });
  }
  return fits;
}

/**
 * What the review card suggests under Returns for one paper, or null for nothing to show.
 *
 * @param {object} paper   a review paper (truckloadRead.js sivReviewPaper)
 * @param {object} ctx
 * @param {Map}    ctx.sizes     the remembered sizes of empties
 * @param {object} [ctx.arCheck] the AR as this device last read it
 * @param {string} [ctx.truckDay]
 * @returns {null | {
 *   source: 'paper'|'ar'|null,  where the rows came from (null: only the AR's difference)
 *   rows: object[],             suggestedRows(…)
 *   ar: { delivery_no, total }|null,
 *   check: null | { state: 'matches'|'differs'|'ask'|'unknown', ar, would, gap },
 *                               gap = what the AR asks − what this works out (centavos)
 *   arGap: null | { gap, fits },  nothing read, the AR asking `gap` less than the paper;
 *                               `fits` the number of single sizes that make it (0, or 2+)
 * }}
 */
export function suggestReturns(paper, { sizes = new Map(), arCheck = null, truckDay = null } = {}) {
  if (!paper || paper.kind !== 'siv' || paper.entered || paper.returnsTaken) return null;
  const form = withFullRows(paper.form);
  if (hasReturns(form)) return null;
  const ar = arBillFor(arCheck, form.delivery_no);
  const read = paper.returnsRead || null;

  if (read && read.length) {
    const rows = suggestedRows(read, { form, sizes, answers: paper.returnsAnswers || {} });
    let check = null;
    if (ar) {
      if (rows.some((r) => r.ask)) check = { state: 'ask', ar: ar.total, would: null, gap: null };
      else {
        const would = amountOf(withSuggested(form, rows, 'paper'), truckDay);
        if (would === null || would === undefined) check = { state: 'unknown', ar: ar.total, would: null, gap: null };
        else check = { state: gapDiffers(ar.total - would) ? 'differs' : 'matches', ar: ar.total, would, gap: ar.total - would };
      }
    }
    return { source: 'paper', rows, ar, check, arGap: null };
  }

  // Nothing read from the box. Only with every reading in: a paper still waiting for its
  // second reading may yet have rows read.
  if (!ar || !['both', 'off'].includes(paper.second?.state || 'off')) return null;
  const bare = amountOf(form, truckDay);
  if (bare === null || bare === undefined || bare <= ar.total) return null;
  const fits = fitsFromSizes(form, ar.total, sizes, truckDay);
  if (fits.length === 1) {
    const [{ size, cases }] = fits;
    const rows = [{ id: 'ar:empties', kind: 'empties', read: null, cases, size, ask: null }];
    return {
      source: 'ar', rows, ar,
      check: { state: 'matches', ar: ar.total, would: ar.total, gap: 0 },
      arGap: { gap: bare - ar.total, fits: 1 },
    };
  }
  return { source: null, rows: [], ar, check: null, arGap: { gap: bare - ar.total, fits: fits.length } };
}

/** The person's pick for a row the suggestion asked about. */
export function answerSuggestedRow(paper, rowId, value) {
  return { ...paper, returnsAnswers: { ...(paper.returnsAnswers || {}), [rowId]: value } };
}

/**
 * The one tap: every suggested row goes under Returns, where each can be changed or
 * removed as if typed. A row still asked about goes in blank where it is unknown, so the
 * form asks for it. Never over Returns already there.
 */
export function takeSuggestedReturns(paper, suggestion) {
  if (!suggestion?.source || !suggestion.rows.length || hasReturns(paper.form)) return paper;
  return {
    ...paper,
    form: withSuggested(paper.form, suggestion.rows, suggestion.source),
    returnsTaken: { source: suggestion.source },
  };
}
