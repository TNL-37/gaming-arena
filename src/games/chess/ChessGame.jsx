import { createCloudStateSaver } from '../../cloudSave';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { saveLocalMatch, loadLocalMatch, clearLocalMatch } from '../../localMatchStorage';
import { Chess } from 'chess.js';
import { supabase, isSupabaseConfigured } from '../../supabaseClient';
import ChessQueuePanel from '../../components/ChessQueuePanel';
import RoomChat from '../../components/RoomChat';
import ResultModal from '../../components/ResultModal';
import { playSound } from '../../soundEngine';
import { useRoomPresence } from '../../useRoomPresence';
import {
  DIFFICULTY_LEVELS,
  chooseBestChessMove,
  getChessStatus,
  rebuildChessFromHistory,
} from './chessEngine';
import {
  DEFAULT_TIME_CONTROL,
  DEFAULT_ELO,
  CHESS_CATEGORIES,
  TIME_CONTROLS_BY_CATEGORY,
  getTimeControlConfig,
  getCategoryForTimeControl,
  getLiveClocks,
  formatClockMs,
} from './chessTimeControls';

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

const DEFAULT_RATINGS = {
  bullet: { rating: DEFAULT_ELO, games_played: 0, wins: 0, losses: 0, draws: 0, peak_rating: DEFAULT_ELO },
  blitz: { rating: DEFAULT_ELO, games_played: 0, wins: 0, losses: 0, draws: 0, peak_rating: DEFAULT_ELO },
  rapid: { rating: DEFAULT_ELO, games_played: 0, wins: 0, losses: 0, draws: 0, peak_rating: DEFAULT_ELO },
};

function getCategoryAccent(category) {
  return CHESS_CATEGORIES.find((c) => c.id === category)?.color || '#10b981';
}

function playMoveCueFromSan(san) {
  if (!san) {
    playSound('move');
    return;
  }
  if (san.includes('+') || san.includes('#')) {
    playSound('check');
  } else if (san.includes('x')) {
    playSound('capture');
  } else {
    playSound('move');
  }
}

