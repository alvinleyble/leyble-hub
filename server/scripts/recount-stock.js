#!/usr/bin/env node
// The one-time stock recount (ADR 0028): every product's count becomes 500 as of the
// start of stock counting (12am Dec 7, 2026, Philippine time), plus the cases of every
// SIV delivered since, minus the stock of every order saved since.
//
//   TARGET_DATABASE_URL=<database> node server/scripts/recount-stock.js
//   TARGET_DATABASE_URL=<database> node server/scripts/recount-stock.js --write --list <file>
//   TARGET_DATABASE_URL=<database> node server/scripts/recount-stock.js --undo <list file> [--write]
//
// Without --write it only reports: per product, the count it would set and its parts
// (500, cases in, stock out), and the totals. Nothing is written. With --write it writes,
// in one transaction that first locks the order, SIV, product and stock-history tables
// against writes and row locks (a save or a cancel that starts meanwhile waits and then
// works from the history the recount wrote; one already holding a lock on one of those
// tables can deadlock with the recount: Postgres aborts one of the two, nothing is
// corrupted, and an aborted run can simply be repeated), and writes the list of every stock-history row it added and every
// count it changed, with the count before, to the --list file. The address is read only
// from TARGET_DATABASE_URL (never DATABASE_URL, never a .env file) and is never printed.
//
// What it counts, product by product:
//   500        the count at the start
//   cases in   every SIV whose delivery date (received_at, the day its truck came) is on
//              or after the start and that is not voided: its quantity_received, the same
//              quantity its own entry adds to stock
//   stock out  every order saved (created_at) on or after the start that is not a draft
//              and not cancelled: its quantities, the same quantity saving it takes out
// Negative counts are kept, as the app already allows them.
//
// The stock history it writes (inventory_audit_logs, append-only: nothing is changed or
// removed):
//   • one row per product setting it to 500, dated at the start ('manual_adjustment');
//   • one row per order (related_order_id) and per SIV (related_delivery_id) since the
//     start, at the order's or the SIV's own date, carrying whatever that order or SIV's
//     own history is still short of. An order or SIV that already moved its own stock (an
//     SIV entered on production since Dec 16, an order already dispatched) gets no row, or
//     only the difference, so nothing is counted twice and cancelling an order or voiding
//     an SIV afterwards moves exactly its own stock.
// The count at the start row's delta is what makes the count come out exactly
// 500 + cases in − stock out; its previous value is the count the old history gives at
// the start (today's count less every movement of an order or SIV since the start).
//
// A second run changes nothing. Run it again only knowingly: a stock count typed by hand
// after the first run is undone by a second one (the count is set back to
// 500 + cases in − stock out).
//
// --undo <list file> appends, for every row the list names, a row moving the opposite
// way with the same order or SIV link, and moves each product's count by the same total,
// again only with --write. The added rows stay (the table is append-only); the undo rows
// cancel them, so each order's and SIV's own history is back to what it was. A row
// already undone is skipped.

const fs = require('node:fs');
const path = require('node:path');
const pg = require('pg');
const { STOCK_START } = require('../src/lib/stockStart');

const TOOL = 'recount-stock';
const START_REASON = 'Stock recount: the count at the start of stock counting (12am Dec 7, 2026)';
const UNDO_REASON = (id) => `Undo of stock recount row #${id}`;

// ── Exact decimals ────────────────────────────────────────────────────────────
//
// Quantities and stock are NUMERIC; pg hands them over as text. Adding them as JS numbers
// can leave float dust (0.1 + 0.2), so every sum here is a BigInt of 10^-SCALE units.

const SCALE = 20;
const ONE = 10n ** BigInt(SCALE);

function dec(value) {
  if (value === null || value === undefined || value === '') return 0n;
  const s = String(value).trim();
  const m = /^([+-])?(\d*)(?:\.(\d*))?$/.exec(s);
  if (!m) throw new Error(`Not a decimal number: ${s}`);
  const [, sign, int = '', frac = ''] = m;
  const units = BigInt(int || '0') * ONE + BigInt((frac + '0'.repeat(SCALE)).slice(0, SCALE) || '0');
  return sign === '-' ? -units : units;
}

