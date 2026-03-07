const express = require('express');
const multer = require('multer');
const path = require('path');
const db = require('../database');
const router = express.Router();

const storage = multer.diskStorage({
  destination: path.join(__dirname, '..', 'uploads'),
  filename: (req, file, cb) => {
    const uniqueName = Date.now() + '-' + file.originalname.replace(/[^a-zA-Z0-9.]/g, '_');
    cb(null, uniqueName);
  }
});
const upload = multer({ storage, limits: { fileSize: 5 * 1024 * 1024 } });

function requireAuth(req, res, next) {
  if (!req.session.user) return res.redirect('/auth/login');
  next();
}

router.use(requireAuth);

// Dashboard
router.get('/', (req, res) => {
  const products = db.prepare('SELECT p.*, c.name as category_name FROM products p JOIN categories c ON p.category_id = c.id ORDER BY c.sort_order, p.name').all();
  const orders = db.prepare('SELECT * FROM orders ORDER BY created_at DESC LIMIT 20').all();
  const stats = {
    totalProducts: db.prepare('SELECT COUNT(*) as count FROM products').get().count,
    activeProducts: db.prepare('SELECT COUNT(*) as count FROM products WHERE active = 1').get().count,
    pendingOrders: db.prepare("SELECT COUNT(*) as count FROM orders WHERE status = 'pending'").get().count,
    totalOrders: db.prepare('SELECT COUNT(*) as count FROM orders').get().count,
  };
  res.render('admin/dashboard', { products, orders, stats });
});

// Inventory management
router.get('/inventory', (req, res) => {
  const products = db.prepare('SELECT p.*, c.name as category_name FROM products p JOIN categories c ON p.category_id = c.id ORDER BY c.sort_order, p.name').all();
  const categories = db.prepare('SELECT * FROM categories ORDER BY sort_order').all();
  const success = req.query.success ? 'Inventory updated!' : null;
  res.render('admin/inventory', { products, categories, success, error: null });
});

router.post('/inventory/quick-update', (req, res) => {
  const products = db.prepare('SELECT p.*, c.shared_stock FROM products p JOIN categories c ON p.category_id = c.id').all();
  const categories = db.prepare('SELECT * FROM categories').all();

  const updateProduct = db.prepare('UPDATE products SET price = ?, active = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?');
  const updateProductStock = db.prepare('UPDATE products SET quantity_available = ?, price = ?, active = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?');
  const updatePoolStock = db.prepare('UPDATE categories SET shared_stock = ? WHERE id = ?');

  const transaction = db.transaction(() => {
    // Update pool stocks
    for (const cat of categories) {
      const poolVal = req.body[`pool_${cat.id}`];
      if (poolVal !== undefined && cat.shared_stock !== null) {
        updatePoolStock.run(parseInt(poolVal, 10), cat.id);
      }
    }

    // Update product prices and active status (and stock for non-pooled products)
    for (const product of products) {
      const price = req.body[`price_${product.id}`];
      const active = req.body[`active_${product.id}`];
      if (product.shared_stock !== null) {
        // Pooled product: only update price and active, stock comes from pool
        if (price !== undefined) {
          updateProduct.run(parseFloat(price), active ? 1 : 0, product.id);
        }
      } else {
        // Non-pooled: update stock too
        const qty = req.body[`qty_${product.id}`];
        if (qty !== undefined) {
          updateProductStock.run(parseInt(qty, 10), parseFloat(price), active ? 1 : 0, product.id);
        }
      }
    }
  });
  transaction();

  res.redirect('/admin/inventory?success=1');
});

// Add product
router.get('/products/new', (req, res) => {
  const categories = db.prepare('SELECT * FROM categories ORDER BY sort_order').all();
  res.render('admin/product-form', { product: null, categories, error: null });
});

router.post('/products', upload.single('image'), (req, res) => {
  const { name, category_id, description, price, unit, unit_size, quantity_available } = req.body;
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
  const image_path = req.file ? `/uploads/${req.file.filename}` : null;

  try {
    db.prepare('INSERT INTO products (category_id, name, slug, description, price, unit, unit_size, quantity_available, image_path) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(parseInt(category_id, 10), name, slug, description, parseFloat(price), unit, parseInt(unit_size || '1', 10), parseInt(quantity_available || '0', 10), image_path);
    res.redirect('/admin/inventory');
  } catch (err) {
    const categories = db.prepare('SELECT * FROM categories ORDER BY sort_order').all();
    res.render('admin/product-form', { product: req.body, categories, error: err.message });
  }
});

// Edit product
router.get('/products/:id/edit', (req, res) => {
  const product = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);
  if (!product) return res.redirect('/admin/inventory');
  const categories = db.prepare('SELECT * FROM categories ORDER BY sort_order').all();
  res.render('admin/product-form', { product, categories, error: null });
});

