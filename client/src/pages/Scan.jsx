import { useCallback, useEffect, useRef, useState } from 'react';
import { Html5Qrcode } from 'html5-qrcode';
import { api } from '../api';

const QUEUE_KEY = 'ec_scan_queue';
const FLUSH_MS = 3000;

function loadQueue() {
  try { return JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]'); }
  catch { return []; }
}
function saveQueue(q) {
  localStorage.setItem(QUEUE_KEY, JSON.stringify(q));
}

function fmtTime(iso) {
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}
function fmtClock() {
  return new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
}

const STATUS_META = {
  checked_in: { cls: 'success', icon: '✓' },
  already_checked_in: { cls: 'error', icon: '⛔' },
  wrong_event: { cls: 'warn', icon: '✗' },
  invalid: { cls: 'warn', icon: '?' },
  expired: { cls: 'warn', icon: '⏳' },
  pending: { cls: 'pending', icon: '⏳' },
};

export default function Scan() {
  const scannerRef = useRef(null);
  const html5Ref = useRef(null);
  const flushingRef = useRef(false);
  const lastTokenRef = useRef(null);
  const popupTimeoutRef = useRef(null);

  const [online, setOnline] = useState(navigator.onLine);
  const [queue, setQueue] = useState(loadQueue);
  const [manual, setManual] = useState('');
  const [scannerState, setScannerState] = useState('idle'); // idle | starting | running | stopped
  const [cameraError, setCameraError] = useState('');
  const [events, setEvents] = useState(null);
  const [eventId, setEventId] = useState('');
  const [popup, setPopup] = useState('');

  function showPopup(msg) {
    const text = String(msg || 'Scan failed').trim() || 'Scan failed';
    setPopup(text);
    if (popupTimeoutRef.current) clearTimeout(popupTimeoutRef.current);
    popupTimeoutRef.current = setTimeout(() => setPopup(''), 3000);
  }

  const updateQueue = useCallback((fn) => {
    setQueue((prev) => {
      const next = fn(prev);
      saveQueue(next);
      return next;
    });
  }, []);

  useEffect(() => {
    api('/api/events')
      .then((d) => setEvents(d.events))
      .catch(() => setEvents([]));
  }, []);

  const flush = useCallback(async () => {
    if (flushingRef.current) return;
    const pending = loadQueue().filter((s) => s.status === 'pending');
    if (pending.length === 0) return;
    flushingRef.current = true;
    try {
      const d = await api('/api/checkins/sync', {
        method: 'POST',
        body: JSON.stringify({ scans: pending.map((s) => ({ token: s.token, scannedAt: s.scannedAt, eventId: s.eventId })) }),
      });
      const byTokenSuccess = {};
      const failedTokens = new Set();
      const failedMessages = [];
      d.results.forEach((r, i) => {
        const tok = pending[i].token;
        if (r.status === 'checked_in') {
          byTokenSuccess[tok] = { ...r, scannedAt: pending[i].scannedAt };
        } else {
          failedTokens.add(tok);
          failedMessages.push(r.message || r.error || 'Scan failed');
        }
      });
      if (failedMessages.length) {
        // show only first message to avoid spam, but could join
        showPopup(failedMessages[0]);
      }
      updateQueue((prev) => {
        // Remove failed pending scans from logs entirely; only keep successful ones
        const next = prev.filter((s) => !(s.status === 'pending' && failedTokens.has(s.token)));
        return next.map((s) =>
          s.status === 'pending' && byTokenSuccess[s.token]
            ? { ...s, ...byTokenSuccess[s.token], status: byTokenSuccess[s.token].status }
            : s
        );
      });
    } catch (_) {
      // still offline or server down — leave as pending, retry later
    } finally {
      flushingRef.current = false;
    }
  }, [updateQueue]);

  useEffect(() => {
    const onOnline = () => { setOnline(true); flush(); };
    const onOffline = () => setOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    const iv = setInterval(() => {
      if (navigator.onLine) flush();
    }, FLUSH_MS);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      clearInterval(iv);
    };
  }, [flush]);

  // Keep the pending count visible in the queue list as scans arrive.
  useEffect(() => {
    const iv = setInterval(() => setQueue(loadQueue()), 1500);
    return () => clearInterval(iv);
  }, []);

  function handleToken(token) {
    const t = String(token || '').trim();
    if (!t) return;
    if (!eventId) {
      showPopup('Please select an event before scanning.');
      return;
    }
    if (t === lastTokenRef.current) return; // debounce same QR — reduced frequency (3/4 reduction)
    lastTokenRef.current = t;
    setTimeout(() => { lastTokenRef.current = null; }, 6000);

    const record = { token: t, scannedAt: new Date().toISOString(), eventId, status: 'pending' };
    const process = async () => {
      try {
        const r = await api('/api/checkins', { method: 'POST', body: JSON.stringify({ token: t, eventId }) });
        if (r.status === 'checked_in') {
          updateQueue((prev) => [ { ...record, ...r, status: r.status }, ...prev ].slice(0, 200));
        } else {
          // Any non-success is a failure — show popup only, do not add to logs
          showPopup(r.message || 'Scan failed');
        }
      } catch (err) {
        if (!navigator.onLine || err.name === 'TypeError') {
          // Network failure — store locally and sync later.
          updateQueue((prev) => [ { ...record, queued: true }, ...prev ].slice(0, 200));
        } else if (err.data) {
          // Server returned failure status (invalid / expired / wrong_event / already_checked_in)
          showPopup(err.data.message || err.data.error || err.message || 'Scan failed');
        } else {
          showPopup(err.message || 'QR code not recognized');
        }
      }
    };
    process();
  }

  async function toggleScanner() {
    if (html5Ref.current) {
      try { await html5Ref.current.stop(); html5Ref.current.clear(); } catch (_) {}
      html5Ref.current = null;
      setScannerState('idle');
      return;
    }
    setCameraError('');
    setScannerState('starting');
    const h = new Html5Qrcode('qr-reader');
    html5Ref.current = h;
    try {
      await h.start(
        { facingMode: 'environment' },
        { fps: 2.5, qrbox: (w, hh) => ({ width: Math.min(w, 260), height: Math.min(hh, 260) }) },
        (text) => handleToken(text),
        () => {}
      );
      setScannerState('running');
    } catch (err) {
      setCameraError(`Could not start camera: ${err?.message || 'permission denied or no camera'}`);
      html5Ref.current = null;
      setScannerState('idle');
    }
  }

  useEffect(() => () => {
    if (html5Ref.current) { html5Ref.current.stop().catch(() => {}); }
    if (popupTimeoutRef.current) clearTimeout(popupTimeoutRef.current);
  }, []);

  const pending = queue.filter((s) => s.status === 'pending');
  const history = queue.filter((s) => s.status !== 'pending');

  return (
    <div className="scanner-wrap">
      <div className="row between" style={{ marginBottom: 14 }}>
        <h1 style={{ margin: 0 }}>Scanner</h1>
        <span className={`offline-flag ${online ? 'online' : 'offline'}`}>
          {online ? '● Online' : '● Offline — scans queued locally'}
        </span>
      </div>

      <div className="card" style={{ marginBottom: 14 }}>
        <h3>Event</h3>
        <select value={eventId} onChange={(e) => setEventId(e.target.value)}>
          <option value="">— choose the event you're scanning for —</option>
          {events?.map((e) => (
            <option key={e.id} value={e.id}>
              {e.name} · {new Date(e.date + 'T00:00:00').toLocaleDateString()}
            </option>
          ))}
        </select>
        <p className="muted small" style={{ margin: '6px 0 0' }}>
          {eventId
            ? 'Only tickets registered for this event will be approved — tickets for other events are rejected.'
            : 'Select an event first. Scans are only approved for attendees registered to the chosen event.'}
        </p>
      </div>

      <div className="card" style={{ marginBottom: 14 }}>
        <div className="row between" style={{ marginBottom: 10 }}>
          <h3>Camera</h3>
          <button onClick={toggleScanner} disabled={!eventId}>
            {scannerState === 'idle' || scannerState === 'stopped' ? '▶ Start camera' : '■ Stop camera'}
          </button>
        </div>
        <div id="qr-reader" />
        {scannerState === 'starting' && <div className="muted small" style={{ marginTop: 8 }}>Starting camera…</div>}
        {cameraError && <div className="error-box" style={{ marginTop: 10 }}>{cameraError}</div>}
        {scannerState === 'idle' && !cameraError && (
          <p className="muted small">Point the camera at an attendee's QR ticket. Works offline too — scans queue up and sync automatically.</p>
        )}
      </div>

      <div className="card" style={{ marginBottom: 14 }}>
        <h3>Manual entry (fallback)</h3>
        <form
          className="row"
          onSubmit={(e) => { e.preventDefault(); handleToken(manual); setManual(''); }}
        >
          <input
            className="mono"
            style={{ flex: 1 }}
            placeholder="Paste QR token…"
            value={manual}
            onChange={(e) => setManual(e.target.value)}
          />
          <button className="primary" disabled={!manual.trim() || !eventId}>Check in</button>
        </form>
        {!eventId && <p className="muted small" style={{ marginTop: 8 }}>Pick an event above before checking anyone in.</p>}
      </div>

      {pending.length > 0 && (
        <div className="card" style={{ marginBottom: 14, borderColor: 'rgba(91,140,255,0.5)' }}>
          <h3>Offline queue — {pending.length} awaiting sync {online ? '' : '(offline)'}</h3>
          {online && <button className="success" onClick={flush}>Sync now</button>}
        </div>
      )}

      <div className="card">
        <h3>Scan results</h3>
        {history.length === 0 && pending.length === 0 && <div className="empty">No scans yet.</div>}
        {pending.map((s, i) => (
          <div key={i} className="scan-result pending">
            <span>⏳</span>
            <span className="mono">{s.token.slice(0, 16)}…</span>
            <span>queued {fmtClock(s.scannedAt)} — will sync when online</span>
          </div>
        ))}
        {history.slice(0, 30).map((s, i) => {
          const m = STATUS_META[s.status] || STATUS_META.invalid;
          return (
            <div key={i} className={`scan-result ${m.cls}`}>
              <span>{m.icon}</span>
              <span>
                {s.status === 'checked_in' && (
                  <>{s.attendeeName ? <strong>{s.attendeeName}</strong> : 'Attendee'} — Checked in at {fmtTime(s.checkedInAt)}</>
                )}
                {s.status === 'already_checked_in' && (
                  <>{s.attendeeName ? <strong>{s.attendeeName}</strong> : 'Attendee'} — Already checked in at {fmtTime(s.checkedInAt)}</>
                )}
                {s.status === 'expired' && <>QR expired — ask attendee to refresh their ticket</>}
                {s.status === 'wrong_event' && <>{s.message || 'Ticket is for a different event'}</>}
                {s.status === 'invalid' && <>{s.message || 'QR code not recognized'}</>}
              </span>
              <span className="time">{fmtClock(s.scannedAt)}{s.queued ? ' (synced later)' : ''}</span>
            </div>
          );
        })}
      </div>
      {popup && (
        <div className="modal-overlay" onClick={() => setPopup('')} style={{ zIndex: 300 }}>
          <div className="modal" onClick={(e) => e.stopPropagation()} style={{ borderColor: 'var(--amber)', maxWidth: 380 }}>
            <h3 style={{ margin: '0 0 10px', color: 'var(--amber)' }}>Scan failed</h3>
            <p style={{ margin: 0, lineHeight: 1.6 }}>{popup}</p>
            <div style={{ marginTop: 16, display: 'flex', justifyContent: 'flex-end' }}>
              <button className="primary" onClick={() => setPopup('')}>OK</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}