// A truckload's photographed pages → its papers — pure functions, no React.
//
// Pages come in any order. Each read page is an SIV page or a load manifest page
// (pageKind in manifestRead.js). SIV pages are joined into one SIV by their Delivery No,
// manifest pages into one manifest by their Shipment Number (leading zeros ignored), in
// the order of their "Page n of n". A page photographed twice is counted once — the
// copy that read more values is kept — and the person is told.
//
// The joined SIV is handed to the form only through sivToFormState (sivForm.js), as the
// plain object its header describes. A load manifest page is recognised and set aside:
// never entered and never questioned, its photo kept with the truckload's photos.
// The printed sums the forms do not keep (each line's amount and discount amount, Sub
// Total cases, Products, Discount, the EMPTIES totals) ride beside the form as `printed`,
// so the review screen can check them and the person can correct them.

import { paperNumberKey } from '../../../utils/sivTotals.js';
import { centsText, figureText } from './readText.js';
import { sivDateToIso } from './sivRead.js';
import { fullRowsFromLines, sivToFormState, withFullRows, DEFAULT_SUPPLIER } from '../sivForm.js';
import { mergeJoined, secondFor } from './secondRead.js';

const valuesRead = (placed) => {
  // How much a page read: a crude count of filled values, to keep the better copy of a
  // page photographed twice.
  let n = 0;
  const walk = (o) => {
    if (o === null || o === undefined) return;
    if (Array.isArray(o)) { o.forEach(walk); return; }
    if (typeof o === 'object') { Object.values(o).forEach(walk); return; }
    if (o !== false && o !== '') n += 1;
  };
  walk(placed);
  return n;
};

const first = (vals) => vals.find((v) => v !== null && v !== undefined && v !== '') ?? null;

/**
 * Groups read pages into papers.
 *
 * @param {Array<{id, kind:'siv'|'manifest', placed}>} pages  read pages only, in the
 *        order they were photographed
 * @returns {{ sivs: Array<Group>, manifests: Array<Group>, repeats: Array<{pageId, keptId, kind, number, n}> }}
 *   Group: { key, kind, number, pageIds, pages: [{id, n, of}], placed: [...] } — `placed`
 *   in page order.
 */
export function groupPages(pages) {
  const groups = new Map();
  const repeats = [];
  for (const p of pages) {
    const number = p.kind === 'siv' ? p.placed.header?.delivery_no : p.placed.shipment_no;
    const numberKey = paperNumberKey(number);
    const key = `${p.kind}:${numberKey || `page-${p.id}`}`;
    let g = groups.get(key);
    if (!g) {
      g = { key, kind: p.kind, number: number || null, members: [] };
      groups.set(key, g);
    }
    const counter = p.kind === 'siv' ? p.placed.header?.page : p.placed.page;
    const n = counter?.n ?? null;
    // The same page twice: the same page number, or — with no page number read on
    // either — the same paper with nothing to tell the two apart.
    const twin = g.members.find((m) => m.n === n);
    if (twin) {
      const keepNew = valuesRead(p.placed) > valuesRead(twin.placed);
      const kept = keepNew ? { id: p.id, n, of: counter?.of ?? null, placed: p.placed } : twin;
      const dropped = keepNew ? twin.id : p.id;
      g.members[g.members.indexOf(twin)] = kept;
      repeats.push({ pageId: dropped, keptId: kept.id, kind: p.kind, number: number || null, n });
      continue;
    }
    g.members.push({ id: p.id, n, of: counter?.of ?? null, placed: p.placed });
  }
  const out = { sivs: [], manifests: [], repeats };
  for (const g of groups.values()) {
    const members = [...g.members].sort((a, b) => (a.n ?? 99) - (b.n ?? 99));
    const group = {
      key: g.key, kind: g.kind, number: g.number,
      pageIds: members.map((m) => m.id),
      pages: members.map((m) => ({ id: m.id, n: m.n, of: m.of })),
      placed: members.map((m) => m.placed),
    };
    (g.kind === 'siv' ? out.sivs : out.manifests).push(group);
  }
  return out;
}

