import { useState, useRef, useCallback, useEffect, lazy, Suspense } from 'react';
import { Link } from 'react-router-dom';
import { TROPHY_ROWS } from '../data/games';
import { playSound } from '../soundEngine';
import { formatModeBadge, formatProgressHint } from '../cloudSave';

const SnakeGame = lazy(() => import('../games/snake/SnakeGame'));
const Game2048 = lazy(() => import('../games/game2048/Game2048'));
const MinesweeperGame = lazy(() => import('../games/minesweeper/MinesweeperGame'));
const SudokuGame = lazy(() => import('../games/sudoku/SudokuGame'));
const SolitaireGame = lazy(() => import('../games/solitaire/SolitaireGame'));
const WordleGame = lazy(() => import('../games/wordle/WordleGame'));
const PathToDoomGame = lazy(() => import('../games/path-to-doom/PathToDoomGame'));
const LudoGame = lazy(() => import('../games/ludo/LudoGame'));
const DotsAndBoxesGame = lazy(() => import('../games/dots-and-boxes/DotsAndBoxesGame'));
const ChessGame = lazy(() => import('../games/chess/ChessGame'));

function formatTrophyDelta(delta, isAtFloor = false) {
  const unit = Math.abs(delta) === 1 ? 'TROPHY' : 'TROPHIES';
  if (delta > 0) return `\u{1F3C6} +${delta} ${unit}`;
  if (delta < 0) return `\u{1F3C6} ${delta} ${unit}`;
  return isAtFloor ? '\u{1F3C6} 0 TROPHIES (FLOOR)' : '\u{1F3C6} 0 TROPHIES';
}

