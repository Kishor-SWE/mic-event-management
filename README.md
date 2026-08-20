# Event Check-In System

A full-stack event check-in system: organizers create events, attendees register and get a **unique rotating QR ticket**, organizers scan tickets at the door (online **or offline**), a live dashboard shows check-ins as they happen, and an AI assistant answers questions about the live data.

## Stack

| Layer | Tech |
|---|---|
| Frontend | React 18 + Vite + React Router, `qrcode` (QR rendering), `html5-qrcode` (camera scanning) |
| Backend | Node.js + Express (CommonJS) |
| Database | SQLite via the built-in `node:sqlite` driver (`DatabaseSync`), WAL mode |
| Auth | JWT (role claim: `organizer` / `attendee`), bcrypt password hashes |
| AI | OpenAI-compatible Chat Completions API, called **server-side only** |

Why SQLite? It gives real, file-level guarantees: a **single write lock serializes all writers across every process** sharing the DB file, and **UNIQUE constraints are enforced by the database itself** — not by application code. That is exactly what the hard requirements demand, and it runs with zero external services.

## Quick start

```bash
npm run install:all   # install server + client deps
npm run seed          # create demo data (optional)
npm run build         # build the React app into client/dist
npm start             # serve API + built app on http://localhost:3000
```

For development with hot reload:

```bash
npm run dev           # API on :3000, Vite on :5173 (proxies /api)
```

Demo accounts (from `npm run seed`):

```
organizer@demo.dev / secret123   (Organizer — create events, scan, dashboard)
attendee1@demo.dev / secret123   (Attendee — register, show QR)
```

**AI config** (all optional — without a key the AI panel falls back to raw stats):

```bash
AI_API_KEY=sk-...                 # server-side only, never sent to the client
AI_API_URL=https://api.openai.com/v1/chat/completions   # default
AI_MODEL=gpt-4o-mini              # default
QR_TTL_MINUTES=10                 # QR token lifetime (default 10)
```

## Features

- **Event creation** — organizer creates events with name, date, capacity.
- **Registration** — attendee registers with their **name + register number** (format `25MIS1189`, validated server-side); `UNIQUE(event_id, email)` and `UNIQUE(event_id, reg_no)` block duplicates.
- **Unique QR per attendee** — each registration gets its own token; tickets are per-person, never shared. Attendees can generate their QR at any time from the **My events** tab.
- **Scan-to-check-in** — camera scanning (or manual token entry as a fallback) via the scanner page (`/scan`).
- **Live dashboard** — auto-refreshing stats + recent check-ins list (2s polling), CSV export.
- **Roles enforced server-side** — JWT role claim + `requireRole` middleware on every protected endpoint (not just hidden UI).
- **CSV export** — attendee list with registration + check-in timestamps.

---

# The Four Hard Requirements

## 1. No duplicate check-ins — proven under real concurrency

**Mechanism (database level, not app level):**

- `checkins.registration_id` has a **UNIQUE constraint**. A second insert for the same registration throws `SQLITE_CONSTRAINT` and aborts the transaction. No amount of concurrency can create two rows.
- Every check-in runs in a **`BEGIN IMMEDIATE` transaction**: the SQLite write lock is acquired up front, so the "look up token → check consumed → check existing row → insert" sequence is atomic with respect to *all other writers on the same file, in any process*.
- Registration capacity uses the same pattern: `BEGIN IMMEDIATE` → count registrations → if `count >= capacity` reject, else insert. Because all writers serialize on the file lock, **exactly `capacity` registrations can ever succeed**.
- A rejected duplicate returns a clear reason to the scanner: `Already checked in at 6:42 PM` (with the original timestamp).

**The proof — `npm run test:concurrency`**

`scripts/concurrency-test.js` **spawns two independent server processes on ports 3101 and 3102 pointed at the same SQLite file**, then fires 120 concurrent requests at each endpoint, split across both processes. It also opens the DB file directly and asserts the row counts. Recent run:

```
Scenario A: capacity = 5, 120 concurrent registrations (distinct emails)
  PASS  capacity never exceeded: exactly 5 of 120 registrations succeeded  (5/120)
  PASS  115 cleanly rejected as "event is full"  (115/115)
Scenario B: 120 concurrent registrations with the SAME attendee account
  PASS  exactly 1 registration for the same account  (1/120)
Scenario C: 120 concurrent check-ins with the SAME valid ticket
  PASS  exactly 1 of 120 concurrent check-ins succeeded  (1/120)
  PASS  119 cleanly rejected as already checked in  (119/119)
  PASS  rejection includes the original check-in time
Direct database assertions (same file, read from the test process)
  PASS  DB check-in rows for event D == 1 (UNIQUE constraint held)  (count=1)
  PASS  DB registrations for event B == 5 (capacity respected in the file)  (count=5)
Result: 12 passed, 0 failed — CONCURRENCY PROOF: PASS
```

