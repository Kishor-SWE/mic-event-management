#!/usr/bin/env node
/**
 * End-to-end smoke test. Spawns its OWN server on a random port with a TEMP
 * database (never touches your dev data), then exercises: auth, roles, event
 * creation, registration (name + register number), QR token generation via the
 * same `qrcode` library the client uses, check-in (success, duplicate,
 * invalid), offline batch sync, stats, CSV export, attendee "My events", and
 * the AI fallback.
 *
 * Usage: node scripts/smoke-test.js
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const QRCode = require(path.join(__dirname, '..', 'client', 'node_modules', 'qrcode'));
const { DatabaseSync } = require('node:sqlite');
const bcrypt = require(path.join(__dirname, '..', 'server', 'node_modules', 'bcryptjs'));

const SERVER_DIR = path.join(__dirname, '..', 'server');
const PORT = 31000 + Math.floor(Math.random() * 1000);
const BASE = `http://localhost:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ec-smoke-'));
const DB_PATH = path.join(TMP, 'smoke.db');

let pass = 0, fail = 0;
const check = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  PASS  ${name}${detail ? `  (${detail})` : ''}`); }
  else { fail++; console.log(`  FAIL  ${name}${detail ? `  (${detail})` : ''}`); }
};

async function api(path_, { method = 'GET', token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${BASE}${path_}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

const R = (n) => Math.random().toString(36).slice(2, 8);
const genRegNo = () => `25${['MIS', 'CSE', 'EEE', 'CSX'][Math.floor(Math.random() * 4)]}${Math.floor(1000 + Math.random() * 9000)}`;
const REG_NO = genRegNo();
const ORG_REG_NO = genRegNo();
const ADMIN_EMAIL = `admin-${R()}@t.dev`;

async function waitForHealth(timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try { const r = await fetch(`${BASE}/api/health`); if (r.ok) return true; } catch (_) {}
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

async function main() {
  console.log(`Smoke test against ${BASE} (temp DB: ${DB_PATH})\n`);

  const child = spawn(process.execPath, ['src/index.js'], {
    cwd: SERVER_DIR,
    env: { ...process.env, PORT: String(PORT), DB_PATH, JWT_SECRET: 'smoke-test', AI_API_KEY: '' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  child.stderr.on('data', (d) => process.stderr.write(`[srv] ${d}`));

  check('server is up', await waitForHealth());

  // Pre-seed the temp DB: approve the smoke organizer's register number and
  // create the smoke admin (admins cannot be created through public signup).
  const seedDb = new DatabaseSync(DB_PATH);
  seedDb.prepare('INSERT OR IGNORE INTO organizer_reg_nos (reg_no) VALUES (?)').run(ORG_REG_NO);
  seedDb.prepare('INSERT INTO users (email, name, password_hash, role, is_admin) VALUES (?, ?, ?, ?, ?)')
    .run(ADMIN_EMAIL, 'Smoke Admin', bcrypt.hashSync('secret123', 10), 'organizer', 1);
  seedDb.close();

  const org = await api('/api/auth/signup', { method: 'POST', body: { email: `org-${R()}@t.dev`, password: 'secret123', name: 'Smoke Org', role: 'organizer', regNo: ORG_REG_NO } });
  const att = await api('/api/auth/signup', { method: 'POST', body: { email: `att-${R()}@t.dev`, password: 'secret123', name: 'Smoke Attendee', role: 'attendee', regNo: REG_NO } });
  const att2 = await api('/api/auth/signup', { method: 'POST', body: { email: `att2-${R()}@t.dev`, password: 'secret123', name: 'Smoke Attendee 2', role: 'attendee' } });
  check('signup returns tokens + stores register numbers',
    !!org.data.token && !!att.data.token && !!att2.data.token
    && att.data.user.reg_no === REG_NO && org.data.user.reg_no === ORG_REG_NO,
    `att reg=${att.data.user.reg_no} org reg=${org.data.user.reg_no}`);

  const ev = await api('/api/events', { method: 'POST', token: org.data.token, body: { name: 'Smoke Event', date: '2026-10-01', capacity: 10, description: 'e2e' } });
  check('organizer creates event', ev.status === 201, `id=${ev.data.event?.id}`);
  const eventId = ev.data.event.id;

  const bad = await api('/api/events', { method: 'POST', token: att.data.token, body: { name: 'x', date: '2026-01-01', capacity: 5 } });
  check('attendee cannot create events (403)', bad.status === 403, `status=${bad.status}`);

  const noRegNo = await api(`/api/events/${eventId}/register`, { method: 'POST', token: att2.data.token, body: { name: 'Smoke Attendee 2' } });
  check('registration without register number rejected (400)', noRegNo.status === 400, `status=${noRegNo.status}`);
  const badRegNo = await api(`/api/events/${eventId}/register`, { method: 'POST', token: att.data.token, body: { name: 'Smoke Attendee', regNo: 'ABC123' } });
  check('registration with bad register number rejected (400)', badRegNo.status === 400, `status=${badRegNo.status}`);

  const reg = await api(`/api/events/${eventId}/register`, { method: 'POST', token: att.data.token, body: { name: 'Smoke Attendee' } });
  check('register number autofills from the account (no regNo in body)', reg.status === 201, `regId=${reg.data.registrationId}`);

  const dupReg = await api(`/api/events/${eventId}/register`, { method: 'POST', token: att.data.token, body: { name: 'Smoke Attendee', regNo: genRegNo() } });
  check('duplicate registration (same account) rejected (409)', dupReg.status === 409, `status=${dupReg.status}`);

  const dupRegNo = await api(`/api/events/${eventId}/register`, { method: 'POST', token: att2.data.token, body: { name: 'Smoke Attendee 2', regNo: REG_NO } });
  check('same register number for same event rejected (409)', dupRegNo.status === 409 && /register number/i.test(dupRegNo.data.error || ''), `message="${dupRegNo.data.error}"`);

  const ticket1 = await api(`/api/events/${eventId}/ticket`, { token: att.data.token });
  const token1 = ticket1.data.token;
  check('ticket returns QR token + register number', !!token1 && ticket1.data.registration.regNo === REG_NO, `regNo=${ticket1.data.registration.regNo}`);

  // QR generation: same library + content the client uses (token string).
  const qrDataUrl = await QRCode.toDataURL(ticket1.data.qrContent, { width: 400, margin: 1 });
  check('QR generates a real PNG from the token (same lib as the client)',
    qrDataUrl.startsWith('data:image/png;base64,') && qrDataUrl.length > 2000, `len=${qrDataUrl.length}`);

  const ticket2 = await api(`/api/events/${eventId}/ticket`, { token: att.data.token });
  check('token rotation issues a new token', token1 !== ticket2.data.token, `${token1.slice(0, 8)}… != ${ticket2.data.token.slice(0, 8)}…`);

  const myRegs = await api('/api/events/my-registrations', { token: att.data.token });
  check('"My events" lists the attendee registration',
    myRegs.data.registrations?.length === 1 && myRegs.data.registrations[0].event_id === eventId && myRegs.data.registrations[0].reg_no === REG_NO,
    `count=${myRegs.data.registrations?.length}`);

  const badScan = await api('/api/checkins', { method: 'POST', token: org.data.token, body: { token: 'deadbeef' } });
  check('invalid token rejected', badScan.status === 409 && badScan.data.status === 'invalid', `status=${badScan.data.status}`);

  const orgCannotCheckin = await api('/api/checkins', { method: 'POST', token: att.data.token, body: { token: token1 } });
  check('attendee cannot check in (403 role enforced)', orgCannotCheckin.status === 403, `status=${orgCannotCheckin.status}`);

  const ok = await api('/api/checkins', { method: 'POST', token: org.data.token, body: { token: token1 } });
  check('check-in succeeds', ok.status === 200 && ok.data.status === 'checked_in', `who=${ok.data.attendeeName} at=${ok.data.checkedInAt}`);

  const dup = await api('/api/checkins', { method: 'POST', token: org.data.token, body: { token: ticket2.data.token } });
  check('second scan (rotated token) rejected as already checked in',
    dup.status === 409 && dup.data.status === 'already_checked_in' && !!dup.data.checkedInAt,
    `message="${dup.data.message}", checkedInAt=${dup.data.checkedInAt}`);

  const reg2 = await api(`/api/events/${eventId}/register`, { method: 'POST', token: att2.data.token, body: { name: 'Smoke Attendee 2', regNo: genRegNo() } });
  const t3 = (await api(`/api/events/${eventId}/ticket`, { token: att2.data.token })).data.token;
  check('attendee 2 registers', reg2.status === 201);

  const sync = await api('/api/checkins/sync', { method: 'POST', token: org.data.token, body: { scans: [{ token: t3, scannedAt: new Date().toISOString() }] } });
  check('batch sync checks in one attendee', sync.data.results?.[0]?.status === 'checked_in', `status=${sync.data.results?.[0]?.status}`);

  const stats = await api(`/api/dashboard/${eventId}/stats`, { token: org.data.token });
  const s = stats.data;
  check('stats computed from DB', s.checkedInCount === 2 && s.registeredCount === 2 && s.spotsLeft === 8 && s.noShowPct === 0,
    `in=${s.checkedInCount} reg=${s.registeredCount} spots=${s.spotsLeft} noshow=${s.noShowPct}%`);

  const statsDenied = await api(`/api/dashboard/${eventId}/stats`, { token: att.data.token });
  check('attendee cannot view organizer dashboard (403)', statsDenied.status === 403, `status=${statsDenied.status}`);

  const csv = await fetch(`${BASE}/api/dashboard/${eventId}/export`, { headers: { Authorization: `Bearer ${org.data.token}` } });
  const csvText = await csv.text();
  check('CSV export contains register number + timestamps',
    csv.headers.get('content-type')?.includes('text/csv') && csvText.includes('name,reg_no,email,registered_at,checked_in_at,status') && csvText.includes(REG_NO),
    `${csvText.split('\n').length} lines`);

  const askFixed = await api(`/api/dashboard/${eventId}/ask`, { method: 'POST', token: org.data.token, body: { question: 'How many people have checked in so far?' } });
  check('preset question answered offline without an AI key (fixed)', askFixed.status === 200 && askFixed.data.source === 'fixed' && /2 of 2/.test(askFixed.data.answer), `answer="${askFixed.data.answer}"`);

  const askWho = await api(`/api/dashboard/${eventId}/ask`, { method: 'POST', token: org.data.token, body: { question: 'Who has checked in so far?' } });
  check('"who checked in" preset answered straight from the DB', askWho.status === 200 && /Smoke Attendee/.test(askWho.data.answer || ''), `answer="${askWho.data.answer}"`);

  const askCustom = await api(`/api/dashboard/${eventId}/ask`, { method: 'POST', token: org.data.token, body: { question: 'What is the weather like today?' } });
  check('unknown question falls back to stats when AI is unavailable',
    askCustom.status === 200 && askCustom.data.answer === null && askCustom.data.reason === 'no_api_key' && askCustom.data.stats.checkedInCount === 2 && askCustom.data.suggestions?.length > 0,
    `reason=${askCustom.data.reason} suggestions=${askCustom.data.suggestions?.length}`);

  const relog = await api('/api/auth/login', { method: 'POST', body: { email: org.data.user.email, password: 'secret123' } });
  check('login works', relog.status === 200 && relog.data.user.role === 'organizer');

  // ---- new feature checks: organizer whitelist, closed registrations, admin ----
  const orgNoReg = await api('/api/auth/signup', { method: 'POST', body: { email: `x-${R()}@t.dev`, password: 'secret123', name: 'X', role: 'organizer' } });
  check('organizer signup without register number rejected (400)', orgNoReg.status === 400, `status=${orgNoReg.status}`);

  const orgBadReg = await api('/api/auth/signup', { method: 'POST', body: { email: `y-${R()}@t.dev`, password: 'secret123', name: 'Y', role: 'organizer', regNo: genRegNo() } });
  check('unapproved register number cannot create organizer account (403)', orgBadReg.status === 403, `status=${orgBadReg.status}`);

  const att3 = await api('/api/auth/signup', { method: 'POST', body: { email: `att3-${R()}@t.dev`, password: 'secret123', name: 'Smoke Attendee 3', role: 'attendee', regNo: genRegNo() } });
  check('attendee 3 signup (regNo optional for attendees)', att3.status === 201, `status=${att3.status}`);

  const close = await api(`/api/events/${eventId}/registration-status`, { method: 'PATCH', token: org.data.token, body: { open: false } });
  check('organizer closes registrations', close.status === 200 && close.data.event.registrations_open === 0, `open=${close.data.event.registrations_open}`);

  const notOwner = await api(`/api/events/${eventId}/registration-status`, { method: 'PATCH', token: att3.data.token, body: { open: true } });
  check('non-owner cannot close/reopen (403)', notOwner.status === 403, `status=${notOwner.status}`);

  const blocked = await api(`/api/events/${eventId}/register`, { method: 'POST', token: att3.data.token, body: { name: 'Smoke Attendee 3', regNo: genRegNo() } });
  check('new registration rejected while registrations closed (409)', blocked.status === 409 && /closed/i.test(blocked.data.error || ''), `message="${blocked.data.error}"`);

  const adminLogin = await api('/api/auth/login', { method: 'POST', body: { email: ADMIN_EMAIL, password: 'secret123' } });
  check('admin can log in', adminLogin.status === 200 && adminLogin.data.user.is_admin === true, `status=${adminLogin.status}`);

  const wl = await api('/api/admin/organizer-regs', { token: adminLogin.data.token });
  check('admin lists approved register numbers', wl.status === 200 && wl.data.regNos?.some((r) => r.reg_no === ORG_REG_NO), `count=${wl.data.regNos?.length}`);

  const wlDenied = await api('/api/admin/organizer-regs', { token: att.data.token });
  check('non-admin cannot manage the whitelist (403)', wlDenied.status === 403, `status=${wlDenied.status}`);

  const NEW_REG = genRegNo();
  const wlAdd = await api('/api/admin/organizer-regs', { method: 'POST', token: adminLogin.data.token, body: { regNo: NEW_REG } });
  check('admin adds a register number', wlAdd.status === 201 && wlAdd.data.regNo === NEW_REG, `regNo=${wlAdd.data.regNo}`);

  const newOrg = await api('/api/auth/signup', { method: 'POST', body: { email: `org2-${R()}@t.dev`, password: 'secret123', name: 'Smoke Org 2', role: 'organizer', regNo: NEW_REG } });
  check('newly approved number can sign up as organizer', newOrg.status === 201, `status=${newOrg.status}`);

  const wlDel = await api(`/api/admin/organizer-regs/${NEW_REG}`, { method: 'DELETE', token: adminLogin.data.token });
  check('admin removes a register number', wlDel.status === 200 && wlDel.data.removed === NEW_REG, `removed=${wlDel.data.removed}`);

  const reopen = await api(`/api/events/${eventId}/registration-status`, { method: 'PATCH', token: org.data.token, body: { open: true } });
  check('organizer reopens registrations', reopen.status === 200 && reopen.data.event.registrations_open === 1, `open=${reopen.data.event.registrations_open}`);

  const regAfterReopen = await api(`/api/events/${eventId}/register`, { method: 'POST', token: att3.data.token, body: { name: 'Smoke Attendee 3', regNo: genRegNo() } });
  check('registration works again after reopening', regAfterReopen.status === 201, `status=${regAfterReopen.status}`);

  // ---- admin can remove an event from display (hidden) ----
  const adminEvents = await api('/api/admin/events', { token: adminLogin.data.token });
  check('admin lists all events (incl. hidden ones)', adminEvents.status === 200 && adminEvents.data.events.some((e) => e.id === eventId), `count=${adminEvents.data.events?.length}`);

  const orgHideDenied = await api(`/api/admin/events/${eventId}/hidden`, { method: 'PATCH', token: org.data.token, body: { hidden: true } });
  check('non-admin cannot hide an event (403)', orgHideDenied.status === 403, `status=${orgHideDenied.status}`);

  const hide = await api(`/api/admin/events/${eventId}/hidden`, { method: 'PATCH', token: adminLogin.data.token, body: { hidden: true } });
  check('admin hides an event', hide.status === 200 && hide.data.event.hidden === 1, `hidden=${hide.data.event.hidden}`);

  const publicList = await api('/api/events');
  check('hidden event disappears from the public listing (organizers + attendees)',
    !publicList.data.events.some((e) => e.id === eventId), `count=${publicList.data.events?.length}`);

  const hiddenDetailAtt = await api(`/api/events/${eventId}`, { token: att.data.token });
  check('hidden event returns 404 for attendees', hiddenDetailAtt.status === 404, `status=${hiddenDetailAtt.status}`);

  const hiddenDetailAdmin = await api(`/api/events/${eventId}`, { token: adminLogin.data.token });
  check('hidden event still visible to the admin', hiddenDetailAdmin.status === 200, `status=${hiddenDetailAdmin.status}`);

  const myRegsHidden = await api('/api/events/my-registrations', { token: att.data.token });
  check('hidden event removed from the attendee "My events"', myRegsHidden.data.registrations?.length === 0, `count=${myRegsHidden.data.registrations?.length}`);

  const unhide = await api(`/api/admin/events/${eventId}/hidden`, { method: 'PATCH', token: adminLogin.data.token, body: { hidden: false } });
  check('admin restores the event', unhide.status === 200 && unhide.data.event.hidden === 0, `hidden=${unhide.data.event.hidden}`);

  const publicList2 = await api('/api/events');
  const myRegsBack = await api('/api/events/my-registrations', { token: att.data.token });
  check('event fully restored after un-hiding',
    publicList2.data.events.some((e) => e.id === eventId) && myRegsBack.data.registrations?.length === 1,
    `listing=${publicList2.data.events.some((e) => e.id === eventId)} regs=${myRegsBack.data.registrations?.length}`);

  // ---- scanner is event-specific: only approve tickets for the chosen event ----
  const ev2 = await api('/api/events', { method: 'POST', token: org.data.token, body: { name: 'Second Smoke Event', date: '2026-11-01', capacity: 5 } });
  check('second event created for the scanner test', ev2.status === 201, `id=${ev2.data.event?.id}`);
  const ev2Id = ev2.data.event.id;

  const att3t = (await api(`/api/events/${eventId}/ticket`, { token: att3.data.token })).data.token;
  check('attendee 3 has a ticket for the first event', !!att3t);

  const wrongEv = await api('/api/checkins', { method: 'POST', token: org.data.token, body: { token: att3t, eventId: ev2Id } });
  check('ticket for event 1 rejected while scanning event 2 (wrong_event)',
    wrongEv.status === 409 && wrongEv.data.status === 'wrong_event',
    `status=${wrongEv.data.status} msg="${wrongEv.data.message}"`);

  const rightEv = await api('/api/checkins', { method: 'POST', token: org.data.token, body: { token: att3t, eventId } });
  check('same ticket approved when scanning its own event',
    rightEv.status === 200 && rightEv.data.status === 'checked_in', `status=${rightEv.data.status}`);

  const wrongSync = await api('/api/checkins/sync', { method: 'POST', token: org.data.token, body: { scans: [{ token: att3t, scannedAt: new Date().toISOString(), eventId: ev2Id }] } });
  check('offline sync also enforces the selected event',
    wrongSync.data.results?.[0]?.status === 'wrong_event', `status=${wrongSync.data.results?.[0]?.status}`);

  // ---- offline-first scanning (hard requirement): scans made without wifi
  // are stored in a local queue, then the whole batch syncs when online ----
  const att4 = await api('/api/auth/signup', { method: 'POST', body: { email: `att4-${R()}@t.dev`, password: 'secret123', name: 'Smoke Attendee 4', role: 'attendee', regNo: genRegNo() } });
  const ev2reg = await api(`/api/events/${ev2Id}/register`, { method: 'POST', token: att4.data.token, body: { name: 'Smoke Attendee 4', regNo: genRegNo() } });
  check('attendee 4 registered to the second event', ev2reg.status === 201, `status=${ev2reg.status}`);
  const t4 = (await api(`/api/events/${ev2Id}/ticket`, { token: att4.data.token })).data.token;
  check('attendee 4 has a ticket', !!t4);

  // Exactly what the client does while offline: scans land in a local queue
  // (no POST is attempted), then the batch is pushed to /sync on reconnection.
  const offlineBatch = [
    { token: t4, scannedAt: new Date(Date.now() - 60000).toISOString(), eventId: ev2Id },
    { token: t4, scannedAt: new Date(Date.now() - 30000).toISOString(), eventId: ev2Id }, // double scan while offline
  ];
  const syncBatch = await api('/api/checkins/sync', { method: 'POST', token: org.data.token, body: { scans: offlineBatch } });
  const st = syncBatch.data.results?.map((r) => r.status) || [];
  check('offline scans are stored and sync later: first checks in, duplicate reported',
    st[0] === 'checked_in' && st[1] === 'already_checked_in', `results=${st.join(',')}`);

  child.kill();
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}

  console.log(`\n${'='.repeat(60)}\nSmoke test: ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });