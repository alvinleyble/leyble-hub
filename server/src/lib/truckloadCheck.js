// Are all of this truckload's papers in? — the load manifest against its SIVs.
//
// Client mirror: client/src/utils/truckloadCheck.js. KEEP THE TWO IN STEP — the server
// works a truckload's one line out from its kept manifest readings (manifestLine), and
// the device works it again with the SIVs still waiting to sync on it, so they must say
// the same thing. server/test/truckloads.test.js and manifest-check.test.js run both.
//
// The manifest is what was loaded; the SIVs are what is billed. For each article on
// the manifest its cases are compared with the cases summed over the truckload's live
// SIVs — the cases PRINTED on the SIV, before BO and Cancelled. A difference is
// information, never an error: a short delivery, a swap or something taken back all
// make the two disagree on a real day.

// Same comparison form as the paper numbers (sivTotals.js paperNumberKey).
function key(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim().toUpperCase();
  if (text === '') return null;
  return text.replace(/^0+/, '') || '0';
}

const wholeCases = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/**
 * @param {object} input
 * @param {{shipment_no?:string, lines:Array<{article_no, description?, cases}>}|null} input.manifest
 * @param {Array<{id?, delivery_no?, load_no?, items:Array<{article_no?, description?, cases?}>}>} input.sivs
 *        live SIVs only (voided ones are left out by the caller)
 * @returns {{hasManifest:boolean, hasSivs:boolean, rows:Array, extra:Array,
 *            unnumberedLines:number, loadNoDiffers:Array, allAgree:boolean}}
 */
function computeTruckloadCheck({ manifest = null, sivs = [] } = {}) {
  const onSivs = new Map(); // article key → { article_no, description, cases, delivery_nos }
  let unnumberedLines = 0;
  for (const siv of sivs) {
    for (const it of siv.items || []) {
      const k = key(it.article_no);
      if (!k) { unnumberedLines += 1; continue; }
      const entry = onSivs.get(k) || {
        article_no: String(it.article_no).trim(), description: it.description || null, cases: 0, delivery_nos: [],
      };
      entry.cases += wholeCases(it.cases);
      if (!entry.description && it.description) entry.description = it.description;
      const no = siv.delivery_no || null;
      if (no && !entry.delivery_nos.includes(no)) entry.delivery_nos.push(no);
      onSivs.set(k, entry);
    }
  }

  const rows = [];
  const onManifest = new Map();
  for (const line of manifest?.lines || []) {
    const k = key(line.article_no);
    if (!k) continue;
    const prev = onManifest.get(k);
    if (prev) { prev.manifest += wholeCases(line.cases); continue; }
    const row = {
      article_key: k,
      article_no: String(line.article_no).trim(),
      description: line.description || onSivs.get(k)?.description || null,
      manifest: wholeCases(line.cases),
      sivs: 0,
    };
    onManifest.set(k, row);
    rows.push(row);
  }
  for (const row of rows) {
    row.sivs = onSivs.get(row.article_key)?.cases || 0;
    row.difference = row.sivs - row.manifest;
    row.state = row.difference === 0 ? 'agree' : (row.difference < 0 ? 'short' : 'over');
  }

  const extra = [];
  for (const [k, entry] of onSivs) {
    if (!onManifest.has(k)) {
      extra.push({ article_key: k, article_no: entry.article_no, description: entry.description,
                   sivs: entry.cases, delivery_nos: entry.delivery_nos });
    }
  }

  // An SIV whose Load No is not the manifest's Shipment Number (leading zeros ignored).
  // A mark, never a block, and nothing is moved by itself.
  const shipmentKey = key(manifest?.shipment_no);
  const loadNoDiffers = shipmentKey
    ? sivs.filter((s) => key(s.load_no) && key(s.load_no) !== shipmentKey)
      .map((s) => ({ id: s.id ?? null, delivery_no: s.delivery_no || null, load_no: s.load_no }))
    : [];

  const hasManifest = Boolean(manifest);
  const hasSivs = sivs.length > 0;
  const allAgree = hasManifest && hasSivs && rows.every((r) => r.state === 'agree') && extra.length === 0
    && loadNoDiffers.length === 0;
  return { hasManifest, hasSivs, rows, extra, unnumberedLines, loadNoDiffers, allAgree };
}

const readCases = (v) => v !== null && v !== undefined && String(v).trim() !== '' && Number.isFinite(Number(v));

/**
 * The truckload's one line since the papers check came back silent (migration 063):
 * the manifest lines that were read (two manifests on one truck already added together,
 * an unread line left out) against its live SIVs, by the same comparison as above.
 *
 * Null when no manifest line was read — then the truckload shows no line at all. A line
 * left unread says nothing, and an article on an SIV that no read manifest line names
 * is not counted: a manifest read in part cannot say it was not on the truck.
 *
 * @param {object} input
 * @param {Array<{article_no, cases}>} input.lines  the read manifest lines
 * @param {Array} input.sivs                        live SIVs, as computeTruckloadCheck takes them
 * @returns {null | { all_in:boolean, short:Array<{article_no, cases}>, over:Array<{article_no, cases}> }}
 */
function manifestLine({ lines = [], sivs = [] } = {}) {
  const read = (lines || []).filter((l) => key(l?.article_no) && readCases(l.cases));
  if (!read.length) return null;
  const { rows } = computeTruckloadCheck({ manifest: { lines: read }, sivs });
  const short = rows.filter((r) => r.state === 'short').map((r) => ({ article_no: r.article_no, cases: -r.difference }));
  const over = rows.filter((r) => r.state === 'over').map((r) => ({ article_no: r.article_no, cases: r.difference }));
  return { all_in: short.length === 0 && over.length === 0, short, over };
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** One product row in plain words: "Manifest 40 · SIVs 30 · 10 short". */
function describeCheckRow(row) {
  const base = `Manifest ${row.manifest} · SIVs ${row.sivs}`;
  if (row.state === 'agree') return base;
  return `${base} · ${Math.abs(row.difference)} ${row.state === 'short' ? 'short' : 'over'}`;
}

/**
 * Everything the check found that does not agree, one plain sentence each. Empty when
 * the papers agree. Shown before confirming, and kept in the history when a truckload
 * is confirmed with them.
 */
function describeGaps(check) {
  const gaps = [];
  if (!check.hasManifest) gaps.push('No load manifest');
  if (!check.hasSivs) gaps.push('No SIVs');
  for (const row of check.rows) {
    if (row.state !== 'agree') gaps.push(`${row.article_no}: ${describeCheckRow(row)}`);
  }
  for (const e of check.extra) {
    gaps.push(`${e.article_no}: on an SIV, not on the manifest (${plural(e.sivs, 'case', 'cases')})`);
  }
  for (const s of check.loadNoDiffers) {
    gaps.push(`SIV ${s.delivery_no || '—'}: Load No ${s.load_no} differs from the Shipment Number`);
  }
  return gaps;
}

module.exports = { computeTruckloadCheck, manifestLine, describeCheckRow, describeGaps };
