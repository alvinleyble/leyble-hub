// Coca-Cola's price history and Our price over time — pure functions, no React.
//
// Everything rests on what is already stored; nothing here is ever typed in:
//
//  - Coca-Cola's prices come from SIV items (migration 053), handed over as stored by
//    GET /incoming/articles and GET /incoming/price-history/products/:id. The server
//    already leaves voided SIVs out, and a corrected SIV holds its corrected values.
//  - Our price over time comes from the `price_change` rows on `base_wholesale_price`
//    that the product edit and the batch price update already write.
//
// The owner's words, used on every screen built on this module:
//   MSRP             the price per case as printed on the SIV (`unit_cost`)
//   Discounted MSRP  that price less the cash discount per case
//   Free goods       an item printed at 0.00 — never a price point (the price did not
//                    fall to zero); kept on its date as "Free goods, N cases"
//   Our price        the product's own listed price, exactly as listed
//
// "Last time" for an SIV dated D (the day the truck came) is the latest SIV dated
// BEFORE D that has the same article as a paid item. Two SIVs on the same day are the
// same time, so neither is the other's "last time": both compare with the last earlier
// day. That keeps a mark knowable the moment it is shown — an SIV being typed or read
// from photos compares with history only, never with a sibling paper of the same truck
// that may be entered before or after it. Within one day, the later-entered SIV is the
// "latest" a list shows. Compared like with like: MSRP with MSRP, Discounted MSRP with
// Discounted MSRP.

import { articleKey as keyOfArticle, toCentavos } from './sivTotals.js';
import { formatPeso } from './money.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole centavos from a stored amount ("600.00", 600, "1,234.5"), or null. */
export function cents(value) {
  if (value === null || value === undefined || value === '') return null;
  try {
    return toCentavos(value);
  } catch {
    const n = Number(String(value).replace(/,/g, ''));
    return Number.isFinite(n) ? Math.round(n * 100) : null;
  }
}

/**
 * The calendar day of a stored date, 'YYYY-MM-DD'. A bare date is taken as it is; a
 * timestamp is read in this device's own zone, the way the Incoming screens show the
 * day the truck came.
 */
export function dayOf(value) {
  if (!value) return null;
  const s = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString('en-CA');
}

/** A day as a whole number, for drawing: days since 1970-01-01. */
export function dayNumber(day) {
  const [y, m, d] = String(day).split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
}

export function dayFromNumber(n) {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

/** "3 Dec 2026". */
export function fmtDay(day, { year = true } = {}) {
  if (!day) return '—';
  const [y, m, d] = String(day).split('-').map(Number);
  const opts = { day: 'numeric', month: 'short', timeZone: 'UTC', ...(year ? { year: 'numeric' } : {}) };
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-PH', opts);
}

export const peso = (c) => formatPeso((c ?? 0) / 100);

const byTime = (a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : (a.order ?? 0) - (b.order ?? 0));

/**
 * SIV items → dated price points and free-goods marks.
 *
 * One point per SIV and article (or per SIV, for a product's history): the first paid
 * item of that group, with its MSRP and Discounted MSRP. Every item printed at 0.00 is
 * free goods: never a point, summed per SIV as one mark of N cases.
 *
 * @param {Array<object>} items   rows from the server (see routes/priceHistory.js)
 * @param {'article'|'product'} [by='article']
 * @returns {{ points: object[], frees: object[] }} both oldest first
 */
export function sivPoints(items, by = 'article') {
  const groups = new Map();
  for (const it of items || []) {
    const articleKey = it.article_key ?? keyOfArticle(it.article_no);
    const key = by === 'article' ? `${it.delivery_id}|${articleKey}` : String(it.delivery_id);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ ...it, article_key: articleKey });
  }
  const points = [];
  const frees = [];
  for (const list of groups.values()) {
    list.sort((a, b) => Number(a.item_id) - Number(b.item_id));
    const first = list[0];
    const base = {
      day: dayOf(first.received_at),
      order: Number(first.delivery_id),
      deliveryId: first.delivery_id,
      deliveryNo: first.delivery_no || null,
    };
    const paid = list.find((it) => (cents(it.unit_cost) ?? 0) > 0);
    if (paid) {
      const msrp = cents(paid.unit_cost);
      const discount = Math.abs(cents(paid.discount_per_case) ?? 0);
      points.push({
        ...base,
        kind: 'siv',
        articleNo: paid.article_no || null,
        articleKey: paid.article_key,
        description: paid.description || null,
        productId: paid.product_id,
        msrp,
        discounted: msrp - discount,
      });
    }
    const free = list.filter((it) => cents(it.unit_cost) === 0);
    if (free.length) {
      frees.push({
        ...base,
        kind: 'free',
        articleNo: free[0].article_no || null,
        articleKey: free[0].article_key,
        cases: free.reduce((n, it) => n + (Number(it.cases) || 0), 0),
      });
    }
  }
  points.sort(byTime);
  frees.sort(byTime);
  return { points, frees };
}