export default function ChessGame({
  onMatchEnd,
  onStartSession,
  onSoloServerAction = null,
  entryCost = 200,
  currentUserId: propUserId = null,
  initialRoom = null,
  onActiveRoomChange,
  onSyncWallet,
  isGuest = false,
  resumeData = null,
}) {
  const hasInitialOnline =
    initialRoom && (initialRoom.status === 'waiting' || initialRoom.status === 'playing');
  const initRs = !hasInitialOnline && resumeData?.ticketId ? (resumeData.resumeState || null) : null;
  const initCs = !hasInitialOnline && resumeData?.ticketId ? (resumeData.clientState || null) : null;
  const initIsServerBot = Boolean(
    initRs &&
    String(resumeData.mode || '').toLowerCase() !== 'local_pvp' &&
    typeof initRs.fen === 'string' &&
    initRs.fen
  );
  const initIsCloudPvp = Boolean(
    initCs &&
    String(resumeData.mode || '').toLowerCase() === 'local_pvp' &&
    initCs.phase === 'PLAYING' &&
    typeof initCs.fen === 'string' &&
    initCs.fen
  );
  const initBotHist = initIsServerBot && Array.isArray(initRs.history) ? initRs.history : [];
  const initLocalData = initIsServerBot
    ? {
        phase: 'PLAYING',
        mode: 'bot',
        difficulty: initRs.difficulty || 'medium',
        playerColor: initRs.playerColor === 'b' ? 'b' : 'w',
        colorChoice: initRs.playerColor === 'b' ? 'b' : 'w',
        fen: initRs.fen,
        lastMove: initRs.lastMove || null,
        history: initBotHist,
      }
    : initIsCloudPvp
      ? initCs
      : null;

  const [initialLocal] = useState(() => {
    if (hasInitialOnline) return null;
    if (initLocalData) return initLocalData;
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
  const [colorChoice, setColorChoice] = useState(() => initialLocal?.colorChoice || initialLocal?.playerColor || 'w');
  const [timeControl, setTimeControl] = useState(() =>
    hasInitialOnline && initialRoom?.state?.timeControl
      ? initialRoom.state.timeControl
      : DEFAULT_TIME_CONTROL
  );
  const [ratings, setRatings] = useState(DEFAULT_RATINGS);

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
  const [soloTicketId, setSoloTicketId] = useState(() => (initIsServerBot ? resumeData.ticketId : null));
  const [soloBusy, setSoloBusy] = useState(false);
  const [soloError, setSoloError] = useState('');
  const soloTicketIdRef = useRef(initIsServerBot ? resumeData.ticketId : null);
  const soloPlyRef = useRef(
    initIsServerBot
      ? (Number.isInteger(initRs.ply) ? initRs.ply : initBotHist.length)
      : 0
  );
  const localTicketIdRef = useRef(initIsCloudPvp ? resumeData.ticketId : null);
  const pvpSaverRef = useRef(null);
  const onSoloServerActionRef = useRef(onSoloServerAction);

  useEffect(() => {
    const saver = createCloudStateSaver(
      isGuest ? null : onSoloServerAction,
      () => localTicketIdRef.current,
      { debounceMs: 350 }
    );
    pvpSaverRef.current = saver;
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
      pvpSaverRef.current = null;
    };
  }, [onSoloServerAction, isGuest]);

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
    if (initialRoom?.state?.timeControl) {
      setTimeControl(initialRoom.state.timeControl);
    }
    setPhase(initialRoom.status === 'playing' ? 'PLAYING' : 'ONLINE_LOBBY');
  }

  const prevStatusRef = useRef(hasInitialOnline ? initialRoom.status : null);
  const prevPlyRef = useRef(
    hasInitialOnline ? Number(initialRoom?.state?.ply) || 0 : 0
  );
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
    onSoloServerActionRef.current = onSoloServerAction;
  }, [onSoloServerAction]);

  const refreshChessRatings = useCallback(async () => {
    if (!supabase || !isSupabaseConfigured || !currentUserId || isGuest) return;
    try {
      const { data, error } = await supabase.rpc('get_my_chess_ratings');
      if (!error && data?.ok && data.ratings) {
        setRatings({
          bullet: data.ratings.bullet || DEFAULT_RATINGS.bullet,
          blitz: data.ratings.blitz || DEFAULT_RATINGS.blitz,
          rapid: data.ratings.rapid || DEFAULT_RATINGS.rapid,
        });
      }
    } catch {
      // Ignore ratings fetch failure gracefully
    }
  }, [currentUserId, isGuest]);

  useEffect(() => {
    if (mode === 'online' || soloTicketId) return;
    if (phase === 'PLAYING') {
      const snap = { phase, mode, difficulty, playerColor, colorChoice, fen, lastMove, history };
      saveLocalMatch('chess', currentUserId, snap);
      if (mode === 'pvp' && localTicketIdRef.current) {
        pvpSaverRef.current?.schedule(snap);
      }
    } else if (phase === 'OVER' || phase === 'SETUP') {
      clearLocalMatch('chess', currentUserId);
    }
  }, [mode, phase, difficulty, playerColor, colorChoice, fen, lastMove, history, currentUserId, soloTicketId]);

  useEffect(() => {
    if (propUserId || !isSupabaseConfigured || !supabase) return;
    supabase.auth.getUser().then(({ data }) => {
      setFetchedUserId(data?.user?.id ?? null);
    });
  }, [propUserId]);

  useEffect(() => {
    if (!supabase || !isSupabaseConfigured || !currentUserId || isGuest) return undefined;
    let cancelled = false;
    supabase
      .rpc('get_my_chess_ratings')
      .then(({ data, error }) => {
        if (!cancelled && !error && data?.ok && data.ratings) {
          setRatings({
            bullet: data.ratings.bullet || DEFAULT_RATINGS.bullet,
            blitz: data.ratings.blitz || DEFAULT_RATINGS.blitz,
            rapid: data.ratings.rapid || DEFAULT_RATINGS.rapid,
          });
        }
      })
      .catch(() => {
        // Ignore ratings fetch failure gracefully
      });
    return () => {
      cancelled = true;
    };
  }, [currentUserId, isGuest]);

  const applyOnlineRoom = useCallback(
    (updated) => {
      if (!updated) {
        prevStatusRef.current = null;
        prevPlyRef.current = 0;
        setOnlineRoom(null);
        onActiveRoomChangeRef.current?.(null);
        return;
      }

      const prev = prevStatusRef.current;
      const prevPly = prevPlyRef.current;
      const nextPly = Number(updated?.state?.ply) || 0;
      prevStatusRef.current = updated.status;
      prevPlyRef.current = nextPly;

      setOnlineRoom(updated);
      onActiveRoomChangeRef.current?.(updated);

      if (updated.status === 'playing') {
        setMode('online');
        setPhase('PLAYING');
        if (prev !== 'playing') {
          onSyncWalletRef.current?.();
        } else if (nextPly > prevPly) {
          const hist = Array.isArray(updated?.state?.history) ? updated.state.history : [];
          playMoveCueFromSan(hist[hist.length - 1]);
        }
      } else if (updated.status === 'finished') {
        setMode('online');
        setPhase('OVER');
        if (prev !== 'finished') {
          onSyncWalletRef.current?.();
          refreshChessRatings();
        }
      } else if (updated.status === 'cancelled') {
        prevStatusRef.current = null;
        prevPlyRef.current = 0;
        setOnlineRoom(null);
        onActiveRoomChangeRef.current?.(null);
        setPhase('ONLINE_LOBBY');
      }
    },
    [refreshChessRatings]
  );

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

  // Smooth clock countdown tick for online games
  useEffect(() => {
    if (mode !== 'online' || phase !== 'PLAYING') return undefined;
    const id = setInterval(() => setClockTick(Date.now()), 200);
    return () => clearInterval(id);
  }, [mode, phase]);

  const isOnline = mode === 'online';
  const onlinePlayers = Array.isArray(onlineRoom?.players) ? onlineRoom.players : [];
  const myOnlineSeat = onlinePlayers.find((p) => p.id === currentUserId) || null;
  const oppOnlineSeat = onlinePlayers.find((p) => p.id !== currentUserId) || null;
  const presence = useRoomPresence({
    roomCode: onlineRoomCode,
    players: onlinePlayers,
    currentUserId,
    enabled: isOnline && phase === 'PLAYING' && onlineRoom?.status === 'playing',
  });
  const onlineState = onlineRoom?.state || {};
  const hasServerClocks =
    isOnline &&
    onlineState.clocks &&
    typeof onlineState.clocks.w === 'number' &&
    typeof onlineState.clocks.b === 'number';

  const activeFen = isOnline ? (onlineState.fen || new Chess().fen()) : fen;
  const activeHistory = useMemo(
    () => (isOnline ? (Array.isArray(onlineState.history) ? onlineState.history : []) : history),
    [isOnline, onlineState.history, history]
  );
  const activeLastMove = isOnline ? onlineState.lastMove : lastMove;
  const activeResult = isOnline ? onlineState.result : result;

  const chess = useMemo(() => rebuildChessFromHistory(activeHistory, activeFen), [activeHistory, activeFen]);
  const turn = chess.turn();
  const isServerBot = mode === 'bot' && Boolean(soloTicketId) && Boolean(onSoloServerAction);
  const isBotTurn = mode === 'bot' && turn !== playerColor;
  const botThinking = phase === 'PLAYING' && mode === 'bot' && (isServerBot ? soloBusy : isBotTurn);
  const isMyOnlineTurn = isOnline && myOnlineSeat?.color === turn;

  const liveClocks = hasServerClocks
    ? getLiveClocks(onlineState, onlineRoom?.status, clockTick)
    : null;
  const myColor = myOnlineSeat?.color || 'w';
  const oppColor = oppOnlineSeat?.color || (myColor === 'w' ? 'b' : 'w');
  const myClockMs = liveClocks ? liveClocks[myColor] : null;
  const oppClockMs = liveClocks ? liveClocks[oppColor] : null;

  const turnElapsedSec =
    isOnline && onlineState.turnStartedAt
      ? Math.max(0, Math.floor((clockTick - Date.parse(onlineState.turnStartedAt)) / 1000))
      : 0;
  const secondsUntilLegacyTimeout = Math.max(0, 180 - turnElapsedSec);
  const canClaimTimeout =
    isOnline &&
    phase === 'PLAYING' &&
    !isMyOnlineTurn &&
    (hasServerClocks ? oppClockMs === 0 : secondsUntilLegacyTimeout === 0);

  const activeTcConfig = getTimeControlConfig(onlineState.timeControl || timeControl);

  const legalTargets = useMemo(() => {
    if (!selectedSq || phase !== 'PLAYING') return [];
    if (mode === 'bot' && (isBotTurn || soloBusy)) return [];
    if (isOnline && (!isMyOnlineTurn || onlineBusy)) return [];
    return chess.moves({ square: selectedSq, verbose: true }).map((m) => m.to);
  }, [chess, selectedSq, phase, mode, isBotTurn, soloBusy, isOnline, isMyOnlineTurn, onlineBusy]);

  const clearSoloBotState = useCallback(() => {
    soloTicketIdRef.current = null;
    soloPlyRef.current = 0;
    setSoloTicketId(null);
    setSoloBusy(false);
    setSoloError('');
  }, []);

  const startGame = async () => {
    if (mode === 'online') {
      setOnlineError('');
      setPhase('ONLINE_LOBBY');
      return;
    }
    clearSoloBotState();
    pvpSaverRef.current?.reset();
    localTicketIdRef.current = null;
    const matchMode = mode === 'pvp' ? 'local_pvp' : `bot_${difficulty}`;
    let startRes = null;
    let serverColor = null;
    if (onStartSession) {
      const res = await onStartSession(matchMode, { colorChoice });
      if (!res?.ok) return;
      startRes = res;
      if (mode === 'pvp') localTicketIdRef.current = res.ticketId || null;
      if (res.playerColor === 'w' || res.playerColor === 'b') serverColor = res.playerColor;
    }
    if (mode === 'bot') {
      const resolvedColor = serverColor
        ? serverColor
        : colorChoice === 'random' ? (Math.random() < 0.5 ? 'w' : 'b') : colorChoice;
      setPlayerColor(resolvedColor);
    }
    const useServerBot = mode === 'bot' && Boolean(startRes?.ticketId) && Boolean(onSoloServerActionRef.current);
    const fresh = new Chess();
    if (useServerBot) {
      const startHist = Array.isArray(startRes.history) ? startRes.history : [];
      const startFen = typeof startRes.fen === 'string' && startRes.fen ? startRes.fen : fresh.fen();
      const startPly = Number.isInteger(startRes.ply) ? startRes.ply : startHist.length;
      soloTicketIdRef.current = startRes.ticketId;
      soloPlyRef.current = startPly;
      setSoloTicketId(startRes.ticketId);
      setFen(startFen);
      setLastMove(startRes.lastMove || null);
      setHistory(startHist);
      if (startRes.botMove?.san) playMoveCueFromSan(startRes.botMove.san);
    } else {
      setFen(fresh.fen());
      setLastMove(null);
      setHistory([]);
    }
    setSelectedSq(null);
    setResult(null);
    setPhase('PLAYING');
  };

  const finishIfOver = useCallback(
    (nextChess, fullHistory = history, colorOverride = playerColor) => {
      const status = getChessStatus(nextChess);
      if (!status.isOver) return false;
      pvpSaverRef.current?.reset();
      localTicketIdRef.current = null;
      setResult(status);
      setPhase('OVER');
      clearSoloBotState();
      if (mode === 'bot' && status.winner !== 'draw') {
        onMatchEnd?.(status.winner === colorOverride, null, { history: fullHistory });
      } else if (mode === 'pvp' && status.winner !== 'draw') {
        onMatchEnd?.(true, null, { history: fullHistory });
      }
      return true;
    },
    [mode, playerColor, history, onMatchEnd, clearSoloBotState]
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

      if (isServerBot) {
        const ticketId = soloTicketIdRef.current;
        const callSolo = onSoloServerActionRef.current;
        if (!ticketId || !callSolo || soloBusy) return false;
        setSoloBusy(true);
        setSoloError('');
        setSelectedSq(null);
        const res = await callSolo({
          action: 'chess_move',
          ticketId,
          expectedPly: soloPlyRef.current,
          from,
          to,
          promotion: 'q',
        });
        setSoloBusy(false);
        if (!res?.ok) {
          if (res?.error === 'stale_state' || res?.error === 'game_already_over') {
            const syncHist = Array.isArray(res.history) ? res.history : history;
            const syncFen = typeof res.fen === 'string' && res.fen ? res.fen : fen;
            const syncPly = Number.isInteger(res.ply) ? res.ply : syncHist.length;
            const syncColor = res.playerColor === 'b' ? 'b' : playerColor;
            soloPlyRef.current = syncPly;
            setPlayerColor(syncColor);
            setFen(syncFen);
            setHistory(syncHist);
            setLastMove(res.lastMove || null);
            if (res.result?.isOver) {
              finishIfOver(rebuildChessFromHistory(syncHist, syncFen), syncHist, syncColor);
            } else {
              setSoloError('Board resynced with server. Make your move.');
            }
            return false;
          }
          if (res?.error === 'account_banned') {
            setSoloError('Your account has been suspended.');
            onSyncWalletRef.current?.();
            return false;
          }
          setSoloError(
            res?.error === 'illegal_move'
              ? 'Illegal move.'
              : res?.error === 'network_error'
                ? 'Network error. Retry your move.'
                : 'Move rejected by server.'
          );
          return false;
        }
        const nextHist = Array.isArray(res.history) ? res.history : history;
        const nextFen = typeof res.fen === 'string' && res.fen ? res.fen : fen;
        const nextPly = Number.isInteger(res.ply) ? res.ply : nextHist.length;
        const resolvedColor = res.playerColor === 'b' ? 'b' : playerColor;
        soloPlyRef.current = nextPly;
        setPlayerColor(resolvedColor);
        setFen(nextFen);
        setHistory(nextHist);
        setLastMove(res.lastMove || null);
        const nextChess = rebuildChessFromHistory(nextHist, nextFen);
        const over = res.result?.isOver
          ? finishIfOver(nextChess, nextHist, resolvedColor)
          : finishIfOver(nextChess, nextHist, resolvedColor);
        if (!over) playMoveCueFromSan(res.botMove?.san || res.playerMove?.san);
        return true;
      }

      const next = rebuildChessFromHistory(history, fen);
      const move = next.move({ from, to, promotion: 'q' });
      if (!move) return false;

      setFen(next.fen());
      setLastMove({ from: move.from, to: move.to });
      const nextHist = [...history, move.san];
      setHistory(nextHist);
      setSelectedSq(null);
      const over = finishIfOver(next, nextHist);
      if (!over) playMoveCueFromSan(move.san);
      return true;
    },
    [isOnline, onlineRoomCode, onlineBusy, callChessServer, applyOnlineRoom, isServerBot, soloBusy, playerColor, fen, history, finishIfOver]
  );

  useEffect(() => {
    if (phase !== 'PLAYING' || mode !== 'bot' || isServerBot || !isBotTurn) return undefined;
    const timer = setTimeout(() => {
      const best = chooseBestChessMove(fen, difficulty, history);
      if (best) {
        executeMove(best.from, best.to);
      }
    }, 320);

    return () => clearTimeout(timer);
  }, [phase, mode, isServerBot, isBotTurn, fen, difficulty, history, executeMove]);

  const handleSquareClick = (sq) => {
    if (phase !== 'PLAYING' || botThinking || onlineBusy || soloBusy) return;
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
    if (isOnline || mode === 'bot' || phase !== 'PLAYING' || botThinking || history.length === 0) return;
    const replay = new Chess();
    const nextHistory = history.slice(0, history.length - 1);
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
      if (
        !window.confirm(
          'Are you sure you want to resign? Your opponent wins immediately and you will not be able to rejoin this match.'
        )
      ) {
        return;
      }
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
    clearSoloBotState();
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
    } else if (res?.error === 'timeout_not_reached' && Number.isFinite(res?.remaining_ms)) {
      setOnlineError(`Opponent still has ${(res.remaining_ms / 1000).toFixed(1)}s left.`);
    } else {
      setOnlineError('Opponent still has time left.');
    }
  };

  const handleClaimDisconnect = async () => {
    if (!isOnline || !onlineRoomCode || onlineBusy) return;
    setOnlineBusy(true);
    setOnlineError('');
    const res = await callChessServer({ action: 'claim_disconnect', code: onlineRoomCode });
    setOnlineBusy(false);
    if (res?.ok) {
      applyOnlineRoom(res.room);
    } else if (res?.error === 'account_banned') {
      setOnlineError('Your account has been suspended.');
      onSyncWalletRef.current?.();
    } else if (res?.error === 'disconnect_grace_active' && Number.isFinite(res?.remaining_ms)) {
      setOnlineError(`Disconnect grace active (${Math.ceil(res.remaining_ms / 1000)}s left).`);
    } else {
      setOnlineError('Opponent is still connected.');
    }
  };

  const renderTimeControlPicker = () => {
    const selectedCategory = getCategoryForTimeControl(timeControl);
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', width: '100%' }}>
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', justifyContent: 'center' }}>
          {CHESS_CATEGORIES.map((cat) => {
            const isActive = selectedCategory === cat.id;
            const catRating = ratings[cat.id]?.rating ?? DEFAULT_ELO;
            return (
              <button
                key={cat.id}
                type="button"
                className={`pixel-tab pixel-tab-sm ${isActive ? 'active' : ''}`}
                style={{
                  borderColor: cat.color,
                  color: isActive ? '#facc15' : cat.color,
                  touchAction: 'manipulation',
                }}
                onClick={() => setTimeControl(TIME_CONTROLS_BY_CATEGORY[cat.id][0])}
              >
                {isGuest ? cat.label : `${cat.label} (${catRating})`}
              </button>
            );
          })}
        </div>

        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', justifyContent: 'center' }}>
          {TIME_CONTROLS_BY_CATEGORY[selectedCategory].map((tcId) => {
            const isActive = timeControl === tcId;
            return (
              <button
                key={tcId}
                type="button"
                className={`pixel-tab pixel-tab-sm ${isActive ? 'active' : ''}`}
                style={{
                  borderColor: isActive ? '#facc15' : '#334a8a',
                  color: isActive ? '#facc15' : '#e2e8f0',
                  minWidth: '58px',
                  touchAction: 'manipulation',
                }}
                onClick={() => setTimeControl(tcId)}
              >
                {tcId}
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  if (phase === 'ONLINE_LOBBY') {
    const selectedCfg = getTimeControlConfig(timeControl);
    return (
      <ChessQueuePanel
        entryCost={entryCost}
        accentColor="#10b981"
        currentUserId={currentUserId}
        activeRoom={onlineRoom}
        selectedTimeControl={selectedCfg}
        onRoomChange={(room) => {
          setSelectedSq(null);
          applyOnlineRoom(room);
        }}
        onCallServer={callChessServer}
        onSyncWallet={onSyncWallet}
        isGuest={isGuest}
        onBack={() => {
          prevStatusRef.current = null;
          prevPlyRef.current = 0;
          setOnlineRoom(null);
          setPhase('SETUP');
        }}
        renderCreateExtras={renderTimeControlPicker}
        formatRoomMeta={(room) => {
          const cfg = getTimeControlConfig(room?.state?.timeControl);
          const hostElo = Number(room?.players?.[0]?.rating);
          const eloText = Number.isFinite(hostElo) ? ` \u2022 ELO ${hostElo}` : '';
          return `${cfg.label} ${cfg.category.toUpperCase()}${eloText}`;
        }}
        renderWaitingMeta={(room) => {
          const cfg = getTimeControlConfig(room?.state?.timeControl);
          const label = room?.is_public === false ? 'UNRANKED' : 'RATED';
          return `${cfg.label} ${cfg.category.toUpperCase()} \u2022 ${label}`;
        }}
      />
    );
  }

  if (phase === 'SETUP') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '18px', width: '100%', maxWidth: '480px' }}>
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

        {mode === 'online' && (
          <div
            style={{
              width: '100%',
              background: '#0b1021',
              border: '2px solid #263566',
              padding: '12px',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: '10px',
            }}
          >
            <div style={{ fontFamily: 'var(--font-pixel)', fontSize: '8px', color: '#22d3ee' }}>
              {isGuest ? 'TIME CONTROL' : 'TIME CONTROL & YOUR ELO'}
            </div>
            {renderTimeControlPicker()}
          </div>
        )}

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
                className={`pixel-tab ${colorChoice === 'w' ? 'active' : ''}`}
                style={{ touchAction: 'manipulation' }}
                onClick={() => setColorChoice('w')}
              >
                {'\u2654'} PLAY WHITE
              </button>
              <button
                type="button"
                className={`pixel-tab ${colorChoice === 'b' ? 'active' : ''}`}
                style={{ touchAction: 'manipulation' }}
                onClick={() => setColorChoice('b')}
              >
                {'\u265A'} PLAY BLACK
              </button>
              <button
                type="button"
                className={`pixel-tab ${colorChoice === 'random' ? 'active' : ''}`}
                style={{ touchAction: 'manipulation' }}
                onClick={() => setColorChoice('random')}
              >
                {'\u{1F3B2}'} RANDOM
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
      : activeResult.reason.includes('RESIGNED') ||
          activeResult.reason.includes('TIMED OUT') ||
          activeResult.reason.includes('FLAGGED') ||
          activeResult.reason.includes('DISCONNECTED') ||
          activeResult.reason.includes('WAS SUSPENDED')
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
  const myEloChange = settlement?.elo_changes?.[currentUserId];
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
  const formatOnlineElo = (change) => {
    if (!change || !Number.isFinite(change.after)) return '';
    const d = Number(change.delta) || 0;
    const signed = d >= 0 ? `+${d}` : `${d}`;
    return `ELO ${change.after} (${signed})`;
  };
  const unrankedTag =
    settlement?.ranked === false
      ? settlement.unranked_reason === 'early_resign'
        ? 'UNRANKED (EARLY RESIGN)'
        : 'UNRANKED (PRIVATE ROOM)'
      : '';
  const onlineSubtitle =
    isOnline && settlement
      ? settlement.type === 'draw'
        ? [
            activeResult?.reason || 'DRAW',
            unrankedTag,
            `REFUNDED ${settlement.refund} COINS`,
            '\u{1F3C6} 0 TROPHIES',
            settlement.ranked === false ? '0 ELO' : formatOnlineElo(myEloChange),
          ]
            .filter(Boolean)
            .join(' \u2022 ')
        : onlineWon
          ? [
              activeResult?.reason || '',
              unrankedTag,
              settlement.ranked === false
                ? `REFUNDED ${settlement.payout} COINS`
                : `+${settlement.payout} COINS`,
              settlement.ranked === false
                ? '\u{1F3C6} 0 TROPHIES'
                : formatOnlineTrophy(myTrophyChange, settlement.trophies || 0),
              settlement.ranked === false ? '0 ELO' : formatOnlineElo(myEloChange),
            ]
              .filter(Boolean)
              .join(' \u2022 ')
          : [
              activeResult?.reason || 'DEFEAT',
              unrankedTag,
              settlement.ranked === false
                ? '\u{1F3C6} 0 TROPHIES'
                : myTrophyChange
                  ? formatOnlineTrophy(myTrophyChange, 0)
                  : '',
              settlement.ranked === false ? '0 ELO' : formatOnlineElo(myEloChange),
            ]
              .filter(Boolean)
              .join(' \u2022 ')
      : activeResult?.reason || '';

  const renderClockBar = (seat, clockMs, isActiveTurn, fallbackLabel) => {
    const isLow = typeof clockMs === 'number' && clockMs < 10_000;
    const catAccent = getCategoryAccent(activeTcConfig.category);
    const borderColor = isLow && isActiveTurn
      ? '#f43f5e'
      : isActiveTurn
        ? catAccent
        : '#263566';
    const bg = isLow && isActiveTurn
      ? '#4c0519'
      : isActiveTurn
        ? '#131b36'
        : '#0b1021';
    const seatRating = Number(seat?.rating);
    return (
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: '8px',
          width: '100%',
          maxWidth: '100%',
          background: bg,
          border: `3px solid ${borderColor}`,
          padding: '8px 12px',
          fontFamily: 'var(--font-pixel)',
          fontSize: 'clamp(8px, 2.2vw, 10px)',
        }}
      >
        <span style={{ color: isActiveTurn ? '#f8fafc' : '#94a3b8', overflowWrap: 'anywhere' }}>
          {seat?.color === 'w' ? '\u2654' : '\u265A'} @{seat?.username || fallbackLabel}
          {Number.isFinite(seatRating) ? (
            <span style={{ color: '#facc15', marginLeft: '6px' }}>({seatRating})</span>
          ) : null}
        </span>
        {typeof clockMs === 'number' && (
          <span
            style={{
              color: isLow && isActiveTurn ? '#fecdd3' : isActiveTurn ? '#22d3ee' : '#64748b',
              fontSize: 'clamp(10px, 2.8vw, 13px)',
              minWidth: '64px',
              textAlign: 'right',
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {formatClockMs(clockMs)}
          </span>
        )}
      </div>
    );
  };

  return (
    <>
    <div className="game-auto-layout">
      <div className="game-hud-top">
      {isOnline && onlineRoom && (
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '8px',
            width: '100%',
            maxWidth: '100%',
            background: '#0b1021',
            border: '2px solid #22d3ee',
            padding: '7px 12px',
            fontFamily: 'var(--font-pixel)',
            fontSize: '8px',
          }}
        >
          <span style={{ color: '#22d3ee' }}>
            ROOM {onlineRoom.code}
          </span>
          <span style={{ color: getCategoryAccent(activeTcConfig.category) }}>
            {activeTcConfig.label} {activeTcConfig.category.toUpperCase()}
          </span>
        </div>
      )}

      {isOnline && onlineRoom && renderClockBar(oppOnlineSeat, oppClockMs, !isMyOnlineTurn && phase === 'PLAYING', 'opponent')}

      {isOnline && phase === 'PLAYING' && presence.disconnectedOpponents.length > 0 && (
        <div
          style={{
            width: '100%',
            maxWidth: '100%',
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
                  : hasServerClocks
                    ? `@${oppOnlineSeat?.username || 'OPPONENT'}'S TURN`
                    : `@${oppOnlineSeat?.username || 'OPPONENT'}'S TURN (${secondsUntilLegacyTimeout}s)`
                : `${turn === 'w' ? '\u2654 WHITE' : '\u265A BLACK'}'S TURN`}
      </div>

      {(onlineError || soloError) && (
        <div style={{ color: '#fecdd3', fontFamily: 'var(--font-pixel)', fontSize: '9px', textAlign: 'center' }}>
          {onlineError || soloError}
        </div>
      )}

      </div>

      <div className="game-board-slot">
      <div
        className="game-board-frame"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(8, minmax(0, 1fr))',
          gridTemplateRows: 'repeat(8, minmax(0, 1fr))',
          width: '100%',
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
                  cursor: phase === 'PLAYING' && (!isBotTurn && !soloBusy && (!isOnline || isMyOnlineTurn)) ? 'pointer' : 'default',
                  padding: 0,
                  userSelect: 'none',
                  WebkitUserSelect: 'none',
                  touchAction: 'manipulation',
                  WebkitTapHighlightColor: 'transparent',
                }}
              >
                {piece && (
                  <span
                    className="chess-piece-glyph"
                    style={{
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
      </div>

      <div className="game-hud-bottom">
      {isOnline && onlineRoom && renderClockBar(myOnlineSeat, myClockMs, isMyOnlineTurn && phase === 'PLAYING', 'you')}

      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
        {!isOnline && mode !== 'bot' && (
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
        {canClaimTimeout && (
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
        <button
          type="button"
          className="pixel-tab"
          style={{ touchAction: 'manipulation' }}
          onClick={handleResign}
          disabled={phase !== 'PLAYING' || onlineBusy || soloBusy}
        >
          {'\u{1F3F3}\uFE0F'} RESIGN
        </button>
        {phase !== 'PLAYING' && (
          <button
            type="button"
            className="pixel-tab"
            style={{ touchAction: 'manipulation' }}
            onClick={() => {
              prevStatusRef.current = null;
              prevPlyRef.current = 0;
              clearSoloBotState();
              setOnlineRoom(null);
              setPhase('SETUP');
            }}
          >
            CHANGE MODE
          </button>
        )}
      </div>

      {activeHistory.length > 0 && (
        <div
          style={{
            maxWidth: '100%',
            width: '100%',
            background: '#0b1021',
            border: '2px solid #334155',
            padding: '8px 10px',
            fontSize: 'clamp(14px, 3vw, 16px)',
            color: '#cbd5e1',
            maxHeight: '96px',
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
      </div>
    </div>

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
                  prevPlyRef.current = 0;
                  setOnlineRoom(null);
                  setPhase('ONLINE_LOBBY');
                }
              : startGame
          }
          secondaryLabel="CHANGE MODE"
          onSecondary={() => {
            prevStatusRef.current = null;
            prevPlyRef.current = 0;
            clearSoloBotState();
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
          accentColor="#10b981"
          onSyncWallet={onSyncWallet}
        />
      )}
    </>
  );
}