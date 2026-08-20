const jwt = require('jsonwebtoken');
const { db } = require('./db');

const SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';

function signToken(user) {
  return jwt.sign(
    { id: user.id, email: user.email, name: user.name, role: user.role, reg_no: user.reg_no || null, is_admin: !!user.is_admin },
    SECRET,
    { expiresIn: '30d' }
  );
}

function publicUser(u) {
  return { id: u.id, email: u.email, name: u.name, role: u.role, reg_no: u.reg_no || null, is_admin: !!u.is_admin };
}

function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Authentication required' });
  try {
    const payload = jwt.verify(token, SECRET);
    req.user = payload;
    return next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired session' });
  }
}

// Public routes that still want to know WHO is looking (e.g. the event detail
// page shows "you're registered" for logged-in attendees). A valid token is
// used if present; anonymous visitors just pass through with req.user unset.
function optionalAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (token) {
    try {
      req.user = jwt.verify(token, SECRET);
    } catch {
      /* invalid token -> treat as anonymous */
    }
  }
  return next();
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Authentication required' });
    // Admins are a superset: they pass any role check.
    if (!req.user.is_admin && !roles.includes(req.user.role)) {
      return res.status(403).json({ error: `Requires ${roles.join(' or ')} role` });
    }
    return next();
  };
}

function requireAdmin(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Authentication required' });
  if (!req.user.is_admin) {
    return res.status(403).json({ error: 'Requires admin role' });
  }
  return next();
}

function requireEventOwnership(req, res, next) {
  const event = db.prepare('SELECT * FROM events WHERE id = ?').get(Number(req.params.eventId));
  if (!event) return res.status(404).json({ error: 'Event not found' });
  // Admins are a superset: they may open any event's dashboard.
  if (!req.user.is_admin && event.organizer_id !== req.user.id) {
    return res.status(403).json({ error: 'You do not own this event' });
  }
  req.event = event;
  return next();
}

module.exports = { signToken, publicUser, requireAuth, optionalAuth, requireRole, requireAdmin, requireEventOwnership };
