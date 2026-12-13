// Placing a read load manifest page into its fields, and telling an SIV page from a
// manifest page — pure functions, no React.
//
// The manifest's layout: "Shipment Number: 0000000", "Delivery Date 01.02.2026" (or
// "02/01/2026", month first — kept as "01.02.2026" either way, the same rule as the
// server's second reader),
// "Page 1 of 2", a product table (6-digit article, description, quantity) grouped by
// "Sub-Total" rows, "Total For Delivered Products", then an EMPTIES block and "Total For
// Empties". Only what the form keeps is placed: Shipment Number, Delivery Date, the
// product rows and the printed total. The Sub-Totals are read only to check the rows.

import {
  byY, fixDigits, fuzzy, lineTokens, median, orient, parseCount, readLines,
  readPageCounter, readTextOf, wordTokens,
} from './readText.js';
import { parsePkDate } from '../../../utils/partnerKonnect.js';

// A Delivery Date as printed: "13.12.2026" (day first) or "12/13/2026" (month first).
const PRINTED_DATE = /^(?:\d{2}\.\d{2}\.\d{4}|\d{1,2}\/\d{1,2}\/\d{4})$/;

/**
 * A manifest's Delivery Date as the app keeps it, "13.12.2026", or null. A slash date is
 * month first, like the SIV header and PartnerKonnect, and is turned into the dotted
 * form; one that is not a real date (month 13, 02/30) is nothing read. The server's
 * second reader keeps the same rule (lib/secondReader/index.js manifestDate) — keep the
 * two in step.
 */
export function manifestDate(printed) {
  const t = String(printed ?? '').replace(/\s/g, '');
  if (/^\d{2}\.\d{2}\.\d{4}$/.test(t)) return t;
  const iso = /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(t) ? parsePkDate(t) : null;
  return iso ? iso.split('-').reverse().join('.') : null;
}

/**
 * One read manifest page → its fields.
 * @returns {{ theta, shipment_no, delivery_date, page, products:[{article_no, description, cases}],
 *            seq:[{kind:'art'|'sub', cases}], subtotals, total_delivered, found }}
 */