## 2. QR sharing / screenshot abuse

**Design: rotating, short-lived, one-time-use tokens.** The QR encodes a random 64-hex token generated by the server and stored in the `tickets` table with `issued_at` / `expires_at`. Three properties combine:

1. **Rotating** — the attendee's ticket page fetches a fresh token every 40s and redraws the QR. A screenshot taken now shows a QR that will be dead within `QR_TTL_MINUTES` (default 10).
2. **Short-lived** — the server rejects any token older than the TTL (`expired` status, scanner prompts: *"Ask the attendee to refresh their ticket"*).
3. **One-time-use** — the first successful scan marks the token `consumed_at` **and** creates the UNIQUE check-in row, so even an unexpired screenshot can never produce a second check-in.

**Tradeoffs (deliberate):**
- *Rotating needs an online phone.* If the attendee's phone is offline, the QR can't refresh and will eventually expire — the ticket page shows an offline warning and a refresh countdown. We accepted this because the alternative (static QR) makes sharing trivially easy.
- *Old tokens stay valid until TTL, not until the next refresh.* If we invalidated the previous token instantly on refresh, an offline scanner that had just read the old QR would reject a legitimate attendee. Keeping old tokens valid until expiry (or first scan) is the middle ground; the 10-minute TTL bounds the screenshot window.
- *First scan wins.* Whoever presents a valid QR first is checked in; the second person sees `Already checked in at …`. This is inherent to any QR system and is surfaced clearly on the scanner.

## 3. Offline-first scanning

The scanner (`/scan`) is a progressive web app:

- A **service worker** runtime-caches the app shell and assets the first time the page loads, so the scanner UI keeps working with no network.
- Each successful decode immediately tries `POST /api/checkins`. On network failure the scan is stored in a **local queue** (`localStorage`) with its own `scannedAt` timestamp and a `pending` status.
- When the connection returns (or on an interval / manual "Sync now" button), the queue is flushed via `POST /api/checkins/sync`, which processes **each scan in its own transaction** and returns a per-scan result (`checked_in` / `already_checked_in` / `invalid` / `expired`).
- **Nothing is silently dropped:** every queued scan ends in a visible terminal status in the scanner's history list, with the sync time. A duplicate is reported as *"Already checked in at …"*, never silently swallowed, and never creates a second row.

**The edge case you asked about — offline at Station A, online at Station B:**

> Station A scans attendee X's QR while offline (queued locally). Before A reconnects, Station B scans the same QR online → X is checked in. A's queued scan finally syncs.

What happens: A's sync hits the server, the transaction sees the check-in row (or consumed token), and returns `already_checked_in` with X's original check-in timestamp. A's history shows the duplicate clearly; the DB still holds exactly one check-in. No duplicate, no silent drop.

Why first-writer-wins (server-side): the alternative would be "oldest `scannedAt` wins" — letting A's earlier offline scan override B's. That would require *un-checking* someone who was legitimately admitted at the door, and trusting client clocks. Server-side first-writer-wins is simple, clock-safe, and consistent: whichever station's scan reaches the database first is the one that counts, and every other station is told exactly why their scan didn't.

## 4. AI-powered insights

The organizer dashboard has a natural-language box. The flow:

1. The **server** computes a stats snapshot *directly from the DB* (`registeredCount`, `checkedInCount`, `noShowCount/Pct`, `spotsLeft`, check-in peak hour, per-hour histogram, recent check-ins).
2. The snapshot is embedded in the prompt as JSON: *"Answer using ONLY these numbers. Never invent, estimate, or guess."*
3. The AI API call happens **entirely server-side** (`POST /api/dashboard/:id/ask`) — the key is read from `AI_API_KEY` on the server and never reaches the client. Temperature 0.2, 20s timeout.
4. **Graceful failure:** no key configured, the API is down, or it times out → the endpoint still returns 200 with `{ answer: null, reason: 'ai_unavailable', stats }` and the dashboard renders the raw computed stats with an explanatory note. It never crashes and never guesses.
5. A loading indicator is shown while the request is in flight.

All four required questions are answerable from the snapshot (counts, no-show %, peak hour, spots left), and the model has no way to invent numbers it wasn't given.

---

## API reference

