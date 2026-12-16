// A made-up server for recording the "What's new" clips (ADR 0025). The recording script
// answers every /api/v1 request the app makes from here, in the browser, so no database,
// no backend and no real reading service is ever involved: every customer, product,
// paper, number and amount below is invented.
//
// The second reader is the stand-in: its answers are what a careful reader would give for
// the synthetic papers (e2e/appium/fixtures/second-reader-answers.mjs), put through the
// server's own toSivReading so the app gets exactly the shape a real server sends.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { toSivReading, toManifestReading } = require('../../../server/src/lib/secondReader/index.js');
const { payingWeek, mondayOf, addDays } = require('../../../server/src/lib/bankDays.js');
import { salesDashboardPayload } from '../../test/dashboard-fixture.mjs';

export const USER = { id: 901, email: 'ana@example.com', full_name: 'Ana', role: 'admin' };

// Products the store sells, every one invented; the articles on the synthetic papers
// (900101–900104) are remembered against the first three, and the fourth is the one the
// review asks about.
export const PRODUCTS = [
  { id: 1, name: 'Sample Cola 8oz', sku: 'SC-8', category: 'Softdrinks', unit: 'case', units_per_case: 24, current_stock: 40, base_wholesale_price: '260.00', is_active: true },
  { id: 2, name: 'Sample Orange 8oz', sku: 'SO-8', category: 'Softdrinks', unit: 'case', units_per_case: 24, current_stock: 25, base_wholesale_price: '260.00', is_active: true },
  { id: 3, name: 'Sample Lemon 1.5L', sku: 'SL-15', category: 'Softdrinks', unit: 'case', units_per_case: 12, current_stock: 12, base_wholesale_price: '500.00', is_active: true },
  { id: 4, name: 'Sample Water 500ml', sku: 'SW-5', category: 'Water', unit: 'case', units_per_case: 24, current_stock: 18, base_wholesale_price: '210.00', is_active: true },
  { id: 5, name: 'Sample Water 1L', sku: 'SW-10', category: 'Water', unit: 'case', units_per_case: 12, current_stock: 9, base_wholesale_price: '230.00', is_active: true },
].map((p) => ({ ...p, deposit_fee: '0.00', requires_bottle_return: false, updated_at: '2026-12-01T00:00:00.000Z' }));

export const MATCHES = [
  { article_no: '900101', article_key: '900101', product_id: 1, product_name: 'Sample Cola 8oz', sku: 'SC-8' },
  { article_no: '900102', article_key: '900102', product_id: 2, product_name: 'Sample Orange 8oz', sku: 'SO-8' },
  { article_no: '900103', article_key: '900103', product_id: 3, product_name: 'Sample Lemon 1.5L', sku: 'SL-15' },
];

// What "The AR should ask" came to on the review for each synthetic SIV (after the
// suggested Returns on the first), shown again on the Incoming Supplies sheet, in centavos.
const SHEET_AMOUNTS = { '800000101': 1274960, '800000102': 350000 };

/**
 * The Dashboard's AR tab (GET /dashboard/ar), invented, dated around the day it is
 * recorded so its paying week is the real one the server would name. Centavos.
 */
function arDashboard() {
  const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const pw = payingWeek(today);
  const thisMonday = mondayOf(today);
  const weeks = [5, 4, 3, 2, 1, 0].map((back, i) => ({
    week: addDays(thisMonday, -7 * back),
    billed: [41250000, 52800000, 48700000, 61300000, 66900000, 23400000][i],
    paid: [38000000, 45500000, 51200000, 49800000, 60400000, 0][i],
    current: back === 0,
  }));
  return {
    today,
    reading: { read_at: new Date(Date.now() - 14 * 3600 * 1000).toISOString(), statement_as_of: addDays(today, -1), old: false, why: null },
    known: true,
    still_to_pay: { count: 14, total: 98765400 },
    not_in_hub: { count: 1, total: 1234500 },
    week: { pay_by: pw.pay_by, due_to: pw.due_to, closed: pw.closed, count: 9, total: 61234500 },
    next_week: { pay_by: pw.next.pay_by, count: 3, total: 18765400 },
    past_due: { count: 1, total: 845000, tone: 'red' },
    unapplied: false,
    badge: { count: 1, tone: 'red' },
    last_payment: { amount: 60400000, doc_date: addDays(thisMonday, -4) },
    weeks,
  };
}

const CUSTOMERS = [
  { id: 11, name: 'Sample Sari-Sari Store', customer_type: 'regular', is_active: true, updated_at: '2026-12-01T00:00:00.000Z' },
];

/**
 * The made-up server. `answers` maps an uploaded photo's text (its SVG source) to the
 * stand-in's answer for it; `log` gets every request no route below knows.
 */