function text(units) {
  const neg = units < 0n;
  const abs = neg ? -units : units;
  const int = abs / ONE;
  const frac = (abs % ONE).toString().padStart(SCALE, '0').replace(/0+$/, '');
  return `${neg ? '-' : ''}${int}${frac ? `.${frac}` : ''}`;
}

const FIVE_HUNDRED = dec('500');

// ── Connecting ────────────────────────────────────────────────────────────────

function isLocal(url) {
  let host;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    throw new Error('TARGET_DATABASE_URL could not be read as a postgres:// address');
  }
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

async function connect(url) {
  if (!/^postgres(ql)?:\/\//.test(String(url))) {
    throw new Error('TARGET_DATABASE_URL is not a postgres:// address');
  }
  const client = new pg.Client({
    connectionString: url,
    ssl: isLocal(url) ? false : { rejectUnauthorized: false },
  });
  try {
    await client.connect();
  } catch (err) {
    // A connection error can name the host; say only what kind of failure it was.
    throw new Error(`Could not connect to the database (${err.code || 'connection failed'})`);
  }
  await client.query("SET TIME ZONE 'UTC'");
  return client;
}

// The tables whose writes the recount must not interleave with. EXCLUSIVE lets every plain
// read through and makes every INSERT/UPDATE/DELETE and every row lock (SELECT … FOR
// UPDATE on an order or an SIV, FOR NO KEY UPDATE on a product, a foreign key's check) wait
// until COMMIT, so a cancel or an edit cannot read an order's stock history before the
// recount writes to it and settle against the old one. It conflicts with itself, so two
// recounts cannot run at once either. The tables are locked one after another, so a save
// that already holds one of them (its order row inserted) and then reaches for one the
// recount already holds deadlocks with it: Postgres aborts one side, the aborted
// transaction rolls back whole, and the recount can simply be run again.
async function lockForWrite(client) {
  await client.query("SET LOCAL lock_timeout = '60s'");
  await client.query(
    `LOCK TABLE products, orders, order_items, supplier_deliveries, supplier_delivery_items,
                inventory_audit_logs
       IN EXCLUSIVE MODE`
  );
}

// ── Reading ───────────────────────────────────────────────────────────────────

async function readState(client) {
  const start = STOCK_START;
  const { rows: products } = await client.query(
    'SELECT id, name, sku, current_stock FROM products ORDER BY id'
  );

  // Every order saved since the start, drafts and cancelled ones included: those count for
  // nothing, so whatever history they hold is brought back to zero.
  const { rows: orders } = await client.query(
    `SELECT o.id, o.status, o.created_at, o.receipt_number
       FROM orders o
      WHERE o.created_at >= $1::timestamptz
      ORDER BY o.created_at, o.id`,
    [start]
  );
  const { rows: orderLines } = await client.query(
    `SELECT oi.order_id, oi.product_id, SUM(oi.quantity)::text AS qty
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
      WHERE o.created_at >= $1::timestamptz AND oi.product_id IS NOT NULL
      GROUP BY oi.order_id, oi.product_id`,
    [start]
  );
  const { rows: orderHistory } = await client.query(
    `SELECT l.related_order_id AS order_id, l.product_id, SUM(l.delta)::text AS net
       FROM inventory_audit_logs l
       JOIN orders o ON o.id = l.related_order_id
      WHERE o.created_at >= $1::timestamptz AND l.field_changed = 'current_stock'
      GROUP BY l.related_order_id, l.product_id`,
    [start]
  );

  // Every SIV delivered since the start, voided ones (and the tombstones of those deleted
  // for good) included: those add nothing.
  const { rows: sivs } = await client.query(
    `SELECT d.id, d.received_at, d.voided_at, d.delivery_no
       FROM supplier_deliveries d
      WHERE d.received_at >= $1::timestamptz
      ORDER BY d.received_at, d.id`,
    [start]
  );
  const { rows: sivLines } = await client.query(
    `SELECT i.delivery_id, i.product_id, SUM(i.quantity_received)::text AS qty
       FROM supplier_delivery_items i
       JOIN supplier_deliveries d ON d.id = i.delivery_id
      WHERE d.received_at >= $1::timestamptz
      GROUP BY i.delivery_id, i.product_id`,
    [start]
  );
  const { rows: sivHistory } = await client.query(
    `SELECT l.related_delivery_id AS delivery_id, l.product_id, SUM(l.delta)::text AS net
       FROM inventory_audit_logs l
       JOIN supplier_deliveries d ON d.id = l.related_delivery_id
      WHERE d.received_at >= $1::timestamptz AND l.field_changed = 'current_stock'
      GROUP BY l.related_delivery_id, l.product_id`,
    [start]
  );

  // A product whose count at the start was already written by an earlier run.
  const { rows: startRows } = await client.query(
    `SELECT DISTINCT product_id FROM inventory_audit_logs
      WHERE reason = $1 AND related_order_id IS NULL AND related_delivery_id IS NULL`,
    [START_REASON]
  );

  return { products, orders, orderLines, orderHistory, sivs, sivLines, sivHistory, startRows };
}

