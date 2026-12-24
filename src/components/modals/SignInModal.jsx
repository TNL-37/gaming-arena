import { useState, useEffect } from 'react';

export default function SignInModal({ onGoogleSignIn, onGuestSignIn, onClose }) {
  const [guestBusy, setGuestBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !guestBusy) onClose?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [guestBusy, onClose]);

  const handleGuest = async () => {
    if (guestBusy) return;
    setError('');
    setGuestBusy(true);
    try {
      const res = await onGuestSignIn?.();
      if (res && res.ok === false) {
        setError(res.error || 'Could not start guest session. Please try again.');
        setGuestBusy(false);
        return;
      }
      onClose?.();
    } catch {
      setError('Could not start guest session. Please try again.');
      setGuestBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={() => { if (!guestBusy) onClose?.(); }}>
      <div
        className="modal-panel"
        style={{ '--modal-color': '#facc15', maxWidth: '440px' }}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Sign in to Gaming Arena"
      >
        <button
          type="button"
          className="modal-close-btn"
          aria-label="Close sign-in modal"
          disabled={guestBusy}
          onClick={() => onClose?.()}
        >
          {'\u2715'}
        </button>

        <h2 className="modal-title" style={{ color: '#facc15' }}>
          {'\u{1F579}\uFE0F'} SIGN IN
        </h2>

        <p style={{ color: '#cbd5e1', fontSize: '18px', lineHeight: 1.4, marginBottom: '16px', textAlign: 'center' }}>
          Choose how you want to enter Gaming Arena:
        </p>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <button
            type="button"
            className="pixel-btn"
            style={{ '--card-color': '#22c55e', width: '100%' }}
            disabled={guestBusy}
            onClick={() => {
              onClose?.();
              onGoogleSignIn?.();
            }}
          >
            CONTINUE WITH GOOGLE
          </button>

          <button
            type="button"
            className="pixel-btn"
            style={{ '--card-color': '#facc15', width: '100%' }}
            disabled={guestBusy}
            onClick={handleGuest}
          >
            {guestBusy ? 'STARTING GUEST...' : 'PLAY AS GUEST'}
          </button>
        </div>

        <div
          style={{
            marginTop: '14px',
            padding: '10px 12px',
            background: '#0b1021',
            border: '2px solid #334a8a',
            color: '#cbd5e1',
            fontSize: '15px',
            lineHeight: 1.4,
          }}
        >
          <div style={{ fontFamily: 'var(--font-pixel)', fontSize: '8px', color: '#facc15', marginBottom: '6px' }}>
            GUEST MODE LIMITS
          </div>
          <ul style={{ margin: 0, paddingLeft: '18px', display: 'flex', flexDirection: 'column', gap: '3px' }}>
            <li>Fixed name <strong>Guest</strong> (no custom username)</li>
            <li><strong>500 coins</strong> with no refills or daily bonus</li>
            <li>No trophies, leaderboards, Chess Elo, friends, or chat</li>
            <li>Solo, bot, local PvP &amp; <strong>private online rooms only</strong></li>
            <li>No data stored in your browser (resets on refresh)</li>
          </ul>
        </div>

        {error && (
          <div
            style={{
              marginTop: '12px',
              padding: '8px 10px',
              border: '2px solid #f43f5e',
              background: '#7f1d1d',
              color: '#fecdd3',
              fontSize: '16px',
              textAlign: 'center',
            }}
          >
            {error}
          </div>
        )}
      </div>
    </div>
  );
}
