'use strict';
module.exports = [
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin','staff','viewer')), pw TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS items (
    id INTEGER PRIMARY KEY AUTOINCREMENT, sku TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT '', unit TEXT NOT NULL DEFAULT 'pcs',
    min_qty INTEGER NOT NULL DEFAULT 0 CHECK (min_qty >= 0),
    cost INTEGER NOT NULL DEFAULT 0 CHECK (cost >= 0),
    active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS batches (
    id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL REFERENCES items(id),
    batch_no TEXT NOT NULL, expiry TEXT NOT NULL DEFAULT '',
    qty INTEGER NOT NULL CHECK (qty >= 0), received_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS batches_item ON batches(item_id, expiry)`,
  `CREATE TABLE IF NOT EXISTS movements (
    id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL REFERENCES items(id), batch_id INTEGER,
    type TEXT NOT NULL CHECK (type IN ('receive','use','waste','adjust')),
    qty INTEGER NOT NULL, reason TEXT NOT NULL DEFAULT '', user_id INTEGER, ts TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS movements_item ON movements(item_id, id)`,
  `CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, user_id INTEGER, action TEXT NOT NULL,
    entity TEXT NOT NULL, entity_id INTEGER, detail TEXT NOT NULL DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS login_attempts (
    username TEXT PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0, locked_until TEXT NOT NULL DEFAULT '')`
];
