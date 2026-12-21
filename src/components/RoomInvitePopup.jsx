import { useState, useEffect } from 'react';
import { GAMES } from '../data/games';
import { playSound } from '../soundEngine';

export default function RoomInvitePopup({
  invite,
  isInGame,
  busy,
  error,
  onAccept,
  onDecline,
  onDismiss,
}) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!invite) return undefined;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [invite]);

  if (!invite) return null;

  const game = GAMES.find((g) => g.id === invite.game_id);
  const gameTitle = game?.title || String(invite.game_id || '').toUpperCase();
  const gameIcon = game?.icon || '\u{1F3AE}';
  const accent = game?.color || '#22d3ee';

  const expiresMs = Date.parse(invite.expires_at);
  const remSec = Number.isFinite(expiresMs) ? Math.max(0, Math.floor((expiresMs - nowMs) / 1000)) : 0;
  const remText = `${Math.floor(remSec / 60)}:${String(remSec % 60).padStart(2, '0')}`;

  const extraMeta =
    invite.game_id === 'chess' && invite.time_control
      ? `${invite.time_control}`
      : invite.game_id === 'dots-and-boxes' && invite.grid_size
        ? `${invite.grid_size}x${invite.grid_size}`
        : invite.game_id === 'ludo' && invite.max_players
          ? `${invite.max_players}P`
          : '';

  const visibilityLabel = invite.is_public ? 'PUBLIC \u2022 RANKED' : 'PRIVATE \u2022 UNRANKED';
  const visibilityColor = invite.is_public ? '#86efac' : '#fef08a';

  if (isInGame) {
    return (
      <aside
        aria-label="Game invite notification"
        style={{
          position: 'fixed',
          right: '14px',
          bottom: '14px',
          width: 'min(300px, calc(100vw - 28px))',
          background: '#0b1021',
          border: `3px solid ${accent}`,
          boxShadow: '0 8px 0 rgba(0,0,0,0.75)',
          padding: '12px',
          zIndex: 1100,
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
          <span style={{ fontFamily: 'var(--font-pixel)', fontSize: '8px', color: accent }}>
            {gameIcon} GAME INVITE {'\u2022'} {remText}
          </span>
          <button
            type="button"
            aria-label="Hide invite"
            onClick={() => {
              playSound('click');
              onDismiss(invite.id);
            }}
            style={{
              background: 'transparent',
              border: 'none',
              color: '#94a3b8',
              cursor: 'pointer',
              fontSize: '14px',
              padding: '0 2px',
            }}
          >
            {'\u2715'}
          </button>
        </div>
        <div style={{ color: '#f8fafc', fontSize: '16px', lineHeight: 1.3 }}>
          <strong>@{invite.from_username}</strong> invited you to{' '}
          <strong>{gameTitle}{extraMeta ? ` (${extraMeta})` : ''}</strong>
        </div>
        <div style={{ fontFamily: 'var(--font-pixel)', fontSize: '7px', color: visibilityColor }}>
          {visibilityLabel} {'\u2022'} {'\u{1FA99}'} {invite.entry_cost}
        </div>
        <div style={{ color: '#94a3b8', fontSize: '12px' }}>
          Joining opens the invited room (current screen closes).
        </div>
        {error && (
          <div style={{ color: '#fecdd3', fontSize: '13px' }}>{error}</div>
        )}
        <div style={{ display: 'flex', gap: '8px' }}>
          <button
            type="button"
            className="pixel-tab pixel-tab-sm"
            disabled={busy || remSec === 0}
            style={{ flex: 1, borderColor: '#22c55e', color: '#86efac' }}
            onClick={() => onAccept(invite)}
          >
            {busy ? 'JOINING...' : 'JOIN'}
          </button>
          <button
            type="button"
            className="pixel-tab pixel-tab-sm"
            disabled={busy}
            style={{ flex: 1, borderColor: '#f43f5e', color: '#fecdd3' }}
            onClick={() => onDecline(invite.id)}
          >
            DECLINE
          </button>
        </div>
      </aside>
    );
  }

  return (
    <div className="modal-backdrop" onClick={() => onDismiss(invite.id)}>
      <div
        className="modal-panel"
        style={{ '--modal-color': accent, maxWidth: '420px', textAlign: 'center' }}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="modal-close-btn"
          aria-label="Hide invite"
          onClick={() => onDismiss(invite.id)}
        >
          {'\u2715'}
        </button>

        <div style={{ fontSize: '36px', marginBottom: '6px' }}>{gameIcon}</div>
        <h2 className="modal-title" style={{ color: accent }}>GAME INVITE</h2>

        <p style={{ color: '#f8fafc', fontSize: '19px', lineHeight: 1.4, margin: '8px 0' }}>
          <strong>@{invite.from_username}</strong> invited you to play{' '}
          <strong>{gameTitle}{extraMeta ? ` (${extraMeta})` : ''}</strong>!
        </p>

        <div
          style={{
            display: 'inline-block',
            fontFamily: 'var(--font-pixel)',
            fontSize: '8px',
            color: visibilityColor,
            background: '#0b1021',
            border: `2px solid ${visibilityColor}`,
            padding: '6px 10px',
            marginBottom: '12px',
          }}
        >
          {visibilityLabel} {'\u2022'} {'\u{1FA99}'} {invite.entry_cost} {'\u2022'} {remText}
        </div>

        {error && (
          <div
            style={{
              background: '#7f1d1d',
              border: '2px solid #f43f5e',
              color: '#fecdd3',
              padding: '8px 10px',
              fontSize: '15px',
              marginBottom: '12px',
            }}
          >
            {error}
          </div>
        )}

        <div style={{ display: 'flex', gap: '10px', justifyContent: 'center', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="pixel-btn"
            disabled={busy || remSec === 0}
            style={{ '--card-color': '#22c55e', width: 'auto', minWidth: '150px' }}
            onClick={() => onAccept(invite)}
          >
            {busy ? 'JOINING...' : 'ACCEPT & JOIN'}
          </button>
          <button
            type="button"
            className="pixel-tab"
            disabled={busy}
            style={{ borderColor: '#f43f5e', color: '#fecdd3' }}
            onClick={() => onDecline(invite.id)}
          >
            DECLINE
          </button>
        </div>
      </div>
    </div>
  );
}