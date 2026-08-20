import { useEffect, useState } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import { api } from '../api';

function fmtDate(iso) {
  return new Date(iso + (iso.length === 10 ? 'T00:00:00' : '')).toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
}

export default function EventDetail({ user }) {
  const { id } = useParams();
  const navigate = useNavigate();
  const [event, setEvent] = useState(null);
  const [myRegistration, setMyRegistration] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ name: '', regNo: '' });

  useEffect(() => {
    if (user) setForm((f) => ({ ...f, name: f.name || user.name, regNo: f.regNo || user.reg_no || '' }));
  }, [user]);

  function load() {
    api(`/api/events/${id}`)
      .then((d) => {
        setEvent(d.event);
        setMyRegistration(d.myRegistration);
      })
      .catch((e) => setError(e.message));
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  async function register(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api(`/api/events/${id}/register`, { method: 'POST', body: JSON.stringify({ name: form.name, regNo: form.regNo }) });
      navigate(`/events/${id}/ticket`);
    } catch (err) {
      setError(err.message);
      if (err.status !== 409) load();
    } finally {
      setBusy(false);
    }
  }

  if (error && !event) return <div className="error-box">{error}</div>;
  if (!event) return <div className="center-page"><div className="spinner" /></div>;

  const pct = event.capacity ? Math.round((event.registered / event.capacity) * 100) : 0;
  const full = event.registered >= event.capacity;
  const closed = event.registrations_open === 0;

  return (
    <div className="grid-2" style={{ gridTemplateColumns: '1fr 360px' }}>
      <div className="card">
        <div className="row" style={{ gap: 10, marginBottom: 10 }}>
          <h1 style={{ margin: 0 }}>{event.name}</h1>
          {closed ? <span className="badge red">Registrations closed</span> : full ? <span className="badge red">Event full</span> : <span className="badge green">Open</span>}
        </div>
        <p className="muted">{fmtDate(event.date)}</p>
        {event.description && <p>{event.description}</p>}
        <div style={{ marginTop: 20 }}>
          <div className="row between">
            <span className="muted small">{event.registered} of {event.capacity} spots taken</span>
            <span className="small">{Math.max(0, event.capacity - event.registered)} left</span>
          </div>
          <div className={`capacity-bar ${full ? 'full' : ''}`}><div style={{ width: `${Math.min(pct, 100)}%` }} /></div>
        </div>
      </div>

      <div className="card">
        {user?.role === 'organizer' && event.organizer_id === user.id ? (
          <div className="form-stack">
            <h3>Organizer view</h3>
            <p className="muted small">This is your event. Open the live dashboard to monitor check-ins, export the list, or ask the AI.</p>
            <Link className="btn primary block" to={`/organizer/events/${event.id}`}>Open live dashboard →</Link>
          </div>
        ) : (
          <>
        <h3>Your registration</h3>
        {!user && (
          <div className="form-stack">
            <p className="muted small">Create an account or log in to register for this event.</p>
            <Link className="btn primary block" to={`/login?next=/events/${id}`}>Log in to register</Link>
            <Link className="btn block" to={`/signup?next=/events/${id}`}>Sign up</Link>
          </div>
        )}
        {user && user.role !== 'attendee' && (
          <p className="muted small">Organizers can't register for events — switch to an attendee account to register.</p>
        )}
        {user?.role === 'attendee' && myRegistration && (
          <div className="form-stack">
            <span className="badge green">You're registered</span>
            <Link className="btn primary block" to={`/events/${id}/ticket`}>Show my QR ticket</Link>
          </div>
        )}
        {user?.role === 'attendee' && !myRegistration && closed && (
          <div className="form-stack">
            <span className="badge red">Registrations closed</span>
            <p className="muted small">The organizer has closed registrations for this event, so no new sign-ups are being accepted.</p>
          </div>
        )}
        {user?.role === 'attendee' && !myRegistration && !closed && (
          <form className="form-stack" onSubmit={register}>
            {error && <div className="error-box">{error}</div>}
            <p className="muted small">
              Registering as <strong>{user.email}</strong>. Each registration gets its own unique QR ticket.
            </p>
            <div>
              <label>Full name</label>
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Priya Sharma" required />
            </div>
            <div>
              <label>Register number</label>
              <input
                value={form.regNo}
                onChange={(e) => setForm({ ...form, regNo: e.target.value.toUpperCase() })}
                placeholder="e.g. 25MIS1189"
                pattern="\d{2}[A-Z]{3}\d{4}"
                title="Format: 2 digits + 3 letters + 4 digits, e.g. 25MIS1189"
                readOnly={!!user.reg_no}
                required
              />
              <p className="muted small" style={{ margin: '6px 0 0' }}>
                {user.reg_no ? `Using the register number from your account: ${user.reg_no}.` : 'Format: 2 digits + 3 letters + 4 digits, e.g. 25MIS1189'}
              </p>
            </div>
            <button className="primary block" disabled={busy || full}>
              {busy ? <><span className="spinner spin-inline" /> Registering…</> : full ? 'Event full' : 'Register now'}
            </button>
          </form>
        )}
          </>
        )}
      </div>
    </div>
  );
}