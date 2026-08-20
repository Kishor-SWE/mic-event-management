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

export default function Home({ user }) {
  const [events, setEvents] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api('/api/events')
      .then((d) => setEvents(d.events))
      .catch((e) => setError(e.message));
  }, []);

  return (
    <div>
      <div className="hero">
        <img src="/mic_logo_pixel.svg" alt="MIC logo" className="hero-logo" />
        <h1 className="hero-title">MIC Event Management</h1>
        <p className="hero-sub">REGISTER ▶ GET YOUR QR ▶ CHECK IN AT THE DOOR</p>
      </div>
      <div className="between row" style={{ marginBottom: 20 }}>
        <div>
          <h1>Upcoming events</h1>
          <p className="muted small">Register, get your QR ticket, and check in at the door.</p>
        </div>
        {!user && (
          <div className="row">
            <Link className="btn" to="/login">Log in</Link>
            <Link className="btn primary" to="/signup">Create account</Link>
          </div>
        )}
      </div>

      {error && <div className="error-box">{error}</div>}

      {!events && <div className="center-page"><div className="spinner" /></div>}

      <div className="grid">
        {events?.map((e) => {
          const pct = e.capacity ? Math.round((e.registered / e.capacity) * 100) : 0;
          const full = e.registered >= e.capacity;
          const closed = e.registrations_open === 0;
          const isOwner = user?.role === 'organizer' && e.organizer_id === user.id;
          return (
            <Link
              key={e.id}
              to={isOwner ? `/organizer/events/${e.id}` : `/events/${e.id}`}
              className="card event-card"
              style={{ textDecoration: 'none' }}
            >
              <div>
                <div className="row" style={{ gap: 10 }}>
                  <h2 style={{ margin: 0, color: 'var(--text)' }}>{e.name}</h2>
                  {isOwner ? <span className="badge blue">Your event · Dashboard</span> : closed ? <span className="badge red">Registrations closed</span> : full ? <span className="badge red">Full</span> : <span className="badge green">Open</span>}
                </div>
                <p className="muted small" style={{ margin: '6px 0 0' }}>{fmtDate(e.date)}</p>
                {isOwner && <p className="small" style={{ margin: '4px 0 0', color: 'var(--accent)' }}>Click to open the live dashboard →</p>}
              </div>
              <div style={{ minWidth: 170, flex: '0 0 auto' }}>
                <div className="row between">
                  <span className="small muted">{e.registered} / {e.capacity} registered</span>
                  <span className="small">{e.checkedIn} in</span>
                </div>
                <div className={`capacity-bar ${full ? 'full' : ''}`}><div style={{ width: `${Math.min(pct, 100)}%` }} /></div>
              </div>
            </Link>
          );
        })}
        {events?.length === 0 && <div className="empty">No events yet. Organizers can create one from the Organizer tab.</div>}
      </div>
    </div>
  );
}