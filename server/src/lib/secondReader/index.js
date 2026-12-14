// The second reader: a photo of an SIV page or a load manifest page in, a reading out,
// in a fixed shape of our own. The tablet reads every page itself first; this is the
// second reading the app puts beside it (both always read; where they differ on an SIV
// the paper's own sums decide, and on a manifest the line is left unread —
// lib/manifestCheck.js).
//
// What the reader is told about the paper is in instructions.js, with the articles the
// store already knows (knownArticles.js). It copies what is printed; where a value is cut
// off or unclear and the rest of the page leaves only one value it can be, it gives that
// value and says so — the reading's `concluded` list, one entry per value with its
// reason, which the review screen shows beside it. A value the page does not settle is
// still nothing read.
//
// An SIV page's reading also carries `returns`: the rows written by hand in the RETURNS
// box, as written (returnsRows below). The app suggests Returns from them and a person
// accepts them (client photo/returnsSuggest.js); nothing is entered from them alone.
//
// Which reader does it is a server setting, and nothing outside its adapter file knows
// which company answered:
//
//   SECOND_READER        'claude' (the default) or 'off'. With no key for the chosen
//                        reader it is off. Adding another reader is one adapter file in
//                        this folder and a line in ADAPTERS below.
//   SECOND_READER_MONTHLY_LIMIT_USD   the spending guard, default 10 (spending.js)
//
// 'stand-in' (standIn.js) exists only outside production: it answers from a file of
// made-up readings, so tests and device runs never call a real reader.
//
// An adapter has one method, read({ bytes, mimeType, instruction, schema }) →
// { answer, usage: { input_tokens, output_tokens }, model }, and throws a ReaderError of
// one of our kinds when there is no answer. It may also export `prices` (US dollars per
// million input and output tokens) for the spending guard's default.
//
// Never logged anywhere: the photo, a reading, a key.

const { ReaderError } = require('./errors');
const { parsePkDate } = require('../partnerKonnect');
const { sivInstruction, manifestInstruction } = require('./instructions');

const ADAPTERS = {
  claude: () => require('./claude'),
  'stand-in': () => require('./standIn'),
};

/** Why there is no reading, each its own kind. The app words them. */
const NO_READING = {
  off: 'off',                 // the second reader is off on this server
  limit: 'limit',             // the monthly limit is reached
  keyRefused: 'key_refused',  // the reader refused the key
  unreachable: 'unreachable', // the reader could not be reached or took too long
  unusable: 'unusable',       // the answer could not be used
};

let override = null;
/** Tests only: put an adapter in (or null to go back to the setting). */
function __setAdapter(adapter) { override = adapter; }

/** The adapter the setting names, or null when the second reader is off. */
function currentAdapter(env = process.env) {
  if (override) return override;
  const name = String(env.SECOND_READER || 'claude').trim().toLowerCase();
  if (name === 'off' || !ADAPTERS[name]) return null;
  if (name === 'stand-in' && env.NODE_ENV === 'production') return null;
  const adapter = ADAPTERS[name]();
  return adapter.configured(env) ? adapter : null;
}

// ── What is asked for ────────────────────────────────────────────────────────

// A value as printed, or "" when it is not on the page or cannot be read. Never a
// nullable anyOf: the API allows at most 16 union-typed parameters across a request's
// schemas (structured outputs, "Schema complexity limits"), and SIV_SCHEMA has 27 of
// these fields — a nullable one refused every call with a 400 before the page was read.
// clean() below reads "" (and a null, should a reader send one) as nothing read.
const text = { type: 'string' };
const obj = (properties) => ({
  type: 'object', properties, required: Object.keys(properties), additionalProperties: false,
});

// A value the reader settled from the rest of the page rather than copied (instructions.js):
// which field, the row counting from 1 for an item or an EMPTIES row ("" otherwise), and
// one line of why. The field names are the schema's own; `enum` is a plain string type,
// not a union, so it costs nothing against the limits above.
const concludedOf = (fields) => ({
  type: 'array',
  items: obj({ field: { type: 'string', enum: Object.keys(fields) }, row: text, reason: text }),
});

