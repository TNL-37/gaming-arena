import { useState, useRef, useCallback, useEffect, useSyncExternalStore, lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Link, useLocation, useNavigate } from 'react-router-dom';
import { useCoinWallet } from './useCoinWallet';
import { useAuth } from './useAuth';
import { setSoundMuted, setMusicVolume, setSfxVolume, setSoundEphemeral, getSoundSnapshot, subscribeSoundState, playSound, unlockAudio } from './soundEngine';
import { supabase } from './supabaseClient';
import { setGuestStorageMode } from './localMatchStorage';
import {
  MAX_COINS,
  HARD_MAX_COINS,
  REFILL_INTERVAL_MS,
  formatNextRefillText,
} from './walletEngine';
import { GAMES } from './data/games';
import ChangeUsernameModal from './components/modals/ChangeUsernameModal';
import UsernameModal from './components/modals/UsernameModal';
import SignInModal from './components/modals/SignInModal';
import HowCoinsModal from './components/modals/HowCoinsModal';
import LeaderboardModal from './components/modals/LeaderboardModal';
import HomeHub from './pages/HomeHub';
import GameShell from './pages/GameShell';
import RoomInvitePopup from './components/RoomInvitePopup';
import BanAppealModal from './components/modals/BanAppealModal';
import { SocialContext, useFriendsAndPresence } from './useFriendsAndPresence';

const AdminDashboard = lazy(() => import('./components/AdminDashboard'));

async function fetchActiveRoomsForUser(userId) {
  if (!supabase || !userId) return null;

  try {
    const { data, error } = await supabase
      .from('game_rooms')
      .select('*')
      .in('status', ['waiting', 'playing'])
      .contains('players', [{ id: userId }])
      .order('updated_at', { ascending: false })
      .limit(50);

    if (error || !Array.isArray(data)) return null;

    const byGame = {};
    for (const room of data) {
      const mySeat = Array.isArray(room.players)
        ? room.players.find((p) => p?.id === userId)
        : null;
      if (!mySeat || mySeat.isBot) continue;

      const existing = byGame[room.game_id];
      if (!existing || (existing.status === 'waiting' && room.status === 'playing')) {
        byGame[room.game_id] = room;
      }
    }
    return byGame;
  } catch {
    return null;
  }
}

const SERVER_AUDIO_SNAPSHOT = Object.freeze({ muted: false, musicVolume: 35, sfxVolume: 80 });
const getServerAudioSnapshot = () => SERVER_AUDIO_SNAPSHOT;

const INVITE_FN_MAP = {
  chess: 'chess-server',
  'dots-and-boxes': 'dots-server',
  ludo: 'ludo-server',
};

const INVITE_ERR_MAP = {
  account_banned: 'Your account has been suspended.',
  room_not_found: 'That room no longer exists.',
  room_unavailable: 'That room is no longer waiting for players.',
  room_full: 'That room is already full.',
  cannot_join_own_room: 'You cannot join your own room.',
  insufficient_coins: 'Not enough coins to join this room.',
  host_insufficient_coins: 'The host no longer has enough coins.',
};