/** Which pages of a paper are missing, by its "Page n of n". */
export function missingPages(pages) {
  const of = first(pages.map((p) => p.of));
  if (!of) return { known: false, of: null, missing: [] };
  const have = new Set(pages.map((p) => p.n).filter(Boolean));
  const missing = [];
  for (let i = 1; i <= of; i += 1) if (!have.has(i)) missing.push(i);
  return { known: true, of, missing };
}

/**
 * The joined pages of one SIV → { siv, printed, expected }:
 *   siv       the plain SIV object sivForm.js describes (BO and Cancelled never filled)
 *   printed   the printed sums the form does not keep, per line by index and per paper
 *   expected  which values the paper should have carried, so a blank one is marked
 */
export function joinSivPages(group) {
  const pl = group.placed;
  const header = {};
  for (const k of ['delivery_no', 'order_no', 'load_no', 'date', 'terms_days']) {
    header[k] = first(pl.map((p) => p.header?.[k]));
  }
  const items = pl.flatMap((p) => p.items || []);
  const rows = pl.flatMap((p) => p.empties?.rows || []);
  const summary = {};
  for (const k of ['products', 'discount', 'containers', 'total']) summary[k] = first(pl.map((p) => p.summary?.[k]));
  const found = {
    items: pl.some((p) => p.found?.items),
    empties: pl.some((p) => p.found?.empties),
    summary: pl.some((p) => p.found?.summary),
  };
  const siv = {
    supplier_name: DEFAULT_SUPPLIER,
    delivery_no: header.delivery_no,
    order_no: header.order_no,
    load_no: header.load_no,
    invoice_date: sivDateToIso(header.date),
    payment_terms_days: header.terms_days,
    // A figure cut off at the form's edge stays its marked printed text (paperFigures.js).
    printed_total: figureText(summary.total),
    containers_amount: figureText(summary.containers),
    lines: items.map((it) => ({
      article_no: it.article_no,
      description: it.description,
      cases: it.cases,
      unit_price: centsText(it.unit_price),
      discount_per_case: centsText(it.disc_case),
    })),
    // NET and the amount as printed: the review works them out (DEL − RET, NET × the
    // deposit) and shows these only where they differ. A deposit read off the paper is
    // remembered for its code (migration 066).
    empties: rows.map((r) => ({
      code: r.code, delivered: r.del, returned: r.ret, net: r.net,
      deposit_per_case: centsText(r.deposit), amount: figureText(r.amount),
      deposit_source: r.deposit !== null && r.deposit !== undefined ? 'paper' : '',
    })),
  };
  const printed = {
    lines: items.map((it) => ({ amount: figureText(it.amount), disc_amount: figureText(it.disc_amount) })),
    sub_total_cases: first(pl.map((p) => p.sub_total_cases)),
    products: figureText(summary.products),
    discount: figureText(summary.discount),
    empties_count: first(pl.map((p) => p.empties?.total_count)),
    empties_amount: figureText(first(pl.map((p) => p.empties?.total_amount))),
  };
  // What the paper should have had, for marking a blank. Header on every SIV; the
  // table's values where the table was found; the summary where it was found.
  const concluded = joinConcluded(pl, { siv, printed, header, summary });
  const expected = {
    header: ['delivery_no', 'load_no', 'invoice_date', 'order_no', 'payment_terms_days'],
    lines: items.map((it) => ['cases', 'unit_price', 'amount', ...(it.cash_row || it.disc_case !== null || it.disc_amount !== null ? ['discount_per_case', 'disc_amount'] : [])]),
    sub_total_cases: found.items && items.length > 0,
    empties: rows.map(() => ['delivered', 'net', 'deposit_per_case', 'amount']),
    empties_totals: found.empties,
    summary: found.summary,
  };
  return { siv, printed, expected, found, concluded };
}

