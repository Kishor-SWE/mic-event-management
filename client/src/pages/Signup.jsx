import { useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { api, setToken } from '../api';

export default function Signup({ setUser }) {
  const [form, setForm] = useState({ name: '', email: '', password: '', role: 'attendee', regNo: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();

  function set(k, v) {
    setForm((f) => ({ ...f, [k]: v }));
  }

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const d = await api('/api/auth/signup', { method: 'POST', body: JSON.stringify(form) });
      setToken(d.token);
      setUser(d.user);
      navigate(d.user.role === 'organizer' ? '/organizer' : '/');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ maxWidth: 380, margin: '40px auto' }}>
      <h1>Create account</h1>
      <form className="form-stack" onSubmit={submit}>
        <div>
          <label>Full name</label>
          <input value={form.name} onChange={(e) => set('name', e.target.value)} required />
        </div>
        <div>
          <label>Email</label>
          <input type="email" value={form.email} onChange={(e) => set('email', e.target.value)} required />
        </div>
        <div>
          <label>Register number</label>
          <input
            value={form.regNo}
            onChange={(e) => set('regNo', e.target.value.toUpperCase())}
            placeholder="e.g. 25MIS1189"
            pattern="\d{2}[A-Z]{3}\d{4}"
            title="Format: 2 digits + 3 letters + 4 digits, e.g. 25MIS1189"
            required
          />
          <p className="muted small" style={{ margin: '6px 0 0' }}>
            {form.role === 'organizer' && 'Organizer accounts require an approved register number (managed by an admin).'}
          </p>
        </div>
        <div>
          <label>Password (min 6 chars)</label>
          <input type="password" value={form.password} onChange={(e) => set('password', e.target.value)} required />
        </div>
        <div>
          <label>I am a…</label>
          <select value={form.role} onChange={(e) => set('role', e.target.value)}>
            <option value="attendee">Attendee — register for events, show my QR</option>
            <option value="organizer">Organizer — create events, scan, run the dashboard</option>
          </select>
        </div>
        {error && <div className="error-box">{error}</div>}
        <button className="primary block" disabled={busy}>{busy ? <><span className="spinner spin-inline" /> Creating…</> : 'Create account'}</button>
      </form>
      <p className="muted small" style={{ marginTop: 16 }}>
        Already registered? <Link to="/login">Log in</Link>
      </p>
    </div>
  );
}