const express = require('express');
const db = require('../database');
const router = express.Router();

// Helper: enrich products with computed availability from shared pools
function enrichProducts(products) {
  const categories = db.prepare('SELECT * FROM categories').all();
  const catMap = {};
  for (const c of categories) catMap[c.id] = c;

  return products.map(p => {
    const cat = catMap[p.category_id];
    if (cat && cat.shared_stock !== null) {
      // Shared pool: available = floor(pool / unit_size)
      return { ...p, computed_available: Math.floor(cat.shared_stock / p.unit_size), pool_total: cat.shared_stock, stock_label: cat.stock_unit_label || 'units' };
    }
    // Non-pooled: use quantity_available directly
    return { ...p, computed_available: p.quantity_available, pool_total: null, stock_label: null };
  });
}

router.get('/', (req, res) => {
  const categories = db.prepare('SELECT * FROM categories ORDER BY sort_order').all();
  const rawProducts = db.prepare('SELECT p.*, c.name as category_name, c.slug as category_slug FROM products p JOIN categories c ON p.category_id = c.id WHERE p.active = 1 ORDER BY c.sort_order, p.name').all();
  const products = enrichProducts(rawProducts);
  res.render('index', { categories, products });
});

router.get('/category/:slug', (req, res) => {
  const category = db.prepare('SELECT * FROM categories WHERE slug = ?').get(req.params.slug);
  if (!category) return res.status(404).render('404');
  const rawProducts = db.prepare('SELECT p.*, c.name as category_name, c.slug as category_slug FROM products p JOIN categories c ON p.category_id = c.id WHERE p.category_id = ? AND p.active = 1 ORDER BY p.name').all(category.id);
  const products = enrichProducts(rawProducts);
  const categories = db.prepare('SELECT * FROM categories ORDER BY sort_order').all();
  res.render('category', { category, products, categories });
});

// Live stock API
router.get('/api/stock', (req, res) => {
  const products = db.prepare('SELECT p.id, p.category_id, p.unit_size, p.quantity_available FROM products p WHERE p.active = 1').all();
  const categories = db.prepare('SELECT * FROM categories').all();
  const catMap = {};
  for (const c of categories) catMap[c.id] = c;

  const stock = {};
  const pools = {};

  for (const p of products) {
    const cat = catMap[p.category_id];
    if (cat && cat.shared_stock !== null) {
      stock[p.id] = { available: Math.floor(cat.shared_stock / p.unit_size), unit_size: p.unit_size, pool_id: cat.id, pool_total: cat.shared_stock };
      pools[cat.id] = cat.shared_stock;
    } else {
      stock[p.id] = { available: p.quantity_available, unit_size: 1, pool_id: null, pool_total: null };
    }
  }
  res.json({ stock, pools });
});

router.get('/product/:slug', (req, res) => {
  const raw = db.prepare('SELECT p.*, c.name as category_name, c.slug as category_slug FROM products p JOIN categories c ON p.category_id = c.id WHERE p.slug = ?').get(req.params.slug);
  if (!raw) return res.status(404).render('404');
  const product = enrichProducts([raw])[0];
  res.render('product', { product });
});

function getOrderableProducts() {
  const raw = db.prepare('SELECT p.*, c.name as category_name, c.slug as category_slug FROM products p JOIN categories c ON p.category_id = c.id WHERE p.active = 1 ORDER BY c.sort_order, p.name').all();
  return enrichProducts(raw).filter(p => p.computed_available > 0);
}

router.get('/order', (req, res) => {
  res.render('order', { products: getOrderableProducts(), success: null, error: null });
});

router.post('/order', (req, res) => {
  const { customer_name, customer_email, customer_phone, order_type, pickup_date, notes } = req.body;

  if (!order_type || !['pickup_now', 'future_order'].includes(order_type)) {
    return res.render('order', { products: getOrderableProducts(), success: null, error: 'Please select an order type.' });
  }

  if (order_type === 'future_order' && !pickup_date) {
    return res.render('order', { products: getOrderableProducts(), success: null, error: 'Please select a pickup date for your future order.' });
  }

  const products = getOrderableProducts();
  const items = [];

  for (const product of products) {
    const qty = parseInt(req.body[`qty_${product.id}`] || '0', 10);
    if (qty > 0) {
      items.push({ product_id: product.id, quantity: qty, price: product.price, unit_size: product.unit_size, category_id: product.category_id, name: product.name });
    }
  }

  if (items.length === 0) {
    return res.render('order', { products, success: null, error: 'Please select at least one item.' });
  }

  const total = items.reduce((sum, item) => sum + item.price * item.quantity, 0);

  const getCatStock = db.prepare('SELECT shared_stock FROM categories WHERE id = ?');
  const getProductStock = db.prepare('SELECT quantity_available, name FROM products WHERE id = ?');
  const insertOrder = db.prepare('INSERT INTO orders (customer_name, customer_email, customer_phone, order_type, pickup_date, notes, total) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const insertItem = db.prepare('INSERT INTO order_items (order_id, product_id, quantity, price_at_purchase) VALUES (?, ?, ?, ?)');
  const updatePool = db.prepare('UPDATE categories SET shared_stock = shared_stock - ? WHERE id = ?');
  const updateProductStock = db.prepare('UPDATE products SET quantity_available = quantity_available - ? WHERE id = ?');

  const transaction = db.transaction(() => {
    // Validate stock inside transaction
    // Group pool usage by category
    const poolUsage = {};
    for (const item of items) {
      const cat = getCatStock.get(item.category_id);
      if (cat && cat.shared_stock !== null) {
        // Shared pool
        const eggsNeeded = item.unit_size * item.quantity;
        poolUsage[item.category_id] = (poolUsage[item.category_id] || 0) + eggsNeeded;
      } else {
        // Individual stock
        const current = getProductStock.get(item.product_id);
        if (current.quantity_available < item.quantity) {
          throw new Error(`Sorry, "${current.name}" only has ${current.quantity_available} left.`);
        }
      }
    }

    // Validate pool totals
    for (const [catId, needed] of Object.entries(poolUsage)) {
      const cat = getCatStock.get(catId);
      if (cat.shared_stock < needed) {
        throw new Error(`Sorry, not enough eggs in stock. We have ${cat.shared_stock} eggs but your order needs ${needed}.`);
      }
    }

    // All good - create order
    const result = insertOrder.run(customer_name, customer_email, customer_phone || null, order_type, order_type === 'future_order' ? pickup_date : null, notes || null, total);
    for (const item of items) {
      insertItem.run(result.lastInsertRowid, item.product_id, item.quantity, item.price);
      const cat = getCatStock.get(item.category_id);
      if (cat && cat.shared_stock !== null) {
        updatePool.run(item.unit_size * item.quantity, item.category_id);
      } else {
        updateProductStock.run(item.quantity, item.product_id);
      }
    }
    return result.lastInsertRowid;
  });

  let orderId;
  try {
    orderId = transaction();
  } catch (err) {
    return res.render('order', { products: getOrderableProducts(), success: null, error: err.message });
  }

  res.render('order', {
    products: getOrderableProducts(),
    success: `Order #${orderId} placed! Total: $${total.toFixed(2)}. We'll be in touch soon.`,
    error: null
  });
});

router.get('/about', (req, res) => {
  res.render('about');
});

router.get('/contact', (req, res) => {
  res.render('contact');
});

module.exports = router;
