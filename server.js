const express = require('express');
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const { calcFee, ROOM_RATES } = require('./fees');

const db = new DatabaseSync('hostel.db');
db.exec(`CREATE TABLE IF NOT EXISTS hostel (
  hostel_id TEXT PRIMARY KEY,
  student_name TEXT NOT NULL,
  room_number INTEGER NOT NULL,
  room_type TEXT NOT NULL,
  gender TEXT NOT NULL,
  facilities TEXT,
  joining_date TEXT NOT NULL,
  leaving_date TEXT,
  hostel_fee INTEGER NOT NULL,
  address TEXT
);
CREATE TABLE IF NOT EXISTS attendance (
  hostel_id TEXT NOT NULL,
  date TEXT NOT NULL,
  status TEXT NOT NULL,
  marked_at TEXT NOT NULL,
  PRIMARY KEY (hostel_id, date)
);`);

const app = express();
app.use(express.json({limit: '1mb'}));
app.use(express.static(path.join(__dirname, 'public')));

// Login, roles and the lock on every /api route (must come before the routes below)
require('./auth')(app, db);
require('./register')(app, db, broadcast);

// ---------- Live updates (Server-Sent Events) ----------
const clients = new Set();
app.get('/api/events', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  res.flushHeaders();
  res.write('retry: 2000\n\n');
  clients.add(res);
  req.on('close', () => clients.delete(res));
});
function broadcast(type, data = {}) {
  const msg = `data: ${JSON.stringify({ type, ...data })}\n\n`;
  clients.forEach(c => c.write(msg));
}
setInterval(() => clients.forEach(c => c.write(': ping\n\n')), 25000);

// ---------- Helpers ----------
function check(b) {
  if (!b.hostel_id || !b.student_name || !b.room_number || !b.room_type || !b.gender || !b.joining_date)
    return 'Please fill all required fields';
  if (ROOM_RATES[b.room_type] === undefined) return 'Invalid room type';
  if (b.leaving_date && b.leaving_date < b.joining_date) return 'Leaving date cannot be before joining date';
  return null;
}
// The fee is always calculated on the server, never trusted from the browser.
const vals = b => [b.hostel_id.trim(), b.student_name.trim(), Number(b.room_number), b.room_type, b.gender,
  (b.facilities || []).join(','), b.joining_date, b.leaving_date || '', calcFee(b).total, b.address || ''];
const today = () => new Date().toLocaleDateString('en-CA');

// ---------- Fee preview ----------
app.get('/api/fee', (req, res) => {
  res.json(calcFee({
    room_type: req.query.room_type,
    facilities: String(req.query.facilities || '').split(',').filter(Boolean),
    joining_date: req.query.joining_date,
    leaving_date: req.query.leaving_date
  }));
});

// ---------- Hostel records ----------
app.get('/api/hostel', (req, res) => {
  const q = `%${(req.query.q || '').trim()}%`;
  res.json(db.prepare(`SELECT * FROM hostel WHERE hostel_id LIKE ? OR student_name LIKE ?
    OR CAST(room_number AS TEXT) LIKE ? OR room_type LIKE ? ORDER BY room_number`).all(q, q, q, q));
});
app.get('/api/hostel/:id', (req, res) => {
  const r = db.prepare('SELECT * FROM hostel WHERE hostel_id=?').get(req.params.id);
  r ? res.json(r) : res.status(404).json({ error: 'Not found' });
});
app.post('/api/hostel', (req, res) => {
  const err = check(req.body);
  if (err) return res.status(400).json({ error: err });
  try {
    db.prepare('INSERT INTO hostel VALUES (?,?,?,?,?,?,?,?,?,?)').run(...vals(req.body));
    broadcast('hostel');
    res.json({ ok: true });
  } catch (e) { res.status(400).json({ error: 'Hostel ID already exists' }); }
});
app.put('/api/hostel/:id', (req, res) => {
  const err = check(req.body);
  if (err) return res.status(400).json({ error: err });
  const v = vals(req.body);
  db.prepare(`UPDATE hostel SET student_name=?, room_number=?, room_type=?, gender=?, facilities=?,
    joining_date=?, leaving_date=?, hostel_fee=?, address=? WHERE hostel_id=?`).run(...v.slice(1), req.params.id);
  broadcast('hostel');
  res.json({ ok: true });
});
app.delete('/api/hostel/:id', (req, res) => {
  db.prepare('DELETE FROM hostel WHERE hostel_id=?').run(req.params.id);
  db.prepare('DELETE FROM attendance WHERE hostel_id=?').run(req.params.id);
  broadcast('hostel');
  res.json({ ok: true });
});

// ---------- Attendance ----------
const STATUSES = ['Present', 'Absent', 'Leave'];
const ACTIVE = `h.joining_date <= ? AND (h.leaving_date IS NULL OR h.leaving_date = '' OR h.leaving_date >= ?)`;

app.get('/api/attendance', (req, res) => {
  const d = req.query.date || today();
  res.json(db.prepare(`SELECT h.hostel_id, h.student_name, h.room_number, a.status
    FROM hostel h LEFT JOIN attendance a ON a.hostel_id = h.hostel_id AND a.date = ?
    WHERE ${ACTIVE} ORDER BY h.room_number, h.student_name`).all(d, d, d));
});
app.post('/api/attendance', (req, res) => {
  const { hostel_id, status } = req.body;
  const date = req.body.date || today();
  if (!STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid status' });
  if (!db.prepare('SELECT 1 FROM hostel WHERE hostel_id=?').get(hostel_id))
    return res.status(404).json({ error: 'Student not found' });
  db.prepare(`INSERT INTO attendance (hostel_id, date, status, marked_at) VALUES (?,?,?,?)
    ON CONFLICT(hostel_id, date) DO UPDATE SET status=excluded.status, marked_at=excluded.marked_at`)
    .run(hostel_id, date, status, new Date().toISOString());
  broadcast('attendance', { date });
  res.json({ ok: true });
});
// Mark every student who is still unmarked
app.post('/api/attendance/all', (req, res) => {
  const date = req.body.date || today();
  const status = STATUSES.includes(req.body.status) ? req.body.status : 'Present';
  const rows = db.prepare(`SELECT h.hostel_id FROM hostel h
    LEFT JOIN attendance a ON a.hostel_id = h.hostel_id AND a.date = ?
    WHERE a.status IS NULL AND ${ACTIVE}`).all(date, date, date);
  const ins = db.prepare('INSERT INTO attendance (hostel_id, date, status, marked_at) VALUES (?,?,?,?)');
  for (const r of rows) ins.run(r.hostel_id, date, status, new Date().toISOString());
  broadcast('attendance', { date });
  res.json({ ok: true, marked: rows.length });
});

require('./extra')(app, db, broadcast);
require('./stage2')(app, db, broadcast);
// Any error becomes a readable JSON message instead of an HTML page, and the server keeps running
app.use((err, req, res, next) => {
  console.error('Request error:', err);
  if (res.headersSent) return next(err);
  res.status(err.status || 500).json({ error: err.status === 413 ? 'Request too large' : 'Server error: ' + err.message });
});
process.on('uncaughtException', e => console.error('Uncaught exception:', e));
process.on('unhandledRejection', e => console.error('Unhandled rejection:', e));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('RSR Hostel running on port ' + PORT));