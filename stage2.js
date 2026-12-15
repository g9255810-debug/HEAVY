// stage2.js - face attendance (students and staff), leave approval with face, gate with face and photo
const express = require('express');
const twilio = require('twilio');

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
  CREATE TABLE IF NOT EXISTS leave_parent_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT, hostel_id TEXT NOT NULL, from_date TEXT NOT NULL, to_date TEXT NOT NULL, reason TEXT NOT NULL,
    approved_by TEXT NOT NULL, request_id INTEGER, call_sid TEXT, status TEXT NOT NULL, created_at TEXT NOT NULL, decided_at TEXT);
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

  function publicBaseUrl() {
    if (!process.env.PUBLIC_BASE_URL) throw new Error('Set PUBLIC_BASE_URL to the public HTTPS address of this app.');
    let url;
    try { url = new URL(process.env.PUBLIC_BASE_URL); }
    catch (e) { throw new Error('PUBLIC_BASE_URL must be a valid HTTPS URL.'); }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
      throw new Error('PUBLIC_BASE_URL must be a public HTTPS URL without credentials, query, or fragment.');
    return process.env.PUBLIC_BASE_URL.replace(/\/+$/, '');
  }
  function leaveCallConfig() {
    const required = ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM_NUMBER'];
    const missing = required.filter(name => !process.env[name]);
    if (missing.length) throw new Error('Parent approval calls are not configured. Set ' + required.join(', ') + ' and PUBLIC_BASE_URL.');
    const from = process.env.TWILIO_FROM_NUMBER;
    if (!/^\+[1-9]\d{7,14}$/.test(from)) throw new Error('TWILIO_FROM_NUMBER must be in E.164 format.');
    return {
      accountSid: process.env.TWILIO_ACCOUNT_SID,
      authToken: process.env.TWILIO_AUTH_TOKEN,
      from,
      baseUrl: publicBaseUrl()
    };
  }
  function validTwilioRequest(req) {
    if (!process.env.TWILIO_AUTH_TOKEN) return false;
    let url;
    try { url = publicBaseUrl() + req.originalUrl; }
    catch (e) { return false; }
    return twilio.validateRequest(process.env.TWILIO_AUTH_TOKEN,
      req.get('X-Twilio-Signature') || '', url, req.body || {});
  }
  function parentPhoneE164(phone) {
    const raw = String(phone || '').trim().replace(/[\s().-]/g, '');
    if (/^\d{10}$/.test(raw)) return '+91' + raw;
    const normalized = raw.startsWith('+') ? raw : '+' + raw;
    return /^\+[1-9]\d{7,14}$/.test(normalized) ? normalized : null;
  }
  function voiceResponse(message) {
    const response = new twilio.twiml.VoiceResponse();
    response.say({ language: 'en-IN' }, message);
    response.hangup();
    return response.toString();
  }
  function finalizeParentApprovedCall(callId) {
    db.exec('BEGIN IMMEDIATE');
    let finalized = false;
    try {
      const call = db.prepare('SELECT * FROM leave_parent_calls WHERE id=?').get(callId);
      if (!call || call.status !== 'pending_parent') {
        db.exec('ROLLBACK');
        return false;
      }
      if (call.request_id) {
        const updatedRequest = db.prepare(`UPDATE leave_requests SET status='approved', decided_by=?, decided_at=?
          WHERE id=? AND hostel_id=? AND status='pending'`)
          .run(call.approved_by, now(), call.request_id, call.hostel_id);
        if (!updatedRequest.changes) {
          db.prepare("UPDATE leave_parent_calls SET status='stale', decided_at=? WHERE id=?")
            .run(now(), callId);
          db.exec('COMMIT');
          return false;
        }
      }
      db.prepare(`INSERT INTO leaves (hostel_id, from_date, to_date, reason, created_at, approved_by, face_ok, request_id)
        VALUES (?,?,?,?,?,?,1,?)`)
        .run(call.hostel_id, call.from_date, call.to_date, call.reason, now(), call.approved_by, call.request_id);
      const date = today();
      if (call.from_date <= date && date <= call.to_date)
        setAttendance(call.hostel_id, date, 'Leave', 'leave');
      const updatedCall = db.prepare("UPDATE leave_parent_calls SET status='approved', decided_at=? WHERE id=? AND status='pending_parent'")
        .run(now(), callId);
      if (!updatedCall.changes) throw new Error('Parent call is no longer pending.');
      db.exec('COMMIT');
      finalized = true;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
    if (finalized) {
      broadcast('leave');
      broadcast('attendance', { date: today() });
    }
    return finalized;
  }

  app.post('/api/leave/approve', async (req, res) => {
    const { hostel_id, from_date, to_date, reason, descriptor } = req.body;
    const request_id = req.body.request_id === undefined || req.body.request_id === null || req.body.request_id === ''
      ? null : Number(req.body.request_id);
    if (request_id !== null && (!Number.isSafeInteger(request_id) || request_id < 1))
      return res.status(400).json({ error: 'Invalid leave request' });
    if (!okDate(from_date) || !okDate(to_date) || to_date < from_date) return res.status(400).json({ error: 'Check the leave dates' });
    if (String(reason || '').trim().length < 3) return res.status(400).json({ error: 'Enter the reason' });
    if (!validDesc(descriptor)) return res.status(400).json({ error: 'Scan the student face first' });
    const r = identify(descriptor);
    if (!r.match || r.match.kind !== 'student' || r.match.id !== hostel_id)
      return res.status(400).json({ error: 'The scanned face does not match this student' });
    if (request_id) {
      const request = db.prepare("SELECT status FROM leave_requests WHERE id=? AND hostel_id=?").get(request_id, hostel_id);
      if (!request || request.status !== 'pending') return res.status(409).json({ error: 'This leave request is no longer pending.' });
    }
    const student = db.prepare(`SELECT e.parent_phone FROM hostel h
      LEFT JOIN student_extra e ON e.hostel_id=h.hostel_id WHERE h.hostel_id=?`).get(hostel_id);
    const parentPhone = parentPhoneE164(student && student.parent_phone);
    if (!parentPhone) return res.status(400).json({ error: 'A valid parent phone number is required before leave approval.' });
    let config;
    try { config = leaveCallConfig(); }
    catch (e) { return res.status(503).json({ error: e.message }); }

    const existing = db.prepare(`SELECT id FROM leave_parent_calls
      WHERE hostel_id=? AND from_date=? AND to_date=? AND request_id IS ? AND status='pending_parent'
      ORDER BY id DESC LIMIT 1`).get(hostel_id, from_date, to_date, request_id);
    if (existing) return res.status(202).json({ ok: true, status: 'pending_parent', call_id: existing.id });

    const approvedBy = staffName(req.user);
    const insert = db.prepare(`INSERT INTO leave_parent_calls
      (hostel_id, from_date, to_date, reason, approved_by, request_id, status, created_at)
      VALUES (?,?,?,?,?,?,'pending_parent',?)`)
      .run(hostel_id, from_date, to_date, String(reason).trim(), approvedBy, request_id, now());
    const callId = Number(insert.lastInsertRowid);
    const responseUrl = config.baseUrl + '/api/twilio/leave-parent-calls/' + callId + '/response';
    const statusUrl = config.baseUrl + '/api/twilio/leave-parent-calls/' + callId + '/status';
    const voice = new twilio.twiml.VoiceResponse();
    voice.gather({
      input: 'dtmf', numDigits: 1, timeout: 15, action: responseUrl, method: 'POST', actionOnEmptyResult: true
    }).say({ language: 'en-IN' },
      'RSR Hostel. A leave request is awaiting your approval. Press 1 to approve, or 2 to decline.');
    voice.say({ language: 'en-IN' }, 'No response was received. The request remains pending.');
    voice.hangup();
    try {
      const call = await twilio(config.accountSid, config.authToken).calls.create({
        to: parentPhone,
        from: config.from,
        twiml: voice.toString(),
        timeout: 30,
        statusCallback: statusUrl,
        statusCallbackEvent: ['completed'],
        statusCallbackMethod: 'POST'
      });
      db.prepare('UPDATE leave_parent_calls SET call_sid=? WHERE id=?').run(call.sid, callId);
    } catch (e) {
      db.prepare("UPDATE leave_parent_calls SET status='failed', decided_at=? WHERE id=? AND status='pending_parent'")
        .run(now(), callId);
      console.error('Could not start parent leave approval call:', e.message);
      return res.status(502).json({ error: 'Could not start the parent approval call. Check the Twilio configuration and try again.' });
    }
    res.status(202).json({ ok: true, status: 'pending_parent', call_id: callId });
  });
  app.get('/api/leave/parent-calls/:id', (req, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'Invalid parent call ID' });
    const call = db.prepare('SELECT status FROM leave_parent_calls WHERE id=?').get(id);
    if (!call) return res.status(404).json({ error: 'Parent approval call not found' });
    res.json({ status: call.status });
  });
  app.post('/api/twilio/leave-parent-calls/:id/response', express.urlencoded({ extended: false }), (req, res) => {
    if (!validTwilioRequest(req)) return res.status(403).send('Invalid Twilio signature');
    const id = Number(req.params.id);
    const call = Number.isSafeInteger(id) && id > 0
      ? db.prepare('SELECT call_sid FROM leave_parent_calls WHERE id=?').get(id) : null;
    if (!call) return res.status(404).send(voiceResponse('This leave request is no longer available.'));
    if (call.call_sid && req.body.CallSid !== call.call_sid) return res.status(403).send('Invalid Twilio call');
    const digits = String(req.body.Digits || '');
    if (digits === '1') {
      try {
        const approved = finalizeParentApprovedCall(id);
        return res.type('text/xml').send(voiceResponse(approved
          ? 'Parent approval received. The leave has been approved.'
          : 'This leave request is no longer pending.'));
      } catch (e) {
        db.prepare("UPDATE leave_parent_calls SET status='failed', decided_at=? WHERE id=? AND status='pending_parent'")
          .run(now(), id);
        console.error('Could not record parent leave approval:', e.message);
        return res.type('text/xml').send(voiceResponse('We could not record the approval. Please contact hostel staff.'));
      }
    }
    if (digits === '2') {
      const result = db.prepare("UPDATE leave_parent_calls SET status='declined', decided_at=? WHERE id=? AND status='pending_parent'")
        .run(now(), id);
      if (result.changes) broadcast('leave');
      return res.type('text/xml').send(voiceResponse(result.changes
        ? 'Parent declined the leave request. It remains pending for hostel staff.'
        : 'This leave request is no longer pending.'));
    }
    const result = db.prepare("UPDATE leave_parent_calls SET status='no_response', decided_at=? WHERE id=? AND status='pending_parent'")
      .run(now(), id);
    if (result.changes) broadcast('leave');
    return res.type('text/xml').send(voiceResponse('No approval was received. The leave request remains pending.'));
  });
  app.post('/api/twilio/leave-parent-calls/:id/status', express.urlencoded({ extended: false }), (req, res) => {
    if (!validTwilioRequest(req)) return res.status(403).send('Invalid Twilio signature');
    const id = Number(req.params.id);
    const call = Number.isSafeInteger(id) && id > 0
      ? db.prepare('SELECT call_sid FROM leave_parent_calls WHERE id=?').get(id) : null;
    if (!call) return res.sendStatus(404);
    if (call.call_sid && req.body.CallSid !== call.call_sid) return res.sendStatus(403);
    const status = req.body.CallStatus === 'completed' ? 'no_response'
      : ['no-answer', 'busy'].includes(req.body.CallStatus) ? 'no_answer'
        : ['failed', 'canceled'].includes(req.body.CallStatus) ? 'failed' : null;
    if (status) {
      const result = db.prepare(`UPDATE leave_parent_calls SET status=?, decided_at=?
        WHERE id=? AND status='pending_parent'`).run(status, now(), id);
      if (result.changes) broadcast('leave');
    }
    res.sendStatus(204);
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