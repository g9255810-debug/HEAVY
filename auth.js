// auth.js - login, roles (ao, warden, security, student) and the lock on every API route
const crypto = require('crypto');
const { calcFee } = require('./fees');

const SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
if (!process.env.JWT_SECRET) console.warn('JWT_SECRET is not set: using a temporary secret. Everyone is logged out whenever the server restarts.');

// ===== Password hashing and sign-in tokens, using only Node's built-in crypto =====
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

// ===== WHO MAY CALL WHAT (first match wins). Anything not listed is for the warden and AO only. =====
// The AO is the top account: wherever 'warden' is allowed, 'ao' is allowed too.
const RULES = [
  ['POST', /^\/login$/, 'public'],
  // Twilio callbacks are public only at the API guard; their handlers validate signatures.
  ['POST', /^\/twilio\/leave-parent-calls\/\d+\/(?:response|status)$/, 'public'],
  ['GET',  /^\/events$/, 'any'],
  ['POST', /^\/password$/, 'any'],
  ['GET',  /^\/me$/, ['student']],
  ['POST', /^\/leave-requests$/, ['student']],
  ['GET',  /^\/my-leaves$/, ['student']],
  ['GET',  /^\/gate\/students$/, ['security', 'warden']],
  ['GET',  /^\/gate\/log$/, ['security', 'warden']],
  ['GET',  /^\/gate\/register$/, ['security', 'warden']],
  ['POST', /^\/gate$/, ['security', 'warden']],
  ['POST', /^\/gate\/scan$/, ['security', 'warden']],
  ['POST', /^\/gate\/record$/, ['security', 'warden']],
  ['POST', /^\/register\/staff$/, ['ao']]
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

  // ---------- The AO account (the top account) ----------
  const aoUser = (process.env.AO_USER || 'ao').toLowerCase();
  const aoPass = process.env.AO_PASS || 'ChangeMe@123';
  db.prepare("SELECT id FROM users WHERE password_hash NOT LIKE '%:%'").all().forEach(u =>   // old-format hashes: lock them
    db.prepare('UPDATE users SET password_hash=?, must_change=1 WHERE id=?').run(hashPw(crypto.randomBytes(12).toString('hex')), u.id));
  if (!db.prepare("SELECT 1 FROM users WHERE role='ao' LIMIT 1").get()) {
    db.prepare("INSERT INTO users (username, password_hash, role, must_change, created_at) VALUES (?,?,'ao',?,?)")
      .run(aoUser, hashPw(aoPass), process.env.AO_PASS ? 0 : 1, now());
    console.log(`Created the AO login "${aoUser}"` + (process.env.AO_PASS ? '.' : ' with the default password. Change it after you sign in.'));
  }
  if (process.env.RESET_AO === 'yes' && process.env.AO_PASS) {   // emergency: force the AO password back to AO_PASS
    const ex = db.prepare("SELECT id FROM users WHERE role='ao' ORDER BY id LIMIT 1").get();
    if (ex) { db.prepare('UPDATE users SET password_hash=?, must_change=0 WHERE id=?').run(hashPw(aoPass), ex.id); console.log('Reset the AO password from AO_PASS.'); }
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
    const role = req.user.role;
    const ok = allowed === 'any' || allowed.includes(role) || (role === 'ao' && allowed.includes('warden'));
    if (!ok) return res.status(403).json({ error: 'Your role is not allowed to do this' });
    next();
  }
  app.use('/api', guard);

  // ---------- Login: the chosen role must match the account (5 wrong tries = 5 minute wait) ----------
  const fails = new Map();
  app.post('/api/login', (req, res) => {
    const username = String(req.body.username || '').trim().toLowerCase();
    const f = fails.get(username) || { n: 0, t: Date.now() };
    if (Date.now() - f.t > 5 * 60 * 1000) { f.n = 0; f.t = Date.now(); }
    if (f.n >= 5) return res.status(429).json({ error: 'Too many wrong attempts. Wait 5 minutes, or ask the AO to reset your password.' });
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
    if (new_password === old_password) return res.status(400).json({ error: 'Choose a different password' });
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

  // ---------- Reports for warden and AO (no parent phones, no addresses) ----------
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
};
module.exports.hashPw = hashPw;