require('dotenv').config();
const bcrypt = require('bcryptjs');
const { db, transaction } = require('../src/db');

const now = () => new Date().toISOString();

// Idempotent: existing users keep their role/password; the demo register
// number is (re)applied so stale invalid values get repaired on re-run.
function user(email, name, role, regNo = null, isAdmin = 0, password = 'secret123') {
  const hash = bcrypt.hashSync(password, 10);
  db.prepare(
    `INSERT INTO users (email, name, password_hash, role, reg_no, is_admin)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(email) DO UPDATE SET reg_no = excluded.reg_no`
  ).run(email, name, hash, role, regNo, isAdmin);
  return db.prepare('SELECT * FROM users WHERE email = ?').get(email);
}

function event(organizerId, name, date, capacity, description) {
  const existing = db.prepare('SELECT * FROM events WHERE name = ? AND organizer_id = ?').get(name, organizerId);
  if (existing) return existing;
  const info = db.prepare(
    'INSERT INTO events (organizer_id, name, description, date, capacity) VALUES (?, ?, ?, ?, ?)'
  ).run(organizerId, name, description, date, capacity);
  return db.prepare('SELECT * FROM events WHERE id = ?').get(info.lastInsertRowid);
}

function register(ev, attendeeUser, name, email, regNo) {
  const existing = db.prepare(
    'SELECT * FROM registrations WHERE event_id = ? AND user_id = ?'
  ).get(ev.id, attendeeUser.id);
  if (existing) return existing;
  const info = db.prepare(
    'INSERT INTO registrations (event_id, user_id, name, reg_no, email) VALUES (?, ?, ?, ?, ?)'
  ).run(ev.id, attendeeUser.id, name, regNo, email);
  return db.prepare('SELECT * FROM registrations WHERE id = ?').get(info.lastInsertRowid);
}

function checkIn(reg, minutesAgo) {
  const at = new Date(Date.now() - minutesAgo * 60000).toISOString();
  db.prepare('INSERT OR IGNORE INTO checkins (registration_id, checked_in_at) VALUES (?, ?)').run(reg.id, at);
}

console.log('Seeding demo data…');

transaction(() => {
  // Admin account (manages the organizer whitelist via /admin).
  const admin = user('admin@demo.dev', 'Demo Admin', 'organizer', null, 1);

  // Organizer account with an approved register number.
  const org = user('organizer@demo.dev', 'Demo Organizer', 'organizer', '25MIS1189');

  // Approved organizer register numbers (admin whitelist).
  ['25MIS1189', '24BCE1189', '25MIS0001', '25MIS0002']
    .forEach((r) => db.prepare('INSERT OR IGNORE INTO organizer_reg_nos (reg_no) VALUES (?)').run(r));

  const atts = [];
  for (let i = 1; i <= 14; i++) {
    atts.push(user(`attendee${i}@demo.dev`, `Attendee ${i}`, 'attendee', `25MIS${1000 + i}`));
  }

  const launch = event(org.id, 'Fall Hackathon Kickoff', '2026-09-15', 50,
    'Hackathon opening night with dinner, lightning talks, and team formation.');
  const meetup = event(org.id, 'React Meetup September', '2026-09-21', 30,
    'Monthly community meetup: three short talks then open networking.');
  const social = event(org.id, 'End of Summer Social', '2026-08-29', 100,
    'Casual mixer on the rooftop. All members welcome.');

  // Hackathon: 10 registered, 7 checked in across staggered times
  const hackRegs = atts.slice(0, 10).map((a, i) => register(launch, a, a.name, a.email, `25MIS1${String(100 + i + 1)}`));
  hackRegs.forEach((r, i) => db.prepare('UPDATE registrations SET reg_no = ? WHERE id = ?').run(`25MIS1${String(100 + i + 1)}`, r.id));
  const hackTimes = [4, 12, 26, 47, 60, 75, 95];
  hackRegs.slice(0, 7).forEach((r, i) => checkIn(r, hackTimes[i]));

  // Meetup: 8 registered, 3 checked in
  const meetRegs = atts.slice(4, 12).map((a, i) => register(meetup, a, a.name, a.email, `25CS1${String(200 + i + 1)}`));
  meetRegs.forEach((r, i) => db.prepare('UPDATE registrations SET reg_no = ? WHERE id = ?').run(`25CS1${String(200 + i + 1)}`, r.id));
  [5, 30, 70].forEach((m, i) => checkIn(meetRegs[i], m));

  // Social: 5 registered, nobody checked in yet (so no-shows show up).
  const socialRegs = atts.slice(6, 11).map((a, i) => register(social, a, a.name, a.email, `25EC1${String(300 + i + 1)}`));
  socialRegs.forEach((r, i) => db.prepare('UPDATE registrations SET reg_no = ? WHERE id = ?').run(`25EC1${String(300 + i + 1)}`, r.id));

  // attendee1 is the showcase user: registered to every event, so "My events"
  // shows an open event AND the closed one side by side. Distinct reg numbers
  // so they never collide with the slice groups above.
  register(social, atts[0], atts[0].name, atts[0].email, '25EC1399');
  register(meetup, atts[0], atts[0].name, atts[0].email, '25CS1299');

  // Demo of closed registrations: the social is closed, but its existing
  // registrations remain visible in "My events".
  db.prepare('UPDATE events SET registrations_open = 0 WHERE name = ?').run('End of Summer Social');
});

console.log('Done. Demo credentials:');
console.log('  admin@demo.dev / secret123       (Admin — manage organizer whitelist)');
console.log('  organizer@demo.dev / secret123   (Organizer, reg no 25MIS1189)');
console.log('  attendee1@demo.dev / secret123   (Attendee, reg no 25MIS1001)');
console.log('Approved organizer reg numbers: 25MIS1189, 24BCE1189, 25MIS0001, 25MIS0002');
console.log('Events: Fall Hackathon Kickoff, React Meetup September, End of Summer Social (registrations CLOSED)');