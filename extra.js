// extra.js - gate log, leaves, parent contacts, face data, unaccounted-student detection, parent alerts

// ===== SETTINGS (change these) =====
const ROLLCALL_TIME = '22:30';  // roll-call cutoff, 24-hour HH:MM
const SMS_AFTER_MIN = 30;       // auto SMS to parent this many minutes after a student is flagged
const CALL_AFTER_MIN = 45;      // auto voice call after this many minutes
const AUTO_ALERTS = true;       // false = only the warden's buttons send alerts
const PROVIDER = { mode: 'demo', sid: '', token: '', from: '' }; // mode: 'demo' (nothing is sent) or 'twilio'

module.exports = function (app, db, broadcast) {
  db.exec(`
  CREATE TABLE IF NOT EXISTS student_extra (hostel_id TEXT PRIMARY KEY, parent_name TEXT, parent_phone TEXT, face TEXT);
  CREATE TABLE IF NOT EXISTS gate_log (id INTEGER PRIMARY KEY AUTOINCREMENT, hostel_id TEXT NOT NULL, direction TEXT NOT NULL, reason TEXT, date TEXT NOT NULL, at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS leaves (id INTEGER PRIMARY KEY AUTOINCREMENT, hostel_id TEXT NOT NULL, from_date TEXT NOT NULL, to_date TEXT NOT NULL, reason TEXT, created_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS flags (hostel_id TEXT NOT NULL, date TEXT NOT NULL, first_seen TEXT NOT NULL, resolved TEXT, note TEXT, sms_at TEXT, call_at TEXT, PRIMARY KEY (hostel_id, date));
  CREATE TABLE IF NOT EXISTS alerts (id INTEGER PRIMARY KEY AUTOINCREMENT, hostel_id TEXT NOT NULL, type TEXT NOT NULL, message TEXT, status TEXT, created_at TEXT NOT NULL);
  `);

  const today = () => new Date().toLocaleDateString('en-CA');
  const nowIso = () => new Date().toISOString();
  const ACTIVE = `h.joining_date <= ? AND (h.leaving_date IS NULL OR h.leaving_date = '' OR h.leaving_date >= ?)`;
  const activeStudents = d => db.prepare(`SELECT h.hostel_id, h.student_name, h.room_number FROM hostel h
    WHERE ${ACTIVE} ORDER BY h.room_number, h.student_name`).all(d, d);
  const exists = id => db.prepare('SELECT 1 FROM hostel WHERE hostel_id=?').get(id);

  // ---------- Parent contacts ----------
  app.get('/api/contacts', (req, res) => {
    res.json(db.prepare(`SELECT h.hostel_id, h.student_name, h.room_number,
      COALESCE(e.parent_name,'') AS parent_name, COALESCE(e.parent_phone,'') AS parent_phone,
      CASE WHEN e.face IS NULL OR e.face = '' THEN 0 ELSE 1 END AS has_face
      FROM hostel h LEFT JOIN student_extra e ON e.hostel_id = h.hostel_id
      ORDER BY h.room_number, h.student_name`).all());
  });
  app.post('/api/contact', (req, res) => {
    const { hostel_id, parent_name, parent_phone } = req.body;
    if (!exists(hostel_id)) return res.status(404).json({ error: 'Student not found' });
    if (String(parent_phone || '').replace(/\D/g, '').length < 10) return res.status(400).json({ error: 'Enter a valid phone number' });
    db.prepare(`INSERT INTO student_extra (hostel_id, parent_name, parent_phone) VALUES (?,?,?)
      ON CONFLICT(hostel_id) DO UPDATE SET parent_name=excluded.parent_name, parent_phone=excluded.parent_phone`)
      .run(hostel_id, String(parent_name || '').trim(), String(parent_phone).trim());
    res.json({ ok: true });
  });

  // ---------- Face data (numbers only, no photos are stored) ----------
  app.get('/api/faces', (req, res) => {
    const rows = db.prepare(`SELECT h.hostel_id, h.student_name, e.face FROM student_extra e
      JOIN hostel h ON h.hostel_id = e.hostel_id WHERE e.face IS NOT NULL AND e.face <> ''`).all();
    res.json(rows.map(r => ({ hostel_id: r.hostel_id, student_name: r.student_name, descriptor: JSON.parse(r.face) })));
  });
  app.post('/api/face', (req, res) => {
    const { hostel_id, descriptor } = req.body;
    if (!exists(hostel_id)) return res.status(404).json({ error: 'Student not found' });
    if (!Array.isArray(descriptor) || descriptor.length !== 128 || descriptor.some(x => typeof x !== 'number'))
      return res.status(400).json({ error: 'Invalid face data' });
    db.prepare(`INSERT INTO student_extra (hostel_id, face) VALUES (?,?)
      ON CONFLICT(hostel_id) DO UPDATE SET face=excluded.face`).run(hostel_id, JSON.stringify(descriptor));
    res.json({ ok: true });
  });
  app.delete('/api/face/:id', (req, res) => {
    db.prepare('UPDATE student_extra SET face=NULL WHERE hostel_id=?').run(req.params.id);
    res.json({ ok: true });
  });

  // ---------- Security gate ----------
  app.get('/api/gate/students', (req, res) => {
    const d = today();
    res.json(db.prepare(`SELECT h.hostel_id, h.student_name, h.room_number,
      (SELECT direction FROM gate_log g WHERE g.hostel_id = h.hostel_id ORDER BY g.id DESC LIMIT 1) AS last_dir,
      (SELECT at FROM gate_log g WHERE g.hostel_id = h.hostel_id ORDER BY g.id DESC LIMIT 1) AS last_at
      FROM hostel h WHERE ${ACTIVE} ORDER BY h.room_number, h.student_name`).all(d, d));
  });
  app.post('/api/gate', (req, res) => {
    const { hostel_id, direction, reason } = req.body;
    if (!['Out', 'In'].includes(direction)) return res.status(400).json({ error: 'Invalid direction' });
    if (!exists(hostel_id)) return res.status(404).json({ error: 'Student not found' });
    db.prepare('INSERT INTO gate_log (hostel_id, direction, reason, date, at) VALUES (?,?,?,?,?)')
      .run(hostel_id, direction, reason || '', today(), nowIso());
    broadcast('gate');
    res.json({ ok: true });
  });
  app.get('/api/gate/log', (req, res) => {
    res.json(db.prepare(`SELECT g.id, g.hostel_id, g.direction, g.reason, g.at, h.student_name, h.room_number
      FROM gate_log g JOIN hostel h ON h.hostel_id = g.hostel_id ORDER BY g.id DESC LIMIT 40`).all());
  });

  // ---------- Approved leaves ----------
  app.get('/api/leaves', (req, res) => {
    res.json(db.prepare(`SELECT l.id, l.hostel_id, l.from_date, l.to_date, l.reason, h.student_name, h.room_number
      FROM leaves l JOIN hostel h ON h.hostel_id = l.hostel_id WHERE l.to_date >= ? ORDER BY l.from_date`).all(today()));
  });
  app.post('/api/leave', (req, res) => {
    const { hostel_id, from_date, to_date, reason } = req.body;
    if (!exists(hostel_id)) return res.status(404).json({ error: 'Student not found' });
    if (!from_date || !to_date || to_date < from_date) return res.status(400).json({ error: 'Check the leave dates' });
    db.prepare('INSERT INTO leaves (hostel_id, from_date, to_date, reason, created_at) VALUES (?,?,?,?,?)')
      .run(hostel_id, from_date, to_date, reason || '', nowIso());
    broadcast('leave');
    res.json({ ok: true });
  });
  app.delete('/api/leave/:id', (req, res) => {
    db.prepare('DELETE FROM leaves WHERE id=?').run(req.params.id);
    broadcast('leave');
    res.json({ ok: true });
  });

  // ---------- The cross-check ----------
  // present -> fine | outside / returned -> gate log explains it | on_leave -> approved | else unaccounted
  function classify(d) {
    const att = db.prepare('SELECT status FROM attendance WHERE hostel_id=? AND date=?');
    const gate = db.prepare('SELECT direction, at, date FROM gate_log WHERE hostel_id=? AND date<=? ORDER BY id DESC LIMIT 1');
    const lv = db.prepare('SELECT 1 FROM leaves WHERE hostel_id=? AND from_date<=? AND to_date>=? LIMIT 1');
    return activeStudents(d).map(s => {
      const a = att.get(s.hostel_id, d), g = gate.get(s.hostel_id, d);
      let state;
      if (a && a.status === 'Present') state = 'present';
      else if (g && g.direction === 'Out') state = 'outside';
      else if (g && g.direction === 'In') state = 'returned';
      else if ((a && a.status === 'Leave') || lv.get(s.hostel_id, d, d)) state = 'on_leave';
      else state = 'unaccounted';
      return { ...s, state, attendance: a ? a.status : null, out_at: g && g.direction === 'Out' ? g.at : null, out_date: g ? g.date : null };
    });
  }
  function cutoffPassed(d) {
    if (d < today()) return true;
    if (d > today()) return false;
    const n = new Date(), [h, m] = ROLLCALL_TIME.split(':').map(Number);
    return n.getHours() * 60 + n.getMinutes() >= h * 60 + m;
  }
  function syncFlags(d, force) {
    const rows = classify(d);
    if (!cutoffPassed(d) && !force) return { rows, list: [], waiting: true };
    const get = db.prepare('SELECT * FROM flags WHERE hostel_id=? AND date=?');
    const ins = db.prepare('INSERT INTO flags (hostel_id, date, first_seen) VALUES (?,?,?)');
    const ph = db.prepare('SELECT parent_phone FROM student_extra WHERE hostel_id=?');
    const list = [];
    for (const r of rows) {
      if (r.state !== 'unaccounted') continue;
      let f = get.get(r.hostel_id, d);
      if (!f) { ins.run(r.hostel_id, d, nowIso()); f = get.get(r.hostel_id, d); }
      if (f.resolved) continue;
      const p = ph.get(r.hostel_id);
      list.push({ ...r, first_seen: f.first_seen, sms_at: f.sms_at, call_at: f.call_at, has_phone: !!(p && p.parent_phone) });
    }
    return { rows, list, waiting: false };
  }
  app.get('/api/unaccounted', (req, res) => {
    const d = req.query.date || today();
    const { rows, list, waiting } = syncFlags(d, req.query.force === '1');
    const c = { present: 0, outside: 0, returned: 0, on_leave: 0, unaccounted: list.length };
    rows.forEach(r => { if (r.state !== 'unaccounted') c[r.state]++; });
    res.json({
      date: d, rollcall: ROLLCALL_TIME, waiting, counts: c,
      unaccounted: list.map(r => ({ ...r, minutes_open: Math.floor((Date.now() - new Date(r.first_seen)) / 60000) })),
      outside: rows.filter(r => r.state === 'outside')
    });
  });
  app.post('/api/unaccounted/resolve', (req, res) => {
    const { hostel_id, note } = req.body;
    const date = req.body.date || today();
    db.prepare(`INSERT INTO flags (hostel_id, date, first_seen, resolved, note) VALUES (?,?,?,?,?)
      ON CONFLICT(hostel_id, date) DO UPDATE SET resolved=excluded.resolved, note=excluded.note`)
      .run(hostel_id, date, nowIso(), nowIso(), note || 'Found');
    broadcast('flag');
    res.json({ ok: true });
  });

  // ---------- Parent alerts ----------
  const normPhone = p => { let s = String(p || '').replace(/[^\d+]/g, ''); if (/^\d{10}$/.test(s)) s = '+91' + s; return s; };
  async function twilio(type, to, msg) {
    const body = new URLSearchParams({ To: to, From: PROVIDER.from });
    if (type === 'SMS') body.set('Body', msg);
    else body.set('Twiml', `<Response><Say language="en-IN">${msg.replace(/[<>&]/g, ' ')}</Say></Response>`);
    const url = `https://api.twilio.com/2010-04-01/Accounts/${PROVIDER.sid}/${type === 'SMS' ? 'Messages' : 'Calls'}.json`;
    const r = await fetch(url, { method: 'POST', body,
      headers: { Authorization: 'Basic ' + Buffer.from(PROVIDER.sid + ':' + PROVIDER.token).toString('base64') } });
    if (!r.ok) throw new Error((await r.text()).slice(0, 120));
  }
  async function sendAlert(hostel_id, type) {
    const s = db.prepare(`SELECT h.student_name, h.room_number, e.parent_phone FROM hostel h
      LEFT JOIN student_extra e ON e.hostel_id = h.hostel_id WHERE h.hostel_id=?`).get(hostel_id);
    if (!s) return { ok: false, error: 'Student not found' };
    const phone = normPhone(s.parent_phone);
    const message = `RSR Engineering College Hostel: ${s.student_name} (Room ${s.room_number}) could not be found in the hostel after roll call at ${ROLLCALL_TIME}. Please contact your ward or the hostel warden.`;
    let status;
    if (!phone) status = 'no phone number saved';
    else if (PROVIDER.mode !== 'twilio') status = 'demo (not really sent)';
    else { try { await twilio(type, phone, message); status = 'sent'; } catch (e) { status = 'failed: ' + e.message; } }
    db.prepare('INSERT INTO alerts (hostel_id, type, message, status, created_at) VALUES (?,?,?,?,?)')
      .run(hostel_id, type, message, status, nowIso());
    db.prepare(`UPDATE flags SET ${type === 'SMS' ? 'sms_at' : 'call_at'}=? WHERE hostel_id=? AND date=?`).run(nowIso(), hostel_id, today());
    broadcast('alert');
    return { ok: true, status, message };
  }
  app.post('/api/alert', async (req, res) => {
    const type = req.body.type === 'CALL' ? 'CALL' : 'SMS';
    res.json(await sendAlert(req.body.hostel_id, type));
  });
  app.get('/api/alerts', (req, res) => {
    res.json(db.prepare(`SELECT a.id, a.type, a.status, a.message, a.created_at, h.student_name, h.room_number
      FROM alerts a JOIN hostel h ON h.hostel_id = a.hostel_id ORDER BY a.id DESC LIMIT 20`).all());
  });

  // Every minute: after roll call, send the automatic SMS and call to parents of still-unaccounted students
  setInterval(async () => {
    try {
      const d = today();
      if (!AUTO_ALERTS || !cutoffPassed(d)) return;
      for (const r of syncFlags(d, false).list) {
        const mins = (Date.now() - new Date(r.first_seen)) / 60000;
        if (mins >= SMS_AFTER_MIN && !r.sms_at) await sendAlert(r.hostel_id, 'SMS');
        if (mins >= CALL_AFTER_MIN && !r.call_at) await sendAlert(r.hostel_id, 'CALL');
      }
    } catch (e) { console.error('alert check failed:', e.message); }
  }, 60000);
};