// Each field a reader may say it concluded → where it sits in our reading. `row` says the
// field belongs to an item ('items') or an EMPTIES row ('rows'), so the entry's row
// number is checked against what was read.
const SIV_CONCLUDABLE = {
  delivery_no: { path: 'header.delivery_no' },
  order_no: { path: 'header.order_no' },
  load_no: { path: 'header.load_no' },
  date: { path: 'header.date' },
  payment_terms_days: { path: 'header.terms_days' },
  page_number: { path: 'header.page' },
  page_count: { path: 'header.page' },
  'items.article_no': { path: 'items.article_no', row: 'items' },
  'items.cases': { path: 'items.cases', row: 'items' },
  'items.unit_price': { path: 'items.unit_price', row: 'items' },
  'items.amount': { path: 'items.amount', row: 'items' },
  'items.cash_discount_per_case': { path: 'items.disc_case', row: 'items' },
  'items.cash_discount_amount': { path: 'items.disc_amount', row: 'items' },
  sub_total_cases: { path: 'sub_total_cases' },
  'empties.code': { path: 'empties.rows.code', row: 'rows' },
  'empties.del': { path: 'empties.rows.del', row: 'rows' },
  'empties.ret': { path: 'empties.rows.ret', row: 'rows' },
  'empties.net': { path: 'empties.rows.net', row: 'rows' },
  'empties.deposit': { path: 'empties.rows.deposit', row: 'rows' },
  'empties.amount': { path: 'empties.rows.amount', row: 'rows' },
  empties_total_count: { path: 'empties.total_count' },
  empties_total_amount: { path: 'empties.total_amount' },
  products: { path: 'summary.products' },
  discount: { path: 'summary.discount' },
  containers: { path: 'summary.containers' },
  total: { path: 'summary.total' },
};

// Every value as printed, as text; turned into numbers here, never by the reader.
const SIV_SCHEMA = obj({
  delivery_no: text,
  order_no: text,
  load_no: text,
  date: text,
  payment_terms_days: text,
  page_number: text,
  page_count: text,
  items: {
    type: 'array',
    items: obj({
      article_no: text,
      description: text,
      cases: text,
      unit_price: text,
      amount: text,
      cash_discount_per_case: text,
      cash_discount_amount: text,
    }),
  },
  sub_total_cases: text,
  empties: {
    type: 'array',
    items: obj({ code: text, del: text, ret: text, net: text, deposit: text, amount: text }),
  },
  empties_total_count: text,
  empties_total_amount: text,
  has_transaction_summary: { type: 'boolean' },
  products: text,
  discount: text,
  containers: text,
  total: text,
  concluded: concludedOf(SIV_CONCLUDABLE),
  // The RETURNS box, handwritten (instructions.js): one entry per written row, every
  // value as written. Plain strings only, like the rest: no union against the limits.
  returns: {
    type: 'array',
    items: obj({ article_no: text, description: text, full: text, empties: text, reason: text }),
  },
});

// The instruction with no known articles; the one sent carries the store's list
// (readPage, knownArticles.js).
const SIV_INSTRUCTION = sivInstruction([]);

// ── The answer → our reading ─────────────────────────────────────────────────

const clean = (v) => (v === null || v === undefined ? null : String(v).trim() || null);

/** "1,234.50", "-55.00", "(55.00)" → centavos; anything else → null. */
function money(v) {
  let t = clean(v);
  if (!t) return null;
  t = t.replace(/[₱P\s]/g, '');
  let neg = false;
  if (/^\(.*\)$/.test(t)) { neg = true; t = t.slice(1, -1); }
  if (t.startsWith('-')) { neg = true; t = t.slice(1); }
  if (t.endsWith('-')) { neg = true; t = t.slice(0, -1); }
  if (!/^(\d{1,3}(,\d{3})*|\d+)?\.\d{2}$/.test(t)) return null;
  const [whole, cents] = t.split('.');
  const value = Number((whole || '0').replace(/,/g, '')) * 100 + Number(cents);
  return neg ? -value : value;
}

/** A whole count as printed → number, or null. */
function count(v) {
  const t = clean(v)?.replace(/[<>\s]/g, '');
  return t && /^\d{1,6}$/.test(t) ? Number(t) : null;
}

/** A printed number (Delivery No, article): its digits, or null when it is not one. */
function digits(v) {
  const t = clean(v)?.replace(/\s/g, '');
  return t && /^\d+$/.test(t) ? t : null;
}

