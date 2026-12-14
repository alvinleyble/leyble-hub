#!/usr/bin/env node
// Load the owner's unconfirmed article pairs as SUGGESTIONS (migration 069).
//
//   node server/scripts/load-article-suggestions.js <sheet.csv> --database-url <url>
//   DATABASE_URL=<url> node server/scripts/load-article-suggestions.js <sheet.csv>
//
// The sheet is the owner's own matcode list, exported as CSV, read from the path given.
// It is never copied into the repository: real article numbers do not go there.
//
// Its shape: a byte-order mark; three sections, each a title row then a header row
// (Matcode, Material Description, Product Name, Shortcut, Note) then its rows. Only the
// first two sections hold pairs; the third lists articles the store does not sell and
// is not read. A row is loaded only when its Note contains "From picture, not
// confirmed", as a suggestion for the product whose `sku` equals its Shortcut.
//
// It never writes a confirmed pair and never overwrites one: an article already paired
// is skipped. A row with an empty or unknown Shortcut is skipped and reported. Running
// it twice changes nothing the second time. It prints what it did, row by row.
//
// It refuses to run without a database URL given explicitly, on the command line or in
// the environment (no .env file is read), and never prints that URL.

const fs = require('node:fs');
const path = require('node:path');
const { articleText, articleKey } = require('../src/lib/sivTotals');

const UNCONFIRMED = 'from picture, not confirmed';
const NOTE = 'From the owner\'s list — read from a picture, not confirmed';
const PAIR_SECTIONS = 2;

/** CSV text → rows of cells. Quotes, doubled quotes, commas and newlines in quotes. */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const src = String(text).replace(/^﻿/, '');
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i += 1;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const norm = (v) => String(v ?? '').trim();
const isHeader = (row) => norm(row[0]).toLowerCase() === 'matcode';
const isBlank = (row) => row.every((c) => norm(c) === '');

/**
 * The sheet's pair rows: the rows of its first two sections, each read by its header.
 * @returns {{ rows: Array<{line:number, section:number, matcode:string, description:string,
 *   productName:string, shortcut:string, note:string}>, sections:number }}
 */
function readSheet(text) {
  const all = parseCsv(text);
  const headers = all.map((r, i) => (isHeader(r) ? i : -1)).filter((i) => i >= 0);
  if (!headers.length) throw new Error('No header row (Matcode, Material Description, Product Name, Shortcut, Note) found');
  const rows = [];
  headers.slice(0, PAIR_SECTIONS).forEach((h, s) => {
    const col = Object.fromEntries(all[h].map((name, i) => [norm(name).toLowerCase(), i]));
    for (const need of ['matcode', 'shortcut', 'note']) {
      if (col[need] === undefined) throw new Error(`Section ${s + 1}: no "${need}" column`);
    }
    // The section ends at the next section's title row (the row above its header).
    const end = s + 1 < headers.length ? headers[s + 1] - 1 : all.length;
    for (let i = h + 1; i < end; i += 1) {
      const r = all[i];
      if (isBlank(r)) continue;
      const at = (name) => (col[name] === undefined ? '' : norm(r[col[name]]));
      rows.push({
        line: i + 1,
        section: s + 1,
        matcode: at('matcode'),
        description: at('material description'),
        productName: at('product name'),
        shortcut: at('shortcut'),
        note: at('note'),
      });
    }
  });
  return { rows, sections: headers.length };
}

/**
 * Load the sheet's unconfirmed pairs as suggestions, in one transaction.
 * @param {string} text  the sheet's CSV text
 * @param {{ query: Function }} client  a connected pg client
 * @returns {Promise<{ loaded:object[], unchanged:object[], updated:object[], skipped:object[], confirmed:number, sections:number }>}
 */