/** The latest paid point dated before `day`: "last time". Null when there is none. */
export function lastTimeBefore(points, day) {
  let found = null;
  for (const p of points) {
    if (p.day < day) found = p;
  }
  return found;
}

function diff(before, after) {
  if (before === null || before === undefined || after === null || after === undefined) return null;
  if (after > before) return { dir: 'up', by: after - before };
  if (after < before) return { dir: 'down', by: before - after };
  return { dir: 'same', by: 0 };
}

/**
 * Up or down since last time, like with like.
 * @returns {{ first: true } | { first: false, since: string, msrp, discounted }}
 *   where msrp/discounted are { dir: 'up'|'down'|'same', by: centavos }
 */
export function compareWithLast(last, cur) {
  if (!last) return { first: true };
  return {
    first: false,
    since: last.day,
    last,
    msrp: diff(last.msrp, cur.msrp),
    discounted: diff(last.discounted, cur.discounted),
  };
}

/** "up ₱12.00" / "down ₱5.00" / "unchanged". */
export function changeWords(d) {
  if (!d) return '';
  if (d.dir === 'same') return 'unchanged';
  return `${d.dir} ${peso(d.by)}`;
}

const norm = (v) => String(v ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * One row per Coca-Cola article ever entered or paired: the list in Incoming.
 *
 * @param {{ items: object[], matches: object[] }} data  GET /incoming/articles
 * @returns {object[]} rows, the most recently received first; articles paired but never
 *   on an SIV come last
 */
export function articleRows({ items = [], matches = [] } = {}) {
  const byKey = new Map();
  const row = (key) => {
    if (!byKey.has(key)) byKey.set(key, { key, items: [], match: null });
    return byKey.get(key);
  };
  for (const it of items) {
    const key = it.article_key ?? keyOfArticle(it.article_no);
    if (key) row(key).items.push(it);
  }
  for (const m of matches) {
    const key = m.article_key || keyOfArticle(m.article_no);
    if (key) row(key).match = m;
  }
  const rows = [];
  for (const r of byKey.values()) {
    const { points, frees } = sivPoints(r.items, 'article');
    const ordered = [...r.items].sort((a, b) => byTime(
      { day: dayOf(a.received_at), order: Number(a.delivery_id) * 1e6 + Number(a.item_id) },
      { day: dayOf(b.received_at), order: Number(b.delivery_id) * 1e6 + Number(b.item_id) },
    ));
    const lastItem = ordered[ordered.length - 1] || null;
    const described = [...ordered].reverse().find((it) => String(it.description || '').trim());
    const latest = points[points.length - 1] || null;
    rows.push({
      key: r.key,
      articleNo: lastItem?.article_no || r.match?.article_no || r.key,
      description: described?.description || r.match?.description || null,
      points,
      frees,
      latest,
      change: latest ? compareWithLast(lastTimeBefore(points, latest.day), latest) : null,
      lastDay: lastItem ? dayOf(lastItem.received_at) : null,
      match: r.match,
    });
  }
  rows.sort((a, b) => {
    if (a.lastDay && b.lastDay) return a.lastDay < b.lastDay ? 1 : a.lastDay > b.lastDay ? -1 : String(a.articleNo).localeCompare(String(b.articleNo));
    if (a.lastDay) return -1;
    if (b.lastDay) return 1;
    return String(a.articleNo).localeCompare(String(b.articleNo));
  });
  return rows;
}

/** Find an article by its number (leading zeros ignored) or by its description. */
export function searchArticles(rows, query) {
  const q = String(query ?? '').trim();
  if (!q) return rows;
  const key = keyOfArticle(q);
  const n = norm(q);
  return rows.filter((r) => {
    if (key && String(r.key).includes(key)) return true;
    if (n && norm(r.articleNo).includes(n)) return true;
    if (n && norm(r.description).includes(n)) return true;
    return false;
  });
}

/**
 * The up or down mark beside an SIV item being typed, corrected or reviewed.
 *
 * @param {object|null} history  { items } from GET /incoming/articles, or null when this
 *                               device could not read it just now (then: no mark)
 * @param {object} line          { article_no, unit_price, discount_per_case }
 * @param {string} day           the day the truck came, 'YYYY-MM-DD'
 * @param {Set<string>} [unknownKeys]  articles in SIVs this device has not synced yet;
 *                               the server's history does not hold them, so the last
 *                               price is not known here and no mark is shown
 * @returns {null | { first: true } | { first: false, since, msrp, discounted }}
 */
export function lineMark(history, line, day, unknownKeys = null) {
  if (!history || !Array.isArray(history.items) || !day) return null;
  const key = keyOfArticle(line.article_no);
  if (!key || unknownKeys?.has(key)) return null;
  const msrp = (() => { try { return toCentavos(line.unit_price); } catch { return null; } })();
  if (msrp === null || msrp <= 0) return null; // free goods or nothing typed: no mark
  let discount = 0;
  try { discount = Math.abs(toCentavos(line.discount_per_case) ?? 0); } catch { return null; }
  const { points } = sivPoints(history.items.filter((it) => (it.article_key ?? keyOfArticle(it.article_no)) === key));
  return compareWithLast(lastTimeBefore(points, day), { msrp, discounted: msrp - discount });
}

/**
 * Our price as steps over time, from the price_change records.
 *
 * Starts at the old value of the first change (from the start of the graph), then each
 * change on its day. Never changed: one flat line at today's price.
 *
 * @returns {{ initial: number, steps: Array<{ day, cents, from, by, who, order }> }}
 */
export function ourPriceSteps(priceChanges, currentPrice) {
  const changes = [...(priceChanges || [])].sort((a, b) =>
    (Date.parse(a.created_at) - Date.parse(b.created_at)) || (Number(a.id) - Number(b.id)));
  if (!changes.length) return { initial: cents(currentPrice) ?? 0, steps: [] };
  const steps = changes.map((c) => ({
    day: dayOf(c.created_at),
    at: c.created_at,
    order: Number(c.id) || 0,
    from: cents(c.previous_value),
    cents: cents(c.new_value),
    who: c.performed_by_name || null,
  }));
  return { initial: steps[0].from ?? steps[0].cents, steps };
}

/** A series of steps → the value it holds on `day` (null before it starts). */
export function valueOn(series, day) {
  let v = series.initial ?? null;
  for (const s of series.steps) {
    if (s.day <= day) v = s.cents;
    else break;
  }
  return v;
}

// Steps of one of Coca-Cola's lines: each point's value from its day on. Two SIVs on
// one day: the later-entered one is what the line holds.
function sivSteps(points, field) {
  const out = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (last && last.day === p.day) last.cents = p[field];
    else out.push({ day: p.day, cents: p[field] });
  }
  return { initial: null, steps: out };
}

