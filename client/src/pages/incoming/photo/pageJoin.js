// One SIV's pages photographed in two goes: page 1 in one set in "To enter", page 2 in
// another. The set being reviewed asks the server for the pages its SIVs lack
// (POST /incoming/photo-sets/:id/join-pages, server lib/photoSets.js joinPages); a page
// another set holds moves into this one by itself, nothing asked, and its paper says so
// once, in one short line where "Page 2 of 2 is not here" was. Pure functions; the
// tablet's half is offline/photoSets.js joinMissingPages, the website's
// web/webSets.js joinWebPages.

import { paperNumberKey } from '../../../utils/sivTotals.js';
import { missingPages } from './truckloadRead.js';

const REAL_DELIVERY_NO = /^\d{9}$/;
const real = (v) => REAL_DELIVERY_NO.test(String(v ?? '').replace(/\s/g, ''));

/**
 * What this set's SIVs lack: each SIV not entered with a page missing by its "Page n of
 * n", with its Delivery No as either reader read it (every real one, on any of its pages).
 * @returns {Array<{ paperId, delivery_nos: string[], missing: number[], of: number, key: string }>}
 */
export function missingPageWants(session) {
  const out = [];
  const pageById = new Map((session?.pages || []).map((p) => [p.id, p]));
  for (const paper of session?.papers || []) {
    if (paper.kind !== 'siv' || paper.entered) continue;
    const mp = missingPages(paper.pages || []);
    if (!mp.known || !mp.missing.length) continue;
    const nos = [paper.form?.delivery_no, paper.read?.header?.delivery_no];
    for (const id of paper.pageIds || []) {
      nos.push(pageById.get(id)?.placed?.header?.delivery_no, session.secondHeads?.[id]?.delivery_no);
    }
    const seen = new Set();
    const deliveryNos = [];
    for (const v of nos) {
      if (!real(v)) continue;
      const k = paperNumberKey(String(v).replace(/\s/g, ''));
      if (seen.has(k)) continue;
      seen.add(k);
      deliveryNos.push(String(v).replace(/\s/g, ''));
    }
    if (!deliveryNos.length) continue;
    out.push({
      paperId: paper.id, delivery_nos: deliveryNos, missing: mp.missing, of: mp.of,
      key: `${[...seen].sort().join('/')}:${mp.missing.join(',')}of${mp.of}`,
    });
  }
  return out;
}

/**
 * Of the wants just asked about, those still missing from the session as it is now —
 * per want, never for the whole ask: one SIV's page may have joined while another's is
 * still in a set not read yet or still arriving, and that one is asked about again.
 */
export function stillMissing(wants, session) {
  const now = new Set(missingPageWants(session).map((w) => w.key));
  return wants.filter((w) => now.has(w.key));
}

/** The wants as the server takes them. */
export const wantsBody = (wants) => wants.map((w) => ({ delivery_nos: w.delivery_nos, missing: w.missing, of: w.of }));

/** When a set's photos were taken, as "To enter" lists it ("12:31 PM"). */
export const takenTime = (at) => (at
  ? new Date(at).toLocaleTimeString('en-PH', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Manila' }) : '');

/**
 * Pages joined from another set into the session: each page added (one already here by
 * its photo is not added twice), and a note kept of it for its paper's line.
 * @param {Array<{ page: object, move: { photo_id, page, from: { taken_at } } }>} joined
 */
export function withJoinedPages(session, joined) {
  const have = new Set(session.pages.map((p) => p.photo_id).filter(Boolean));
  const fresh = joined.filter((j) => j.page && !have.has(j.move.photo_id));
  if (!fresh.length) return session;
  return {
    ...session,
    pages: [...session.pages, ...fresh.map((j) => j.page)],
    joined: [
      ...(session.joined || []),
      ...fresh.map((j) => ({ pageId: j.page.id, photoId: j.move.photo_id, n: j.move.page, from: j.move.from?.taken_at || null })),
    ],
  };
}

/** The line on a paper whose page came from another set: "Page 2 joined from the 12:31 PM photos." */
export function joinedWords(joined) {
  if (!joined?.length) return null;
  const byTime = new Map();
  for (const j of joined) {
    const t = takenTime(j.from);
    if (!byTime.has(t)) byTime.set(t, []);
    byTime.get(t).push(j.n);
  }
  return [...byTime].map(([t, ns]) => {
    const sorted = [...ns].filter(Boolean).sort((a, b) => a - b);
    const which = sorted.length === 1 ? `Page ${sorted[0]}` : sorted.length ? `Pages ${sorted.join(', ')}` : 'A page';
    return `${which} joined from the ${t ? `${t} ` : 'other '}photos.`;
  }).join(' ');
}
