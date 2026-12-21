import { useState, useEffect, useCallback } from 'react';
import { supabase } from '../supabaseClient';
import { useSocial, getFriendPresence } from '../useFriendsAndPresence';

async function fetchPublicRooms(gameId) {
  if (!supabase) return { data: [], error: null };
  const cols =
    gameId === 'chess'
      ? 'code, host_id, entry_cost, players, status, updated_at, is_public, state'
      : 'code, host_id, entry_cost, players, status, updated_at, is_public';
  return supabase
    .from('game_rooms')
    .select(cols)
    .eq('game_id', gameId)
    .eq('status', 'waiting')
    .eq('is_public', true)
    .order('updated_at', { ascending: false })
    .limit(15);
}

export default function OnlineLobby({
  gameId,
  gameTitle,
  entryCost,
  accentColor = '#10b981',
  currentUserId,
  activeRoom,
  onRoomChange,
  onCallServer,
  onSyncWallet,
  onBack,
  extraCreatePayload = null,
  renderCreateExtras = null,
  formatRoomMeta = null,
  renderWaitingMeta = null,
}) {
  const [publicRooms, setPublicRooms] = useState([]);
  const [joinCode, setJoinCode] = useState('');
  const [isPublic, setIsPublic] = useState(true);
  const [loadingList, setLoadingList] = useState(Boolean(supabase));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [inviteState, setInviteState] = useState({ code: null, ids: [] });
  const [inviteBusyId, setInviteBusyId] = useState(null);
  const [inviteNotice, setInviteNotice] = useState('');
  const social = useSocial();
  const waitingCode = activeRoom?.status === 'waiting' ? activeRoom.code : null;
  const getRoomInvitedIds = social?.getRoomInvitedIds;

  useEffect(() => {
    if (!waitingCode || !getRoomInvitedIds) return undefined;
    let cancelled = false;
    getRoomInvitedIds(waitingCode).then((ids) => {
      if (!cancelled) {
        setInviteState({ code: waitingCode, ids: Array.isArray(ids) ? ids : [] });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [waitingCode, getRoomInvitedIds]);

  const handleInviteFriend = async (friend) => {
    if (!waitingCode || !social?.sendRoomInvite || inviteBusyId) return;
    setInviteBusyId(friend.id);
    setInviteNotice('');
    const res = await social.sendRoomInvite(waitingCode, friend.id);
    setInviteBusyId(null);
    if (!res?.ok) {
      const map = {
        already_invited: `Already invited @${friend.username}.`,
        already_in_room: `@${friend.username} is already in this room.`,
        room_unavailable: 'Room is no longer waiting for players.',
        rate_limited: 'Too many invites sent. Wait a moment.',
        not_friends: 'You can only invite accepted friends.',
        player_unavailable: 'That player is unavailable.',
      };
      setInviteNotice(map[res?.error] || 'Could not send invite.');
      return;
    }
    setInviteState((prev) => {
      const base = prev.code === waitingCode ? prev.ids : [];
      return {
        code: waitingCode,
        ids: base.includes(friend.id) ? base : [...base, friend.id],
      };
    });
    setInviteNotice(`Invite sent to @${friend.username}!`);
  };

  const fetchOpenRooms = useCallback(async () => {
    if (!supabase) return;
    setLoadingList(true);
    const { data, error: qErr } = await fetchPublicRooms(gameId);
    if (!qErr) {
      setPublicRooms(data || []);
    }
    setLoadingList(false);
  }, [gameId]);

  useEffect(() => {
    if (!supabase) return undefined;

    let cancelled = false;

    fetchPublicRooms(gameId).then(({ data, error: qErr }) => {
      if (cancelled) return;
      if (!qErr) setPublicRooms(data || []);
      setLoadingList(false);
    });

    const channel = supabase
      .channel(`lobby-${gameId}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'game_rooms',
          filter: `game_id=eq.${gameId}`,
        },
        () => {
          fetchPublicRooms(gameId).then(({ data, error: qErr }) => {
            if (!cancelled && !qErr) setPublicRooms(data || []);
          });
        }
      )
      .subscribe();

    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
    };
  }, [gameId]);

  const handleCreate = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    const payload = extraCreatePayload
      ? { action: 'create', isPublic, ...extraCreatePayload }
      : { action: 'create', isPublic };
    const res = await onCallServer(payload);
    setBusy(false);
    if (!res?.ok) {
      if (res?.error === 'account_banned') onSyncWallet?.();
      setError(
        res?.error === 'account_banned'
          ? 'Your account has been suspended.'
          : res?.error === 'invalid_time_control'
            ? 'Invalid time control selected.'
            : res?.error === 'insufficient_coins'
              ? `Need ${entryCost} coins to host a room.`
              : 'Could not create room. Please try again.'
      );
      return;
    }
    onRoomChange(res.room);
  };

  const handleJoin = async (codeToJoin) => {
    const clean = String(codeToJoin || '').trim().toUpperCase();
    if (busy || clean.length < 4) {
      setError('Enter a valid 6-character room code.');
      return;
    }
    setBusy(true);
    setError('');
    const res = await onCallServer({ action: 'join', code: clean });
    setBusy(false);
    if (!res?.ok) {
      if (res?.error === 'account_banned') onSyncWallet?.();
      const msgMap = {
        account_banned: 'Your account has been suspended.',
        room_not_found: 'Room not found. Check the code and try again.',
        room_unavailable: 'That room is no longer waiting for a player.',
        room_full: 'That room is already full.',
        cannot_join_own_room: 'You cannot join your own room.',
        insufficient_coins: `You need ${entryCost} coins to join.`,
        host_insufficient_coins: 'The host no longer has enough coins.',
      };
      setError(msgMap[res?.error] || 'Could not join room.');
      return;
    }
    onRoomChange(res.room);
  };

  const handleCancel = async () => {
    if (busy || !activeRoom) return;
    setBusy(true);
    setError('');
    const res = await onCallServer({ action: 'cancel', code: activeRoom.code });
    setBusy(false);
    if (!res?.ok) {
      setError('Could not cancel room. Please try again.');
      return;
    }
    onRoomChange(null);
    fetchOpenRooms();
  };

  if (activeRoom && activeRoom.status === 'waiting') {
    const waitingMeta = renderWaitingMeta ? renderWaitingMeta(activeRoom) : null;
    return (
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: '16px',
          width: '100%',
          maxWidth: '460px',
          background: '#0b1021',
          border: `4px solid ${accentColor}`,
          padding: '22px 18px',
          textAlign: 'center',
        }}
      >
        <div
          style={{
            fontFamily: 'var(--font-pixel)',
            fontSize: 'clamp(11px, 2.8vw, 13px)',
            color: accentColor,
          }}
        >
          WAITING FOR OPPONENT...
        </div>
        {waitingMeta && (
          <div
            style={{
              fontFamily: 'var(--font-pixel)',
              fontSize: '9px',
              color: '#22d3ee',
            }}
          >
            {waitingMeta}
          </div>
        )}
        <div
          style={{
            fontFamily: 'var(--font-pixel)',
            fontSize: '8px',
            lineHeight: 1.5,
            padding: '6px 10px',
            border: `2px solid ${activeRoom.is_public === false ? '#facc15' : '#22c55e'}`,
            color: activeRoom.is_public === false ? '#facc15' : '#86efac',
            background: '#131b36',
          }}
        >
          {activeRoom.is_public === false
            ? `UNRANKED PRIVATE ROOM \u2022 0 TROPHIES${gameId === 'chess' ? ' \u2022 0 ELO' : ''} \u2022 NO STREAK`
            : `RANKED PUBLIC ROOM \u2022 TROPHIES${gameId === 'chess' ? ' & ELO' : ''} APPLY`}
        </div>
        <p style={{ color: '#cbd5e1', fontSize: '19px', lineHeight: 1.35 }}>
          Share this room code with a friend (coins are charged only when they join):
        </p>
        <div
          style={{
            fontFamily: 'var(--font-pixel)',
            fontSize: 'clamp(22px, 6vw, 30px)',
            letterSpacing: '6px',
            color: '#facc15',
            background: '#131b36',
            border: '3px dashed #facc15',
            padding: '14px 20px',
            width: '100%',
            userSelect: 'all',
          }}
        >
          {activeRoom.code}
        </div>
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', justifyContent: 'center' }}>
          <button
            type="button"
            className="pixel-tab"
            onClick={() => navigator.clipboard?.writeText(activeRoom.code)}
          >
            COPY CODE
          </button>
          <button
            type="button"
            className="pixel-tab"
            disabled={busy}
            style={{ borderColor: '#f43f5e', color: '#fecdd3' }}
            onClick={handleCancel}
          >
            {busy ? 'CANCELLING...' : 'CANCEL ROOM'}
          </button>
        </div>
        {social && (
          <div
            style={{
              width: '100%',
              background: '#131b36',
              border: '2px solid #263566',
              padding: '12px',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
              textAlign: 'left',
            }}
          >
            <div style={{ fontFamily: 'var(--font-pixel)', fontSize: '8px', color: '#22d3ee' }}>
              {'\u{1F465}'} INVITE FRIENDS ({activeRoom.is_public === false ? 'PRIVATE' : 'PUBLIC'})
            </div>
            {(() => {
              const friends = social.friends || [];
              const statuses = social.friendStatuses || {};
              const invitedIds = inviteState.code === waitingCode ? inviteState.ids : [];
              const roomPlayerIds = new Set(
                Array.isArray(activeRoom.players) ? activeRoom.players.map((p) => p?.id) : []
              );
              if (friends.length === 0) {
                return (
                  <div style={{ color: '#94a3b8', fontSize: '15px', lineHeight: 1.35 }}>
                    Add friends from the Arena home page to invite them directly.
                  </div>
                );
              }
              const rank = { in_game: 0, online: 1, offline: 2 };
              const sorted = [...friends].sort((a, b) => {
                const ra = rank[getFriendPresence(statuses, a.id).status] ?? 2;
                const rb = rank[getFriendPresence(statuses, b.id).status] ?? 2;
                if (ra !== rb) return ra - rb;
                return String(a.username || '').localeCompare(String(b.username || ''));
              });
              return (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', maxHeight: '190px', overflowY: 'auto' }}>
                  {sorted.map((f) => {
                    const pres = getFriendPresence(statuses, f.id);
                    const isInvited = invitedIds.includes(f.id);
                    const isInRoom = roomPlayerIds.has(f.id);
                    const badgeColor =
                      pres.status === 'in_game'
                        ? '#fef08a'
                        : pres.status === 'online'
                          ? '#86efac'
                          : '#94a3b8';
                    const badgeText =
                      pres.status === 'in_game'
                        ? `\u25CF IN GAME${pres.gameTitle ? ` \u2022 ${pres.gameTitle}` : ''}`
                        : pres.status === 'online'
                          ? '\u25CF ONLINE'
                          : '\u25CB OFFLINE';
                    return (
                      <div
                        key={f.id}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: '8px',
                          background: '#0b1021',
                          border: '2px solid #263566',
                          padding: '7px 10px',
                        }}
                      >
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontFamily: 'var(--font-pixel)', fontSize: '9px', color: '#f8fafc', overflowWrap: 'anywhere' }}>
                            @{f.username}
                          </div>
                          <div style={{ fontFamily: 'var(--font-pixel)', fontSize: '7px', color: badgeColor, marginTop: '3px' }}>
                            {badgeText}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="pixel-tab pixel-tab-sm"
                          disabled={isInRoom || isInvited || inviteBusyId === f.id}
                          style={{
                            borderColor: isInRoom ? '#64748b' : isInvited ? '#22c55e' : accentColor,
                            color: isInRoom ? '#94a3b8' : isInvited ? '#86efac' : accentColor,
                          }}
                          onClick={() => handleInviteFriend(f)}
                        >
                          {isInRoom
                            ? 'IN ROOM'
                            : isInvited
                              ? 'INVITED'
                              : inviteBusyId === f.id
                                ? '...'
                                : 'INVITE'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              );
            })()}
            {inviteNotice && (
              <div style={{ color: '#bae6fd', fontSize: '14px' }}>{inviteNotice}</div>
            )}
          </div>
        )}
        {error && (
          <div style={{ color: '#fecdd3', fontSize: '17px' }}>{error}</div>
        )}
      </div>
    );
  }

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: '16px',
        width: '100%',
        maxWidth: '500px',
      }}
    >
      <h2
        style={{
          fontFamily: 'var(--font-pixel)',
          fontSize: 'clamp(11px, 2.8vw, 13px)',
          color: accentColor,
          textAlign: 'center',
          lineHeight: 1.4,
        }}
      >
        {'\u{1F310}'} {gameTitle} ONLINE LOBBY
      </h2>

      <div
        style={{
          width: '100%',
          background: '#0b1021',
          border: `3px solid ${accentColor}`,
          padding: '14px',
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
          <span style={{ fontFamily: 'var(--font-pixel)', fontSize: '9px', color: '#facc15' }}>
            HOST ROOM ({'\u{1FA99}'} {entryCost} ON START)
          </span>
          <button
            type="button"
            className={`pixel-tab pixel-tab-sm ${isPublic ? 'active' : ''}`}
            onClick={() => setIsPublic((v) => !v)}
          >
            {isPublic ? 'PUBLIC' : 'PRIVATE'}
          </button>
        </div>
        <div
          style={{
            fontSize: '15px',
            lineHeight: 1.35,
            padding: '6px 10px',
            background: '#131b36',
            border: `2px solid ${isPublic ? '#22c55e' : '#facc15'}`,
            color: isPublic ? '#bbf7d0' : '#fef08a',
          }}
        >
          {isPublic
            ? `RANKED: Trophies, streaks${gameId === 'chess' ? ' & Elo' : ''} apply. Early resignations are unranked.`
            : `UNRANKED: Private room \u2014 0 trophies${gameId === 'chess' ? ', 0 Elo' : ''}, no streak change (1.00x refund to winner).`}
        </div>
        {renderCreateExtras ? renderCreateExtras() : null}
        <button
          type="button"
          className="pixel-btn"
          disabled={busy}
          style={{ '--card-color': accentColor }}
          onClick={handleCreate}
        >
          {busy ? 'CREATING...' : 'CREATE ONLINE ROOM'}
        </button>
      </div>

      <div
        style={{
          width: '100%',
          background: '#0b1021',
          border: '3px solid #334a8a',
          padding: '14px',
          display: 'flex',
          gap: '8px',
          flexWrap: 'wrap',
        }}
      >
        <input
          type="text"
          value={joinCode}
          onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
          placeholder="ROOM CODE"
          maxLength={6}
          style={{
            flex: 1,
            minWidth: '140px',
            padding: '10px 12px',
            background: '#131b36',
            border: '2px solid #334a8a',
            color: '#facc15',
            fontFamily: 'var(--font-pixel)',
            fontSize: '12px',
            letterSpacing: '2px',
            textTransform: 'uppercase',
          }}
        />
        <button
          type="button"
          className="pixel-tab"
          disabled={busy}
          style={{ borderColor: '#22d3ee', color: '#22d3ee' }}
          onClick={() => handleJoin(joinCode)}
        >
          JOIN
        </button>
      </div>

      <div
        style={{
          width: '100%',
          background: '#0b1021',
          border: '3px solid #263566',
          padding: '14px',
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontFamily: 'var(--font-pixel)', fontSize: '9px', color: '#22d3ee' }}>
            OPEN PUBLIC ROOMS ({publicRooms.length})
          </span>
          <button
            type="button"
            className="pixel-tab pixel-tab-sm"
            onClick={fetchOpenRooms}
          >
            REFRESH
          </button>
        </div>

        {loadingList ? (
          <div style={{ color: '#94a3b8', fontSize: '18px', textAlign: 'center', padding: '10px 0' }}>
            Checking open rooms...
          </div>
        ) : publicRooms.length === 0 ? (
          <div style={{ color: '#94a3b8', fontSize: '18px', textAlign: 'center', padding: '10px 0' }}>
            No open rooms yet. Create one above!
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            {publicRooms.map((room) => {
              const hostName = room.players?.[0]?.username || 'player';
              const isMine = room.host_id === currentUserId;
              const extraMeta = formatRoomMeta ? formatRoomMeta(room) : null;
              return (
                <div
                  key={room.code}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '10px',
                    flexWrap: 'wrap',
                    background: '#131b36',
                    border: '2px solid #263566',
                    padding: '10px 12px',
                  }}
                >
                  <div>
                    <div style={{ fontFamily: 'var(--font-pixel)', fontSize: '10px', color: '#f8fafc' }}>
                      @{hostName}
                    </div>
                    <div style={{ fontFamily: 'var(--font-pixel)', fontSize: '8px', color: '#facc15', marginTop: '4px', lineHeight: 1.4 }}>
                      CODE: {room.code} {'\u2022'} {'\u{1FA99}'} {room.entry_cost}
                      {extraMeta ? ` \u2022 ${extraMeta}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="pixel-tab pixel-tab-sm"
                    disabled={busy}
                    style={{ borderColor: accentColor, color: accentColor }}
                    onClick={() => handleJoin(room.code)}
                  >
                    {isMine ? 'REJOIN' : 'JOIN'}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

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

      <button type="button" className="pixel-tab" onClick={onBack}>
        {'\u2190'} BACK TO {gameTitle} MODES
      </button>
    </div>
  );
}