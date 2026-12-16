const express = require('express');
const db = require('../db');
const { logActivity } = require('../lib/activityLog');
const { articleText, articleKey } = require('../lib/sivTotals');

// Coca-Cola's price history, read from what SIV entry already stores (migrations 053,
// 054). Nothing here is typed in: every point is an SIV item, and Our price over time is
// the `price_change` rows the product edit and the batch price update already write.
//
// The server hands over the stored rows and nothing worked out. Which items are price
// points, which are free goods, what "last time" is and whether a price went up or down
// is one pure module on the client (client/src/utils/priceHistory.js), so the list, the
// product's graph and the mark beside an SIV line can never disagree with each other.
//
// Mounted by routes/incoming.js above its GET /:id, which would otherwise read
// "articles" as an SIV id. Every route sits behind incoming.js's requireAuth; like every
// other route in this app, any signed-in account may use it (users.role authorizes
// nothing).

const router = express.Router();

// The SIV items a price history is built from: live SIVs only (a voided SIV is left
// out; a corrected one already holds its corrected values, since a correction rewrites
// its lines), and only lines entered as SIV lines (`cases` set). An entry from before
// SIV entry has no article number and no printed price, so it is not a point.
const ITEM_COLUMNS = `
  sdi.id AS item_id, sdi.delivery_id, sd.delivery_no, sd.received_at, sd.truckload_id,
  sdi.article_no, sdi.description, sdi.product_id, sdi.cases, sdi.unit_cost, sdi.discount_per_case,
  p.name AS product_name, p.sku`;
const ITEM_FROM = `
  FROM supplier_delivery_items sdi
  JOIN supplier_deliveries sd ON sd.id = sdi.delivery_id
  JOIN products p ON p.id = sdi.product_id
  WHERE sd.voided_at IS NULL AND sdi.cases IS NOT NULL AND sdi.unit_cost IS NOT NULL`;

// The same key a pair is kept under (sivTotals.js articleKey), so an item and its pair meet.
const withKey = (r) => ({ ...r, article_key: articleKey(r.article_no) });

const MATCH_SELECT = `
  SELECT m.article_key, m.article_no, m.description, m.product_id, m.updated_at,
         p.name AS product_name, p.sku, p.unit, p.is_active, u.full_name AS updated_by_name
  FROM supplier_article_matches m
  JOIN products p ON p.id = m.product_id
  LEFT JOIN users u ON u.id = m.updated_by`;

// GET /api/v1/incoming/articles — every Coca-Cola article ever entered or paired: the
// SIV items carrying an article number, and every remembered pair.
router.get('/articles', async (req, res, next) => {
  try {
    const [{ rows: items }, { rows: matches }] = await Promise.all([
      db.query(
        `SELECT ${ITEM_COLUMNS} ${ITEM_FROM}
           AND NULLIF(BTRIM(sdi.article_no), '') IS NOT NULL
         ORDER BY sd.received_at, sd.id, sdi.id`
      ),
      db.query(`${MATCH_SELECT} ORDER BY m.article_key`),
    ]);
    res.json({ items: items.map(withKey), matches });
  } catch (err) {
    next(err);
  }
});

// GET /api/v1/incoming/price-history/products/:id — one product's price history: the SIV
// items entered under it, whatever article they carried (a pair changed later does not
// move them), and every change to its own listed price.
router.get('/price-history/products/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid product id' });
    const { rows: [product] } = await db.query(
      'SELECT id, name, sku, unit, base_wholesale_price, created_at FROM products WHERE id = $1',
      [id]
    );
    if (!product) return res.status(404).json({ error: 'Product not found' });
    const [{ rows: items }, { rows: priceChanges }] = await Promise.all([
      db.query(
        `SELECT ${ITEM_COLUMNS} ${ITEM_FROM} AND sdi.product_id = $1
         ORDER BY sd.received_at, sd.id, sdi.id`,
        [id]
      ),
      db.query(
        `SELECT ial.id, ial.previous_value, ial.new_value, ial.created_at,
                u.full_name AS performed_by_name
         FROM inventory_audit_logs ial
         LEFT JOIN users u ON u.id = ial.performed_by
         WHERE ial.product_id = $1 AND ial.action_type = 'price_change'
           AND ial.field_changed = 'base_wholesale_price'
         ORDER BY ial.created_at, ial.id`,
        [id]
      ),
    ]);
    res.json({ product, items: items.map(withKey), price_changes: priceChanges });
  } catch (err) {
    next(err);
  }
});

