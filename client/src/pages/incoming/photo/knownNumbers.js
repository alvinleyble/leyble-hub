// A number read one slip away from a number the app already knows — pure functions, no
// React.
//
// The tablet's reader sometimes misreads one digit of a Delivery No or a Load No, or
// drops or doubles one. Where the device already holds the number the paper most likely
// printed, the review uses it:
//
//   Delivery No   against the AR as this device last read it (the PartnerKonnect check,
//                 offline/partnerKonnectCheck.js). When the number read is not on the AR,
//                 and exactly one bill on the AR that has no SIV yet is one digit off it
//                 (one digit different, or one missing or extra), that bill is the likely
//                 number. It is put in without asking only when a second source agrees:
//                 the second reader read that bill's number, or the number read cannot be
//                 a Delivery No (not 9 digits). Otherwise it is asked, the AR's number
//                 offered first. Never a Delivery No already entered or held by another
//                 SIV here, and never when two bills are equally close.
//   Load No       against the Shipment Number of a load manifest photographed in this set
//                 and the Load Nos of the live truckloads (leading zeros ignored). Load
//                 Nos follow one another — trucks of one day are often one digit apart —
//                 so a Load No is put right only when the second reader read the known
//                 number, or the number read has a digit missing or extra against it.
//                 Otherwise it is left alone, with no mark.
//
// Nothing here is stored: it is worked out again on every look at the review
// (photoSession.js reviewState), from the paper as read. It applies only while the box
// still holds the value as read and the person has not picked a value there; once they
// type or tap, theirs stands. Confirm keeps the value it entered (photoSession.js).

import { paperNumberKey } from '../../../utils/sivTotals.js';
import { DELIVERY_NO_DIGITS } from './secondRead.js';
import { numberKeysOf } from '../truckloadTarget.js';

const digits = (v) => {
  const k = paperNumberKey(v);
  return k && /^\d+$/.test(k) ? k : null;
};

/**
 * How two numbers differ, when by one slip: 'digit' (one digit different), 'length' (one
 * digit missing or extra), else null — the same, or further apart.
 */
export function oneSlip(a, b) {
  if (!a || !b || a === b) return null;
  if (a.length === b.length) {
    let diff = 0;
    for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) diff += 1;
    return diff === 1 ? 'digit' : null;
  }
  if (Math.abs(a.length - b.length) !== 1) return null;
  const [long, short] = a.length > b.length ? [a, b] : [b, a];
  for (let i = 0; i < long.length; i += 1) {
    if (long.slice(0, i) + long.slice(i + 1) === short) return 'length';
  }
  return null;
}

/**
 * The AR as this device last read it → the Delivery Nos on it, and the bills on it that
 * have no SIV yet and could be one typed wrong (never only what an offset left of a
 * bill, nor a bill that may be one — the check's own rule).
 * @param {object|null} check  GET /partnerkonnect/check, as held
 * @returns {{ on: Set<string>, open: string[] }|null}  null when nothing is held
 */
export function arNumbers(check) {
  const bills = check?.bills;
  if (!bills || !check.statement) return null;
  const on = new Set();
  for (const group of ['differs', 'cant_compare', 'matches', 'not_entered']) {
    for (const b of bills[group] || []) {
      const k = digits(b.delivery_no);
      if (k) on.add(k);
    }
  }
  const open = (bills.not_entered || [])
    .filter((b) => !b.only_remainder && !b.maybe_remainder)
    .map((b) => digits(b.delivery_no)).filter(Boolean);
  return { on, open: [...new Set(open)] };
}

// The value in this box is still the one read, and nobody picked a value there.
const asRead = (paper, field) => !paper.entered && !paper.decided?.[field] && paper.read?.header
  && String(paper.form?.[field] ?? '') === String(paper.read.header[field] ?? '');

// What the second reader read for this field, when it differed from the tablet: the
// other value of the "check it on the paper" choice (secondRead.js).
const secondReadKeys = (paper, field) => new Set((paper.differ?.[field]?.choices || []).map(digits).filter(Boolean));

/**
 * The likely Delivery No of one SIV, or null.
 * @returns {{ value, read, settled: boolean, why: 'second'|'shape'|null }|null}
 */
export function likelyDeliveryNo(paper, { ar, taken = () => false }) {
  if (!ar || !asRead(paper, 'delivery_no')) return null;
  const read = digits(paper.form.delivery_no);
  if (!read || ar.on.has(read)) return null;
  const near = ar.open.filter((k) => oneSlip(read, k) && !taken(k));
  if (near.length !== 1) return null;
  const [value] = near;
  if (secondReadKeys(paper, 'delivery_no').has(value)) return { value, read, settled: true, why: 'second' };
  if (!DELIVERY_NO_DIGITS.test(read)) return { value, read, settled: true, why: 'shape' };
  return { value, read, settled: false, why: null };
}