// Where a reading's concluded path (server/src/lib/secondReader/index.js) lands in the
// joined SIV: [scope, field]. 'header.page' is not shown anywhere, so it is not here.
const CONCLUDED_AT = {
  'header.delivery_no': ['header', 'delivery_no'],
  'header.order_no': ['header', 'order_no'],
  'header.load_no': ['header', 'load_no'],
  'header.date': ['header', 'invoice_date'],
  'header.terms_days': ['header', 'payment_terms_days'],
  'summary.total': ['header', 'printed_total'],
  'summary.containers': ['header', 'containers_amount'],
  'summary.products': ['printed', 'products'],
  'summary.discount': ['printed', 'discount'],
  sub_total_cases: ['printed', 'sub_total_cases'],
  'empties.total_count': ['printed', 'empties_count'],
  'empties.total_amount': ['printed', 'empties_amount'],
  'items.article_no': ['line', 'article_no'],
  'items.cases': ['line', 'cases'],
  'items.unit_price': ['line', 'unit_price'],
  'items.disc_case': ['line', 'discount_per_case'],
  'items.amount': ['line', 'amount'],
  'items.disc_amount': ['line', 'disc_amount'],
  'empties.rows.code': ['empties', 'code'],
  'empties.rows.del': ['empties', 'delivered'],
  'empties.rows.ret': ['empties', 'returned'],
  'empties.rows.net': ['empties', 'net'],
  'empties.rows.deposit': ['empties', 'deposit_per_case'],
  'empties.rows.amount': ['empties', 'amount'],
};
const HEADER_SOURCE = {
  delivery_no: (p) => p.header?.delivery_no, order_no: (p) => p.header?.order_no, load_no: (p) => p.header?.load_no,
  invoice_date: (p) => p.header?.date, payment_terms_days: (p) => p.header?.terms_days,
  printed_total: (p) => p.summary?.total, containers_amount: (p) => p.summary?.containers,
  products: (p) => p.summary?.products, discount: (p) => p.summary?.discount, sub_total_cases: (p) => p.sub_total_cases,
  empties_count: (p) => p.empties?.total_count, empties_amount: (p) => p.empties?.total_amount,
};
const filled = (v) => v !== null && v !== undefined && v !== '';

/**
 * A reading's `concluded` (only the second reader's has one), per page → the joined
 * SIV's: { scope: 'header'|'printed'|'line'|'empties', field, index?, value, reason }, with
 * each item and EMPTIES row counted across the pages and `value` the joined value it
 * explains. A header or summary value comes from the first page that read it, so only
 * that page's conclusion about it is kept.
 */
function joinConcluded(pl, { siv, printed }) {
  const out = [];
  let itemsBefore = 0;
  let rowsBefore = 0;
  pl.forEach((p, pageIndex) => {
    for (const c of p.concluded || []) {
      const at = CONCLUDED_AT[c.path];
      const reason = typeof c.reason === 'string' ? c.reason.trim() : '';
      if (!at || !reason) continue;
      const [scope, field] = at;
      let value;
      let index;
      if (scope === 'header' || scope === 'printed') {
        const firstPage = pl.findIndex((q) => filled(HEADER_SOURCE[field](q)));
        if (firstPage !== pageIndex) continue;
        value = scope === 'header' ? siv[field] : printed[field];
      } else if (scope === 'line') {
        if (!Number.isInteger(c.index)) continue;
        index = itemsBefore + c.index;
        value = field === 'amount' || field === 'disc_amount' ? printed.lines[index]?.[field] : siv.lines[index]?.[field];
      } else {
        if (!Number.isInteger(c.index)) continue;
        index = rowsBefore + c.index;
        value = siv.empties[index]?.[field];
      }
      if (!filled(value)) continue;
      out.push({ scope, field, ...(index !== undefined ? { index } : {}), value, reason: reason.slice(0, 160) });
    }
    itemsBefore += (p.items || []).length;
    rowsBefore += (p.empties?.rows || []).length;
  });
  return out;
}

