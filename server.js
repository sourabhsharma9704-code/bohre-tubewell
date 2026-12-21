const express = require('express');
const cors = require('cors');
const path = require('path');
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;
const DEFAULT_ADDRESS = 'बगुली (Baguli)';
const activeTokens = new Map();

// Use PostgreSQL (permanent cloud storage) when DATABASE_URL is set, otherwise local SQLite
const USE_PG = Boolean(process.env.DATABASE_URL);
let pgPool = null;
let sqliteDb = null;

async function initDB() {
  if (USE_PG) {
    const { Pool } = require('pg');
    pgPool = new Pool({
      connectionString: process.env.DATABASE_URL,
      ssl: { rejectUnauthorized: false }
    });
    await pgPool.query(`
      CREATE TABLE IF NOT EXISTS admin_config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        username TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        salt TEXT NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS farmers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        phone TEXT DEFAULT '',
        village TEXT DEFAULT 'बगुली (Baguli)',
        rate_hr DOUBLE PRECISION DEFAULT 80,
        created_at TIMESTAMPTZ DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS entries (
        id TEXT PRIMARY KEY,
        farmer_id TEXT NOT NULL REFERENCES farmers(id) ON DELETE CASCADE,
        type TEXT NOT NULL CHECK(type IN ('water', 'payment')),
        mode TEXT NOT NULL,
        hours DOUBLE PRECISION DEFAULT 0,
        rate DOUBLE PRECISION DEFAULT 0,
        amount DOUBLE PRECISION NOT NULL,
        date TEXT NOT NULL,
        note TEXT DEFAULT '',
        deleted_at TIMESTAMPTZ DEFAULT NULL,
        created_at TIMESTAMPTZ DEFAULT now()
      );
      ALTER TABLE farmers ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL;
      ALTER TABLE entries ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL;
    `);
    console.log('Connected to PostgreSQL (permanent storage)');
  } else {
    const Database = require('better-sqlite3');
    const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'bohre_tubewell.db');
    sqliteDb = new Database(DB_PATH);
    sqliteDb.pragma('journal_mode = WAL');
    sqliteDb.pragma('foreign_keys = ON');
    sqliteDb.exec(`
      CREATE TABLE IF NOT EXISTS admin_config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        username TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        salt TEXT NOT NULL,
        updated_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS farmers (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        phone TEXT DEFAULT '',
        village TEXT DEFAULT 'बगुली (Baguli)',
        rate_hr REAL DEFAULT 80,
        created_at TEXT DEFAULT (datetime('now'))
      );
      CREATE TABLE IF NOT EXISTS entries (
        id TEXT PRIMARY KEY,
        farmer_id TEXT NOT NULL,
        type TEXT NOT NULL CHECK(type IN ('water', 'payment')),
        mode TEXT NOT NULL,
        hours REAL DEFAULT 0,
        rate REAL DEFAULT 0,
        amount REAL NOT NULL,
        date TEXT NOT NULL,
        note TEXT DEFAULT '',
        created_at TEXT DEFAULT (datetime('now')),
        FOREIGN KEY (farmer_id) REFERENCES farmers(id) ON DELETE CASCADE
      );
    `);
    const fCols = sqliteDb.prepare("PRAGMA table_info(farmers)").all().map(c => c.name);
    if (!fCols.includes('deleted_at')) sqliteDb.exec("ALTER TABLE farmers ADD COLUMN deleted_at TEXT DEFAULT NULL");
    const eCols = sqliteDb.prepare("PRAGMA table_info(entries)").all().map(c => c.name);
    if (!eCols.includes('deleted_at')) sqliteDb.exec("ALTER TABLE entries ADD COLUMN deleted_at TEXT DEFAULT NULL");
    console.log('Connected to local SQLite');
  }
}

async function dbAll(sql, params = []) {
  if (USE_PG) {
    let i = 0;
    const pgSql = sql.replace(/\?/g, () => '$' + (++i));
    const { rows } = await pgPool.query(pgSql, params);
    return rows;
  }
  return sqliteDb.prepare(sql).all(...params);
}

