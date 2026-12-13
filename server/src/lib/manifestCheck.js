// The load manifest's papers check, silent (migration 063): a truckload's manifest pages
// read twice — on the device and by the second reader — and its one line, "All papers
// in" or the article and the cases short, worked out on every read and never stored.
//
//   the device's reading   paper_photos.device_reading, sent with the request for the
//                          second one (routes/paperPhotos.js)
//   the second reading     the last 'read' row of second_reader_calls for the photo
//
// Both are in the shape the device places a manifest page into (manifestRead.js
// placeManifestPage): a Shipment Number, a page counter, and per article its number and
// cases. Put together, per page:
//
//   both read an article with the same cases   → that line is read
//   they differ on it, or only one names it    → that line is unread
//   one reading only (the other reader off, at its limit, or not answered yet)
//                                              → that reading's lines
//
// A line unread says nothing: the comparison (truckloadCheck.js manifestLine) uses only
// the lines read. A manifest's pages and two manifests on one truck are added together;
// the same page kept twice (photographed in two sets) is counted once. Nothing here asks,
// blocks or changes a truckload.

const { manifestLine } = require('./truckloadCheck');
const { paperNumberKey } = require('./sivTotals');

const MAX_ROWS = 200;

const textOrNull = (v) => {
  if (v === null || v === undefined) return null;
  const t = String(v).trim();
  return t === '' ? null : t;
};
const digitsOrNull = (v) => {
  const t = textOrNull(v)?.replace(/\s/g, '');
  return t && /^\d{1,20}$/.test(t) ? t : null;
};
const casesOrNull = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n < 1_000_000 ? n : null;
};
const smallCount = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n < 100 ? n : null;
};

/**
 * Any reading of a manifest page (the device's as sent, or the second reader's as kept)
 * → the parts the check uses, or null when it is not one. Never throws.
 * @returns {null | { shipment_no, page: {n, of}|null, products: Array<{article_no, cases}> }}
 */
function cleanManifestReading(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.kind && raw.kind !== 'manifest') return null;
  const products = (Array.isArray(raw.products) ? raw.products : []).slice(0, MAX_ROWS)
    .filter((p) => p && typeof p === 'object')
    .map((p) => ({ article_no: digitsOrNull(p.article_no), cases: casesOrNull(p.cases) }));
  const n = smallCount(raw.page?.n);
  const of = smallCount(raw.page?.of);
  return { shipment_no: digitsOrNull(raw.shipment_no), page: n && of ? { n, of } : null, products };
}

/**
 * The device's reading as it is kept (paper_photos.device_reading): the same shape as the
 * second reader's, cut down to what a manifest reading holds. Null when it is not one.
 */
function deviceReadingToKeep(raw) {
  const r = cleanManifestReading(raw);
  if (!r) return null;
  return {
    kind: 'manifest',
    shipment_no: r.shipment_no,
    page: r.page,
    products: r.products,
  };
}

/** One reading → per article key { article_no, cases } (null cases: a row of it unread), and the unread rows. */
function byArticle(reading) {
  const out = new Map();
  let unread = 0;
  for (const p of reading.products) {
    const k = paperNumberKey(p.article_no);
    if (!k) { unread += 1; continue; }
    const prev = out.get(k);
    if (!prev) out.set(k, { article_no: p.article_no, cases: p.cases });
    else prev.cases = prev.cases === null || p.cases === null ? null : prev.cases + p.cases;
  }
  return { out, unread };
}

/**
 * The two readings of one manifest page → its read lines and how many it left unread.
 * Null when there is neither.
 * @returns {null | { shipment_no, page, lines: Array<{article_no, cases}>, unread: number }}
 */
