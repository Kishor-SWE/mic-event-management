const express = require('express');
const crypto = require('crypto');
const { db, transaction } = require('../db');
const { requireAuth, optionalAuth, requireRole, requireEventOwnership } = require('../auth');

const router = express.Router();

function withCounts(rows) {
  return rows.map((e) => {
    const registered = db.prepare(
      'SELECT COUNT(*) AS n FROM registrations WHERE event_id = ?'
    ).get(e.id).n;
    const checkedIn = db.prepare(
      'SELECT COUNT(*) AS n FROM checkins c JOIN registrations r ON r.id = c.registration_id WHERE r.event_id = ?'
    ).get(e.id).n;
    return { ...e, registered, checkedIn };
  });
}

// Public event listings exclude hidden events: hidden ones are removed from
// BOTH the attendee and the organizer point of view (only admins see them,
// via /api/admin/events).
router.get('/', (req, res) => {
  const events = db.prepare(
    `SELECT e.*, u.name AS organizer_name FROM events e
     JOIN users u ON u.id = e.organizer_id
     WHERE e.hidden = 0 ORDER BY e.date ASC`
  ).all();
  return res.json({ events: withCounts(events) });
});

router.post('/', requireAuth, requireRole('organizer'), (req, res) => {
  const { name, description, date, capacity } = req.body || {};
  if (!name || !date || !Number.isInteger(capacity) || capacity < 1) {
    return res.status(400).json({ error: 'name, date (ISO) and capacity (positive int) are required' });
  }
  const info = db.prepare(
    'INSERT INTO events (organizer_id, name, description, date, capacity) VALUES (?, ?, ?, ?, ?)'
  ).run(req.user.id, String(name).trim(), String(description || '').trim(), String(date), capacity);
  const event = db.prepare('SELECT * FROM events WHERE id = ?').get(info.lastInsertRowid);
  return res.status(201).json({ event: withCounts([event])[0] });
});

const REG_NO_RE = /^\d{2}[A-Z]{3}\d{4}$/;

// Attendee's own registrations (My events tab). Hidden events are removed
// from the attendee's point of view too.
router.get('/my-registrations', requireAuth, requireRole('attendee'), (req, res) => {
  const rows = db.prepare(
    `SELECT r.id AS registration_id, r.name, r.reg_no, r.email, r.created_at AS registered_at,
            e.id AS event_id, e.name AS event_name, e.date AS event_date, e.capacity,
            c.checked_in_at
     FROM registrations r
     JOIN events e ON e.id = r.event_id AND e.hidden = 0
     LEFT JOIN checkins c ON c.registration_id = r.id
     WHERE r.user_id = ?
     ORDER BY e.date ASC`
  ).all(req.user.id);
  return res.json({ registrations: rows });
});

router.get('/:eventId', optionalAuth, (req, res) => {
  const event = db.prepare('SELECT * FROM events WHERE id = ?').get(Number(req.params.eventId));
  if (!event) return res.status(404).json({ error: 'Event not found' });
  // Hidden events are removed from everyone's view except the admin's.
  if (event.hidden && !req.user?.is_admin) return res.status(404).json({ error: 'Event not found' });
  const [withCountsRow] = withCounts([event]);
  let myRegistration = null;
  if (req.user) {
    myRegistration = db.prepare(
      'SELECT id FROM registrations WHERE event_id = ? AND user_id = ?'
    ).get(event.id, req.user.id) || null;
  }
  return res.json({ event: withCountsRow, myRegistration });
});

// Organizer (owner) closes or reopens registrations for an event. Closed
// events reject NEW registrations; existing registrations are untouched
// (they keep showing up in "My events" and keep their QR ticket).
router.patch('/:eventId/registration-status', requireAuth, requireRole('organizer'), requireEventOwnership, (req, res) => {
  const open = req.body?.open;
  if (typeof open !== 'boolean') {
    return res.status(400).json({ error: 'open (boolean) is required' });
  }
  db.prepare('UPDATE events SET registrations_open = ? WHERE id = ?').run(open ? 1 : 0, req.event.id);
  const event = db.prepare('SELECT * FROM events WHERE id = ?').get(req.event.id);
  return res.json({ event: withCounts([event])[0] });
});

// CAPACITY-ATOMIC registration. BEGIN IMMEDIATE serializes writers across all
// server processes sharing this DB, so "count < capacity" + insert is atomic:
// with capacity N, exactly N concurrent registrations can ever succeed.
// Name + register number come from the account (autofilled client-side) and
// can be overridden in the body; the register number may only be supplied by
// the account itself.
router.post('/:eventId/register', requireAuth, requireRole('attendee'), (req, res) => {
  const eventId = Number(req.params.eventId);
  const cleanName = String(req.body?.name || req.user.name || '').trim();
  let cleanRegNo = String(req.body?.regNo || '').trim().toUpperCase();
  if (!cleanRegNo) cleanRegNo = req.user.reg_no || '';
  if (!cleanName) return res.status(400).json({ error: 'Name is required' });
  if (!REG_NO_RE.test(cleanRegNo)) {
    return res.status(400).json({ error: 'Register number must look like 25MIS1189' });
  }
  const event = db.prepare('SELECT * FROM events WHERE id = ?').get(eventId);
  if (!event) return res.status(404).json({ error: 'Event not found' });
  if (event.registrations_open === 0) {
    return res.status(409).json({ error: 'Registrations are closed for this event' });
  }

  try {
    const registrationId = transaction(() => {
      const registered = db.prepare(
        'SELECT COUNT(*) AS n FROM registrations WHERE event_id = ?'
      ).get(eventId).n;
      if (registered >= event.capacity) {
        const e = new Error('This event is full');
        e.code = 'FULL';
        throw e;
      }
      const info = db.prepare(
        'INSERT INTO registrations (event_id, user_id, name, reg_no, email) VALUES (?, ?, ?, ?, ?)'
      ).run(eventId, req.user.id, cleanName, cleanRegNo, req.user.email);
      return Number(info.lastInsertRowid);
    });
    return res.status(201).json({ registrationId });
  } catch (err) {
    if (err.code === 'FULL') return res.status(409).json({ error: 'This event is full' });
    if (String(err.message).includes('UNIQUE')) {
      if (String(err.message).includes('reg_no')) {
        return res.status(409).json({ error: 'This register number is already registered for this event' });
      }
      return res.status(409).json({ error: 'You are already registered for this event' });
    }
    throw err;
  }
});

// Attendee deregistration. Only allowed before check-in: once the attendee
// has been scanned in, the spot is consumed and cannot be released.
router.delete('/:eventId/registration', requireAuth, requireRole('attendee'), (req, res) => {
  const eventId = Number(req.params.eventId);
  const reg = db.prepare(
    'SELECT id FROM registrations WHERE event_id = ? AND user_id = ?'
  ).get(eventId, req.user.id);
  if (!reg) return res.status(404).json({ error: 'You are not registered for this event' });
  const checkin = db.prepare('SELECT id FROM checkins WHERE registration_id = ?').get(reg.id);
  if (checkin) return res.status(409).json({ error: 'Already checked in — your spot cannot be released' });
  transaction(() => {
    db.prepare('DELETE FROM tickets WHERE registration_id = ?').run(reg.id);
    db.prepare('DELETE FROM registrations WHERE id = ?').run(reg.id);
  });
  return res.json({ deregistered: true });
});

module.exports = router;
module.exports.withCounts = withCounts;