async function dbGet(sql, params = []) {
  const rows = await dbAll(sql, params);
  return rows[0] || null;
}

async function dbRun(sql, params = []) {
  if (USE_PG) {
    let i = 0;
    const pgSql = sql.replace(/\?/g, () => '$' + (++i));
    const res = await pgPool.query(pgSql, params);
    return { changes: res.rowCount };
  }
  const info = sqliteDb.prepare(sql).run(...params);
  return { changes: info.changes };
}

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return { salt, hash };
}

function verifyPassword(password, salt, expectedHash) {
  const { hash } = hashPassword(password, salt);
  return crypto.timingSafeEqual(Buffer.from(hash, 'hex'), Buffer.from(expectedHash, 'hex'));
}

app.use(cors());
app.use(express.json());
// Works whether index.html is inside public/ or at the root
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.static(__dirname));

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', storage: USE_PG ? 'postgresql' : 'sqlite' });
});

app.get('/api/admin/status', async (_req, res) => {
  try {
    const row = await dbGet('SELECT username FROM admin_config WHERE id = 1');
    res.json({ configured: Boolean(row) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/admin/setup', async (req, res) => {
  try {
    const existing = await dbGet('SELECT id FROM admin_config WHERE id = 1');
    if (existing) return res.status(409).json({ error: 'Admin account is already configured' });
    const { username, password } = req.body || {};
    if (!username || !String(username).trim() || !password || String(password).length < 4) {
      return res.status(400).json({ error: 'Username and password (min 4 chars) required' });
    }
    const { salt, hash } = hashPassword(password);
    await dbRun('INSERT INTO admin_config (id, username, password_hash, salt) VALUES (1, ?, ?, ?)', [String(username).trim(), hash, salt]);
    const token = crypto.randomBytes(24).toString('hex');
    activeTokens.set(token, { user: String(username).trim(), createdAt: Date.now() });
    res.status(201).json({ token, username: String(username).trim() });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/login', async (req, res) => {
  try {
    const { username, password } = req.body || {};
    const row = await dbGet('SELECT username, password_hash, salt FROM admin_config WHERE id = 1');
    if (!row) return res.status(400).json({ error: 'Admin account not configured yet' });
    if (String(username || '').trim() === row.username && verifyPassword(String(password || ''), row.salt, row.password_hash)) {
      const token = crypto.randomBytes(24).toString('hex');
      activeTokens.set(token, { user: row.username, createdAt: Date.now() });
      return res.json({ token, username: row.username });
    }
    res.status(401).json({ error: 'Invalid username or password' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

function requireAdmin(req, res, next) {
  const auth = req.headers.authorization || '';
  const token = auth.replace(/^Bearer\s+/i, '');
  if (!activeTokens.has(token)) return res.status(401).json({ error: 'Unauthorized' });
  next();
}

app.post('/api/admin/change-password', requireAdmin, async (req, res) => {
  try {
    const { oldPassword, newPassword } = req.body || {};
    const row = await dbGet('SELECT username, password_hash, salt FROM admin_config WHERE id = 1');
    if (!row || !verifyPassword(String(oldPassword || ''), row.salt, row.password_hash)) {
      return res.status(400).json({ error: 'Current password is incorrect' });
    }
    if (!newPassword || String(newPassword).length < 4) {
      return res.status(400).json({ error: 'New password must be at least 4 characters' });
    }
    const { salt, hash } = hashPassword(newPassword);
    await dbRun('UPDATE admin_config SET password_hash = ?, salt = ? WHERE id = 1', [hash, salt]);
    res.json({ updated: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

function nowSql() {
  return USE_PG ? 'NOW()' : "datetime('now')";
}

app.get('/api/farmer-portal/:phone', async (req, res) => {
  try {
    const last10 = String(req.params.phone || '').replace(/\D/g, '').slice(-10);
    if (!last10) return res.status(400).json({ error: 'Valid mobile number required' });
    const farmers = await dbAll('SELECT id, name, phone, village, rate_hr AS "rateHr" FROM farmers WHERE deleted_at IS NULL');
    const farmer = farmers.find(f => String(f.phone || '').replace(/\D/g, '').slice(-10) === last10);
    if (!farmer) return res.status(404).json({ error: 'No account found with this mobile number' });
    const entries = await dbAll(
      'SELECT id, farmer_id AS "farmerId", type, mode, hours, rate, amount, date, note FROM entries WHERE farmer_id = ? AND deleted_at IS NULL ORDER BY date DESC, created_at DESC',
      [farmer.id]
    );
    res.json({ farmer, entries });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/state', requireAdmin, async (_req, res) => {
  try {
    const farmers = await dbAll('SELECT id, name, phone, village, rate_hr AS "rateHr" FROM farmers WHERE deleted_at IS NULL ORDER BY created_at DESC');
    const entries = await dbAll(
      'SELECT e.id, e.farmer_id AS "farmerId", e.type, e.mode, e.hours, e.rate, e.amount, e.date, e.note FROM entries e JOIN farmers f ON f.id = e.farmer_id WHERE e.deleted_at IS NULL AND f.deleted_at IS NULL ORDER BY e.date DESC, e.created_at DESC'
    );
    const trashFarmers = await dbAll('SELECT id, name, phone, village, rate_hr AS "rateHr", deleted_at AS "deletedAt" FROM farmers WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC');
    const trashEntries = await dbAll(
      'SELECT e.id, e.farmer_id AS "farmerId", f.name AS "farmerName", e.type, e.mode, e.hours, e.rate, e.amount, e.date, e.note, e.deleted_at AS "deletedAt" FROM entries e JOIN farmers f ON f.id = e.farmer_id WHERE e.deleted_at IS NOT NULL AND f.deleted_at IS NULL ORDER BY e.deleted_at DESC'
    );
    res.json({ farmers, entries, trashFarmers, trashEntries });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/farmers', requireAdmin, async (req, res) => {
  try {
    const { id, name, phone = '', village = DEFAULT_ADDRESS, rateHr = 80 } = req.body || {};
    if (!name || !String(name).trim()) return res.status(400).json({ error: 'Farmer name is required' });
    const farmerId = id || 'f_' + Date.now();
    const addr = String(village).trim() || DEFAULT_ADDRESS;
    const parsedRate = parseFloat(rateHr) || 80;
    await dbRun('INSERT INTO farmers (id, name, phone, village, rate_hr) VALUES (?, ?, ?, ?, ?)',
      [farmerId, String(name).trim(), String(phone).trim(), addr, parsedRate]);
    res.status(201).json({ id: farmerId, name: String(name).trim(), phone: String(phone).trim(), village: addr, rateHr: parsedRate });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.put('/api/farmers/:id', requireAdmin, async (req, res) => {
  try {
    const { name, phone = '', village = DEFAULT_ADDRESS, rateHr = 80 } = req.body || {};
    if (!name || !String(name).trim()) return res.status(400).json({ error: 'Farmer name is required' });
    const addr = String(village).trim() || DEFAULT_ADDRESS;
    const parsedRate = parseFloat(rateHr) || 80;
    const info = await dbRun('UPDATE farmers SET name = ?, phone = ?, village = ?, rate_hr = ? WHERE id = ?',
      [String(name).trim(), String(phone).trim(), addr, parsedRate, req.params.id]);
    if (info.changes === 0) return res.status(404).json({ error: 'Farmer not found' });
    res.json({ id: req.params.id, name: String(name).trim(), phone: String(phone).trim(), village: addr, rateHr: parsedRate });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/farmers/:id', requireAdmin, async (req, res) => {
  try {
    const info = await dbRun(`UPDATE farmers SET deleted_at = ${nowSql()} WHERE id = ? AND deleted_at IS NULL`, [req.params.id]);
    if (info.changes === 0) return res.status(404).json({ error: 'Farmer not found' });
    res.json({ deleted: true, soft: true, id: req.params.id });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/farmers/:id/restore', requireAdmin, async (req, res) => {
  try {
    const info = await dbRun('UPDATE farmers SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL', [req.params.id]);
    if (info.changes === 0) return res.status(404).json({ error: 'Farmer not found in trash' });
    res.json({ restored: true, id: req.params.id });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/farmers/:id/permanent', requireAdmin, async (req, res) => {
  try {
    const info = await dbRun('DELETE FROM farmers WHERE id = ?', [req.params.id]);
    if (info.changes === 0) return res.status(404).json({ error: 'Farmer not found' });
    res.json({ deleted: true, permanent: true, id: req.params.id });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/entries', requireAdmin, async (req, res) => {
  try {
    const { id, farmerId, type, mode, hours = 0, rate = 0, amount, date, note = '' } = req.body || {};
    if (!farmerId || !type || !['water', 'payment'].includes(type) || amount == null || !date) {
      return res.status(400).json({ error: 'Missing required entry fields' });
    }
    const entryId = id || 'e_' + Date.now();
    await dbRun('INSERT INTO entries (id, farmer_id, type, mode, hours, rate, amount, date, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [entryId, farmerId, type, mode || type, parseFloat(hours) || 0, parseFloat(rate) || 0, parseFloat(amount), date, String(note).trim()]);
    res.status(201).json({ id: entryId, farmerId, type, mode, hours: parseFloat(hours) || 0, rate: parseFloat(rate) || 0, amount: parseFloat(amount), date, note: String(note).trim() });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/entries/:id', requireAdmin, async (req, res) => {
  try {
    const info = await dbRun(`UPDATE entries SET deleted_at = ${nowSql()} WHERE id = ? AND deleted_at IS NULL`, [req.params.id]);
    if (info.changes === 0) return res.status(404).json({ error: 'Entry not found' });
    res.json({ deleted: true, soft: true, id: req.params.id });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/entries/:id/restore', requireAdmin, async (req, res) => {
  try {
    const info = await dbRun('UPDATE entries SET deleted_at = NULL WHERE id = ? AND deleted_at IS NOT NULL', [req.params.id]);
    if (info.changes === 0) return res.status(404).json({ error: 'Entry not found in trash' });
    res.json({ restored: true, id: req.params.id });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/entries/:id/permanent', requireAdmin, async (req, res) => {
  try {
    const info = await dbRun('DELETE FROM entries WHERE id = ?', [req.params.id]);
    if (info.changes === 0) return res.status(404).json({ error: 'Entry not found' });
    res.json({ deleted: true, permanent: true, id: req.params.id });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/state', requireAdmin, async (_req, res) => {
  try {
    await dbRun(`UPDATE entries SET deleted_at = ${nowSql()} WHERE deleted_at IS NULL`);
    await dbRun(`UPDATE farmers SET deleted_at = ${nowSql()} WHERE deleted_at IS NULL`);
    res.json({ cleared: true, soft: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/trash', requireAdmin, async (_req, res) => {
  try {
    await dbRun('DELETE FROM entries WHERE deleted_at IS NOT NULL');
    await dbRun('DELETE FROM farmers WHERE deleted_at IS NOT NULL');
    res.json({ emptied: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/export/csv', requireAdmin, async (_req, res) => {
  try {
    const rows = await dbAll(`
      SELECT e.date, f.name AS farmer, f.village, e.type, e.mode, e.hours, e.rate, e.amount, e.note
      FROM entries e
      JOIN farmers f ON f.id = e.farmer_id
      WHERE e.deleted_at IS NULL AND f.deleted_at IS NULL
      ORDER BY e.date DESC
    `);
    const header = 'Date,Farmer,Address,Type,Mode,Hours,Rate,Amount,Note';
    const lines = rows.map(r => [
      r.date,
      `"${String(r.farmer).replace(/"/g, '""')}"`,
      `"${String(r.village).replace(/"/g, '""')}"`,
      r.type, r.mode, r.hours, r.rate, r.amount,
      `"${String(r.note).replace(/"/g, '""')}"`
    ].join(','));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="bohre_tubewell.csv"');
    res.send([header, ...lines].join('\n'));
  } catch (e) { res.status(500).json({ error: e.message }); }
});

initDB()
  .then(() => {
    app.listen(PORT, () => console.log(`Bohre Tubewell server running on port ${PORT}`));
  })
  .catch(err => {
    console.error('Database initialization failed:', err);
    process.exit(1);
  });