function combineManifestReadings(deviceRaw, secondRaw) {
  const a = cleanManifestReading(deviceRaw);
  const b = cleanManifestReading(secondRaw);
  if (!a && !b) return null;
  const shipment_no = a?.shipment_no || b?.shipment_no || null;
  const page = a?.page || b?.page || null;
  if (!a || !b) {
    const { out, unread } = byArticle(a || b);
    const lines = [];
    let gaps = unread;
    for (const l of out.values()) {
      if (l.cases === null) gaps += 1; else lines.push(l);
    }
    return { shipment_no, page, lines, unread: gaps };
  }
  const x = byArticle(a);
  const y = byArticle(b);
  const lines = [];
  let unread = Math.max(x.unread, y.unread);
  for (const k of new Set([...x.out.keys(), ...y.out.keys()])) {
    const l1 = x.out.get(k);
    const l2 = y.out.get(k);
    if (l1 && l2 && l1.cases !== null && l1.cases === l2.cases) lines.push({ article_no: l1.article_no, cases: l1.cases });
    else unread += 1;
  }
  return { shipment_no, page, lines, unread };
}

/**
 * Every manifest page kept with one truckload → its read lines, added together.
 * @param {Array<{photo_id, device_reading, second_reading}>} pages
 * @returns {null | { lines: Array<{article_no, cases}>, unread: number, pages: number }}
 *          null when not one line was read
 */
function manifestLinesOf(pages) {
  const seen = new Set();
  const lines = [];
  let unread = 0;
  let counted = 0;
  for (const p of pages) {
    const page = combineManifestReadings(p.device_reading, p.second_reading);
    if (!page) continue;
    const ship = paperNumberKey(page.shipment_no);
    // The same page kept twice: its Shipment Number and page counter both read and alike.
    const twin = ship && page.page ? `${ship}:${page.page.n}/${page.page.of}` : null;
    if (twin && seen.has(twin)) continue;
    if (twin) seen.add(twin);
    counted += 1;
    lines.push(...page.lines);
    unread += page.unread;
  }
  if (!lines.length) return null;
  return { lines, unread, pages: counted };
}

/**
 * The manifest pages kept with these truckloads, both readings of each.
 * @returns {Promise<Map<number, Array<{photo_id, device_reading, second_reading}>>>}
 */
async function manifestPagesOf(q, truckloadIds) {
  const ids = [...new Set(truckloadIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  const out = new Map();
  if (!ids.length) return out;
  const { rows } = await q.query(
    `SELECT p.id, p.truckload_id, p.device_reading,
            (SELECT c.reading FROM second_reader_calls c
              WHERE c.photo_id = p.id AND c.outcome = 'read' AND c.reading IS NOT NULL
              ORDER BY c.id DESC LIMIT 1) AS second_reading
       FROM paper_photos p
      WHERE p.kind = 'manifest' AND p.truckload_id = ANY($1::int[])
      ORDER BY p.id`,
    [ids]);
  for (const r of rows) {
    const t = Number(r.truckload_id);
    if (!out.has(t)) out.set(t, []);
    out.get(t).push({ photo_id: r.id, device_reading: r.device_reading, second_reading: r.second_reading });
  }
  return out;
}

/**
 * One truckload's papers check, as the detail carries it: the read manifest lines (so a
 * device can work the line out again with its waiting SIVs) and the line itself. Null
 * when it has no manifest photo or not one line of it was read — then nothing shows.
 *
 * @param {object} q            a pool or client
 * @param {number} truckloadId
 * @param {Array}  sivs         its live SIVs with their items (getFullDeliveries)
 * @returns {Promise<null | { lines, unread, line }>}
 */
async function manifestCheckFor(q, truckloadId, sivs) {
  const pages = (await manifestPagesOf(q, [truckloadId])).get(Number(truckloadId)) || [];
  const read = manifestLinesOf(pages);
  if (!read) return null;
  const line = manifestLine({
    lines: read.lines,
    sivs: sivs.map((s) => ({ id: s.id, delivery_no: s.delivery_no, load_no: s.load_no,
      items: (s.items || []).map((it) => ({ article_no: it.article_no, cases: it.cases })) })),
  });
  if (!line) return null;
  return { lines: read.lines, unread: read.unread, line };
}

module.exports = {
  cleanManifestReading, deviceReadingToKeep, combineManifestReadings, manifestLinesOf, manifestPagesOf,
  manifestCheckFor,
};
