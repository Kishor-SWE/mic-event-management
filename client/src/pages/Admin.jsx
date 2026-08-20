import { useEffect, useState } from 'react';
import { api } from '../api';

export default function Admin() {
  const [regNos, setRegNos] = useState(null);
  const [events, setEvents] = useState(null);
  const [input, setInput] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  function load() {
    api('/api/admin/organizer-regs')
      .then((d) => setRegNos(d.regNos))
      .catch((e) => setError(e.message));
    api('/api/admin/events')
      .then((d) => setEvents(d.events))
      .catch((e) => setError(e.message));
  }

  useEffect(load, []);

  async function add(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api('/api/admin/organizer-regs', { method: 'POST', body: JSON.stringify({ regNo: input }) });
      setInput('');
      load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(regNo) {
    setError('');
    try {
      await api(`/api/admin/organizer-regs/${regNo}`, { method: 'DELETE' });
      load();
    } catch (err) {
      setError(err.message);
    }
  }

  async function setHidden(ev, hidden) {
    setError('');
    try {
      await api(`/api/admin/events/${ev.id}/hidden`, { method: 'PATCH', body: JSON.stringify({ hidden }) });
      load();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div style={{ maxWidth: 900 }}>
      <h1>Admin</h1>
      <p className="muted small" style={{ marginBottom: 20 }}>
        Only register numbers on this list can create <strong>organizer</strong> accounts. Adding a number approves that student; removing it blocks future organizer sign-ups (existing accounts are unaffected).
        {error && <span className="error-box" style={{ display: 'inline-block', marginLeft: 10 }}>{error}</span>}
      </p>

      <div className="grid-2" style={{ alignItems: 'start' }}>
        <div className="card">
          <h3>Add an approved register number</h3>
          <form className="form-stack" onSubmit={add}>
            <div>
              <label>Register number</label>
              <input
                value={input}
                onChange={(e) => setInput(e.target.value.toUpperCase())}
                placeholder="e.g. 25MIS1189"
                pattern="\d{2}[A-Z]{3}\d{4}"
                title="Format: 2 digits + 3 letters + 4 digits, e.g. 25MIS1189"
                required
              />
            </div>
            <button className="primary block" disabled={busy}>{busy ? <><span className="spinner spin-inline" /> Adding…</> : 'Add to list'}</button>
          </form>
        </div>

        <div className="card">
          <h3>Events</h3>
          <p className="muted small" style={{ marginTop: 4 }}>
            Hiding an event removes it from display everywhere — attendee home page, organizer pages, and event details (existing registrations are kept in the database). Only you can restore it.
          </p>
          {!events && <div className="center-page"><div className="spinner" /></div>}
          {events?.length === 0 && <div className="empty">No events yet.</div>}
          {events?.map((e) => (
            <div key={e.id} className="row between" style={{ background: 'var(--bg-soft)', padding: '10px 12px', borderRadius: 10, marginBottom: 8 }}>
              <div>
                <strong>{e.name}</strong>
                <div className="muted small">{new Date(e.date + 'T00:00:00').toLocaleDateString()} · by {e.organizer_name} · {e.registered} registered</div>
                <div style={{ marginTop: 4 }}>
                  {e.hidden ? <span className="badge red">Hidden from everyone</span> : null}
                  {e.registrations_open === 0
                    ? <span className="badge red">Registrations closed</span>
                    : <span className="badge green">Open</span>}
                </div>
              </div>
              {e.hidden
                ? <button className="btn" onClick={() => setHidden(e, false)}>Show again</button>
                : <button className="danger" onClick={() => setHidden(e, true)}>Remove from display</button>}
            </div>
          ))}
        </div>
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <h3>Approved organizer register numbers</h3>
        {!regNos && <div className="center-page"><div className="spinner" /></div>}
        {regNos?.length === 0 && <div className="empty">No register numbers approved yet.</div>}
        {regNos?.map((r) => (
          <div key={r.reg_no} className="row between" style={{ background: 'var(--bg-soft)', padding: '10px 12px', borderRadius: 10, marginBottom: 8 }}>
            <div>
              <strong>{r.reg_no}</strong>
              <div className="muted small">Added {new Date(r.created_at + (r.created_at.length === 10 ? 'T00:00:00' : '') + 'Z').toLocaleDateString()}</div>
            </div>
            <button className="danger" onClick={() => remove(r.reg_no)}>Remove</button>
          </div>
        ))}
      </div>
    </div>
  );
}