/** The joined pages of one load manifest → { manifest, printed, expected }. */
export function joinManifestPages(group) {
  const pl = group.placed;
  const manifest = {
    shipment_no: first(pl.map((p) => p.shipment_no)),
    delivery_date: first(pl.map((p) => p.delivery_date)),
    printed_total_cases: first(pl.map((p) => p.total_delivered)),
    lines: pl.flatMap((p) => p.products || []).map((r) => ({
      article_no: r.article_no, description: r.description, cases: r.cases,
    })),
  };
  return {
    manifest,
    expected: { products: pl.some((p) => p.found?.products), total: pl.some((p) => p.found?.products) },
  };
}

const blank = (v) => v === null || v === undefined || String(v).trim() === '';

/**
 * A joined SIV → the review screen's paper: the form state (through sivToFormState, the
 * one prefill point), the printed sums keyed by the form's own line keys, and the list of
 * values that should have been read and were not.
 */
export function sivReviewPaper(group, { id, second = null, isKnownArticle = null } = {}) {
  // With the second reader's reading in, the two are put together (secondRead.js);
  // without one the paper is the tablet's reading alone, exactly as before.
  let joined = joinSivPages(group);
  let differ = [];
  let concluded = [];
  let impossible = [];
  const pages = missingPages(group.pages || []);
  const allPages = pages.known && !pages.missing.length;
  if (second?.state === 'both') {
    const merged = mergeJoined(joined, joinSivPages({ ...group, placed: second.placed }),
      { allPages: !(pages.known && pages.missing.length), isKnownArticle });
    joined = merged;
    differ = merged.differ;
    concluded = merged.concluded;
    impossible = merged.impossible;
  }
  const { siv, printed, expected, found } = joined;
  // Every page is here by its "Page n of n" and none has an EMPTIES block: nothing was
  // charged for containers, so Containers is 0 (sivForm.js containersOf). With a page
  // missing nothing is concluded — the EMPTIES block may be on it.
  const noEmptiesBlock = allPages && found.items && !found.empties && !siv.empties.length;
  const form = sivToFormState(noEmptiesBlock ? { ...siv, no_empties_block: true } : siv);
  // sivToFormState gives a blank first line when the paper had none; keep the lists
  // aligned with what was read.
  const readLines = siv.lines.length;
  const linePrinted = {};
  const unread = [];
  for (const k of expected.header) if (blank(form[k])) unread.push(k);
  form.lines.slice(0, readLines).forEach((l, i) => {
    linePrinted[l._key] = { amount: printed.lines[i].amount ?? '', disc_amount: printed.lines[i].disc_amount ?? '' };
    for (const f of expected.lines[i]) {
      const v = f === 'amount' || f === 'disc_amount' ? linePrinted[l._key][f] : l[f];
      if (blank(v)) unread.push(`line:${l._key}:${f}`);
    }
  });
  form.empties.forEach((e, i) => {
    for (const f of expected.empties[i]) if (blank(e[f])) unread.push(`empties:${e._key}:${f}`);
  });
  const paper = {
    id: id || group.key,
    kind: 'siv',
    groupKey: group.key,
    pageIds: group.pageIds,
    pages: group.pages,
    form,
    printed: {
      lines: linePrinted,
      sub_total_cases: printed.sub_total_cases === null ? '' : String(printed.sub_total_cases),
      products: printed.products ?? '',
      discount: printed.discount ?? '',
      empties_count: printed.empties_count === null ? '' : String(printed.empties_count),
      empties_amount: printed.empties_amount ?? '',
    },
    unread,
    accepted: {},
    target: 'this',
    entered: null,
  };
  if (expected.sub_total_cases && blank(paper.printed.sub_total_cases)) unread.push('sub_total_cases');
  if (expected.empties_totals) {
    if (blank(paper.printed.empties_count)) unread.push('empties_count');
    if (blank(paper.printed.empties_amount)) unread.push('empties_amount');
  }
  if (expected.summary) {
    for (const k of ['products', 'discount']) if (blank(paper.printed[k])) unread.push(k);
    if (blank(form.containers_amount)) unread.push('containers_amount');
    if (blank(form.printed_total)) unread.push('printed_total');
  }
  paper.hasSummary = expected.summary;
  // Each value the two readers left in doubt, by the review screen's field id, with the
  // value or two values to tap, in the form's own text.
  paper.differ = {};
  for (const d of differ) {
    if (d.scope === 'header') {
      const choices = d.choices.map((v) => sivToFormState({ [d.field]: v })[d.field]);
      paper.differ[d.field] = { choices, filled: form[d.field] };
    } else if (form.lines[d.index]) {
      const choices = d.choices.map((v) => sivToFormState({ lines: [{ [d.field]: v }] }).lines[0][d.field]);
      paper.differ[`line:${form.lines[d.index]._key}:${d.field}`] = { choices, filled: form.lines[d.index][d.field] };
    }
  }
  // What the second reader settled from the rest of the page rather than copied, by the
  // review screen's field id, with its reason (shown beside the value, never a mark).
  paper.concluded = {};
  for (const c of concluded) {
    const fieldId = c.scope === 'line' ? (form.lines[c.index] ? `line:${form.lines[c.index]._key}:${c.field}` : null)
      : c.scope === 'empties' ? (form.empties[c.index] ? `empties:${form.empties[c.index]._key}:${c.field}` : null)
        : c.field;
    if (fieldId) paper.concluded[fieldId] = { value: String(c.value), reason: c.reason };
  }
  // A value one reader read that the paper cannot print, settled to the other's.
  paper.impossible = impossible.map((x) => ({
    fieldId: x.scope === 'line' ? (form.lines[x.index] ? `line:${form.lines[x.index]._key}:${x.field}` : null) : x.field,
    value: x.value, other: x.other,
  })).filter((x) => x.fieldId);
  paper.second = { state: second?.state || 'off', why: second?.why || null };
  // The values as read, so a rebuild when the second reading arrives keeps what the
  // person has typed since (carryEdits).
  paper.read = {
    header: Object.fromEntries(READ_HEADER.map((f) => [f, form[f]])),
    lines: form.lines.slice(0, readLines).map((l) => Object.fromEntries(READ_LINE.map((f) => [f, l[f]]))),
  };
  return paper;
}

