import { useState } from 'react';
import { supabase } from '../../supabaseClient';

export default function ChangeUsernameModal({ currentUsername, coins, onClose, onRenamed }) {
  const COST = 500;
  const [newName, setNewName] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const safeCoins = Math.max(0, Math.floor(Number(coins) || 0));
  const canAfford = safeCoins >= COST;
  const remaining = Math.max(0, COST - safeCoins);
  const afterCoins = Math.max(0, safeCoins - COST);

  const mapError = (code) => {
    switch (code) {
      case 'account_banned': return 'Your account has been suspended.';
      case 'invalid_length': return 'Username must be 3 to 16 characters.';
      case 'invalid_chars': return 'Use only letters, numbers, and underscores (_).';
      case 'username_blocked': return 'That username is not allowed.';
      case 'username_taken': return 'That username is already taken.';
      case 'same_username': return 'That is already your current username.';
      case 'insufficient_coins': return 'You need at least 500 coins to change your username.';
      case 'not_authenticated': return 'Please sign in again.';
      default: return 'Could not change username. Please try again.';
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!canAfford || submitting) return;
    const clean = newName.trim();
    if (clean.length < 3 || clean.length > 16) {
      setError('Username must be 3 to 16 characters.');
      return;
    }
    if (!/^[A-Za-z0-9_]+$/.test(clean)) {
      setError('Use only letters, numbers, and underscores (_).');
      return;
    }
    if (clean.toLowerCase() === String(currentUsername || '').toLowerCase()) {
      setError('That is already your current username.');
      return;
    }

    setError('');
    setSubmitting(true);
    try {
      const { data, error: rpcErr } = await supabase.rpc('change_username', {
        p_new_username: clean,
      });
      if (rpcErr) {
        setError(rpcErr.message || 'Could not change username.');
      } else if (!data?.ok) {
        setError(mapError(data?.error));
      } else {
        await onRenamed?.();
        onClose();
      }
    } catch {
      setError('Network error. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form
        className="modal-card"
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
        style={{ maxWidth: '420px', width: '92%' }}
      >
        <h2 className="modal-title" style={{ paddingRight: 0 }}>
          CHANGE USERNAME
        </h2>
        <div
          style={{
            marginTop: '10px',
            marginBottom: '12px',
            padding: '10px 12px',
            border: '2px solid #facc15',
            background: 'rgba(250, 204, 21, 0.08)',
            fontSize: '0.78rem',
            lineHeight: 1.5,
          }}
        >
          <div style={{ color: '#facc15', fontWeight: 'bold' }}>COST: {COST} COINS</div>
          <div style={{ color: '#e2e8f0' }}>
            Current: @{currentUsername}
          </div>
          <div style={{ color: canAfford ? '#bbf7d0' : '#fda4af' }}>
            Balance: {safeCoins.toLocaleString()} {canAfford ? `-> ${afterCoins.toLocaleString()} coins` : `(need ${remaining.toLocaleString()} more)`}
          </div>
        </div>

        <input
          type="text"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder="new_username"
          maxLength={16}
          autoFocus
          style={{
            width: '100%',
            padding: '10px 12px',
            marginBottom: '10px',
            background: '#0f172a',
            border: '2px solid #334155',
            color: '#f8fafc',
            fontFamily: 'inherit',
            fontSize: '0.9rem',
          }}
        />

        {error && (
          <p style={{ color: '#fda4af', fontSize: '0.75rem', marginBottom: '10px' }}>
            {error}
          </p>
        )}

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="submit"
            disabled={!canAfford || submitting}
            className="pixel-tab"
            style={{
              flex: 1,
              minWidth: '190px',
              borderColor: canAfford ? '#22d3ee' : '#475569',
              color: canAfford ? '#22d3ee' : '#94a3b8',
              opacity: canAfford ? 1 : 0.7,
            }}
          >
            {submitting
              ? 'SAVING...'
              : canAfford
                ? `CHANGE USERNAME (${COST} COINS)`
                : `NEED ${COST} COINS (${remaining} MORE)`}
          </button>
          <button
            type="button"
            className="pixel-tab"
            onClick={onClose}
            disabled={submitting}
            style={{ borderColor: '#64748b', color: '#cbd5e1' }}
          >
            CANCEL
          </button>
        </div>
      </form>
    </div>
  );
}