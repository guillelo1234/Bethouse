// Database layer. Money is stored as integer CENTS (never floats).
// better-sqlite3 transactions are synchronous and serialized, so balance updates cannot race.
const Database = require('better-sqlite3');
const db = new Database(process.env.DB_FILE || 'casa.db');
db.pragma('journal_mode=WAL');
db.pragma('foreign_keys=ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, username TEXT UNIQUE COLLATE NOCASE, email TEXT UNIQUE COLLATE NOCASE,
  pass_hash TEXT, provider TEXT DEFAULT 'password', google_id TEXT UNIQUE, created INTEGER, last_login INTEGER,
  email_verified INTEGER DEFAULT 0, status TEXT DEFAULT 'active', role TEXT DEFAULT 'user', totp_secret TEXT,
  ban_until INTEGER, ban_reason TEXT, break_until INTEGER, wager_limit INTEGER);
CREATE TABLE IF NOT EXISTS tokens(hash TEXT PRIMARY KEY, user_id INTEGER REFERENCES users(id), kind TEXT, expires INTEGER, used INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, user_id INTEGER REFERENCES users(id), created INTEGER, expires INTEGER, ip TEXT, ua TEXT, mfa INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS wallets(user_id INTEGER PRIMARY KEY REFERENCES users(id), wid TEXT UNIQUE,
  cash INTEGER NOT NULL DEFAULT 0 CHECK(cash>=0), promo INTEGER NOT NULL DEFAULT 0 CHECK(promo>=0));
CREATE TABLE IF NOT EXISTS ledger(id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id), category TEXT, bucket TEXT,
  amount INTEGER, bal_before INTEGER, bal_after INTEGER, status TEXT DEFAULT 'completed', ref TEXT, idem TEXT UNIQUE,
  admin_id INTEGER, reason TEXT, created INTEGER);
CREATE INDEX IF NOT EXISTS ledger_user ON ledger(user_id, id);
CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, admin_id INTEGER, action TEXT, target_user INTEGER, detail TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS notes(id INTEGER PRIMARY KEY, user_id INTEGER, admin_id INTEGER, note TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS boxes(id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id), slot INTEGER, promo TEXT DEFAULT 'starter-v1',
  opened INTEGER, reward INTEGER, tx_id INTEGER, created INTEGER, UNIQUE(user_id, promo, slot));
CREATE TABLE IF NOT EXISTS seeds(id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id), server_seed TEXT, hash TEXT,
  client_seed TEXT, nonce INTEGER DEFAULT 0, active INTEGER DEFAULT 1, created INTEGER);
CREATE TABLE IF NOT EXISTS rounds(id INTEGER PRIMARY KEY, user_id INTEGER, game TEXT, bucket TEXT, wager INTEGER, payout INTEGER,
  seed_id INTEGER, nonce INTEGER, roll INTEGER, detail TEXT, created INTEGER);
CREATE TABLE IF NOT EXISTS games(game TEXT PRIMARY KEY, rtp_bp INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
INSERT OR IGNORE INTO games VALUES('dice', 9800);
INSERT OR IGNORE INTO games VALUES('limbo', 9800);INSERT OR IGNORE INTO games VALUES('crash', 9800);INSERT OR IGNORE INTO games VALUES('flip', 9800);
INSERT OR IGNORE INTO games VALUES('wheel', 9800);INSERT OR IGNORE INTO games VALUES('keno', 9800);INSERT OR IGNORE INTO games VALUES('plinko', 9800);
INSERT OR IGNORE INTO games VALUES('slots', 9800);INSERT OR IGNORE INTO games VALUES('baccarat', 9800);INSERT OR IGNORE INTO games VALUES('mines', 9800);
INSERT OR IGNORE INTO games VALUES('cases', 9800);INSERT OR IGNORE INTO games VALUES('blackjack', 9800);
CREATE TABLE IF NOT EXISTS live(id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id), game TEXT, bucket TEXT, wager INTEGER, state TEXT, seed_id INTEGER, nonce INTEGER, status TEXT DEFAULT 'open', created INTEGER);
INSERT OR IGNORE INTO settings VALUES('starter_bucket', 'promo');
-- Financial history and audit logs cannot be edited or deleted, even by admins or SQL from the app.
CREATE TRIGGER IF NOT EXISTS ledger_no_update BEFORE UPDATE ON ledger BEGIN SELECT RAISE(ABORT,'ledger is append-only'); END;
CREATE TRIGGER IF NOT EXISTS ledger_no_delete BEFORE DELETE ON ledger BEGIN SELECT RAISE(ABORT,'ledger is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT,'audit log is append-only'); END;
CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT,'audit log is append-only'); END;
`);

const BUCKETS = { cash: 1, promo: 1 };

// The ONLY function that changes a wallet. Writes the ledger row and the balance in one atomic transaction.
// Safe to call inside another transaction (nested = savepoint). `idem` makes it idempotent.
const tx = db.transaction((userId, bucket, delta, category, o = {}) => {
  if (!BUCKETS[bucket]) throw new Error('bad bucket');
  if (!Number.isInteger(delta)) throw new Error('amount must be integer cents');
  if (o.idem) { const e = db.prepare('SELECT * FROM ledger WHERE idem=?').get(o.idem); if (e) return { ...e, duplicate: true }; }
  const w = db.prepare('SELECT * FROM wallets WHERE user_id=?').get(userId);
  if (!w) throw new Error('wallet not found');
  const before = w[bucket], after = before + delta;
  if (after < 0) { const e = new Error('Insufficient funds'); e.status = 400; throw e; }
  db.prepare(`UPDATE wallets SET ${bucket}=? WHERE user_id=?`).run(after, userId);
  const r = db.prepare(`INSERT INTO ledger(user_id,category,bucket,amount,bal_before,bal_after,ref,idem,admin_id,reason,created)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(userId, category, bucket, delta, before, after, o.ref || null, o.idem || null, o.adminId || null, o.reason || null, Date.now());
  return { id: Number(r.lastInsertRowid), bal_before: before, bal_after: after };
});

const audit = (adminId, action, target, detail) =>
  db.prepare('INSERT INTO audit(admin_id,action,target_user,detail,created) VALUES(?,?,?,?,?)').run(adminId || null, action, target || null, JSON.stringify(detail || {}), Date.now());

// Reconciliation: every wallet must equal the sum of its ledger rows.
const reconcile = () => db.prepare(`SELECT w.user_id, w.cash, w.promo,
  COALESCE((SELECT SUM(amount) FROM ledger l WHERE l.user_id=w.user_id AND bucket='cash'),0) lc,
  COALESCE((SELECT SUM(amount) FROM ledger l WHERE l.user_id=w.user_id AND bucket='promo'),0) lp FROM wallets w`).all()
  .filter(r => r.cash !== r.lc || r.promo !== r.lp);

module.exports = { db, tx, audit, reconcile };
