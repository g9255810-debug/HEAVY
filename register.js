// register.js - one registration creates the person, parent phone, face and login together; people management
const { calcFee, ROOM_RATES } = require('./fees');
const { hashPw } = require('./auth');
const crypto = require('crypto');
const twilio = require('twilio');

module.exports = function (app, db, broadcast) {
  db.exec(`
  CREATE TABLE IF NOT EXISTS student_extra (hostel_id TEXT PRIMARY KEY, parent_name TEXT, parent_phone TEXT, face TEXT, student_phone TEXT, dob TEXT);
  CREATE TABLE IF NOT EXISTS staff (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER UNIQUE NOT NULL, name TEXT NOT NULL, phone TEXT NOT NULL, face TEXT, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS parent_phone_verifications (phone TEXT PRIMARY KEY, verified_at TEXT NOT NULL, expires_at TEXT NOT NULL);
  `);
  const cols = db.prepare('PRAGMA table_info(student_extra)').all().map(c => c.name);   // older databases get the new columns
  if (!cols.includes('student_phone')) db.exec('ALTER TABLE student_extra ADD COLUMN student_phone TEXT');
  if (!cols.includes('dob')) db.exec('ALTER TABLE student_extra ADD COLUMN dob TEXT');

  const now = () => new Date().toISOString();
  const digits = s => String(s || '').replace(/\D/g, '');
  const normalizePhone = phone => {
    const raw = String(phone || '').trim().replace(/[\s().-]/g, '');
    if (/^\d{10}$/.test(raw)) return '+91' + raw;
    const normalized = raw.startsWith('+') ? raw : '+' + raw;
    return /^\+[1-9]\d{7,14}$/.test(normalized) ? normalized : null;
  };
  const validFace = d => d == null || (Array.isArray(d) && d.length === 128 && d.every(x => typeof x === 'number'));
  const randomPw = () => crypto.randomBytes(5).toString('hex');
  const otpSendTimes = new Map();

  function verifyClient() {
    const required = ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_VERIFY_SERVICE_SID'];
    const missing = required.filter(name => !process.env[name]);
    if (missing.length) throw new Error('Parent phone verification is not configured. Set ' + required.join(', ') + '.');
    return twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN)
      .verify.v2.services(process.env.TWILIO_VERIFY_SERVICE_SID);
  }

  // ---------- Verify a parent phone before student registration ----------
  app.post('/api/register/parent-phone/send', async (req, res) => {
    const phone = normalizePhone(req.body.parent_phone);
    if (!phone) return res.status(400).json({ error: 'Enter a valid phone number in 10-digit Indian or international format.' });
    if (req.body.consent !== true) return res.status(400).json({ error: 'Confirm that the parent agreed to receive a verification SMS.' });
    let service;
    try { service = verifyClient(); }
    catch (e) { return res.status(503).json({ error: e.message }); }

    const currentTime = Date.now();
    for (const [key, sentAt] of otpSendTimes) {
      if (currentTime - sentAt >= 10 * 60 * 1000) otpSendTimes.delete(key);
    }
    const lastSent = otpSendTimes.get(phone);
    if (lastSent && currentTime - lastSent < 60 * 1000)
      return res.status(429).json({ error: 'Wait one minute before requesting another code for this number.' });

    otpSendTimes.set(phone, currentTime);
    db.prepare('DELETE FROM parent_phone_verifications WHERE expires_at<=?').run(now());
    db.prepare('DELETE FROM parent_phone_verifications WHERE phone=?').run(phone);
    try {
      const verification = await service.verifications.create({ to: phone, channel: 'sms' });
      if (verification.status !== 'pending') {
        console.error('Twilio did not start a parent phone verification:', verification.status);
        return res.status(502).json({ error: 'Twilio could not start the verification. Check the Verify service and try again.' });
      }
      res.json({ ok: true, phone, message: 'Verification code sent.' });
    } catch (e) {
      console.error('Could not send parent phone verification SMS:', e.code || e.status || 'Twilio request failed');
      res.status(502).json({ error: 'Could not send the verification SMS. Check Twilio configuration and try again.' });
    }
  });

  app.post('/api/register/parent-phone/check', async (req, res) => {
    const phone = normalizePhone(req.body.parent_phone);
    const code = String(req.body.code || '').trim();
    if (!phone) return res.status(400).json({ error: 'Enter the same valid parent phone number used to request the code.' });
    if (!/^\d{4,10}$/.test(code)) return res.status(400).json({ error: 'Enter the verification code from the SMS.' });
    let service;
    try { service = verifyClient(); }
    catch (e) { return res.status(503).json({ error: e.message }); }

    try {
      const verification = await service.verificationChecks.create({ to: phone, code });
      if (verification.status !== 'approved') return res.status(400).json({ error: 'The code is incorrect or expired. Request a new code and try again.' });
      const verifiedAt = now();
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
      db.prepare(`INSERT INTO parent_phone_verifications (phone, verified_at, expires_at) VALUES (?,?,?)
        ON CONFLICT(phone) DO UPDATE SET verified_at=excluded.verified_at, expires_at=excluded.expires_at`)
        .run(phone, verifiedAt, expiresAt);
      res.json({ ok: true, phone, message: 'Parent phone verified. Complete registration within 10 minutes.' });
    } catch (e) {
      console.error('Could not check parent phone verification:', e.code || e.status || 'Twilio request failed');
      res.status(502).json({ error: 'Could not check the code with Twilio. Try again.' });
    }
  });

  // ---------- Register a student (warden or AO) ----------
  app.post('/api/register/student', (req, res) => {
    const b = req.body;
    const id = String(b.hostel_id || '').trim();
    const parentPhone = normalizePhone(b.parent_phone);
    let err = null;
    if (!id || !b.student_name || !b.room_number || !b.room_type || !b.gender || !b.joining_date) err = 'Please fill all required fields';
    else if (!/^[A-Za-z0-9._-]{2,30}$/.test(id)) err = 'Hostel ID: letters, numbers, dot, dash or underscore only';
    else if (ROOM_RATES[b.room_type] === undefined) err = 'Invalid room type';
    else if (b.leaving_date && b.leaving_date < b.joining_date) err = 'Leaving date cannot be before joining date';
    else if (!/^\d{4}-\d{2}-\d{2}$/.test(b.dob || '')) err = 'Enter the date of birth';
    else if (!parentPhone) err = 'Enter a valid parent phone number in 10-digit Indian or international format.';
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
      const verification = db.prepare('DELETE FROM parent_phone_verifications WHERE phone=? AND expires_at>?')
        .run(parentPhone, now());
      if (!verification.changes) {
        db.exec('ROLLBACK');
        return res.status(400).json({ error: 'Verify the parent phone number before registering this student.' });
      }
      db.prepare(`INSERT INTO hostel (hostel_id, student_name, room_number, room_type, gender, facilities, joining_date, leaving_date, hostel_fee, address)
        VALUES (?,?,?,?,?,?,?,?,?,?)`).run(id, String(b.student_name).trim(), Number(b.room_number), b.room_type, b.gender,
        facilities.join(','), b.joining_date, b.leaving_date || '', fee.total, b.address || '');
      db.prepare(`INSERT INTO student_extra (hostel_id, parent_name, parent_phone, student_phone, dob, face) VALUES (?,?,?,?,?,?)
        ON CONFLICT(hostel_id) DO UPDATE SET parent_name=excluded.parent_name, parent_phone=excluded.parent_phone,
        student_phone=excluded.student_phone, dob=excluded.dob, face=excluded.face`)
        .run(id, String(b.parent_name || '').trim(), parentPhone, String(b.student_phone || '').trim(), b.dob, b.face ? JSON.stringify(b.face) : null);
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