export default function GameShell({
  game,
  coins,
  isCloudMode,
  currentUserId,
  activeRoom,
  activeRoomsLoaded,
  onActiveRoomChange,
  onSyncWallet,
  onStartCloudGame,
  onFinishCloudGame,
  onSoloServerAction,
  clockOffsetMs = 0,
  onSpendLocalCoins,
  onRecordLocalWin,
  onRecordLocalLoss,
  lockState,
  bannedInfo,
  onSignIn,
  onRetryProfile,
  onSignOut,
  isGuest = false,
}) {
  const [showHelp, setShowHelp] = useState(false);
  const [rewardBanner, setRewardBanner] = useState(null); // { text, tone: 'win' | 'loss' | 'neutral' }
  const [entryError, setEntryError] = useState('');
  const [ticketErrorMsg, setTicketErrorMsg] = useState('');
  const [entered, setEntered] = useState(false);
  const [gameKey, setGameKey] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [sessionState, setSessionState] = useState({
    key: null,
    daily: null,
    nonDaily: null,
    selectedResume: null,
    dismissedPrompt: false,
    abandoning: false,
    abandonError: '',
    loadError: '',
  });
  const [sessionNonce, setSessionNonce] = useState(0);

  const mountedRef = useRef(true);
  const pendingTicketRef = useRef(null);
  const hasSettledMatchRef = useRef(false);
  const signInTimerRef = useRef(null);
  const enteredNativeFsRef = useRef(false);

  const shouldCheckSessions =
    isCloudMode &&
    !isGuest &&
    lockState === 'ready' &&
    Boolean(currentUserId) &&
    Boolean(onSoloServerAction);
  const sessionCheckKey = shouldCheckSessions
    ? `${currentUserId}:${game.id}:${sessionNonce}`
    : null;
  const sessionsLoaded = !shouldCheckSessions || sessionState.key === sessionCheckKey;
  const activeDaily = sessionsLoaded && sessionState.key === sessionCheckKey ? sessionState.daily : null;
  const activeNonDaily = sessionsLoaded && sessionState.key === sessionCheckKey ? sessionState.nonDaily : null;
  const hasActiveDaily = Boolean(activeDaily?.found && !activeDaily?.completed && activeDaily?.ticketId);
  const completedDailyDate = activeDaily?.found && activeDaily?.completed ? (activeDaily.dateKey || null) : null;
  const hasActiveNonDaily = Boolean(activeNonDaily?.found && activeNonDaily?.ticketId);
  const selectedResume =
    sessionState.key === sessionCheckKey ? sessionState.selectedResume : null;
  const dismissedPrompt =
    sessionState.key === sessionCheckKey ? sessionState.dismissedPrompt : false;
  const sessionLoadError =
    sessionsLoaded && sessionState.key === sessionCheckKey ? (sessionState.loadError || '') : '';

  useEffect(() => {
    if (!shouldCheckSessions || !sessionCheckKey || sessionState.key === sessionCheckKey) {
      return undefined;
    }
    let cancelled = false;
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    (async () => {
      let res = null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          res = await onSoloServerAction({ action: 'get_active_sessions', gameId: game.id });
        } catch {
          res = { ok: false, error: 'network_error' };
        }
        if (cancelled || !mountedRef.current) return;
        if (res?.ok || res?.error === 'account_banned' || res?.error === 'invalid_game') break;
        if (attempt === 0) {
          await wait(400);
          if (cancelled || !mountedRef.current) return;
        }
      }
      if (!res?.ok) {
        const errCode = String(res?.error || 'network_error');
        console.warn('[GameShell] get_active_sessions failed', game.id, errCode);
        setSessionState({
          key: sessionCheckKey,
          daily: null,
          nonDaily: null,
          selectedResume: null,
          dismissedPrompt: false,
          abandoning: false,
          abandonError: '',
          loadError: errCode,
        });
        return;
      }
      const daily = res.daily || null;
      const nonDaily = res.nonDaily || null;
      const dailyActive = Boolean(daily?.found && !daily?.completed && daily?.ticketId);
      const nonDailyActive = Boolean(nonDaily?.found && nonDaily?.ticketId);
      let autoSelected = null;
      if (dailyActive && !nonDailyActive) {
        autoSelected = {
          kind: 'daily',
          ticketId: daily.ticketId,
          mode: 'daily',
          dateKey: daily.dateKey || res?.dateKey || null,
          resumeState: daily,
          clientState: daily.clientState || null,
        };
        pendingTicketRef.current = Promise.resolve({
          ok: true,
          ticketId: daily.ticketId,
          mode: 'daily',
        });
        hasSettledMatchRef.current = false;
      }
      setSessionState({
        key: sessionCheckKey,
        daily,
        nonDaily,
        selectedResume: autoSelected,
        dismissedPrompt: false,
        abandoning: false,
        abandonError: '',
        loadError: '',
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [shouldCheckSessions, sessionCheckKey, sessionState.key, onSoloServerAction, game.id]);

  const handleContinueDaily = useCallback(() => {
    if (!activeDaily?.ticketId) return;
    pendingTicketRef.current = Promise.resolve({
      ok: true,
      ticketId: activeDaily.ticketId,
      mode: 'daily',
    });
    hasSettledMatchRef.current = false;
    setEntered(true);
    setRewardBanner(null);
    setEntryError('');
    setSessionState((prev) => ({
      ...prev,
      selectedResume: {
        kind: 'daily',
        ticketId: activeDaily.ticketId,
        mode: 'daily',
        dateKey: activeDaily.dateKey || null,
        resumeState: activeDaily,
        clientState: activeDaily.clientState || null,
      },
      dismissedPrompt: true,
      abandonError: '',
    }));
    setGameKey((k) => k + 1);
  }, [activeDaily]);

  const handleContinueNonDaily = useCallback(() => {
    if (!activeNonDaily?.ticketId) return;
    const m = String(activeNonDaily.mode || 'default').toLowerCase();
    pendingTicketRef.current = Promise.resolve({
      ok: true,
      ticketId: activeNonDaily.ticketId,
      mode: m,
    });
    hasSettledMatchRef.current = false;
    setEntered(true);
    setRewardBanner(null);
    setEntryError('');
    setSessionState((prev) => ({
      ...prev,
      selectedResume: {
        kind: 'non_daily',
        ticketId: activeNonDaily.ticketId,
        mode: m,
        resumeState: activeNonDaily.resumeState || {},
        clientState: activeNonDaily.clientState || null,
      },
      dismissedPrompt: true,
      abandonError: '',
    }));
    setGameKey((k) => k + 1);
  }, [activeNonDaily]);

  const handleStartNewInstead = useCallback(async () => {
    if (!activeNonDaily?.ticketId || !onSoloServerAction) return;
    setSessionState((prev) => ({ ...prev, abandoning: true, abandonError: '' }));
    const res = await Promise.resolve(
      onSoloServerAction({ action: 'abandon_ticket', ticketId: activeNonDaily.ticketId })
    ).catch(() => ({ ok: false, error: 'network_error' }));
    if (!mountedRef.current) return;
    if (!res?.ok) {
      setSessionState((prev) => ({
        ...prev,
        abandoning: false,
        abandonError: 'Could not discard previous game. Please try again.',
      }));
      return;
    }
    try {
      localStorage.removeItem(`gaming_arena_local_match_v1:${currentUserId || 'guest'}:${game.id}`);
    } catch {
      // Ignore storage errors
    }
    let nextDailyResume = null;
    if (hasActiveDaily && activeDaily?.ticketId) {
      nextDailyResume = {
        kind: 'daily',
        ticketId: activeDaily.ticketId,
        mode: 'daily',
        dateKey: activeDaily.dateKey || null,
        resumeState: activeDaily,
        clientState: activeDaily.clientState || null,
      };
      pendingTicketRef.current = Promise.resolve({
        ok: true,
        ticketId: activeDaily.ticketId,
        mode: 'daily',
      });
    } else {
      pendingTicketRef.current = null;
    }
    hasSettledMatchRef.current = false;
    setSessionState((prev) => ({
      ...prev,
      nonDaily: null,
      selectedResume: nextDailyResume,
      dismissedPrompt: true,
      abandoning: false,
      abandonError: '',
    }));
    setGameKey((k) => k + 1);
  }, [activeNonDaily, activeDaily, hasActiveDaily, onSoloServerAction, currentUserId, game.id]);

  const handleLockedSignIn = useCallback(() => {
    playSound('locked');
    if (signInTimerRef.current) return;
    signInTimerRef.current = setTimeout(() => {
      signInTimerRef.current = null;
      onSignIn?.();
    }, 240);
  }, [onSignIn]);

  const handleRoomChange = useCallback(
    (room) => onActiveRoomChange?.(game.id, room),
    [onActiveRoomChange, game.id]
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (signInTimerRef.current) {
        clearTimeout(signInTimerRef.current);
        signInTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (!entryError) return;
    const id = setTimeout(() => setEntryError(''), 4000);
    return () => clearTimeout(id);
  }, [entryError]);

  const exitFullscreenMode = useCallback(() => {
    enteredNativeFsRef.current = false;
    setIsFullscreen(false);
    const exit = document.exitFullscreen || document.webkitExitFullscreen;
    if (typeof exit === 'function' && (document.fullscreenElement || document.webkitFullscreenElement)) {
      try {
        exit.call(document)?.catch?.(() => {});
      } catch {
        // Ignore fullscreen exit errors
      }
    }
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (isFullscreen) {
      exitFullscreenMode();
      return;
    }
    setIsFullscreen(true);
    const rootEl = document.documentElement;
    const req = rootEl.requestFullscreen || rootEl.webkitRequestFullscreen;
    if (typeof req === 'function') {
      try {
        const res = req.call(rootEl);
        if (res && typeof res.then === 'function') {
          res.then(() => {
            enteredNativeFsRef.current = true;
          }).catch(() => {
            enteredNativeFsRef.current = false;
          });
        } else {
          enteredNativeFsRef.current = true;
        }
      } catch {
        enteredNativeFsRef.current = false;
      }
    }
  }, [isFullscreen, exitFullscreenMode]);

  useEffect(() => {
    document.documentElement.classList.toggle('game-fullscreen-active', isFullscreen);
  }, [isFullscreen]);

  useEffect(() => {
    const onFsChange = () => {
      const nativeActive = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
      if (!nativeActive && enteredNativeFsRef.current) {
        enteredNativeFsRef.current = false;
        setIsFullscreen(false);
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange);
      document.documentElement.classList.remove('game-fullscreen-active');
      const exit = document.exitFullscreen || document.webkitExitFullscreen;
      if (typeof exit === 'function' && (document.fullscreenElement || document.webkitFullscreenElement)) {
        try {
          exit.call(document)?.catch?.(() => {});
        } catch {
          // Ignore fullscreen exit errors
        }
      }
    };
  }, []);

  useEffect(() => {
    if (!showHelp && !isFullscreen) return;
    const onKeyDown = (e) => {
      if (e.key !== 'Escape') return;
      if (showHelp) {
        setShowHelp(false);
        return;
      }
      if (
        isFullscreen &&
        !document.querySelector('.modal-backdrop') &&
        !e.target?.closest?.('.room-chat-anchor-panel')
      ) {
        exitFullscreenMode();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showHelp, isFullscreen, exitFullscreenMode]);

  const handleConsumeTicket = useCallback(
    (rawMode = 'default', meta = null) => {
      if (lockState !== 'ready') return false;
      const matchMode = String(rawMode || 'default').toLowerCase().trim() || 'default';

      if (isCloudMode) {
        if (coins < game.cost) {
          setEntryError(
            `NEED ${game.cost} COINS TO PLAY \u2014 WAIT FOR REFILL OR GO BACK TO ARENA`
          );
          return false;
        }

        setEntered(true);
        hasSettledMatchRef.current = false;
        setRewardBanner(null);
        setEntryError('');
        setTicketErrorMsg('');

        const ticketPromise = onStartCloudGame(game.id, matchMode, meta);
        pendingTicketRef.current = ticketPromise;

        ticketPromise.then((res) => {
          if (!mountedRef.current) return;
          if (!res.ok) {
            pendingTicketRef.current = null;
            setTicketErrorMsg(res.message || 'Could not start match.');
          }
        });

        return true;
      }

      const ok = onSpendLocalCoins(game.cost);
      if (!ok) {
        setEntryError(
          `NEED ${game.cost} COINS TO PLAY \u2014 WAIT FOR REFILL OR GO BACK TO ARENA`
        );
        return false;
      }

      setEntered(true);
      hasSettledMatchRef.current = false;
      setRewardBanner(null);
      setEntryError('');
      return true;
    },
    [lockState, isCloudMode, coins, game.cost, game.id, onStartCloudGame, onSpendLocalCoins]
  );

  const handleStartSession = useCallback(
    async (rawMode = 'default', meta = null) => {
      if (lockState !== 'ready') return { ok: false, error: 'locked' };
      const matchMode = String(rawMode || 'default').toLowerCase().trim() || 'default';
      if (isCloudMode) {
        const allowFreeDailyCheck =
          matchMode === 'daily' &&
          (game.id === 'wordle' || game.id === 'path-to-doom' || game.id === 'sudoku');
        if (!allowFreeDailyCheck && coins < game.cost) {
          const msg = `NEED ${game.cost} COINS TO PLAY \u2014 WAIT FOR REFILL OR GO BACK TO ARENA`;
          setEntryError(msg);
          return { ok: false, error: 'insufficient_coins', message: msg };
        }
        setEntered(true);
        hasSettledMatchRef.current = false;
        setRewardBanner(null);
        setEntryError('');
        setTicketErrorMsg('');
        const ticketPromise = onStartCloudGame(game.id, matchMode, meta);
        pendingTicketRef.current = ticketPromise;
        const res = await ticketPromise;
        if (mountedRef.current && !res.ok) {
          pendingTicketRef.current = null;
          if (res.error !== 'daily_already_completed') {
            setTicketErrorMsg(res.message || 'Could not start match.');
          }
        }
        return res;
      }
      const ok = onSpendLocalCoins(game.cost);
      if (!ok) {
        const msg = `NEED ${game.cost} COINS TO PLAY \u2014 WAIT FOR REFILL OR GO BACK TO ARENA`;
        setEntryError(msg);
        return { ok: false, error: 'insufficient_coins', message: msg };
      }
      setEntered(true);
      hasSettledMatchRef.current = false;
      setRewardBanner(null);
      setEntryError('');
      return { ok: true, mode: matchMode };
    },
    [lockState, isCloudMode, coins, game.cost, game.id, onStartCloudGame, onSpendLocalCoins]
  );

  const handleMatchEnd = useCallback(
    async (won, score = null, replay = null) => {
      if (lockState !== 'ready') return;
      if (hasSettledMatchRef.current) return;
      hasSettledMatchRef.current = true;

      if (isCloudMode) {
        const ticketPromise = pendingTicketRef.current;
        if (!ticketPromise) {
          setEntryError('Match ticket missing. Start a new round.');
          return;
        }
        const ticketRes = await ticketPromise;
        if (!mountedRef.current) return;
        if (!ticketRes?.ok || !ticketRes.ticketId) {
          setEntryError(ticketRes?.message || 'Could not verify entry ticket.');
          return;
        }

        const result = await onFinishCloudGame(ticketRes.ticketId, won, score, replay);
        if (!mountedRef.current) return;
        if (!result.ok) {
          setEntryError(result.message || 'Could not save match result.');
          return;
        }

        const hasServerDelta = Number.isFinite(result.trophy_delta);
        const trophyDelta = hasServerDelta
          ? result.trophy_delta
          : won
            ? Number(result.trophies || 0)
            : 0;
        const isAtFloor =
          !won &&
          hasServerDelta &&
          trophyDelta === 0 &&
          result.total_game_trophies === 0;

        if (result.mode === 'local_pvp') {
          setRewardBanner({
            tone: 'neutral',
            text: won
              ? `\u{1FA99} +${result.payout} COINS (LOCAL REFUND \u2022 \u{1F3C6} 0 TROPHIES)`
              : 'LOCAL MATCH \u2022 \u{1F3C6} 0 TROPHIES',
          });
        } else if (won) {
          playSound('coin');
          setRewardBanner({
            tone: 'win',
            text: isGuest || result.is_guest
              ? `\u{1FA99} +${result.payout} COINS (GUEST \u2022 NO TROPHIES OR STREAK)`
              : `\u{1FA99} +${result.payout} COINS (${result.multiplier.toFixed(2)}x \u2022 \u{1F525} ${result.streak} STREAK \u2022 ${formatTrophyDelta(trophyDelta)})`,
          });
        } else {
          setRewardBanner({
            tone: 'loss',
            text: isGuest || result.is_guest
              ? 'DEFEAT \u2022 GUEST MODE (NO TROPHIES OR STREAK)'
              : `DEFEAT \u2022 ${formatTrophyDelta(trophyDelta, isAtFloor)} \u2022 STREAK RESET`,
          });
        }
        return;
      }

      if (won) {
        playSound('coin');
        const { payout, multiplier, streak } = onRecordLocalWin(game.cost);
        setRewardBanner({
          tone: 'win',
          text: `\u{1FA99} +${payout} COINS (${multiplier.toFixed(2)}x \u2022 \u{1F525} ${streak} STREAK)`,
        });
      } else {
        onRecordLocalLoss();
        setRewardBanner({
          tone: 'neutral',
          text: 'OFFLINE MATCH \u2022 STREAK RESET',
        });
      }
    },
    [
      lockState,
      isCloudMode,
      onFinishCloudGame,
      onRecordLocalWin,
      onRecordLocalLoss,
      game.cost,
      isGuest,
    ]
  );

  const gameProps = {
    onMatchEnd: handleMatchEnd,
    onConsumeTicket: handleConsumeTicket,
    onStartSession: handleStartSession,
    onSoloServerAction,
    clockOffsetMs,
    currentUserId,
    entryCost: game.cost,
    canAfford: coins >= game.cost,
    isGuest,
    resumeData: selectedResume,
    completedDailyDate,
    resumeHandled: shouldCheckSessions && !sessionLoadError,
  };

  const onlineProps = {
    ...gameProps,
    currentUserId,
    initialRoom: activeRoom,
    onActiveRoomChange: handleRoomChange,
    onSyncWallet,
  };

  const renderGame = () => {
    if (game.id === 'snake') return <SnakeGame key={gameKey} {...gameProps} />;
    if (game.id === '2048') return <Game2048 key={gameKey} {...gameProps} />;
    if (game.id === 'minesweeper') return <MinesweeperGame key={gameKey} {...gameProps} />;
    if (game.id === 'sudoku') return <SudokuGame key={gameKey} {...gameProps} />;
    if (game.id === 'solitaire') return <SolitaireGame key={gameKey} {...gameProps} />;
    if (game.id === 'wordle') return <WordleGame key={gameKey} {...gameProps} />;
    if (game.id === 'path-to-doom') return <PathToDoomGame key={gameKey} {...gameProps} />;
    if (game.id === 'ludo') return <LudoGame key={gameKey} {...onlineProps} />;
    if (game.id === 'dots-and-boxes') return <DotsAndBoxesGame key={gameKey} {...onlineProps} />;
    if (game.id === 'chess') return <ChessGame key={gameKey} {...onlineProps} />;
    return null;
  };

  const renderLoadingCard = (message) => (
    <div className="lock-card" style={{ borderColor: game.color }}>
      <div style={{ fontSize: '42px', marginBottom: '12px' }}>{game.icon}</div>
      <h2
        style={{
          fontFamily: 'var(--font-pixel)',
          fontSize: 'clamp(12px, 2.8vw, 15px)',
          lineHeight: 1.4,
          color: game.color,
        }}
      >
        {message}
      </h2>
    </div>
  );

  const renderLockCard = () => (
    <div className="lock-card" style={lockState === 'banned' ? { borderColor: '#f43f5e' } : undefined}>
      <div style={{ fontSize: '42px', marginBottom: '12px' }}>{lockState === 'banned' ? '\u26D4' : '\u{1F512}'}</div>
      <h2
        style={{
          fontFamily: 'var(--font-pixel)',
          fontSize: 'clamp(12px, 2.8vw, 15px)',
          lineHeight: 1.4,
          color: lockState === 'banned' ? '#f43f5e' : '#facc15',
          marginBottom: '12px',
        }}
      >
        {lockState === 'banned' ? 'ACCOUNT SUSPENDED' : `SIGN IN TO PLAY ${game.title}`}
      </h2>
      <p
        style={{
          color: lockState === 'banned' ? '#fecdd3' : '#cbd5e1',
          fontSize: 'clamp(18px, 3.6vw, 20px)',
          lineHeight: 1.35,
          marginBottom: '18px',
        }}
      >
        {lockState === 'banned'
          ? (bannedInfo?.reason ? `Reason: ${bannedInfo.reason}` : 'Your account has been suspended by the admin.')
          : lockState === 'loading'
            ? 'Checking your Google account...'
            : lockState === 'profile_error'
              ? 'Could not load your player profile. Retry to unlock this game.'
              : lockState === 'needs_username'
                ? 'Finish picking your username in the popup to unlock this game.'
                : 'Sign in with Google or continue as a Guest to open this game.'}
      </p>

      {lockState === 'banned' && (
        <button
          type="button"
          className="pixel-tab"
          onClick={onSignOut}
          style={{ borderColor: '#f43f5e', color: '#fecdd3' }}
        >
          SIGN OUT
        </button>
      )}

      {lockState === 'signed_out' && (
        <button
          type="button"
          className="pixel-btn"
          data-sound-custom="true"
          onClick={handleLockedSignIn}
          style={{ '--card-color': '#facc15' }}
        >
          SIGN IN
        </button>
      )}

      {lockState === 'profile_error' && (
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', justifyContent: 'center' }}>
          <button
            type="button"
            className="pixel-tab"
            onClick={onRetryProfile}
            style={{ borderColor: '#facc15', color: '#facc15' }}
          >
            RETRY
          </button>
          <button
            type="button"
            className="pixel-tab"
            onClick={onSignOut}
            style={{ borderColor: '#f43f5e', color: '#fecdd3' }}
          >
            SIGN OUT
          </button>
        </div>
      )}
    </div>
  );

  const renderInsufficientCoinsCard = () => (
    <div className="lock-card" style={{ borderColor: game.color }}>
      <div style={{ fontSize: '42px', marginBottom: '12px' }}>{game.icon}</div>
      <h2
        style={{
          fontFamily: 'var(--font-pixel)',
          fontSize: 'clamp(12px, 2.8vw, 15px)',
          lineHeight: 1.4,
          color: game.color,
          marginBottom: '12px',
        }}
      >
        NEED {game.cost} COINS
      </h2>
      <p
        style={{
          color: '#cbd5e1',
          fontSize: 'clamp(18px, 3.6vw, 20px)',
          lineHeight: 1.35,
          marginBottom: '18px',
        }}
      >
        {game.title} costs {'\u{1FA99}'} {game.cost} coins per match. You currently have{' '}
        {'\u{1FA99}'} {coins.toLocaleString()} coins. {isGuest ? 'Guest sessions start with 500 coins and do not receive refills. Sign in with Google for free refills and full rewards!' : 'Wait for your next free refill!'}
      </p>
      <Link to="/" className="pixel-tab" style={{ display: 'inline-block' }}>
        {'\u2190'} BACK TO ARENA
      </Link>
    </div>
  );

  const renderTicketErrorCard = () => (
    <div className="lock-card" style={{ borderColor: '#f43f5e' }}>
      <div style={{ fontSize: '42px', marginBottom: '12px' }}>{game.icon}</div>
      <h2
        style={{
          fontFamily: 'var(--font-pixel)',
          fontSize: 'clamp(12px, 2.8vw, 15px)',
          lineHeight: 1.4,
          color: '#f43f5e',
          marginBottom: '12px',
        }}
      >
        COULD NOT START MATCH
      </h2>
      <p
        style={{
          color: '#fecdd3',
          fontSize: 'clamp(18px, 3.6vw, 20px)',
          lineHeight: 1.35,
          marginBottom: '18px',
        }}
      >
        {ticketErrorMsg}
      </p>
      <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', justifyContent: 'center' }}>
        <button
          type="button"
          className="pixel-tab"
          onClick={() => {
            setTicketErrorMsg('');
            setEntered(false);
            pendingTicketRef.current = null;
            setSessionNonce((n) => n + 1);
            setGameKey((k) => k + 1);
          }}
          style={{ borderColor: '#facc15', color: '#facc15' }}
        >
          TRY AGAIN
        </button>
        <Link to="/" className="pixel-tab">
          {'\u2190'} BACK TO ARENA
        </Link>
      </div>
    </div>
  );

  const waitingForRoomCheck = isCloudMode && game.mode === 'multi' && !activeRoomsLoaded;
  const waitingForSessionCheck = shouldCheckSessions && !sessionsLoaded && !activeRoom;
  const showSessionError =
    shouldCheckSessions &&
    sessionsLoaded &&
    !activeRoom &&
    !selectedResume &&
    !dismissedPrompt &&
    Boolean(sessionLoadError);
  const progressHint = formatProgressHint(game.id, activeNonDaily);
  const showResumePrompt =
    sessionsLoaded &&
    !activeRoom &&
    !selectedResume &&
    !dismissedPrompt &&
    hasActiveNonDaily;
  const showGame =
    entered ||
    Boolean(activeRoom) ||
    Boolean(selectedResume) ||
    hasActiveDaily ||
    (lockState === 'ready' && coins >= game.cost);
  const trophyRule = TROPHY_ROWS.find(
    (row) => row.game.toLowerCase() === game.title.toLowerCase()
  );

  return (
    <div className="game-page">
      <div className="game-page-header">
        <Link to="/" className="back-btn">
          {'\u2190'} BACK TO ARENA
        </Link>
        <h1 className="game-page-title" style={{ color: game.color }}>
          {game.icon} {game.title}
        </h1>
        <div className="game-header-actions">
          <button
            type="button"
            className="pixel-tab pixel-tab-sm"
            style={{ borderColor: '#22d3ee', color: '#22d3ee' }}
            onClick={() => setShowHelp(true)}
          >
            ? HOW TO PLAY
          </button>
          <button
            type="button"
            className="pixel-tab pixel-tab-sm"
            aria-pressed={isFullscreen}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            style={{
              borderColor: isFullscreen ? '#facc15' : '#22c55e',
              color: isFullscreen ? '#facc15' : '#22c55e',
            }}
            onClick={toggleFullscreen}
          >
            {isFullscreen ? '\u2921 EXIT FULLSCREEN' : '\u26F6 FULLSCREEN'}
          </button>
        </div>
      </div>

      {rewardBanner && lockState === 'ready' && (
        <div
          className="toast-banner"
          onClick={() => setRewardBanner(null)}
          title="Click to dismiss"
          style={{
            top: '72px',
            background:
              rewardBanner.tone === 'loss'
                ? '#7f1d1d'
                : rewardBanner.tone === 'neutral'
                  ? '#1e293b'
                  : '#14532d',
            border: `3px solid ${
              rewardBanner.tone === 'loss'
                ? '#f43f5e'
                : rewardBanner.tone === 'neutral'
                  ? '#94a3b8'
                  : '#22c55e'
            }`,
            color:
              rewardBanner.tone === 'loss'
                ? '#fecdd3'
                : rewardBanner.tone === 'neutral'
                  ? '#e2e8f0'
                  : '#bbf7d0',
            cursor: 'pointer',
          }}
        >
          {rewardBanner.text}
        </div>
      )}

      {entryError && lockState === 'ready' && (
        <div
          className="toast-banner"
          onClick={() => setEntryError('')}
          title="Click to dismiss"
          style={{
            top: rewardBanner ? '122px' : '72px',
            background: '#7f1d1d',
            border: '3px solid #f43f5e',
            color: '#fecdd3',
            cursor: 'pointer',
          }}
        >
          {entryError}
        </div>
      )}

      <div className="game-stage">
        {lockState !== 'ready'
          ? renderLockCard()
          : ticketErrorMsg
            ? renderTicketErrorCard()
            : waitingForRoomCheck || waitingForSessionCheck
              ? renderLoadingCard('CHECKING SAVED GAME...')
              : showSessionError
                ? (
                    <div className="lock-card" style={{ borderColor: '#f59e0b' }}>
                      <div style={{ fontSize: '42px', marginBottom: '10px' }}>{game.icon}</div>
                      <h2
                        style={{
                          fontFamily: 'var(--font-pixel)',
                          fontSize: 'clamp(12px, 2.8vw, 15px)',
                          lineHeight: 1.4,
                          color: '#f59e0b',
                          marginBottom: '10px',
                        }}
                      >
                        COULD NOT CHECK SAVED GAME
                      </h2>
                      <p
                        style={{
                          color: '#cbd5e1',
                          fontSize: 'clamp(16px, 3.4vw, 18px)',
                          lineHeight: 1.4,
                          marginBottom: '18px',
                        }}
                      >
                        Saved-game lookup failed ({sessionLoadError.replace(/_/g, ' ')}). Retry to avoid missing an unfinished round.
                      </p>
                      <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', justifyContent: 'center' }}>
                        <button
                          type="button"
                          className="pixel-btn"
                          style={{ '--card-color': '#facc15', padding: '12px 18px' }}
                          onClick={() => setSessionNonce((n) => n + 1)}
                        >
                          RETRY CHECK
                        </button>
                        <button
                          type="button"
                          className="pixel-tab"
                          style={{ borderColor: '#94a3b8', color: '#e2e8f0' }}
                          onClick={() =>
                            setSessionState((prev) => ({
                              ...prev,
                              dismissedPrompt: true,
                            }))
                          }
                        >
                          PLAY ANYWAY
                        </button>
                      </div>
                    </div>
                  )
              : showResumePrompt
                ? (
                    <div className="lock-card" style={{ borderColor: game.color }}>
                      <div style={{ fontSize: '42px', marginBottom: '10px' }}>{game.icon}</div>
                      <h2
                        style={{
                          fontFamily: 'var(--font-pixel)',
                          fontSize: 'clamp(12px, 2.8vw, 15px)',
                          lineHeight: 1.4,
                          color: game.color,
                          marginBottom: '10px',
                        }}
                      >
                        UNFINISHED GAME FOUND
                      </h2>
                      <p
                        style={{
                          color: '#cbd5e1',
                          fontSize: 'clamp(17px, 3.5vw, 19px)',
                          lineHeight: 1.4,
                          marginBottom: '18px',
                        }}
                      >
                        {hasActiveDaily
                          ? `Today\u2019s DAILY challenge is in progress (continue only), and you also have an unfinished ${formatModeBadge(activeNonDaily?.mode)} game${progressHint ? ` (${progressHint})` : ''}.`
                          : `You have an unfinished ${formatModeBadge(activeNonDaily?.mode)} game${progressHint ? ` (${progressHint})` : ''} saved on your account.`}
                      </p>
                      {sessionState.abandonError && (
                        <p style={{ color: '#fda4af', fontSize: '15px', marginBottom: '12px' }}>
                          {sessionState.abandonError}
                        </p>
                      )}
                      <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', justifyContent: 'center' }}>
                        {hasActiveDaily && (
                          <button
                            type="button"
                            className="pixel-btn"
                            style={{ '--card-color': '#c084fc', padding: '12px 18px' }}
                            disabled={sessionState.abandoning}
                            onClick={handleContinueDaily}
                          >
                            CONTINUE TODAY&apos;S DAILY
                          </button>
                        )}
                        <button
                          type="button"
                          className="pixel-btn"
                          style={{ '--card-color': '#22c55e', padding: '12px 18px' }}
                          disabled={sessionState.abandoning}
                          onClick={handleContinueNonDaily}
                        >
                          CONTINUE {formatModeBadge(activeNonDaily?.mode)}
                        </button>
                        <button
                          type="button"
                          className="pixel-tab"
                          style={{ borderColor: '#facc15', color: '#facc15' }}
                          disabled={sessionState.abandoning}
                          onClick={handleStartNewInstead}
                        >
                          {sessionState.abandoning ? 'DISCARDING...' : 'START NEW GAME'}
                        </button>
                      </div>
                    </div>
                  )
              : !showGame
                ? renderInsufficientCoinsCard()
                : (
                    <Suspense fallback={renderLoadingCard(`LOADING ${game.title}...`)}>
                      {renderGame()}
                    </Suspense>
                  )}
      </div>

      {showHelp && (
        <div className="modal-backdrop" onClick={() => setShowHelp(false)}>
          <div
            className="modal-panel"
            style={{ '--modal-color': game.color, maxWidth: '480px' }}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="modal-close-btn"
              aria-label="Close instructions"
              onClick={() => setShowHelp(false)}
            >
              {'\u2715'}
            </button>

            <h2 className="modal-title">HOW TO PLAY {game.title}</h2>

            <ul className="modal-list">
              {game.instructions.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>

            {trophyRule && (
              <div
                style={{
                  marginTop: '16px',
                  padding: '12px 14px',
                  background: '#0b1021',
                  border: `2px solid ${game.color}`,
                  textAlign: 'left',
                }}
              >
                <div
                  style={{
                    fontFamily: 'var(--font-pixel)',
                    fontSize: '9px',
                    color: '#facc15',
                    marginBottom: '8px',
                    letterSpacing: '0.5px',
                  }}
                >
                  {'\u{1F3C6}'} TROPHY RULES ({game.title})
                </div>
                <div style={{ color: '#e2e8f0', fontSize: '18px', lineHeight: 1.35 }}>
                  <div>
                    <span style={{ color: '#94a3b8' }}>Modes:</span> {trophyRule.mode}
                  </div>
                  <div style={{ marginTop: '4px' }}>
                    <span style={{ color: '#94a3b8' }}>Win / Loss:</span>{' '}
                    <span style={{ color: '#facc15' }}>{trophyRule.trophies}</span>
                  </div>
                  <div style={{ color: '#94a3b8', fontSize: '15px', marginTop: '6px', lineHeight: 1.4 }}>
                    Entry: {'\u{1FA99}'} {trophyRule.fee} {'\u2022'} Floor at 0 {'\u2022'} Draws, local PvP &amp; private rooms = 0
                  </div>
                  <div style={{ color: '#cbd5e1', fontSize: '14px', marginTop: '6px', lineHeight: 1.4 }}>
                    {game.id === 'chess'
                      ? 'Anti-farming: Public online only. Private rooms & early public resignations (<6 plies / 3 full moves) = 0 trophies, 0 Elo, no streak (1.00x refund to winner). Bot wins: 45s min, 6/min & 30/24h caps.'
                      : game.id === 'dots-and-boxes'
                        ? 'Anti-farming: Public online only. Private rooms & early public resignations (<6 moves) = 0 trophies, no streak (1.00x refund to winner). Bot wins: 35s min, 6/min & 30/24h caps.'
                        : game.id === 'ludo'
                          ? 'Anti-farming: Public online only. Private rooms & early public resignations (<8 rolls/moves) = 0 trophies, no streak (1.00x refund to winner). Bot wins: 45s min, 6/min & 30/24h caps.'
                          : `Anti-farming: ${game.id === 'sudoku' ? '45s' : game.id === 'minesweeper' || game.id === 'solitaire' ? '25s' : '15s'} min match duration, 6 wins/min & 30 wins/24h caps.`}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}