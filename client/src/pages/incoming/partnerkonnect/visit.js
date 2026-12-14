// One visit to PartnerKonnect: from opening the screen to closing it. Which readings of
// the statement are saved, and the line the screen shows for the latest one.
//
// The statement is read every time it shows; there is no Check button. A reading is
// saved the first time the statement shows in a visit, and again in that visit only if a
// document was added or removed, or changed in one of the nine columns PartnerKonnect
// bills by, or its checkbox was locked or unlocked (statementSignature). The Offsetting
// Summary is read once, after the first reading of the visit. A statement that cannot be
// read is saved once per reason, so the trial keeps why, without a row for every time
// the page redraws.

import { statementSignature } from '../../../utils/partnerKonnect.js';

export function createVisit() {
  return { signature: null, failure: null, offsettingRead: false };
}

/**
 * What to do with a fresh reading of the statement.
 * @returns {{ save: boolean, readOffsetting: boolean }}
 */
export function planReading(visit, statement) {
  if (statement?.ok) {
    const signature = statementSignature(statement.rows);
    if (visit.signature !== null && signature === visit.signature) return { save: false, readOffsetting: false };
    return { save: true, readOffsetting: !visit.offsettingRead };
  }
  const reason = statement?.reason || '';
  return { save: visit.failure !== reason, readOffsetting: false };
}

/** The visit after a reading was saved. */
export function afterReading(visit, statement, { offsettingRead = false } = {}) {
  if (statement?.ok) {
    return {
      ...visit,
      signature: statementSignature(statement.rows),
      failure: null,
      offsettingRead: visit.offsettingRead || offsettingRead,
    };
  }
  return { ...visit, failure: statement?.reason || '' };
}

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function formatReadTime(date) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
}

/** "14 lines · 1 offsetting record", and how much of the Offsetting Summary was read. */
export function offsettingWords(offsetting) {
  if (!offsetting || offsetting.outcome === 'not_read') return null;
  if (offsetting.outcome === 'failed') return 'Offsetting Summary not read';
  const n = offsetting.records?.length ?? offsetting.record_count ?? 0;
  if (offsetting.outcome === 'first_page' && offsetting.total_records) {
    return `${n} of ${plural(offsetting.total_records, 'offsetting record')}`;
  }
  return plural(n, 'offsetting record');
}

/** The line in the sign-in button's place: "Read 2:41 PM · 14 lines · 1 offsetting record". */
export function readingLine({ readAt, documentCount, offsetting }) {
  const parts = [`Read ${formatReadTime(readAt)}`, plural(documentCount, 'line')];
  const off = offsettingWords(offsetting);
  if (off) parts.push(off);
  return parts.join(' · ');
}
