'use strict';
// SQLite storage using Node's built-in driver (no native build step).
const path = require('path');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = process.env.UP_DATA_DIR || path.join(__dirname, '..', 'data');
fs.mkdirSync(path.join(DATA_DIR, 'uploads'), { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'up-forms.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name          TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    roles         TEXT NOT NULL DEFAULT 'staff',   -- comma list: staff,admin,accountant
    active        INTEGER NOT NULL DEFAULT 1,
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token      TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );

  -- One table for every form type in the ecosystem. The form-specific
  -- payload lives in "data" (JSON); workflow stages add their own JSON.
  CREATE TABLE IF NOT EXISTS submissions (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    ref         TEXT UNIQUE,
    form_type   TEXT NOT NULL,
    status      TEXT NOT NULL,
    data        TEXT NOT NULL,
    approval    TEXT,
    accounting  TEXT,
    created_by  INTEGER NOT NULL REFERENCES users(id),
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_sub_type_status ON submissions(form_type, status);

  CREATE TABLE IF NOT EXISTS attachments (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    submission_id INTEGER NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
    kind          TEXT NOT NULL DEFAULT 'supporting',  -- invoice | supporting
    filename      TEXT NOT NULL,
    mime          TEXT NOT NULL,
    size          INTEGER NOT NULL,
    stored_name   TEXT NOT NULL,
    uploaded_by   INTEGER REFERENCES users(id),
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS events (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    submission_id INTEGER NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
    user_id       INTEGER REFERENCES users(id),
    action        TEXT NOT NULL,
    note          TEXT,
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS portal_state (
    user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    app        TEXT NOT NULL,
    data       TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, app)
  );

  -- Gradebook: one row per graded attempt. Any future tool can write here.
  CREATE TABLE IF NOT EXISTS results (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source   TEXT NOT NULL,
    item_id  TEXT NOT NULL,
    item     TEXT NOT NULL,
    pct      INTEGER NOT NULL,
    passed   INTEGER NOT NULL,
    detail   TEXT NOT NULL,
    taken_at TEXT NOT NULL,
    UNIQUE (user_id, source, item_id, taken_at)
  );

  CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
  method TEXT NOT NULL, invoice_no TEXT NOT NULL, amount REAL NOT NULL, change_given REAL,
  ref TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', stored_name TEXT, mime TEXT,
  created_at TEXT NOT NULL, shared_at TEXT, recorded_at TEXT, recorded_by INTEGER
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);

// Columns added after the first UP Forms release.
const userCols = db.prepare('PRAGMA table_info(users)').all().map(c => c.name);
if (!userCols.includes('owner')) {
  db.exec('ALTER TABLE users ADD COLUMN owner INTEGER NOT NULL DEFAULT 0');
  db.exec(`UPDATE users SET owner = 1 WHERE id = (SELECT MIN(id) FROM users WHERE roles LIKE '%admin%' AND active = 1)`);
}
if (!userCols.includes('last_seen')) db.exec('ALTER TABLE users ADD COLUMN last_seen TEXT');

module.exports = { db, DATA_DIR, UPLOAD_DIR: path.join(DATA_DIR, 'uploads') };
