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

import { paperNumberKey, toCentavos } from '../../../utils/sivTotals.js';
import { isCutOff } from '../../../utils/paperFigures.js';
import { centsText, figureText } from './readText.js';
import { sivDateToIso } from './sivRead.js';
import { fullRowsFromLines, sivToFormState, withFullRows, DEFAULT_SUPPLIER } from '../sivForm.js';
import { DELIVERY_NO_DIGITS, mergeJoined, secondFor } from './secondRead.js';
import { returnsReadFrom } from './returnsSuggest.js';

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

const realDeliveryNo = (v) => DELIVERY_NO_DIGITS.test(String(v ?? '').replace(/\s/g, ''));
const pageCounter = (c) => (c && Number.isInteger(c.n) ? { n: c.n, of: Number.isInteger(c.of) ? c.of : null } : null);

/**
 * What the second reader read at the top of each SIV page — its Delivery No and its
 * "Page n of n" — by page id: the part of a second reading that joins pages into SIVs.
 * Kept on the session (photoSession.js rebuild), so a rebuild with no second readings
 * at hand joins the pages the same way.
 *
 * @param {Map<string, object>} records  page id → second-reading record (offline/secondReadings.js)
 * @param {object} [before]  the heads held before, kept for a page whose record is gone
 * @returns {object} page id → { delivery_no, page: {n, of}|null }
 */
export function secondHeads(records, before = {}) {
  const out = { ...(before || {}) };
  if (!records) return out;
  for (const [id, r] of records) {
    if (r?.state !== 'done' || r.page_kind === 'manifest' || !r.reading?.header) continue;
    const h = r.reading.header;
    out[id] = { delivery_no: h.delivery_no || null, page: pageCounter(h.page) };
  }
  return out;
}

/**
 * Groups read pages into papers.
 *
 * An SIV page joins the SIV of its Delivery No. Which Delivery No that is uses both
 * readers (`heads`, the second reader's): the tablet's, unless the second reader read a
 * real one (9 digits) and the tablet's is missing, cannot be real, or differs from it —
 * then the second reader's, when the page fits that SIV: its page number is not already
 * there and its "of" agrees. A page with a different real number moves only to an SIV
 * another page already names (the tablet may be right and the second reader wrong: then
 * the page stays where it was, and its value is asked about on the card). A page that
 * does not fit stays apart, and its group says why (`apart`). The page counter is the
 * tablet's, else the second reader's. With no `heads` the pages join by the tablet's
 * reading alone, as before.
 *
 * @param {Array<{id, kind:'siv'|'manifest', placed}>} pages  read pages only, in the
 *        order they were photographed
 * @param {object} [heads]  page id → { delivery_no, page } (secondHeads)
 * @returns {{ sivs: Array<Group>, manifests: Array<Group>, repeats: Array<{pageId, keptId, kind, number, n}> }}
 *   Group: { key, kind, number, pageIds, pages: [{id, n, of}], placed: [...], apart? } —
 *   `placed` in page order; `apart` { number, n, of, why: 'page-here'|'of-differs'|'no-page' }
 *   when a page of it would have joined SIV `number` by the second reader and did not fit.
 */
