// Where each SIV of a photo set stands against the AR — pure functions, no React.
//
// The AR is the supplier's statement of what the store owes, as this device last read it
// (the PartnerKonnect check). Each delivery has a bill on it under its Delivery No. Worked
// out on every review from what the screen already holds — the paper's view and marks
// (photoSession.js reviewState), its second reading, and "What the AR should ask" as the
// yardstick works it out (sivForm.js formAmount) — never stored:
//
//   check       something is open on it (isClean is false): its marks, as always
//   differs     the AR holds its bill and the amounts differ, or what the AR should ask
//               cannot be worked out yet
//   matchesOnly the amounts are the same, but one of the readers is missing, an article
//               on it has no product yet, or its Returns were worked out from the AR —
//               a person looks at it
//   absent      the AR holds no bill for its Delivery No: "Not in AR yet", no fault
//   agrees      clean, read by both readers, every article with its product, and the
//               AR asks what it should ask with the paper's Returns as they stand, less
//               than 1.00 peso apart (SMALL_GAP, the check's own room for rounding)
//
// Returns worked out from the AR never make a paper agree: they were made to come out at
// what the AR asks, so the check would agree with itself. The AR's bill is found the one
// way returnsSuggest.js finds it (arBillFor).
//
// With no AR on the device at all, every standing is null: the screen is as before.

import { arBillFor, suggestReturns, takeSuggestedReturns } from './returnsSuggest.js';
import { filledLines, filledReturned, formAmount, withFullRows } from '../sivForm.js';
import { gapDiffers } from '../partnerkonnect/checkWords.js';

/** The order the cards go in: something to check, differs, not in AR yet, agrees. */
export const STANDING_RANK = { check: 0, differs: 1, matchesOnly: 1, absent: 2, agrees: 3 };

/** The AR is on this device at all. */
export const arOnDevice = (arCheck) => Boolean(arCheck?.statement);

/** An article on the paper with no product of ours yet. */
const productWaiting = (form) => filledLines(form).some((l) => String(l.article_no || '').trim() && !l.product_id);

/** A Return still on the paper that was worked out from the AR. */
const arReturnsOn = (form) => (form.full_rows || []).some((r) => r.suggested === 'ar')
  || filledReturned(form).some((r) => r.suggested === 'ar');

/**
 * Where one SIV stands against the AR, or null (no AR on the device; an SIV entered or
 * left out).
 *
 * @param {object} v        a paper's view (reviewState().view), with `clean` set
 * @param {object} ctx
 * @param {object} [ctx.arCheck]   the AR as this device last read it
 * @param {string} [ctx.truckDay]  the day its truck came
 * @returns {null | { kind, ar?: number, would?: number|null, gap?: number|null, why?: string }}
 *   centavos; gap = what the AR asks − what this works out
 */
export function arStanding(v, { arCheck = null, truckDay = null } = {}) {
  if (!arOnDevice(arCheck) || !v || v.leftOut || v.paper?.entered) return null;
  if (!v.clean) return { kind: 'check' };
  const form = withFullRows(v.paper.form);
  const bill = arBillFor(arCheck, form.delivery_no);
  if (!bill) return { kind: 'absent' };
  const would = formAmount(form, truckDay || form.received_at).amount;
  if (would === null || would === undefined) return { kind: 'differs', ar: bill.total, would: null, gap: null };
  const gap = bill.total - would;
  if (gapDiffers(gap)) return { kind: 'differs', ar: bill.total, would, gap };
  const why = arReturnsOn(form) ? 'ar-returns'
    // A page of a two-reading SIV the person went on without (secondFor's `one`)
    // stands on one reading too.
    : (v.paper.second?.state !== 'both' || v.paper.second?.one) ? 'second'
      : productWaiting(form) ? 'product' : null;
  return why ? { kind: 'matchesOnly', why, ar: bill.total, would, gap } : { kind: 'agrees', ar: bill.total, would, gap };
}

/** The view sorted for the screen: something to check, differs, not in AR yet, agrees. */
export function byStanding(views) {
  return views.map((v, i) => [v, i])
    .sort(([a, i], [b, j]) => ((STANDING_RANK[a.ar?.kind] ?? 0) - (STANDING_RANK[b.ar?.kind] ?? 0)) || i - j)
    .map(([v]) => v);
}

