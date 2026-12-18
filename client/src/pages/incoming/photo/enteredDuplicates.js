// Papers of a "To enter" set that are SIVs already entered, with nothing in doubt — pure
// functions, no React. Once a set has been read (read ahead while it waits,
// offline/readAhead.js, or on the screen that opened it), such a paper is taken out of the
// set without asking: no card, nothing to tap. The server checks each one again and takes
// it out (server lib/photoSets.js dropEntered, lib/enteredDuplicate.js).
//
// A paper goes only when ALL of this holds:
//   • the review's "Already entered" mark: a live SIV holds its Delivery No (findDuplicate)
//   • both readers read it (its second reading is in on every page: state 'both', not one
//     standing on the tablet's reading alone) and every page's Delivery No was read the
//     same by the tablet and the second reader — never one put right from what the app
//     knows, concluded by one reader, or taken because the other could not be real
//   • no other mark on it at all, nothing unread, and no value the two readers read
//     differently (not even one the paper's sums settled)
//   • every figure on the paper equal to the entered SIV's — the server compares those,
//     since only it holds the whole SIV
// Anything short of that and the paper stays in the review exactly as before.

import { paperNumberKey } from '../../../utils/sivTotals.js';
import { formToPayload } from '../sivForm.js';

const key = (v) => paperNumberKey(v == null ? null : String(v).replace(/\s/g, ''));

/** Every figure the paper prints, as the review would enter it, for the server to compare. */
export function paperFigures(form) {
  const p = formToPayload(form);
  return {
    delivery_no: p.delivery_no ?? null,
    order_no: p.order_no,
    load_no: p.load_no,
    invoice_date: p.invoice_date,
    payment_terms_days: p.payment_terms_days,
    printed_total: p.printed_total,
    containers_amount: p.containers_amount,
    items: p.items.map((l) => ({
      article_no: l.article_no, cases: l.cases, unit_price: l.unit_price, discount_per_case: l.discount_per_case,
    })),
    empties: p.empties.map((e) => ({
      code: e.code, delivered: e.delivered, returned: e.returned, deposit_per_case: e.deposit_per_case,
    })),
  };
}

/**
 * Did both readers read this paper's Delivery No the same, on every page?
 * @param {object} paper    a review paper
 * @param {object[]} pages  the session's pages (each with the tablet's `placed`)
 * @param {Map} records     page id → second-reading record (offline/secondReadings.js)
 */
export function readersAgreeOnDeliveryNo(paper, pages, records) {
  const want = key(paper.form?.delivery_no);
  if (!want || !paper.pageIds?.length) return false;
  return paper.pageIds.every((id) => {
    const page = pages.find((p) => p.id === id);
    const rec = records?.get(id);
    return Boolean(page) && rec?.state === 'done'
      && key(page.placed?.header?.delivery_no) === want
      && key(rec.reading?.header?.delivery_no) === want;
  });
}

const empty = (o) => !o || (Array.isArray(o) ? o.length === 0 : Object.keys(o).length === 0);

/**
 * The papers of a read set to take out as already entered, nothing in doubt.
 * @param {object} session  the read set (photoSession.js), every page read
 * @param {object} state    reviewState(session, …)
 * @param {object} ctx
 * @param {(key:string)=>object|null} ctx.findDuplicate  the live SIV holding a Delivery No
 * @param {Map} ctx.records  the second readings by page id
 * @returns {Array<{ paper, siv, photoIds: number[], figures }>}
 */
export function cleanDuplicates(session, state, { findDuplicate, records }) {
  if (!session || !state || state.stillReading || !findDuplicate || !records) return [];
  const pages = session.pages || [];
  const photoIdOf = (id) => pages.find((p) => p.id === id)?.photo_id || records.get(id)?.photo_id || null;
  const out = [];
  for (const v of state.view) {
    const p = v.paper;
    if (p.kind !== 'siv' || p.entered) continue;
    const siv = findDuplicate(paperNumberKey(p.form?.delivery_no));
    // On this device only, waiting to sync: the server cannot compare it yet.
    if (!siv || siv._unsynced || String(siv.id || '').startsWith('local-')) continue;
    if (p.second?.state !== 'both' || p.second.one) continue;
    if (p.known?.delivery_no) continue;
    // A page joined from another set (pageJoin.js) is a plain note, nothing in doubt.
    if (!v.marks.every((m) => m.type === 'duplicate' || m.type === 'joined')) continue;
    if (!empty(p.unread) || !empty(p.differ) || !empty(p.agreed) || !empty(p.impossible) || !empty(p.concluded)) continue;
    if (!readersAgreeOnDeliveryNo(p, pages, records)) continue;
    const photoIds = p.pageIds.map(photoIdOf);
    if (!photoIds.every(Boolean)) continue;
    let figures;
    try { figures = paperFigures(p.form); } catch { continue; }
    out.push({ paper: p, siv, photoIds: [...new Set(photoIds)], figures });
  }
  return out;
}

/** "2 SIVs already entered were removed." — the one quiet line, on the card and the review. */
export function enteredRemovedWords(n) {
  return n === 1 ? '1 SIV already entered was removed.' : `${n} SIVs already entered were removed.`;
}