/**
 * The likely Load No of one SIV, or null — only ever one put in without asking.
 * @param {Map<string,string>} known  number key → the number as the app holds it
 * @returns {{ value, held, read, why: 'second'|'length', source: 'manifest'|'truckload' }|null}
 *   value: the number put in; held: the same number as the app holds it
 */
export function likelyLoadNo(paper, { known }) {
  if (!known?.size || !asRead(paper, 'load_no')) return null;
  const read = digits(paper.form.load_no);
  if (!read || known.has(read)) return null;
  const near = [...known.keys()].filter((k) => oneSlip(read, k));
  if (near.length !== 1) return null;
  const [key] = near;
  const { value, source } = known.get(key);
  if (secondReadKeys(paper, 'load_no').has(key)) {
    // As the second reader read it, leading zeros and all.
    const second = paper.differ.load_no.choices.find((v) => digits(v) === key);
    return { value: String(second).trim(), held: value, read, why: 'second', source };
  }
  if (oneSlip(read, key) === 'length') return { value, held: value, read, why: 'length', source };
  return null;
}

/**
 * The Load Nos the app already holds: the Shipment Number of each load manifest read in
 * this set, and every number each live truckload answers to.
 * @returns {Map<string, {value: string, source: 'manifest'|'truckload'}>}
 */
export function knownLoadNos(session, truckloads = []) {
  const known = new Map();
  for (const p of session?.pages || []) {
    if (p.state !== 'read' || p.kind !== 'manifest') continue;
    const k = digits(p.placed?.shipment_no);
    if (k && !known.has(k)) known.set(k, { value: String(p.placed.shipment_no).trim(), source: 'manifest' });
  }
  for (const t of truckloads) {
    if (t?.status === 'voided') continue;
    for (const k of numberKeysOf(t)) {
      if (/^\d+$/.test(k) && !known.has(k)) known.set(k, { value: k, source: 'truckload' });
    }
  }
  return known;
}

/**
 * The SIV papers of a set with the likely numbers put in (a copy; the session is not
 * changed). A Delivery No or Load No put in without asking carries a note
 * (`paper.known[field]`, reviewMarks.js readerNotes); a Delivery No to ask about becomes
 * the box's "check it on the paper" choice, the AR's number first, with why.
 *
 * @param {object[]} papers
 * @param {object} ctx
 * @param {object|null} ctx.arCheck       the AR as this device last read it
 * @param {Map} ctx.knownLoads            knownLoadNos(…)
 * @param {(key)=>object|null} [ctx.findDuplicate]  an SIV already entered with that Delivery No
 */
export function withKnownNumbers(papers, { arCheck = null, knownLoads = new Map(), findDuplicate = null } = {}) {
  const ar = arNumbers(arCheck);
  // Delivery Nos another SIV here already holds, and the ones put in above it.
  const heldBy = new Map();
  for (const p of papers) {
    const k = p.kind === 'siv' ? digits(p.form?.delivery_no) : null;
    if (k) heldBy.set(k, [...(heldBy.get(k) || []), p.id]);
  }
  const taken = (k, self) => (heldBy.get(k) || []).some((id) => id !== self) || Boolean(findDuplicate?.(k));
  return papers.map((p) => {
    if (p.kind !== 'siv' || p.entered) return p;
    let out = p;
    const dn = likelyDeliveryNo(p, { ar, taken: (k) => taken(k, p.id) });
    if (dn?.settled) heldBy.set(dn.value, [...(heldBy.get(dn.value) || []), p.id]);
    if (dn?.settled) {
      const differ = { ...(p.differ || {}) };
      delete differ.delivery_no;
      out = {
        ...out, differ,
        form: { ...out.form, delivery_no: dn.value },
        known: { ...(out.known || {}), delivery_no: { value: dn.value, read: dn.read, why: dn.why } },
      };
    } else if (dn) {
      const was = p.differ?.delivery_no?.choices || [];
      const choices = [dn.value, ...[dn.read, ...was].filter((v) => digits(v) !== dn.value)]
        .filter((v, i, all) => all.findIndex((x) => digits(x) === digits(v)) === i);
      out = {
        ...out,
        differ: {
          ...(p.differ || {}),
          delivery_no: { choices, filled: p.form.delivery_no, why: `${dn.value} is on the AR with no SIV yet, one digit from ${dn.read} as read.` },
        },
      };
    }
    const ln = likelyLoadNo(out, { known: knownLoads });
    if (ln) {
      const differ = { ...(out.differ || {}) };
      delete differ.load_no;
      out = {
        ...out, differ,
        form: { ...out.form, load_no: ln.value },
        known: { ...(out.known || {}), load_no: { value: ln.value, held: ln.held, read: ln.read, why: ln.why, source: ln.source } },
      };
    }
    return out;
  });
}
