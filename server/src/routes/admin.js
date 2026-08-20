const express = require('express');
const { db } = require('../db');
const { requireAuth, requireAdmin } = require('../auth');
const { withCounts } = require('./events');

const router = express.Router();

const REG_NO_RE = /^\d{2}[A-Z]{3}\d{4}$/;

// The organizer whitelist: only register numbers in this table may create an
// ORGANIZER account at signup (see routes/auth.js). Admin-only management.

router.get('/organizer-regs', requireAuth, requireAdmin, (req, res) => {
  const rows = db.prepare(
    'SELECT reg_no, created_at FROM organizer_reg_nos ORDER BY reg_no ASC'
  ).all();
  return res.json({ regNos: rows });
});

router.post('/organizer-regs', requireAuth, requireAdmin, (req, res) => {
  const regNo = String(req.body?.regNo || '').trim().toUpperCase();
  if (!REG_NO_RE.test(regNo)) {
    return res.status(400).json({ error: 'Register number must look like 25MIS1189' });
  }
  db.prepare('INSERT OR IGNORE INTO organizer_reg_nos (reg_no) VALUES (?)').run(regNo);
  return res.status(201).json({ regNo });
});

router.delete('/organizer-regs/:regNo', requireAuth, requireAdmin, (req, res) => {
  const regNo = String(req.params.regNo || '').trim().toUpperCase();
  db.prepare('DELETE FROM organizer_reg_nos WHERE reg_no = ?').run(regNo);
  return res.json({ removed: regNo });
});

// Event management: admins see ALL events (including hidden ones) and can
// remove any event from display. A hidden event disappears from the attendee
// Home page, the organizer pages, and the public detail route — everywhere
// except this admin view. Un-hiding restores it.
router.get('/events', requireAuth, requireAdmin, (req, res) => {
  const events = db.prepare(
    `SELECT e.*, u.name AS organizer_name FROM events e
     JOIN users u ON u.id = e.organizer_id
     ORDER BY e.date ASC`
  ).all();
  return res.json({ events: withCounts(events) });
});

router.patch('/events/:eventId/hidden', requireAuth, requireAdmin, (req, res) => {
  const hidden = req.body?.hidden;
  if (typeof hidden !== 'boolean') {
    return res.status(400).json({ error: 'hidden (boolean) is required' });
  }
  const event = db.prepare('SELECT * FROM events WHERE id = ?').get(Number(req.params.eventId));
  if (!event) return res.status(404).json({ error: 'Event not found' });
  db.prepare('UPDATE events SET hidden = ? WHERE id = ?').run(hidden ? 1 : 0, event.id);
  const updated = db.prepare('SELECT * FROM events WHERE id = ?').get(event.id);
  return res.json({ event: withCounts([updated])[0] });
});

module.exports = router;