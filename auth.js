// auth.js - login, roles (student, warden, security, ao), and the lock on every API route
const crypto = require('crypto');
const { calcFee } = require('./fees');

const SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.JWT_SECRET) console.warn('JWT_SECRET is not set: using a temporary secret. Everyone is logged out whenever the server restarts.');

// ===== Password hashing and sign-in tokens, using only Node's built-in crypto (nothing to install) =====
function hashPw(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  return salt + ':' + crypto.scryptSync(String(pw), salt, 32).toString('hex');
}
function checkPw(pw, stored) {
  const [salt, h] = String(stored || '').split(':');
  if (!salt || !h) return false;
  const a = Buffer.from(h, 'hex'), b = crypto.scryptSync(String(pw), salt, 32);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function signToken(payload) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + 8 * 3600 * 1000 })).toString('base64url');
  return body + '.' + crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
}
function verifyToken(token) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig) throw new Error('bad token');
  const good = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) throw new Error('bad signature');
  const data = JSON.parse(Buffer.from(body, 'base64url').toString());
  if (Date.now() > data.exp) throw new Error('expired');
  return data;
}

// ===== WHO MAY CALL WHAT (first match wins; anything not listed is warden-only) =====
const RULES = [
  ['POST', /^\/login$/, 'public'],
  ['GET',  /^\/events$/, 'any'],
  ['POST', /^\/password$/, 'any'],
  ['GET',  /^\/me$/, ['student']],
  ['GET',  /^\/gate\/students$/, ['security', 'warden']],
  ['GET',  /^\/gate\/log$/, ['security', 'warden']],
  ['POST', /^\/gate$/, ['security', 'warden']],
  ['GET',  /^\/reports\/summary$/, ['ao', 'warden']]
];

