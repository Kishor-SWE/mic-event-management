const express = require('express');
const { db, transaction, now } = require('../db');
const { requireAuth, requireRole } = require('../auth');

const router = express.Router();

// Single atomic check-in. Every scan runs its own BEGIN IMMEDIATE transaction
// so concurrent scans (even from different server processes) serialize on the
// SQLite write lock, and UNIQUE(registration_id) on checkins is the backstop
// that makes a second check-in impossible at the database level.
// `eventId` (optional) makes the scan event-specific: the ticket is only
// approved if its registration belongs to that event.
function attemptCheckin(token, eventId) {
  try {
    return transaction(() => {
      const ticket = db.prepare('SELECT * FROM tickets WHERE token = ?').get(token);
      if (!ticket) {
        return { status: 'invalid', message: 'QR code not recognized' };
      }
      const registration = db.prepare(
        'SELECT r.*, e.name AS event_name, e.organizer_id FROM registrations r JOIN events e ON e.id = r.event_id WHERE r.id = ?'
      ).get(ticket.registration_id);
      if (!registration) {
        return { status: 'invalid', message: 'QR code not recognized' };
      }
      if (eventId && Number(eventId) !== registration.event_id) {
        return {
          status: 'wrong_event',
          message: `This ticket is for “${registration.event_name}”, not the event you are scanning`,
          attendeeName: registration.name,
          eventId: registration.event_id,
          eventName: registration.event_name,
        };
      }
      if (ticket.consumed_at !== null) {
        const c = db.prepare('SELECT checked_in_at FROM checkins WHERE registration_id = ?').get(ticket.registration_id);
        return {
          status: 'already_checked_in',
          attendeeName: registration.name,
          checkedInAt: c ? c.checked_in_at : null,
          message: 'Already checked in',
        };
      }
      if (Date.now() > ticket.expires_at) {
        return {
          status: 'expired',
          message: 'This QR code has expired. Ask the attendee to refresh their ticket on their phone.',
        };
      }
      const existing = db.prepare('SELECT * FROM checkins WHERE registration_id = ?').get(ticket.registration_id);
      if (existing) {
        return {
          status: 'already_checked_in',
          attendeeName: registration.name,
          checkedInAt: existing.checked_in_at,
          message: 'Already checked in',
        };
      }
      const at = now();
      // UNIQUE(registration_id) makes a duplicate insert throw, which aborts
      // the transaction below even if every check above somehow passed.
      db.prepare('INSERT INTO checkins (registration_id, checked_in_at) VALUES (?, ?)').run(ticket.registration_id, at);
      db.prepare('UPDATE tickets SET consumed_at = ? WHERE id = ?').run(Date.now(), ticket.id);
      return {
        status: 'checked_in',
        attendeeName: registration.name,
        checkedInAt: at,
        message: 'Checked in',
      };
    });
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) {
      const c = db.prepare(
        'SELECT c.checked_in_at, r.name FROM checkins c JOIN registrations r ON r.id = c.registration_id WHERE c.registration_id = (SELECT registration_id FROM tickets WHERE token = ?)'
      ).get(token);
      return {
        status: 'already_checked_in',
        attendeeName: c ? c.name : null,
        checkedInAt: c ? c.checked_in_at : null,
        message: 'Already checked in',
      };
    }
    throw err;
  }
}

router.post('/', requireAuth, requireRole('organizer'), (req, res) => {
  const { token, eventId } = req.body || {};
  if (!token || typeof token !== 'string') {
    return res.status(400).json({ error: 'token is required' });
  }
  const result = attemptCheckin(token.trim(), eventId);
  const status = result.status === 'checked_in' ? 200 : 409;
  return res.status(status).json(result);
});

// Verify-only mode: checks whether a scanned QR belongs to a registered
// participant WITHOUT creating a check-in. Read-only lookup, organizer-only.
router.post('/verify', requireAuth, requireRole('organizer'), (req, res) => {
  const token = String(req.body?.token || '').trim();
  if (!token) return res.status(400).json({ error: 'token is required' });
  const row = db.prepare(
    `SELECT t.expires_at, t.consumed_at,
            r.name AS attendee_name, r.reg_no, r.email, r.created_at AS registered_at,
            e.id AS event_id, e.name AS event_name, e.date AS event_date,
            c.checked_in_at
     FROM tickets t
     JOIN registrations r ON r.id = t.registration_id
     JOIN events e ON e.id = r.event_id
     LEFT JOIN checkins c ON c.registration_id = r.id
     WHERE t.token = ?`
  ).get(token);
  if (!row) {
    return res.json({ status: 'not_found', message: 'QR not recognized — not a registered participant' });
  }
  return res.json({
    status: 'registered',
    attendeeName: row.attendee_name,
    regNo: row.reg_no,
    email: row.email,
    registeredAt: row.registered_at,
    eventId: row.event_id,
    eventName: row.event_name,
    eventDate: row.event_date,
    checkedIn: !!row.checked_in_at,
    checkedInAt: row.checked_in_at,
    tokenExpired: Date.now() > row.expires_at,
    tokenConsumed: row.consumed_at !== null,
  });
});

// Offline sync: a batch of scans queued while the scanner was offline.
// Each scan is processed in its own transaction, so a duplicate can never
// abort the rest of the batch, and it is reported back (never silently
// dropped). See README "Hard requirement #3".
router.post('/sync', requireAuth, requireRole('organizer'), (req, res) => {
  const { scans } = req.body || {};
  if (!Array.isArray(scans) || scans.length === 0) {
    return res.status(400).json({ error: 'scans[] is required' });
  }
  const results = scans.map((scan) => {
    const token = typeof scan?.token === 'string' ? scan.token.trim() : '';
    if (!token) return { status: 'invalid', message: 'QR code not recognized' };
    return attemptCheckin(token, scan.eventId);
  });
  return res.json({ results });
});

module.exports = router;