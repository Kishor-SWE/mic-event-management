import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';

export default function Organizer({ user }) {
  const [events, setEvents] = useState(null);
  const [form, setForm] = useState({ name: '', description: '', date: '', capacity: 50 });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  function load() {
    api('/api/events').then((d) => setEvents(d.events)).catch((e) => setError(e.message));
  }

  useEffect(load, []);

  async function create(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('/api/events', { method: 'POST', body: JSON.stringify(form) });
      setForm({ name: '', description: '', date: '', capacity: 50 });
      load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function toggleRegistrations(e, open) {
    setError('');
    try {
      await api(`/api/events/${e.id}/registration-status`, { method: 'PATCH', body: JSON.stringify({ open }) });
      load();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div>
      <h1>Organizer</h1>
      <p className="muted small" style={{ marginBottom: 20 }}>
        Create events, scan tickets, and monitor check-ins live. {error && <span className="error-box" style={{ display: 'inline-block', marginLeft: 10 }}>{error}</span>}
      </p>

      <div className="grid-2">
        <div className="card">
          <h3>Create an event</h3>
          <form className="form-stack" onSubmit={create}>
            <div>
              <label>Event name</label>
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
            </div>
            <div>
              <label>Description</label>
              <textarea rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            </div>
            <div className="row">
              <div style={{ flex: 1 }}>
                <label>Date</label>
                <input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} required />
              </div>
              <div style={{ flex: 1 }}>
                <label>Capacity</label>
                <input type="number" min={1} value={form.capacity} onChange={(e) => setForm({ ...form, capacity: Number(e.target.value) })} required />
              </div>
            </div>
            <button className="primary block" disabled={busy}>{busy ? <><span className="spinner spin-inline" /> Creating…</> : 'Create event'}</button>
          </form>
        </div>

        <div className="card">
          <h3>All events</h3>
          <p className="muted small" style={{ marginTop: 4 }}>Every event is visible to every organizer. You can only manage the ones you created.</p>
          {!events && <div className="center-page"><div className="spinner" /></div>}
          <div className="grid" style={{ gap: 10 }}>
            {events?.map((e) => {
              const mine = e.organizer_id === user.id;
              return (
                <div key={e.id} className="row between" style={{ background: 'var(--bg-soft)', padding: '12px 14px', borderRadius: 10 }}>
                  <div>
                    <strong>{e.name}</strong>
                    <div className="muted small">{new Date(e.date + 'T00:00:00').toLocaleDateString()} · by {e.organizer_name}</div>
                    <div className="small">{e.registered} registered · {e.checkedIn} checked in</div>
                    <div style={{ marginTop: 6 }}>
                      {mine && <span className="badge blue">Your event</span>}
                      {e.registrations_open === 0
                        ? <span className="badge red">Registrations closed</span>
                        : <span className="badge green">Open</span>}
                    </div>
                  </div>
                  <div className="row" style={{ gap: 8, flexDirection: 'column', alignItems: 'stretch' }}>
                    {mine ? (
                      <>
                        <Link className="btn primary" to={`/organizer/events/${e.id}`}>Dashboard →</Link>
                        {e.registrations_open === 0
                          ? <button className="btn" onClick={() => toggleRegistrations(e, true)}>Reopen registrations</button>
                          : <button className="btn" onClick={() => toggleRegistrations(e, false)}>Close registrations</button>}
                      </>
                    ) : (
                      <Link className="btn" to={`/events/${e.id}`}>View event</Link>
                    )}
                  </div>
                </div>
              );
            })}
            {events?.length === 0 && <div className="empty">No events yet. Create one above.</div>}
          </div>
        </div>
      </div>
    </div>
  );
}