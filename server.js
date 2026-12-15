const express = require('express');
const cors = require('cors');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');

const app = express();
const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'bohre_tubewell.db');
const DEFAULT_ADDRESS = 'बगुली (Baguli)';
const activeTokens = new Map(); // token -> { user, createdAt }

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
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
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', service: 'bohre-tubewell-backend' });
});

// Check if admin account is already configured
app.get('/api/admin/status', (_req, res) => {
  const row = db.prepare('SELECT username FROM admin_config WHERE id = 1').get();
  res.json({ configured: Boolean(row) });
});

// First-time admin password setup
app.post('/api/admin/setup', (req, res) => {
  const existing = db.prepare('SELECT id FROM admin_config WHERE id = 1').get();
  if (existing) {
    return res.status(409).json({ error: 'Admin account is already configured' });
  }
  const { username, password } = req.body || {};
  if (!username || !String(username).trim() || !password || String(password).length < 4) {
    return res.status(400).json({ error: 'Username and password (min 4 chars) required' });
  }
  const { salt, hash } = hashPassword(password);
  db.prepare('INSERT INTO admin_config (id, username, password_hash, salt) VALUES (1, ?, ?, ?)')
    .run(String(username).trim(), hash, salt);
  const token = crypto.randomBytes(24).toString('hex');
  activeTokens.set(token, { user: String(username).trim(), createdAt: Date.now() });
  res.status(201).json({ token, username: String(username).trim() });
});

// Admin login
app.post('/api/login', (req, res) => {
  const { username, password } = req.body || {};
  const row = db.prepare('SELECT username, password_hash, salt FROM admin_config WHERE id = 1').get();
  if (!row) {
    return res.status(400).json({ error: 'Admin account not configured yet' });
  }
  if (String(username || '').trim() === row.username && verifyPassword(String(password || ''), row.salt, row.password_hash)) {
    const token = crypto.randomBytes(24).toString('hex');
    activeTokens.set(token, { user: row.username, createdAt: Date.now() });
    return res.json({ token, username: row.username });
  }
  res.status(401).json({ error: 'Invalid username or password' });
});

function requireAdmin(req, res, next) {
  const auth = req.headers.authorization || '';
  const token = auth.replace(/^Bearer\s+/i, '');
  if (!activeTokens.has(token)) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  next();
}

// Change admin password
app.post('/api/admin/change-password', requireAdmin, (req, res) => {
  const { oldPassword, newPassword } = req.body || {};
  const row = db.prepare('SELECT username, password_hash, salt FROM admin_config WHERE id = 1').get();
  if (!row || !verifyPassword(String(oldPassword || ''), row.salt, row.password_hash)) {
    return res.status(400).json({ error: 'Current password is incorrect' });
  }
  if (!newPassword || String(newPassword).length < 4) {
    return res.status(400).json({ error: 'New password must be at least 4 characters' });
  }
  const { salt, hash } = hashPassword(newPassword);
  db.prepare("UPDATE admin_config SET password_hash = ?, salt = ?, updated_at = datetime('now') WHERE id = 1").run(hash, salt);
  res.json({ updated: true });
});

// Farmer Read-Only Portal by Mobile Number
app.get('/api/farmer-portal/:phone', (req, res) => {
  const last10 = String(req.params.phone || '').replace(/\D/g, '').slice(-10);
  if (!last10) return res.status(400).json({ error: 'Valid mobile number required' });
  const farmers = db.prepare('SELECT id, name, phone, village, rate_hr AS rateHr FROM farmers').all();
  const farmer = farmers.find(f => String(f.phone || '').replace(/\D/g, '').slice(-10) === last10);
  if (!farmer) return res.status(404).json({ error: 'No account found with this mobile number' });
  const entries = db.prepare(
    'SELECT id, farmer_id AS farmerId, type, mode, hours, rate, amount, date, note FROM entries WHERE farmer_id = ? ORDER BY date DESC, created_at DESC'
  ).all(farmer.id);
  res.json({ farmer, entries });
});

