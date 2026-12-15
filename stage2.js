// stage2.js - face attendance (students and staff), leave approval with face, gate with face and photo
module.exports = function (app, db, broadcast) {
  const FACE_MATCH = 0.55;   // a face closer than this counts as the same person (lower = stricter)

  const today = () => new Date().toLocaleDateString('en-CA');
  const now = () => new Date().toISOString();
  const okDate = s => /^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) ? String(s) : null;
  const dateFromClient = s => {            // the browser's own date, if it is within a day of the server's date
    const d = okDate(s);
    return d && Math.abs(new Date(d) - new Date(today())) / 86400000 <= 1.5 ? d : today();
  };
  const ACTIVE = `h.joining_date <= ? AND (h.leaving_date IS NULL OR h.leaving_date = '' OR h.leaving_date >= ?)`;

  // ---------- Database additions ----------
  db.exec(`
  CREATE TABLE IF NOT EXISTS staff_attendance (user_id INTEGER NOT NULL, date TEXT NOT NULL, marked_at TEXT NOT NULL, PRIMARY KEY (user_id, date));
  CREATE TABLE IF NOT EXISTS leave_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT, hostel_id TEXT NOT NULL, from_date TEXT NOT NULL, to_date TEXT NOT NULL, reason TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending', requested_at TEXT NOT NULL, decided_by TEXT, decided_at TEXT);
  `);
  const addCol = (table, col, type) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
    if (!cols.includes(col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`);
  };
  addCol('attendance', 'method', 'TEXT');
  addCol('gate_log', 'photo', 'TEXT'); addCol('gate_log', 'by_user', 'TEXT'); addCol('gate_log', 'method', 'TEXT');
  addCol('leaves', 'approved_by', 'TEXT'); addCol('leaves', 'face_ok', 'INTEGER'); addCol('leaves', 'request_id', 'INTEGER');

  const staffName = u => {
    const s = db.prepare('SELECT name FROM staff WHERE user_id=?').get(u.id);
    return s ? s.name : u.username;
  };
  const setAttendance = (id, date, status, method) => db.prepare(`
    INSERT INTO attendance (hostel_id, date, status, marked_at, method) VALUES (?,?,?,?,?)
    ON CONFLICT(hostel_id, date) DO UPDATE SET status=excluded.status, marked_at=excluded.marked_at, method=excluded.method`)
    .run(id, date, status, now(), method);
  const leaveOn = (id, d) => db.prepare('SELECT reason, approved_by FROM leaves WHERE hostel_id=? AND from_date<=? AND to_date>=? ORDER BY id DESC LIMIT 1').get(id, d, d);

  // ---------- Face matching on the server ----------
  const validDesc = d => Array.isArray(d) && d.length === 128 && d.every(x => typeof x === 'number');
  function loadFaces() {
    const out = [];
    db.prepare(`SELECT h.hostel_id AS id, h.student_name AS name, e.face FROM student_extra e JOIN hostel h ON h.hostel_id = e.hostel_id
      WHERE e.face IS NOT NULL AND e.face <> ''`).all().forEach(r => out.push({ kind: 'student', id: r.id, name: r.name, vec: JSON.parse(r.face) }));
    db.prepare(`SELECT s.user_id AS id, s.name, u.role, s.face FROM staff s JOIN users u ON u.id = s.user_id
      WHERE s.face IS NOT NULL AND s.face <> ''`).all().forEach(r => out.push({ kind: 'staff', id: r.id, name: r.name, role: r.role, vec: JSON.parse(r.face) }));
    return out;
  }
  const dist = (a, b) => { let s = 0; for (let i = 0; i < 128; i++) { const d = a[i] - b[i]; s += d * d; } return Math.sqrt(s); };
  function identify(desc) {
    const faces = loadFaces();
    let best = null, bd = 99;
    for (const f of faces) { const d = dist(desc, f.vec); if (d < bd) { bd = d; best = f; } }
    if (!best) return { match: null, closest: null, enrolled: 0 };
    const info = { kind: best.kind, id: best.id, name: best.name, role: best.role || null, distance: Number(bd.toFixed(3)) };
    return { match: bd <= FACE_MATCH ? info : null, closest: info, enrolled: faces.length };
  }
  app.post('/api/face/identify', (req, res) => {
    if (!validDesc(req.body.descriptor)) return res.status(400).json({ error: 'Invalid face data' });
    res.json(identify(req.body.descriptor));
  });

  // ---------- Attendance by face ----------
  app.post('/api/attendance/face', (req, res) => {
    if (!validDesc(req.body.descriptor)) return res.status(400).json({ error: 'Invalid face data' });
    const date = dateFromClient(req.body.date);
    const r = identify(req.body.descriptor);
    if (!r.enrolled) return res.json({ ok: false, message: 'No faces are enrolled yet.' });
    if (!r.match) return res.json({ ok: false, message: 'Face not recognised', closest: r.closest });
    const m = r.match;
    if (m.kind === 'staff') {
      const had = db.prepare('SELECT 1 FROM staff_attendance WHERE user_id=? AND date=?').get(m.id, date);
      db.prepare('INSERT INTO staff_attendance (user_id, date, marked_at) VALUES (?,?,?) ON CONFLICT(user_id, date) DO NOTHING').run(m.id, date, now());
      broadcast('attendance', { date });
      return res.json({ ok: true, kind: 'staff', name: m.name, role: m.role, already: !!had, distance: m.distance });
    }
    const s = db.prepare('SELECT student_name, room_number, joining_date, leaving_date FROM hostel WHERE hostel_id=?').get(m.id);
    if (!s || s.joining_date > date || (s.leaving_date && s.leaving_date < date))
      return res.json({ ok: false, kind: 'student', name: m.name, message: 'Not currently living in the hostel' });
    const g = db.prepare('SELECT direction FROM gate_log WHERE hostel_id=? ORDER BY id DESC LIMIT 1').get(m.id);
    if (leaveOn(m.id, date) && g && g.direction === 'Out')
      return res.json({ ok: false, kind: 'student', name: m.name, message: 'On approved leave and outside the gate, so not marked present' });
    const prev = db.prepare('SELECT status FROM attendance WHERE hostel_id=? AND date=?').get(m.id, date);
    setAttendance(m.id, date, 'Present', 'face');
    broadcast('attendance', { date });
    res.json({ ok: true, kind: 'student', name: m.name, room: s.room_number, already: !!prev && prev.status === 'Present', distance: m.distance });
  });

  app.post('/api/attendance/manual', (req, res) => {
    const { hostel_id, status } = req.body;
    const date = okDate(req.body.date) || today();
    if (!['Present', 'Absent', 'Leave'].includes(status)) return res.status(400).json({ error: 'Invalid status' });
    if (!db.prepare('SELECT 1 FROM hostel WHERE hostel_id=?').get(hostel_id)) return res.status(404).json({ error: 'Student not found' });
    setAttendance(hostel_id, date, status, 'manual');
    broadcast('attendance', { date });
    res.json({ ok: true });
  });

  // The board under the camera: who is present, absent, on leave, and the staff
  app.get('/api/attendance/board', (req, res) => {
    const d = okDate(req.query.date) || today();
    const rows = db.prepare(`SELECT h.hostel_id, h.student_name AS name, h.room_number AS room, a.status, a.marked_at, a.method
      FROM hostel h LEFT JOIN attendance a ON a.hostel_id = h.hostel_id AND a.date = ?
      WHERE ${ACTIVE} ORDER BY h.room_number, h.student_name`).all(d, d, d);
    const present = [], absent = [], leave = [];
    rows.forEach(r => {
      const lv = leaveOn(r.hostel_id, d);
      if (r.status === 'Present') present.push({ hostel_id: r.hostel_id, name: r.name, room: r.room, at: r.marked_at, method: r.method || 'manual' });
      else if (r.status === 'Leave' || (!r.status && lv)) leave.push({ hostel_id: r.hostel_id, name: r.name, room: r.room, reason: lv ? lv.reason : '', approved_by: lv ? lv.approved_by : '' });
      else absent.push({ hostel_id: r.hostel_id, name: r.name, room: r.room, marked: r.status || null });
    });
    present.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    const staff = db.prepare(`SELECT s.user_id AS id, s.name, u.role, sa.marked_at AS at FROM staff s JOIN users u ON u.id = s.user_id
      LEFT JOIN staff_attendance sa ON sa.user_id = s.user_id AND sa.date = ? ORDER BY s.name`).all(d);
    res.json({ date: d, counts: { present: present.length, absent: absent.length, leave: leave.length, staff_present: staff.filter(s => s.at).length, staff_total: staff.length },
      present, absent, leave, staff });
  });

  // ---------- Leave: student requests, warden approves with the student's face ----------
  app.post('/api/leave-requests', (req, res) => {
    const { from_date, to_date, reason } = req.body;
    if (!okDate(from_date) || !okDate(to_date) || to_date < from_date) return res.status(400).json({ error: 'Check the leave dates' });
    if (String(reason || '').trim().length < 3) return res.status(400).json({ error: 'Write the reason for leave' });
    db.prepare('INSERT INTO leave_requests (hostel_id, from_date, to_date, reason, requested_at) VALUES (?,?,?,?,?)')
      .run(req.user.hostel_id, from_date, to_date, String(reason).trim(), now());
    broadcast('leave');
    res.json({ ok: true });
  });
  app.get('/api/my-leaves', (req, res) => {
    res.json(db.prepare('SELECT id, from_date, to_date, reason, status, decided_by, requested_at FROM leave_requests WHERE hostel_id=? ORDER BY id DESC LIMIT 20').all(req.user.hostel_id));
  });
  app.get('/api/leave-requests', (req, res) => {
    res.json(db.prepare(`SELECT r.id, r.hostel_id, r.from_date, r.to_date, r.reason, r.requested_at, h.student_name AS name, h.room_number AS room
      FROM leave_requests r JOIN hostel h ON h.hostel_id = r.hostel_id WHERE r.status = 'pending' ORDER BY r.id`).all());
  });
  app.post('/api/leave-requests/:id/reject', (req, res) => {
    db.prepare("UPDATE leave_requests SET status='rejected', decided_by=?, decided_at=? WHERE id=? AND status='pending'").run(staffName(req.user), now(), req.params.id);
    broadcast('leave');
    res.json({ ok: true });
  });
  app.get('/api/leave/list', (req, res) => {
    res.json(db.prepare(`SELECT l.id, l.hostel_id, l.from_date, l.to_date, l.reason, l.approved_by, l.face_ok, l.created_at, h.student_name AS name, h.room_number AS room
      FROM leaves l JOIN hostel h ON h.hostel_id = l.hostel_id ORDER BY l.id DESC LIMIT 30`).all());
  });
  app.post('/api/leave/approve', (req, res) => {
    const { hostel_id, from_date, to_date, reason, descriptor, request_id } = req.body;
    if (!okDate(from_date) || !okDate(to_date) || to_date < from_date) return res.status(400).json({ error: 'Check the leave dates' });
    if (String(reason || '').trim().length < 3) return res.status(400).json({ error: 'Enter the reason' });
    if (!validDesc(descriptor)) return res.status(400).json({ error: 'Scan the student face first' });
    const r = identify(descriptor);
    if (!r.match || r.match.kind !== 'student' || r.match.id !== hostel_id)
      return res.status(400).json({ error: 'The scanned face does not match this student' });
    const by = staffName(req.user);
    db.prepare('INSERT INTO leaves (hostel_id, from_date, to_date, reason, created_at, approved_by, face_ok, request_id) VALUES (?,?,?,?,?,?,1,?)')
      .run(hostel_id, from_date, to_date, String(reason).trim(), now(), by, request_id || null);
    if (request_id) db.prepare("UPDATE leave_requests SET status='approved', decided_by=?, decided_at=? WHERE id=? AND hostel_id=?").run(by, now(), request_id, hostel_id);
    const t = today();
    if (from_date <= t && t <= to_date) setAttendance(hostel_id, t, 'Leave', 'leave');      // removed from the present list
    broadcast('leave'); broadcast('attendance', { date: t });
    res.json({ ok: true, approved_by: by });
  });

  // ---------- Gate: scan the face, then record Out or In with a reason and a photo ----------
  app.post('/api/gate/scan', (req, res) => {
    if (!validDesc(req.body.descriptor)) return res.status(400).json({ error: 'Invalid face data' });
    const r = identify(req.body.descriptor);
    if (!r.enrolled) return res.json({ ok: false, message: 'No faces are enrolled yet.' });
    if (!r.match) return res.json({ ok: false, message: 'Face not recognised', closest: r.closest });
    if (r.match.kind !== 'student') return res.json({ ok: false, message: r.match.name + ' is a staff member, not a student.' });
    const id = r.match.id;
    const s = db.prepare('SELECT student_name, room_number FROM hostel WHERE hostel_id=?').get(id);
    const g = db.prepare('SELECT direction, at FROM gate_log WHERE hostel_id=? ORDER BY id DESC LIMIT 1').get(id);
    res.json({ ok: true, student: { hostel_id: id, name: s.student_name, room: s.room_number },
      last_dir: g ? g.direction : null, last_at: g ? g.at : null, suggest: g && g.direction === 'Out' ? 'In' : 'Out',
      leave: leaveOn(id, today()) || null, distance: r.match.distance });
  });
  app.post('/api/gate/record', (req, res) => {
    const { hostel_id, direction, reason, photo, method } = req.body;
    if (!['Out', 'In'].includes(direction)) return res.status(400).json({ error: 'Invalid direction' });
    if (!db.prepare('SELECT 1 FROM hostel WHERE hostel_id=?').get(hostel_id)) return res.status(404).json({ error: 'Student not found' });
    if (direction === 'Out' && !leaveOn(hostel_id, today()))
      return res.status(403).json({ error: 'You are not eligible to leave. Please get leave approval.' });
    if (direction === 'Out' && !String(reason || '').trim()) return res.status(400).json({ error: 'Choose a reason for going out' });
    if (photo && (typeof photo !== 'string' || !photo.startsWith('data:image/jpeg;base64,') || photo.length > 90000))
      return res.status(400).json({ error: 'Photo is too large' });
    db.prepare('INSERT INTO gate_log (hostel_id, direction, reason, date, at, photo, by_user, method) VALUES (?,?,?,?,?,?,?,?)')
      .run(hostel_id, direction, String(reason || '').trim(), today(), now(), photo || null, staffName(req.user), method === 'face' ? 'face' : 'manual');
    broadcast('gate');
    res.json({ ok: true });
  });
  app.get('/api/gate/register', (req, res) => {
    res.json(db.prepare(`SELECT g.id, g.hostel_id, g.direction, g.reason, g.at, g.photo, g.by_user, g.method, h.student_name AS name, h.room_number AS room
      FROM gate_log g JOIN hostel h ON h.hostel_id = g.hostel_id ORDER BY g.id DESC LIMIT 25`).all());
  });
};