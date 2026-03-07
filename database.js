const Database = require('better-sqlite3');
const path = require('path');
const bcrypt = require('bcrypt');

const db = new Database(path.join(__dirname, 'deepsouthworms.db'));

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    email TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    slug TEXT UNIQUE NOT NULL,
    description TEXT,
    sort_order INTEGER DEFAULT 0,
    shared_stock INTEGER DEFAULT NULL,
    stock_unit_label TEXT DEFAULT NULL
  );

  CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    slug TEXT UNIQUE NOT NULL,
    description TEXT,
    price REAL NOT NULL,
    unit TEXT NOT NULL DEFAULT 'each',
    unit_size INTEGER NOT NULL DEFAULT 1,
    quantity_available INTEGER NOT NULL DEFAULT 0,
    image_path TEXT,
    active INTEGER DEFAULT 1,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (category_id) REFERENCES categories(id)
  );

  CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_name TEXT NOT NULL,
    customer_email TEXT NOT NULL,
    customer_phone TEXT,
    order_type TEXT NOT NULL DEFAULT 'pickup_now',
    pickup_date TEXT DEFAULT NULL,
    status TEXT DEFAULT 'pending',
    notes TEXT,
    total REAL NOT NULL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS egg_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT NOT NULL UNIQUE,
    eggs_collected INTEGER NOT NULL DEFAULT 0,
    notes TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL,
    product_id INTEGER NOT NULL,
    quantity INTEGER NOT NULL,
    price_at_purchase REAL NOT NULL,
    FOREIGN KEY (order_id) REFERENCES orders(id),
    FOREIGN KEY (product_id) REFERENCES products(id)
  );
`);

// Migrations for existing databases
try { db.exec('ALTER TABLE categories ADD COLUMN shared_stock INTEGER DEFAULT NULL'); } catch(e) {}
try { db.exec('ALTER TABLE categories ADD COLUMN stock_unit_label TEXT DEFAULT NULL'); } catch(e) {}
try { db.exec('ALTER TABLE products ADD COLUMN unit_size INTEGER NOT NULL DEFAULT 1'); } catch(e) {}
try { db.exec('ALTER TABLE orders ADD COLUMN pickup_date TEXT DEFAULT NULL'); } catch(e) {}

// Seed default categories if empty
const catCount = db.prepare('SELECT COUNT(*) as count FROM categories').get();
if (catCount.count === 0) {
  const insertCat = db.prepare('INSERT INTO categories (name, slug, description, sort_order, shared_stock, stock_unit_label) VALUES (?, ?, ?, ?, ?, ?)');
  insertCat.run('Farm Fresh Eggs', 'eggs', 'Free-range chicken eggs from our happy hens', 1, 18, 'eggs');
  insertCat.run('Mealworms', 'mealworms', 'Live mealworms - perfect for fishing, pet food, and composting', 2, null, null);
}

// Seed default admin if no users exist
const userCount = db.prepare('SELECT COUNT(*) as count FROM users').get();
if (userCount.count === 0) {
  const hash = bcrypt.hashSync('admin123', 10);
  db.prepare('INSERT INTO users (username, password, email) VALUES (?, ?, ?)').run('admin', hash, 'admin@deepsouthworms.com');
}

// Seed sample products if empty
const prodCount = db.prepare('SELECT COUNT(*) as count FROM products').get();
if (prodCount.count === 0) {
  const insertProd = db.prepare('INSERT INTO products (category_id, name, slug, description, price, unit, unit_size, quantity_available) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  insertProd.run(1, 'Live Mealworms - 500 count', 'mealworms-500', 'Pack of 500 live mealworms. Great for fishing bait, chicken treats, or reptile food.', 12.99, 'pack', 1, 0);
  insertProd.run(1, 'Live Mealworms - 1000 count', 'mealworms-1000', 'Pack of 1000 live mealworms. Best value for larger needs.', 19.99, 'pack', 1, 0);
  insertProd.run(1, 'Live Mealworms - 5000 count', 'mealworms-5000', 'Bulk pack of 5000 live mealworms. Perfect for farmers and breeders.', 74.99, 'pack', 1, 0);
  insertProd.run(1, 'Dried Mealworms - 1 lb', 'dried-mealworms-1lb', 'Dried mealworms, perfect for wild bird feed and chicken treats.', 14.99, 'bag', 1, 0);
  insertProd.run(2, 'Farm Fresh Eggs - 1 Dozen', 'eggs-dozen', 'One dozen free-range chicken eggs. Our hens roam freely and eat a natural diet.', 5.00, 'dozen', 12, 0);
  insertProd.run(2, 'Farm Fresh Eggs - Half Dozen', 'eggs-half-dozen', 'Six free-range chicken eggs.', 3.00, 'half dozen', 6, 0);
}

// Migrate existing egg data: set shared_stock and unit_size if not already set
const eggsCat = db.prepare("SELECT * FROM categories WHERE slug = 'eggs'").get();
if (eggsCat && eggsCat.shared_stock === null) {
  db.prepare('UPDATE categories SET shared_stock = 18, stock_unit_label = ? WHERE id = ?').run('eggs', eggsCat.id);
}
const dozenProd = db.prepare("SELECT * FROM products WHERE slug = 'eggs-dozen'").get();
if (dozenProd && dozenProd.unit_size === 1) {
  db.prepare('UPDATE products SET unit_size = 12 WHERE id = ?').run(dozenProd.id);
}
const halfDozenProd = db.prepare("SELECT * FROM products WHERE slug = 'eggs-half-dozen'").get();
if (halfDozenProd && halfDozenProd.unit_size === 1) {
  db.prepare('UPDATE products SET unit_size = 6 WHERE id = ?').run(halfDozenProd.id);
}

module.exports = db;