module.exports = function (app, db) {
  db.exec(`CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL,
    hostel_id TEXT,
    must_change INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`);
  const today = () => new Date().toLocaleDateString('en-CA');
  const now = () => new Date().toISOString();

  // ---------- Warden account setup ----------
  const wu = (process.env.WARDEN_USER || 'warden').toLowerCase();
  const wp = process.env.WARDEN_PASS || 'warden123';
  // Accounts made by the older version used a different password format: fix them
  db.prepare("SELECT id, role FROM users WHERE password_hash NOT LIKE '%:%'").all().forEach(u => {
    const fresh = u.role === 'warden' ? wp : crypto.randomBytes(12).toString('hex');
    db.prepare('UPDATE users SET password_hash=?, must_change=? WHERE id=?').run(hashPw(fresh), u.role === 'warden' ? 0 : 1, u.id);
  });
  if (!db.prepare("SELECT 1 FROM users WHERE role='warden' LIMIT 1").get()) {
    db.prepare("INSERT INTO users (username, password_hash, role, created_at) VALUES (?,?,'warden',?)").run(wu, hashPw(wp), now());
    console.log(`Created first warden login "${wu}". Change its password after you sign in.`);
  }
  // Set RESET_WARDEN=yes (and WARDEN_PASS) to force the warden password back to WARDEN_PASS
  if (process.env.RESET_WARDEN === 'yes' && process.env.WARDEN_PASS) {
    const ex = db.prepare('SELECT id FROM users WHERE username=?').get(wu);
    if (ex) db.prepare("UPDATE users SET password_hash=?, role='warden', must_change=0 WHERE id=?").run(hashPw(wp), ex.id);
    else db.prepare("INSERT INTO users (username, password_hash, role, created_at) VALUES (?,?,'warden',?)").run(wu, hashPw(wp), now());
    console.log(`Reset the password of "${wu}" from WARDEN_PASS.`);
  }

  // ---------- The lock: runs before every /api route ----------
  function guard(req, res, next) {
    const rule = RULES.find(r => r[0] === req.method && r[1].test(req.path));
    const allowed = rule ? rule[2] : ['warden'];
    if (allowed === 'public') return next();
    const h = req.headers.authorization || '';
    const token = h.startsWith('Bearer ') ? h.slice(7) : (req.path === '/events' ? req.query.token : '');
    try { req.user = verifyToken(token); }
    catch (e) { return res.status(401).json({ error: 'Please sign in' }); }
    if (allowed !== 'any' && !allowed.includes(req.user.role))
      return res.status(403).json({ error: 'Your role is not allowed to do this' });
    next();
  }
  app.use('/api', guard);

  // ---------- Login: the chosen role must match the account (5 wrong tries = 5 minute wait) ----------
  const fails = new Map();
  app.post('/api/login', (req, res) => {
    const username = String(req.body.username || '').trim().toLowerCase();
    const f = fails.get(username) || { n: 0, t: Date.now() };
    if (Date.now() - f.t > 5 * 60 * 1000) { f.n = 0; f.t = Date.now(); }
    if (f.n >= 5) return res.status(429).json({ error: 'Too many wrong attempts. Wait 5 minutes, or ask the warden to restart the server.' });
    const u = db.prepare('SELECT * FROM users WHERE username=?').get(username);
    if (!u || !checkPw(String(req.body.password || ''), u.password_hash)) {
      fails.set(username, { n: f.n + 1, t: f.t });
      return res.status(401).json({ error: 'Wrong username or password' });
    }
    if (req.body.role && req.body.role !== u.role)
      return res.status(401).json({ error: 'This is a ' + u.role + ' account. Choose "' + u.role + '" at the top.' });
    fails.delete(username);
    const token = signToken({ id: u.id, username: u.username, role: u.role, hostel_id: u.hostel_id });
    res.json({ token, role: u.role, username: u.username, must_change: !!u.must_change });
  });

  app.post('/api/password', (req, res) => {
    const { old_password, new_password } = req.body;
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.user.id);
    if (!u || !checkPw(String(old_password || ''), u.password_hash))
      return res.status(400).json({ error: 'Current password is wrong' });
    if (String(new_password || '').length < 8) return res.status(400).json({ error: 'New password must be at least 8 characters' });
    db.prepare('UPDATE users SET password_hash=?, must_change=0 WHERE id=?').run(hashPw(new_password), u.id);
    res.json({ ok: true });
  });

  // ---------- Student: only their own data ----------
  app.get('/api/me', (req, res) => {
    const id = req.user.hostel_id;
    const s = db.prepare('SELECT * FROM hostel WHERE hostel_id=?').get(id);
    if (!s) return res.status(404).json({ error: 'No hostel record is linked to this account' });
    const fee = calcFee({ room_type: s.room_type, facilities: (s.facilities || '').split(',').filter(Boolean),
      joining_date: s.joining_date, leaving_date: s.leaving_date });
    const att = db.prepare('SELECT date, status FROM attendance WHERE hostel_id=? ORDER BY date DESC LIMIT 30').all(id);
    const counts = { Present: 0, Absent: 0, Leave: 0 };
    att.forEach(a => { counts[a.status] = (counts[a.status] || 0) + 1; });
    const t = att.find(a => a.date === today());
    const g = db.prepare('SELECT direction, at FROM gate_log WHERE hostel_id=? ORDER BY id DESC LIMIT 1').get(id);
    res.json({ student: { ...s }, fee, attendance: att, counts, today_status: t ? t.status : null, gate: g || null });
  });

  // ---------- AO and warden: reports (no parent phones, no addresses) ----------
  app.get('/api/reports/summary', (req, res) => {
    const d = today();
    const students = db.prepare('SELECT hostel_id, student_name, room_number, room_type, hostel_fee FROM hostel ORDER BY room_number').all();
    const by = {};
    students.forEach(s => {
      by[s.room_type] = by[s.room_type] || { room_type: s.room_type, count: 0, fees: 0 };
      by[s.room_type].count++; by[s.room_type].fees += s.hostel_fee;
    });
    const act = db.prepare(`SELECT count(*) AS n FROM hostel h WHERE h.joining_date <= ?
      AND (h.leaving_date IS NULL OR h.leaving_date = '' OR h.leaving_date >= ?)`).get(d, d).n;
    const t = { Present: 0, Absent: 0, Leave: 0 };
    db.prepare('SELECT status, count(*) AS n FROM attendance WHERE date=? GROUP BY status').all(d)
      .forEach(r => { t[r.status] = r.n; });
    res.json({
      total_students: students.length, rooms: new Set(students.map(s => s.room_number)).size,
      total_fees: students.reduce((a, s) => a + s.hostel_fee, 0), by_type: Object.values(by),
      today: { ...t, unmarked: Math.max(act - t.Present - t.Absent - t.Leave, 0) }, students
    });
  });

  // ---------- Warden: manage accounts ----------
  const STAFF = ['warden', 'security', 'ao'];
  const ALPH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const temp = () => Array.from({ length: 8 }, () => ALPH[crypto.randomInt(ALPH.length)]).join('');
  const cleanup = () => db.prepare("DELETE FROM users WHERE role='student' AND hostel_id NOT IN (SELECT hostel_id FROM hostel)").run();

  app.get('/api/users', (req, res) => {
    cleanup();
    res.json(db.prepare('SELECT id, username, role, hostel_id, must_change, created_at FROM users ORDER BY role, username').all());
  });
  app.post('/api/users', (req, res) => {
    const username = String(req.body.username || '').trim().toLowerCase();
    const { password, role } = req.body;
    if (!/^[a-z0-9._-]{3,30}$/.test(username)) return res.status(400).json({ error: 'Username: 3 to 30 letters, numbers, dot, dash or underscore' });
    if (!STAFF.includes(role)) return res.status(400).json({ error: 'Choose warden, security or ao' });
    if (String(password || '').length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
    try {
      db.prepare('INSERT INTO users (username, password_hash, role, must_change, created_at) VALUES (?,?,?,1,?)')
        .run(username, hashPw(password), role, now());
      res.json({ ok: true });
    } catch (e) { res.status(400).json({ error: 'That username already exists' }); }
  });
  app.post('/api/users/students', (req, res) => {
    cleanup();
    const rows = db.prepare(`SELECT h.hostel_id, h.student_name FROM hostel h
      WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.username = lower(h.hostel_id)) ORDER BY h.room_number`).all();
    const ins = db.prepare("INSERT INTO users (username, password_hash, role, hostel_id, must_change, created_at) VALUES (?,?,'student',?,1,?)");
    const out = rows.map(r => {
      const pw = temp();
      ins.run(r.hostel_id.toLowerCase(), hashPw(pw), r.hostel_id, now());
      return { username: r.hostel_id.toLowerCase(), name: r.student_name, password: pw };
    });
    res.json({ created: out });
  });
  app.post('/api/users/:id/reset', (req, res) => {
    if (String(req.body.password || '').length < 8) return res.status(400).json({ error: 'Password must be at least 8 characters' });
    db.prepare('UPDATE users SET password_hash=?, must_change=1 WHERE id=?').run(hashPw(req.body.password), req.params.id);
    res.json({ ok: true });
  });
  app.delete('/api/users/:id', (req, res) => {
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
    if (!u) return res.json({ ok: true });
    if (u.id === req.user.id) return res.status(400).json({ error: 'You cannot delete your own account' });
    if (u.role === 'warden' && db.prepare("SELECT count(*) AS n FROM users WHERE role='warden'").get().n <= 1)
      return res.status(400).json({ error: 'Keep at least one warden account' });
    db.prepare('DELETE FROM users WHERE id=?').run(u.id);
    res.json({ ok: true });
  });
};