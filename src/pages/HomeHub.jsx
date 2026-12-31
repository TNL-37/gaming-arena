import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { GAMES } from '../data/games';
import { playSound } from '../soundEngine';
import FeedbackModal from '../components/modals/FeedbackModal';
import { GameIcon } from '../components/GameIcon';
import FriendsModal from '../components/modals/FriendsModal';
import InstallAppModal from '../components/modals/InstallAppModal';
import { useSocial } from '../useFriendsAndPresence';
import { usePwaInstall, shareGamingArena } from '../usePwaInstall';

export default function HomeHub({
  coins,
  lockState,
  bannedInfo,
  activeRooms,
  onRefreshActiveRooms,
  onSignIn,
  onSignOut,
  onRetryProfile,
  onOpenCoinsGuide,
  onOpenLeaderboard,
  isGuest = false,
}) {
  const [filter, setFilter] = useState('all');
  const [showFeedback, setShowFeedback] = useState(false);
  const [showFriends, setShowFriends] = useState(false);
  const [showInstall, setShowInstall] = useState(false);
  const [shareStatus, setShareStatus] = useState('');
  const social = useSocial();
  const pwa = usePwaInstall();
  const pendingFriendCount = social?.pendingRequestCount || 0;
  const navigate = useNavigate();
  const signInTimerRef = useRef(null);
  const shareTimerRef = useRef(null);

  const handleShareApp = async () => {
    const result = await shareGamingArena();
    if (result === 'copied') {
      setShareStatus('COPIED');
    } else if (result === 'failed') {
      setShareStatus('ERROR');
    } else {
      return;
    }
    if (shareTimerRef.current) clearTimeout(shareTimerRef.current);
    shareTimerRef.current = setTimeout(() => {
      shareTimerRef.current = null;
      setShareStatus('');
    }, 2400);
  };

  const shareLabel =
    shareStatus === 'COPIED'
      ? '\u2705 LINK COPIED'
      : shareStatus === 'ERROR'
        ? '\u26A0 COPY FAILED'
        : '\u{1F4E4} SHARE';

  useEffect(() => {
    onRefreshActiveRooms?.();
  }, [onRefreshActiveRooms]);

  useEffect(() => {
    return () => {
      if (signInTimerRef.current) {
        clearTimeout(signInTimerRef.current);
        signInTimerRef.current = null;
      }
      if (shareTimerRef.current) {
        clearTimeout(shareTimerRef.current);
        shareTimerRef.current = null;
      }
    };
  }, []);

  const visibleGames =
    filter === 'all' ? GAMES : GAMES.filter((g) => g.mode === filter);

  const activeRoomGames =
    lockState === 'ready' ? GAMES.filter((g) => Boolean(activeRooms?.[g.id])) : [];

  const handlePlay = (game) => {
    if (lockState === 'signed_out') {
      playSound('locked');
      if (signInTimerRef.current) return;
      signInTimerRef.current = setTimeout(() => {
        signInTimerRef.current = null;
        onSignIn?.();
      }, 240);
      return;
    }
    if (lockState === 'profile_error') {
      onRetryProfile();
      return;
    }
    if (lockState !== 'ready') return;
    if (!activeRooms?.[game.id] && coins < game.cost) return;

    navigate(`/${game.id}`);
  };

  return (
    <main className="arena-container">
      <div
        style={{
          width: '100%',
          display: 'flex',
          justifyContent: 'flex-end',
          alignItems: 'center',
          gap: '8px',
          flexWrap: 'wrap',
          marginBottom: '6px',
        }}
      >
        <button
          type="button"
          className="pixel-tab pixel-tab-sm"
          style={{ borderColor: '#a855f7', color: '#e9d5ff' }}
          onClick={handleShareApp}
        >
          {shareLabel}
        </button>
        {!pwa.isStandalone && (
          <button
            type="button"
            className="pixel-tab pixel-tab-sm pwa-install-btn"
            style={{ borderColor: '#facc15', color: '#facc15' }}
            onClick={() => setShowInstall(true)}
          >
            {'\u{1F4F2}'} INSTALL APP
          </button>
        )}
        {!isGuest && (
          <>
            <button
              type="button"
              className="pixel-tab pixel-tab-sm"
              style={{ borderColor: '#22d3ee', color: '#22d3ee' }}
              onClick={() => setShowFeedback(true)}
            >
              {'\u{1F4E9}'} FEEDBACK
            </button>
            <button
              type="button"
              className="pixel-tab pixel-tab-sm"
              style={{
                borderColor: pendingFriendCount > 0 ? '#facc15' : '#22c55e',
                color: pendingFriendCount > 0 ? '#facc15' : '#86efac',
              }}
              onClick={() => setShowFriends(true)}
            >
              {'\u{1F465}'} FRIENDS{pendingFriendCount > 0 ? ` (${pendingFriendCount})` : ''}
            </button>
          </>
        )}
      </div>
      <header className="hero-banner">
        <img
          src="/logo.svg"
          alt="Gaming Arena logo"
          width="72"
          height="72"
          style={{
            display: 'block',
            margin: '0 auto 12px',
            imageRendering: 'pixelated',
            filter: 'drop-shadow(0 6px 0 rgba(0, 0, 0, 0.55))',
          }}
        />
        <div className="hero-kicker">{'\u2605'} ARCADE {'\u2605'}</div>
        <h1 className="hero-title">GAMING ARENA</h1>
        <div className="hero-subtitle">
          {GAMES.length} CLASSIC GAMES {'\u2022'} WIN REFUNDS, STREAKS &amp; TROPHIES
        </div>
        {lockState === 'signed_out' && (
          <div style={{ marginTop: '16px' }}>
            <button
              type="button"
              className="pixel-tab"
              onClick={onSignIn}
              style={{ borderColor: '#facc15', color: '#facc15' }}
            >
              {'\u{1F512}'} SIGN IN TO PLAY
            </button>
          </div>
        )}
        {lockState === 'ready' && isGuest && (
          <div
            style={{
              marginTop: '14px',
              padding: '8px 12px',
              border: '2px solid #facc15',
              background: '#0b1021',
              color: '#fef08a',
              fontFamily: 'var(--font-pixel)',
              fontSize: '8px',
              lineHeight: 1.6,
              maxWidth: '580px',
              marginLeft: 'auto',
              marginRight: 'auto',
            }}
          >
            GUEST MODE {'\u2022'} 500 COINS (NO REFILL) {'\u2022'} NO TROPHIES, CHAT, OR LEADERBOARD {'\u2022'} PRIVATE ONLINE ROOMS ONLY
          </div>
        )}
        {lockState === 'banned' && (
          <div
            style={{
              marginTop: '16px',
              background: '#7f1d1d',
              border: '3px solid #f43f5e',
              padding: '12px 16px',
              maxWidth: '520px',
              marginLeft: 'auto',
              marginRight: 'auto',
            }}
          >
            <div style={{ fontFamily: 'var(--font-pixel)', fontSize: '10px', color: '#fecdd3', marginBottom: '6px' }}>
              ACCOUNT SUSPENDED
            </div>
            {bannedInfo?.reason && (
              <div style={{ color: '#ffe4e6', fontSize: '18px', marginBottom: '8px' }}>
                Reason: {bannedInfo.reason}
              </div>
            )}
            <button
              type="button"
              className="pixel-tab pixel-tab-sm"
              onClick={onSignOut}
              style={{ borderColor: '#fecdd3', color: '#fecdd3' }}
            >
              SIGN OUT
            </button>
          </div>
        )}
      </header>

      {activeRoomGames.length > 0 && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
            width: '100%',
            maxWidth: '640px',
            margin: '0 auto 18px',
          }}
        >
          {activeRoomGames.map((g) => {
            const room = activeRooms[g.id];
            const isLive = room.status === 'playing';
            const visLabel = room.is_public === false ? 'PRIVATE' : 'PUBLIC';
            return (
              <div
                key={room.code}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '10px',
                  background: '#0b1021',
                  border: '3px solid #22d3ee',
                  padding: '12px 16px',
                }}
              >
                <div
                  style={{
                    fontFamily: 'var(--font-pixel)',
                    fontSize: '9px',
                    lineHeight: 1.5,
                    color: '#22d3ee',
                  }}
                >
                  {g.icon} {isLive ? `LIVE ${g.title} MATCH` : `WAITING ${g.title} LOBBY`} ({room.code} {'\u2022'} {visLabel})
                </div>
                <button
                  type="button"
                  className="pixel-tab pixel-tab-sm"
                  style={{ borderColor: '#facc15', color: '#facc15' }}
                  onClick={() => navigate(`/${g.id}`)}
                >
                  {isLive ? 'REJOIN MATCH' : 'REJOIN LOBBY'}
                </button>
              </div>
            );
          })}
        </div>
      )}

      <div className="filter-bar">
        <button
          type="button"
          className={`pixel-tab ${filter === 'all' ? 'active' : ''}`}
          onClick={() => setFilter('all')}
        >
          ALL GAMES ({GAMES.length})
        </button>
        <button
          type="button"
          className={`pixel-tab ${filter === 'single' ? 'active' : ''}`}
          onClick={() => setFilter('single')}
        >
          SINGLE PLAYER ({GAMES.filter((g) => g.mode === 'single').length})
        </button>
        <button
          type="button"
          className={`pixel-tab ${filter === 'multi' ? 'active' : ''}`}
          onClick={() => setFilter('multi')}
        >
          MULTIPLAYER ({GAMES.filter((g) => g.mode === 'multi').length})
        </button>
        <button
          type="button"
          className="pixel-tab"
          onClick={onOpenLeaderboard}
          style={{ borderColor: '#22c55e', color: '#22c55e' }}
        >
          {'\u{1F3C6}'} LEADERBOARD
        </button>
        <button
          type="button"
          className="pixel-tab"
          onClick={onOpenCoinsGuide}
          style={{ borderColor: '#facc15', color: '#facc15' }}
        >
          {'\u{1FA99}'} COINS &amp; TROPHIES
        </button>
      </div>

      <section className="games-grid">
        {visibleGames.map((game) => {
          const activeRoom = lockState === 'ready' ? activeRooms?.[game.id] : null;
          const canAfford = coins >= game.cost;
          let btnLabel = activeRoom
            ? activeRoom.status === 'playing'
              ? 'REJOIN MATCH'
              : 'OPEN ROOM'
            : canAfford
              ? `PLAY \u2022 \u{1FA99} ${game.cost}`
              : `NEED ${game.cost} COINS`;
          let btnDisabled = !activeRoom && !canAfford;

          if (lockState === 'signed_out') {
            btnLabel = '\u{1F512} SIGN IN TO PLAY';
            btnDisabled = false;
          } else if (lockState === 'loading') {
            btnLabel = 'CHECKING ACCOUNT...';
            btnDisabled = true;
          } else if (lockState === 'profile_error') {
            btnLabel = 'RETRY ACCOUNT LOAD';
            btnDisabled = false;
          } else if (lockState === 'banned') {
            btnLabel = 'ACCOUNT SUSPENDED';
            btnDisabled = true;
          } else if (lockState === 'needs_username') {
            btnLabel = 'PICK USERNAME FIRST';
            btnDisabled = true;
          }

          return (
            <div
              key={game.id}
              className="game-card"
              style={{ '--card-color': game.color }}
            >
              <div className="game-icon"><GameIcon icon={game.icon} gameId={game.id} size="lg" /></div>
              <h2 className="game-title">{game.title}</h2>
              <div className="game-meta">
                {game.players} {'\u2022'} {'\u{1FA99}'} {game.cost}
              </div>
              <p className="game-desc">{game.desc}</p>
              <button
                type="button"
                className="pixel-btn"
                data-sound-custom={lockState === 'signed_out' ? 'true' : undefined}
                disabled={btnDisabled}
                onClick={() => handlePlay(game)}
              >
                {btnLabel}
              </button>
            </div>
          );
        })}
      </section>
      {showFeedback && (
        <FeedbackModal
          lockState={lockState}
          onSignIn={onSignIn}
          onClose={() => setShowFeedback(false)}
        />
      )}
      {showFriends && (
        <FriendsModal
          lockState={lockState}
          onSignIn={onSignIn}
          social={social}
          onClose={() => setShowFriends(false)}
        />
      )}
      {showInstall && (
        <InstallAppModal
          canPromptInstall={pwa.canPromptInstall}
          isIos={pwa.isIos}
          isAndroid={pwa.isAndroid}
          onPromptInstall={pwa.promptInstall}
          onShare={handleShareApp}
          shareLabel={shareLabel}
          onClose={() => setShowInstall(false)}
        />
      )}
    </main>
  );
}