// The shapes the paper always prints (instructions.js): an article number is 6 digits
// and a Delivery No is 9. Anything else was misread — a digit dropped or doubled — and is
// nothing read, so the app never weighs it against the tablet's reading. (That an
// article starts with 1 is left to the reader and the app: the made-up papers the tests
// run on use other first digits on purpose.)
const ARTICLE_DIGITS = 6;
const DELIVERY_NO_DIGITS = 9;
const ofLength = (n) => (v) => {
  const t = digits(v);
  return t && t.length === n ? t : null;
};
/** An article number as printed: its 6 digits, or null. */
const articleNo = ofLength(ARTICLE_DIGITS);
/** A Delivery No as printed: its 9 digits, or null. */
const deliveryNo = ofLength(DELIVERY_NO_DIGITS);

const MAX_CONCLUDED = 40;
const MAX_RETURNS = 20;
const WRITTEN_MAX = 80;
const REASON_MAX = 160;

/**
 * The values the reader says it settled rather than copied → [{ field, path, index,
 * reason }]: `field` the schema's name, `path` where it sits in our reading, `index` the
 * item or row (from 0) or null. An entry is kept only when it names a field the page
 * has, a row that was read, a reason, and a value the reading holds — a conclusion that
 * gave nothing is not one. Nothing is ever added here: only what the reader said.
 */
