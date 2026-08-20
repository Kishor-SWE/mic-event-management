const path = require('path');
const fs = require('fs');
const os = require('os');
const { DatabaseSync } = require('node:sqlite');

// Where the SQLite file lives. Override with DB_PATH (the tests do this).
// On Vercel the project filesystem is read-only, so the DB must go in /tmp —
// note this means data is EPHEMERAL there: it resets on every cold start and
// redeploy. For persistent storage on Vercel you'd need an external DB.
const DB_PATH = process.env.DB_PATH
  ? path.resolve(process.env.DB_PATH)
  : process.env.VERCEL
    ? path.join(os.tmpdir(), 'events.db')
    : path.join(__dirname, '..', 'data', 'events.db');

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new DatabaseSync(DB_PATH);

// WAL allows concurrent readers across processes; the write lock is still
// exclusive and serializes writers. busy_timeout makes a second process wait
// for the lock instead of failing immediately.
db.exec('PRAGMA busy_timeout = 10000');
// journal_mode is persistent for the file, so a failed switch is safe to
// retry — it only happens when two processes boot against the same DB at once.
for (let attempt = 0; attempt < 30; attempt++) {
  try {
    db.exec('PRAGMA journal_mode = WAL');
    break;
  } catch (err) {
    if (err.errcode !== 5) throw err; // SQLITE_BUSY / SQLITE_LOCKED
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
  }
}
db.exec('PRAGMA foreign_keys = ON');

// Migration: earlier versions made tickets.registration_id UNIQUE, which
// blocked token rotation. Tokens are disposable (they expire), so the table
// is safe to rebuild.
const ticketSchema = db.prepare(
  "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'tickets'"
).get();
if (ticketSchema && /registration_id\s+INTEGER\s+NOT\s+NULL\s+UNIQUE/i.test(ticketSchema.sql)) {
  db.exec('DROP TABLE tickets');
}

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    email         TEXT NOT NULL UNIQUE,
    name          TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role          TEXT NOT NULL CHECK (role IN ('organizer','attendee')),
    reg_no        TEXT,
    is_admin      INTEGER NOT NULL DEFAULT 0,
    created_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS events (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    organizer_id INTEGER NOT NULL REFERENCES users(id),
    name         TEXT NOT NULL,
    description  TEXT NOT NULL DEFAULT '',
    date         TEXT NOT NULL,
    capacity     INTEGER NOT NULL CHECK (capacity > 0),
    hidden       INTEGER NOT NULL DEFAULT 0,
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS registrations (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id   INTEGER NOT NULL REFERENCES events(id),
    user_id    INTEGER NOT NULL REFERENCES users(id),
    name       TEXT NOT NULL,
    reg_no     TEXT,
    email      TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (event_id, email)
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_reg_event_regno ON registrations(event_id, reg_no);

  -- Rotating QR tokens. Each ticket request issues a new row; old rows stay
  -- valid until they expire or are consumed (see README for the tradeoff).
  -- NOTE: registration_id is NOT unique here — a registration can hold many
  -- tokens over time. Uniqueness that matters lives on checkins below.
  CREATE TABLE IF NOT EXISTS tickets (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    registration_id INTEGER NOT NULL REFERENCES registrations(id),
    token           TEXT NOT NULL UNIQUE,
    issued_at       INTEGER NOT NULL,
    expires_at      INTEGER NOT NULL,
    consumed_at     INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_tickets_token ON tickets(token);
  CREATE INDEX IF NOT EXISTS idx_tickets_reg ON tickets(registration_id);

  -- The heart of requirement #1: UNIQUE(registration_id) means at most one
  -- check-in row per registration exists, no matter how many server
  -- processes write to this file.
  CREATE TABLE IF NOT EXISTS checkins (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    registration_id INTEGER NOT NULL UNIQUE REFERENCES registrations(id),
    checked_in_at   TEXT NOT NULL
  );

  -- Register numbers approved by an admin to create ORGANIZER accounts.
  -- Account creation with role 'organizer' requires reg_no ∈ this table.
  CREATE TABLE IF NOT EXISTS organizer_reg_nos (
    reg_no     TEXT PRIMARY KEY,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`);

// Migration: registrations gained a register number (e.g. 25MIS1189).
const regColumns = db.prepare('PRAGMA table_info(registrations)').all();
if (!regColumns.some((c) => c.name === 'reg_no')) {
  db.exec('ALTER TABLE registrations ADD COLUMN reg_no TEXT');
}
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_reg_event_regno ON registrations(event_id, reg_no)');

// Migration: users gained a register number (autofills event registration).
const userColumns = db.prepare('PRAGMA table_info(users)').all();
if (!userColumns.some((c) => c.name === 'reg_no')) {
  db.exec('ALTER TABLE users ADD COLUMN reg_no TEXT');
}
// Migration: users gained an admin flag (admins manage the organizer
// whitelist). Kept OUT of the role CHECK so the column can be added with a
// plain ALTER TABLE.
const userColumns2 = db.prepare('PRAGMA table_info(users)').all();
if (!userColumns2.some((c) => c.name === 'is_admin')) {
  db.exec('ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0');
}

// Migration: events gained a registrations-open flag (organizers can close
// registrations; closed events reject new sign-ups but keep existing ones).
const eventColumns = db.prepare('PRAGMA table_info(events)').all();
if (!eventColumns.some((c) => c.name === 'registrations_open')) {
  db.exec('ALTER TABLE events ADD COLUMN registrations_open INTEGER NOT NULL DEFAULT 1');
}

// Migration: events gained a hidden flag. Only an admin can set it; hidden
// events disappear from every listing (attendee Home + organizer pages) and
// return 404 on the public detail route.
const eventColumns2 = db.prepare('PRAGMA table_info(events)').all();
if (!eventColumns2.some((c) => c.name === 'hidden')) {
  db.exec('ALTER TABLE events ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0');
}

// BEGIN IMMEDIATE grabs the SQLite write lock up front, which serializes all
// writers across every process sharing this DB file. Any read-check-then-write
// logic inside is therefore atomic with respect to other writers.
function transaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn(db);
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch (_) { /* already rolled back */ }
    throw err;
  }
}

function now() {
  return new Date().toISOString();
}

// First-run bootstrap: a brand-new DB (local clone, Vercel /tmp, tests) has no
// admin, and organizer signups are gated by an admin-managed whitelist — so
// without this, a fresh deployment would be locked out of creating accounts.
// Seed a default admin plus a starter whitelist. Skip when users already exist.
const { count: userCount } = db.prepare('SELECT COUNT(*) AS count FROM users').get();
if (userCount === 0) {
  const bcrypt = require('bcryptjs');
  db.prepare(
    'INSERT INTO users (email, name, password_hash, role, reg_no, is_admin) VALUES (?, ?, ?, ?, ?, 1)'
  ).run('admin@demo.dev', 'Default Admin', bcrypt.hashSync('secret123', 10), 'organizer', '25ADM0001');
  for (const regNo of ['25MIS1189', '24BCE1189']) {
    db.prepare('INSERT OR IGNORE INTO organizer_reg_nos (reg_no) VALUES (?)').run(regNo);
  }
}

module.exports = { db, DB_PATH, transaction, now };
