const express = require('express');
const { db } = require('../db');
const { requireAuth, requireRole, requireEventOwnership } = require('../auth');

const router = express.Router();

function computeStats(eventId) {
  const event = db.prepare('SELECT * FROM events WHERE id = ?').get(eventId);
  const registered = db.prepare('SELECT COUNT(*) AS n FROM registrations WHERE event_id = ?').get(eventId).n;
  const checkedIn = db.prepare(
    'SELECT COUNT(*) AS n FROM checkins c JOIN registrations r ON r.id = c.registration_id WHERE r.event_id = ?'
  ).get(eventId).n;
  const noShow = Math.max(0, registered - checkedIn);
  const noShowPct = registered > 0 ? Math.round((noShow / registered) * 1000) / 10 : 0;

  const peak = db.prepare(
    `SELECT strftime('%Y-%m-%dT%H:00', c.checked_in_at) AS hour, COUNT(*) AS count
     FROM checkins c JOIN registrations r ON r.id = c.registration_id
     WHERE r.event_id = ?
     GROUP BY hour ORDER BY count DESC, hour ASC LIMIT 1`
  ).get(eventId);

  const checkinsPerHour = db.prepare(
    `SELECT strftime('%Y-%m-%dT%H:00', c.checked_in_at) AS hour, COUNT(*) AS count
     FROM checkins c JOIN registrations r ON r.id = c.registration_id
     WHERE r.event_id = ?
     GROUP BY hour ORDER BY hour ASC`
  ).all(eventId);

  const recentCheckins = db.prepare(
    `SELECT r.name, r.reg_no, r.email, c.checked_in_at
     FROM checkins c JOIN registrations r ON r.id = c.registration_id
     WHERE r.event_id = ?
     ORDER BY c.id DESC LIMIT 50`
  ).all(eventId);

  return {
    event: {
      id: event.id,
      name: event.name,
      date: event.date,
      capacity: event.capacity,
    },
    registeredCount: registered,
    checkedInCount: checkedIn,
    noShowCount: noShow,
    noShowPct,
    spotsLeft: Math.max(0, event.capacity - registered),
    peak: peak ? { hour: peak.hour, count: peak.count } : null,
    checkinsPerHour,
    recentCheckins,
  };
}

// Organizer dashboard snapshot. All numbers are computed straight from the DB.
router.get('/:eventId/stats', requireAuth, requireRole('organizer'), requireEventOwnership, (req, res) => {
  return res.json(computeStats(req.event.id));
});

