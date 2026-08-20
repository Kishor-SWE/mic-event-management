import { useEffect, useRef, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import QRCode from 'qrcode';
import { api } from '../api';

const REFRESH_MS = 40000; // QR token rotation interval
const STATUS_MS = 5000;

function fmtTime(iso) {
  return new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

export default function Ticket({ user }) {
  const { id } = useParams();
  const [reg, setReg] = useState(null);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [expiresAt, setExpiresAt] = useState(null);
  const [status, setStatus] = useState({ checkedIn: false, checkedInAt: null });
  const [countdown, setCountdown] = useState(REFRESH_MS / 1000);
  const [error, setError] = useState('');
  const lastToken = useRef(null);

  useEffect(() => {
    async function load() {
      try {
        const d = await api(`/api/events/${id}/ticket`);
        setReg(d.registration);
        setExpiresAt(d.expiresAt);
        if (d.token !== lastToken.current) {
          lastToken.current = d.token;
          const url = await QRCode.toDataURL(d.qrContent, {
            width: 400,
            margin: 1,
            color: { dark: '#000000', light: '#ffffff' },
          });
          setQrDataUrl(url);
        }
        setStatus({ checkedIn: d.registration.checkedIn, checkedInAt: d.registration.checkedInAt });
      } catch (err) {
        setError(err.message);
      }
    }
    load();
    const iv = setInterval(load, REFRESH_MS);
    return () => clearInterval(iv);
  }, [id]);

  // Lightweight status poll (doesn't rotate the token)
  useEffect(() => {
    const poll = async () => {
      try {
        const d = await api(`/api/events/${id}/status`);
        setStatus({ checkedIn: d.checkedIn, checkedInAt: d.checkedInAt });
      } catch (_) {}
    };
    const iv = setInterval(poll, STATUS_MS);
    return () => clearInterval(iv);
  }, [id]);

  useEffect(() => {
    const iv = setInterval(() => {
      setCountdown((c) => (c <= 0 ? Math.round(REFRESH_MS / 1000) : c - 1));
    }, 1000);
    return () => clearInterval(iv);
  }, []);

  const offline = typeof navigator !== 'undefined' && !navigator.onLine;

  if (error && !reg) return <div className="error-box">{error}</div>;
  if (!reg) return <div className="center-page"><div className="spinner" /></div>;

  return (
    <div className="ticket-box">
      <h1>Your ticket</h1>
      <p className="muted">{reg.eventName}</p>

      {status.checkedIn ? (
        <div className="scan-result success" style={{ justifyContent: 'center', margin: '10px 0' }}>
          Checked in at {fmtTime(status.checkedInAt)}
        </div>
      ) : (
        <div className="scan-result pending" style={{ justifyContent: 'center', margin: '10px 0' }}>
          Not checked in yet
        </div>
      )}

      <div className="qr-frame">
        {qrDataUrl ? <img src={qrDataUrl} alt="QR ticket" /> : <div className="spinner" />}
      </div>

      <div className="row" style={{ justifyContent: 'center', marginTop: 14 }}>
        <span className="badge blue">{reg.attendeeName}</span>
        {reg.regNo && <span className="badge blue">{reg.regNo}</span>}
        <span className={`offline-flag ${offline ? 'offline' : 'online'}`}>
          {offline ? '● Offline — QR not refreshing' : '● Live'}
        </span>
      </div>

      <div className="scan-result note" style={{ marginTop: 12, textAlign: 'left', lineHeight: 1.5 }}>
        <span>⏳</span>
        <span>
          QR token refreshes every {Math.round(REFRESH_MS / 1000)}s to prevent screenshots from being reused
          (next refresh in ~{countdown}s). A stale screenshot expires and is rejected at the door.
        </span>
      </div>

      {error && <div className="error-box" style={{ marginTop: 10 }}>{error}</div>}

      <Link className="btn" to={`/events/${id}`} style={{ marginTop: 16 }}>← Back to event</Link>
    </div>
  );
}