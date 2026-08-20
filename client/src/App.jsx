import React, { useEffect } from 'react';
import { BrowserRouter, Routes, Route, Link, NavLink, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { api, getToken, setToken, setUnauthorizedHandler, useUser } from './api';

import Home from './pages/Home';
import Login from './pages/Login';
import Signup from './pages/Signup';
import EventDetail from './pages/EventDetail';
import Ticket from './pages/Ticket';
import MyEvents from './pages/MyEvents';
import Organizer from './pages/Organizer';
import Dashboard from './pages/Dashboard';
import Scan from './pages/Scan';
import Admin from './pages/Admin';

import './styles.css';

const isOrg = (u) => !!u && (u.role === 'organizer' || u.is_admin);

function Nav({ user, setUser }) {
  const navigate = useNavigate();
  const location = useLocation();
  const isScan = location.pathname === '/scan';
  return (
    <header className="nav">
      <Link to="/" className="brand">
        <img src="/mic_logo_pixel.svg" alt="MIC logo" className="brand-logo" />
        MIC Event Management
      </Link>
      <nav className="nav-links">
        {!user && <NavLink to="/login">Log in</NavLink>}
        {!user && <NavLink to="/signup">Sign up</NavLink>}
        {user?.role === 'attendee' && <NavLink to="/my-events">My events</NavLink>}
        {isOrg(user) && <NavLink to="/organizer">Organizer</NavLink>}
        {isOrg(user) && <NavLink to="/scan" className={isScan ? 'scan-link active' : 'scan-link'}>Scanner</NavLink>}
        {user?.is_admin && <NavLink to="/admin">Admin</NavLink>}
        {user && (
          <button
            className="ghost"
            onClick={() => {
              setToken(null);
              setUser(null);
              navigate('/');
            }}
          >
            {user.name} · Log out
          </button>
        )}
      </nav>
    </header>
  );
}

function AppRoutes({ user, setUser }) {
  return (
    <Routes>
      <Route path="/" element={<Home user={user} />} />
      <Route path="/login" element={user ? <Navigate to="/" /> : <Login setUser={setUser} />} />
      <Route path="/signup" element={user ? <Navigate to="/" /> : <Signup setUser={setUser} />} />
      <Route path="/events/:id" element={<EventDetail user={user} />} />
      <Route path="/events/:id/ticket" element={<Ticket user={user} />} />
      <Route path="/my-events" element={user?.role === 'attendee' ? <MyEvents /> : <Navigate to="/login" />} />
      <Route path="/organizer" element={isOrg(user) ? <Organizer user={user} /> : <Navigate to="/login" />} />
      <Route path="/organizer/events/:id" element={isOrg(user) ? <Dashboard user={user} /> : <Navigate to="/login" />} />
      <Route path="/scan" element={isOrg(user) ? <Scan user={user} /> : <Navigate to="/login" />} />
      <Route path="/admin" element={user?.is_admin ? <Admin /> : <Navigate to="/" />} />
      <Route path="*" element={<Navigate to="/" />} />
    </Routes>
  );
}

export default function App() {
  const { user, setUser, loading } = useUser();
  const navigate = useNavigate();

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setToken(null);
      setUser(null);
      navigate('/login');
    });
  }, [navigate, setUser]);

  if (loading) return <div className="center-page"><div className="spinner" /></div>;

  return (
    <div className="app">
      <div className="sky-cloud c1" style={{ backgroundImage: "url('/cloud_pixel.svg')" }} />
      <div className="sky-cloud c2" style={{ backgroundImage: "url('/cloud_pixel.svg')" }} />
      <div className="sky-cloud c3" style={{ backgroundImage: "url('/cloud_pixel.svg')" }} />
      <div className="sky-skyline" />
      <div className="sky-bushes" />
      <Nav user={user} setUser={setUser} />
      <main className="main">
        <AppRoutes user={user} setUser={setUser} />
      </main>
      <div className="ticker" aria-hidden>
        <div className="ticker-inner">
          {[0, 1].map((copy) => (
            <span key={copy}>
              {Array.from({ length: 6 }).map((_, i) => (
                <span key={i}>MICROSOFT INNOVATIONS CLUB · TENURE 2026-2027 <span className="star">★</span></span>
              ))}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}