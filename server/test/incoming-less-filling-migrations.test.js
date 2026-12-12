// Migrations 057 and 058. 057: the two usual sizes of empties are remembered ahead — Kasalo at 124.00
// a case and 8z at 90.00 a case — so nobody types them as a new size. Added only when
// absent, never overwritten, and a second run changes nothing.
//
// Proved inside one transaction that is rolled back: the sizes are taken out, the
// migration runs twice, then a size someone already remembered under one of the names
// (with another rate) meets the migration and keeps its rate.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://localhost/leyble_hub';

const db = require('../src/db');

const M057 = fs.readFileSync(path.join(__dirname, '../db/migrations/057_seed_empty_sizes.sql'), 'utf8');
const M058 = fs.readFileSync(path.join(__dirname, '../db/migrations/058_cancel_reason_optional.sql'), 'utf8');

const sizes = async (client) => (await client.query(
  `SELECT name_key, name, deposit_per_case::text AS deposit FROM supplier_empty_sizes
    WHERE name_key IN ('kasalo', '8z') ORDER BY name_key`
)).rows;

describe('Migration 057: the usual empties sizes', () => {
  it('adds Kasalo 124.00 and 8z 90.00 once; a second run adds nothing', async () => {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query(`DELETE FROM supplier_empty_sizes WHERE name_key IN ('kasalo', '8z')`);
      const others = (await client.query('SELECT COUNT(*)::int AS n FROM supplier_empty_sizes')).rows[0].n;

      await client.query(M057);
      assert.deepEqual(await sizes(client), [
        { name_key: '8z', name: '8z', deposit: '90.00' },
        { name_key: 'kasalo', name: 'Kasalo', deposit: '124.00' },
      ]);
      await client.query(M057);
      assert.equal((await sizes(client)).length, 2, 'no second row on a second run');
      const total = (await client.query('SELECT COUNT(*)::int AS n FROM supplier_empty_sizes')).rows[0].n;
      assert.equal(total, others + 2, 'no other size is touched');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('leaves a size already remembered under one of the names alone', async () => {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query(`DELETE FROM supplier_empty_sizes WHERE name_key IN ('kasalo', '8z')`);
      await client.query(
        `INSERT INTO supplier_empty_sizes (name_key, name, deposit_per_case) VALUES ('kasalo', 'KASALO', 150.00)`
      );
      await client.query(M057);
      assert.deepEqual(await sizes(client), [
        { name_key: '8z', name: '8z', deposit: '90.00' },
        { name_key: 'kasalo', name: 'KASALO', deposit: '150.00' },
      ]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});

describe('Migration 058: a Cancelled case needs no reason', () => {
  it('lets a Cancelled line have no reason, still refuses an unknown one, and runs twice', async () => {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query(M058);
      await client.query(M058);
      const { rows: [{ def }] } = await client.query(
        `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'supplier_delivery_items_cancel_reason'`
      );
      assert.doesNotMatch(def, /cancelled_cases/, 'the reason is no longer required');
      assert.match(def, /wrong_item/, 'a reason given must still be one of the four');
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
