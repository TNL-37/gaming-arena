import { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import { supabase } from './supabaseClient';
import { GAMES } from './data/games';

export const SocialContext = createContext(null);

export function useSocial() {
  return useContext(SocialContext);
}

const GAME_TITLES = Object.fromEntries(GAMES.map((g) => [g.id, g.title]));

export function aggregatePresence(presenceState) {
  const map = {};
  if (!presenceState || typeof presenceState !== 'object') return map;

  for (const [key, entries] of Object.entries(presenceState)) {
    const list = Array.isArray(entries) ? entries : [];
    let bestStatus = 'offline';
    let bestGameId = null;

    for (const entry of list) {
      if (!entry || typeof entry !== 'object') continue;
      if (entry.status === 'in_game' && entry.game_id) {
        bestStatus = 'in_game';
        bestGameId = entry.game_id;
        break;
      }
      bestStatus = 'online';
    }

    if (bestStatus !== 'offline') {
      map[key] = {
        status: bestStatus,
        gameId: bestGameId,
        gameTitle: bestGameId ? (GAME_TITLES[bestGameId] || bestGameId.toUpperCase()) : null,
      };
    }
  }
  return map;
}

export function getFriendPresence(presenceMap, friendId) {
  const entry = friendId ? presenceMap?.[friendId] : null;
  if (!entry) return { status: 'offline', gameId: null, gameTitle: null };
  return entry;
}

export function useFriendsAndPresence({ userId, enabled, currentGameId }) {
  const activeKey = enabled && supabase && userId ? userId : null;
  const [socialState, setSocialState] = useState({
    ownerId: null,
    friends: [],
    incoming: [],
    outgoing: [],
    invites: [],
  });
  const [presenceState, setPresenceState] = useState({
    ownerId: null,
    map: {},
  });
  const [dismissedIds, setDismissedIds] = useState([]);
  const channelRef = useRef(null);
  const currentGameRef = useRef(currentGameId);

  useEffect(() => {
    currentGameRef.current = currentGameId;
    const ch = channelRef.current;
    if (ch && ch.state === 'joined' && activeKey) {
      ch.track({
        user_id: activeKey,
        status: currentGameId ? 'in_game' : 'online',
        game_id: currentGameId || null,
        updated_at: new Date().toISOString(),
      }).catch(() => {});
    }
  }, [currentGameId, activeKey]);

  const refreshFriends = useCallback(async () => {
    if (!supabase || !activeKey) return;
    try {
      const { data, error } = await supabase.rpc('get_my_friends');
      if (error || !data?.ok) return;
      setSocialState((prev) => ({
        ownerId: activeKey,
        friends: Array.isArray(data.friends) ? data.friends : [],
        incoming: Array.isArray(data.incoming) ? data.incoming : [],
        outgoing: Array.isArray(data.outgoing) ? data.outgoing : [],
        invites: prev.ownerId === activeKey ? prev.invites : [],
      }));
    } catch {
      // Ignore transient network errors
    }
  }, [activeKey]);

  const refreshInvites = useCallback(async () => {
    if (!supabase || !activeKey) return;
    try {
      const { data, error } = await supabase.rpc('get_my_room_invites');
      if (error || !data?.ok) return;
      setSocialState((prev) => ({
        ownerId: activeKey,
        friends: prev.ownerId === activeKey ? prev.friends : [],
        incoming: prev.ownerId === activeKey ? prev.incoming : [],
        outgoing: prev.ownerId === activeKey ? prev.outgoing : [],
        invites: Array.isArray(data.invites) ? data.invites : [],
      }));
    } catch {
      // Ignore transient network errors
    }
  }, [activeKey]);

  useEffect(() => {
    if (!supabase || !activeKey) return undefined;

    let cancelled = false;

    const loadAll = () => {
      if (cancelled) return;
      refreshFriends();
      refreshInvites();
    };

    const initTimer = setTimeout(loadAll, 0);

    const presenceCh = supabase.channel('arena-presence', {
      config: { presence: { key: activeKey } },
    });
    channelRef.current = presenceCh;

    const syncPresence = () => {
      if (cancelled) return;
      setPresenceState({
        ownerId: activeKey,
        map: aggregatePresence(presenceCh.presenceState()),
      });
    };

    presenceCh
      .on('presence', { event: 'sync' }, syncPresence)
      .on('presence', { event: 'join' }, syncPresence)
      .on('presence', { event: 'leave' }, syncPresence)
      .subscribe((status) => {
        if (status === 'SUBSCRIBED' && !cancelled) {
          const gId = currentGameRef.current;
          presenceCh.track({
            user_id: activeKey,
            status: gId ? 'in_game' : 'online',
            game_id: gId || null,
            updated_at: new Date().toISOString(),
          }).catch(() => {});
        }
      });

    const dataCh = supabase
      .channel(`social-${activeKey}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'friendships' },
        () => {
          if (!cancelled) refreshFriends();
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'room_invites' },
        () => {
          if (!cancelled) refreshInvites();
        }
      )
      .subscribe();

    const onFocus = () => loadAll();
    window.addEventListener('focus', onFocus);

    return () => {
      cancelled = true;
      clearTimeout(initTimer);
      channelRef.current = null;
      window.removeEventListener('focus', onFocus);
      supabase.removeChannel(presenceCh);
      supabase.removeChannel(dataCh);
    };
  }, [activeKey, refreshFriends, refreshInvites]);

  const searchPlayers = useCallback(async (query) => {
    if (!supabase || !activeKey) return { ok: false, players: [] };
    const clean = String(query || '').trim();
    if (clean.length < 2) return { ok: true, players: [] };
    try {
      const { data, error } = await supabase.rpc('search_players', { p_query: clean });
      if (error || !data?.ok) return { ok: false, error: data?.error || 'search_failed', players: [] };
      return { ok: true, players: Array.isArray(data.players) ? data.players : [] };
    } catch {
      return { ok: false, error: 'network_error', players: [] };
    }
  }, [activeKey]);

  const sendFriendRequest = useCallback(async (targetUserId) => {
    if (!supabase || !activeKey) return { ok: false, error: 'not_authenticated' };
    try {
      const { data, error } = await supabase.rpc('send_friend_request', {
        p_target_user_id: targetUserId,
      });
      if (error || !data) return { ok: false, error: 'request_failed' };
      if (data.ok) refreshFriends();
      return data;
    } catch {
      return { ok: false, error: 'network_error' };
    }
  }, [activeKey, refreshFriends]);

  const respondFriendRequest = useCallback(async (targetUserId, action) => {
    if (!supabase || !activeKey) return { ok: false, error: 'not_authenticated' };
    try {
      const { data, error } = await supabase.rpc('respond_friend_request', {
        p_target_user_id: targetUserId,
        p_action: action,
      });
      if (error || !data) return { ok: false, error: 'request_failed' };
      if (data.ok) refreshFriends();
      return data;
    } catch {
      return { ok: false, error: 'network_error' };
    }
  }, [activeKey, refreshFriends]);

  const removeFriend = useCallback(async (targetUserId) => {
    if (!supabase || !activeKey) return { ok: false, error: 'not_authenticated' };
    try {
      const { data, error } = await supabase.rpc('remove_friend', {
        p_target_user_id: targetUserId,
      });
      if (error || !data) return { ok: false, error: 'request_failed' };
      if (data.ok) {
        refreshFriends();
        refreshInvites();
      }
      return data;
    } catch {
      return { ok: false, error: 'network_error' };
    }
  }, [activeKey, refreshFriends, refreshInvites]);

  const sendRoomInvite = useCallback(async (roomCode, toUserId) => {
    if (!supabase || !activeKey) return { ok: false, error: 'not_authenticated' };
    try {
      const { data, error } = await supabase.rpc('send_room_invite', {
        p_room_code: roomCode,
        p_to_user_id: toUserId,
      });
      if (error || !data) return { ok: false, error: 'invite_failed' };
      return data;
    } catch {
      return { ok: false, error: 'network_error' };
    }
  }, [activeKey]);

  const getRoomInvitedIds = useCallback(async (roomCode) => {
    if (!supabase || !activeKey || !roomCode) return [];
    try {
      const { data, error } = await supabase
        .from('room_invites')
        .select('to_user_id')
        .eq('room_code', roomCode)
        .eq('from_user_id', activeKey)
        .eq('status', 'pending')
        .gt('expires_at', new Date().toISOString());
      if (error || !Array.isArray(data)) return [];
      return data.map((r) => r.to_user_id);
    } catch {
      return [];
    }
  }, [activeKey]);

  const declineRoomInvite = useCallback(async (inviteId) => {
    if (!supabase || !activeKey) return { ok: false };
    try {
      const { data, error } = await supabase.rpc('respond_room_invite', {
        p_invite_id: inviteId,
        p_action: 'decline',
      });
      if (!error) refreshInvites();
      return data || { ok: false };
    } catch {
      return { ok: false };
    }
  }, [activeKey, refreshInvites]);

  const acceptRoomInviteRecord = useCallback(async (inviteId) => {
    if (!supabase || !activeKey) return { ok: false };
    try {
      const { data, error } = await supabase.rpc('respond_room_invite', {
        p_invite_id: inviteId,
        p_action: 'accept',
      });
      if (!error) refreshInvites();
      return data || { ok: false };
    } catch {
      return { ok: false };
    }
  }, [activeKey, refreshInvites]);

  const dismissInviteLocally = useCallback((inviteId) => {
    setDismissedIds((prev) => (prev.includes(inviteId) ? prev : [...prev, inviteId]));
  }, []);

  const scoped = activeKey && socialState.ownerId === activeKey;
  const friends = scoped ? socialState.friends : [];
  const incoming = scoped ? socialState.incoming : [];
  const outgoing = scoped ? socialState.outgoing : [];
  const allInvites = scoped ? socialState.invites : [];
  const activeInvite = allInvites.find((inv) => !dismissedIds.includes(inv.id)) || null;
  const friendStatuses = activeKey && presenceState.ownerId === activeKey ? presenceState.map : {};

  return {
    friends,
    incoming,
    outgoing,
    pendingRequestCount: incoming.length,
    friendStatuses,
    activeInvite,
    refreshFriends,
    refreshInvites,
    searchPlayers,
    sendFriendRequest,
    respondFriendRequest,
    removeFriend,
    sendRoomInvite,
    getRoomInvitedIds,
    declineRoomInvite,
    acceptRoomInviteRecord,
    dismissInviteLocally,
  };
}