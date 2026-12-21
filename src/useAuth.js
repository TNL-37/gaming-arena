import { useState, useEffect, useCallback, useRef } from 'react';
import { supabase, isSupabaseConfigured } from './supabaseClient';

const USERNAME_PATTERN = /^[a-zA-Z0-9_.-]+$/;

function mapSessionError(code, fallback) {
  if (code === 'account_banned') return 'Your account has been suspended.';
  if (code === 'insufficient_coins') return 'Not enough coins. Wait for your next free refill!';
  if (code === 'too_fast') return 'Match finished too fast to verify. Please play a full round.';
  if (code === 'rate_limited') return 'Too many wins in a minute. Take a short breather!';
  if (code === 'daily_limit_reached') return 'Daily solo/bot reward limit reached (30/day). Try again tomorrow or play online PvP!';
  if (code === 'invalid_or_used_ticket' || code === 'invalid_ticket') {
    return 'Match ticket expired or was already used. Start a new round.';
  }
  if (code === 'invalid_mode') return 'Invalid game mode selected. Refresh and try again.';
  if (code === 'invalid_game') return 'Unknown game selected.';
  if (code === 'profile_not_found') return 'Player profile not found. Please pick a username.';
  return fallback;
}

export function useAuth() {
  const [user, setUser] = useState(null);
  const [profile, setProfile] = useState(null);
  const [bannedInfo, setBannedInfo] = useState(null);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [authLoading, setAuthLoading] = useState(isSupabaseConfigured);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileLoadError, setProfileLoadError] = useState('');
  const [authError, setAuthError] = useState('');
  const [dailyBonusNotice, setDailyBonusNotice] = useState(null);
  const [reloadCount, setReloadCount] = useState(0);

  const userId = user?.id ?? null;
  const activeUserRef = useRef(userId);
  const syncInFlightRef = useRef(false);
  const syncQueuedRef = useRef(false);

  useEffect(() => {
    activeUserRef.current = userId;
  }, [userId]);

  const applyServerSnapshot = useCallback(
    (payload) => {
      if (!payload || typeof payload !== 'object') return;

      if (typeof payload.server_now === 'string') {
        const parsedServerMs = Date.parse(payload.server_now);
        if (Number.isFinite(parsedServerMs)) {
          setClockOffsetMs(parsedServerMs - Date.now());
        }
      }

      if (payload.is_banned === true || payload.error === 'account_banned') {
        setBannedInfo({
          reason: typeof payload.banned_reason === 'string' ? payload.banned_reason : '',
          bannedAt: typeof payload.banned_at === 'string' ? payload.banned_at : null,
        });
      } else if (payload.is_banned === false) {
        setBannedInfo(null);
      }

      const bonusAwarded = Number(payload.daily_bonus_awarded);
      if (Number.isFinite(bonusAwarded) && bonusAwarded > 0) {
        const ls = Number(payload.login_streak);
        setDailyBonusNotice({
          amount: bonusAwarded,
          loginStreak: Number.isFinite(ls) ? ls : 1,
        });
      }

      setProfile((prev) => {
        const id = payload.id ?? prev?.id ?? userId;
        const username = payload.username ?? prev?.username ?? '';
        if (!id || !username) return prev;

        const nextCoins = Number(payload.coins);
        const nextStreak = Number(payload.streak);
        const nextBestStreak = Number(payload.best_streak);
        const nextLoginStreak = Number(payload.login_streak);
        const nextBestLoginStreak = Number(payload.best_login_streak);

        return {
          id,
          username,
          coins: Number.isFinite(nextCoins) ? nextCoins : (prev?.coins ?? 0),
          streak: Number.isFinite(nextStreak) ? nextStreak : (prev?.streak ?? 0),
          best_streak: Number.isFinite(nextBestStreak)
            ? nextBestStreak
            : (prev?.best_streak ?? 0),
          login_streak: Number.isFinite(nextLoginStreak)
            ? nextLoginStreak
            : (prev?.login_streak ?? 0),
          best_login_streak: Number.isFinite(nextBestLoginStreak)
            ? nextBestLoginStreak
            : (prev?.best_login_streak ?? 0),
          last_login_date:
            typeof payload.last_login_date === 'string'
              ? payload.last_login_date
              : (prev?.last_login_date ?? null),
          last_seen_at:
            typeof payload.last_seen_at === 'string'
              ? payload.last_seen_at
              : (prev?.last_seen_at ?? null),
          is_admin:
            typeof payload.is_admin === 'boolean'
              ? payload.is_admin
              : (prev?.is_admin ?? false),
          last_refill_at:
            typeof payload.last_refill_at === 'string'
              ? payload.last_refill_at
              : (prev?.last_refill_at ?? new Date().toISOString()),
        };
      });
    },
    [userId]
  );

  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) return undefined;

    let mounted = true;

    async function loadSession() {
      try {
        const { data, error } = await supabase.auth.getSession();
        if (!mounted) return;
        if (error) {
          setAuthError('Could not check your login status.');
        } else {
          setUser(data.session?.user ?? null);
        }
      } catch {
        if (!mounted) return;
        setAuthError('Could not check your login status.');
      } finally {
        if (mounted) setAuthLoading(false);
      }
    }

    loadSession();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!mounted) return;
      setUser(session?.user ?? null);
      setAuthLoading(false);
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!supabase || !userId) {
      setProfile(null);
      setBannedInfo(null);
      setClockOffsetMs(0);
      setDailyBonusNotice(null);
      setProfileLoading(false);
      setProfileLoadError('');
      return undefined;
    }

    let cancelled = false;

    async function loadProfile() {
      setProfileLoading(true);
      setProfileLoadError('');
      try {
        const { data, error } = await supabase.rpc('sync_wallet');
        if (cancelled) return;

        if (error) {
          setProfile(null);
          setProfileLoadError('Could not load your player profile. Please retry.');
          return;
        }

        if (data && data.ok === false && data.error === 'account_banned') {
          setProfile(null);
          applyServerSnapshot(data);
          return;
        }

        if (data && data.ok === false && data.error === 'profile_not_found') {
          setProfile(null);
          setBannedInfo(null);
          return;
        }

        if (data && data.ok === true) {
          applyServerSnapshot(data);
        } else {
          setProfile(null);
          setProfileLoadError('Could not load your player profile. Please retry.');
        }
      } catch {
        if (cancelled) return;
        setProfile(null);
        setProfileLoadError('Could not load your player profile. Please retry.');
      } finally {
        if (!cancelled) setProfileLoading(false);
      }
    }

    loadProfile();

    return () => {
      cancelled = true;
    };
  }, [userId, reloadCount, applyServerSnapshot]);

  const signInWithGoogle = useCallback(async () => {
    if (!supabase) {
      setAuthError('Online sign-in is not configured yet.');
      return;
    }
    setAuthError('');
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo: window.location.origin,
      },
    });
    if (error) {
      setAuthError('Could not open Google sign-in. Please try again.');
    }
  }, []);

  const signOut = useCallback(async () => {
    if (!supabase) return;
    setAuthError('');
    const { error } = await supabase.auth.signOut();
    if (error) {
      setAuthError('Could not sign out. Please try again.');
      return;
    }
    setProfile(null);
    setBannedInfo(null);
    setUser(null);
    setClockOffsetMs(0);
    setDailyBonusNotice(null);
    setProfileLoadError('');
  }, []);

  const syncCloudWallet = useCallback(async () => {
    if (!supabase || !userId) {
      return { ok: false, skipped: true };
    }
    if (syncInFlightRef.current) {
      syncQueuedRef.current = true;
      return { ok: false, queued: true };
    }
    const callUserId = userId;
    syncInFlightRef.current = true;
    let lastResult = { ok: false, error: 'sync_failed' };
    try {
      do {
        syncQueuedRef.current = false;
        const { data, error } = await supabase.rpc('sync_wallet');
        if (activeUserRef.current !== callUserId) {
          return { ok: false, cancelled: true };
        }
        if (data?.error === 'account_banned') {
          applyServerSnapshot(data);
          lastResult = { ok: false, error: 'account_banned' };
        } else if (error || !data?.ok) {
          lastResult = { ok: false, error: data?.error || 'sync_failed' };
        } else {
          applyServerSnapshot(data);
          lastResult = { ok: true, data };
        }
      } while (syncQueuedRef.current && activeUserRef.current === callUserId);
      return lastResult;
    } catch {
      return { ok: false, error: 'network_error' };
    } finally {
      syncInFlightRef.current = false;
    }
  }, [userId, applyServerSnapshot]);

  const createProfile = useCallback(
    async (rawUsername) => {
      if (!supabase || !userId) {
        return { ok: false, error: 'Please sign in first.' };
      }

      const username = String(rawUsername || '').trim();
      if (username.length < 3 || username.length > 20) {
        return { ok: false, error: 'Username must be 3 to 20 characters.' };
      }
      if (!USERNAME_PATTERN.test(username)) {
        return {
          ok: false,
          error: 'Use only letters, numbers, dots, dashes, or underscores.',
        };
      }

      try {
        const { data, error } = await supabase.rpc('create_profile', {
          p_username: username,
        });

        if (error) {
          if (error.code === '23505') {
            return {
              ok: false,
              error: 'That username is already taken. Try another one.',
            };
          }
          if (error.code === '22023') {
            return {
              ok: false,
              error: error.message || 'That username is not allowed.',
            };
          }
          if (error.code === '42501') {
            syncCloudWallet();
            return {
              ok: false,
              error: error.message || 'This account is suspended.',
            };
          }
          return { ok: false, error: 'Could not save username. Please try again.' };
        }

        applyServerSnapshot(data);
        setProfileLoadError('');
        return { ok: true, profile: data };
      } catch {
        return { ok: false, error: 'Network error while saving username. Please retry.' };
      }
    },
    [userId, applyServerSnapshot, syncCloudWallet]
  );

  const startGameSession = useCallback(
    async (gameId, mode = 'default') => {
      if (!supabase || !userId) {
        return { ok: false, error: 'not_authenticated', message: 'Please sign in first.' };
      }
      const safeMode = String(mode || 'default').toLowerCase().trim() || 'default';
      try {
        const { data, error } = await supabase.rpc('start_game_session', {
          p_game_id: gameId,
          p_mode: safeMode,
        });
        if (error || !data) {
          return {
            ok: false,
            error: 'network_error',
            message: 'Could not start match. Check your connection and try again.',
          };
        }
        applyServerSnapshot(data);
        if (!data.ok) {
          if (data.error === 'account_banned') {
            syncCloudWallet();
          }
          return {
            ok: false,
            error: data.error,
            message: mapSessionError(data.error, 'Could not start match.'),
          };
        }
        return {
          ok: true,
          ticketId: data.ticket_id,
          mode: data.mode || safeMode,
          entryCost: data.entry_cost,
          coins: data.coins,
        };
      } catch {
        return {
          ok: false,
          error: 'network_error',
          message: 'Could not start match. Check your connection and try again.',
        };
      }
    },
    [userId, applyServerSnapshot, syncCloudWallet]
  );

  const finishGameSession = useCallback(
    async (ticketId, won, score = null) => {
      if (!supabase || !userId || !ticketId) {
        return {
          ok: false,
          error: 'invalid_ticket',
          message: 'Match ticket missing. Start a new round.',
        };
      }
      const safeScore =
        typeof score === 'number' && Number.isFinite(score)
          ? Math.max(0, Math.floor(score))
          : null;

      try {
        const { data, error } = await supabase.rpc('finish_game_session', {
          p_ticket_id: ticketId,
          p_won: Boolean(won),
          p_score: safeScore,
        });
        if (error || !data) {
          return {
            ok: false,
            error: 'network_error',
            message: 'Could not save match result. Check your connection.',
          };
        }
        if (data.ok) {
          applyServerSnapshot(data);
          return {
            ok: true,
            mode: data.mode || 'default',
            payout: Number(data.payout) || 0,
            multiplier: Number(data.multiplier) || 0,
            trophies: Number(data.trophies) || 0,
            streak: Number(data.streak) || 0,
            coins: Number(data.coins) || 0,
          };
        }
        if (data.error === 'account_banned') {
          syncCloudWallet();
        }
        return {
          ok: false,
          error: data.error,
          message: mapSessionError(data.error, 'Could not save match result.'),
        };
      } catch {
        return {
          ok: false,
          error: 'network_error',
          message: 'Could not save match result. Check your connection.',
        };
      }
    },
    [userId, applyServerSnapshot, syncCloudWallet]
  );

  const retryProfileLoad = useCallback(() => {
    setReloadCount((n) => n + 1);
  }, []);

  const clearAuthError = useCallback(() => {
    setAuthError('');
  }, []);

  const clearDailyBonusNotice = useCallback(() => {
    setDailyBonusNotice(null);
  }, []);

  return {
    isSupabaseConfigured,
    user,
    profile,
    isAdmin: Boolean(profile?.is_admin),
    isBanned: Boolean(bannedInfo),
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
    signOut,
    createProfile,
    syncCloudWallet,
    startGameSession,
    finishGameSession,
    needsUsername: Boolean(user && !profileLoading && !profile && !profileLoadError && !bannedInfo),
  };
}