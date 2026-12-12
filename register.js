// register.js - one registration creates the person, parent phone, face and login together; people management
const { calcFee, ROOM_RATES } = require('./fees');
const { hashPw } = require('./auth');
const crypto = require('crypto');

module.exports = function (app, db, broadcast) {
  db.exec(`
  CREATE TABLE IF NOT EXISTS student_extra (hostel_id TEXT PRIMARY KEY, parent_name TEXT, parent_phone TEXT, face TEXT, student_phone TEXT, dob TEXT);
  CREATE TABLE IF NOT EXISTS staff (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER UNIQUE NOT NULL, name TEXT NOT NULL, phone TEXT NOT NULL, face TEXT, created_at TEXT NOT NULL);
  `);
  const cols = db.prepare('PRAGMA table_info(student_extra)').all().map(c => c.name);   // older databases get the new columns
  if (!cols.includes('student_phone')) db.exec('ALTER TABLE student_extra ADD COLUMN student_phone TEXT');
  if (!cols.includes('dob')) db.exec('ALTER TABLE student_extra ADD COLUMN dob TEXT');

  const now = () => new Date().toISOString();
  const digits = s => String(s || '').replace(/\D/g, '');
  const validFace = d => d == null || (Array.isArray(d) && d.length === 128 && d.every(x => typeof x === 'number'));
  const randomPw = () => crypto.randomBytes(5).toString('hex');

  // ---------- Register a student (warden or AO) ----------
  app.post('/api/register/student', (req, res) => {
    const b = req.body;
    const id = String(b.hostel_id || '').trim();
    let err = null;
    if (!id || !b.student_name || !b.room_number || !b.room_type || !b.gender || !b.joining_date) err = 'Please fill all required fields';
    else if (!/^[A-Za-z0-9._-]{2,30}$/.test(id)) err = 'Hostel ID: letters, numbers, dot, dash or underscore only';
    else if (ROOM_RATES[b.room_type] === undefined) err = 'Invalid room type';
    else if (b.leaving_date && b.leaving_date < b.joining_date) err = 'Leaving date cannot be before joining date';
    else if (!/^\d{4}-\d{2}-\d{2}$/.test(b.dob || '')) err = 'Enter the date of birth';
    else if (digits(b.parent_phone).length < 10) err = 'Enter the parent phone number (10 digits)';
    else if (b.student_phone && digits(b.student_phone).length < 10) err = 'Student phone must be 10 digits';
    else if (!validFace(b.face)) err = 'Invalid face data';
    if (err) return res.status(400).json({ error: err });
    const username = id.toLowerCase();
    if (db.prepare('SELECT 1 FROM hostel WHERE hostel_id=?').get(id)) return res.status(400).json({ error: 'Hostel ID already exists' });
    if (db.prepare('SELECT 1 FROM users WHERE username=?').get(username)) return res.status(400).json({ error: 'A login with this Hostel ID already exists' });
    const [y, m, d] = b.dob.split('-');
    const firstPassword = d + m + y;                       // date of birth as ddmmyyyy, changed at first login
    const facilities = Array.isArray(b.facilities) ? b.facilities : [];
    const fee = calcFee({ room_type: b.room_type, facilities, joining_date: b.joining_date, leaving_date: b.leaving_date });
    try {
      db.exec('BEGIN');
      db.prepare(`INSERT INTO hostel (hostel_id, student_name, room_number, room_type, gender, facilities, joining_date, leaving_date, hostel_fee, address)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).run(id, String(b.student_name).trim(), Number(b.room_number), b.room_type, b.gender,
        facilities.join(','), b.joining_date, b.leaving_date || '', fee.total, b.address || '');
      db.prepare(`INSERT INTO student_extra (hostel_id, parent_name, parent_phone, student_phone, dob, face) VALUES (?,?,?,?,?,?)
        ON CONFLICT(hostel_id) DO UPDATE SET parent_name=excluded.parent_name, parent_phone=excluded.parent_phone,
        student_phone=excluded.student_phone, dob=excluded.dob, face=excluded.face`)
        .run(id, String(b.parent_name || '').trim(), String(b.parent_phone).trim(), String(b.student_phone || '').trim(), b.dob, b.face ? JSON.stringify(b.face) : null);
      db.prepare("INSERT INTO users (username, password_hash, role, hostel_id, must_change, created_at) VALUES (?,?,'student',?,1,?)")
        .run(username, hashPw(firstPassword), id, now());
      db.exec('COMMIT');
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch (x) {}
      return res.status(500).json({ error: 'Could not save: ' + e.message });
    }
    broadcast('hostel');
    res.json({ ok: true, username, first_password: firstPassword, fee: fee.total, face: !!b.face });
  });

  // ---------- Register a warden or security guard (AO only) ----------
  app.post('/api/register/staff', (req, res) => {
    const { role, name, phone, face } = req.body;
    if (!['warden', 'security'].includes(role)) return res.status(400).json({ error: 'Choose warden or security' });
    if (String(name || '').trim().length < 2) return res.status(400).json({ error: 'Enter the name' });
    if (digits(phone).length < 10) return res.status(400).json({ error: 'Enter a 10 digit phone number' });
    if (!validFace(face)) return res.status(400).json({ error: 'Invalid face data' });
    let base = String(name).trim().toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.+|\.+$/g, '');
    if (base.length < 3) base = (base + '.staff').slice(0, 30);
    let username = base, n = 2;
    while (db.prepare('SELECT 1 FROM users WHERE username=?').get(username)) username = base + n++;
    const firstPassword = digits(phone).slice(-10);        // the phone number, changed at first login
    try {
      db.exec('BEGIN');
      const r = db.prepare("INSERT INTO users (username, password_hash, role, must_change, created_at) VALUES (?,?,?,1,?)")
        .run(username, hashPw(firstPassword), role, now());
      db.prepare('INSERT INTO staff (user_id, name, phone, face, created_at) VALUES (?,?,?,?,?)')
        .run(Number(r.lastInsertRowid), String(name).trim(), digits(phone).slice(-10), face ? JSON.stringify(face) : null, now());
      db.exec('COMMIT');
    } catch (e) {
      try { db.exec('ROLLBACK'); } catch (x) {}
      return res.status(500).json({ error: 'Could not save: ' + e.message });
    }
    res.json({ ok: true, username, first_password: firstPassword, face: !!face });
  });

  // ---------- People: list, reset password, remove login ----------
  app.get('/api/people', (req, res) => {
    db.prepare("DELETE FROM users WHERE role='student' AND hostel_id NOT IN (SELECT hostel_id FROM hostel)").run();
    const rows = db.prepare(`SELECT u.id, u.username, u.role, u.must_change, u.hostel_id,
        COALESCE(s.name, h.student_name, u.username) AS name,
        CASE WHEN (s.face IS NOT NULL AND s.face <> '') OR (e.face IS NOT NULL AND e.face <> '') THEN 1 ELSE 0 END AS has_face
      FROM users u LEFT JOIN staff s ON s.user_id = u.id
      LEFT JOIN hostel h ON h.hostel_id = u.hostel_id
      LEFT JOIN student_extra e ON e.hostel_id = u.hostel_id
      ORDER BY u.role, name`).all();
    res.json(req.user.role === 'ao' ? rows : rows.filter(r => r.role === 'student'));
  });
  const canManage = (actor, target) => target.id !== actor.id && target.role !== 'ao' && (actor.role === 'ao' || target.role === 'student');

  app.post('/api/people/:id/reset', (req, res) => {
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
    if (!u) return res.status(404).json({ error: 'Not found' });
    if (!canManage(req.user, u)) return res.status(403).json({ error: 'You cannot reset this account' });
    let pw = null;
    if (u.role === 'student') {
      const e = db.prepare('SELECT dob FROM student_extra WHERE hostel_id=?').get(u.hostel_id);
      if (e && /^\d{4}-\d{2}-\d{2}$/.test(e.dob || '')) { const [y, m, d] = e.dob.split('-'); pw = d + m + y; }
    } else {
      const s = db.prepare('SELECT phone FROM staff WHERE user_id=?').get(u.id);
      if (s && digits(s.phone).length >= 8) pw = digits(s.phone).slice(-10);
    }
    pw = pw || randomPw();
    db.prepare('UPDATE users SET password_hash=?, must_change=1 WHERE id=?').run(hashPw(pw), u.id);
    res.json({ ok: true, username: u.username, first_password: pw });
  });
  app.delete('/api/people/:id', (req, res) => {
    const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.params.id);
    if (!u) return res.json({ ok: true });
    if (!canManage(req.user, u)) return res.status(403).json({ error: 'You cannot remove this account' });
    db.prepare('DELETE FROM staff WHERE user_id=?').run(u.id);
    db.prepare('DELETE FROM users WHERE id=?').run(u.id);
    res.json({ ok: true });
  });
};