| Method | Route | Auth | Description |
|---|---|---|---|
| POST | `/api/auth/signup` | — | Create account (role: `organizer`/`attendee`) |
| POST | `/api/auth/login` | — | Log in, returns JWT |
| GET | `/api/auth/me` | any | Current user |
| GET | `/api/events` | — | Public event list + counts |
| POST | `/api/events` | organizer | Create event |
| GET | `/api/events/:id` | — | Event detail + my registration |
| POST | `/api/events/:id/register` | attendee | Atomic capacity-limited registration — body `{ name, regNo }` (regNo format `25MIS1189`) |
| GET | `/api/events/my-registrations` | attendee | Attendee's registered events (My events tab) |
| GET | `/api/events/:id/ticket` | attendee (registered) | Fresh rotating QR token + status |
| GET | `/api/events/:id/status` | attendee (registered) | Lightweight check-in status poll |
| POST | `/api/checkins` | organizer | Atomic check-in by token |
| POST | `/api/checkins/sync` | organizer | Atomic batch sync of offline scans |
| POST | `/api/checkins/verify` | organizer | Read-only QR lookup (registered? checked in?) — no check-in created |
| GET | `/api/dashboard/:id/stats` | organizer (owner) | Live stats snapshot |
| GET | `/api/dashboard/:id/export` | organizer (owner) | CSV with register number + check-in timestamps |
| POST | `/api/dashboard/:id/ask` | organizer (owner) | AI question → answer or raw-stats fallback |

## Testing

```bash
npm run test:concurrency   # 2-server concurrency proof (spawns its own servers + temp DB)
node scripts/smoke-test.js # e2e API smoke test against a running server on :3000
```

## Deploying to Vercel

The project ships with a serverless entry point (`api/index.js`), a `vercel.json`
routing every request to it, and root-level `package.json` dependencies so Vercel
can resolve the Express app. The whole thing — API **and** the built SPA — runs
as a single Node function.

**Important — SQLite on Vercel is ephemeral.** Vercel's filesystem is read-only
except `/tmp`, so on Vercel the DB lives in `/tmp/events.db` (the code detects
`process.env.VERCEL` and switches automatically). That means: a fresh empty
database on every cold start and redeploy, and no cross-instance coordination.
For demos/tests this is fine (run the app, create events, play). For a real
event you need a persistent external database — the SQLite guarantees in
"Hard requirement #1" apply to the single-file setup run locally or on a
server with a persistent disk.

Steps:

1. **Push the repo to GitHub** (or use the Vercel CLI from this folder).
2. **Import the repo in Vercel** (`vercel.com/new` → Import Project). No
   framework preset needed — the root `vercel.json` + `package.json` drive the
   build. Build command: `npm run build` (already the default). Output: none
   (the server serves `client/dist` itself).
3. **Environment variables** (Project → Settings → Environment Variables):
   - `AI_API_KEY` — required only for the AI insights feature; without it the
     dashboard shows raw stats (graceful fallback).
   - optional: `AI_API_URL`, `AI_MODEL`, `QR_TTL_MINUTES`.
4. **Deploy.** Everything under `/` is routed to the serverless function,
   which serves both `/api/*` and the SPA with history fallback.
5. Log in with a freshly created organizer account (demo accounts are seeded
   only on your local DB — `npm run seed` runs locally).

Local testing of the serverless path (no port binding):

```bash
VERCEL=1 node -e "require('./api/index').listen(3210, () => console.log('ok'))"
```

## Accessing the database

The database is a single SQLite file. **Local:** `server/data/events.db`.
**On Vercel:** there is no file you can download — it exists only inside the
function's `/tmp` during a warm instance (see above).

### Option A — GUI (easiest, recommended)

1. Install **DB Browser for SQLite** (https://sqlitebrowser.org).
2. Stop the local server first (Ctrl+C, or kill the PID in `%TEMP%\ec-server.pid`).
3. File → Open Database → `server\data\events.db`.
4. Browse/query all tables: `users`, `events`, `registrations`, `tickets`, `checkins`.

### Option B — command line (no extra install)

```bash
node -e "const {db}=require('C:/Users/spact.DESKTOP-P95129M/Documents/Default Project/server/src/db'); console.log(db.prepare('SELECT * FROM events').all())"
```

Or a SQL dump (use a new terminal, read-only):

```bash
node -e "const {db}=require('C:/Users/spact.DESKTOP-P95129M/Documents/Default Project/server/src/db'); const rows=db.prepare('SELECT id,name,capacity FROM events').all(); console.table(rows)"
```

### Option C — through the app itself (no tools at all)

- Organizer → event → **Export CSV**: full attendee list with registration and
  check-in timestamps.
- `GET /api/dashboard/:id/export` returns the same data as a file.

### Backing up

Copy `server\data\events.db` (plus `events.db-wal` / `events.db-shm` if present)
to another folder while the server is stopped — that's the whole database.

## Project layout

```
server/src/db.js         # SQLite (WAL), migrations, BEGIN IMMEDIATE transaction helper
server/src/routes/       # auth, events (registration), tickets (rotation), checkins (atomic+sync), dashboard (stats/export/AI)
client/src/pages/        # Home, Login, Signup, EventDetail, Ticket, Organizer, Dashboard, Scan
client/public/sw.js      # offline service worker (scanner)
api/index.js             # Vercel serverless entry (exports the Express app; vercel.json routes everything to it)
vercel.json              # Vercel build + routing config
scripts/                 # concurrency-test.js, smoke-test.js
```