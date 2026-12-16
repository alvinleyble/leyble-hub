const express = require('express');
const db = require('../db');
const { requireAuth } = require('../middleware/auth');
const { computeSalesDashboard } = require('../lib/salesDashboard');
const { loadArDashboard } = require('../lib/arDashboard');

const router = express.Router();
router.use(requireAuth);

// GET /api/v1/dashboard — sales and products (captain's grill, 2026-11-09). Every
// figure, and the definition of a sale behind it, is in lib/salesDashboard.js. Open
// to every signed-in account, as before. `?month=YYYY-MM` picks the month the daily
// chart, best sellers and slow movers describe (default: this month); a month before
// sales were counted, or one not yet started, is a 400.
router.get('/', async (req, res, next) => {
  try {
    const [sales, { rows: lowStock }] = await Promise.all([
      computeSalesDashboard(db, { month: req.query.month }),
      // Low stock warning (≤ 10 units) — the one panel kept from the old Dashboard.
      db.query(
        `SELECT id, name, category, unit, current_stock
         FROM products
         WHERE current_stock <= 10 AND is_active = TRUE
         ORDER BY current_stock ASC`
      ),
    ]);
    res.json({ ...sales, low_stock: lowStock });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/dashboard/ar — the AR tab (lib/arDashboard.js): what the AR asks, what to
// pay by the paying week's last banking day, past due, and billed and paid by week. Its
// own read, apart from GET / so paging the Sales months never reads the AR again; the
// client asks for it on every Dashboard load, since the tab button carries its badge.
router.get('/ar', async (req, res, next) => {
  try {
    res.json(await loadArDashboard(db));
  } catch (err) {
    next(err);
  }
});

module.exports = router;
