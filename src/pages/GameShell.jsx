import { useState, useRef, useCallback, useEffect, lazy, Suspense } from 'react';
import { Link } from 'react-router-dom';

const SnakeGame = lazy(() => import('../games/snake/SnakeGame'));
const Game2048 = lazy(() => import('../games/game2048/Game2048'));
const MinesweeperGame = lazy(() => import('../games/minesweeper/MinesweeperGame'));
const SudokuGame = lazy(() => import('../games/sudoku/SudokuGame'));
const SolitaireGame = lazy(() => import('../games/solitaire/SolitaireGame'));
const LudoGame = lazy(() => import('../games/ludo/LudoGame'));
const DotsAndBoxesGame = lazy(() => import('../games/dots-and-boxes/DotsAndBoxesGame'));
const ChessGame = lazy(() => import('../games/chess/ChessGame'));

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
  onSpendLocalCoins,
  onRecordLocalWin,
  onRecordLocalLoss,
  lockState,
  bannedInfo,
  onSignIn,
  onRetryProfile,
  onSignOut,
}) {
  const [showHelp, setShowHelp] = useState(false);
  const [rewardBanner, setRewardBanner] = useState('');
  const [entryError, setEntryError] = useState('');
  const [ticketErrorMsg, setTicketErrorMsg] = useState('');
  const [entered, setEntered] = useState(false);
  const [gameKey, setGameKey] = useState(0);

  const mountedRef = useRef(true);
  const pendingTicketRef = useRef(null);
  const hasSettledMatchRef = useRef(false);

  const handleRoomChange = useCallback(
    (room) => onActiveRoomChange?.(game.id, room),
    [onActiveRoomChange, game.id]
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!entered && lockState === 'ready' && (coins >= game.cost || Boolean(activeRoom))) {
      setEntered(true);
    }
  }, [entered, lockState, coins, game.cost, activeRoom]);

  useEffect(() => {
    if (!entryError) return;
    const id = setTimeout(() => setEntryError(''), 4000);
    return () => clearTimeout(id);
  }, [entryError]);

  useEffect(() => {
    if (!showHelp) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setShowHelp(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showHelp]);

  const handleConsumeTicket = useCallback(
    (rawMode = 'default') => {
      if (lockState !== 'ready') return false;
      const matchMode = String(rawMode || 'default').toLowerCase().trim() || 'default';

      if (isCloudMode) {
        if (coins < game.cost) {
          setEntryError(
            `NEED ${game.cost} COINS TO PLAY \u2014 WAIT FOR REFILL OR GO BACK TO ARENA`
          );
          return false;
        }

        hasSettledMatchRef.current = false;
        setRewardBanner('');
        setEntryError('');
        setTicketErrorMsg('');

        const ticketPromise = onStartCloudGame(game.id, matchMode);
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

      hasSettledMatchRef.current = false;
      setRewardBanner('');
      setEntryError('');
      return true;
    },
    [lockState, isCloudMode, coins, game.cost, game.id, onStartCloudGame, onSpendLocalCoins]
  );

  const handleMatchEnd = useCallback(
    async (won, score = null) => {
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

        const result = await onFinishCloudGame(ticketRes.ticketId, won, score);
        if (!mountedRef.current) return;
        if (!result.ok) {
          setEntryError(result.message || 'Could not save match result.');
          return;
        }

        if (won && result.mode === 'local_pvp') {
          setRewardBanner(
            `\u{1FA99} +${result.payout} COINS (LOCAL REFUND \u2022 0 TROPHIES)`
          );
        } else if (won) {
          const trophyText = result.trophies > 0 ? ` \u2022 \u{1F3C6} +${result.trophies}` : '';
          setRewardBanner(
            `\u{1FA99} +${result.payout} COINS (${result.multiplier.toFixed(2)}x \u2022 \u{1F525} ${result.streak} STREAK${trophyText})`
          );
        } else {
          setRewardBanner('');
        }
        return;
      }

      if (won) {
        const { payout, multiplier, streak } = onRecordLocalWin(game.cost);
        setRewardBanner(
          `\u{1FA99} +${payout} COINS (${multiplier.toFixed(2)}x \u2022 \u{1F525} ${streak} STREAK)`
        );
      } else {
        onRecordLocalLoss();
        setRewardBanner('');
      }
    },
    [
      lockState,
      isCloudMode,
      onFinishCloudGame,
      onRecordLocalWin,
      onRecordLocalLoss,
      game.cost,
    ]
  );

  const gameProps = {
    onMatchEnd: handleMatchEnd,
    onConsumeTicket: handleConsumeTicket,
    entryCost: game.cost,
    canAfford: coins >= game.cost,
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
                : 'Please sign in with Google and pick a username before opening any game.'}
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
          onClick={onSignIn}
          style={{ '--card-color': '#facc15' }}
        >
          SIGN IN WITH GOOGLE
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
        {'\u{1FA99}'} {coins.toLocaleString()} coins. Wait for your next free refill!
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
  const showGame = entered || Boolean(activeRoom) || (lockState === 'ready' && coins >= game.cost);

  return (
    <div className="game-page">
      <div className="game-page-header">
        <Link to="/" className="back-btn">
          {'\u2190'} BACK TO ARENA
        </Link>
        <h1 className="game-page-title" style={{ color: game.color }}>
          {game.icon} {game.title}
        </h1>
        <button
          type="button"
          className="pixel-tab pixel-tab-sm"
          style={{ borderColor: '#22d3ee', color: '#22d3ee' }}
          onClick={() => setShowHelp(true)}
        >
          ? HOW TO PLAY
        </button>
      </div>

      {rewardBanner && lockState === 'ready' && (
        <div
          className="toast-banner"
          onClick={() => setRewardBanner('')}
          title="Click to dismiss"
          style={{
            top: '72px',
            background: '#14532d',
            border: '3px solid #22c55e',
            color: '#bbf7d0',
            cursor: 'pointer',
          }}
        >
          {rewardBanner}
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
            : waitingForRoomCheck
              ? renderLoadingCard('CHECKING ACTIVE MATCH...')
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
          </div>
        </div>
      )}
    </div>
  );
}