export function placeManifestPage(doc) {
  const lines = readLines(doc);
  const rot = orient(lines);
  const toks = wordTokens(lines, rot);
  const L = lineTokens(lines, rot);
  const hmed = median(L.map((t) => t.h)) ?? 30;
  const tol = 0.75 * hmed;
  const text = readTextOf(lines);
  const out = {
    theta: Math.round(rot.theta * 10) / 10,
    shipment_no: null,
    delivery_date: null,
    page: readPageCounter(text),
    products: [],
    seq: [],
    subtotals: [],
    total_delivered: null,
    found: { products: false },
  };

  const m = /(?<!Lic\. )Number\s*[:;]?\s*([\dOolI]{7,10})\b/.exec(text);
  if (m) out.shipment_no = fixDigits(m[1]);
  if (!out.shipment_no) {
    for (const lb of L.filter((t) => /Shipm/i.test(t.text))) {
      const c = toks.filter((t) => Math.abs(t.y - lb.y) < 0.75 * hmed && t.x > lb.x && /^\d{7,10}$/.test(fixDigits(t.text)));
      if (c.length) { out.shipment_no = fixDigits(c.reduce((a, b) => (b.x < a.x ? b : a)).text); break; }
    }
  }

  const label = L.find((t) => /Delivery\s*Date/i.test(t.text));
  if (label) {
    const d = /(\d ?\d\s?\.\s?\d ?\d\s?\.\s?\d(?: ?\d){3})(?!\d)/.exec(label.text)
      || /(\d(?: ?\d)?\s?\/\s?\d(?: ?\d)?\s?\/\s?\d(?: ?\d){3})(?!\d)/.exec(label.text);
    if (d) out.delivery_date = manifestDate(d[1]);
    else {
      const c = toks.filter((t) => Math.abs(t.y - label.y) < tol && t.x > label.x && PRINTED_DATE.test(fixDigits(t.text)));
      if (c.length) out.delivery_date = manifestDate(fixDigits(c.reduce((a, b) => (b.x < a.x ? b : a)).text));
    }
  }

  const first = (pred) => [...L].sort(byY).find((t) => pred(t.text)) || null;
  const prodHdr = first((s) => fuzzy(s, 'product', 1));
  const totDel = first((s) => /Delivered/i.test(s));
  const emptHdr = first((s) => /^\s*EMPT\w*\s*$/i.test(s));
  const qhdr = toks.filter((t) => fuzzy(t.text, 'quantity', 2));

  const qcolNear = (y) => {
    const c = qhdr.filter((t) => t.y < y + tol);
    return c.length ? c.reduce((a, b) => (b.y > a.y ? b : a)).x : null;
  };
  const qtyOnRow = (rowY, qx) => {
    const c = toks.filter((t) => Math.abs(t.y - rowY) < tol && parseCount(t.text) !== null
      && (qx === null || Math.abs(t.x - qx) < 6 * hmed));
    if (!c.length) return null;
    const best = qx === null ? c[0] : c.reduce((a, b) => (Math.abs(b.x - qx) < Math.abs(a.x - qx) ? b : a));
    return parseCount(best.text);
  };
  const labelValue = (lb) => {
    const c = toks.filter((t) => Math.abs(t.y - lb.y) < tol && t.x > lb.x + lb.w / 2 && parseCount(t.text) !== null);
    return c.length ? parseCount(c.reduce((a, b) => (b.x < a.x ? b : a)).text) : null;
  };

  if (prodHdr) {
    out.found.products = true;
    const y0 = prodHdr.y;
    const y1 = totDel ? totDel.y : (emptHdr ? emptHdr.y : 1e9);
    const qx = qcolNear(y0 + tol);
    const desc = toks.filter((t) => fuzzy(t.text, 'description', 3) && Math.abs(t.y - y0) < 2 * hmed);
    const xlim = desc.length
      ? desc.reduce((a, b) => (b.x < a.x ? b : a)).x - desc[0].w / 2
      : prodHdr.x + 3 * prodHdr.w;
    const rows = [];
    for (const t of toks) {
      if (y0 + tol / 2 < t.y && t.y < y1 - tol / 2 && t.x < xlim && /^\d{6}$/.test(fixDigits(t.text))) {
        rows.push({ kind: 'art', y: t.y, x: t.x, w: t.w, article_no: fixDigits(t.text) });
      }
    }
    for (const t of L) {
      if (y0 < t.y && t.y < y1 && fuzzy(t.text, 'subtotal', 2)) rows.push({ kind: 'sub', y: t.y });
    }
    rows.sort((a, b) => a.y - b.y);
    for (const r of rows) {
      const cases = qtyOnRow(r.y, qx);
      out.seq.push({ kind: r.kind, cases });
      if (r.kind === 'art') {
        const right = qx !== null ? qx - 2 * hmed : Infinity;
        const words = toks.filter((w) => Math.abs(w.y - r.y) < tol && w.x > r.x + r.w / 2 && w.x < right
          && !/^[\d.,\s-]+$/.test(w.text))
          .sort((p, q) => p.x - q.x).map((w) => w.text);
        out.products.push({ article_no: r.article_no, description: words.length ? words.join(' ').slice(0, 80) : null, cases });
      } else {
        out.subtotals.push(cases);
      }
    }
    if (totDel) out.total_delivered = labelValue(totDel);
  }
  return out;
}

/**
 * Each block of product rows against its printed Sub-Total, and the rows against the
 * printed Total For Delivered Products. `{ ok, failed:[...], unverifiable }` in words the
 * review screen can show.
 */
export function manifestSubtotalCheck(seq) {
  let acc = 0;
  let bad = 0;
  let unread = false;
  for (const s of seq) {
    if (s.cases === null) unread = true;
    if (s.kind === 'art') acc += s.cases || 0;
    else {
      if (s.cases !== null && s.cases !== acc) bad += 1;
      acc = 0;
    }
  }
  return { bad, unread };
}

// ── Which paper is this? ─────────────────────────────────────────────────────

const SIV_MARKS = [/Delivery\s*N[o0]/i, /Ord\.?\s*N[o0]/i, /Payment\s*te/i, /TRANS\w*\s*SUM/i, /Delivery\s*Rece/i,
  /Cash\s*Disc/i, /Containers/i, /EMPTIES\s*DEL/i, /Sub\s*Total/i];
const MANIFEST_MARKS = [/Load\s*[MH]anif/i, /Shipment/i, /Forwarding/i, /Delivered\s*Prod/i, /Total\s*F\w*\s*Empties/i,
  /Delivery\s*Plant/i, /Vehicle/i, /Sub-Total/i, /ETRD/i];

/**
 * 'siv', 'manifest' or 'unknown' — from how many SIV-only and manifest-only phrases the
 * page carries. A side needs at least 2 and more than the other.
 */
export function pageKind(doc) {
  const text = readTextOf(doc?.lines || []);
  const s = SIV_MARKS.filter((p) => p.test(text)).length;
  const m = MANIFEST_MARKS.filter((p) => p.test(text)).length;
  if (Math.max(s, m) < 2 || s === m) return { kind: 'unknown', siv: s, manifest: m };
  return { kind: s > m ? 'siv' : 'manifest', siv: s, manifest: m };
}