// ── The plan (pure) ───────────────────────────────────────────────────────────

const keyOf = (id, productId) => `${id}:${productId}`;

function sumBy(rows, idField, valueField) {
  const out = new Map();
  for (const r of rows) {
    const k = keyOf(r[idField], r.product_id);
    out.set(k, (out.get(k) || 0n) + dec(r[valueField]));
  }
  return out;
}

const orderLabel = (o) => (o.receipt_number ? o.receipt_number : `#${o.id}`);
const sivLabel = (d) => (d.delivery_no ? `SIV ${d.delivery_no}` : `Delivery #${d.id}`);

/**
 * Work out every count and every row from what was read. Pure, so a test can check it.
 * Returns { products: [{ id, name, sku, before, final, cases_in, stock_out, start_from,
 * start_delta }], rows: [rows to add], totals }.
 */
function buildPlan(state) {
  const orderQty = sumBy(state.orderLines, 'order_id', 'qty');
  const orderNet = sumBy(state.orderHistory, 'order_id', 'net');
  const sivQty = sumBy(state.sivLines, 'delivery_id', 'qty');
  const sivNet = sumBy(state.sivHistory, 'delivery_id', 'net');
  const startWritten = new Set(state.startRows.map((r) => Number(r.product_id)));

  // One entry per (order or SIV, product) since the start: what its own history should
  // add up to (target), what it does (existing).
  const entries = [];
  // Which products each order or SIV touches, by its lines or by its history.
  const byEntity = (maps) => {
    const out = new Map();
    for (const m of maps) {
      for (const k of m.keys()) {
        const [eid, pid] = k.split(':');
        if (!out.has(eid)) out.set(eid, new Set());
        out.get(eid).add(Number(pid));
      }
    }
    return out;
  };
  const orderProducts = byEntity([orderQty, orderNet]);
  const sivProducts = byEntity([sivQty, sivNet]);

  for (const o of state.orders) {
    const counts = o.status !== 'draft' && o.status !== 'cancelled';
    for (const pid of [...(orderProducts.get(String(o.id)) || [])].sort((a, b) => a - b)) {
      const k = keyOf(o.id, pid);
      entries.push({
        kind: 'order', id: o.id, at: o.created_at, product_id: pid, label: orderLabel(o),
        cancelled: o.status === 'cancelled',
        target: counts ? -(orderQty.get(k) || 0n) : 0n,
        existing: orderNet.get(k) || 0n,
      });
    }
  }
  for (const d of state.sivs) {
    const counts = !d.voided_at;
    for (const pid of [...(sivProducts.get(String(d.id)) || [])].sort((a, b) => a - b)) {
      const k = keyOf(d.id, pid);
      entries.push({
        kind: 'siv', id: d.id, at: d.received_at, product_id: pid, label: sivLabel(d),
        target: counts ? (sivQty.get(k) || 0n) : 0n,
        existing: sivNet.get(k) || 0n,
      });
    }
  }
  const time = (v) => (v instanceof Date ? v.getTime() : Date.parse(v));
  entries.sort((a, b) => time(a.at) - time(b.at)
    || (a.kind === b.kind ? 0 : a.kind === 'siv' ? -1 : 1)
    || a.id - b.id || a.product_id - b.product_id);

  const byProduct = new Map();
  for (const e of entries) {
    if (!byProduct.has(e.product_id)) byProduct.set(e.product_id, []);
    byProduct.get(e.product_id).push(e);
  }

  const rows = [];
  const products = [];
  const totals = {
    products: 0, cases_in: 0n, stock_out: 0n, before: 0n, final: 0n, changed: 0, rows: 0,
  };
  for (const p of state.products) {
    const pid = Number(p.id);
    const list = byProduct.get(pid) || [];
    const before = dec(p.current_stock);
    let casesIn = 0n;
    let stockOut = 0n;
    let existingSince = 0n;
    for (const e of list) {
      if (e.kind === 'siv') casesIn += e.target;
      else stockOut -= e.target;
      existingSince += e.existing;
    }
    const final = FIVE_HUNDRED + casesIn - stockOut;
    const startFrom = before - existingSince;
    const startDelta = FIVE_HUNDRED - startFrom;

    if (startDelta !== 0n || !startWritten.has(pid)) {
      rows.push({
        product_id: pid, action_type: 'manual_adjustment',
        previous_value: text(startFrom), new_value: '500', delta: text(startDelta),
        reason: START_REASON, related_order_id: null, related_delivery_id: null,
        created_at: STOCK_START,
      });
    }
    // Each order's and SIV's own row, at its own date, the running count walked from 500.
    let running = FIVE_HUNDRED;
    for (const e of list) {
      const topUp = e.target - e.existing;
      if (topUp !== 0n) {
        let actionType;
        if (e.kind === 'siv') actionType = topUp > 0n ? 'restock' : 'delivery_edit';
        else if (topUp < 0n) actionType = 'order_fulfillment';
        else actionType = e.cancelled ? 'order_cancel' : 'order_edit';
        rows.push({
          product_id: pid, action_type: actionType,
          previous_value: text(running), new_value: text(running + topUp), delta: text(topUp),
          reason: `Stock recount from Dec 7, 2026: ${e.kind === 'siv' ? `${e.label} delivered` : `Order ${e.label} saved`}`,
          related_order_id: e.kind === 'order' ? e.id : null,
          related_delivery_id: e.kind === 'siv' ? e.id : null,
          created_at: e.at,
        });
      }
      running += e.target;
    }
    if (running !== final) throw new Error(`Product ${pid}: the walk ended at ${text(running)}, not ${text(final)}`);

    products.push({
      id: pid, name: p.name, sku: p.sku,
      before: text(before), final: text(final),
      cases_in: text(casesIn), stock_out: text(stockOut),
      start_from: text(startFrom), start_delta: text(startDelta),
      changes: before !== final,
    });
    totals.products += 1;
    totals.cases_in += casesIn;
    totals.stock_out += stockOut;
    totals.before += before;
    totals.final += final;
    if (before !== final) totals.changed += 1;
  }
  totals.rows = rows.length;

  // The sum of the rows' deltas on a product must take its count from before to final.
  const added = new Map();
  for (const r of rows) added.set(r.product_id, (added.get(r.product_id) || 0n) + dec(r.delta));
  for (const p of products) {
    if (dec(p.before) + (added.get(p.id) || 0n) !== dec(p.final)) {
      throw new Error(`Product ${p.id}: the rows do not take ${p.before} to ${p.final}`);
    }
  }

  return {
    start: STOCK_START,
    products,
    rows,
    totals: {
      ...totals,
      cases_in: text(totals.cases_in), stock_out: text(totals.stock_out),
      before: text(totals.before), final: text(totals.final),
    },
  };
}