app.get('/api/state', requireAdmin, (_req, res) => {
  const farmers = db.prepare(
    'SELECT id, name, phone, village, rate_hr AS rateHr FROM farmers ORDER BY created_at DESC'
  ).all();
  const entries = db.prepare(
    'SELECT id, farmer_id AS farmerId, type, mode, hours, rate, amount, date, note FROM entries ORDER BY date DESC, created_at DESC'
  ).all();
  res.json({ farmers, entries });
});

app.post('/api/farmers', requireAdmin, (req, res) => {
  const { id, name, phone = '', village = DEFAULT_ADDRESS, rateHr = 80 } = req.body || {};
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'Farmer name is required' });
  const farmerId = id || 'f_' + Date.now();
  const addr = String(village).trim() || DEFAULT_ADDRESS;
  const parsedRate = parseFloat(rateHr) || 80;
  db.prepare(
    'INSERT INTO farmers (id, name, phone, village, rate_hr) VALUES (?, ?, ?, ?, ?)'
  ).run(farmerId, String(name).trim(), String(phone).trim(), addr, parsedRate);
  res.status(201).json({ id: farmerId, name: String(name).trim(), phone: String(phone).trim(), village: addr, rateHr: parsedRate });
});

app.put('/api/farmers/:id', requireAdmin, (req, res) => {
  const { name, phone = '', village = DEFAULT_ADDRESS, rateHr = 80 } = req.body || {};
  if (!name || !String(name).trim()) return res.status(400).json({ error: 'Farmer name is required' });
  const addr = String(village).trim() || DEFAULT_ADDRESS;
  const parsedRate = parseFloat(rateHr) || 80;
  const info = db.prepare(
    'UPDATE farmers SET name = ?, phone = ?, village = ?, rate_hr = ? WHERE id = ?'
  ).run(String(name).trim(), String(phone).trim(), addr, parsedRate, req.params.id);
  if (info.changes === 0) return res.status(404).json({ error: 'Farmer not found' });
  res.json({ id: req.params.id, name: String(name).trim(), phone: String(phone).trim(), village: addr, rateHr: parsedRate });
});

app.delete('/api/farmers/:id', requireAdmin, (req, res) => {
  const info = db.prepare('DELETE FROM farmers WHERE id = ?').run(req.params.id);
  if (info.changes === 0) return res.status(404).json({ error: 'Farmer not found' });
  res.json({ deleted: true, id: req.params.id });
});

app.post('/api/entries', requireAdmin, (req, res) => {
  const { id, farmerId, type, mode, hours = 0, rate = 0, amount, date, note = '' } = req.body || {};
  if (!farmerId || !type || !['water', 'payment'].includes(type) || amount == null || !date) {
    return res.status(400).json({ error: 'Missing required entry fields' });
  }
  const entryId = id || 'e_' + Date.now();
  db.prepare(
    'INSERT INTO entries (id, farmer_id, type, mode, hours, rate, amount, date, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(entryId, farmerId, type, mode || type, parseFloat(hours) || 0, parseFloat(rate) || 0, parseFloat(amount), date, String(note).trim());
  res.status(201).json({ id: entryId, farmerId, type, mode, hours: parseFloat(hours) || 0, rate: parseFloat(rate) || 0, amount: parseFloat(amount), date, note: String(note).trim() });
});

app.delete('/api/entries/:id', requireAdmin, (req, res) => {
  const info = db.prepare('DELETE FROM entries WHERE id = ?').run(req.params.id);
  if (info.changes === 0) return res.status(404).json({ error: 'Entry not found' });
  res.json({ deleted: true, id: req.params.id });
});

app.delete('/api/state', requireAdmin, (_req, res) => {
  db.prepare('DELETE FROM entries').run();
  db.prepare('DELETE FROM farmers').run();
  res.json({ cleared: true });
});

app.get('/api/export/csv', requireAdmin, (_req, res) => {
  const rows = db.prepare(`
    SELECT e.date, f.name AS farmer, f.village, e.type, e.mode, e.hours, e.rate, e.amount, e.note
    FROM entries e
    JOIN farmers f ON f.id = e.farmer_id
    ORDER BY e.date DESC
  `).all();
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
});

app.listen(PORT, () => {
  console.log(`Bohre Tubewell server running on port ${PORT}`);
});
