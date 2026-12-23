import { useState, useEffect, useCallback, useRef } from 'react';
import { saveLocalMatch, loadLocalMatch, clearLocalMatch } from '../../localMatchStorage';
import { supabase, isSupabaseConfigured } from '../../supabaseClient';
import OnlineLobby from '../../components/OnlineLobby';
import RoomChat from '../../components/RoomChat';
import { playSound } from '../../soundEngine';
import ResultModal from '../../components/ResultModal';
import { useRoomPresence } from '../../useRoomPresence';
import {
  PLAYER_SLOTS,
  SAFE_COORD_KEYS,
  START_COORD_COLORS,
  getTokenCoord,
  getStepSequence,
  getMovableTokens,
  applyTokenMove,
  chooseBestBotToken,
  getLudoRankings,
} from './ludoEngine';

const DICE_PIPS = {
  1: [4],
  2: [0, 8],
  3: [0, 4, 8],
  4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8],
  6: [0, 2, 3, 5, 6, 8],
};

function DiceFace({ value, rolling, color, onClick, disabled }) {
  const pips = DICE_PIPS[value] || [4];
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label="Roll dice"
      style={{
        width: '68px',
        height: '68px',
        background: '#f8fafc',
        border: `4px solid ${color}`,
        borderRadius: '10px',
        display: 'grid',
        gridTemplateColumns: 'repeat(3, 1fr)',
        gridTemplateRows: 'repeat(3, 1fr)',
        padding: '8px',
        gap: '4px',
        cursor: disabled ? 'default' : 'pointer',
        boxShadow: rolling ? `0 0 18px ${color}` : '0 5px 0 rgba(0,0,0,0.45)',
        transform: rolling ? 'rotate(12deg) scale(1.06)' : 'none',
        transition: 'transform 120ms ease',
        touchAction: 'manipulation',
      }}
    >
      {Array.from({ length: 9 }).map((_, idx) => (
        <span
          key={idx}
          style={{
            width: '100%',
            height: '100%',
            borderRadius: '50%',
            background: pips.includes(idx) ? '#0f172a' : 'transparent',
          }}
        />
      ))}
    </button>
  );
}

