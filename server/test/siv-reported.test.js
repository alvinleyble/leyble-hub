// "Reported" on an SIV that differs from the AR (migration 070): POST
// /incoming/:id/reported records when the Report button was tapped, the day only moves
// forward, and the list by SIV and the SIV itself carry it to every device.
//
// Every Delivery No., date and amount here is invented.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');

process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://localhost/leyble_hub';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-jwt-secret-key-32-chars-minimum!!';

describe('POST /incoming/:id/reported', () => {
  const db = require('../src/db');
  const incomingRoutes = require('../src/routes/incoming');

  const stamp = String(Date.now() % 100000).padStart(5, '0');
  const dn = (n) => `6${stamp}${String(n).padStart(3, '0')}`;
  const deliveryIds = [];
  let userId;
  let server;
  let baseUrl;
  let token;

  async function siv(n, { voided = false } = {}) {
    const { rows: [d] } = await db.query(
      `INSERT INTO supplier_deliveries (supplier_name, delivery_no, received_at, payment_terms_days, printed_total, voided_at)
       VALUES ('Coca-Cola', $1, '2026-12-01T00:00:00+08:00', 10, 1000.00, CASE WHEN $2 THEN NOW() END)
       RETURNING id`, [dn(n), voided]);
    deliveryIds.push(d.id);
    return d.id;
  }

  before(async () => {
    const { rows: [u] } = await db.query(
      `SELECT id, email, full_name, role FROM users WHERE email = 'alvin@leyblestore.com' LIMIT 1`);
    userId = u.id;
    token = jwt.sign({ id: u.id, email: u.email, role: u.role, full_name: u.full_name }, process.env.JWT_SECRET);
    const app = express();
    app.use(cookieParser());
    app.use(express.json());
    app.use('/api/v1/incoming', incomingRoutes);
    app.use((err, req, res, next) => res.status(err.status || 500).json({ error: err.message })); // eslint-disable-line no-unused-vars
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    baseUrl = `http://localhost:${server.address().port}/api/v1`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await db.query("DELETE FROM activity_logs WHERE entity_type = 'delivery' AND entity_id = ANY($1::int[])", [deliveryIds]);
    await db.query('DELETE FROM supplier_deliveries WHERE id = ANY($1::int[])', [deliveryIds]);
  });

  const report = (id, body = {}) => fetch(`${baseUrl}/incoming/${id}/reported`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const get = (p) => fetch(`${baseUrl}${p}`, { headers: { Authorization: `Bearer ${token}` } });
  const reportedLogs = async (id) => (await db.query(
    "SELECT summary FROM activity_logs WHERE entity_type = 'delivery' AND entity_id = $1 AND action = 'reported'", [id])).rows;

  it('records the time of the tap and who tapped, kept in the SIV\'s history', async () => {
    const id = await siv(1);
    const res = await report(id, { reported_at: '2026-12-15T02:30:00.000Z', request_key: 'k-1' });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.id, id);
    assert.equal(new Date(body.reported_at).toISOString(), '2026-12-15T02:30:00.000Z');
    assert.equal(body.reported_by, userId);
    assert.equal(body.reported_by_name, 'Admin');
    const logs = await reportedLogs(id);
    assert.equal(logs.length, 1);
    assert.match(logs[0].summary, new RegExp(`SIV ${dn(1)}`));
  });

  it('without a time, the server\'s clock', async () => {
    const id = await siv(2);
    const before = Date.now();
    const body = await (await report(id)).json();
    assert.ok(Date.parse(body.reported_at) >= before - 5000);
  });

  it('a later tap moves the day forward; an older one, or a resend, changes nothing', async () => {
    const id = await siv(3);
    await report(id, { reported_at: '2026-12-10T02:30:00.000Z' });
    const later = await (await report(id, { reported_at: '2026-12-12T01:00:00.000Z' })).json();
    assert.equal(new Date(later.reported_at).toISOString(), '2026-12-12T01:00:00.000Z');
    // A report queued offline on another device, sent after the newer one.
    const older = await (await report(id, { reported_at: '2026-12-11T01:00:00.000Z' })).json();
    assert.equal(new Date(older.reported_at).toISOString(), '2026-12-12T01:00:00.000Z', 'the newer one stands');
    // The outbox resending the same record.
    const again = await (await report(id, { reported_at: '2026-12-12T01:00:00.000Z' })).json();
    assert.equal(new Date(again.reported_at).toISOString(), '2026-12-12T01:00:00.000Z');
    assert.equal((await reportedLogs(id)).length, 2, 'only the two taps that moved it are in the history');
  });

  it('never later than the server\'s clock', async () => {
    const id = await siv(4);
    const body = await (await report(id, { reported_at: '2099-01-01T00:00:00.000Z' })).json();
    assert.ok(Date.parse(body.reported_at) <= Date.now() + 1000);
  });

  it('refuses a voided SIV, a missing one and a time that is not one', async () => {
    const voided = await siv(5, { voided: true });
    assert.equal((await report(voided)).status, 404);
    assert.equal((await report(999999999)).status, 404);
    assert.equal((await report('abc')).status, 404);
    const id = await siv(6);
    assert.equal((await report(id, { reported_at: 'yesterday-ish' })).status, 400);
    const { rows: [row] } = await db.query('SELECT reported_at FROM supplier_deliveries WHERE id = $1', [id]);
    assert.equal(row.reported_at, null);
  });

  it('the list by SIV and the SIV itself carry it, so every device shows it', async () => {
    const id = await siv(7);
    const listed = (await (await get('/incoming/sivs')).json()).find((r) => r.id === id);
    assert.equal(listed.reported_at, null, 'never reported');
    await report(id, { reported_at: '2026-12-15T02:30:00.000Z' });
    const after = (await (await get('/incoming/sivs')).json()).find((r) => r.id === id);
    assert.equal(new Date(after.reported_at).toISOString(), '2026-12-15T02:30:00.000Z');
    const one = await (await get(`/incoming/${id}`)).json();
    assert.equal(new Date(one.reported_at).toISOString(), '2026-12-15T02:30:00.000Z');
    assert.ok(one.history.some((h) => h.kind === 'change' && h.action === 'reported'));
  });
});