router.post('/products/:id', upload.single('image'), (req, res) => {
  const { name, category_id, description, price, unit, unit_size, quantity_available, active } = req.body;
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
  const image_path = req.file ? `/uploads/${req.file.filename}` : undefined;

  try {
    if (image_path) {
      db.prepare('UPDATE products SET category_id=?, name=?, slug=?, description=?, price=?, unit=?, unit_size=?, quantity_available=?, image_path=?, active=?, updated_at=CURRENT_TIMESTAMP WHERE id=?')
        .run(parseInt(category_id, 10), name, slug, description, parseFloat(price), unit, parseInt(unit_size || '1', 10), parseInt(quantity_available || '0', 10), image_path, active ? 1 : 0, req.params.id);
    } else {
      db.prepare('UPDATE products SET category_id=?, name=?, slug=?, description=?, price=?, unit=?, unit_size=?, quantity_available=?, active=?, updated_at=CURRENT_TIMESTAMP WHERE id=?')
        .run(parseInt(category_id, 10), name, slug, description, parseFloat(price), unit, parseInt(unit_size || '1', 10), parseInt(quantity_available || '0', 10), active ? 1 : 0, req.params.id);
    }
    res.redirect('/admin/inventory');
  } catch (err) {
    const categories = db.prepare('SELECT * FROM categories ORDER BY sort_order').all();
    res.render('admin/product-form', { product: { ...req.body, id: req.params.id }, categories, error: err.message });
  }
});

// Delete product
router.post('/products/:id/delete', (req, res) => {
  db.prepare('DELETE FROM products WHERE id = ?').run(req.params.id);
  res.redirect('/admin/inventory');
});

// Orders
router.get('/orders', (req, res) => {
  const orders = db.prepare('SELECT * FROM orders ORDER BY created_at DESC').all();
  res.render('admin/orders', { orders });
});

router.get('/orders/:id', (req, res) => {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id);
  if (!order) return res.redirect('/admin/orders');
  const items = db.prepare('SELECT oi.*, p.name as product_name FROM order_items oi JOIN products p ON oi.product_id = p.id WHERE oi.order_id = ?').all(order.id);
  res.render('admin/order-detail', { order, items });
});

router.post('/orders/:id/status', (req, res) => {
  db.prepare('UPDATE orders SET status = ? WHERE id = ?').run(req.body.status, req.params.id);
  res.redirect(`/admin/orders/${req.params.id}`);
});

// Egg production log
router.get('/egg-log', (req, res) => {
  const logs = db.prepare('SELECT * FROM egg_log ORDER BY date DESC LIMIT 30').all();
  const today = new Date().toISOString().split('T')[0];
  const todayLog = db.prepare('SELECT * FROM egg_log WHERE date = ?').get(today);

  // Stats
  const last7 = db.prepare("SELECT SUM(eggs_collected) as total FROM egg_log WHERE date >= date('now', '-7 days')").get();
  const last30 = db.prepare("SELECT SUM(eggs_collected) as total FROM egg_log WHERE date >= date('now', '-30 days')").get();
  const avgDaily = db.prepare("SELECT AVG(eggs_collected) as avg FROM egg_log WHERE date >= date('now', '-30 days')").get();

  // Upcoming future orders (not completed/cancelled)
  const futureOrders = db.prepare("SELECT o.*, GROUP_CONCAT(p.name || ' x' || oi.quantity) as items_summary FROM orders o JOIN order_items oi ON o.id = oi.order_id JOIN products p ON oi.product_id = p.id WHERE o.order_type = 'future_order' AND o.status NOT IN ('completed', 'cancelled') GROUP BY o.id ORDER BY o.pickup_date").all();

  // Eggs committed to future orders
  const committed = db.prepare("SELECT SUM(oi.quantity * p.unit_size) as total FROM order_items oi JOIN orders o ON oi.order_id = o.id JOIN products p ON oi.product_id = p.id WHERE o.order_type = 'future_order' AND o.status NOT IN ('completed', 'cancelled') AND p.category_id = (SELECT id FROM categories WHERE slug = 'eggs')").get();

  const eggsCat = db.prepare("SELECT shared_stock FROM categories WHERE slug = 'eggs'").get();

  res.render('admin/egg-log', {
    logs,
    today,
    todayLog,
    stats: {
      last7: last7.total || 0,
      last30: last30.total || 0,
      avgDaily: avgDaily.avg ? avgDaily.avg.toFixed(1) : '0',
    },
    futureOrders,
    eggsOnHand: eggsCat ? eggsCat.shared_stock : 0,
    eggsCommitted: committed.total || 0,
    success: req.query.success ? 'Egg count saved!' : null
  });
});

