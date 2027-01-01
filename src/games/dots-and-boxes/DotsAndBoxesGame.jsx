import { makeTrackedRng, createCloudStateSaver } from '../../cloudSave';
import { useState, useEffect, useCallback, useRef } from 'react';
import { saveLocalMatch, loadLocalMatch, clearLocalMatch } from '../../localMatchStorage';
import { supabase, isSupabaseConfigured } from '../../supabaseClient';
import OnlineLobby from '../../components/OnlineLobby';
import RoomChat from '../../components/RoomChat';
import { playSound } from '../../soundEngine';
import ResultModal from '../../components/ResultModal';
import { useRoomPresence } from '../../useRoomPresence';
import {
  DEFAULT_PLAYERS,
  BOARD_SIZES,
  createBoardState,
  applyLineMove,
  chooseDotsBotMove,
  getDotsRankings,
} from './dotsEngine';

export default function DotsAndBoxesGame({
  onMatchEnd,
  onStartSession,
  onSoloServerAction = null,
  entryCost = 150,
  currentUserId: propUserId = null,
  initialRoom = null,
  onActiveRoomChange,
  onSyncWallet,
  isGuest = false,
  resumeData = null,
}) {
  const hasInitialOnline =
    initialRoom && (initialRoom.status === 'waiting' || initialRoom.status === 'playing');
  const initCloud =
    !hasInitialOnline &&
    resumeData?.ticketId &&
    resumeData?.clientState?.phase === 'PLAYING' &&
    Array.isArray(resumeData.clientState.players) &&
    resumeData.clientState.board
      ? resumeData.clientState
      : null;
  const initSeed = !hasInitialOnline && resumeData?.resumeState?.seed ? resumeData.resumeState.seed : null;
  const initRngCalls = initCloud ? Math.max(0, Math.floor(Number(initCloud.rngCalls) || 0)) : 0;
  const [initialLocal] = useState(() => {
    if (hasInitialOnline) return null;
    if (initCloud) return initCloud;
    const saved = loadLocalMatch('dots-and-boxes', propUserId);
    return saved?.phase === 'PLAYING' ? saved : null;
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
  const [sizeIdx, setSizeIdx] = useState(() =>
    initialLocal && Number.isInteger(initialLocal.sizeIdx) ? initialLocal.sizeIdx : 0
  );
  const [configs, setConfigs] = useState(DEFAULT_PLAYERS);

  const selectedSize = BOARD_SIZES[sizeIdx];
  const gridSize = selectedSize.size;

  // Local state
  const [players, setPlayers] = useState(() =>
    initialLocal && Array.isArray(initialLocal.players) ? initialLocal.players : []
  );
  const [board, setBoard] = useState(() =>
    initialLocal?.board ? initialLocal.board : createBoardState(BOARD_SIZES[0].size)
  );
  const [turnIdx, setTurnIdx] = useState(() =>
    initialLocal && Number.isInteger(initialLocal.turnIdx) ? initialLocal.turnIdx : 0
  );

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
    (initialRoom.status === 'waiting' || initialRoom.status === 'playing')
  ) {
    setSeenInitialCode(initialRoom.code);
    setOnlineRoom(initialRoom);
    setMode('online');
    setPhase(initialRoom.status === 'playing' ? 'PLAYING' : 'ONLINE_LOBBY');
  }

  const prevStatusRef = useRef(hasInitialOnline ? initialRoom.status : null);
  const prevMoveCountRef = useRef(hasInitialOnline ? Number(initialRoom?.state?.moveCount) || 0 : 0);
  const prevScoreTotalRef = useRef(hasInitialOnline && Array.isArray(initialRoom?.players) ? initialRoom.players.reduce((s, p) => s + (Number(p.score) || 0), 0) : 0);
  const onActiveRoomChangeRef = useRef(onActiveRoomChange);
  const onSyncWalletRef = useRef(onSyncWallet);
  const botRngRef = useRef(Math.random);
  const botRngCallsRef = useRef(initRngCalls);
  const ticketIdRef = useRef(initCloud ? resumeData.ticketId : null);
  const saverRef = useRef(null);
  const localMoveLogRef = useRef(initCloud && Array.isArray(initCloud.moveLog) ? initCloud.moveLog : []);
  const hydratedRngRef = useRef(false);

  useEffect(() => {
    if (hydratedRngRef.current) return;
    hydratedRngRef.current = true;
    if (initCloud && initSeed) {
      botRngRef.current = makeTrackedRng(initSeed, initRngCalls, botRngCallsRef);
    }
  }, [initCloud, initSeed, initRngCalls]);

  useEffect(() => {
    const saver = createCloudStateSaver(
      isGuest ? null : onSoloServerAction,
      () => ticketIdRef.current,
      { debounceMs: 350 }
    );
    saverRef.current = saver;
    const onVis = () => {
      if (document.visibilityState === 'hidden') saver.flush();
    };
    const onHide = () => saver.flush();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', onHide);
      saver.flush();
      saverRef.current = null;
    };
  }, [onSoloServerAction, isGuest]);

  useEffect(() => {
    prevStatusRef.current = onlineRoom?.status ?? null;
  }, [onlineRoom?.status]);

  useEffect(() => {
    onActiveRoomChangeRef.current = onActiveRoomChange;
  }, [onActiveRoomChange]);

  useEffect(() => {
    onSyncWalletRef.current = onSyncWallet;
  }, [onSyncWallet]);

  useEffect(() => {
    if (mode === 'online') return;
    if (phase === 'PLAYING') {
      const snap = {
        phase,
        playerCount,
        sizeIdx,
        players,
        board,
        turnIdx,
        moveLog: localMoveLogRef.current,
        rngCalls: botRngCallsRef.current,
      };
      saveLocalMatch('dots-and-boxes', currentUserId, snap);
      if (ticketIdRef.current) {
        saverRef.current?.schedule(snap);
      }
    } else if (phase === 'OVER' || phase === 'SETUP') {
      clearLocalMatch('dots-and-boxes', currentUserId);
    }
  }, [mode, phase, playerCount, sizeIdx, players, board, turnIdx, currentUserId]);

  useEffect(() => {
    if (propUserId || !isSupabaseConfigured || !supabase) return;
    supabase.auth.getUser().then(({ data }) => {
      setFetchedUserId(data?.user?.id ?? null);
    });
  }, [propUserId]);

  const currentUserIdRef = useRef(null);

  const applyOnlineRoom = useCallback((updated) => {
    if (!updated) {
      prevStatusRef.current = null;
      prevMoveCountRef.current = 0;
      prevScoreTotalRef.current = 0;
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
      prevScoreTotalRef.current = 0;
      setOnlineRoom(null);
      onActiveRoomChangeRef.current?.(null);
      setPhase('ONLINE_LOBBY');
      onSyncWalletRef.current?.();
      return;
    }

    const prev = prevStatusRef.current;
    const prevMoves = prevMoveCountRef.current;
    const prevScore = prevScoreTotalRef.current;
    const nextMoves = Number(updated?.state?.moveCount) || 0;
    const nextScore = Array.isArray(updated?.players)
      ? updated.players.reduce((sum, p) => sum + (Number(p.score) || 0), 0)
      : 0;

    prevStatusRef.current = updated.status;
    prevMoveCountRef.current = nextMoves;
    prevScoreTotalRef.current = nextScore;

    setOnlineRoom(updated);
    onActiveRoomChangeRef.current?.(updated);

    if (updated.status === 'playing') {
      setMode('online');
      setPhase('PLAYING');
      if (prev !== 'playing') {
        onSyncWalletRef.current?.();
      } else if (nextMoves > prevMoves) {
        playSound(nextScore > prevScore ? 'capture' : 'move');
      }
    } else if (updated.status === 'finished') {
      setMode('online');
      setPhase('OVER');
      if (prev !== 'finished') onSyncWalletRef.current?.();
    } else if (updated.status === 'cancelled') {
      prevStatusRef.current = null;
      prevMoveCountRef.current = 0;
      prevScoreTotalRef.current = 0;
      setOnlineRoom(null);
      onActiveRoomChangeRef.current?.(null);
      setPhase('ONLINE_LOBBY');
    }
  }, []);

  const callDotsServer = useCallback(
    async (payload) => {
      if (!supabase) return { ok: false, error: 'offline' };
      const body =
        payload.action === 'create'
          ? { ...payload, gridSize: payload.gridSize ?? gridSize }
          : payload;
      const { data, error } = await supabase.functions.invoke('dots-server', {
        body,
      });
      if (error) return { ok: false, error: error.message || 'server_error' };
      return data || { ok: false, error: 'empty_response' };
    },
    [gridSize]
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
      .channel(`dots-room-${onlineRoomCode}`)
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

  useEffect(() => {
    currentUserIdRef.current = currentUserId;
  }, [currentUserId]);

  const isOnline = mode === 'online';
  const onlineState = onlineRoom?.state || {};
  const activeGridSize = isOnline ? (Number(onlineState.gridSize) || 5) : gridSize;
  const activeSizeCfg =
    BOARD_SIZES.find((s) => s.size === activeGridSize) || BOARD_SIZES[0];

  const activePlayers = isOnline
    ? (Array.isArray(onlineRoom?.players) ? onlineRoom.players : []).map((p) => ({
        ...p,
        name: p.username || 'player',
        isBot: false,
        score: Number(p.score) || 0,
      }))
    : players;

  const activeBoard = isOnline
    ? (onlineState.board || createBoardState(activeGridSize))
    : board;

  const activeTurnIdx = isOnline ? (Number(onlineState.turnIdx) || 0) : turnIdx;
  const currentPlayer = activePlayers[activeTurnIdx];
  const isMyOnlineTurn = isOnline && currentPlayer?.id === currentUserId;
  const turnElapsedSec = isOnline && onlineState.turnStartedAt ? Math.max(0, Math.floor((clockTick - Date.parse(onlineState.turnStartedAt)) / 1000)) : 0;
  const secondsUntilTimeout = Math.max(0, 180 - turnElapsedSec);
  const presence = useRoomPresence({
    roomCode: onlineRoomCode,
    players: activePlayers,
    currentUserId,
    enabled: isOnline && phase === 'PLAYING' && onlineRoom?.status === 'playing',
  });

  useEffect(() => {
    if (!isOnline || phase !== 'PLAYING') return undefined;
    const id = setInterval(() => setClockTick(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isOnline, phase]);

  const handleOnlineResign = async () => {
    if (!isOnline || !onlineRoomCode || onlineBusy || phase !== 'PLAYING') return;
    if (
      !window.confirm(
        'Are you sure you want to resign? Your opponent wins immediately and you will not be able to rejoin this match.'
      )
    ) {
      return;
    }
    setOnlineBusy(true);
    setOnlineError('');
    const res = await callDotsServer({ action: 'resign', code: onlineRoomCode });
    setOnlineBusy(false);
    if (res?.ok) applyOnlineRoom(res.room);
    else setOnlineError(res?.error === 'account_banned' ? 'Your account has been suspended.' : 'Could not resign. Please retry.');
  };

  const handleClaimTimeout = async () => {
    if (!isOnline || !onlineRoomCode || onlineBusy || phase !== 'PLAYING') return;
    setOnlineBusy(true);
    setOnlineError('');
    const res = await callDotsServer({ action: 'claim_timeout', code: onlineRoomCode });
    setOnlineBusy(false);
    if (res?.ok) applyOnlineRoom(res.room);
    else setOnlineError(res?.error === 'account_banned' ? 'Your account has been suspended.' : 'Opponent still has time left.');
  };

  const handleClaimDisconnect = async () => {
    if (!isOnline || !onlineRoomCode || onlineBusy || phase !== 'PLAYING') return;
    setOnlineBusy(true);
    setOnlineError('');
    const res = await callDotsServer({ action: 'claim_disconnect', code: onlineRoomCode });
    setOnlineBusy(false);
    if (res?.ok) applyOnlineRoom(res.room);
    else if (res?.error === 'account_banned') setOnlineError('Your account has been suspended.');
    else if (res?.error === 'disconnect_grace_active' && Number.isFinite(res?.remaining_ms)) {
      setOnlineError(`Disconnect grace active (${Math.ceil(res.remaining_ms / 1000)}s left).`);
    } else setOnlineError('Opponent is still connected.');
  };

  const startGame = async () => {
    if (mode === 'online') {
      setOnlineError('');
      setPhase('ONLINE_LOBBY');
      return;
    }
    const active = configs.slice(0, playerCount).map((p, i) => ({
      ...p,
      name: p.name.trim() || `PLAYER ${i + 1}`,
      score: 0,
    }));
    const humanCount = active.filter((p) => !p.isBot).length;
    const botCount = active.filter((p) => p.isBot).length;
    const matchMode =
      humanCount === 1 && botCount >= 1 ? `bot_${playerCount}p` : 'local_pvp';
    let rng = Math.random;
    saverRef.current?.reset();
    ticketIdRef.current = null;
    botRngCallsRef.current = 0;
    if (onStartSession) {
      const res = await onStartSession(matchMode, {
        gridSize,
        playerCount,
        botMask: active.map((p) => Boolean(p.isBot)),
      });
      if (!res?.ok) return;
      ticketIdRef.current = res.ticketId || null;
      if (res.seed) rng = makeTrackedRng(res.seed, 0, botRngCallsRef);
    }
    botRngRef.current = rng;
    localMoveLogRef.current = [];
    setPlayers(active);
    setBoard(createBoardState(gridSize));
    setTurnIdx(0);
    setPhase('PLAYING');
  };

  const applyMove = useCallback(
    async (type, r, c) => {
      if (phase !== 'PLAYING') return;

      if (isOnline) {
        if (!onlineRoomCode || onlineBusy || !isMyOnlineTurn) return;
        setOnlineBusy(true);
        setOnlineError('');
        const res = await callDotsServer({
          action: 'move',
          code: onlineRoomCode,
          type,
          r,
          c,
        });
        setOnlineBusy(false);
        if (!res?.ok) {
          if (res?.error === 'account_banned') {
            setOnlineError('Your account has been suspended.');
            onSyncWalletRef.current?.();
            return;
          }
          setOnlineError(
            res?.error === 'not_your_turn' ? 'Wait for your turn.' : 'Move rejected by server.'
          );
          return;
        }
        applyOnlineRoom(res.room);
        return;
      }

      const result = applyLineMove(board, players, turnIdx, gridSize, type, r, c);
      if (!result) return;

      const prevScoreTotal = players.reduce((sum, p) => sum + (Number(p.score) || 0), 0);
      const nextScoreTotal = result.players.reduce((sum, p) => sum + (Number(p.score) || 0), 0);

      localMoveLogRef.current.push([type, r, c]);
      setBoard(result.board);
      setPlayers(result.players);

      if (result.isOver) {
        saverRef.current?.reset();
        ticketIdRef.current = null;
        setPhase('OVER');
        const maxScore = Math.max(...result.players.map((p) => p.score));
        const winners = result.players.filter((p) => p.score === maxScore);
        if (winners.length === 1) {
          onMatchEnd?.(!winners[0].isBot, null, { moves: localMoveLogRef.current });
        }
      } else {
        playSound(nextScoreTotal > prevScoreTotal ? 'capture' : 'move');
        setTurnIdx(result.nextTurnIdx);
      }
    },
    [
      phase,
      isOnline,
      onlineRoomCode,
      onlineBusy,
      isMyOnlineTurn,
      callDotsServer,
      applyOnlineRoom,
      board,
      players,
      turnIdx,
      gridSize,
      onMatchEnd,
    ]
  );

  useEffect(() => {
    if (isOnline || phase !== 'PLAYING' || players.length === 0) return;
    if (!players[turnIdx].isBot) return;

    const timer = setTimeout(() => {
      const pick = chooseDotsBotMove(board, gridSize, botRngRef.current);
      if (pick) applyMove(pick.type, pick.r, pick.c);
    }, 350);

    return () => clearTimeout(timer);
  }, [isOnline, phase, players, turnIdx, board, gridSize, applyMove]);

  if (phase === 'ONLINE_LOBBY') {
    return (
      <OnlineLobby
        gameId="dots-and-boxes"
        gameTitle="DOTS & BOXES"
        entryCost={entryCost}
        accentColor="#ec4899"
        currentUserId={currentUserId}
        activeRoom={onlineRoom}
        onRoomChange={(room) => applyOnlineRoom(room)}
        onCallServer={callDotsServer}
        onSyncWallet={onSyncWallet}
        privateOnly={isGuest}
        isGuest={isGuest}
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
        <h2 style={{ fontFamily: 'var(--font-pixel)', fontSize: 'clamp(12px, 3vw, 14px)', color: '#ec4899', textAlign: 'center' }}>
          DOTS &amp; BOXES SETUP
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
          {BOARD_SIZES.map((opt, idx) => (
            <button
              key={opt.size}
              type="button"
              className={`pixel-tab ${sizeIdx === idx ? 'active' : ''}`}
              style={{ touchAction: 'manipulation' }}
              onClick={() => setSizeIdx(idx)}
            >
              {opt.label}
            </button>
          ))}
        </div>

        {mode === 'local' && (
          <>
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

            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', width: '100%' }}>
              {configs.slice(0, playerCount).map((cfg, idx) => (
                <div
                  key={idx}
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
                        prev.map((c, i) => (i === idx ? { ...c, name: e.target.value } : c))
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
                        prev.map((c, i) => (i === idx ? { ...c, isBot: !c.isBot } : c))
                      )
                    }
                  >
                    {cfg.isBot ? '\u{1F916} BOT' : '\u{1F464} HUMAN'}
                  </button>
                </div>
              ))}
            </div>
          </>
        )}

        <button
          type="button"
          className="pixel-btn"
          style={{
            '--card-color': mode === 'online' ? '#22d3ee' : '#ec4899',
            touchAction: 'manipulation',
          }}
          onClick={startGame}
        >
          {mode === 'online' ? 'OPEN ONLINE LOBBY' : 'START MATCH'}
        </button>
      </div>
    );
  }

  const { dotPx } = activeSizeCfg;
  const rankings = getDotsRankings(activePlayers);
  const isTie = rankings.length > 1 && rankings[0].detail === rankings[1].detail;

  const dotTrack = `clamp(8px, 3vw, ${dotPx}px)`;
  const gridTrack = Array.from({ length: activeGridSize * 2 + 1 }, (_, i) =>
    i % 2 === 0 ? dotTrack : 'minmax(0, 1fr)'
  ).join(' ');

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
    ? settlement?.type === 'tie'
      ? [
          'TIE GAME',
          unrankedTag,
          `REFUNDED ${settlement.refund} COINS`,
          '\u{1F3C6} 0 TROPHIES',
        ]
          .filter(Boolean)
          .join(' \u2022 ')
      : onlineWon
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
    : isTie
      ? 'TOP PLAYERS TIED FOR 1ST!'
      : `${rankings[0]?.name} CLAIMS THE BOARD!`;

  return (
    <div className="game-stacked-flow">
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
          ROOM {onlineRoom.code} {'\u2022'} {activeGridSize}x{activeGridSize}
        </div>
      )}

      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
        {activePlayers.map((p, idx) => (
          <div
            key={idx}
            style={{
              padding: '8px 12px',
              background: '#0b1021',
              border: `3px solid ${p.color}`,
              boxShadow: idx === activeTurnIdx && phase === 'PLAYING' ? `0 0 12px ${p.color}` : 'none',
              fontFamily: 'var(--font-pixel)',
              fontSize: 'clamp(8px, 2.3vw, 10px)',
              color: p.color,
            }}
          >
            {isOnline ? `@${p.name}` : p.name}: {p.score}
          </div>
        ))}
      </div>

      {phase === 'PLAYING' && currentPlayer && (
        <div
          style={{
            fontFamily: 'var(--font-pixel)',
            fontSize: 'clamp(9px, 2.5vw, 11px)',
            color: currentPlayer.color,
            textAlign: 'center',
          }}
        >
          {onlineBusy
            ? 'SYNCING MOVE...'
            : currentPlayer.isBot
              ? `\u{1F916} ${currentPlayer.name} THINKING...`
              : isOnline
                ? isMyOnlineTurn
                  ? 'YOUR TURN \u2014 TAP A LINE'
                  : `WAITING FOR @${currentPlayer.name}...`
                : `${currentPlayer.name}'S TURN`}
        </div>
      )}

      {isOnline && phase === 'PLAYING' && presence.disconnectedOpponents.length > 0 && (
        <div
          style={{
            width: '100%',
            maxWidth: 'var(--game-board-size-stacked)',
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
          {'\u26A0\uFE0F'} @{presence.disconnectedOpponents[0].username} DISCONNECTED {'\u2022'}{' '}
          {presence.canClaimDisconnect ? 'WIN READY TO CLAIM' : `CLAIM WIN IN ${presence.claimRemainingSec}s`}
        </div>
      )}

      {onlineError && (
        <div style={{ color: '#fecdd3', fontFamily: 'var(--font-pixel)', fontSize: '9px' }}>
          {onlineError}
        </div>
      )}

      <div
        className="game-board-frame"
        style={{
          display: 'grid',
          gridTemplateColumns: gridTrack,
          gridTemplateRows: gridTrack,
          width: '100%',
          maxWidth: 'var(--game-board-size-stacked)',
          aspectRatio: '1 / 1',
          background: '#0b1021',
          border: `4px solid ${isOnline ? '#22d3ee' : '#ec4899'}`,
          padding: 'clamp(10px, 3vw, 14px)',
          touchAction: 'manipulation',
        }}
      >
        {Array.from({ length: activeGridSize * 2 + 1 }).map((_, rowIdx) =>
          Array.from({ length: activeGridSize * 2 + 1 }).map((__, colIdx) => {
            const isDotRow = rowIdx % 2 === 0;
            const isDotCol = colIdx % 2 === 0;
            const r = Math.floor(rowIdx / 2);
            const c = Math.floor(colIdx / 2);

            if (isDotRow && isDotCol) {
              return (
                <div
                  key={`${rowIdx}-${colIdx}`}
                  style={{
                    width: '100%',
                    height: '100%',
                    borderRadius: '50%',
                    background: '#f8fafc',
                    position: 'relative',
                    zIndex: 1,
                  }}
                />
              );
            }

            if (isDotRow && !isDotCol) {
              const owner = activeBoard.hLines[r][c];
              const canTap =
                owner === null &&
                phase === 'PLAYING' &&
                !onlineBusy &&
                (isOnline ? isMyOnlineTurn : !currentPlayer?.isBot);
              return (
                <button
                  key={`${rowIdx}-${colIdx}`}
                  type="button"
                  aria-label={`Horizontal line ${r}-${c}`}
                  disabled={!canTap}
                  onClick={() => applyMove('h', r, c)}
                  style={{
                    position: 'relative',
                    width: '100%',
                    height: '100%',
                    background: 'transparent',
                    border: 'none',
                    padding: 0,
                    cursor: canTap ? 'pointer' : 'default',
                    touchAction: 'manipulation',
                    WebkitTapHighlightColor: 'transparent',
                    overflow: 'visible',
                  }}
                >
                  <span
                    style={{
                      position: 'absolute',
                      inset: 0,
                      background:
                        owner !== null ? activePlayers[owner]?.color : '#1e2a54',
                      borderRadius: '2px',
                      pointerEvents: 'none',
                    }}
                  />
                  {canTap && (
                    <span
                      style={{
                        position: 'absolute',
                        top: '-10px',
                        bottom: '-10px',
                        left: '6px',
                        right: '6px',
                        zIndex: 3,
                      }}
                    />
                  )}
                </button>
              );
            }

            if (!isDotRow && isDotCol) {
              const owner = activeBoard.vLines[r][c];
              const canTap =
                owner === null &&
                phase === 'PLAYING' &&
                !onlineBusy &&
                (isOnline ? isMyOnlineTurn : !currentPlayer?.isBot);
              return (
                <button
                  key={`${rowIdx}-${colIdx}`}
                  type="button"
                  aria-label={`Vertical line ${r}-${c}`}
                  disabled={!canTap}
                  onClick={() => applyMove('v', r, c)}
                  style={{
                    position: 'relative',
                    width: '100%',
                    height: '100%',
                    background: 'transparent',
                    border: 'none',
                    padding: 0,
                    cursor: canTap ? 'pointer' : 'default',
                    touchAction: 'manipulation',
                    WebkitTapHighlightColor: 'transparent',
                    overflow: 'visible',
                  }}
                >
                  <span
                    style={{
                      position: 'absolute',
                      inset: 0,
                      background:
                        owner !== null ? activePlayers[owner]?.color : '#1e2a54',
                      borderRadius: '2px',
                      pointerEvents: 'none',
                    }}
                  />
                  {canTap && (
                    <span
                      style={{
                        position: 'absolute',
                        left: '-10px',
                        right: '-10px',
                        top: '6px',
                        bottom: '6px',
                        zIndex: 3,
                      }}
                    />
                  )}
                </button>
              );
            }

            const boxOwner = activeBoard.boxes[r][c];
            return (
              <div
                key={`${rowIdx}-${colIdx}`}
                style={{
                  width: '100%',
                  height: '100%',
                  background:
                    boxOwner !== null
                      ? `${activePlayers[boxOwner]?.color}44`
                      : 'transparent',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  overflow: 'hidden',
                  fontFamily: 'var(--font-pixel)',
                  fontSize: 'clamp(7px, 2.2vw, 11px)',
                  color:
                    boxOwner !== null ? activePlayers[boxOwner]?.color : 'transparent',
                }}
              >
                {boxOwner !== null ? activePlayers[boxOwner]?.name.slice(0, 2) : ''}
              </div>
            );
          })
        )}
      </div>

      <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', justifyContent: 'center' }}>
        {!isOnline && (
          <button
            type="button"
            className="pixel-tab"
            style={{ touchAction: 'manipulation' }}
            onClick={startGame}
          >
            PLAY AGAIN
          </button>
        )}
        {isOnline && phase === 'PLAYING' && !isMyOnlineTurn && secondsUntilTimeout === 0 && (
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
        {isOnline && phase === 'PLAYING' && presence.canClaimDisconnect && (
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
        {isOnline && phase === 'PLAYING' && (
          <button
            type="button"
            className="pixel-tab"
            style={{ borderColor: '#f43f5e', color: '#fecdd3' }}
            onClick={handleOnlineResign}
            disabled={onlineBusy}
          >
            {'\u{1F3F3}\uFE0F'} RESIGN
          </button>
        )}
        {!(isOnline && phase === 'PLAYING') && (
          <button
            type="button"
            className="pixel-tab"
            style={{ touchAction: 'manipulation' }}
            onClick={() => {
              if (phase === 'PLAYING' && !window.confirm('End this match and return to setup?')) {
                return;
              }
              prevStatusRef.current = null;
              setOnlineRoom(null);
              setPhase('SETUP');
            }}
          >
            CHANGE SETUP
          </button>
        )}
      </div>

      {phase === 'OVER' && (
        <ResultModal
          type="multi"
          title={isTie ? 'IT IS A TIE!' : 'MATCH COMPLETE!'}
          subtitle={resultSubtitle}
          rankings={rankings}
          accentColor="#ec4899"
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
      {isOnline && onlineRoomCode && !isGuest && (
        <RoomChat
          key={onlineRoomCode}
          roomCode={onlineRoomCode}
          currentUserId={currentUserId}
          accentColor="#ec4899"
          onSyncWallet={onSyncWallet}
        />
      )}
    </div>
  );
}