export default function LudoGame({
  onMatchEnd,
  onConsumeTicket,
  entryCost = 200,
  currentUserId: propUserId = null,
  initialRoom = null,
  onActiveRoomChange,
  onSyncWallet,
}) {
  const hasInitialOnline =
    initialRoom &&
    (initialRoom.status === 'waiting' || initialRoom.status === 'playing') &&
    !(
      propUserId &&
      Array.isArray(initialRoom.players) &&
      initialRoom.players.some((p) => p?.id === propUserId && p?.isBot)
    );
  const [initialLocal] = useState(() => {
    if (hasInitialOnline) return null;
    const saved = loadLocalMatch('ludo', propUserId);
    return saved?.phase === 'PLAYING' && Array.isArray(saved?.players) && saved.players.length >= 2
      ? saved
      : null;
  });

  const [phase, setPhase] = useState(() =>
    hasInitialOnline
      ? initialRoom.status === 'playing'
        ? 'PLAYING'
        : 'ONLINE_LOBBY'
      : initialLocal
        ? 'PLAYING'
        : 'SETUP'
  ); // SETUP | ONLINE_LOBBY | PLAYING | OVER
  const [mode, setMode] = useState(() => (hasInitialOnline ? 'online' : 'local')); // 'local' | 'online'
  const [playerCount, setPlayerCount] = useState(() => initialLocal?.playerCount || 2);
  const [configs, setConfigs] = useState(() =>
    initialLocal && Array.isArray(initialLocal.configs)
      ? initialLocal.configs
      : PLAYER_SLOTS.map((slot) => ({
          slotId: slot.id,
          name: slot.defaultName,
          color: slot.color,
          isBot: slot.id !== 0,
        }))
  );

  // Local state
  const [players, setPlayers] = useState(() => (initialLocal ? initialLocal.players : []));
  const [turnIdx, setTurnIdx] = useState(() =>
    initialLocal && Number.isInteger(initialLocal.turnIdx) ? initialLocal.turnIdx : 0
  );
  const [dice, setDice] = useState(() => (initialLocal ? (initialLocal.dice ?? null) : null));
  const [rolling, setRolling] = useState(false);
  const [animating, setAnimating] = useState(false);
  const [movableTokens, setMovableTokens] = useState(() =>
    initialLocal && Array.isArray(initialLocal.movableTokens) ? initialLocal.movableTokens : []
  );
  const [eventBanner, setEventBanner] = useState(() => initialLocal?.eventBanner || '');

  // Online multiplayer state
  const [fetchedUserId, setFetchedUserId] = useState(null);
  const currentUserId = propUserId ?? fetchedUserId;
  const [onlineRoom, setOnlineRoom] = useState(() => (hasInitialOnline ? initialRoom : null));
  const [seenInitialCode, setSeenInitialCode] = useState(() =>
    hasInitialOnline ? initialRoom.code : null
  );
  const [onlineBusy, setOnlineBusy] = useState(false);
  const [onlineError, setOnlineError] = useState('');
  const [clockTick, setClockTick] = useState(() => Date.now());

  if (
    !seenInitialCode &&
    phase === 'SETUP' &&
    initialRoom &&
    (initialRoom.status === 'waiting' || initialRoom.status === 'playing') &&
    !(
      currentUserId &&
      Array.isArray(initialRoom.players) &&
      initialRoom.players.some((p) => p?.id === currentUserId && p?.isBot)
    )
  ) {
    setSeenInitialCode(initialRoom.code);
    setOnlineRoom(initialRoom);
    setMode('online');
    setPhase(initialRoom.status === 'playing' ? 'PLAYING' : 'ONLINE_LOBBY');
  }

  const timersRef = useRef([]);
  const prevStatusRef = useRef(hasInitialOnline ? initialRoom.status : null);
  const prevMoveCountRef = useRef(hasInitialOnline ? Number(initialRoom?.state?.moveCount) || 0 : 0);
  const onActiveRoomChangeRef = useRef(onActiveRoomChange);
  const onSyncWalletRef = useRef(onSyncWallet);

  const clearTimers = () => {
    timersRef.current.forEach((id) => clearTimeout(id));
    timersRef.current = [];
  };

  useEffect(() => () => clearTimers(), []);

  useEffect(() => {
    prevStatusRef.current = onlineRoom?.status ?? null;
  }, [onlineRoom?.status]);

  useEffect(() => {
    if (mode === 'online') return;
    if (phase === 'PLAYING' && players.length >= 2) {
      saveLocalMatch('ludo', currentUserId, {
        phase,
        playerCount,
        configs,
        players,
        turnIdx,
        dice,
        movableTokens,
        eventBanner,
      });
    } else if (phase === 'OVER' || phase === 'SETUP') {
      clearLocalMatch('ludo', currentUserId);
    }
  }, [mode, phase, playerCount, configs, players, turnIdx, dice, movableTokens, eventBanner, currentUserId]);

  useEffect(() => {
    onActiveRoomChangeRef.current = onActiveRoomChange;
  }, [onActiveRoomChange]);

  useEffect(() => {
    onSyncWalletRef.current = onSyncWallet;
  }, [onSyncWallet]);

  useEffect(() => {
    if (propUserId || !isSupabaseConfigured || !supabase) return;
    supabase.auth.getUser().then(({ data }) => {
      setFetchedUserId(data?.user?.id ?? null);
    });
  }, [propUserId]);

  const currentUserIdRef = useRef(null);
  const botSteppingRef = useRef(false);

  const applyOnlineRoom = useCallback((updated) => {
    if (!updated) {
      prevStatusRef.current = null;
      prevMoveCountRef.current = 0;
      setOnlineRoom(null);
      onActiveRoomChangeRef.current?.(null);
      return;
    }

    const uid = currentUserIdRef.current;
    if (
      uid &&
      updated.status === 'waiting' &&
      Array.isArray(updated.players) &&
      !updated.players.some((p) => p?.id === uid)
    ) {
      prevStatusRef.current = null;
      prevMoveCountRef.current = 0;
      setOnlineRoom(null);
      onActiveRoomChangeRef.current?.(null);
      setPhase('ONLINE_LOBBY');
      onSyncWalletRef.current?.();
      return;
    }

    if (
      uid &&
      updated.status === 'playing' &&
      Array.isArray(updated.players) &&
      updated.players.some((p) => p?.id === uid && p?.isBot)
    ) {
      prevStatusRef.current = null;
      prevMoveCountRef.current = 0;
      setOnlineRoom(null);
      onActiveRoomChangeRef.current?.(null);
      setPhase('ONLINE_LOBBY');
      onSyncWalletRef.current?.();
      return;
    }

    const prev = prevStatusRef.current;
    const prevMoves = prevMoveCountRef.current;
    const nextMoves = Number(updated?.state?.moveCount) || 0;
    prevStatusRef.current = updated.status;
    prevMoveCountRef.current = nextMoves;

    setOnlineRoom(updated);
    onActiveRoomChangeRef.current?.(updated);

    if (updated.status === 'playing') {
      setMode('online');
      setPhase('PLAYING');
      if (prev !== 'playing') {
        onSyncWalletRef.current?.();
      } else if (nextMoves > prevMoves) {
        const banner = String(updated?.state?.eventBanner || '');
        if (banner.startsWith('CUT!') || banner.startsWith('HOME!')) {
          playSound('capture');
        } else if (
          (updated?.state?.dice !== null && updated?.state?.dice !== undefined) ||
          banner.includes('ROLLED')
        ) {
          playSound('dice');
        } else {
          playSound('move');
        }
      }
    } else if (updated.status === 'finished') {
      setMode('online');
      setPhase('OVER');
      if (prev !== 'finished') onSyncWalletRef.current?.();
    } else if (updated.status === 'cancelled') {
      prevStatusRef.current = null;
      prevMoveCountRef.current = 0;
      setOnlineRoom(null);
      onActiveRoomChangeRef.current?.(null);
      setPhase('ONLINE_LOBBY');
    }
  }, []);

  const callLudoServer = useCallback(
    async (payload) => {
      if (!supabase) return { ok: false, error: 'offline' };
      const body =
        payload.action === 'create'
          ? { ...payload, maxPlayers: payload.maxPlayers ?? playerCount }
          : payload;
      const { data, error } = await supabase.functions.invoke('ludo-server', {
        body,
      });
      if (error) return { ok: false, error: error.message || 'server_error' };
      return data || { ok: false, error: 'empty_response' };
    },
    [playerCount]
  );

  const onlineRoomCode = onlineRoom?.code ?? null;

  // Subscribe to active online room updates (and sync once on connect)
  useEffect(() => {
    if (!supabase || !onlineRoomCode) return undefined;

    let cancelled = false;
    const syncLatestRoom = async () => {
      const { data } = await supabase
        .from('game_rooms')
        .select('*')
        .eq('code', onlineRoomCode)
        .maybeSingle();
      if (!cancelled && data) {
        applyOnlineRoom(data);
      }
    };

    const channel = supabase
      .channel(`ludo-room-${onlineRoomCode}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'game_rooms',
          filter: `code=eq.${onlineRoomCode}`,
        },
        (payload) => {
          if (payload.new) applyOnlineRoom(payload.new);
        }
      )
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') {
          syncLatestRoom();
        }
      });

    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
    };
  }, [onlineRoomCode, applyOnlineRoom]);

  const activeSlots =
    playerCount === 2 ? [0, 2] : playerCount === 3 ? [0, 1, 2] : [0, 1, 2, 3];

  const isOnline = mode === 'online';
  const onlineState = onlineRoom?.state || {};

  useEffect(() => {
    currentUserIdRef.current = currentUserId;
  }, [currentUserId]);

  const activePlayers = isOnline
    ? (Array.isArray(onlineRoom?.players) ? onlineRoom.players : []).map((p) => ({
        ...p,
        slotId: Number(p.slotId) || 0,
        name: p.username || 'player',
        isBot: Boolean(p.isBot),
        tokens: Array.isArray(p.tokens) ? p.tokens : [-1, -1, -1, -1],
      }))
    : players;

  const activeTurnIdx = isOnline ? (Number(onlineState.turnIdx) || 0) : turnIdx;
  const activeDice = isOnline ? onlineState.dice : dice;
  const activeBanner = isOnline ? (onlineState.eventBanner || '') : eventBanner;
  const currentPlayer = activePlayers[activeTurnIdx];
  const myOnlineSeat = isOnline ? activePlayers.find((p) => p.id === currentUserId) : null;
  const myOnlineSeatId = myOnlineSeat?.id ?? null;
  const myOnlineSeatIsBot = Boolean(myOnlineSeat?.isBot);
  const currentPlayerIsBot = Boolean(currentPlayer?.isBot);
  const firstHumanOnlineId = isOnline
    ? (activePlayers.find((p) => !p.isBot)?.id ?? null)
    : null;
  const onlineMoveCount = Number(onlineState.moveCount) || 0;
  const onlineRoomStatus = onlineRoom?.status ?? null;
  const isMyOnlineTurn = isOnline && currentPlayer?.id === currentUserId && !currentPlayer?.isBot;
  const turnElapsedSec = isOnline && onlineState.turnStartedAt ? Math.max(0, Math.floor((clockTick - Date.parse(onlineState.turnStartedAt)) / 1000)) : 0;
  const secondsUntilTimeout = Math.max(0, 180 - turnElapsedSec);
  const presence = useRoomPresence({
    roomCode: onlineRoomCode,
    players: activePlayers,
    currentUserId,
    enabled:
      isOnline &&
      phase === 'PLAYING' &&
      onlineRoomStatus === 'playing' &&
      Boolean(myOnlineSeatId) &&
      !myOnlineSeatIsBot,
  });

  const onlineMovable =
    isOnline && isMyOnlineTurn && activeDice !== null && !onlineBusy
      ? getMovableTokens(currentPlayer.tokens, activeDice)
      : [];

  useEffect(() => {
    if (!isOnline || phase !== 'PLAYING') return undefined;
    const id = setInterval(() => setClockTick(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isOnline, phase]);

  const handleOnlineResign = async () => {
    if (!isOnline || !onlineRoomCode || onlineBusy || phase !== 'PLAYING') return;
    const msg =
      activePlayers.length > 2
        ? 'Are you sure you want to leave this match? A bot will take your seat in the last available place with no coin refund or trophies, and you will not be able to rejoin.'
        : 'Are you sure you want to resign? Your opponent wins immediately and you will not be able to rejoin this match.';
    if (!window.confirm(msg)) return;
    setOnlineBusy(true);
    setOnlineError('');
    const res = await callLudoServer({ action: 'resign', code: onlineRoomCode });
    setOnlineBusy(false);
    if (res?.ok) {
      if (res.room?.status === 'finished') {
        applyOnlineRoom(res.room);
      } else {
        prevStatusRef.current = null;
        prevMoveCountRef.current = 0;
        setOnlineRoom(null);
        onActiveRoomChangeRef.current?.(null);
        setPhase('ONLINE_LOBBY');
        onSyncWalletRef.current?.();
      }
    } else {
      setOnlineError(
        res?.error === 'account_banned'
          ? 'Your account has been suspended.'
          : 'Could not leave match.'
      );
    }
  };

  const handleClaimTimeout = async () => {
    if (!isOnline || !onlineRoomCode || onlineBusy || phase !== 'PLAYING') return;
    setOnlineBusy(true);
    setOnlineError('');
    const res = await callLudoServer({ action: 'claim_timeout', code: onlineRoomCode });
    setOnlineBusy(false);
    if (res?.ok) applyOnlineRoom(res.room);
    else setOnlineError(res?.error === 'account_banned' ? 'Your account has been suspended.' : 'Opponent still has time left.');
  };

  const handleClaimDisconnect = async () => {
    if (!isOnline || !onlineRoomCode || onlineBusy || phase !== 'PLAYING') return;
    setOnlineBusy(true);
    setOnlineError('');
    const res = await callLudoServer({ action: 'claim_disconnect', code: onlineRoomCode });
    setOnlineBusy(false);
    if (res?.ok) applyOnlineRoom(res.room);
    else if (res?.error === 'account_banned') setOnlineError('Your account has been suspended.');
    else if (res?.error === 'disconnect_grace_active' && Number.isFinite(res?.remaining_ms)) {
      setOnlineError(`Disconnect grace active (${Math.ceil(res.remaining_ms / 1000)}s left).`);
    } else setOnlineError('An opponent is still connected.');
  };

  useEffect(() => {
    if (
      !isOnline ||
      phase !== 'PLAYING' ||
      onlineRoomStatus !== 'playing' ||
      !onlineRoomCode ||
      !myOnlineSeatId ||
      myOnlineSeatIsBot ||
      !currentPlayerIsBot
    ) {
      return undefined;
    }

    let cancelled = false;
    const delayMs = currentUserId === firstHumanOnlineId ? 650 : 1800;
    const timerId = setTimeout(async () => {
      if (cancelled || botSteppingRef.current) return;
      botSteppingRef.current = true;
      try {
        const res = await callLudoServer({ action: 'bot_step', code: onlineRoomCode });
        if (cancelled) return;
        if (res?.ok && res.room) {
          applyOnlineRoom(res.room);
        } else if (res?.error === 'account_banned') {
          setOnlineError('Your account has been suspended.');
          onSyncWalletRef.current?.();
        }
      } finally {
        botSteppingRef.current = false;
      }
    }, delayMs);

    return () => {
      cancelled = true;
      clearTimeout(timerId);
    };
  }, [
    isOnline,
    phase,
    onlineRoomStatus,
    onlineRoomCode,
    myOnlineSeatId,
    myOnlineSeatIsBot,
    currentPlayerIsBot,
    currentUserId,
    firstHumanOnlineId,
    onlineMoveCount,
    callLudoServer,
    applyOnlineRoom,
  ]);

  const startGame = () => {
    if (mode === 'online') {
      setOnlineError('');
      setPhase('ONLINE_LOBBY');
      return;
    }
    const initialized = activeSlots.map((slotId) => {
      const cfg = configs[slotId];
      return {
        ...cfg,
        name: cfg.name.trim() || PLAYER_SLOTS[slotId].defaultName,
        tokens: [-1, -1, -1, -1],
      };
    });
    const humanCount = initialized.filter((p) => !p.isBot).length;
    const botCount = initialized.filter((p) => p.isBot).length;
    const matchMode =
      humanCount === 1 && botCount >= 1 ? `bot_${playerCount}p` : 'local_pvp';
    if (onConsumeTicket && !onConsumeTicket(matchMode)) return;
    clearTimers();
    setPlayers(initialized);
    setTurnIdx(0);
    setDice(null);
    setMovableTokens([]);
    setEventBanner('');
    setRolling(false);
    setAnimating(false);
    setPhase('PLAYING');
  };

  const commitTokenMove = useCallback(
    (currentPlayers, curTurnIdx, tokenIdx, rolledValue) => {
      const actor = currentPlayers[curTurnIdx];
      const fromStep = actor.tokens[tokenIdx];
      const seq = getStepSequence(fromStep, rolledValue);
      const { nextPlayers, captured, capturedNames, reachedHome, won, extraTurn } =
        applyTokenMove(currentPlayers, curTurnIdx, tokenIdx, rolledValue);

      setAnimating(true);
      setMovableTokens([]);

      seq.forEach((stepVal, i) => {
        const id = setTimeout(() => {
          setPlayers((prev) =>
            prev.map((p, pIdx) => {
              if (pIdx !== curTurnIdx) return p;
              const updated = [...p.tokens];
              updated[tokenIdx] = stepVal;
              return { ...p, tokens: updated };
            })
          );
        }, i * 110);
        timersRef.current.push(id);
      });

      const doneId = setTimeout(() => {
        setPlayers(nextPlayers);
        setAnimating(false);
        setDice(null);

        if (reachedHome) setEventBanner(`HOME! ${actor.name} SCORED A TOKEN`);
        else if (captured) setEventBanner(`CUT! ${actor.name} CAPTURED ${capturedNames.join(', ')}`);
        else if (extraTurn) setEventBanner(`EXTRA TURN FOR ${actor.name}`);
        else setEventBanner('');

        if (won) {
          setPhase('OVER');
          onMatchEnd?.(!actor.isBot);
        } else {
          playSound(captured || reachedHome ? 'capture' : 'move');
          if (!extraTurn) {
            setTurnIdx((curTurnIdx + 1) % nextPlayers.length);
          }
        }
      }, seq.length * 110 + 90);
      timersRef.current.push(doneId);
    },
    [onMatchEnd]
  );

  const handleRollDice = useCallback(async () => {
    if (phase !== 'PLAYING') return;

    if (isOnline) {
      if (!onlineRoomCode || !isMyOnlineTurn || activeDice !== null || onlineBusy) return;
      setOnlineBusy(true);
      setOnlineError('');
      setRolling(true);
      const res = await callLudoServer({ action: 'roll', code: onlineRoomCode });
      setRolling(false);
      setOnlineBusy(false);
      if (!res?.ok) {
        if (res?.error === 'account_banned') {
          setOnlineError('Your account has been suspended.');
          onSyncWalletRef.current?.();
          return;
        }
        setOnlineError('Could not roll dice. Please retry.');
        return;
      }
      applyOnlineRoom(res.room);
      return;
    }

    const localCurrent = players[turnIdx];
    if (!localCurrent || rolling || animating || dice !== null) return;
    setRolling(true);
    playSound('dice');
    const rolled = Math.floor(Math.random() * 6) + 1;

    const id = setTimeout(() => {
      setRolling(false);
      setDice(rolled);
      const movable = getMovableTokens(localCurrent.tokens, rolled);

      if (movable.length === 0) {
        setEventBanner(`${localCurrent.name} ROLLED ${rolled} \u2014 NO MOVES`);
        const nextId = setTimeout(() => {
          setDice(null);
          setTurnIdx((prev) => (prev + 1) % players.length);
        }, 700);
        timersRef.current.push(nextId);
      } else if (localCurrent.isBot) {
        const pick = chooseBestBotToken(players, turnIdx, movable, rolled);
        const botId = setTimeout(() => {
          commitTokenMove(players, turnIdx, pick, rolled);
        }, 450);
        timersRef.current.push(botId);
      } else {
        setMovableTokens(movable);
      }
    }, 360);
    timersRef.current.push(id);
  }, [
    phase,
    isOnline,
    onlineRoomCode,
    isMyOnlineTurn,
    activeDice,
    onlineBusy,
    callLudoServer,
    applyOnlineRoom,
    rolling,
    animating,
    dice,
    players,
    turnIdx,
    commitTokenMove,
  ]);

  const handleOnlineTokenClick = async (tokenIdx) => {
    if (!isOnline || !onlineRoomCode || !isMyOnlineTurn || onlineBusy) return;
    if (!onlineMovable.includes(tokenIdx)) return;
    setOnlineBusy(true);
    setOnlineError('');
    const res = await callLudoServer({
      action: 'move',
      code: onlineRoomCode,
      tokenIdx,
    });
    setOnlineBusy(false);
    if (!res?.ok) {
      if (res?.error === 'account_banned') {
        setOnlineError('Your account has been suspended.');
        onSyncWalletRef.current?.();
        return;
      }
      setOnlineError('Move rejected by server.');
      return;
    }
    applyOnlineRoom(res.room);
  };

  useEffect(() => {
    if (isOnline || phase !== 'PLAYING' || players.length === 0) return;
    const cur = players[turnIdx];
    if (!cur.isBot || rolling || animating || dice !== null) return;

    const id = setTimeout(() => {
      handleRollDice();
    }, 550);
    timersRef.current.push(id);
  }, [isOnline, phase, players, turnIdx, rolling, animating, dice, handleRollDice]);

  if (phase === 'ONLINE_LOBBY') {
    return (
      <OnlineLobby
        gameId="ludo"
        gameTitle="LUDO"
        entryCost={entryCost}
        accentColor="#3b82f6"
        currentUserId={currentUserId}
        activeRoom={onlineRoom}
        onRoomChange={(room) => applyOnlineRoom(room)}
        onCallServer={callLudoServer}
        onSyncWallet={onSyncWallet}
        onBack={() => {
          prevStatusRef.current = null;
          setOnlineRoom(null);
          setPhase('SETUP');
        }}
      />
    );
  }

  if (phase === 'SETUP') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '18px', width: '100%', maxWidth: '500px' }}>
        <h2 style={{ fontFamily: 'var(--font-pixel)', fontSize: 'clamp(12px, 3vw, 14px)', color: '#3b82f6', textAlign: 'center' }}>
          LUDO MATCH SETUP
        </h2>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
          <button
            type="button"
            className={`pixel-tab ${mode === 'local' ? 'active' : ''}`}
            style={{ touchAction: 'manipulation' }}
            onClick={() => setMode('local')}
          >
            {'\u{1F465}'} LOCAL / BOTS
          </button>
          {isSupabaseConfigured && (
            <button
              type="button"
              className={`pixel-tab ${mode === 'online' ? 'active' : ''}`}
              style={{
                touchAction: 'manipulation',
                borderColor: '#22d3ee',
                color: mode === 'online' ? '#facc15' : '#22d3ee',
              }}
              onClick={() => setMode('online')}
            >
              {'\u{1F310}'} ONLINE PVP
            </button>
          )}
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
          {[2, 3, 4].map((cnt) => (
            <button
              key={cnt}
              type="button"
              className={`pixel-tab ${playerCount === cnt ? 'active' : ''}`}
              style={{ touchAction: 'manipulation' }}
              onClick={() => setPlayerCount(cnt)}
            >
              {cnt} PLAYERS
            </button>
          ))}
        </div>

        {mode === 'local' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', width: '100%' }}>
            {activeSlots.map((slotId) => {
              const cfg = configs[slotId];
              return (
                <div
                  key={slotId}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: '8px',
                    background: '#0b1021',
                    border: `3px solid ${cfg.color}`,
                    padding: '10px',
                  }}
                >
                  <span style={{ width: '14px', height: '14px', background: cfg.color, flexShrink: 0 }} />
                  <input
                    value={cfg.name}
                    maxLength={12}
                    onChange={(e) =>
                      setConfigs((prev) =>
                        prev.map((c, i) => (i === slotId ? { ...c, name: e.target.value } : c))
                      )
                    }
                    style={{
                      flex: 1,
                      minWidth: '100px',
                      background: '#131b36',
                      color: '#fff',
                      border: '2px solid #334a8a',
                      padding: '6px 10px',
                      fontFamily: 'var(--font-body)',
                      fontSize: '20px',
                    }}
                  />
                  <button
                    type="button"
                    className={`pixel-tab ${cfg.isBot ? 'active' : ''}`}
                    style={{ padding: '8px 10px', touchAction: 'manipulation' }}
                    onClick={() =>
                      setConfigs((prev) =>
                        prev.map((c, i) => (i === slotId ? { ...c, isBot: !c.isBot } : c))
                      )
                    }
                  >
                    {cfg.isBot ? '\u{1F916} BOT' : '\u{1F464} HUMAN'}
                  </button>
                </div>
              );
            })}
          </div>
        )}

        <button
          type="button"
          className="pixel-btn"
          style={{
            '--card-color': mode === 'online' ? '#22d3ee' : '#3b82f6',
            touchAction: 'manipulation',
          }}
          onClick={startGame}
        >
          {mode === 'online' ? 'OPEN ONLINE LOBBY' : 'START LUDO MATCH'}
        </button>
      </div>
    );
  }

  const tokensByCoord = new Map();
  activePlayers.forEach((p, pIdx) => {
    p.tokens.forEach((step, tIdx) => {
      if (step === 56) return;
      const [r, c] = getTokenCoord(p.slotId, step, tIdx);
      const key = `${r}-${c}`;
      const list = tokensByCoord.get(key) || [];
      list.push({ pIdx, tIdx, color: p.color, name: p.name });
      tokensByCoord.set(key, list);
    });
  });

  const rankings = getLudoRankings(activePlayers);
  const settlement = onlineState.settlement;
  const onlineWon =
    isOnline && onlineRoom?.winner_id && onlineRoom.winner_id === currentUserId;
  const myTrophyChange = settlement?.trophy_changes?.[currentUserId];
  const formatOnlineTrophy = (change, fallback = 0) => {
    const delta =
      typeof change?.delta === 'number' && Number.isFinite(change.delta)
        ? change.delta
        : fallback;
    const unit = Math.abs(delta) === 1 ? 'TROPHY' : 'TROPHIES';
    if (delta > 0) return `\u{1F3C6} +${delta} ${unit}`;
    if (delta < 0) return `\u{1F3C6} ${delta} ${unit}`;
    return change?.total === 0 ? '\u{1F3C6} 0 TROPHIES (FLOOR)' : '\u{1F3C6} 0 TROPHIES';
  };
  const unrankedTag =
    settlement?.ranked === false
      ? settlement.unranked_reason === 'early_resign'
        ? 'UNRANKED (EARLY RESIGN)'
        : 'UNRANKED (PRIVATE ROOM)'
      : '';
  const resultSubtitle = isOnline
    ? onlineWon
      ? [
          onlineState.result?.reason || '',
          unrankedTag,
          settlement?.ranked === false
            ? `REFUNDED ${settlement?.payout || 0} COINS`
            : `+${settlement?.payout || 0} COINS`,
          settlement?.ranked === false
            ? '\u{1F3C6} 0 TROPHIES'
            : formatOnlineTrophy(myTrophyChange, settlement?.trophies || 0),
        ]
          .filter(Boolean)
          .join(' \u2022 ')
      : [
          onlineState.result?.reason || 'DEFEAT',
          unrankedTag,
          settlement?.ranked === false
            ? '\u{1F3C6} 0 TROPHIES'
            : myTrophyChange
              ? formatOnlineTrophy(myTrophyChange, 0)
              : '',
        ]
          .filter(Boolean)
          .join(' \u2022 ')
    : `${rankings[0]?.name} TAKES 1ST PLACE!`;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '14px', width: '100%' }}>
      {isOnline && onlineRoom && (
        <div
          style={{
            fontFamily: 'var(--font-pixel)',
            fontSize: '9px',
            color: '#22d3ee',
            background: '#0b1021',
            border: '2px solid #22d3ee',
            padding: '6px 12px',
          }}
        >
          ROOM {onlineRoom.code} {'\u2022'} {activePlayers.length} PLAYERS
        </div>
      )}

      <div style={{ display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap', justifyContent: 'center' }}>
        <DiceFace
          value={activeDice}
          rolling={rolling || onlineBusy}
          color={currentPlayer?.color || '#3b82f6'}
          disabled={
            phase !== 'PLAYING' ||
            rolling ||
            animating ||
            onlineBusy ||
            activeDice !== null ||
            (isOnline ? !isMyOnlineTurn : currentPlayer?.isBot)
          }
          onClick={handleRollDice}
        />
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
          <div style={{ fontFamily: 'var(--font-pixel)', fontSize: 'clamp(9px, 2.5vw, 11px)', color: currentPlayer?.color }}>
            {onlineBusy
              ? 'SYNCING...'
              : currentPlayer?.isBot
                ? `\u{1F916} ${currentPlayer.name}'S TURN`
                : isOnline
                  ? isMyOnlineTurn
                    ? activeDice === null
                      ? 'YOUR TURN \u2014 ROLL DICE'
                      : `ROLLED ${activeDice} \u2014 TAP A GLOWING TOKEN`
                    : `WAITING FOR @${currentPlayer?.name}...`
                  : `${currentPlayer?.name}'S TURN`}
          </div>
          <div style={{ color: '#cbd5e1', fontSize: 'clamp(16px, 3.6vw, 20px)', minHeight: '24px' }}>
            {activeBanner || (activeDice ? `Rolled ${activeDice} \u2014 pick a glowing token` : 'Tap the dice to roll')}
          </div>
        </div>
      </div>

      {isOnline && phase === 'PLAYING' && presence.disconnectedOpponents.length > 0 && (
        <div
          style={{
            width: '100%',
            maxWidth: '480px',
            background: '#451a03',
            border: '2px solid #facc15',
            color: '#fef08a',
            fontFamily: 'var(--font-pixel)',
            fontSize: '8px',
            lineHeight: 1.5,
            padding: '8px 10px',
            textAlign: 'center',
          }}
        >
          {'\u26A0\uFE0F'} {presence.disconnectedOpponents.map((d) => `@${d.username}`).join(', ')} DISCONNECTED {'\u2022'}{' '}
          {presence.canClaimDisconnect
            ? 'WIN READY TO CLAIM'
            : activePlayers.length === 2
              ? `CLAIM WIN IN ${presence.claimRemainingSec}s`
              : 'WAITING FOR ALL OPPONENTS'}
        </div>
      )}

      {onlineError && (
        <div style={{ color: '#fecdd3', fontFamily: 'var(--font-pixel)', fontSize: '9px' }}>
          {onlineError}
        </div>
      )}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(15, minmax(0, 1fr))',
          gridTemplateRows: 'repeat(15, minmax(0, 1fr))',
          width: '100%',
          maxWidth: '480px',
          aspectRatio: '1 / 1',
          background: '#0b1021',
          border: `4px solid ${isOnline ? '#22d3ee' : '#3b82f6'}`,
          boxShadow: '0 8px 0 rgba(0,0,0,0.55)',
          touchAction: 'manipulation',
        }}
      >
        {Array.from({ length: 15 }).map((_, r) =>
          Array.from({ length: 15 }).map((__, c) => {
            const key = `${r}-${c}`;
            const inYard =
              (r < 6 && c < 6) ||
              (r < 6 && c > 8) ||
              (r > 8 && c > 8) ||
              (r > 8 && c < 6);
            const inCenter = r >= 6 && r <= 8 && c >= 6 && c <= 8;

            let bg = '#131b36';
            if (r < 6 && c < 6) bg = '#f43f5e33';
            else if (r < 6 && c > 8) bg = '#22c55e33';
            else if (r > 8 && c > 8) bg = '#facc1533';
            else if (r > 8 && c < 6) bg = '#3b82f633';
            else if (inCenter) bg = '#1e293b';
            else if (r === 7 && c >= 1 && c <= 5) bg = '#f43f5e';
            else if (c === 7 && r >= 1 && r <= 5) bg = '#22c55e';
            else if (r === 7 && c >= 9 && c <= 13) bg = '#facc15';
            else if (c === 7 && r >= 9 && r <= 13) bg = '#3b82f6';
            else if (START_COORD_COLORS[key]) bg = `${START_COORD_COLORS[key]}66`;

            const cellTokens = tokensByCoord.get(key) || [];

            return (
              <div
                key={key}
                style={{
                  border: inYard ? 'none' : '1px solid rgba(148,163,184,0.2)',
                  background: bg,
                  position: 'relative',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  minWidth: 0,
                  minHeight: 0,
                }}
              >
                {SAFE_COORD_KEYS.has(key) && cellTokens.length === 0 && (
                  <span style={{ fontSize: 'clamp(7px, 2vw, 11px)', color: '#f8fafc', opacity: 0.75, pointerEvents: 'none' }}>
                    {'\u2605'}
                  </span>
                )}
                {cellTokens.map((tok) => {
                  const isLocalMovable =
                    !isOnline && tok.pIdx === turnIdx && movableTokens.includes(tok.tIdx);
                  const isRemoteMovable =
                    isOnline && tok.pIdx === activeTurnIdx && onlineMovable.includes(tok.tIdx);
                  const canMove = isLocalMovable || isRemoteMovable;
                  return (
                    <button
                      key={`${tok.pIdx}-${tok.tIdx}`}
                      type="button"
                      disabled={!canMove}
                      onClick={() => {
                        if (isOnline) {
                          handleOnlineTokenClick(tok.tIdx);
                        } else {
                          commitTokenMove(players, turnIdx, tok.tIdx, dice);
                        }
                      }}
                      aria-label={`${tok.name} token ${tok.tIdx + 1}`}
                      style={{
                        width: '78%',
                        height: '78%',
                        borderRadius: '50%',
                        background: tok.color,
                        border: canMove ? '2px solid #ffffff' : '2px solid #0b1021',
                        boxShadow: canMove ? '0 0 8px #ffffff' : 'none',
                        cursor: canMove ? 'pointer' : 'default',
                        padding: 0,
                        touchAction: 'manipulation',
                      }}
                    />
                  );
                })}
              </div>
            );
          })
        )}
      </div>

      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
        {activePlayers.map((p, idx) => (
          <div
            key={idx}
            style={{
              padding: '6px 10px',
              background: '#0b1021',
              border: `2px solid ${p.color}`,
              fontFamily: 'var(--font-pixel)',
              fontSize: 'clamp(7px, 2vw, 9px)',
              color: p.color,
            }}
          >
            {isOnline ? `${p.isBot ? '\u{1F916} ' : ''}@${p.name}` : p.name}: {p.tokens.filter((t) => t === 56).length}/4
            {isOnline && p.leftReason === 'suspended' ? ' (BANNED)' : isOnline && p.leftReason === 'left' ? ' (BOT)' : ''}
          </div>
        ))}
      </div>

      {isOnline && phase === 'PLAYING' && (
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
          {!isMyOnlineTurn && !currentPlayerIsBot && secondsUntilTimeout === 0 && (
            <button
              type="button"
              className="pixel-tab"
              style={{ borderColor: '#facc15', color: '#facc15' }}
              onClick={handleClaimTimeout}
              disabled={onlineBusy}
            >
              CLAIM WIN (TIMEOUT)
            </button>
          )}
          {presence.canClaimDisconnect && (
            <button
              type="button"
              className="pixel-tab"
              style={{ borderColor: '#facc15', color: '#facc15' }}
              onClick={handleClaimDisconnect}
              disabled={onlineBusy}
            >
              CLAIM WIN (DISCONNECTED)
            </button>
          )}
          {myOnlineSeat && !myOnlineSeat.isBot && (
            <button
              type="button"
              className="pixel-tab"
              style={{ borderColor: '#f43f5e', color: '#fecdd3' }}
              onClick={handleOnlineResign}
              disabled={onlineBusy}
            >
              {activePlayers.length === 2 ? '\u{1F3F3}\uFE0F RESIGN' : '\u{1F6AA} LEAVE'}
            </button>
          )}
        </div>
      )}

      {phase === 'OVER' && (
        <ResultModal
          type="multi"
          title="LUDO COMPLETE!"
          subtitle={resultSubtitle}
          rankings={rankings}
          accentColor="#3b82f6"
          onPlayAgain={
            isOnline
              ? () => {
                  prevStatusRef.current = null;
                  setOnlineRoom(null);
                  setPhase('ONLINE_LOBBY');
                }
              : startGame
          }
          secondaryLabel="CHANGE SETUP"
          onSecondary={() => {
            prevStatusRef.current = null;
            setOnlineRoom(null);
            setPhase('SETUP');
          }}
        />
      )}
      {isOnline && onlineRoomCode && (
        <RoomChat
          key={onlineRoomCode}
          roomCode={onlineRoomCode}
          currentUserId={currentUserId}
          accentColor="#3b82f6"
          onSyncWallet={onSyncWallet}
        />
      )}
    </div>
  );
}