router.post('/egg-log', (req, res) => {
  const { date, eggs_collected, notes, add_to_stock } = req.body;

  db.prepare('INSERT INTO egg_log (date, eggs_collected, notes) VALUES (?, ?, ?) ON CONFLICT(date) DO UPDATE SET eggs_collected = ?, notes = ?')
    .run(date, parseInt(eggs_collected, 10), notes || null, parseInt(eggs_collected, 10), notes || null);

  // Optionally add to current stock
  if (add_to_stock) {
    db.prepare("UPDATE categories SET shared_stock = shared_stock + ? WHERE slug = 'eggs'")
      .run(parseInt(eggs_collected, 10));
  }

  res.redirect('/admin/egg-log?success=1');
});

// Sales report
router.get('/sales', (req, res) => {
  const dailySales = db.prepare(`
    SELECT DATE(o.created_at) as sale_date,
      COUNT(DISTINCT o.id) as order_count,
      SUM(o.total) as revenue,
      SUM(oi.quantity * p.unit_size) as eggs_sold
    FROM orders o
    JOIN order_items oi ON o.id = oi.order_id
    JOIN products p ON oi.product_id = p.id
    WHERE o.status != 'cancelled'
    GROUP BY DATE(o.created_at)
    ORDER BY sale_date DESC
    LIMIT 30
  `).all();

  const totals = db.prepare(`
    SELECT COUNT(DISTINCT o.id) as total_orders,
      COALESCE(SUM(o.total), 0) as total_revenue,
      COALESCE(SUM(oi.quantity * p.unit_size), 0) as total_eggs
    FROM orders o
    JOIN order_items oi ON o.id = oi.order_id
    JOIN products p ON oi.product_id = p.id
    WHERE o.status != 'cancelled'
  `).get();

  const last7 = db.prepare(`
    SELECT COUNT(DISTINCT o.id) as orders,
      COALESCE(SUM(o.total), 0) as revenue,
      COALESCE(SUM(oi.quantity * p.unit_size), 0) as eggs
    FROM orders o
    JOIN order_items oi ON o.id = oi.order_id
    JOIN products p ON oi.product_id = p.id
    WHERE o.status != 'cancelled' AND DATE(o.created_at) >= DATE('now', '-7 days')
  `).get();

  const last30 = db.prepare(`
    SELECT COUNT(DISTINCT o.id) as orders,
      COALESCE(SUM(o.total), 0) as revenue,
      COALESCE(SUM(oi.quantity * p.unit_size), 0) as eggs
    FROM orders o
    JOIN order_items oi ON o.id = oi.order_id
    JOIN products p ON oi.product_id = p.id
    WHERE o.status != 'cancelled' AND DATE(o.created_at) >= DATE('now', '-30 days')
  `).get();

  res.render('admin/sales', { dailySales, totals, last7, last30 });
});

// Account settings
router.get('/account', (req, res) => {
  res.render('admin/account', { success: null, error: null });
});

router.post('/account/password', (req, res) => {
  const bcrypt = require('bcrypt');
  const { current_password, new_password, confirm_password } = req.body;
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.session.user.id);

  if (!bcrypt.compareSync(current_password, user.password)) {
    return res.render('admin/account', { success: null, error: 'Current password is incorrect.' });
  }
  if (new_password !== confirm_password) {
    return res.render('admin/account', { success: null, error: 'New passwords do not match.' });
  }
  if (new_password.length < 6) {
    return res.render('admin/account', { success: null, error: 'Password must be at least 6 characters.' });
  }

  const hash = bcrypt.hashSync(new_password, 10);
  db.prepare('UPDATE users SET password = ? WHERE id = ?').run(hash, req.session.user.id);
  res.render('admin/account', { success: 'Password updated successfully!', error: null });
});

module.exports = router;