// ── Writing ───────────────────────────────────────────────────────────────────

async function insertRows(client, rows) {
  if (!rows.length) return [];
  const col = (f) => rows.map((r) => r[f]);
  const { rows: inserted } = await client.query(
    `INSERT INTO inventory_audit_logs
       (product_id, action_type, field_changed, previous_value, new_value, delta, reason,
        performed_by, related_order_id, related_delivery_id, created_at)
     SELECT t.product_id, t.action_type, 'current_stock', t.previous_value, t.new_value,
            t.delta, t.reason, NULL, t.related_order_id, t.related_delivery_id, t.created_at
       FROM unnest($1::int[], $2::text[], $3::text[], $4::text[], $5::numeric[], $6::text[],
                   $7::int[], $8::int[], $9::timestamptz[])
            WITH ORDINALITY
            AS t(product_id, action_type, previous_value, new_value, delta, reason,
                 related_order_id, related_delivery_id, created_at, n)
      ORDER BY t.n
     RETURNING id, product_id, action_type, delta::text AS delta, related_order_id,
               related_delivery_id, created_at`,
    [col('product_id'), col('action_type'), col('previous_value'), col('new_value'), col('delta'),
     col('reason'), col('related_order_id'), col('related_delivery_id'), col('created_at')]
  );
  return inserted.map((r) => ({
    ...r,
    created_at: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
  }));
}

