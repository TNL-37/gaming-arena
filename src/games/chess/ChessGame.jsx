import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { saveLocalMatch, loadLocalMatch, clearLocalMatch } from '../../localMatchStorage';
import { Chess } from 'chess.js';
import { supabase, isSupabaseConfigured } from '../../supabaseClient';
import OnlineLobby from '../../components/OnlineLobby';
import ResultModal from '../../components/ResultModal';
import {
  DIFFICULTY_LEVELS,
  chooseBestChessMove,
  getChessStatus,
} from './chessEngine';

const PIECE_UNICODE = {
  wp: '\u2659',
  wn: '\u2658',
  wb: '\u2657',
  wr: '\u2656',
  wq: '\u2655',
  wk: '\u2654',
  bp: '\u265F',
  bn: '\u265E',
  bb: '\u265D',
  br: '\u265C',
  bq: '\u265B',
  bk: '\u265A',
};

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];

export default function ChessGame({
  onMatchEnd,
  onConsumeTicket,
  entryCost = 200,
  currentUserId: propUserId = null,
  initialRoom = null,
  onActiveRoomChange,
  onSyncWallet,
}) {
  const hasInitialOnline =
    initialRoom && (initialRoom.status === 'waiting' || initialRoom.status === 'playing');
  const [initialLocal] = useState(() => {
    if (hasInitialOnline) return null;
    const saved = loadLocalMatch('chess', propUserId);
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
  const [mode, setMode] = useState(() =>
    hasInitialOnline ? 'online' : (initialLocal?.mode || 'bot')
  ); // 'bot' | 'pvp' | 'online'
  const [difficulty, setDifficulty] = useState(() => initialLocal?.difficulty || 'medium');
  const [playerColor, setPlayerColor] = useState(() => initialLocal?.playerColor || 'w');

  // Local / bot state
  const [fen, setFen] = useState(() =>
    initialLocal?.fen ? initialLocal.fen : new Chess().fen()
  );
  const [selectedSq, setSelectedSq] = useState(null);
  const [lastMove, setLastMove] = useState(() => initialLocal?.lastMove || null);
  const [history, setHistory] = useState(() =>
    initialLocal && Array.isArray(initialLocal.history) ? initialLocal.history : []
  );
  const [result, setResult] = useState(null);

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
  const onActiveRoomChangeRef = useRef(onActiveRoomChange);
  const onSyncWalletRef = useRef(onSyncWallet);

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
      saveLocalMatch('chess', currentUserId, { phase, mode, difficulty, playerColor, fen, lastMove, history });
    } else if (phase === 'OVER' || phase === 'SETUP') {
      clearLocalMatch('chess', currentUserId);
    }
  }, [mode, phase, difficulty, playerColor, fen, lastMove, history, currentUserId]);

  useEffect(() => {
    if (propUserId || !isSupabaseConfigured || !supabase) return;
    supabase.auth.getUser().then(({ data }) => {
      setFetchedUserId(data?.user?.id ?? null);
    });
  }, [propUserId]);

  const applyOnlineRoom = useCallback((updated) => {
    if (!updated) {
      prevStatusRef.current = null;
      setOnlineRoom(null);
      onActiveRoomChangeRef.current?.(null);
      return;
    }

    const prev = prevStatusRef.current;
    prevStatusRef.current = updated.status;

    setOnlineRoom(updated);
    onActiveRoomChangeRef.current?.(updated);

    if (updated.status === 'playing') {
      setMode('online');
      setPhase('PLAYING');
      if (prev !== 'playing') onSyncWalletRef.current?.();
    } else if (updated.status === 'finished') {
      setMode('online');
      setPhase('OVER');
      if (prev !== 'finished') onSyncWalletRef.current?.();
    } else if (updated.status === 'cancelled') {
      prevStatusRef.current = null;
      setOnlineRoom(null);
      onActiveRoomChangeRef.current?.(null);
      setPhase('ONLINE_LOBBY');
    }
  }, []);

  const callChessServer = useCallback(async (payload) => {
    if (!supabase) return { ok: false, error: 'offline' };
    const { data, error } = await supabase.functions.invoke('chess-server', {
      body: payload,
    });
    if (error) return { ok: false, error: error.message || 'server_error' };
    return data || { ok: false, error: 'empty_response' };
  }, []);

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
      .channel(`chess-room-${onlineRoomCode}`)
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

  // Turn countdown tick for online games
  useEffect(() => {
    if (mode !== 'online' || phase !== 'PLAYING') return undefined;
    const id = setInterval(() => setClockTick(Date.now()), 1000);
    return () => clearInterval(id);
  }, [mode, phase]);

  const isOnline = mode === 'online';
  const onlinePlayers = Array.isArray(onlineRoom?.players) ? onlineRoom.players : [];
  const myOnlineSeat = onlinePlayers.find((p) => p.id === currentUserId) || null;
  const oppOnlineSeat = onlinePlayers.find((p) => p.id !== currentUserId) || null;
  const onlineState = onlineRoom?.state || {};

  const activeFen = isOnline ? (onlineState.fen || new Chess().fen()) : fen;
  const activeHistory = isOnline
    ? (Array.isArray(onlineState.history) ? onlineState.history : [])
    : history;
  const activeLastMove = isOnline ? onlineState.lastMove : lastMove;
  const activeResult = isOnline ? onlineState.result : result;

  const chess = useMemo(() => new Chess(activeFen), [activeFen]);
  const turn = chess.turn();
  const isBotTurn = mode === 'bot' && turn !== playerColor;
  const botThinking = phase === 'PLAYING' && mode === 'bot' && isBotTurn;
  const isMyOnlineTurn = isOnline && myOnlineSeat?.color === turn;

  const turnElapsedSec =
    isOnline && onlineState.turnStartedAt
      ? Math.max(0, Math.floor((clockTick - Date.parse(onlineState.turnStartedAt)) / 1000))
      : 0;
  const secondsUntilTimeout = Math.max(0, 180 - turnElapsedSec);

  const legalTargets = useMemo(() => {
    if (!selectedSq || phase !== 'PLAYING') return [];
    if (mode === 'bot' && isBotTurn) return [];
    if (isOnline && (!isMyOnlineTurn || onlineBusy)) return [];
    return chess.moves({ square: selectedSq, verbose: true }).map((m) => m.to);
  }, [chess, selectedSq, phase, mode, isBotTurn, isOnline, isMyOnlineTurn, onlineBusy]);

  const startGame = () => {
    if (mode === 'online') {
      setOnlineError('');
      setPhase('ONLINE_LOBBY');
      return;
    }
    const matchMode = mode === 'pvp' ? 'local_pvp' : `bot_${difficulty}`;
    if (onConsumeTicket && !onConsumeTicket(matchMode)) return;
    const fresh = new Chess();
    setFen(fresh.fen());
    setSelectedSq(null);
    setLastMove(null);
    setHistory([]);
    setResult(null);
    setPhase('PLAYING');
  };

  const finishIfOver = useCallback(
    (nextChess) => {
      const status = getChessStatus(nextChess);
      if (!status.isOver) return false;
      setResult(status);
      setPhase('OVER');
      if (mode === 'bot' && status.winner !== 'draw') {
        onMatchEnd?.(status.winner === playerColor);
      } else if (mode === 'pvp' && status.winner !== 'draw') {
        onMatchEnd?.(true);
      }
      return true;
    },
    [mode, playerColor, onMatchEnd]
  );

  const executeMove = useCallback(
    async (from, to) => {
      if (isOnline) {
        if (!onlineRoomCode || onlineBusy) return false;
        setOnlineBusy(true);
        setOnlineError('');
        setSelectedSq(null);
        const res = await callChessServer({
          action: 'move',
          code: onlineRoomCode,
          from,
          to,
          promotion: 'q',
        });
        setOnlineBusy(false);
        if (!res?.ok) {
          if (res?.error === 'account_banned') {
            setOnlineError('Your account has been suspended.');
            onSyncWalletRef.current?.();
            return false;
          }
          setOnlineError(res?.error === 'not_your_turn' ? 'Wait for your turn.' : 'Move rejected by server.');
          return false;
        }
        applyOnlineRoom(res.room);
        return true;
      }

      const next = new Chess(fen);
      const move = next.move({ from, to, promotion: 'q' });
      if (!move) return false;

      setFen(next.fen());
      setLastMove({ from: move.from, to: move.to });
      setHistory((prev) => [...prev, move.san]);
      setSelectedSq(null);
      finishIfOver(next);
      return true;
    },
    [isOnline, onlineRoomCode, onlineBusy, callChessServer, applyOnlineRoom, fen, finishIfOver]
  );

  useEffect(() => {
    if (phase !== 'PLAYING' || mode !== 'bot' || !isBotTurn) return undefined;
    const timer = setTimeout(() => {
      const best = chooseBestChessMove(fen, difficulty);
      if (best) {
        executeMove(best.from, best.to);
      }
    }, 320);

    return () => clearTimeout(timer);
  }, [phase, mode, isBotTurn, fen, difficulty, executeMove]);

  const handleSquareClick = (sq) => {
    if (phase !== 'PLAYING' || botThinking || onlineBusy) return;
    if (mode === 'bot' && isBotTurn) return;
    if (isOnline && !isMyOnlineTurn) return;

    if (selectedSq && legalTargets.includes(sq)) {
      executeMove(selectedSq, sq);
      return;
    }

    const piece = chess.get(sq);
    if (piece && piece.color === turn) {
      setSelectedSq(sq === selectedSq ? null : sq);
    } else {
      setSelectedSq(null);
    }
  };

  const handleUndo = () => {
    if (isOnline || phase !== 'PLAYING' || botThinking || history.length === 0) return;
    const replay = new Chess();
    const stepsBack = mode === 'bot' && history.length >= 2 ? 2 : 1;
    const nextHistory = history.slice(0, history.length - stepsBack);
    nextHistory.forEach((san) => replay.move(san));
    setFen(replay.fen());
    setHistory(nextHistory);
    setSelectedSq(null);
    setLastMove(null);
  };

  const handleResign = async () => {
    if (phase !== 'PLAYING') return;
    if (isOnline) {
      if (!onlineRoomCode || onlineBusy) return;
      setOnlineBusy(true);
      const res = await callChessServer({ action: 'resign', code: onlineRoomCode });
      setOnlineBusy(false);
      if (res?.ok) {
        applyOnlineRoom(res.room);
      } else if (res?.error === 'account_banned') {
        setOnlineError('Your account has been suspended.');
        onSyncWalletRef.current?.();
      } else {
        setOnlineError('Could not resign. Please retry.');
      }
      return;
    }

    const winner = turn === 'w' ? 'b' : 'w';
    setResult({
      isOver: true,
      winner,
      reason: `${turn === 'w' ? 'WHITE' : 'BLACK'} RESIGNED \u2014 ${winner === 'w' ? 'WHITE' : 'BLACK'} WINS!`,
    });
    setPhase('OVER');
    if (mode === 'bot') {
      onMatchEnd?.(false);
    }
  };

  const handleClaimTimeout = async () => {
    if (!isOnline || !onlineRoomCode || onlineBusy) return;
    setOnlineBusy(true);
    const res = await callChessServer({ action: 'claim_timeout', code: onlineRoomCode });
    setOnlineBusy(false);
    if (res?.ok) {
      applyOnlineRoom(res.room);
    } else if (res?.error === 'account_banned') {
      setOnlineError('Your account has been suspended.');
      onSyncWalletRef.current?.();
    } else {
      setOnlineError('Opponent still has time left.');
    }
  };

  if (phase === 'ONLINE_LOBBY') {
    return (
      <OnlineLobby
        gameId="chess"
        gameTitle="CHESS"
        entryCost={entryCost}
        accentColor="#10b981"
        currentUserId={currentUserId}
        activeRoom={onlineRoom}
        onRoomChange={(room) => {
          setSelectedSq(null);
          applyOnlineRoom(room);
        }}
        onCallServer={callChessServer}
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
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '18px', width: '100%', maxWidth: '460px' }}>
        <h2 style={{ fontFamily: 'var(--font-pixel)', fontSize: 'clamp(12px, 3vw, 14px)', color: '#10b981', textAlign: 'center' }}>
          CHESS MATCH SETUP
        </h2>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
          <button
            type="button"
            className={`pixel-tab ${mode === 'bot' ? 'active' : ''}`}
            style={{ touchAction: 'manipulation' }}
            onClick={() => setMode('bot')}
          >
            {'\u{1F916}'} VS BOT
          </button>
          <button
            type="button"
            className={`pixel-tab ${mode === 'pvp' ? 'active' : ''}`}
            style={{ touchAction: 'manipulation' }}
            onClick={() => setMode('pvp')}
          >
            {'\u{1F465}'} 2P LOCAL
          </button>
          {isSupabaseConfigured && (
            <button
              type="button"
              className={`pixel-tab ${mode === 'online' ? 'active' : ''}`}
              style={{ touchAction: 'manipulation', borderColor: '#22d3ee', color: mode === 'online' ? '#facc15' : '#22d3ee' }}
              onClick={() => setMode('online')}
            >
              {'\u{1F310}'} ONLINE PVP
            </button>
          )}
        </div>

        {mode === 'bot' && (
          <>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
              {Object.entries(DIFFICULTY_LEVELS).map(([key, cfg]) => (
                <button
                  key={key}
                  type="button"
                  className={`pixel-tab ${difficulty === key ? 'active' : ''}`}
                  style={{ touchAction: 'manipulation' }}
                  onClick={() => setDifficulty(key)}
                >
                  {cfg.label}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
              <button
                type="button"
                className={`pixel-tab ${playerColor === 'w' ? 'active' : ''}`}
                style={{ touchAction: 'manipulation' }}
                onClick={() => setPlayerColor('w')}
              >
                {'\u2654'} PLAY WHITE
              </button>
              <button
                type="button"
                className={`pixel-tab ${playerColor === 'b' ? 'active' : ''}`}
                style={{ touchAction: 'manipulation' }}
                onClick={() => setPlayerColor('b')}
              >
                {'\u265A'} PLAY BLACK
              </button>
            </div>
          </>
        )}

        <button
          type="button"
          className="pixel-btn"
          style={{ '--card-color': mode === 'online' ? '#22d3ee' : '#10b981', touchAction: 'manipulation' }}
          onClick={startGame}
        >
          {mode === 'online' ? 'OPEN ONLINE LOBBY' : 'START CHESS MATCH'}
        </button>
      </div>
    );
  }

  const flipped = isOnline
    ? myOnlineSeat?.color === 'b'
    : mode === 'bot' && playerColor === 'b';
  const rows = flipped ? [7, 6, 5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5, 6, 7];
  const cols = flipped ? [7, 6, 5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5, 6, 7];
  const board = chess.board();
  const inCheck = chess.inCheck();

  const onlineWon =
    isOnline && onlineRoom?.winner_id && onlineRoom.winner_id === currentUserId;
  const modalType =
    !activeResult || activeResult.winner === 'draw'
      ? 'draw'
      : isOnline
        ? onlineWon
          ? 'win'
          : 'lose'
        : mode === 'bot'
          ? activeResult.winner === playerColor
            ? 'win'
            : 'lose'
          : 'win';

  const modalTitle =
    !activeResult || activeResult.winner === 'draw'
      ? 'DRAW GAME!'
      : activeResult.reason.includes('RESIGNED') || activeResult.reason.includes('TIMED OUT')
        ? isOnline
          ? onlineWon
            ? 'YOU WIN!'
            : 'GAME OVER'
          : 'GAME OVER'
        : isOnline
          ? onlineWon
            ? 'CHECKMATE! YOU WIN!'
            : 'CHECKMATE! YOU LOSE'
          : mode === 'bot'
            ? activeResult.winner === playerColor
              ? 'CHECKMATE! YOU WIN!'
              : 'CHECKMATE! YOU LOSE'
            : 'CHECKMATE!';

  const settlement = onlineState.settlement;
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
  const onlineSubtitle =
    isOnline && settlement
      ? settlement.type === 'draw'
        ? `${activeResult?.reason || 'DRAW'} \u2022 REFUNDED ${settlement.refund} COINS \u2022 \u{1F3C6} 0 TROPHIES`
        : onlineWon
          ? [
              activeResult?.reason || '',
              `+${settlement.payout} COINS`,
              formatOnlineTrophy(myTrophyChange, settlement.trophies || 0),
            ]
              .filter(Boolean)
              .join(' \u2022 ')
          : [
              activeResult?.reason || 'DEFEAT',
              myTrophyChange ? formatOnlineTrophy(myTrophyChange, 0) : '',
            ]
              .filter(Boolean)
              .join(' \u2022 ')
      : activeResult?.reason || '';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '14px', width: '100%' }}>
      {isOnline && onlineRoom && (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '8px',
            width: '100%',
            maxWidth: '460px',
            background: '#0b1021',
            border: '2px solid #22d3ee',
            padding: '8px 12px',
            fontFamily: 'var(--font-pixel)',
            fontSize: '9px',
          }}
        >
          <span style={{ color: '#22d3ee' }}>
            ROOM {onlineRoom.code}
          </span>
          <span style={{ color: '#f8fafc' }}>
            YOU: {myOnlineSeat?.color === 'w' ? '\u2654 WHITE' : '\u265A BLACK'} vs @{oppOnlineSeat?.username || 'opponent'}
          </span>
        </div>
      )}

      <div style={{ fontFamily: 'var(--font-pixel)', fontSize: 'clamp(9px, 2.5vw, 11px)', color: inCheck ? '#f43f5e' : '#10b981', textAlign: 'center', lineHeight: 1.4 }}>
        {onlineBusy
          ? 'SYNCING MOVE...'
          : botThinking
            ? '\u{1F916} BOT IS THINKING...'
            : inCheck
              ? `\u26A0\uFE0F CHECK! ${turn === 'w' ? 'WHITE' : 'BLACK'} TO MOVE`
              : isOnline
                ? isMyOnlineTurn
                  ? `YOUR TURN (${turn === 'w' ? '\u2654' : '\u265A'})`
                  : `@${oppOnlineSeat?.username || 'OPPONENT'}'S TURN (${secondsUntilTimeout}s)`
                : `${turn === 'w' ? '\u2654 WHITE' : '\u265A BLACK'}'S TURN`}
      </div>

      {onlineError && (
        <div style={{ color: '#fecdd3', fontFamily: 'var(--font-pixel)', fontSize: '9px', textAlign: 'center' }}>
          {onlineError}
        </div>
      )}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(8, minmax(0, 1fr))',
          gridTemplateRows: 'repeat(8, minmax(0, 1fr))',
          width: '100%',
          maxWidth: '460px',
          aspectRatio: '1 / 1',
          border: `4px solid ${isOnline ? '#22d3ee' : '#10b981'}`,
          boxShadow: '0 8px 0 rgba(0,0,0,0.55)',
          touchAction: 'manipulation',
        }}
      >
        {rows.map((r) =>
          cols.map((c) => {
            const sq = `${FILES[c]}${8 - r}`;
            const piece = board[r][c];
            const isLight = (r + c) % 2 === 0;
            const isSelected = selectedSq === sq;
            const isLegal = legalTargets.includes(sq);
            const isLast = activeLastMove && (activeLastMove.from === sq || activeLastMove.to === sq);
            const isKingInCheck =
              inCheck && piece && piece.type === 'k' && piece.color === turn;

            let bg = isLight ? '#cbd5e1' : '#334155';
            if (isLast) bg = isLight ? '#fde68a' : '#a16207';
            if (isSelected) bg = '#38bdf8';
            if (isKingInCheck) bg = '#ef4444';

            return (
              <button
                key={sq}
                type="button"
                onClick={() => handleSquareClick(sq)}
                aria-label={sq}
                style={{
                  width: '100%',
                  height: '100%',
                  minWidth: 0,
                  minHeight: 0,
                  background: bg,
                  border: 'none',
                  position: 'relative',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: phase === 'PLAYING' && (!isBotTurn && (!isOnline || isMyOnlineTurn)) ? 'pointer' : 'default',
                  padding: 0,
                  userSelect: 'none',
                  WebkitUserSelect: 'none',
                  touchAction: 'manipulation',
                  WebkitTapHighlightColor: 'transparent',
                }}
              >
                {piece && (
                  <span
                    style={{
                      fontSize: 'clamp(22px, 8.2vw, 38px)',
                      lineHeight: 1,
                      pointerEvents: 'none',
                      color: piece.color === 'w' ? '#ffffff' : '#0f172a',
                      textShadow:
                        piece.color === 'w'
                          ? '0 1px 3px rgba(0,0,0,0.85)'
                          : '0 1px 2px rgba(255,255,255,0.45)',
                    }}
                  >
                    {PIECE_UNICODE[`${piece.color}${piece.type}`]}
                  </span>
                )}

                {isLegal && !piece && (
                  <span
                    style={{
                      width: '26%',
                      height: '26%',
                      borderRadius: '50%',
                      background: 'rgba(16, 185, 129, 0.75)',
                      position: 'absolute',
                      pointerEvents: 'none',
                    }}
                  />
                )}

                {isLegal && piece && (
                  <span
                    style={{
                      position: 'absolute',
                      inset: '6%',
                      border: '3px solid #10b981',
                      borderRadius: '50%',
                      pointerEvents: 'none',
                    }}
                  />
                )}
              </button>
            );
          })
        )}
      </div>

      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
        {!isOnline && (
          <button
            type="button"
            className="pixel-tab"
            style={{ touchAction: 'manipulation' }}
            onClick={handleUndo}
            disabled={history.length === 0 || botThinking}
          >
            {'\u21A9'} UNDO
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
        <button
          type="button"
          className="pixel-tab"
          style={{ touchAction: 'manipulation' }}
          onClick={handleResign}
          disabled={phase !== 'PLAYING' || onlineBusy}
        >
          {'\u{1F3F3}\uFE0F'} RESIGN
        </button>
        <button
          type="button"
          className="pixel-tab"
          style={{ touchAction: 'manipulation' }}
          onClick={() => {
            prevStatusRef.current = null;
            setOnlineRoom(null);
            setPhase('SETUP');
          }}
        >
          CHANGE MODE
        </button>
      </div>

      {activeHistory.length > 0 && (
        <div
          style={{
            maxWidth: '460px',
            width: '100%',
            background: '#0b1021',
            border: '2px solid #334155',
            padding: '8px 10px',
            fontSize: 'clamp(14px, 3vw, 16px)',
            color: '#cbd5e1',
            maxHeight: '72px',
            overflowY: 'auto',
          }}
        >
          {activeHistory.map((m, i) => (
            <span key={i} style={{ marginRight: '8px' }}>
              {i % 2 === 0 ? `${Math.floor(i / 2) + 1}. ` : ''}
              {m}
            </span>
          ))}
        </div>
      )}

      {phase === 'OVER' && activeResult && (
        <ResultModal
          type={modalType}
          title={modalTitle}
          subtitle={onlineSubtitle}
          accentColor="#10b981"
          onPlayAgain={
            isOnline
              ? () => {
                  prevStatusRef.current = null;
                  setOnlineRoom(null);
                  setPhase('ONLINE_LOBBY');
                }
              : startGame
          }
          secondaryLabel="CHANGE MODE"
          onSecondary={() => {
            prevStatusRef.current = null;
            setOnlineRoom(null);
            setPhase('SETUP');
          }}
        />
      )}
    </div>
  );
}