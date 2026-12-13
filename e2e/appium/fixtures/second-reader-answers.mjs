// What the stand-in second reader answers for the synthetic papers of the photo-fill
// device test (server/src/lib/secondReader/standIn.js, SECOND_READER=stand-in, never in
// production). A local backend started with
//
//   SECOND_READER=stand-in SECOND_READER_STAND_IN_FILE=<file>
//
// answers each photo the app sends from <file>, keyed by the photo's SHA-256 — so the
// device test writes, for each JPEG it pushes, the answer a careful reader would give
// (every value as printed, as text), or one changed on purpose. No real reader is called.
// Every value is invented (client/test/fixtures/syntheticPapers.mjs).
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { peso, sivFigures } from '../../../client/test/fixtures/syntheticPapers.mjs';

const cents = (s) => {
  const neg = String(s).startsWith('-');
  const [a, b = '00'] = String(s).replace('-', '').split('.');
  return (neg ? -1 : 1) * (Number(a) * 100 + Number(b.padEnd(2, '0')));
};

export const sha256File = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

/**
 * The answer for each page of one SIV, as sivPages(spec) lays them out.
 * @param {object} spec    an SIV of the synthetic truck
 * @param {Function} [change]  (answers) → answers, to read something otherwise on purpose
 */
export function sivAnswers(spec, change = (a) => a) {
  const f = sivFigures(spec);
  const printed = {
    products: f.products, discount: f.discount, containers: f.containers, total: f.total,
    sub_total_cases: f.sub_total_cases, empties_count: f.empties_count, empties_amount: f.containers, ...(spec.printed || {}),
  };
  const nPages = spec.pages || 1;
  const split = nPages === 2 ? Math.ceil(f.items.length / 2) : f.items.length;
  const chunks = nPages === 2 ? [f.items.slice(0, split), f.items.slice(split)] : [f.items];
  const answers = chunks.map((items, pi) => {
    const last = pi === chunks.length - 1;
    return {
      delivery_no: spec.delivery_no, order_no: spec.order_no, load_no: spec.load_no, date: spec.date,
      payment_terms_days: String(spec.terms), page_number: String(pi + 1), page_count: String(chunks.length),
      items: items.map((it) => {
        const disc = cents(it.disc || '0');
        return {
          article_no: it.article, description: it.desc, cases: String(it.cases),
          unit_price: peso(cents(it.price)), amount: peso(it.amount),
          cash_discount_per_case: disc ? peso(-disc) : null, cash_discount_amount: disc ? peso(-it.disc_amount) : null,
        };
      }),
      sub_total_cases: last ? String(printed.sub_total_cases) : null,
      empties: last ? f.empties.map((e) => ({
        code: e.code, del: String(e.del), ret: String(e.ret), net: String(e.net), deposit: peso(cents(e.deposit)), amount: peso(e.amount),
      })) : [],
      empties_total_count: last && f.empties.length ? String(printed.empties_count) : null,
      empties_total_amount: last && f.empties.length ? peso(printed.empties_amount) : null,
      has_transaction_summary: last,
      products: last ? peso(printed.products) : null,
      discount: last ? peso(-printed.discount) : null,
      containers: last ? peso(printed.containers) : null,
      total: last ? peso(printed.total) : null,
    };
  });
  return change(answers);
}

/**
 * The answer for a one-page load manifest, as manifestPage(spec) lays it out: its product
 * rows in printed order, each group closed by its Sub-Total (server MANIFEST_SCHEMA).
 * @param {object} spec    a synthetic truck's manifest
 * @param {Function} [change]  (answer) → answer, to read something otherwise on purpose
 */
export function manifestAnswer(spec, change = (a) => a) {
  const rows = [];
  let total = 0;
  for (const group of spec.groups) {
    let sub = 0;
    for (const r of group) {
      rows.push({ kind: 'article', article_no: r.article, description: r.desc, cases: String(r.cases) });
      sub += r.cases;
    }
    rows.push({ kind: 'sub_total', article_no: null, description: null, cases: String(sub) });
    total += sub;
  }
  return change({
    shipment_no: spec.shipment_no, delivery_date: spec.date, page_number: '1', page_count: '1',
    rows, total_delivered: String(spec.printed?.total ?? total),
  });
}

/** Add answers to the stand-in's file: [[photo file, answer], …]. */
export function addStandInAnswers(standInFile, pairs) {
  let held = {};
  try { held = JSON.parse(readFileSync(standInFile, 'utf8')); } catch { held = {}; }
  for (const [file, answer] of pairs) held[sha256File(file)] = answer;
  writeFileSync(standInFile, JSON.stringify(held));
}