const KIND_RANK = { free: 0, siv: 1, our: 2 };

// The graph and the dated list, from points, free goods and (for a product) Our price.
function buildHistory({ points, frees, our = null }, today) {
  const ourSeries = our ? { initial: our.initial, steps: [] } : null;
  for (const s of our?.steps || []) {
    const last = ourSeries.steps[ourSeries.steps.length - 1];
    if (last && last.day === s.day) last.cents = s.cents;
    else ourSeries.steps.push({ day: s.day, cents: s.cents });
  }

  const days = [...points.map((p) => p.day), ...frees.map((f) => f.day), ...(our?.steps || []).map((s) => s.day)]
    .filter(Boolean).sort();
  const end = days.length && days[days.length - 1] > today ? days[days.length - 1] : today;
  // A little room before the first thing that happened, so a price that starts there
  // (or Our price before its first change) is seen holding rather than as a jump.
  let start;
  if (days.length) {
    const first = dayNumber(days[0]);
    const span = Math.max(dayNumber(end) - first, 1);
    start = dayFromNumber(first - Math.max(3, Math.round(span * 0.06)));
  } else {
    start = dayFromNumber(dayNumber(end) - 30);
  }

  const events = [
    ...points.map((p) => ({ ...p, change: compareWithLast(lastTimeBefore(points, p.day), p) })),
    ...frees.map((f) => ({ ...f })),
    ...(our?.steps || []).map((s) => ({
      kind: 'our', day: s.day, order: s.order, at: s.at, cents: s.cents, from: s.from, who: s.who,
      change: diff(s.from, s.cents),
    })),
  ];
  // Newest first; within a day, the latest-entered first.
  events.sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1
    : (KIND_RANK[b.kind] - KIND_RANK[a.kind]) || ((b.order ?? 0) - (a.order ?? 0))));

  return {
    hasSiv: points.length > 0 || frees.length > 0,
    series: { msrp: sivSteps(points, 'msrp'), discounted: sivSteps(points, 'discounted'), our: ourSeries },
    points,
    frees,
    domain: { start, end },
    events,
  };
}