async function setCounts(client, changes) {
  if (!changes.length) return;
  await client.query(
    `UPDATE products p
        SET current_stock = c.count, updated_at = NOW()
       FROM unnest($1::int[], $2::numeric[]) AS c(id, count)
      WHERE p.id = c.id`,
    [changes.map((c) => c.product_id), changes.map((c) => c.after)]
  );
}

/**
 * The recount. Without `write` it reads (in a read-only transaction) and returns the plan.
 * With `write` it locks, re-reads under the lock, writes, and hands the list to
 * `onList(list)` before COMMIT, so a list that cannot be written stops the run.
 */
async function runRecount({ client, write = false, onList = null }) {
  await client.query(write ? 'BEGIN' : 'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    if (write) await lockForWrite(client);
    const state = await readState(client);
    const plan = buildPlan(state);
    if (!write) {
      await client.query('ROLLBACK');
      return { plan, written: false };
    }
    const added = await insertRows(client, plan.rows);
    const countsChanged = plan.products
      .filter((p) => p.changes)
      .map((p) => ({ product_id: p.id, before: p.before, after: p.final }));
    await setCounts(client, countsChanged);
    const list = {
      tool: TOOL,
      written_at: new Date().toISOString(),
      start: STOCK_START,
      committed: true,
      rows_added: added,
      counts_changed: countsChanged,
    };
    if (onList) await onList(list);
    await client.query('COMMIT');
    return { plan, written: true, list };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  }
}

/** Undo a run from its list: append the opposite of every row it added. */
async function runUndo({ client, list, write = false }) {
  if (!list || list.tool !== TOOL || !list.committed || !Array.isArray(list.rows_added)) {
    throw new Error('That file is not a list written by a committed run of this tool');
  }
  await client.query(write ? 'BEGIN' : 'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    if (write) await lockForWrite(client);
    const ids = list.rows_added.map((r) => Number(r.id));
    const { rows: originals } = await client.query(
      `SELECT id, product_id, action_type, delta::text AS delta, related_order_id, related_delivery_id
         FROM inventory_audit_logs WHERE id = ANY($1::int[]) ORDER BY id`,
      [ids]
    );
    if (originals.length !== ids.length) {
      throw new Error(`The list names ${ids.length} rows; the database has ${originals.length} of them. Nothing was changed.`);
    }
    const { rows: done } = await client.query(
      'SELECT reason FROM inventory_audit_logs WHERE reason = ANY($1::text[])',
      [ids.map(UNDO_REASON)]
    );
    const alreadyUndone = new Set(done.map((r) => r.reason));
    const todo = originals.filter((r) => dec(r.delta) !== 0n && !alreadyUndone.has(UNDO_REASON(r.id)));

    const byProduct = new Map();
    for (const r of todo) byProduct.set(Number(r.product_id), (byProduct.get(Number(r.product_id)) || 0n) - dec(r.delta));
    const pids = [...byProduct.keys()].sort((a, b) => a - b);
    const { rows: current } = await client.query(
      'SELECT id, current_stock::text AS current_stock FROM products WHERE id = ANY($1::int[]) ORDER BY id',
      [pids]
    );
    const now = new Map(current.map((p) => [Number(p.id), dec(p.current_stock)]));
    const running = new Map(now);
    const rows = todo.map((r) => {
      const pid = Number(r.product_id);
      const prev = running.get(pid);
      const delta = -dec(r.delta);
      running.set(pid, prev + delta);
      return {
        product_id: pid, action_type: r.action_type,
        previous_value: text(prev), new_value: text(prev + delta), delta: text(delta),
        reason: UNDO_REASON(r.id), related_order_id: r.related_order_id,
        related_delivery_id: r.related_delivery_id, created_at: new Date().toISOString(),
      };
    });
    const counts = pids.map((pid) => ({
      product_id: pid, before: text(now.get(pid)), after: text(running.get(pid)),
    }));
    if (!write) {
      await client.query('ROLLBACK');
      return { written: false, rows: rows.length, skipped: originals.length - todo.length, counts };
    }
    await insertRows(client, rows);
    await setCounts(client, counts.filter((c) => c.before !== c.after));
    await client.query('COMMIT');
    return { written: true, rows: rows.length, skipped: originals.length - todo.length, counts };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  }
}

