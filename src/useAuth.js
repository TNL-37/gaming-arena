import { useState, useEffect, useCallback, useRef } from 'react';
import { supabase, isSupabaseConfigured, setGuestAuthStorage, clearGuestAuthStorage } from './supabaseClient';
import { setGuestStorageMode } from './localMatchStorage';
import { setSoundEphemeral } from './soundEngine';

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
  if (code === 'guest_not_allowed') return 'This feature requires a Google account.';
  if (code === 'guest_private_only') return 'Guests can only play in private online rooms.';
  if (code === 'unverified_win' || code === 'invalid_replay') return 'Match result could not be verified by the server.';
  if (code === 'no_hints_left') return 'No hints remaining for this puzzle.';
  if (code === 'daily_already_completed') return 'Today\u2019s daily challenge is already completed. Come back after 00:00 IST!';
  if (code === 'daily_secret_missing') return 'Daily challenge server secret is not configured yet.';
  if (code === 'daily_date_mismatch') return 'Daily date rolled over at midnight IST. Please try again.';
  return fallback;
}

export function useAuth() {
  const [user, setUser] = useState(null);
  const [profileState, setProfileState] = useState({ ownerId: null, data: null });
  const [bannedState, setBannedState] = useState({ ownerId: null, data: null });
  const [clockOffsetState, setClockOffsetState] = useState({ ownerId: null, value: 0 });
  const [dailyBonusState, setDailyBonusState] = useState({ ownerId: null, data: null });
  const [profileStatus, setProfileStatus] = useState({ key: null, error: '' });
  const [authLoading, setAuthLoading] = useState(isSupabaseConfigured);
  const [authError, setAuthError] = useState('');
  const [reloadCount, setReloadCount] = useState(0);

  const userId = user?.id ?? null;
  const profileKey = supabase && userId ? `${userId}:${reloadCount}` : null;

  const profile =
    supabase && userId && profileState.ownerId === userId ? profileState.data : null;
  const isGuest = Boolean(user?.is_anonymous === true || profile?.is_guest === true);
  const bannedInfo =
    supabase && userId && bannedState.ownerId === userId ? bannedState.data : null;
  const clockOffsetMs =
    supabase && userId && clockOffsetState.ownerId === userId ? clockOffsetState.value : 0;
  const dailyBonusNotice =
    supabase && userId && dailyBonusState.ownerId === userId ? dailyBonusState.data : null;
  const profileLoading = Boolean(profileKey && profileStatus.key !== profileKey);
  const profileLoadError =
    profileKey && profileStatus.key === profileKey ? profileStatus.error : '';

  const activeUserRef = useRef(userId);
  const syncInFlightRef = useRef(false);
  const syncQueuedRef = useRef(false);

  useEffect(() => {
    activeUserRef.current = userId;
  }, [userId]);

  const applyServerSnapshot = useCallback(
    (payload) => {
      if (!payload || typeof payload !== 'object' || !userId) return;

      if (typeof payload.server_now === 'string') {
        const parsedServerMs = Date.parse(payload.server_now);
        if (Number.isFinite(parsedServerMs)) {
          setClockOffsetState({ ownerId: userId, value: parsedServerMs - Date.now() });
        }
      }

      if (payload.is_banned === true || payload.error === 'account_banned') {
        setBannedState({
          ownerId: userId,
          data: {
            reason: typeof payload.banned_reason === 'string' ? payload.banned_reason : '',
            bannedAt: typeof payload.banned_at === 'string' ? payload.banned_at : null,
          },
        });
      } else if (payload.is_banned === false) {
        setBannedState({ ownerId: userId, data: null });
      }

      const payloadIsGuest = payload.is_guest === true || user?.is_anonymous === true;

      if (!payloadIsGuest) {
        const bonusAwarded = Number(payload.daily_bonus_awarded);
        if (Number.isFinite(bonusAwarded) && bonusAwarded > 0) {
          const ls = Number(payload.login_streak);
          setDailyBonusState({
            ownerId: userId,
            data: {
              amount: bonusAwarded,
              loginStreak: Number.isFinite(ls) ? ls : 1,
            },
          });
        }
      }

      setProfileState((prevState) => {
        const prev = prevState.ownerId === userId ? prevState.data : null;
        const id = payload.id ?? prev?.id ?? userId;
        const rowIsGuest = payloadIsGuest || prev?.is_guest === true;
        const username = rowIsGuest ? 'Guest' : (payload.username ?? prev?.username ?? '');
        if (!id || !username) return prevState;

        const nextCoins = Number(payload.coins);
        const nextStreak = Number(payload.streak);
        const nextBestStreak = Number(payload.best_streak);
        const nextLoginStreak = Number(payload.login_streak);
        const nextBestLoginStreak = Number(payload.best_login_streak);

        return {
          ownerId: userId,
          data: {
            id,
            username,
            is_guest: rowIsGuest,
            refill_disabled: rowIsGuest || payload.refill_disabled === true,
            coins: Number.isFinite(nextCoins) ? nextCoins : (prev?.coins ?? 0),
            streak: rowIsGuest ? 0 : (Number.isFinite(nextStreak) ? nextStreak : (prev?.streak ?? 0)),
            best_streak: rowIsGuest
              ? 0
              : (Number.isFinite(nextBestStreak) ? nextBestStreak : (prev?.best_streak ?? 0)),
            login_streak: rowIsGuest
              ? 0
              : (Number.isFinite(nextLoginStreak) ? nextLoginStreak : (prev?.login_streak ?? 0)),
            best_login_streak: rowIsGuest
              ? 0
              : (Number.isFinite(nextBestLoginStreak)
                  ? nextBestLoginStreak
                  : (prev?.best_login_streak ?? 0)),
            last_login_date: rowIsGuest
              ? null
              : (typeof payload.last_login_date === 'string'
                  ? payload.last_login_date
                  : (prev?.last_login_date ?? null)),
            last_seen_at:
              typeof payload.last_seen_at === 'string'
                ? payload.last_seen_at
                : (prev?.last_seen_at ?? null),
            is_admin: rowIsGuest
              ? false
              : (typeof payload.is_admin === 'boolean'
                  ? payload.is_admin
                  : (prev?.is_admin ?? false)),
            last_refill_at:
              typeof payload.last_refill_at === 'string'
                ? payload.last_refill_at
                : (prev?.last_refill_at ?? new Date().toISOString()),
          },
        };
      });
    },
    [userId, user?.is_anonymous]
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
    if (!supabase || !userId || !profileKey) return undefined;

    let cancelled = false;

    async function loadProfile() {
      try {
        const { data, error } = await supabase.rpc('sync_wallet');
        if (cancelled) return;

        if (error) {
          setProfileState({ ownerId: userId, data: null });
          setProfileStatus({
            key: profileKey,
            error: 'Could not load your player profile. Please retry.',
          });
          return;
        }

        if (data && data.ok === false && data.error === 'account_banned') {
          setProfileState({ ownerId: userId, data: null });
          applyServerSnapshot(data);
          setProfileStatus({ key: profileKey, error: '' });
          return;
        }

        if (data && data.ok === false && data.error === 'profile_not_found') {
          setProfileState({ ownerId: userId, data: null });
          setBannedState({ ownerId: userId, data: null });
          setProfileStatus({ key: profileKey, error: '' });
          return;
        }

        if (data && data.ok === true) {
          applyServerSnapshot(data);
          setProfileStatus({ key: profileKey, error: '' });
        } else {
          setProfileState({ ownerId: userId, data: null });
          setProfileStatus({
            key: profileKey,
            error: 'Could not load your player profile. Please retry.',
          });
        }
      } catch {
        if (cancelled) return;
        setProfileState({ ownerId: userId, data: null });
        setProfileStatus({
          key: profileKey,
          error: 'Could not load your player profile. Please retry.',
        });
      }
    }

    loadProfile();

    return () => {
      cancelled = true;
    };
  }, [userId, profileKey, applyServerSnapshot]);

  const signInWithGoogle = useCallback(async () => {
    if (!supabase) {
      setAuthError('Online sign-in is not configured yet.');
      return;
    }
    setAuthError('');
    setGuestAuthStorage(false);
    setGuestStorageMode(false);
    setSoundEphemeral(false);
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

  const signInAsGuest = useCallback(async () => {
    if (!supabase) {
      const msg = 'Guest mode is unavailable offline.';
      setAuthError(msg);
      return { ok: false, error: msg };
    }
    setAuthError('');
    setGuestAuthStorage(true);
    setGuestStorageMode(true);
    setSoundEphemeral(true);
    try {
      const { data, error } = await supabase.auth.signInAnonymously();
      if (error || !data?.user) {
        setGuestAuthStorage(false);
        setGuestStorageMode(false);
        setSoundEphemeral(false);
        const rawMsg = String(error?.message || '').toLowerCase();
        const friendly = rawMsg.includes('disabled')
          ? 'Guest sign-in is currently disabled.'
          : rawMsg.includes('rate limit')
            ? 'Too many guest sessions started. Please wait and try again.'
            : 'Could not start guest session. Please try again.';
        setAuthError(friendly);
        return { ok: false, error: friendly };
      }
      setUser(data.user);
      return { ok: true };
    } catch {
      setGuestAuthStorage(false);
      setGuestStorageMode(false);
      setSoundEphemeral(false);
      const friendly = 'Network error starting guest session. Please try again.';
      setAuthError(friendly);
      return { ok: false, error: friendly };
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
    clearGuestAuthStorage();
    setGuestAuthStorage(false);
    setGuestStorageMode(false);
    setSoundEphemeral(false);
    setProfileState({ ownerId: null, data: null });
    setBannedState({ ownerId: null, data: null });
    setClockOffsetState({ ownerId: null, value: 0 });
    setDailyBonusState({ ownerId: null, data: null });
    setProfileStatus({ key: null, error: '' });
    setUser(null);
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
      if (isGuest) {
        return { ok: false, error: 'Guests cannot set a username.' };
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
        setProfileStatus({ key: profileKey, error: '' });
        return { ok: true, profile: data };
      } catch {
        return { ok: false, error: 'Network error while saving username. Please retry.' };
      }
    },
    [userId, isGuest, profileKey, applyServerSnapshot, syncCloudWallet]
  );

  const callSoloServer = useCallback(async (payload) => {
    if (!supabase || !userId) {
      return { ok: false, error: 'not_authenticated', message: 'Please sign in first.' };
    }
    try {
      const { data, error } = await supabase.functions.invoke('solo-server', {
        body: payload,
      });
      if (data && typeof data === 'object') return data;
      if (error) {
        if (error.context && typeof error.context.json === 'function') {
          try {
            const parsed = await error.context.json();
            if (parsed && typeof parsed === 'object') return parsed;
          } catch {
            // Fall through to generic network error
          }
        }
        return {
          ok: false,
          error: 'network_error',
          message: 'Could not reach game server. Check your connection and try again.',
        };
      }
      return { ok: false, error: 'network_error', message: 'Empty server response.' };
    } catch {
      return {
        ok: false,
        error: 'network_error',
        message: 'Could not reach game server. Check your connection and try again.',
      };
    }
  }, [userId]);

  const startGameSession = useCallback(
    async (gameId, mode = 'default', meta = null) => {
      if (!supabase || !userId) {
        return { ok: false, error: 'not_authenticated', message: 'Please sign in first.' };
      }
      const safeMode = String(mode || 'default').toLowerCase().trim() || 'default';
      const data = await callSoloServer({
        action: 'start',
        gameId,
        mode: safeMode,
        ...(meta && typeof meta === 'object' ? { meta } : {}),
      });
      if (!data || data.error === 'network_error') {
        return {
          ok: false,
          error: 'network_error',
          message: data?.message || 'Could not start match. Check your connection and try again.',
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
          status: data.status ?? null,
          dateKey: data.dateKey ?? data.date_key ?? null,
          serverNow: data.serverNow ?? data.server_now ?? null,
          message: mapSessionError(data.error, 'Could not start match.'),
        };
      }
      return {
        ok: true,
        resumed: Boolean(data.resumed),
        ticketId: data.ticket_id,
        mode: data.mode || safeMode,
        entryCost: data.entry_cost,
        coins: data.coins,
        is_guest: data.is_guest,
        seed: data.seed ?? null,
        safeR: data.safeR,
        safeC: data.safeC,
        puzzle: data.puzzle ?? null,
        dateKey: data.dateKey ?? data.date_key ?? null,
        maxHints: data.maxHints,
        maxMistakes: data.maxMistakes,
        mistakes: data.mistakes,
        hintsUsed: data.hintsUsed,
        filled: data.filled && typeof data.filled === 'object' && !Array.isArray(data.filled) ? data.filled : null,
        playerColor: data.playerColor ?? null,
        difficulty: data.difficulty ?? null,
        fen: typeof data.fen === 'string' ? data.fen : null,
        history: Array.isArray(data.history) ? data.history : null,
        ply: Number.isInteger(data.ply) ? data.ply : null,
        lastMove: data.lastMove ?? null,
        botMove: data.botMove ?? null,
        wordLength: data.wordLength,
        maxAttempts: data.maxAttempts,
        guesses: Array.isArray(data.guesses) ? data.guesses : null,
        won: typeof data.won === 'boolean' ? data.won : null,
        finished: typeof data.finished === 'boolean' ? data.finished : null,
        answer: typeof data.answer === 'string' ? data.answer : null,
        startWord: data.startWord ?? null,
        goalWord: data.goalWord ?? null,
        minSteps: data.minSteps,
        ladder: Array.isArray(data.ladder) ? data.ladder : null,
        clientState: data.clientState ?? data.client_state ?? null,
        serverNow: data.serverNow ?? data.server_now ?? null,
      };
    },
    [userId, callSoloServer, applyServerSnapshot, syncCloudWallet]
  );

  const finishGameSession = useCallback(
    async (ticketId, won, score = null, replay = null) => {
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

      const data = await callSoloServer({
        action: 'finish',
        ticketId,
        won: Boolean(won),
        score: safeScore,
        ...(replay && typeof replay === 'object' ? { replay } : {}),
      });
      if (!data || data.error === 'network_error') {
        return {
          ok: false,
          error: 'network_error',
          message: 'Could not save match result. Check your connection.',
        };
      }
      if (data.ok) {
        applyServerSnapshot(data);
        const rawDelta = Number(data.trophy_delta);
        const rawTotal = Number(data.total_game_trophies);
        return {
          ok: true,
          mode: data.mode || 'default',
          is_guest: data.is_guest,
          payout: Number(data.payout) || 0,
          multiplier: Number(data.multiplier) || 0,
          trophies: Number(data.trophies) || 0,
          trophy_delta:
            data.trophy_delta !== undefined &&
            data.trophy_delta !== null &&
            Number.isFinite(rawDelta)
              ? rawDelta
              : undefined,
          total_game_trophies:
            data.total_game_trophies !== undefined &&
            data.total_game_trophies !== null &&
            Number.isFinite(rawTotal)
              ? rawTotal
              : undefined,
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
    },
    [userId, callSoloServer, applyServerSnapshot, syncCloudWallet]
  );

  const retryProfileLoad = useCallback(() => {
    setReloadCount((n) => n + 1);
  }, []);

  const clearAuthError = useCallback(() => {
    setAuthError('');
  }, []);

  const clearDailyBonusNotice = useCallback(() => {
    setDailyBonusState({ ownerId: null, data: null });
  }, []);

  return {
    isSupabaseConfigured,
    user,
    profile,
    isGuest,
    isAdmin: Boolean(!isGuest && profile?.is_admin),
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
    signInAsGuest,
    signOut,
    createProfile,
    syncCloudWallet,
    startGameSession,
    finishGameSession,
    callSoloServer,
    needsUsername: Boolean(user && !isGuest && !profileLoading && !profile && !profileLoadError && !bannedInfo),
  };
}