export function createMockServer({ answers = new Map(), log = () => {} } = {}) {
  let nextId = 7000;
  const photos = new Map(); // photo id → { kind, answer, raw }
  const truckloads = [];
  const sivs = [];
  // "To enter" (migration 071): the photo sets, by id, shaped as lib/photoSets.js answers them.
  const sets = new Map();

  function readingFor(photo, kind) {
    if (!photo?.answer) return { reading: null, no_reading: 'unusable' };
    const reading = (kind || photo.kind) === 'manifest' ? toManifestReading(photo.answer) : toSivReading(photo.answer);
    return { reading };
  }

  const shapeSet = (s) => ({
    ...s,
    photos: s.photos.map((p) => ({ ...p })),
    arriving: s.photo_count != null && s.photos.length < s.photo_count,
  });

  return function handle({ method, path, query, body, raw }) {
    const now = new Date().toISOString();
    if (path === '/auth/me') return USER;
    if (path === '/auth/login') return { ...USER, token: 'made-up' };
    if (path === '/version') return { min_version: null };
    if (path === '/stations/register') {
      return { station_number: null, person: 7, device_letter: 'A', seller_name: USER.full_name, registered_at: now, device_key: body?.device_key };
    }
    if (path === '/dashboard') return salesDashboardPayload();
    if (path === '/dashboard/ar') return arDashboard();
    if (path === '/products') return PRODUCTS;
    if (path === '/customers') return CUSTOMERS;
    if (path === '/personnel') return [];
    if (path === '/orders/sync') return { orders: [], next_cursor: null, done: true, has_more: false };
    if (path === '/orders') return method === 'GET' ? { orders: [], total: 0 } : { id: nextId++, ...body };
    if (path === '/incoming/article-matches') return MATCHES;
    if (path === '/incoming/article-suggestions') return [];
    if (path === '/incoming/empty-sizes') return [{ name_key: '8oz shell', name: '8oz Shell', deposit_per_case: '60.00' }];
    if (path === '/incoming/empties-deposits') return [];
    if (path === '/incoming/truckloads') return truckloads;
    if (path === '/incoming/sivs') return sivs;
    if (path === '/partnerkonnect/check') return null;
    if (path === '/partnerkonnect/daily') return null;
    if (path === '/incoming/photos' && method === 'POST') {
      const id = nextId++;
      photos.set(id, { kind: query.get('kind') || 'siv', answer: answers.get(body) || null, raw });
      // A photo of a set: one more of its pages on the server.
      const set = sets.get(Number(query.get('set_id')));
      if (set) set.photos.push({ id, page_order: Number(query.get('set_order')) || set.photos.length + 1, kind: 'page', added_at: now, removed_at: null });
      return { id };
    }
    const reading = path.match(/^\/incoming\/photos\/(\d+)\/reading$/);
    if (reading) return { photo_id: Number(reading[1]), ...readingFor(photos.get(Number(reading[1])), body?.kind) };
    // A kept photo, downloaded by the device that opens its set (and its small copy for
    // the "To enter" card): the very bytes that were sent.
    const photoFile = path.match(/^\/incoming\/photos\/(\d+)$/);
    if (photoFile && method === 'GET') {
      const p = photos.get(Number(photoFile[1]));
      return p?.raw ? { __binary: p.raw, contentType: 'image/svg+xml' } : null;
    }
    if (path === '/incoming/photo-sets' && method === 'GET') {
      return { sets: [...sets.values()].filter((s) => !s.closed_at).map(shapeSet), kept_for_years: true };
    }
    if (path === '/incoming/photo-sets' && method === 'POST') {
      let set = [...sets.values()].find((s) => s.client_key === body?.client_key);
      if (!set) {
        set = {
          id: nextId++, client_key: body?.client_key, taken_at: body?.taken_at || now, created_at: now,
          created_by: USER.id, created_by_name: USER.full_name, holder: null, closed_at: null, closed_how: null,
          photo_count: null, photos: [],
        };
        sets.set(set.id, set);
      }
      if (Number.isInteger(body?.photo_count)) set.photo_count = body.photo_count;
      if (body?.hold_device) set.holder = { device: body.hold_device, by: USER.id, by_name: USER.full_name, at: now };
      return { set: shapeSet(set) };
    }
    const setAction = path.match(/^\/incoming\/photo-sets\/(\d+)\/(hold|close)$/);
    if (setAction && method === 'POST') {
      const set = sets.get(Number(setAction[1]));
      if (!set) return null;
      if (setAction[2] === 'hold') set.holder = { device: body?.device_key, by: USER.id, by_name: USER.full_name, at: now };
      else { set.closed_at = now; set.closed_how = body?.how || 'entered'; }
      return setAction[2] === 'hold' ? { set: shapeSet(set) } : { set: shapeSet(set), discarded: [] };
    }
    if (/^\/incoming\/photos\/\d+$/.test(path) && method === 'DELETE') return { discarded: true };
    if (path === '/incoming' && method === 'POST') {
      const id = nextId++;
      // The sheet's line for it, as the real server works it out: the amount the review
      // showed for each made-up SIV, due seven days after the made-up truck came.
      const siv = {
        id, ...body, created_at: now, status: 'confirmed', total_rule: body?.total_rule || 'plain',
        amount: SHEET_AMOUNTS[body?.delivery_no] ?? null, due_date: '2026-12-09',
      };
      sivs.push(siv);
      return siv;
    }
    if (path === '/incoming/manifests' && method === 'POST') return { id: nextId++, ...body };
    log(`${method} ${path}${query.toString() ? `?${query}` : ''}`);
    return method === 'GET' ? [] : {};
  };
}