const READ_HEADER = ['delivery_no', 'order_no', 'load_no', 'invoice_date', 'payment_terms_days', 'printed_total', 'containers_amount'];
const READ_LINE = ['article_no', 'description', 'cases', 'unit_price', 'discount_per_case'];

/**
 * The same pages, rebuilt because their second reading came in: every value the person
 * changed from what was read stays as they typed it (and is no longer in doubt), and
 * what they accepted stays accepted.
 */
function carryEdits(before, fresh) {
  if (!before.read) return;
  for (const f of READ_HEADER) {
    if (before.form[f] !== before.read.header[f]) { fresh.form[f] = before.form[f]; delete fresh.differ[f]; }
  }
  for (const f of ['received_at', 'notes']) fresh.form[f] = before.form[f];
  const was = before.form.lines;
  if (before.read.lines.length === fresh.read.lines.length && was.length >= before.read.lines.length) {
    before.read.lines.forEach((r, i) => {
      const line = fresh.form.lines[i];
      for (const f of READ_LINE) {
        if (was[i][f] !== r[f]) { line[f] = was[i][f]; delete fresh.differ[`line:${line._key}:${f}`]; }
      }
    });
  }
  fresh.accepted = { ...(before.accepted || {}) };
}

/**
 * All read pages → review papers, keeping what the person already did to a paper whose
 * pages have not changed. A paper that gained a page is rebuilt from its pages and the
 * person's Returns and product answers are carried over by article number.
 *
 * Only SIVs become papers. Load manifest pages come back as `setAside` — one entry per
 * manifest (Shipment Number), with its pages — so the screen can say so in one line and
 * keep the photo; nothing of a manifest is entered.
 *
 * A paper is also rebuilt when its second reading arrives (or its state changes), the
 * same way as one that gained a page. An entered paper is never rebuilt.
 *
 * @param {Array} pages        session pages (only state 'read' ones are used)
 * @param {Array} [previous]   the review papers held before
 * @param {object} [seconds]   { records: Map page id → record (offline/secondReadings.js),
 *                               serverOff: the server last said its second reader is off,
 *                               known: the remembered article matches (offline/articleMatches.js),
 *                               so of two real-looking article numbers a known one fills the box }.
 *                             Left out, a paper already built is kept as it is and a new
 *                             one stands on the tablet's reading alone until they are given.
 */
