#!/usr/bin/env node
/**
 * Concurrency proof for Hard Requirement #1.
 *
 * Spawns TWO separate server processes (ports 3101 + 3102) pointed at the SAME
 * SQLite database file, then fires 100+ concurrent requests at the check-in and
 * registration endpoints through BOTH processes simultaneously.
 *
 * Expectations:
 *   A) capacity 5 + 120 concurrent registrations (distinct emails) -> exactly 5 succeed
 *   B) 120 concurrent registrations with the SAME email           -> exactly 1 succeeds
 *   C) 1 valid ticket + 120 concurrent check-ins with that token  -> exactly 1 succeeds,
 *      every other request cleanly rejected as already-checked-in
 *
 * The script also opens the same DB file directly and asserts the row counts,
 * proving the guarantees hold at the database level (not just in one process).
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

const SERVER_DIR = path.join(__dirname, '..', 'server');
const PORT_A = 3101;
const PORT_B = 3102;
const DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ec-test-')), 'test.db');

let passCount = 0;
let failCount = 0;

function check(name, cond, detail) {
  if (cond) { passCount++; console.log(`  PASS  ${name}${detail ? `  (${detail})` : ''}`); }
  else { failCount++; console.log(`  FAIL  ${name}${detail ? `  (${detail})` : ''}`); }
}

async function api(port, route, { method = 'GET', token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`http://localhost:${port}${route}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function waitForHealth(port, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`http://localhost:${port}/api/health`);
      if (r.ok) return true;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

function startServer(port) {
  const child = spawn(process.execPath, ['src/index.js'], {
    cwd: SERVER_DIR,
    env: { ...process.env, PORT: String(port), DB_PATH, JWT_SECRET: 'concurrency-test-secret' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', () => {});
  child.stderr.on('data', (d) => process.stderr.write(`[srv${port}] ${d}`));
  return child;
}

async function concurrent(portA, portB, fn) {
  const jobs = [];
  for (let i = 0; i < 120; i++) {
    const port = i % 2 === 0 ? portA : portB;
    jobs.push(fn(port, i));
  }
  return Promise.all(jobs);
}

async function signupN(n) {
  const tokens = [];
  for (let i = 0; i < n; i++) {
    const s = await api(PORT_A, '/api/auth/signup', { method: 'POST', body: {
      email: `u${i}-${Date.now()}@test.dev`, password: 'secret123', name: `User ${i}`, role: 'attendee',
    } });
    if (s.status !== 201) throw new Error(`signup #${i} failed: ${JSON.stringify(s.data)}`);
    tokens.push(s.data.token);
  }
  return tokens;
}

// Deterministic unique register numbers (format 25MIS1189) per index.
const REG_PREFS = ['MIS', 'CSE', 'EEE', 'CSX'];
const regNoFor = (i) => `25${REG_PREFS[i % REG_PREFS.length]}${String(1000 + i)}`;
const ORG_REG_NO = regNoFor(5000);

async function main() {
  console.log('Concurrency proof — two server processes, one SQLite database');
  console.log(`DB file: ${DB_PATH}`);
  console.log(`Server A: http://localhost:${PORT_A}  Server B: http://localhost:${PORT_B}\n`);

  const a = startServer(PORT_A);
  const b = startServer(PORT_B);

  const [okA, okB] = await Promise.all([waitForHealth(PORT_A), waitForHealth(PORT_B)]);
  check('both server processes are up', okA && okB, `A=${okA} B=${okB}`);
  if (!okA || !okB) { a.kill(); b.kill(); process.exit(1); }

  // Organizer accounts require an admin-approved register number; approve the
  // test organizer's number directly in the shared test DB.
  const dbh = new DatabaseSync(DB_PATH);
  dbh.prepare('INSERT OR IGNORE INTO organizer_reg_nos (reg_no) VALUES (?)').run(ORG_REG_NO);
  dbh.close();

  // ---- organizer ----
  const org = await api(PORT_A, '/api/auth/signup', {
    method: 'POST',
    body: { email: `org-${Date.now()}@test.dev`, password: 'secret123', name: 'Organizer', role: 'organizer', regNo: ORG_REG_NO },
  });
  const orgToken = org.data.token;
  check('organizer signup with approved register number', org.status === 201, `status=${org.status}`);

  // ---- Scenario A: capacity under concurrent load ----
  console.log('\nScenario A: capacity = 5, 120 concurrent registrations (distinct emails)');
  const evA = await api(PORT_A, '/api/events', {
    method: 'POST', token: orgToken,
    body: { name: 'Concurrency Event A', date: '2026-09-01', capacity: 5 },
  });
  const evIdA = evA.data.event.id;

  const attendee = await api(PORT_B, '/api/auth/signup', {
    method: 'POST',
    body: { email: `att-${Date.now()}@test.dev`, password: 'secret123', name: 'Attendee', role: 'attendee' },
  });
  const attToken = attendee.data.token;

  const regsA = await concurrent(PORT_A, PORT_B, (port, i) =>
    api(port, `/api/events/${evIdA}/register`, { method: 'POST', token: attToken, body: { name: 'Attendee', regNo: regNoFor(i) } })
  );
  check('same account registered 120x concurrently -> exactly 1 succeeds',
    regsA.filter((r) => r.status === 201).length === 1,
    `${regsA.filter((r) => r.status === 201).length}/120 succeeded (expected 1)`);

  // Distinct-emails variant:
  const evB = await api(PORT_A, '/api/events', {
    method: 'POST', token: orgToken,
    body: { name: 'Concurrency Event B', date: '2026-09-02', capacity: 5 },
  });
  const evIdB = evB.data.event.id;
  const toks = await signupN(120);
  const regsB = await concurrent(PORT_A, PORT_B, (port, i) =>
    api(port, `/api/events/${evIdB}/register`, { method: 'POST', token: toks[i], body: { name: `User ${i}`, regNo: regNoFor(i) } })
  );
  const fullCount = regsB.filter((r) => r.status === 201).length;
  check('capacity never exceeded: exactly 5 of 120 registrations succeeded', fullCount === 5, `${fullCount}/120 succeeded`);
  const statusBreakdown = regsB.reduce((acc, r) => {
    const key = `${r.status} ${r.data?.error || r.data?.status || '(no msg)'}`;
    acc[key] = (acc[key] || 0) + 1;
    return acc;
  }, {});
  console.log('  status breakdown:', JSON.stringify(statusBreakdown));
  check('115 cleanly rejected as "event is full"',
    regsB.filter((r) => r.status === 409 && /full/i.test(r.data.error || '')).length === 115,
    `${regsB.filter((r) => r.status === 409 && /full/i.test(r.data.error || '')).length}/115 full-rejections`);

  // ---- Scenario B: same account, concurrent ----
  console.log('\nScenario B: 120 concurrent registrations with the SAME attendee account');
  const evC = await api(PORT_A, '/api/events', {
    method: 'POST', token: orgToken,
    body: { name: 'Concurrency Event C', date: '2026-09-03', capacity: 50 },
  });
  const evIdC = evC.data.event.id;
  const regsC = await concurrent(PORT_A, PORT_B, (port, i) =>
    api(port, `/api/events/${evIdC}/register`, { method: 'POST', token: attToken, body: { name: 'Attendee', regNo: regNoFor(200 + i) } })
  );
  const dupOk = regsC.filter((r) => r.status === 201).length;
  check('exactly 1 registration for the same account', dupOk === 1, `${dupOk}/120 succeeded`);

  // ---- Scenario C: duplicate check-in prevention ----
  console.log('\nScenario C: 120 concurrent check-ins with the SAME valid ticket');
  const evD = await api(PORT_A, '/api/events', {
    method: 'POST', token: orgToken,
    body: { name: 'Concurrency Event D', date: '2026-09-04', capacity: 50 },
  });
  const evIdD = evD.data.event.id;
  const holder = await api(PORT_B, '/api/auth/signup', {
    method: 'POST', body: { email: `holder-${Date.now()}@test.dev`, password: 'secret123', name: 'Ticket Holder', role: 'attendee' },
  });
  await api(PORT_B, `/api/events/${evIdD}/register`, { method: 'POST', token: holder.data.token, body: { name: 'Ticket Holder', regNo: regNoFor(400) } });
  const ticket = await api(PORT_A, `/api/events/${evIdD}/ticket`, { token: holder.data.token });
  const token = ticket.data.token;

  const scans = await concurrent(PORT_A, PORT_B, (port) =>
    api(port, '/api/checkins', { method: 'POST', token: orgToken, body: { token } })
  );
  const checkedIn = scans.filter((r) => r.status === 200 && r.data.status === 'checked_in');
  const rejected = scans.filter((r) => r.status === 409 && r.data.status === 'already_checked_in');
  check('exactly 1 of 120 concurrent check-ins succeeded', checkedIn.length === 1, `${checkedIn.length}/120`);
  check('119 cleanly rejected as already checked in', rejected.length === 119, `${rejected.length}/119 rejected`);
  if (rejected[0]) {
    check('rejection includes the original check-in time', !!rejected[0].data.checkedInAt,
      `message="${rejected[0].data.message}", checkedInAt=${rejected[0].data.checkedInAt}`);
  }

  const after = await api(PORT_A, `/api/checkins`, { method: 'POST', token: orgToken, body: { token } });
  check('a later re-scan of the same QR is still rejected', after.data.status === 'already_checked_in',
    `status=${after.data.status}, message="${after.data.message}"`);

  // ---- Direct DB assertions (the strongest proof) ----
  console.log('\nDirect database assertions (same file, read from the test process)');
  const db = new DatabaseSync(DB_PATH);
  const regCountB = db.prepare('SELECT COUNT(*) AS n FROM registrations WHERE event_id = ?').get(evIdB).n;
  const regCountC = db.prepare('SELECT COUNT(*) AS n FROM registrations WHERE event_id = ?').get(evIdC).n;
  const checkinCountD = db.prepare(
    'SELECT COUNT(*) AS n FROM checkins c JOIN registrations r ON r.id = c.registration_id WHERE r.event_id = ?'
  ).get(evIdD).n;
  check('DB registrations for event B == 5 (capacity respected in the file)', regCountB === 5, `count=${regCountB}`);
  check('DB registrations for event C == 1 (same email once)', regCountC === 1, `count=${regCountC}`);
  check('DB check-in rows for event D == 1 (UNIQUE constraint held)', checkinCountD === 1, `count=${checkinCountD}`);
  db.close();

  // ---- cleanup ----
  a.kill(); b.kill();
  try { fs.rmSync(path.dirname(DB_PATH), { recursive: true, force: true }); } catch (_) {}

  console.log(`\n${'='.repeat(60)}`);
  console.log(`Result: ${passCount} passed, ${failCount} failed`);
  if (failCount === 0) {
    console.log('CONCURRENCY PROOF: PASS');
    process.exit(0);
  } else {
    console.log('CONCURRENCY PROOF: FAIL');
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});