/**
 * The papers still to enter, split into the list and the "Match the AR" group, each held
 * where it was last put while a person works on them.
 *
 * Without `held` (the screen just opened, a reading came in, a Confirm entered papers):
 * the ones that agree go to the group and the rest are sorted by standing (byStanding).
 * With `held`: each paper stays in the place it was given then, whatever its standing is
 * now — a size chosen, Returns used, a value typed on its card never moves it out from
 * under the person's finger. A paper not held yet (put back after being left out of the
 * last sort) goes after the held ones of its group, in standing order.
 *
 * @param {object[]} views  the papers still to enter (each with `ar`)
 * @param {Map|null} held   paper id → { group: 'waiting'|'agreed', at }, as last returned
 * @returns {{ waiting: object[], agreed: object[], held: Map }}
 */
export function placeByStanding(views, held = null) {
  const place = new Map(held || []);
  const fresh = views.filter((v) => !place.has(v.paper.id));
  const freshAgreed = fresh.filter((v) => v.ar?.kind === 'agrees');
  const freshWaiting = byStanding(fresh.filter((v) => v.ar?.kind !== 'agrees'));
  let at = place.size ? Math.max(...[...place.values()].map((p) => p.at)) + 1 : 0;
  for (const v of freshWaiting) place.set(v.paper.id, { group: 'waiting', at: at++ });
  for (const v of freshAgreed) place.set(v.paper.id, { group: 'agreed', at: at++ });
  const inGroup = (g) => views.filter((v) => place.get(v.paper.id).group === g)
    .sort((a, b) => place.get(a.paper.id).at - place.get(b.paper.id).at);
  return { waiting: inGroup('waiting'), agreed: inGroup('agreed'), held: place };
}

/**
 * The Returns the app uses itself, without the tap: a paper still to enter whose
 * suggested Returns were READ FROM THE PAPER (never worked out from the AR), every row
 * placed, and with them "What the AR should ask" equal to what the AR asks — whether or
 * not the paper is clean (something else still open on it, such as a new article waiting
 * for Answer, does not hold them back).
 * @returns {object|null}  the suggestion to use, or null
 */
export function returnsToUse(v, { sizes = new Map(), arCheck = null, truckDay = null } = {}) {
  if (!arOnDevice(arCheck) || !v || v.leftOut || v.paper.entered || v.paper.kind !== 'siv') return null;
  const s = suggestReturns(v.paper, { sizes, arCheck, truckDay });
  if (!s || s.source !== 'paper' || !s.rows.length || s.rows.some((r) => r.ask)) return null;
  return s.check?.state === 'matches' ? s : null;
}

/** A paper with read Returns used by the app: kept as taken by the app, each row saying why. */
export function takeReturnsByApp(paper, suggestion) {
  const taken = takeSuggestedReturns(paper, suggestion);
  if (taken === paper) return paper;
  const form = withFullRows(taken.form);
  const before = new Set([...(withFullRows(paper.form).full_rows || []), ...(paper.form.returned_empties || [])].map((r) => r._key));
  const markNew = (r) => (before.has(r._key) ? r : { ...r, taken_by: 'app' });
  return {
    ...taken,
    form: { ...form, full_rows: form.full_rows.map(markNew), returned_empties: (form.returned_empties || []).map(markNew) },
    returnsTaken: { ...taken.returnsTaken, by: 'app' },
  };
}

/**
 * The session with read Returns used on every paper they make match the AR (returnsToUse).
 * Done once per paper: once Returns are taken (by the app or a person) nothing is
 * suggested on it again, so a person's removal or change stands.
 *
 * @param {object} session
 * @param {object} state  reviewState(session, …)
 * @returns {object} the same session when nothing was used
 */
export function takeMatchingReturns(session, state, { sizes = new Map(), arCheck = null } = {}) {
  const using = new Map();
  for (const v of state.toEnter || []) {
    const truckDay = state.dests?.get(state.destOf?.get(v.paper.id))?.day || null;
    const s = returnsToUse(v, { sizes, arCheck, truckDay });
    if (s) using.set(v.paper.id, s);
  }
  if (!using.size) return session;
  return {
    ...session,
    papers: session.papers.map((p) => (using.has(p.id) ? takeReturnsByApp(p, using.get(p.id)) : p)),
  };
}

/** How many of these papers went in agreeing with the AR (kept on each at Confirm). */
export const enteredMatchingAr = (papers) => (papers || []).filter((p) => p?.entered?.matched_ar).length;