export function buildReviewPapers(pages, previous = [], seconds = null) {
  const read = pages.filter((p) => p.state === 'read' && p.placed && (p.kind === 'siv' || p.kind === 'manifest'));
  const { sivs, manifests, repeats } = groupPages(read);
  const prevSivs = previous.filter((p) => p.kind === 'siv');
  const prevByGroup = new Map(prevSivs.map((p) => [p.groupKey, p]));
  const prevByPages = new Map(prevSivs.map((p) => [p.pageIds.join('|'), p]));
  const papers = [];
  const known = seconds?.known instanceof Map && seconds.known.size ? seconds.known : null;
  const isKnownArticle = known ? (v) => known.has(paperNumberKey(v)) : null;
  for (const g of sivs) {
    const second = seconds ? secondFor(g, seconds.records, { serverOff: seconds.serverOff }) : null;
    // The known articles count once they are in: a paper built before is rebuilt with them.
    const sig = second ? `${second.state}:${g.pageIds.map((id) => seconds.records.get(id)?.at || '-').join(',')}${known ? ':k' : ''}` : 'off';
    const same = prevByPages.get(g.pageIds.join('|'));
    if (same && (same.entered || !seconds || (same.secondSig || 'off') === sig)) { papers.push(same); continue; }
    const fresh = sivReviewPaper(g, { second, isKnownArticle });
    fresh.secondSig = sig;
    const before = same || prevByGroup.get(g.key);
    if (before) { carryOver(before, fresh); fresh.target = before.target; fresh.accepted = {}; }
    if (same) carryEdits(same, fresh);
    papers.push(fresh);
  }
  const setAside = manifests.map((g) => ({
    key: g.key, number: g.number, pageIds: g.pageIds, pages: g.pages,
  }));
  return { papers, setAside, repeats };
}

function carryOver(before, fresh) {
  const old = withFullRows(before.form);
  const byArticle = new Map();
  for (const l of old.lines) {
    const k = paperNumberKey(l.article_no);
    if (k && !byArticle.has(k)) byArticle.set(k, l);
  }
  const newKeyFor = new Map();
  fresh.form.lines = fresh.form.lines.map((l) => {
    const was = byArticle.get(paperNumberKey(l.article_no));
    if (!was) return l;
    newKeyFor.set(was._key, l._key);
    return {
      ...l,
      bo_cases: was.bo_cases, cancelled_cases: was.cancelled_cases, cancel_reason: was.cancel_reason,
      return_deposit_per_case: was.return_deposit_per_case,
      ...(was.product_id ? { product_id: was.product_id, match_source: was.match_source, _matchKey: was._matchKey } : {}),
    };
  });
  // Full rows follow their item to its new line; empties back are kept as typed.
  fresh.form.full_rows = (old.full_rows || [])
    .filter((r) => !r.line_key || newKeyFor.has(r.line_key))
    .map((r) => ({ ...r, line_key: r.line_key ? newKeyFor.get(r.line_key) : '' }));
  if (!fresh.form.full_rows.length) fresh.form.full_rows = fullRowsFromLines(fresh.form.lines);
  fresh.form.returned_empties = old.returned_empties || [];
  fresh.form = withFullRows(fresh.form);
}
