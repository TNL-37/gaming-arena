import { useState } from 'react';
import { MAX_COINS } from '../../walletEngine';

export default function UsernameModal({ onCreateProfile, onSignOut }) {
  const [username, setUsername] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submitting) return;
    setError('');
    setSubmitting(true);
    const result = await onCreateProfile(username);
    setSubmitting(false);
    if (!result.ok) {
      setError(result.error || 'Could not save username.');
    }
  };

  return (
    <div className="modal-backdrop">
      <form
        onSubmit={handleSubmit}
        className="modal-panel"
        style={{ '--modal-color': '#22d3ee', maxWidth: '460px' }}
      >
        <h2 className="modal-title" style={{ paddingRight: 0 }}>
          CHOOSE YOUR USERNAME
        </h2>
        <p
          style={{
            color: '#cbd5e1',
            fontSize: 'clamp(18px, 3.6vw, 20px)',
            lineHeight: 1.35,
            marginBottom: '18px',
          }}
        >
          Signed in with Google! Pick a unique gamer tag (3{'\u2013'}20 characters:
          letters, numbers, dots, dashes, or underscores). New accounts start with{' '}
          {MAX_COINS.toLocaleString()} coins.
        </p>

        <input
          type="text"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          placeholder="player_one"
          maxLength={20}
          autoFocus
          disabled={submitting}
          style={{
            width: '100%',
            padding: '12px 14px',
            background: '#0b1022',
            border: '3px solid #334155',
            color: '#f8fafc',
            fontFamily: 'var(--font-pixel)',
            fontSize: '12px',
            marginBottom: '12px',
          }}
        />

        {error && (
          <div
            style={{
              background: '#7f1d1d',
              border: '2px solid #f43f5e',
              color: '#fecdd3',
              fontFamily: 'var(--font-pixel)',
              fontSize: '9px',
              lineHeight: 1.5,
              padding: '10px',
              marginBottom: '14px',
            }}
          >
            {error}
          </div>
        )}

        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          <button
            type="submit"
            className="pixel-btn"
            disabled={submitting}
            style={{ flex: 1, minWidth: '170px', '--card-color': '#22d3ee' }}
          >
            {submitting ? 'SAVING...' : 'SAVE USERNAME'}
          </button>
          <button
            type="button"
            className="pixel-tab"
            disabled={submitting}
            onClick={onSignOut}
            style={{ borderColor: '#f43f5e', color: '#fecdd3' }}
          >
            SIGN OUT
          </button>
        </div>
      </form>
    </div>
  );
}