function csvEscape(value) {
  const s = String(value ?? '');
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

router.get('/:eventId/export', requireAuth, requireRole('organizer'), requireEventOwnership, (req, res) => {
  const rows = db.prepare(
    `SELECT r.name, r.reg_no, r.email, r.created_at AS registered_at, c.checked_in_at,
            CASE WHEN c.checked_in_at IS NULL THEN 'no-show' ELSE 'checked-in' END AS status
     FROM registrations r LEFT JOIN checkins c ON c.registration_id = r.id
     WHERE r.event_id = ?
     ORDER BY r.id ASC`
  ).all(req.event.id);
  const header = ['name', 'reg_no', 'email', 'registered_at', 'checked_in_at', 'status'];
  const csv = [header.join(',')]
    .concat(rows.map((r) => header.map((h) => csvEscape(r[h])).join(',')))
    .join('\n');
  const safeName = req.event.name.replace(/[^a-zA-Z0-9 _-]/g, '').replace(/\s+/g, '_') || 'event';
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${safeName}_checkins.csv"`);
  return res.send('\uFEFF' + csv);
});

const AI_URL = process.env.AI_API_URL || 'https://api.openai.com/v1/chat/completions';
const AI_MODEL = process.env.AI_MODEL || 'gpt-4o-mini';

// Preset questions shown in the dashboard UI. Each one is answered DIRECTLY
// from the live DB snapshot below, so these always work — no internet, no AI
// agent, no API key. The custom free-text box is the only path that needs AI.
const FIXED_SUGGESTIONS = [
  'How many people have checked in so far?',
  'Who has checked in so far?',
  'How many people are registered?',
  'How many spots are left?',
  'What is the no-show rate?',
  'When did check-ins peak?',
];

// Deterministic answers for the preset questions, computed from `stats`
// (itself read from the DB moments ago). Returns null if the question isn't
// one of the known ones — in that case the caller tries the AI agent, and if
// that fails too, falls back to the raw stats.
function answerFixedQuestion(question, stats) {
  const q = String(question || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const has = (...words) => words.every((w) => q.includes(w));
  const { registeredCount, checkedInCount, noShowCount, noShowPct, spotsLeft, peak, recentCheckins, event } = stats;
  const pct = registeredCount > 0 ? Math.round((checkedInCount / registeredCount) * 100) : 0;

  if (has('checked', 'in') && has('who') && !has('how', 'many')) {
    if (recentCheckins.length === 0) return 'Nobody has checked in yet.';
    const names = recentCheckins.slice(0, 10).map((c) => c.name).join(', ');
    const more = recentCheckins.length > 10 ? ` and ${recentCheckins.length - 10} more` : '';
    return `${recentCheckins.length} attendee${recentCheckins.length === 1 ? '' : 's'} checked in so far: ${names}${more}.`;
  }
  if (has('checked', 'in') && (has('how', 'many') || has('count') || has('total'))) {
    return `${checkedInCount} of ${registeredCount} registered attendee${registeredCount === 1 ? '' : 's'} have checked in (${pct}%).`;
  }
  if (has('registered') && (has('how', 'many') || has('count') || has('total'))) {
    return `${registeredCount} people are registered${event.capacity ? ` out of a capacity of ${event.capacity}` : ''}.`;
  }
  if ((has('spots', 'left') || (has('capacity') && !has('registered')))) {
    return spotsLeft > 0
      ? `${spotsLeft} spot${spotsLeft === 1 ? '' : 's'} left out of ${event.capacity}.`
      : 'The event is full — no spots left.';
  }
  if (has('no', 'show') || has('absent') || has('missing')) {
    return `${noShowCount} registered attendee${noShowCount === 1 ? '' : 's'} have not checked in yet (${noShowPct}% no-show rate).`;
  }
  if (has('peak') || has('busiest') || has('rush') || has('busy')) {
    if (!peak) return 'No check-ins yet, so there is no peak time to report.';
    const h = peak.hour.replace('T', ' ').replace(':00', '');
    return `The busiest hour was ${h} with ${peak.count} check-in${peak.count === 1 ? '' : 's'}.`;
  }
  return null;
}

// AI-powered insights. Only ever called server-side; the API key never leaves
// the server. Preset questions are answered deterministically from the DB
// snapshot, so they work even with no key, no internet, or a dead agent. If a
// custom question can't reach the AI, we fall back to the raw computed stats.
router.post('/:eventId/ask', requireAuth, requireRole('organizer'), requireEventOwnership, async (req, res) => {
  const question = String(req.body?.question || '').trim();
  if (!question) return res.status(400).json({ error: 'question is required' });

  const stats = computeStats(req.event.id);

  const fixed = answerFixedQuestion(question, stats);
  if (fixed) {
    return res.json({ answer: fixed, source: 'fixed', stats });
  }

  const aiKey = process.env.AI_API_KEY;
  if (!aiKey) {
    return res.json({ answer: null, reason: 'no_api_key', stats, suggestions: FIXED_SUGGESTIONS });
  }

  try {
    const system = [
      'You are a data analyst for a live event check-in system.',
      'You will be given a JSON snapshot of REAL, CURRENT data that was just read from the database.',
      'Answer the user question using ONLY the numbers in that snapshot.',
      'NEVER invent, estimate, round up, or guess numbers. If the question cannot be answered from the data, say so plainly.',
      'Keep the answer under 120 words.',
    ].join(' ');

    const aiRes = await fetch(AI_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aiKey}`,
      },
      body: JSON.stringify({
        model: AI_MODEL,
        temperature: 0.2,
        max_tokens: 300,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: `Question: ${question}\n\nLive event data (JSON, read from the database just now):\n${JSON.stringify(stats)}` },
        ],
      }),
      signal: AbortSignal.timeout(20000),
    });
    if (!aiRes.ok) throw new Error(`AI API HTTP ${aiRes.status}`);
    const data = await aiRes.json();
    const answer = data?.choices?.[0]?.message?.content?.trim();
    if (!answer) throw new Error('AI returned no content');
    return res.json({ answer, source: 'ai', stats });
  } catch (err) {
    return res.json({ answer: null, reason: 'ai_unavailable', stats, suggestions: FIXED_SUGGESTIONS });
  }
});

module.exports = router;