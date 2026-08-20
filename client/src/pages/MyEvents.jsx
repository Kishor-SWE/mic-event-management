import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';

function fmtDate(iso) {
  return new Date(iso + (iso.length === 10 ? 'T00:00:00' : '')).toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

function fmtTime(iso) {
  return iso ? new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : '';
}

export default function MyEvents() {
  const [regs, setRegs] = useState(null);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState(null);
  const [pendingDereg, setPendingDereg] = useState(null);

  useEffect(() => {
    api('/api/events/my-registrations')
      .then((d) => setRegs(d.registrations))
      .catch((e) => setError(e.message));
  }, []);

  useEffect(() => {
    if (!pendingDereg) return;
    const onKey = (e) => { if (e.key === 'Escape') setPendingDereg(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pendingDereg]);

  async function deregister(r) {
    setBusyId(r.registration_id);
    setError('');
    try {
      await api(`/api/events/${r.event_id}/registration`, { method: 'DELETE' });
      setRegs((prev) => prev.filter((x) => x.registration_id !== r.registration_id));
      setPendingDereg(null);
    } catch (e) {
      setError(e.message);
      setPendingDereg(null);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div>
      <h1>My events</h1>
      <p className="muted small" style={{ marginBottom: 20 }}>
        Every event you've registered for. Generate your QR ticket at any time — it rotates automatically to stay valid. You can deregister before check-in to release your spot.
      </p>

      {error && <div className="error-box">{error}</div>}

      {!regs && <div className="center-page"><div className="spinner" /></div>}

      <div className="grid">
        {regs?.map((r) => (
          <div key={r.registration_id} className="card">
            <div className="row between" style={{ alignItems: 'flex-start' }}>
              <div>
                <div className="row" style={{ gap: 10 }}>
                  <h2 style={{ margin: 0 }}>{r.event_name}</h2>
                  {r.checked_in_at ? (
                    <span className="badge green">Checked in at {fmtTime(r.checked_in_at)}</span>
                  ) : (
                    <span className="badge amber">Not checked in yet</span>
                  )}
                </div>
                <p className="muted small" style={{ margin: '6px 0 0' }}>{fmtDate(r.event_date)}</p>
                <div className="row" style={{ gap: 10, marginTop: 10 }}>
                  <span className="badge blue">{r.name}</span>
                  <span className="badge blue">{r.reg_no}</span>
                </div>
              </div>
              <div className="form-stack" style={{ maxWidth: 200 }}>
                <Link className="btn primary block" to={`/events/${r.event_id}/ticket`}>Generate QR ticket</Link>
                <Link className="btn block" to={`/events/${r.event_id}`}>View event</Link>
                {r.checked_in_at ? (
                  <span className="muted small" style={{ textAlign: 'center' }}>Checked in — spot locked</span>
                ) : (
                  <button className="danger block" disabled={busyId !== null} onClick={() => setPendingDereg(r)}>
                    Deregister
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}
        {regs?.length === 0 && (
          <div className="empty">
            You haven't registered for any events yet.{' '}
            <Link to="/" style={{ color: 'var(--accent)' }}>Browse upcoming events →</Link>
          </div>
        )}
      </div>

      {pendingDereg && (
        <div className="modal-overlay" onClick={() => setPendingDereg(null)}>
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="dereg-title" onClick={(e) => e.stopPropagation()}>
            <h3 id="dereg-title">Deregister</h3>
            <p>Are you sure you want to deregister from <strong>{pendingDereg.event_name}</strong>?</p>
            <p className="muted small">Your spot will be released for someone else. This cannot be undone.</p>
            <div className="row" style={{ justifyContent: 'flex-end', marginTop: 18 }}>
              <button className="ghost" onClick={() => setPendingDereg(null)}>Deny</button>
              <button className="danger" disabled={busyId !== null} onClick={() => deregister(pendingDereg)}>
                {busyId === pendingDereg.registration_id ? 'Releasing…' : 'Confirm'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}