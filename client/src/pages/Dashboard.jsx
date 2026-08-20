import { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { api } from '../api';

const POLL_MS = 2000;

const PRESETS = [
  'How many people have checked in so far?',
  'Who has checked in so far?',
  'How many people are registered?',
  'How many spots are left?',
  'What is the no-show rate?',
  'When did check-ins peak?',
];

function fmtTime(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
}

export default function Dashboard({ user }) {
  const { id } = useParams();
  const [stats, setStats] = useState(null);
  const [error, setError] = useState('');
  const [question, setQuestion] = useState('');
  const [ai, setAi] = useState(null); // { answer, reason, stats } | null
  const [aiLoading, setAiLoading] = useState(false);
  const [regBusy, setRegBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      api(`/api/dashboard/${id}/stats`)
        .then((d) => !cancelled && setStats(d))
        .catch((e) => !cancelled && setError(e.message));
    };
    load();
    const iv = setInterval(load, POLL_MS);
    return () => { cancelled = true; clearInterval(iv); };
  }, [id]);

  function exportCsv() {
    api(`/api/dashboard/${id}/export`).then((csv) => {
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `event-${id}-checkins.csv`;
      a.click();
      URL.revokeObjectURL(url);
    }).catch((e) => setError(e.message));
  }

  async function toggleRegistrations() {
    setRegBusy(true);
    setError('');
    try {
      const d = await api(`/api/events/${id}/registration-status`, {
        method: 'PATCH',
        body: JSON.stringify({ open: !stats.event.registrations_open }),
      });
      setStats((s) => ({ ...s, event: d.event }));
    } catch (err) {
      setError(err.message);
    } finally {
      setRegBusy(false);
    }
  }

  async function ask(q) {
    const question = String(q ?? '').trim();
    if (!question) return;
    setAiLoading(true);
    setAi(null);
    try {
      const d = await api(`/api/dashboard/${id}/ask`, { method: 'POST', body: JSON.stringify({ question }) });
      setAi(d);
    } catch (err) {
      setAi({ answer: null, reason: 'error', stats: null, err: err.message });
    } finally {
      setAiLoading(false);
    }
  }

  if (error && !stats) return <div className="error-box">{error}</div>;
  if (!stats) return <div className="center-page"><div className="spinner" /></div>;

  const { event, registeredCount, checkedInCount, noShowPct, spotsLeft, peak, recentCheckins } = stats;

  return (
    <div>
      <div className="row between" style={{ marginBottom: 4 }}>
        <div>
          <Link to="/organizer" className="muted small">← Organizer</Link>
          <h1 style={{ marginTop: 4 }}>{event.name}</h1>
          <p className="muted small" style={{ margin: 0 }}>
            {new Date(event.date + 'T00:00:00').toLocaleDateString()} · capacity {event.capacity} · live
            {' '}
            {event.registrations_open === 0
              ? <span className="badge red" style={{ marginLeft: 8 }}>Registrations closed</span>
              : <span className="badge green" style={{ marginLeft: 8 }}>Open</span>}
          </p>
        </div>
        <div className="row" style={{ gap: 8, alignItems: 'center' }}>
          {event.registrations_open === 0
            ? <button className="btn" disabled={regBusy} onClick={toggleRegistrations}>{regBusy ? 'Working…' : 'Reopen registrations'}</button>
            : <button className="btn" disabled={regBusy} onClick={toggleRegistrations}>{regBusy ? 'Working…' : 'Close registrations'}</button>}
          <button onClick={exportCsv}>⬇ Export CSV</button>
        </div>
      </div>
      {error && <div className="error-box" style={{ margin: '10px 0' }}>{error}</div>}

      <div className="grid grid-stats">
        <div className="stat-card"><div className="label">Checked in</div><div className="value" style={{ color: 'var(--green)' }}>{checkedInCount}</div></div>
        <div className="stat-card"><div className="label">Registered</div><div className="value">{registeredCount}</div></div>
        <div className="stat-card"><div className="label">No-show rate</div><div className="value">{noShowPct}%</div></div>
        <div className="stat-card"><div className="label">Spots left</div><div className="value" style={{ color: spotsLeft > 0 ? 'var(--accent)' : 'var(--red)' }}>{spotsLeft}</div></div>
        <div className="stat-card">
          <div className="label">Check-in peak</div>
          <div className="value" style={{ fontSize: 18 }}>
            {peak ? <>{fmtTime(peak.hour)} <span className="muted small">({peak.count})</span></> : '—'}
          </div>
        </div>
      </div>

      <div className="grid grid-2">
        <div className="card">
          <h3>Recent check-ins <span className="badge blue" style={{ marginLeft: 8 }}>auto-refresh {POLL_MS / 1000}s</span></h3>
          {recentCheckins.length === 0 && <div className="empty">Nobody has checked in yet. Scan a ticket!</div>}
          <table>
            <thead><tr><th>#</th><th>Name</th><th>Checked in at</th></tr></thead>
            <tbody>
              {recentCheckins.map((c, i) => (
                <tr key={i}>
                  <td className="muted">{recentCheckins.length - i}</td>
                  <td><span className="avatar-dot dot-green" />{c.name}</td>
                  <td>{fmtTime(c.checked_in_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="card">
          <h3>AI event insights</h3>
          <div className="row" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
            {PRESETS.map((p) => (
              <button key={p} className="btn" onClick={() => { setQuestion(p); ask(p); }} disabled={aiLoading}>
                {p}
              </button>
            ))}
          </div>
          <form
            className="form-stack"
            onSubmit={(e) => { e.preventDefault(); ask(question); }}
          >
            <div>
              <label>Or ask your own question</label>
              <textarea
                rows={2}
                placeholder='e.g. "How many people have checked in so far?" or "What time did check-ins peak?"'
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
              />
            </div>
            <button className="primary" disabled={aiLoading || !question.trim()}>
              {aiLoading ? <><span className="spinner spin-inline" /> Asking…</> : 'Ask'}
            </button>
          </form>

          {aiLoading && <div className="muted small" style={{ marginTop: 12 }}>Consulting the AI with the live data snapshot…</div>}

          {!aiLoading && ai?.answer && (
            <div style={{ marginTop: 14 }}>
              <div className="ai-answer">{ai.answer}</div>
              <p className="muted small" style={{ marginTop: 8 }}>
                {ai.source === 'fixed'
                  ? 'Answered directly from the live data — works even offline or if the AI is unavailable.'
                  : 'Answer generated server-side from the live DB snapshot below.'}
              </p>
            </div>
          )}

          {!aiLoading && ai && !ai.answer && (
            <div style={{ marginTop: 14 }}>
              <div className="error-box">
                AI unavailable{ai.err ? ` (${ai.err})` : ''} — showing the raw stats instead. The preset questions above always work.
              </div>
              <div className="grid grid-stats" style={{ marginTop: 12, gridTemplateColumns: 'repeat(auto-fit,minmax(130px,1fr))' }}>
                <div className="stat-card"><div className="label">Checked in</div><div className="value" style={{ fontSize: 22 }}>{checkedInCount}</div></div>
                <div className="stat-card"><div className="label">Registered</div><div className="value" style={{ fontSize: 22 }}>{registeredCount}</div></div>
                <div className="stat-card"><div className="label">No-shows</div><div className="value" style={{ fontSize: 22 }}>{noShowPct}%</div></div>
                <div className="stat-card"><div className="label">Spots left</div><div className="value" style={{ fontSize: 22 }}>{spotsLeft}</div></div>
                <div className="stat-card"><div className="label">Peak hour</div><div className="value" style={{ fontSize: 18 }}>{peak ? fmtTime(peak.hour) : '—'}</div></div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}