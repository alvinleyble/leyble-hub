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

const CUSTOMERS = [
  { id: 11, name: 'Sample Sari-Sari Store', customer_type: 'regular', is_active: true, updated_at: '2026-12-01T00:00:00.000Z' },
];

/**
 * The made-up server. `answers` maps an uploaded photo's text (its SVG source) to the
 * stand-in's answer for it; `log` gets every request no route below knows.
 */
export function createMockServer({ answers = new Map(), log = () => {} } = {}) {
  let nextId = 7000;
  const photos = new Map(); // photo id → { kind, answer }
  const truckloads = [];
  const sivs = [];

  function readingFor(photo) {
    if (!photo?.answer) return { reading: null, no_reading: 'unusable' };
    const reading = photo.kind === 'manifest' ? toManifestReading(photo.answer) : toSivReading(photo.answer);
    return { reading };
  }

  return function handle({ method, path, query, body }) {
    const now = new Date().toISOString();
    if (path === '/auth/me') return USER;
    if (path === '/auth/login') return { ...USER, token: 'made-up' };
    if (path === '/version') return { min_version: null };
    if (path === '/stations/register') {
      return { station_number: null, person: 7, device_letter: 'A', seller_name: USER.full_name, registered_at: now, device_key: body?.device_key };
    }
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
      photos.set(id, { kind: query.get('kind') || 'siv', answer: answers.get(body) || null });
      return { id };
    }
    const reading = path.match(/^\/incoming\/photos\/(\d+)\/reading$/);
    if (reading) return { photo_id: Number(reading[1]), ...readingFor(photos.get(Number(reading[1]))) };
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