// ── The report ────────────────────────────────────────────────────────────────

function report(plan) {
  const lines = [];
  lines.push(`Stock recount from ${plan.start}: count = 500 + cases in - stock out`);
  lines.push('');
  lines.push(['product', 'sku', 'count now', 'new count', '500', 'cases in', 'stock out'].join('\t'));
  for (const p of plan.products) {
    lines.push([`${p.id} ${p.name}`, p.sku || '', p.before, p.final, '500', p.cases_in, p.stock_out].join('\t'));
  }
  const t = plan.totals;
  lines.push('');
  lines.push(`Totals: ${t.products} products; count now ${t.before}, new count ${t.final}; `
    + `500 x ${t.products}, cases in ${t.cases_in}, stock out ${t.stock_out}; `
    + `${t.changed} counts change; ${t.rows} stock-history rows to add.`);
  return lines.join('\n');
}

// ── The command line ──────────────────────────────────────────────────────────

function parseArgs(argv) {
  const out = { write: false, list: null, undo: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--write') out.write = true;
    else if (a === '--list') out.list = argv[i += 1];
    else if (a === '--undo') out.undo = argv[i += 1];
    else if (a === '--help' || a === '-h') out.help = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  return out;
}

const USAGE = `Usage:
  TARGET_DATABASE_URL=… node server/scripts/recount-stock.js                         report only
  TARGET_DATABASE_URL=… node server/scripts/recount-stock.js --write --list <file>   write
  TARGET_DATABASE_URL=… node server/scripts/recount-stock.js --undo <list file> [--write]`;

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) { console.log(USAGE); return; }
  const url = process.env.TARGET_DATABASE_URL;
  if (!url) throw new Error(`TARGET_DATABASE_URL is required.\n${USAGE}`);

  if (args.undo) {
    const list = JSON.parse(fs.readFileSync(args.undo, 'utf8'));
    const client = await connect(url);
    try {
      const out = await runUndo({ client, list, write: args.write });
      console.log(`${out.written ? 'Added' : 'Would add (nothing is written without --write)'}: ${out.rows} undo rows; ${out.skipped} rows skipped (zero or already undone).`);
      for (const c of out.counts) console.log(`  product ${c.product_id}: ${c.before} -> ${c.after}`);
    } finally {
      await client.end();
    }
    return;
  }

  if (args.write && !args.list) throw new Error(`--write needs --list <file>, where the list of every change is written.\n${USAGE}`);
  const listPath = args.list ? path.resolve(args.list) : null;
  if (listPath && fs.existsSync(listPath)) throw new Error('The --list file already exists; give a new file name.');

  const client = await connect(url);
  try {
    const out = await runRecount({
      client,
      write: args.write,
      onList: async (list) => {
        fs.writeFileSync(listPath, `${JSON.stringify(list, null, 2)}\n`, { flag: 'wx' });
      },
    });
    console.log(report(out.plan));
    if (out.written) {
      console.log(`\nWritten. ${out.list.rows_added.length} stock-history rows added, ${out.list.counts_changed.length} counts changed. The list: ${listPath}`);
    } else {
      console.log('\nNothing was written (report only; --write to write).');
    }
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}

module.exports = {
  TOOL, START_REASON, buildPlan, readState, runRecount, runUndo, report, connect, dec, text,
};