const todayHere = () => dayOf(new Date().toISOString());

/**
 * Everything one product's Price history shows: Coca-Cola's two lines from the SIV
 * items entered under this product (whatever article they carried), and Our price.
 *
 * @param {{ product, items, price_changes }} data  GET /incoming/price-history/products/:id
 * @param {object} [opts]
 * @param {string} [opts.today]  'YYYY-MM-DD' (tests pass it; defaults to this device's day)
 * @returns {{ hasSiv, series: { msrp, discounted, our }, points, frees,
 *            domain: { start, end }, events }}   events: the dated list, newest first
 */
export function productHistory(data, { today = todayHere() } = {}) {
  const { points, frees } = sivPoints(data?.items || [], 'product');
  const our = ourPriceSteps(data?.price_changes, data?.product?.base_wholesale_price);
  return buildHistory({ points, frees, our }, today);
}

/**
 * One article's history (a row of articleRows): Coca-Cola's two lines, and Our price —
 * the listed price of the product the article is paired with, over time, as that
 * product's own Price history draws it.
 *
 * @param {object} row
 * @param {object} [opts]
 * @param {string} [opts.today]
 * @param {object} [opts.paired]  GET /incoming/price-history/products/:id of the paired
 *                                product ({ product, price_changes }); without it (an
 *                                unpaired article, or not read yet), the two lines only
 */
export function articleHistory(row, { today = todayHere(), paired = null } = {}) {
  const our = paired?.product ? ourPriceSteps(paired.price_changes, paired.product.base_wholesale_price) : null;
  return buildHistory({ points: row.points, frees: row.frees, our }, today);
}
