const express = require('express');
const crypto = require('crypto');
const { db, transaction } = require('../db');
const { requireAuth } = require('../auth');

const router = express.Router();

const TOKEN_TTL_MS = (Number(process.env.QR_TTL_MINUTES) || 10) * 60 * 1000;

function issueToken(registrationId) {
  const token = crypto.randomBytes(32).toString('hex');
  const issuedAt = Date.now();
  transaction(() => {
    db.prepare(
      'INSERT INTO tickets (registration_id, token, issued_at, expires_at) VALUES (?, ?, ?, ?)'
    ).run(registrationId, token, issuedAt, issuedAt + TOKEN_TTL_MS);
  });
  return { token, issuedAt, expiresAt: issuedAt + TOKEN_TTL_MS };
}

// Attendee ticket endpoint: returns the registration + a fresh rotating token
// the QR is generated from. Refreshing issues a NEW token; older tokens for
// the same registration remain scannable until they expire or are consumed.
// See README "Hard requirement #2" for the tradeoffs.
router.get('/:eventId/ticket', requireAuth, (req, res) => {
  const eventId = Number(req.params.eventId);
  const reg = db.prepare(
    'SELECT r.*, e.name AS event_name, e.date AS event_date, e.capacity FROM registrations r JOIN events e ON e.id = r.event_id WHERE r.event_id = ? AND r.user_id = ?'
  ).get(eventId, req.user.id);
  if (!reg) return res.status(403).json({ error: 'You are not registered for this event' });

  const { token, expiresAt } = issueToken(reg.id);

  const checkin = db.prepare('SELECT * FROM checkins WHERE registration_id = ?').get(reg.id);

  return res.json({
    registration: {
      id: reg.id,
      eventId: reg.event_id,
      eventName: reg.event_name,
      eventDate: reg.event_date,
      attendeeName: reg.name,
      regNo: reg.reg_no,
      checkedIn: !!checkin,
      checkedInAt: checkin ? checkin.checked_in_at : null,
    },
    token,
    expiresAt,
    qrContent: token,
  });
});

// Lightweight status poll (does not rotate the token).
router.get('/:eventId/status', requireAuth, (req, res) => {
  const reg = db.prepare(
    'SELECT r.id, r.name FROM registrations r WHERE r.event_id = ? AND r.user_id = ?'
  ).get(Number(req.params.eventId), req.user.id);
  if (!reg) return res.status(403).json({ error: 'You are not registered for this event' });
  const checkin = db.prepare('SELECT checked_in_at FROM checkins WHERE registration_id = ?').get(reg.id);
  return res.json({ checkedIn: !!checkin, checkedInAt: checkin ? checkin.checked_in_at : null });
});

module.exports = { router, issueToken, TOKEN_TTL_MS };
