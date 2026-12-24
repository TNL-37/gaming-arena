import { useState, useEffect, useCallback, useRef } from 'react';
import { supabase } from '../supabaseClient';
import OnlineLobby from './OnlineLobby';

const QUEUE_DURATION_MS = 3 * 60_000;

function getEloBandLabel(waitSec) {
  if (waitSec >= 90) return 'ANY ELO';
  if (waitSec >= 45) return '\u00B1500 ELO';
  if (waitSec >= 20) return '\u00B1300 ELO';
  return '\u00B1150 ELO';
}

export default function ChessQueuePanel({
  entryCost,
  accentColor = '#10b981',
  currentUserId,
  activeRoom,
  selectedTimeControl,
  onRoomChange,
  onCallServer,
  onSyncWallet,
  onBack,
  renderCreateExtras,
  formatRoomMeta,
  renderWaitingMeta,
  isGuest = false,
}) {
  const [tab, setTab] = useState(activeRoom ? 'private' : 'queue');
  const [queueEntry, setQueueEntry] = useState(null);
  const [queueCounts, setQueueCounts] = useState({});
  const [timedOut, setTimedOut] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const expiryCheckRef = useRef(null);
  const matchedHandledRef = useRef(null);

  const isSearching = Boolean(queueEntry && queueEntry.status === 'searching' && !timedOut);
  const effectiveTab = isGuest || activeRoom ? 'private' : tab;

  const refreshQueueCounts = useCallback(async () => {
    if (!supabase || isGuest) return;
    const { data, error: rpcErr } = await supabase.rpc('get_chess_queue_counts');
    if (!rpcErr && data && typeof data === 'object') {
      setQueueCounts(data);
    }
  }, [isGuest]);

  useEffect(() => {
    if (effectiveTab !== 'queue' || isSearching || isGuest) return undefined;
    let cancelled = false;
    const load = () => {
      if (!supabase) return;
      supabase.rpc('get_chess_queue_counts').then(({ data, error: rpcErr }) => {
        if (!cancelled && !rpcErr && data && typeof data === 'object') {
          setQueueCounts(data);
        }
      });
    };
    load();
    const id = setInterval(load, 10_000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [effectiveTab, isSearching, isGuest]);

  const handleMatchResponse = useCallback(
    (res) => {
      if (!res?.ok) {
        if (res?.error === 'account_banned') {
          onSyncWallet?.();
          setQueueEntry(null);
          setTimedOut(false);
          setError('Your account has been suspended.');
          return true;
        }
        if (res?.error === 'insufficient_coins') {
          onSyncWallet?.();
          setQueueEntry(null);
          setTimedOut(false);
          setError(`Need ${entryCost} coins to enter ranked matchmaking.`);
          return true;
        }
        return false;
      }

      if (res.matched && res.room) {
        if (matchedHandledRef.current === res.room.code) return true;
        matchedHandledRef.current = res.room.code;
        setQueueEntry(null);
        setTimedOut(false);
        setError('');
        onSyncWallet?.();
        onRoomChange(res.room);
        return true;
      }

      if (res.expired) {
        setQueueEntry(null);
        setTimedOut(true);
        return true;
      }

      if (res.entry) {
        setQueueEntry(res.entry);
        setTimedOut(false);
        setNowMs(Date.now());
      }
      return true;
    },
    [entryCost, onRoomChange, onSyncWallet]
  );

  // Restore active search if player refreshed the page while queued
  useEffect(() => {
    if (!supabase || !currentUserId || activeRoom) return undefined;
    let cancelled = false;
    onCallServer({ action: 'queue_heartbeat' }).then((res) => {
      if (cancelled) return;
      if (res?.ok && res.matched && res.room) {
        handleMatchResponse(res);
      } else if (res?.ok && !res.expired && res.entry?.status === 'searching') {
        handleMatchResponse(res);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [currentUserId, activeRoom, onCallServer, handleMatchResponse]);

  const expiresMs = queueEntry?.expires_at ? Date.parse(queueEntry.expires_at) : NaN;
  const joinedMs = queueEntry?.joined_at ? Date.parse(queueEntry.joined_at) : NaN;
  const remSec = Number.isFinite(expiresMs)
    ? Math.max(0, Math.floor((expiresMs - nowMs) / 1000))
    : null;
  const waitSec = Number.isFinite(joinedMs)
    ? Math.max(0, Math.floor((nowMs - joinedMs) / 1000))
    : Math.max(0, Math.floor(QUEUE_DURATION_MS / 1000) - (remSec ?? 180));

  // 1-second local countdown tick while searching
  useEffect(() => {
    if (!isSearching) return undefined;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isSearching]);

  // 5-second server heartbeat (keeps row alive + re-runs pairing as Elo band widens)
  useEffect(() => {
    if (!isSearching) return undefined;
    const ping = () => {
      onCallServer({ action: 'queue_heartbeat' }).then((res) => {
        if (res) handleMatchResponse(res);
      });
    };
    const id = setInterval(ping, 5_000);
    const onWake = () => {
      if (document.visibilityState === 'visible') ping();
    };
    window.addEventListener('focus', ping);
    window.addEventListener('online', ping);
    document.addEventListener('visibilitychange', onWake);
    return () => {
      clearInterval(id);
      window.removeEventListener('focus', ping);
      window.removeEventListener('online', ping);
      document.removeEventListener('visibilitychange', onWake);
    };
  }, [isSearching, onCallServer, handleMatchResponse]);

  // Realtime instant notification when another player pairs with us
  useEffect(() => {
    if (!isSearching || !supabase || !currentUserId) return undefined;
    const ch = supabase
      .channel(`chess-queue-${currentUserId}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'chess_matchmaking_queue',
          filter: `user_id=eq.${currentUserId}`,
        },
        (payload) => {
          const next = payload?.new;
          if (next?.status === 'matched' && next?.matched_room_code) {
            onCallServer({ action: 'queue_heartbeat' }).then((res) => {
              if (res) handleMatchResponse(res);
            });
          } else if (next?.status === 'expired') {
            setQueueEntry(null);
            setTimedOut(true);
          } else if (next?.status === 'cancelled') {
            setQueueEntry(null);
          }
        }
      )
      .subscribe();
    return () => {
      supabase.removeChannel(ch);
    };
  }, [isSearching, currentUserId, onCallServer, handleMatchResponse]);

  // Verify expiry with server when countdown reaches 0:00
  useEffect(() => {
    if (!isSearching || remSec !== 0 || !queueEntry?.expires_at) return undefined;
    if (expiryCheckRef.current === queueEntry.expires_at) return undefined;
    expiryCheckRef.current = queueEntry.expires_at;
    onCallServer({ action: 'queue_heartbeat' }).then((res) => {
      if (res) handleMatchResponse(res);
    });
    return undefined;
  }, [isSearching, remSec, queueEntry?.expires_at, onCallServer, handleMatchResponse]);

  const handleStartQueue = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    setTimedOut(false);
    matchedHandledRef.current = null;
    expiryCheckRef.current = null;
    const res = await onCallServer({
      action: 'queue_join',
      timeControl: selectedTimeControl.id,
    });
    setBusy(false);
    const handled = handleMatchResponse(res);
    if (!handled) {
      setError('Could not join matchmaking queue. Please try again.');
    }
  };

  const handleCancelQueue = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    const res = await onCallServer({ action: 'queue_cancel' });
    setBusy(false);
    if (res?.ok && res.matched && res.room) {
      handleMatchResponse(res);
      return;
    }
    setQueueEntry(null);
    setTimedOut(false);
    refreshQueueCounts();
  };

  const handleGoBack = async () => {
    if (isSearching) {
      await onCallServer({ action: 'queue_cancel' });
      setQueueEntry(null);
    }
    setTimedOut(false);
    onBack();
  };

  if (effectiveTab === 'private') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '12px', width: '100%' }}>
        {!activeRoom && !isGuest && (
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
            <button
              type="button"
              className="pixel-tab pixel-tab-sm"
              style={{ borderColor: '#22c55e', color: '#86efac' }}
              onClick={() => setTab('queue')}
            >
              {'\u2694\uFE0F'} RANKED QUEUE
            </button>
            <button
              type="button"
              className="pixel-tab pixel-tab-sm active"
              style={{ borderColor: '#facc15', color: '#facc15' }}
              onClick={() => setTab('private')}
            >
              {'\u{1F512}'} PRIVATE ROOM
            </button>
          </div>
        )}
        <OnlineLobby
          gameId="chess"
          gameTitle="CHESS"
          entryCost={entryCost}
          accentColor={accentColor}
          currentUserId={currentUserId}
          activeRoom={activeRoom}
          onRoomChange={onRoomChange}
          onCallServer={onCallServer}
          onSyncWallet={onSyncWallet}
          onBack={onBack}
          extraCreatePayload={{ timeControl: selectedTimeControl.id }}
          renderCreateExtras={renderCreateExtras}
          formatRoomMeta={formatRoomMeta}
          renderWaitingMeta={renderWaitingMeta}
          privateOnly
          isGuest={isGuest}
        />
      </div>
    );
  }

  const tcId = selectedTimeControl.id;
  const waitingInTc = Number(queueCounts[tcId]) || 0;
  const timerText =
    remSec !== null
      ? `${Math.floor(remSec / 60)}:${String(remSec % 60).padStart(2, '0')}`
      : '3:00';

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: '14px',
        width: '100%',
        maxWidth: '500px',
      }}
    >
      {!isSearching && (
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
          <button
            type="button"
            className="pixel-tab pixel-tab-sm active"
            style={{ borderColor: '#22c55e', color: '#86efac' }}
            onClick={() => {
              setTimedOut(false);
              setTab('queue');
            }}
          >
            {'\u2694\uFE0F'} RANKED QUEUE
          </button>
          <button
            type="button"
            className="pixel-tab pixel-tab-sm"
            style={{ borderColor: '#facc15', color: '#fef08a' }}
            onClick={() => {
              setTimedOut(false);
              setTab('private');
            }}
          >
            {'\u{1F512}'} PRIVATE ROOM
          </button>
        </div>
      )}

      <h2
        style={{
          fontFamily: 'var(--font-pixel)',
          fontSize: 'clamp(11px, 2.8vw, 13px)',
          color: accentColor,
          textAlign: 'center',
          lineHeight: 1.4,
        }}
      >
        {'\u265F\uFE0F'} RANKED CHESS MATCHMAKING
      </h2>

      {isSearching ? (
        <div
          style={{
            width: '100%',
            background: '#0b1021',
            border: `4px solid ${accentColor}`,
            padding: '22px 18px',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '14px',
            textAlign: 'center',
          }}
        >
          <div style={{ fontFamily: 'var(--font-pixel)', fontSize: '12px', color: accentColor }}>
            SEARCHING OPPONENT...
          </div>
          <div
            style={{
              fontFamily: 'var(--font-pixel)',
              fontSize: 'clamp(24px, 6vw, 32px)',
              color: remSec !== null && remSec <= 30 ? '#fca5a5' : '#facc15',
              letterSpacing: '2px',
            }}
          >
            {timerText}
          </div>
          <div
            style={{
              display: 'flex',
              gap: '8px',
              flexWrap: 'wrap',
              justifyContent: 'center',
              fontFamily: 'var(--font-pixel)',
              fontSize: '8px',
            }}
          >
            <span style={{ padding: '5px 8px', border: '1px solid #22d3ee', color: '#67e8f9', background: '#083344' }}>
              {queueEntry.time_control} {String(queueEntry.category || '').toUpperCase()}
            </span>
            <span style={{ padding: '5px 8px', border: '1px solid #22c55e', color: '#86efac', background: '#052e16' }}>
              YOUR ELO: {queueEntry.rating}
            </span>
            <span style={{ padding: '5px 8px', border: '1px solid #facc15', color: '#fef08a', background: '#422006' }}>
              RANGE: {getEloBandLabel(waitSec)}
            </span>
          </div>
          <p style={{ color: '#cbd5e1', fontSize: '16px', lineHeight: 1.4 }}>
            Auto-pairing by closest Elo rating. Coins are charged only when a match starts.
          </p>
          <button
            type="button"
            className="pixel-tab"
            disabled={busy}
            style={{ borderColor: '#f43f5e', color: '#fecdd3' }}
            onClick={handleCancelQueue}
          >
            {busy ? 'CANCELLING...' : 'CANCEL SEARCH'}
          </button>
        </div>
      ) : (
        <div
          style={{
            width: '100%',
            background: '#0b1021',
            border: `3px solid ${accentColor}`,
            padding: '16px',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
          }}
        >
          <div
            style={{
              fontSize: '15px',
              lineHeight: 1.4,
              padding: '8px 10px',
              background: '#131b36',
              border: '2px solid #22c55e',
              color: '#bbf7d0',
            }}
          >
            RANKED AUTO-MATCH: Paired by time control &amp; closest Elo (window widens over 3 min).
            Trophies, streaks &amp; Elo apply. No room code needed.
          </div>

          {renderCreateExtras ? renderCreateExtras() : null}

          <div
            style={{
              fontFamily: 'var(--font-pixel)',
              fontSize: '8px',
              color: waitingInTc > 0 ? '#86efac' : '#94a3b8',
              textAlign: 'center',
            }}
          >
            {waitingInTc > 0
              ? `${waitingInTc} PLAYER${waitingInTc === 1 ? '' : 'S'} SEARCHING IN ${tcId}`
              : `NO ONE QUEUED IN ${tcId} YET`}
          </div>

          <button
            type="button"
            className="pixel-btn"
            disabled={busy}
            style={{ '--card-color': '#22c55e' }}
            onClick={handleStartQueue}
          >
            {busy
              ? 'ENTERING QUEUE...'
              : `FIND RANKED MATCH (\u{1FA99} ${entryCost})`}
          </button>

          <div style={{ color: '#94a3b8', fontSize: '14px', textAlign: 'center', lineHeight: 1.35 }}>
            Want to play a friend? Switch to <strong style={{ color: '#fef08a' }}>PRIVATE ROOM</strong> (unranked).
          </div>
        </div>
      )}

      {error && (
        <div
          style={{
            width: '100%',
            background: '#7f1d1d',
            border: '2px solid #f43f5e',
            color: '#fecdd3',
            fontFamily: 'var(--font-pixel)',
            fontSize: '9px',
            lineHeight: 1.5,
            padding: '10px',
            textAlign: 'center',
          }}
        >
          {error}
        </div>
      )}

      {!isSearching && (
        <button type="button" className="pixel-tab" onClick={handleGoBack}>
          {'\u2190'} BACK TO CHESS MODES
        </button>
      )}

      {timedOut && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="No opponent found"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 1200,
            background: 'rgba(2, 6, 23, 0.82)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
          }}
        >
          <div
            style={{
              width: '100%',
              maxWidth: '400px',
              background: '#0b1021',
              border: '4px solid #facc15',
              padding: '22px 18px',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: '14px',
              textAlign: 'center',
            }}
          >
            <div style={{ fontFamily: 'var(--font-pixel)', fontSize: '12px', color: '#facc15' }}>
              NO OPPONENT FOUND
            </div>
            <p style={{ color: '#cbd5e1', fontSize: '17px', lineHeight: 1.4 }}>
              No match was found in {tcId} after 3 minutes. Retry matchmaking or go back and try
              another time control or Private Room.
            </p>
            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', justifyContent: 'center' }}>
              <button
                type="button"
                className="pixel-btn"
                disabled={busy}
                style={{ '--card-color': '#22c55e' }}
                onClick={handleStartQueue}
              >
                {busy ? 'RETRYING...' : 'SEARCH AGAIN'}
              </button>
              <button
                type="button"
                className="pixel-tab"
                onClick={handleGoBack}
              >
                GO BACK
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}