function SocialShell({
  userId,
  enabled,
  onRoomChange,
  onSyncWallet,
  onSameGameInviteJoined,
  children,
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [errorState, setErrorState] = useState({ id: null, message: '' });
  const lastSoundedIdRef = useRef(null);

  const slug = location.pathname.replace(/^\/+|\/+$/g, '');
  const currentGameId = GAMES.some((g) => g.id === slug) ? slug : null;
  const isInGame = Boolean(currentGameId);

  const social = useFriendsAndPresence({
    userId,
    enabled,
    currentGameId,
  });

  const { acceptRoomInviteRecord, declineRoomInvite, dismissInviteLocally } = social;
  const activeInviteId = social.activeInvite?.id ?? null;

  useEffect(() => {
    if (activeInviteId && activeInviteId !== lastSoundedIdRef.current) {
      lastSoundedIdRef.current = activeInviteId;
      playSound('invite');
    }
  }, [activeInviteId]);

  const handleAccept = useCallback(
    async (invite) => {
      if (busy || !supabase || !invite) return;
      const fnName = INVITE_FN_MAP[invite.game_id];
      if (!fnName) {
        setErrorState({ id: invite.id, message: 'Unsupported game invite.' });
        return;
      }
      setBusy(true);
      setErrorState({ id: null, message: '' });
      try {
        const { data, error: invokeErr } = await supabase.functions.invoke(fnName, {
          body: { action: 'join', code: invite.room_code },
        });
        if (invokeErr || !data?.ok) {
          let errCode = data?.error || '';
          if (!errCode && invokeErr?.context?.json) {
            try {
              const body = await invokeErr.context.json();
              errCode = body?.error || '';
            } catch {
              errCode = '';
            }
          }
          if (errCode === 'account_banned') onSyncWallet?.();
          setErrorState({
            id: invite.id,
            message: INVITE_ERR_MAP[errCode] || 'Could not join that room.',
          });
          setBusy(false);
          return;
        }

        if (data.room) {
          onRoomChange?.(invite.game_id, data.room);
        }
        onSyncWallet?.();
        acceptRoomInviteRecord(invite.id);
        if (currentGameId === invite.game_id) {
          onSameGameInviteJoined?.();
        }
        navigate(`/${invite.game_id}`);
      } catch {
        setErrorState({ id: invite.id, message: 'Network error joining room.' });
      }
      setBusy(false);
    },
    [
      busy,
      currentGameId,
      onRoomChange,
      onSyncWallet,
      onSameGameInviteJoined,
      navigate,
      acceptRoomInviteRecord,
    ]
  );

  const handleDecline = useCallback(
    async (inviteId) => {
      if (busy) return;
      setErrorState({ id: null, message: '' });
      await declineRoomInvite(inviteId);
    },
    [busy, declineRoomInvite]
  );

  const handleDismiss = useCallback(
    (inviteId) => {
      setErrorState({ id: null, message: '' });
      dismissInviteLocally(inviteId);
    },
    [dismissInviteLocally]
  );

  return (
    <SocialContext.Provider value={social}>
      {children}
      <RoomInvitePopup
        invite={social.activeInvite}
        isInGame={isInGame}
        busy={busy}
        error={errorState.id === activeInviteId ? errorState.message : ''}
        onAccept={handleAccept}
        onDecline={handleDecline}
        onDismiss={handleDismiss}
      />
    </SocialContext.Provider>
  );
}

export default function App() {
  const [showCoinsGuide, setShowCoinsGuide] = useState(false);
  const [showLeaderboard, setShowLeaderboard] = useState(false);
  const [inviteJoinTick, setInviteJoinTick] = useState(0);
  const [showBanAppeal, setShowBanAppeal] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [roomsByOwner, setRoomsByOwner] = useState({ ownerId: null, rooms: {} });
  const lastRefillSyncRef = useRef(0);

  const {
    isSupabaseConfigured: cloudConfigured,
    user,
    profile,
    isGuest,
    isAdmin,
    isBanned,
    bannedInfo,
    clockOffsetMs,
    authLoading,
    profileLoading,
    profileLoadError,
    authError,
    clearAuthError,
    dailyBonusNotice,
    clearDailyBonusNotice,
    retryProfileLoad,
    signInWithGoogle,
    signInAsGuest,
    signOut,
    createProfile,
    syncCloudWallet,
    startGameSession,
    finishGameSession,
    callSoloServer,
    needsUsername,
  } = useAuth();

  const localWallet = useCoinWallet({ paused: isGuest });

  useEffect(() => {
    setGuestStorageMode(isGuest);
    setSoundEphemeral(isGuest);
  }, [isGuest]);

  const [showRenameModal, setShowRenameModal] = useState(false);
  const [showSignInModal, setShowSignInModal] = useState(false);
  const openSignInModal = useCallback(() => setShowSignInModal(true), []);
  const [showAudioMenu, setShowAudioMenu] = useState(false);
  const audioMenuRef = useRef(null);
  const audioState = useSyncExternalStore(
    subscribeSoundState,
    getSoundSnapshot,
    getServerAudioSnapshot
  );
  const { muted, musicVolume, sfxVolume } = audioState;

  useEffect(() => {
    if (!showAudioMenu) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setShowAudioMenu(false);
    };
    const onPointerDown = (e) => {
      if (audioMenuRef.current && !audioMenuRef.current.contains(e.target)) {
        setShowAudioMenu(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [showAudioMenu]);
  const [newUserBonusNotice, setNewUserBonusNotice] = useState(null);
  const isCloudMode = Boolean(cloudConfigured && user && profile);
  const userId = user?.id ?? null;

  const activeRooms =
    isCloudMode && roomsByOwner.ownerId === userId ? roomsByOwner.rooms : {};
  const activeRoomsLoaded =
    !cloudConfigured || (isCloudMode && roomsByOwner.ownerId === userId);

  const refreshActiveRooms = useCallback(async () => {
    if (!supabase || !isCloudMode || !userId) return;
    const byGame = await fetchActiveRoomsForUser(userId);
    setRoomsByOwner((prev) => ({
      ownerId: userId,
      rooms: byGame ?? (prev.ownerId === userId ? prev.rooms : {}),
    }));
  }, [isCloudMode, userId]);

  const activeRoomCodesRef = useRef(new Set());
  useEffect(() => {
    const rooms =
      isCloudMode && roomsByOwner.ownerId === userId ? roomsByOwner.rooms : {};
    activeRoomCodesRef.current = new Set(
      Object.values(rooms)
        .map((r) => r?.code)
        .filter(Boolean)
    );
  }, [isCloudMode, roomsByOwner, userId]);

  const handleActiveRoomChange = useCallback(
    (gameId, room) => {
      setRoomsByOwner((prev) => {
        const base = prev.ownerId === userId ? prev.rooms : {};
        const next = { ...base };
        const mySeat = Array.isArray(room?.players)
          ? room.players.find((p) => p?.id === userId)
          : null;
        if (
          room &&
          (room.status === 'waiting' || room.status === 'playing') &&
          mySeat &&
          !mySeat.isBot
        ) {
          next[gameId] = room;
        } else {
          delete next[gameId];
        }
        return { ownerId: userId, rooms: next };
      });
    },
    [userId]
  );

  useEffect(() => {
    if (!supabase || !isCloudMode || !userId) return undefined;
    let cancelled = false;
    fetchActiveRoomsForUser(userId).then((byGame) => {
      if (cancelled) return;
      setRoomsByOwner((prev) => ({
        ownerId: userId,
        rooms: byGame ?? (prev.ownerId === userId ? prev.rooms : {}),
      }));
    });
    return () => {
      cancelled = true;
    };
  }, [isCloudMode, userId]);

  useEffect(() => {
    if (!supabase || !isCloudMode || !userId) return undefined;
    const involvesUser = (row) => {
      if (!row || typeof row !== 'object') return false;
      if (row.host_id === userId) return true;
      return Array.isArray(row.players) && row.players.some((p) => p?.id === userId);
    };
    const channel = supabase
      .channel(`user-active-rooms-${userId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'game_rooms' },
        (payload) => {
          if (
            involvesUser(payload.new) ||
            involvesUser(payload.old) ||
            (payload.new?.code && activeRoomCodesRef.current.has(payload.new.code))
          ) {
            refreshActiveRooms();
          }
        }
      )
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [isCloudMode, userId, refreshActiveRooms]);

  useEffect(() => {
    if (!isCloudMode) return undefined;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isCloudMode]);

  useEffect(() => {
    if (!isCloudMode) return undefined;
    const onRefresh = () => {
      syncCloudWallet();
      refreshActiveRooms();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        onRefresh();
      }
    };
    window.addEventListener('focus', onRefresh);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', onRefresh);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [isCloudMode, syncCloudWallet, refreshActiveRooms]);

  useEffect(() => {
    const onUnlock = () => unlockAudio();
    const onClick = (e) => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      const control = target.closest('.pixel-btn, .pixel-tab, .back-btn, .modal-close-btn');
      if (!control || control.getAttribute('data-sound-custom') === 'true') return;
      if (control.hasAttribute('disabled')) return;
      playSound('click');
    };
    window.addEventListener('pointerdown', onUnlock, { once: true, passive: true });
    window.addEventListener('keydown', onUnlock, { once: true, passive: true });
    document.addEventListener('click', onClick);
    return () => {
      window.removeEventListener('pointerdown', onUnlock);
      window.removeEventListener('keydown', onUnlock);
      document.removeEventListener('click', onClick);
    };
  }, []);

  useEffect(() => {
    if (!dailyBonusNotice) return undefined;
    playSound('bonus');
    const id = setTimeout(() => clearDailyBonusNotice(), 6000);
    return () => clearTimeout(id);
  }, [dailyBonusNotice, clearDailyBonusNotice]);

  useEffect(() => {
    if (!newUserBonusNotice) return undefined;
    playSound('bonus');
    const id = setTimeout(() => setNewUserBonusNotice(null), 6000);
    return () => clearTimeout(id);
  }, [newUserBonusNotice]);

  const handleCreateProfile = useCallback(
    async (username) => {
      const result = await createProfile(username);
      if (result?.ok) {
        setNewUserBonusNotice(MAX_COINS);
      }
      return result;
    },
    [createProfile]
  );

  const estimatedServerNow = nowMs + clockOffsetMs;
  const parsedLastRefill = profile?.last_refill_at
    ? Date.parse(profile.last_refill_at)
    : estimatedServerNow;
  const cloudLastRefillMs = Number.isFinite(parsedLastRefill)
    ? parsedLastRefill
    : estimatedServerNow;

  useEffect(() => {
    if (!isCloudMode || !profile || isGuest) return;
    if (profile.coins >= MAX_COINS) return;
    if (estimatedServerNow - cloudLastRefillMs >= REFILL_INTERVAL_MS) {
      if (Date.now() - lastRefillSyncRef.current > 5000) {
        lastRefillSyncRef.current = Date.now();
        syncCloudWallet();
      }
    }
  }, [isCloudMode, profile, isGuest, estimatedServerNow, cloudLastRefillMs, syncCloudWallet]);

  const coins = isCloudMode ? profile.coins : localWallet.coins;
  const maxCoins = isGuest ? 500 : HARD_MAX_COINS;
  const streak = isCloudMode ? (isGuest ? 0 : profile.streak) : localWallet.streak;
  const bestStreak = isCloudMode ? (isGuest ? 0 : profile.best_streak) : localWallet.bestStreak;
  const loginStreak = isCloudMode && !isGuest ? (profile.login_streak ?? 0) : 0;
  const bestLoginStreak = isCloudMode && !isGuest ? (profile.best_login_streak ?? 0) : 0;
  const nextRefillText = isCloudMode
    ? isGuest
      ? 'NO REFILL'
      : formatNextRefillText(
          { coins: profile.coins, lastRefillAt: cloudLastRefillMs },
          estimatedServerNow
        )
    : localWallet.nextRefillText;

  let lockState = 'ready';
  if (cloudConfigured) {
    if (authLoading || profileLoading) lockState = 'loading';
    else if (!user) lockState = 'signed_out';
    else if (isBanned) lockState = 'banned';
    else if (profileLoadError) lockState = 'profile_error';
    else if (!profile) lockState = isGuest ? 'loading' : 'needs_username';
  }

  const renderTopbarRight = () => {
    if (!cloudConfigured) {
      return <span className="topbar-badge">OFFLINE MODE</span>;
    }

    if (authLoading || profileLoading) {
      return <span className="topbar-badge">SYNCING...</span>;
    }

    if (!user) {
      return (
        <button
          type="button"
          className="pixel-tab pixel-tab-sm"
          onClick={openSignInModal}
          style={{ borderColor: '#facc15', color: '#facc15' }}
        >
          SIGN IN
        </button>
      );
    }

    if (profile) {
      return (
        <>
          {isAdmin && !isBanned && (
            <Link
              to="/admin"
              className="pixel-tab pixel-tab-sm"
              style={{ borderColor: '#facc15', color: '#facc15', textDecoration: 'none' }}
            >
              ADMIN
            </Link>
          )}
          {isGuest ? (
            <span
              className="topbar-badge"
              style={{ borderColor: '#facc15', color: '#fef08a' }}
            >
              Guest
            </span>
          ) : (
            <button
              type="button"
              className="topbar-badge"
              onClick={() => setShowRenameModal(true)}
              style={{
                borderColor: '#22c55e',
                color: '#bbf7d0',
                background: 'transparent',
                cursor: 'pointer',
                font: 'inherit',
              }}
            >
              @{profile.username}
            </button>
          )}
          <button
            type="button"
            className="pixel-tab pixel-tab-sm"
            onClick={signOut}
            style={{ borderColor: '#f43f5e', color: '#fecdd3' }}
          >
            SIGN OUT
          </button>
        </>
      );
    }

    if (profileLoadError) {
      return (
        <>
          <button
            type="button"
            className="pixel-tab pixel-tab-sm"
            onClick={retryProfileLoad}
            style={{ borderColor: '#facc15', color: '#facc15' }}
          >
            RETRY
          </button>
          <button
            type="button"
            className="pixel-tab pixel-tab-sm"
            onClick={signOut}
            style={{ borderColor: '#f43f5e', color: '#fecdd3' }}
          >
            SIGN OUT
          </button>
        </>
      );
    }

    if (isBanned) {
      return (
        <button
          type="button"
          className="pixel-tab pixel-tab-sm"
          onClick={signOut}
          style={{ borderColor: '#f43f5e', color: '#fecdd3' }}
        >
          SIGN OUT
        </button>
      );
    }

    return (
      <span className="topbar-badge" style={{ color: '#facc15' }}>
        SETUP PROFILE
      </span>
    );
  };

  return (
    <BrowserRouter>
      <SocialShell
        userId={userId}
        enabled={lockState === 'ready' && !isGuest}
        onRoomChange={handleActiveRoomChange}
        onSyncWallet={syncCloudWallet}
        onSameGameInviteJoined={() => setInviteJoinTick((n) => n + 1)}
      >
      <nav className="arcade-topbar">
        <div className="topbar-left">
          <Link
            to="/"
            aria-label="Gaming Arena Home"
            style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0, lineHeight: 0 }}
          >
            <img
              src="/logo.svg"
              alt=""
              width="28"
              height="28"
              style={{ imageRendering: 'pixelated', display: 'block' }}
            />
          </Link>
          <Link to="/" className="topbar-wallet">
            {'\u{1FA99}'} {coins} / {maxCoins} {'\u2022'} {nextRefillText}
          </Link>
          {loginStreak > 0 && (
            <span
              className="topbar-badge"
              style={{ borderColor: '#38bdf8', color: '#bae6fd' }}
            >
              {'\u{1F4C5}'} STREAK: {loginStreak} {loginStreak === 1 ? 'DAY' : 'DAYS'}
            </span>
          )}
          {streak > 0 && (
            <span
              className="topbar-badge"
              style={{ borderColor: '#fb923c', color: '#fed7aa' }}
            >
              {'\u{1F525}'} WIN STREAK: {streak}
            </span>
          )}
        </div>
        <div className="topbar-right">
          <div ref={audioMenuRef} style={{ position: 'relative', display: 'inline-flex', alignItems: 'center' }}>
            <button
              type="button"
              data-sound-custom="true"
              aria-label="Audio settings"
              aria-expanded={showAudioMenu}
              title="Audio settings"
              onClick={() => {
                unlockAudio();
                setShowAudioMenu((prev) => !prev);
              }}
              style={{
                background: 'transparent',
                border: 'none',
                padding: '4px',
                width: '28px',
                height: '28px',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: muted ? '#64748b' : '#22d3ee',
                cursor: 'pointer',
                flexShrink: 0,
                lineHeight: 0,
              }}
            >
              <svg
                width="20"
                height="20"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" fill="currentColor" />
                {muted ? (
                  <>
                    <line x1="22" y1="9" x2="16" y2="15" />
                    <line x1="16" y1="9" x2="22" y2="15" />
                  </>
                ) : (
                  <>
                    <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                    <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
                  </>
                )}
              </svg>
            </button>

            {showAudioMenu && (
              <div
                role="dialog"
                aria-label="Music and Sound Effects volume"
                style={{
                  position: 'absolute',
                  top: 'calc(100% + 8px)',
                  right: 0,
                  width: '250px',
                  background: '#0b1021',
                  border: '3px solid #22d3ee',
                  boxShadow: '0 8px 0 rgba(0,0,0,0.65)',
                  padding: '12px',
                  zIndex: 2000,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '12px',
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <label
                      htmlFor="music-volume-slider"
                      style={{ fontFamily: 'var(--font-pixel)', fontSize: '8px', color: '#facc15' }}
                    >
                      MUSIC
                    </label>
                    <span style={{ fontFamily: 'var(--font-pixel)', fontSize: '8px', color: '#e2e8f0' }}>
                      {muted ? '0%' : `${musicVolume}%`}
                    </span>
                  </div>
                  <input
                    id="music-volume-slider"
                    type="range"
                    min={0}
                    max={100}
                    value={muted ? 0 : musicVolume}
                    onChange={(e) => setMusicVolume(Number(e.target.value))}
                    style={{ width: '100%', accentColor: '#facc15', cursor: 'pointer' }}
                  />
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <label
                      htmlFor="sfx-volume-slider"
                      style={{ fontFamily: 'var(--font-pixel)', fontSize: '8px', color: '#22d3ee' }}
                    >
                      SOUND EFFECTS
                    </label>
                    <span style={{ fontFamily: 'var(--font-pixel)', fontSize: '8px', color: '#e2e8f0' }}>
                      {muted ? '0%' : `${sfxVolume}%`}
                    </span>
                  </div>
                  <input
                    id="sfx-volume-slider"
                    type="range"
                    min={0}
                    max={100}
                    value={muted ? 0 : sfxVolume}
                    onChange={(e) => {
                      const next = setSfxVolume(Number(e.target.value));
                      if (next > 0) playSound('click');
                    }}
                    style={{ width: '100%', accentColor: '#22d3ee', cursor: 'pointer' }}
                  />
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                  <button
                    type="button"
                    data-sound-custom="true"
                    className="pixel-tab pixel-tab-sm"
                    style={{ flex: 1, borderColor: muted ? '#22c55e' : '#f43f5e', color: muted ? '#22c55e' : '#fecdd3' }}
                    onClick={() => {
                      const nextMuted = !muted;
                      setSoundMuted(nextMuted);
                      if (!nextMuted) playSound('coin');
                    }}
                  >
                    {muted ? 'UNMUTE ALL' : 'MUTE ALL'}
                  </button>
                </div>
              </div>
            )}
          </div>
          {renderTopbarRight()}
        </div>
      </nav>

      {newUserBonusNotice && (
        <div
          className="toast-banner"
          onClick={() => setNewUserBonusNotice(null)}
          title="Click to dismiss"
          style={{
            top: '72px',
            background: '#064e3b',
            border: '3px solid #22c55e',
            color: '#bbf7d0',
          }}
        >
          {'\u{1F389}'} NEW USER BONUS: +{newUserBonusNotice.toLocaleString()} COINS
        </div>
      )}

      {dailyBonusNotice && (
        <div
          className="toast-banner"
          onClick={clearDailyBonusNotice}
          title="Click to dismiss"
          style={{
            top: '72px',
            background: '#14532d',
            border: '3px solid #22c55e',
            color: '#bbf7d0',
            cursor: 'pointer',
          }}
        >
          {'\u{1F4C5}'} DAY {dailyBonusNotice.loginStreak} LOGIN STREAK! +{dailyBonusNotice.amount} COINS
        </div>
      )}

      {authError && (
        <div
          className="toast-banner"
          onClick={clearAuthError}
          title="Click to dismiss"
          style={{
            top: dailyBonusNotice ? '122px' : '72px',
            background: '#7f1d1d',
            border: '3px solid #f43f5e',
            color: '#fecdd3',
            cursor: 'pointer',
          }}
        >
          {authError}
        </div>
      )}

      {profileLoadError && (
        <div
          className="toast-banner"
          style={{
            top: authError || dailyBonusNotice ? '122px' : '72px',
            background: '#7f1d1d',
            border: '3px solid #f43f5e',
            color: '#fecdd3',
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            flexWrap: 'wrap',
            justifyContent: 'center',
          }}
        >
          <span>{profileLoadError}</span>
          <button
            type="button"
            className="pixel-tab pixel-tab-sm"
            onClick={retryProfileLoad}
            style={{ borderColor: '#facc15', color: '#facc15' }}
          >
            RETRY
          </button>
        </div>
      )}

      {showSignInModal && !user && (
        <SignInModal
          onGoogleSignIn={signInWithGoogle}
          onGuestSignIn={signInAsGuest}
          onClose={() => setShowSignInModal(false)}
        />
      )}

      {needsUsername && (
        <UsernameModal
          onCreateProfile={handleCreateProfile}
          onSignOut={signOut}
        />
      )}

      {showRenameModal && profile && !isGuest && (
        <ChangeUsernameModal
          currentUsername={profile.username}
          coins={profile.coins}
          onClose={() => setShowRenameModal(false)}
          onRenamed={() => syncCloudWallet?.()}
        />
      )}

      {showCoinsGuide && (
        <HowCoinsModal
          coins={coins}
          maxCoins={maxCoins}
          streak={streak}
          bestStreak={bestStreak}
          loginStreak={loginStreak}
          bestLoginStreak={bestLoginStreak}
          nextRefillText={nextRefillText}
          isCloudMode={isCloudMode}
          onClose={() => setShowCoinsGuide(false)}
        />
      )}

      {showLeaderboard && (
        <LeaderboardModal
          currentUserId={userId}
          isGuest={isGuest}
          onOpenRules={() => {
            setShowLeaderboard(false);
            setShowCoinsGuide(true);
          }}
          onClose={() => setShowLeaderboard(false)}
        />
      )}

      <Routes>
        <Route
          path="/"
          element={
            <HomeHub
              coins={coins}
              lockState={lockState}
              bannedInfo={bannedInfo}
              activeRooms={activeRooms}
              onRefreshActiveRooms={refreshActiveRooms}
              isGuest={isGuest}
              onSignIn={openSignInModal}
              onSignOut={signOut}
              onRetryProfile={retryProfileLoad}
              onOpenCoinsGuide={() => setShowCoinsGuide(true)}
              onOpenLeaderboard={() => setShowLeaderboard(true)}
            />
          }
        />
        <Route
          path="/admin"
          element={
            <Suspense
              fallback={
                <div className="game-stage">
                  <div className="lock-card" style={{ borderColor: '#facc15' }}>
                    <h2
                      style={{
                        fontFamily: 'var(--font-pixel)',
                        fontSize: '12px',
                        color: '#facc15',
                      }}
                    >
                      LOADING ADMIN DASHBOARD...
                    </h2>
                  </div>
                </div>
              }
            >
              <AdminDashboard
                isAdmin={isAdmin}
                lockState={lockState}
                onSignIn={signInWithGoogle}
                onWalletChanged={syncCloudWallet}
                onRoomsChanged={refreshActiveRooms}
              />
            </Suspense>
          }
        />
        {GAMES.map((game) => (
          <Route
            key={game.id}
            path={`/${game.id}`}
            element={
              <GameShell
                key={`${game.id}:${inviteJoinTick}`}
                game={game}
                coins={coins}
                isCloudMode={isCloudMode}
                currentUserId={userId}
                activeRoom={activeRooms[game.id] || null}
                activeRoomsLoaded={activeRoomsLoaded}
                onActiveRoomChange={handleActiveRoomChange}
                onSyncWallet={syncCloudWallet}
                onStartCloudGame={startGameSession}
                onFinishCloudGame={finishGameSession}
                onSoloServerAction={callSoloServer}
                clockOffsetMs={clockOffsetMs}
                onSpendLocalCoins={localWallet.spendCoins}
                onRecordLocalWin={localWallet.recordWin}
                onRecordLocalLoss={localWallet.recordLoss}
                lockState={lockState}
                bannedInfo={bannedInfo}
                isGuest={isGuest}
                onSignIn={openSignInModal}
                onRetryProfile={retryProfileLoad}
                onSignOut={signOut}
              />
            }
          />
        ))}
      </Routes>
      {lockState === 'banned' && (
        <div
          style={{
            position: 'fixed',
            left: '50%',
            bottom: '16px',
            transform: 'translateX(-50%)',
            zIndex: 1200,
            background: '#0b1021',
            border: '3px solid #facc15',
            boxShadow: '0 8px 24px rgba(0,0,0,0.65)',
            padding: '10px 14px',
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            flexWrap: 'wrap',
            justifyContent: 'center',
            maxWidth: 'calc(100vw - 24px)',
          }}
        >
          <span style={{ fontFamily: 'var(--font-pixel)', fontSize: '8px', color: '#fecdd3' }}>
            ACCOUNT SUSPENDED
          </span>
          <button
            type="button"
            className="pixel-tab pixel-tab-sm"
            style={{ borderColor: '#facc15', color: '#facc15' }}
            onClick={() => setShowBanAppeal(true)}
          >
            {'\u{1F4E8}'} REQUEST RECOVERY
          </button>
        </div>
      )}
      {lockState === 'banned' && showBanAppeal && (
        <BanAppealModal
          userId={userId}
          bannedInfo={bannedInfo}
          onClose={() => setShowBanAppeal(false)}
        />
      )}
      </SocialShell>
    </BrowserRouter>
  );
}