async function loadSuggestions(text, client) {
  const { rows, sections } = readSheet(text);
  const out = { loaded: [], updated: [], unchanged: [], skipped: [], confirmed: 0, sections };
  const candidates = [];
  for (const r of rows) {
    if (!r.note.toLowerCase().includes(UNCONFIRMED)) { out.confirmed += 1; continue; }
    const key = articleKey(r.matcode);
    if (!key) { out.skipped.push({ ...r, why: 'no Matcode' }); continue; }
    if (!r.shortcut) { out.skipped.push({ ...r, why: 'empty Shortcut' }); continue; }
    candidates.push({ ...r, key });
  }

  await client.query('BEGIN');
  try {
    const shortcuts = [...new Set(candidates.map((r) => r.shortcut))];
    const keys = [...new Set(candidates.map((r) => r.key))];
    const [{ rows: products }, { rows: paired }, { rows: held }] = await Promise.all([
      client.query('SELECT id, sku, name FROM products WHERE sku = ANY($1::text[])', [shortcuts]),
      client.query('SELECT article_key FROM supplier_article_matches WHERE article_key = ANY($1::text[])', [keys]),
      client.query('SELECT article_key, product_id, description FROM supplier_article_suggestions WHERE article_key = ANY($1::text[])', [keys]),
    ]);
    const bySku = new Map();
    for (const p of products) bySku.set(p.sku, [...(bySku.get(p.sku) || []), p]);
    const pairedKeys = new Set(paired.map((p) => p.article_key));
    const heldByKey = new Map(held.map((h) => [h.article_key, h]));
    const seen = new Set();

    for (const r of candidates) {
      const matched = bySku.get(r.shortcut) || [];
      if (matched.length !== 1) {
        out.skipped.push({ ...r, why: matched.length ? `Shortcut ${r.shortcut} names more than one product` : `no product with code ${r.shortcut}` });
        continue;
      }
      if (pairedKeys.has(r.key)) { out.skipped.push({ ...r, why: 'already paired (confirmed); left alone' }); continue; }
      if (seen.has(r.key)) { out.skipped.push({ ...r, why: 'the same Matcode is on an earlier row' }); continue; }
      seen.add(r.key);
      const product = matched[0];
      const was = heldByKey.get(r.key);
      const description = r.description || null;
      if (was && Number(was.product_id) === product.id && (was.description || null) === description) {
        out.unchanged.push({ ...r, product });
        continue;
      }
      await client.query(
        `INSERT INTO supplier_article_suggestions (article_key, article_no, description, product_id, note)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (article_key) DO UPDATE SET
           article_no = EXCLUDED.article_no, description = EXCLUDED.description,
           product_id = EXCLUDED.product_id, note = EXCLUDED.note`,
        [r.key, articleText(r.matcode), description, product.id, NOTE]
      );
      (was ? out.updated : out.loaded).push({ ...r, product });
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  }
  return out;
}

function report(result, log = console.log) {
  const row = (r) => `  line ${r.line}: ${r.matcode || '(blank)'}${r.description ? ` ${r.description}` : ''}`;
  log(`Read ${result.sections} section(s); the first ${Math.min(PAIR_SECTIONS, result.sections)} hold pairs.`);
  log(`Rows not marked "From picture, not confirmed" (left alone): ${result.confirmed}`);
  log(`Loaded as suggestions: ${result.loaded.length}`);
  for (const r of result.loaded) log(`${row(r)} → ${r.product.sku} · ${r.product.name}`);
  if (result.updated.length) {
    log(`Suggestion changed to the sheet's product: ${result.updated.length}`);
    for (const r of result.updated) log(`${row(r)} → ${r.product.sku} · ${r.product.name}`);
  }
  log(`Already suggested, unchanged: ${result.unchanged.length}`);
  log(`Skipped: ${result.skipped.length}`);
  for (const r of result.skipped) log(`${row(r)} — ${r.why}`);
}

/** Never let the URL reach the terminal, whatever an error message carries. */
function scrub(message, url) {
  let m = String(message || '');
  if (url) {
    m = m.split(url).join('<database URL>');
    try {
      const u = new URL(url);
      for (const part of [u.password, u.username, u.host, u.hostname]) {
        if (part && part.length > 2) m = m.split(part).join('<hidden>');
      }
    } catch { /* not a URL: nothing more to hide */ }
  }
  return m;
}

function parseArgs(argv) {
  const args = { sheet: null, url: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--database-url') { args.url = argv[i + 1] || null; i += 1; } else if (a.startsWith('--database-url=')) args.url = a.slice('--database-url='.length);
    else if (!args.sheet) args.sheet = a;
  }
  return args;
}

async function main(argv = process.argv.slice(2), env = process.env) {
  const args = parseArgs(argv);
  const url = args.url || env.DATABASE_URL || null;
  if (!args.sheet) {
    console.error('Usage: node server/scripts/load-article-suggestions.js <sheet.csv> --database-url <url>');
    return 2;
  }
  if (!url) {
    console.error('Refused: give the database explicitly, with --database-url <url> or DATABASE_URL in the environment.');
    return 2;
  }
  let text;
  try {
    text = fs.readFileSync(path.resolve(args.sheet), 'utf8');
  } catch (err) {
    console.error(`Cannot read the sheet: ${err.code || err.message}`);
    return 1;
  }
  const { Client } = require('pg');
  let host = '';
  try { host = new URL(url).hostname; } catch { /* left to pg to refuse */ }
  const local = !host || host === 'localhost' || host === '127.0.0.1';
  const client = new Client({ connectionString: url, ssl: local ? false : { rejectUnauthorized: false } });
  try {
    await client.connect();
    report(await loadSuggestions(text, client));
    return 0;
  } catch (err) {
    console.error(`Failed: ${scrub(err.message, url)}`);
    return 1;
  } finally {
    await client.end().catch(() => {});
  }
}

if (require.main === module) {
  main().then((code) => { process.exitCode = code; });
}

module.exports = { parseCsv, readSheet, loadSuggestions, report, scrub, main, UNCONFIRMED };