export function groupPages(pages, heads = null) {
  const groups = new Map();
  const repeats = [];
  const keyOf = (kind, numberKey, id) => `${kind}:${numberKey || `page-${id}`}`;
  const groupFor = (key, kind, number) => {
    let g = groups.get(key);
    if (!g) {
      g = { key, kind, number: number || null, members: [] };
      groups.set(key, g);
    }
    return g;
  };
  // The same page twice: the same page number, or — with no page number read on either —
  // the same paper with nothing to tell the two apart.
  const place = (g, p, counter, number) => {
    const n = counter?.n ?? null;
    const twin = g.members.find((m) => m.n === n);
    if (twin) {
      const keepNew = valuesRead(p.placed) > valuesRead(twin.placed);
      const kept = keepNew ? { id: p.id, n, of: counter?.of ?? null, placed: p.placed } : twin;
      const dropped = keepNew ? twin.id : p.id;
      g.members[g.members.indexOf(twin)] = kept;
      repeats.push({ pageId: dropped, keptId: kept.id, kind: p.kind, number: number || null, n });
      return;
    }
    g.members.push({ id: p.id, n, of: counter?.of ?? null, placed: p.placed });
  };
  // Does a page fit an SIV it would join by the second reader?
  const fits = (g, counter) => {
    if (!counter?.n) return 'no-page';
    if (g.members.some((m) => m.n === counter.n)) return 'page-here';
    const ofs = g.members.map((m) => m.of).filter(Boolean);
    if (counter.of && ofs.some((o) => o !== counter.of)) return 'of-differs';
    return null;
  };

  // Pass 1: every page that joins by the tablet's reading (all of them, with no heads).
  const moved = [];
  for (const p of pages) {
    const tablet = p.kind === 'siv' ? p.placed.header?.delivery_no : p.placed.shipment_no;
    const head = p.kind === 'siv' && heads ? heads[p.id] : null;
    const own = pageCounter(p.kind === 'siv' ? p.placed.header?.page : p.placed.page);
    const counter = own || (head?.page ? { ...head.page } : null);
    const second = head && realDeliveryNo(head.delivery_no) ? head.delivery_no : null;
    if (second && paperNumberKey(second) !== paperNumberKey(tablet)) {
      moved.push({ p, tablet, second, counter, sure: !realDeliveryNo(tablet) });
      continue;
    }
    place(groupFor(keyOf(p.kind, paperNumberKey(tablet), p.id), p.kind, tablet), p, counter, tablet);
  }
  // Pass 2: the tablet read no real Delivery No and the second reader did. Pass 3: both
  // read a real one and they differ — the page moves only to an SIV another page names.
  for (const sure of [true, false]) {
    for (const m of moved.filter((x) => x.sure === sure)) {
      const key = keyOf('siv', paperNumberKey(m.second), m.p.id);
      const there = groups.get(key);
      const why = there ? fits(there, m.counter) : null;
      if (!why && (there || sure)) { place(groupFor(key, 'siv', m.second), m.p, m.counter, m.second); continue; }
      const g = groupFor(keyOf('siv', paperNumberKey(m.tablet), m.p.id), 'siv', m.tablet);
      place(g, m.p, m.counter, m.tablet);
      if (why) g.apart = { number: m.second, n: m.counter?.n ?? null, of: m.counter?.of ?? null, why };
    }
  }

  const out = { sivs: [], manifests: [], repeats };
  for (const g of groups.values()) {
    const members = [...g.members].sort((a, b) => (a.n ?? 99) - (b.n ?? 99));
    const group = {
      key: g.key, kind: g.kind, number: g.number,
      pageIds: members.map((m) => m.id),
      pages: members.map((m) => ({ id: m.id, n: m.n, of: m.of })),
      placed: members.map((m) => m.placed),
      ...(g.apart ? { apart: g.apart } : {}),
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
  // Pages joined by the second reader: the SIV is the one its number names, not a
  // misread on the page that came first.
  if (group.kind === 'siv' && realDeliveryNo(group.number)) {
    const key = paperNumberKey(group.number);
    header.delivery_no = first(pl.map((p) => (paperNumberKey(p.header?.delivery_no) === key ? p.header.delivery_no : null)))
      || group.number;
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
    // A page whose EMPTIES block the tablet saw with nothing in it (sivRead.js).
    ...(pl.some((p) => p.empties?.shown_empty) ? { empties_shown_empty: true } : {}),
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
const centsOf = (v) => { try { return toCentavos(v); } catch { return undefined; } };

/**
 * What one reading of an SIV's pages says of its EMPTIES block:
 *   'rows'   it read a row, or a total that is not zero
 *   'none'   no page has an EMPTIES block (the second reader says this of any page
 *            with no row: it does not tell a block with no row from none)
 *   'empty'  a block with no row whose total reads zero (">>0<<", ">0.00<"), or whose
 *            layout shows it empty (sivRead.js `shown_empty`)
 *   null     a block with no row and nothing read in its total: it cannot say
 */
export function emptiesSay(joined) {
  if (joined.siv.empties.length) return 'rows';
  const { empties_amount: amount, empties_count: count } = joined.printed;
  const amountCents = blank(amount) || isCutOff(amount) ? null : centsOf(amount);
  const countN = blank(count) ? null : Number(count);
  if ((!blank(amount) && (isCutOff(amount) || amountCents !== 0)) || (countN !== null && countN !== 0)) return 'rows';
  if (!joined.found.empties) return 'none';
  if (amountCents === 0 || countN === 0 || joined.printed.empties_shown_empty) return 'empty';
  return null;
}

/**
 * A joined SIV → the review screen's paper: the form state (through sivToFormState, the
 * one prefill point), the printed sums keyed by the form's own line keys, and the list of
 * values that should have been read and were not.
 */
export function sivReviewPaper(group, { id, second = null, isKnownArticle = null } = {}) {
  // With the second reader's reading in, the two are put together (secondRead.js);
  // without one the paper is the tablet's reading alone, exactly as before.
  let joined = joinSivPages(group);
  const tabletSays = emptiesSay(joined);
  let secondSays = null;
  let differ = [];
  // The website (ADR 0027) has one reading only, the server's, placed as the page's own
  // (photo/web/webSets.js marks it `only_reading`): what that reader settled from the rest
  // of the page rides with it. The tablet's own reading never carries any.
  const oneReader = group.placed.length > 0 && group.placed.every((p) => p?.only_reading);
  // A page of it the server gave no reading for (`not_read`): its form is typed.
  const typed = oneReader && group.placed.every((p) => p?.not_read);
  let concluded = oneReader ? (joined.concluded || []) : [];
  let impossible = [];
  let agreed = [];
  const pages = missingPages(group.pages || []);
  const allPages = pages.known && !pages.missing.length;
  if (second?.state === 'both') {
    const other = joinSivPages({ ...group, placed: second.placed });
    secondSays = emptiesSay(other);
    const merged = mergeJoined(joined, other, { allPages: !(pages.known && pages.missing.length), isKnownArticle });
    joined = merged;
    differ = merged.differ;
    concluded = merged.concluded;
    impossible = merged.impossible;
    agreed = merged.agreed;
  }
  const { siv, printed, expected, found } = joined;
  // Every page is here by its "Page n of n", and none has an EMPTIES block, or its
  // EMPTIES block has no row and its total reads zero (or prints nothing): nothing was
  // charged for containers, so Containers is 0 (sivForm.js containersOf). Each reading
  // must say so. With a page missing nothing is concluded — the rows may be on it.
  const noEmpties = (says) => says === 'none' || says === 'empty';
  const noEmptiesBlock = allPages && found.items && !siv.empties.length
    && noEmpties(tabletSays) && (secondSays === null || noEmpties(secondSays));
  const form = sivToFormState(noEmptiesBlock
    ? { ...siv, no_empties_block: tabletSays === 'none' && secondSays !== 'empty' ? true : 'empty' } : siv);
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
    // A page that would have joined another SIV by the second reader's reading and did
    // not fit it (groupPages): the card says why it stands alone.
    apart: group.apart || null,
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
  // Taken together because exactly one way of taking them makes every printed sum agree
  // (secondRead.js): each with the reading it came from, by the review screen's field id.
  const fieldIdOf = (a) => {
    if (a.scope === 'line' || a.scope === 'pline') return form.lines[a.index] ? `line:${form.lines[a.index]._key}:${a.field}` : null;
    if (a.scope === 'empties') return form.empties[a.index] ? `empties:${form.empties[a.index]._key}:${a.field}` : null;
    return a.field;
  };
  paper.agreed = agreed.map((a) => ({ fieldId: fieldIdOf(a), value: String(a.value), from: a.from })).filter((a) => a.fieldId);
  paper.second = {
    state: second?.state || 'off', why: second?.why || null,
    ...(second?.one ? { one: true } : {}), ...(second?.retrying ? { retrying: true } : {}),
  };
  // The rows written by hand in the RETURNS box, as the second reader read them, or null
  // when no reading read the box. Only ever suggested (returnsSuggest.js): nothing goes
  // under Returns until a person taps "Use these returns".
  paper.returnsRead = second?.state === 'both' ? returnsReadFrom(second.placed)
    : (oneReader ? returnsReadFrom(group.placed) : null);
  if (oneReader) paper.oneReader = true;
  if (typed) {
    // Nothing was read, so nothing "could not be read": only the Delivery No is asked
    // for, and the page counter is the person's to see on the photo beside the form.
    paper.typed = true;
    paper.unread = ['delivery_no'];
    paper.hasSummary = true;
  }
  // The values as read, so a rebuild when the second reading arrives keeps what the
  // person has typed since (carryEdits).
  paper.read = {
    header: Object.fromEntries(READ_HEADER.map((f) => [f, form[f]])),
    lines: form.lines.slice(0, readLines).map((l) => Object.fromEntries(READ_LINE.map((f) => [f, l[f]]))),
    empties: (form.empties || []).map((e) => Object.fromEntries(READ_EMPTIES.map((f) => [f, e[f]]))),
  };
  return paper;
}

const READ_HEADER = ['delivery_no', 'order_no', 'load_no', 'invoice_date', 'payment_terms_days', 'printed_total', 'containers_amount'];
const READ_LINE = ['article_no', 'description', 'cases', 'unit_price', 'discount_per_case'];
const READ_EMPTIES = ['code', 'description', 'delivered', 'returned', 'deposit_per_case'];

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
  // Items and empties rows: a value changed from what was read stays as typed, and a row
  // the person added stays. (A paper saved before empties were remembered as read
  // carries its items only.)
  const rows = (scope, fields, readRows, wasRows, freshRows) => {
    if (!readRows || readRows.length !== (scope === 'line' ? fresh.read.lines : fresh.read.empties).length
      || wasRows.length < readRows.length) return freshRows;
    readRows.forEach((r, i) => {
      const row = freshRows[i];
      if (!row) return;
      for (const f of fields) {
        if (wasRows[i][f] !== r[f]) { row[f] = wasRows[i][f]; delete fresh.differ[`${scope}:${row._key}:${f}`]; }
      }
    });
    return [...freshRows, ...wasRows.slice(Math.max(readRows.length, freshRows.length))];
  };
  fresh.form.lines = rows('line', READ_LINE, before.read.lines, before.form.lines, fresh.form.lines);
  fresh.form.empties = rows('empties', READ_EMPTIES, before.read.empties, before.form.empties || [], fresh.form.empties || []);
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
 * @param {object} [opts]
 * @param {string[]} [opts.oneReading]  pages whose stopped second reading the person went
 *                             on without (photoSession.js goOnWithoutSecond)
 */
export function buildReviewPapers(pages, previous = [], seconds = null, { heads = null, oneReading: chosen = null } = {}) {
  const oneReading = chosen?.length ? new Set(chosen) : null;
  // An entered SIV is never rebuilt, and its pages never move: they are not joined again.
  const prevSivs = previous.filter((p) => p.kind === 'siv');
  const entered = prevSivs.filter((p) => p.entered);
  const enteredPages = new Set(entered.flatMap((p) => p.pageIds));
  const read = pages.filter((p) => p.state === 'read' && p.placed && (p.kind === 'siv' || p.kind === 'manifest')
    && !enteredPages.has(p.id));
  const { sivs, manifests, repeats } = groupPages(read, heads);
  const prevByGroup = new Map(prevSivs.filter((p) => !p.entered).map((p) => [p.groupKey, p]));
  const prevByPages = new Map(prevSivs.filter((p) => !p.entered).map((p) => [p.pageIds.join('|'), p]));
  const papers = entered.filter((p) => p.pageIds.some((id) => pages.some((pg) => pg.id === id)));
  const known = seconds?.known instanceof Map && seconds.known.size ? seconds.known : null;
  const isKnownArticle = known ? (v) => known.has(paperNumberKey(v)) : null;
  for (const g of sivs) {
    const second = seconds ? secondFor(g, seconds.records, { serverOff: seconds.serverOff, oneReading }) : null;
    // The known articles count once they are in: a paper built before is rebuilt with them.
    const sig = second ? `${second.state}${second.one ? '1' : ''}:${g.pageIds.map((id) => seconds.records.get(id)?.at || '-').join(',')}${known ? ':k' : ''}` : 'off';
    const same = prevByPages.get(g.pageIds.join('|'));
    if (same && (!seconds || (same.secondSig || 'off') === sig) && sameApart(same.apart, g.apart)) { papers.push(same); continue; }
    const fresh = sivReviewPaper(g, { second, isKnownArticle });
    fresh.secondSig = sig;
    // A paper whose pages changed takes the person's work from the paper it was before:
    // the one of the same Delivery No, or — pages joined anew by the second reader — the
    // one that shares a page with it and holds the most items.
    const before = same || bestOverlap(prevSivs, g.pageIds) || prevByGroup.get(g.key);
    if (before) { carryOver(before, fresh); fresh.target = before.target; fresh.accepted = {}; }
    if (same) carryEdits(same, fresh);
    papers.push(fresh);
  }
  const setAside = manifests.map((g) => ({
    key: g.key, number: g.number, pageIds: g.pageIds, pages: g.pages,
  }));
  return { papers, setAside, repeats };
}

const itemCount = (p) => (p.form?.lines || []).filter((l) => String(l.article_no || '').trim()).length;
function bestOverlap(prevSivs, pageIds) {
  const ids = new Set(pageIds);
  const sharing = prevSivs.filter((p) => !p.entered && p.pageIds.some((id) => ids.has(id)));
  if (!sharing.length) return null;
  return sharing.reduce((a, b) => (itemCount(b) > itemCount(a) ? b : a));
}

const sameApart = (a, b) => JSON.stringify(a || null) === JSON.stringify(b || null);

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
  // Suggested Returns already used stay used, and say where they came from.
  if (before.returnsTaken) fresh.returnsTaken = before.returnsTaken;
}