const productLabel = (p) => (p ? (p.sku ? `${p.sku} · ${p.name}` : p.name) : 'a product');

// The pair before a change, with its product's name, or null.
async function currentPair(runner, key) {
  const { rows: [row] } = await runner.query(`${MATCH_SELECT} WHERE m.article_key = $1`, [key]);
  return row || null;
}

// Who changed a pair and when goes where the project keeps such changes: the change log
// (activity_logs), against each product the change touched.
async function logPairChange(runner, { productId, summary, userId }) {
  await logActivity(runner, {
    entityType: 'product', entityId: productId, action: 'edited', summary, performedBy: userId,
  });
}

const articleName = (articleNo, description) =>
  `Coca-Cola article ${articleNo}${description ? ` (${description})` : ''}`;

// PUT /api/v1/incoming/article-matches/:articleNo — pair an article, or change its pair.
// Applies to SIVs entered afterwards; an SIV already entered keeps the product its stock
// went to. Registered here, ahead of incoming.js's own handler for this path, so the
// change is kept in the change log.
router.put('/article-matches/:articleNo', async (req, res, next) => {
  const key = articleKey(req.params.articleNo);
  const productId = Number(req.body?.product_id);
  if (!key) return res.status(400).json({ error: 'Article number is required' });
  if (!Number.isInteger(productId) || productId <= 0) {
    return res.status(400).json({ error: 'product_id is required' });
  }
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const { rows: [product] } = await client.query(
      'SELECT id, name, sku FROM products WHERE id = $1', [productId]
    );
    if (!product) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Product not found' });
    }
    // Locks the pair's row (if any) so two people changing it at once are kept in order.
    await client.query('SELECT 1 FROM supplier_article_matches WHERE article_key = $1 FOR UPDATE', [key]);
    const before = await currentPair(client, key);
    const description = typeof req.body?.description === 'string' && req.body.description.trim()
      ? req.body.description.trim() : null;
    const articleNo = articleText(String(req.params.articleNo));

    await client.query(
      `INSERT INTO supplier_article_matches
         (article_key, article_no, description, product_id, created_by, updated_by)
       VALUES ($1, $2, $3, $4, $5, $5)
       ON CONFLICT (article_key) DO UPDATE SET
         product_id = EXCLUDED.product_id,
         description = COALESCE(EXCLUDED.description, supplier_article_matches.description),
         updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
      [key, articleNo, description, productId, req.user.id]
    );
    // Paired by a person now: no longer a suggestion (migration 069).
    await client.query('DELETE FROM supplier_article_suggestions WHERE article_key = $1', [key]);

    if (!before || Number(before.product_id) !== productId) {
      const name = articleName(before?.article_no || articleNo, description || before?.description);
      const was = before ? `, was ${productLabel(before)}` : '';
      await logPairChange(client, {
        productId,
        summary: `${name} paired with ${productLabel(product)}${was}. SIVs already entered are unchanged.`,
        userId: req.user.id,
      });
      if (before) {
        await logPairChange(client, {
          productId: Number(before.product_id),
          summary: `${name} is no longer paired with ${productLabel(before)}; now ${productLabel(product)}. SIVs already entered are unchanged.`,
          userId: req.user.id,
        });
      }
    }
    await client.query('COMMIT');
    res.json(await currentPair(db, key));
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    next(err);
  } finally {
    client.release();
  }
});

// DELETE /api/v1/incoming/article-matches/:articleNo — remove a pair. The next SIV with
// this article asks again which of our products it is. Nothing already entered moves.
router.delete('/article-matches/:articleNo', async (req, res, next) => {
  const key = articleKey(req.params.articleNo);
  if (!key) return res.status(400).json({ error: 'Article number is required' });
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT 1 FROM supplier_article_matches WHERE article_key = $1 FOR UPDATE', [key]);
    const before = await currentPair(client, key);
    if (!before) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'This article is not paired' });
    }
    await client.query('DELETE FROM supplier_article_matches WHERE article_key = $1', [key]);
    await logPairChange(client, {
      productId: Number(before.product_id),
      summary: `${articleName(before.article_no, before.description)} is no longer paired with ${productLabel(before)}. SIVs already entered are unchanged.`,
      userId: req.user.id,
    });
    await client.query('COMMIT');
    res.status(204).end();
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    next(err);
  } finally {
    client.release();
  }
});

module.exports = router;