function concludedList(raw, table, { valueAt, rowCount }) {
  const out = [];
  const seen = new Set();
  for (const c of (Array.isArray(raw) ? raw : [])) {
    if (!c || typeof c !== 'object' || out.length >= MAX_CONCLUDED) continue;
    const spec = Object.prototype.hasOwnProperty.call(table, c.field) ? table[c.field] : null;
    const reason = clean(c.reason)?.replace(/\s+/g, ' ').slice(0, REASON_MAX);
    if (!spec || !reason) continue;
    let index = null;
    if (spec.row) {
      const n = count(c.row);
      if (!n || n > rowCount(spec.row)) continue;
      index = n - 1;
    }
    const value = valueAt(spec.path, index);
    if (value === null || value === undefined) continue;
    const key = `${spec.path}:${index}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ field: c.field, path: spec.path, index, reason });
  }
  return out;
}

/** The value at a dotted path of a reading; a row path ('items.cases') takes an index. */
function readingValue(reading, path, index) {
  const parts = path.split('.');
  let v = reading;
  for (const part of parts) {
    if (v === null || v === undefined) return null;
    v = Array.isArray(v) ? v[index]?.[part] : v[part];
  }
  return v ?? null;
}

/** "12/03/2026" as printed, or null. */
function printedDate(v) {
  const t = clean(v)?.replace(/\s/g, '');
  return t && /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(t) ? t : null;
}

const abs = (cents) => (cents === null ? null : Math.abs(cents));

/** Words written by hand, one line, or null. */
const written = (v) => clean(v)?.replace(/\s+/g, ' ').slice(0, WRITTEN_MAX) ?? null;

/**
 * The handwritten RETURNS box as read → its rows, as written: `article_no` only when it
 * is one the paper can print (6 digits), the words under PRODUCT DESCRIPTION, the cases
 * under FULL and under EMPTIES, and the reason. A row with no count either side, or with
 * nothing to say what went back, is nothing read and is left out. Nothing is matched to
 * an item or a size here: the app does that, and a person accepts it.
 */
function returnsRows(raw) {
  const out = [];
  for (const r of (Array.isArray(raw) ? raw : [])) {
    if (!r || typeof r !== 'object' || out.length >= MAX_RETURNS) continue;
    const row = {
      article_no: articleNo(r.article_no),
      description: written(r.description),
      full: count(r.full),
      empties: count(r.empties),
      reason: written(r.reason),
    };
    if (!row.full && !row.empties) continue;
    if (!row.article_no && !row.description) continue;
    out.push(row);
  }
  return out;
}

/**
 * The reader's answer → our reading of one SIV page: the same shape the tablet's own
 * reader places a page into (sivRead.js placeSivPage), money in centavos, null where
 * nothing usable was read. Throws ReaderError('unusable') when the answer is not one.
 */
function toSivReading(answer) {
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) throw new ReaderError(NO_READING.unusable);
  const items = Array.isArray(answer.items) ? answer.items : [];
  const empties = Array.isArray(answer.empties) ? answer.empties : [];
  const n = count(answer.page_number);
  const of = count(answer.page_count);
  const reading = {
    kind: 'siv',
    header: {
      delivery_no: deliveryNo(answer.delivery_no),
      order_no: digits(answer.order_no),
      load_no: digits(answer.load_no),
      date: printedDate(answer.date),
      terms_days: count(answer.payment_terms_days),
      page: n && of ? { n, of } : null,
    },
    items: items.filter((it) => it && typeof it === 'object').map((it) => ({
      article_no: articleNo(it.article_no),
      description: clean(it.description)?.slice(0, 80) ?? null,
      cases: count(it.cases),
      unit_price: money(it.unit_price),
      amount: money(it.amount),
      disc_case: abs(money(it.cash_discount_per_case)),
      disc_amount: abs(money(it.cash_discount_amount)),
    })),
    sub_total_cases: count(answer.sub_total_cases),
    empties: {
      rows: empties.filter((e) => e && typeof e === 'object').map((e) => ({
        code: digits(e.code), del: count(e.del), ret: count(e.ret), net: count(e.net),
        deposit: money(e.deposit), amount: money(e.amount),
      })),
      total_count: count(answer.empties_total_count),
      total_amount: money(answer.empties_total_amount),
    },
    summary: {
      products: money(answer.products),
      discount: abs(money(answer.discount)),
      containers: money(answer.containers),
      total: money(answer.total),
    },
    // What was written in the RETURNS box. A reading kept before the box was read has no
    // `returns` at all: that is "not read", never "nothing went back".
    returns: returnsRows(answer.returns),
  };
  reading.found = {
    items: reading.items.length > 0,
    empties: reading.empties.rows.length > 0,
    summary: answer.has_transaction_summary === true
      || Object.values(reading.summary).some((v) => v !== null),
  };
  // What the reader settled from the rest of the page, with why (the review shows it).
  reading.concluded = concludedList(answer.concluded, SIV_CONCLUDABLE, {
    valueAt: (path, index) => readingValue(reading, path, index),
    rowCount: (row) => (row === 'items' ? reading.items.length : reading.empties.rows.length),
  });
  return reading;
}

// ── A load manifest page ─────────────────────────────────────────────────────

// The product table in printed order, each row an article or a Sub-Total, so the
// reading has the same shape as the tablet's (manifestRead.js placeManifestPage). The
// Delivery Date, printed "13.12.2026" or "12/13/2026" (month first), is kept as
// "13.12.2026" either way, the same rule as the tablet's (manifestDate below).
const MANIFEST_CONCLUDABLE = {
  shipment_no: { path: 'shipment_no' },
  delivery_date: { path: 'delivery_date' },
  page_number: { path: 'page' },
  page_count: { path: 'page' },
  'rows.article_no': { path: 'rows.article_no', row: 'rows' },
  'rows.cases': { path: 'rows.cases', row: 'rows' },
  total_delivered: { path: 'total_delivered' },
};

const MANIFEST_SCHEMA = obj({
  shipment_no: text,
  delivery_date: text,
  page_number: text,
  page_count: text,
  rows: {
    type: 'array',
    items: obj({
      kind: { type: 'string', enum: ['article', 'sub_total'] },
      article_no: text,
      description: text,
      cases: text,
    }),
  },
  total_delivered: text,
  concluded: concludedOf(MANIFEST_CONCLUDABLE),
});

const MANIFEST_INSTRUCTION = manifestInstruction([]);

/**
 * A manifest's Delivery Date as the app keeps it, "13.12.2026", or null. The page prints
 * it either that way (day first) or as "12/13/2026" (month first, like the SIV header and
 * PartnerKonnect); a slash date is turned into the dotted form, and one that is not a
 * real date (month 13, 02/30) is nothing read. The device's reader keeps the same rule
 * (manifestRead.js manifestDate) — keep the two in step.
 */
function manifestDate(v) {
  const t = clean(v)?.replace(/\s/g, '');
  if (!t) return null;
  if (/^\d{2}\.\d{2}\.\d{4}$/.test(t)) return t;
  const iso = /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(t) ? parsePkDate(t) : null;
  return iso ? iso.split('-').reverse().join('.') : null;
}

/**
 * The reader's answer → our reading of one manifest page: the shape the tablet's own
 * reader places a page into (manifestRead.js placeManifestPage) — the Shipment Number,
 * and per article its number and cases. Throws ReaderError('unusable') when the answer
 * is not one.
 */
function toManifestReading(answer) {
  if (!answer || typeof answer !== 'object' || Array.isArray(answer)) throw new ReaderError(NO_READING.unusable);
  const rows = (Array.isArray(answer.rows) ? answer.rows : []).filter((r) => r && typeof r === 'object');
  const n = count(answer.page_number);
  const of = count(answer.page_count);
  const reading = {
    kind: 'manifest',
    shipment_no: digits(answer.shipment_no),
    delivery_date: manifestDate(answer.delivery_date),
    page: n && of ? { n, of } : null,
    products: [],
    seq: [],
    subtotals: [],
    total_delivered: count(answer.total_delivered),
    found: { products: rows.length > 0 },
  };
  // Each printed row as read, in order: what a concluded row number points at.
  const printed = [];
  for (const r of rows) {
    const cases = count(r.cases);
    if (r.kind === 'sub_total') {
      reading.seq.push({ kind: 'sub', cases });
      reading.subtotals.push(cases);
      printed.push({ article_no: null, cases });
      continue;
    }
    reading.seq.push({ kind: 'art', cases });
    const product = {
      article_no: articleNo(r.article_no),
      description: clean(r.description)?.slice(0, 80) ?? null,
      cases,
    };
    reading.products.push(product);
    printed.push(product);
  }
  reading.concluded = concludedList(answer.concluded, MANIFEST_CONCLUDABLE, {
    valueAt: (path, index) => readingValue({ ...reading, rows: printed }, path, index),
    rowCount: () => printed.length,
  });
  return reading;
}

const PAGES = {
  siv: { instruction: sivInstruction, schema: SIV_SCHEMA, toReading: toSivReading },
  manifest: { instruction: manifestInstruction, schema: MANIFEST_SCHEMA, toReading: toManifestReading },
};

/**
 * Read one page of either paper. `knownArticles` (knownArticles.js) goes into the
 * instruction, so an unclear digit is settled by the description printed beside it; on
 * an SIV page so do `emptySizes` (knownArticles.js knownEmptySizes), so a size written in
 * the RETURNS box is recognised.
 * @returns {Promise<{ ok: true, reading, usage, model } | { ok: false, kind, usage?, model?, detail? }>}
 * `detail` says why there is no reading, in the reader's own words where it gave any
 * (errors.js); never the photo, a reading or a key.
 */
async function readPage(kind, { bytes, mimeType }, { adapter = currentAdapter(), knownArticles = [], emptySizes = [] } = {}) {
  const page = PAGES[kind];
  if (!adapter || !page) return { ok: false, kind: NO_READING.off };
  let out;
  try {
    out = await adapter.read({
      bytes, mimeType, instruction: page.instruction(knownArticles, emptySizes), schema: page.schema,
    });
  } catch (err) {
    const reader = err instanceof ReaderError;
    return {
      ok: false,
      kind: reader ? err.kind : NO_READING.unreachable,
      usage: err?.usage || null,
      model: err?.model || null,
      detail: reader ? err.detail || null : { message: 'The reader failed in an unexpected way.' },
    };
  }
  try {
    return { ok: true, reading: page.toReading(out.answer), usage: out.usage, model: out.model };
  } catch {
    return {
      ok: false, kind: NO_READING.unusable, usage: out.usage, model: out.model,
      detail: { message: 'The answer did not have the shape of a reading.' },
    };
  }
}

/** Read one SIV page. */
const readSivPage = (photo, opts) => readPage('siv', photo, opts);
/** Read one load manifest page. */
const readManifestPage = (photo, opts) => readPage('manifest', photo, opts);

module.exports = {
  NO_READING, SIV_SCHEMA, SIV_INSTRUCTION, MANIFEST_SCHEMA, MANIFEST_INSTRUCTION, currentAdapter,
  readPage, readSivPage, readManifestPage, toSivReading, toManifestReading, manifestDate, money, count, digits,
  articleNo, deliveryNo, sivInstruction, manifestInstruction, returnsRows, __setAdapter,
};
