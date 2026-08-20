const express = require('express');
const bcrypt = require('bcryptjs');
const { db } = require('../db');
const { signToken, publicUser, requireAuth } = require('../auth');

const router = express.Router();

const REG_NO_RE = /^\d{2}[A-Z]{3}\d{4}$/;

router.post('/signup', (req, res) => {
  const { email, password, name, role, regNo } = req.body || {};
  if (!email || !password || !name) {
    return res.status(400).json({ error: 'email, password and name are required' });
  }
  if (role !== 'organizer' && role !== 'attendee') {
    return res.status(400).json({ error: 'role must be organizer or attendee' });
  }
  if (String(password).length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters' });
  }
  const cleanRegNo = String(regNo || '').trim().toUpperCase();
  if (cleanRegNo && !REG_NO_RE.test(cleanRegNo)) {
    return res.status(400).json({ error: 'Register number must look like 25MIS1189' });
  }
  // Organizer accounts are gated: only register numbers an admin added to the
  // organizer_reg_nos whitelist may create an organizer account.
  if (role === 'organizer') {
    if (!cleanRegNo) {
      return res.status(400).json({ error: 'Register number is required for organizer accounts' });
    }
    const allowed = db.prepare('SELECT 1 FROM organizer_reg_nos WHERE reg_no = ?').get(cleanRegNo);
    if (!allowed) {
      return res.status(403).json({ error: 'This register number is not approved for an organizer account — contact an admin' });
    }
  }
  const hash = bcrypt.hashSync(String(password), 10);
  try {
    const info = db.prepare(
      'INSERT INTO users (email, name, password_hash, role, reg_no) VALUES (?, ?, ?, ?, ?)'
    ).run(String(email).toLowerCase().trim(), String(name).trim(), hash, role, cleanRegNo || null);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(info.lastInsertRowid);
    return res.status(201).json({ token: signToken(user), user: publicUser(user) });
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) {
      return res.status(409).json({ error: 'An account with this email already exists' });
    }
    throw err;
  }
});

router.post('/login', (req, res) => {
  const { email, password } = req.body || {};
  const user = db.prepare('SELECT * FROM users WHERE email = ?')
    .get(String(email || '').toLowerCase().trim());
  if (!user || !bcrypt.compareSync(String(password || ''), user.password_hash)) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }
  return res.json({ token: signToken(user), user: publicUser(user) });
});

router.get('/me', requireAuth, (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (!user) return res.status(404).json({ error: 'User not found' });
  return res.json({ user: publicUser(user) });
});

module.exports = router;
