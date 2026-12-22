import { useState, useEffect, useMemo } from 'react';
import { supabase } from './supabaseClient';

export const DISCONNECT_GRACE_SEC = 60;
const HEARTBEAT_INTERVAL_MS = 15_000;
const INITIAL_PRESENCE_GRACE_MS = 5_000;
const SILENT_WARNING_SEC = 30;

export function computePresenceStatus({
  opponents = [],
  presenceIds = new Set(),
  presenceSynced = false,
  peerLastSeen = {},
  hasServerHeartbeat = false,
  serverNowMs = 0,
  elapsedSinceSyncMs = 0,
  joinedElapsedMs = 0,
}) {
  if (!Array.isArray(opponents) || opponents.length === 0) {
    return {
      disconnectedOpponents: [],
      canClaimDisconnect: false,
      claimRemainingSec: DISCONNECT_GRACE_SEC,
    };
  }

  const estimatedServerNow = serverNowMs + elapsedSinceSyncMs;
  const disconnectedOpponents = [];
  let validOppCount = 0;
  let maxRemainingSec = 0;

  for (const opp of opponents) {
    const oppId = opp?.id;
    if (!oppId || opp.isBot) continue;
    validOppCount += 1;

    const rawSeen = peerLastSeen[oppId];
    const parsedSeen = typeof rawSeen === 'string' ? Date.parse(rawSeen) : NaN;
    const serverSilentSec =
      hasServerHeartbeat && Number.isFinite(parsedSeen)
        ? Math.max(0, Math.floor((estimatedServerNow - parsedSeen) / 1000))
        : 0;
    const remainingSec = hasServerHeartbeat
      ? Math.max(0, DISCONNECT_GRACE_SEC - serverSilentSec)
      : DISCONNECT_GRACE_SEC;
    maxRemainingSec = Math.max(maxRemainingSec, remainingSec);

    const absentFromRealtime =
      presenceSynced &&
      joinedElapsedMs >= INITIAL_PRESENCE_GRACE_MS &&
      !presenceIds.has(oppId);
    const silentOnServer = hasServerHeartbeat && serverSilentSec >= SILENT_WARNING_SEC;

    if (absentFromRealtime || silentOnServer) {
      disconnectedOpponents.push({
        id: oppId,
        username: opp.username || opp.name || 'opponent',
        serverSilentSec,
        remainingSec,
      });
    }
  }

  if (validOppCount === 0) {
    return {
      disconnectedOpponents: [],
      canClaimDisconnect: false,
      claimRemainingSec: DISCONNECT_GRACE_SEC,
    };
  }

  return {
    disconnectedOpponents,
    canClaimDisconnect: hasServerHeartbeat && maxRemainingSec === 0,
    claimRemainingSec: maxRemainingSec,
  };
}

export function useRoomPresence({ roomCode, players = [], currentUserId, enabled }) {
  const activeKey = enabled && supabase && roomCode && currentUserId ? `${roomCode}:${currentUserId}` : null;
  const [state, setState] = useState({
    key: null,
    presenceIds: [],
    presenceSynced: false,
    peerLastSeen: {},
    hasServerHeartbeat: false,
    serverNowMs: 0,
    syncedAtMs: 0,
    startedAtMs: 0,
    tickMs: 0,
  });

  useEffect(() => {
    if (!activeKey || !supabase || !roomCode || !currentUserId) return undefined;

    let cancelled = false;
    const startedAtMs = Date.now();

    const sendHeartbeat = async () => {
      try {
        const { data, error } = await supabase.rpc('room_heartbeat', { p_code: roomCode });
        if (cancelled || error || !data?.ok) return;
        const parsedServer = Date.parse(data.server_now);
        const now = Date.now();
        setState((prev) => ({
          key: activeKey,
          presenceIds: prev.key === activeKey ? prev.presenceIds : [],
          presenceSynced: prev.key === activeKey ? prev.presenceSynced : false,
          peerLastSeen: data.peers && typeof data.peers === 'object' ? data.peers : {},
          hasServerHeartbeat: true,
          serverNowMs: Number.isFinite(parsedServer) ? parsedServer : now,
          syncedAtMs: now,
          startedAtMs: prev.key === activeKey ? prev.startedAtMs : startedAtMs,
          tickMs: now,
        }));
      } catch {
        // Ignore transient network errors; next interval retries
      }
    };

    const channel = supabase.channel(`presence-room-${roomCode}`, {
      config: { presence: { key: currentUserId } },
    });

    const syncPresence = () => {
      if (cancelled) return;
      const pState = channel.presenceState();
      const ids = Object.keys(pState || {});
      const now = Date.now();
      setState((prev) => ({
        key: activeKey,
        presenceIds: ids,
        presenceSynced: true,
        peerLastSeen: prev.key === activeKey ? prev.peerLastSeen : {},
        hasServerHeartbeat: prev.key === activeKey ? prev.hasServerHeartbeat : false,
        serverNowMs: prev.key === activeKey ? prev.serverNowMs : now,
        syncedAtMs: prev.key === activeKey ? prev.syncedAtMs : now,
        startedAtMs: prev.key === activeKey ? prev.startedAtMs : startedAtMs,
        tickMs: now,
      }));
    };

    channel
      .on('presence', { event: 'sync' }, syncPresence)
      .on('presence', { event: 'join' }, syncPresence)
      .on('presence', { event: 'leave' }, syncPresence)
      .subscribe((status) => {
        if (status === 'SUBSCRIBED' && !cancelled) {
          channel.track({ user_id: currentUserId, online_at: new Date().toISOString() }).catch(() => {
            // Presence track best-effort
          });
          sendHeartbeat();
        }
      });

    sendHeartbeat();
    const hbId = setInterval(sendHeartbeat, HEARTBEAT_INTERVAL_MS);
    const tickId = setInterval(() => {
      if (!cancelled) {
        setState((prev) => (prev.key === activeKey ? { ...prev, tickMs: Date.now() } : prev));
      }
    }, 1000);

    const onWake = () => {
      if (document.visibilityState === 'visible') {
        sendHeartbeat();
      }
    };
    window.addEventListener('focus', sendHeartbeat);
    window.addEventListener('online', sendHeartbeat);
    document.addEventListener('visibilitychange', onWake);

    return () => {
      cancelled = true;
      clearInterval(hbId);
      clearInterval(tickId);
      window.removeEventListener('focus', sendHeartbeat);
      window.removeEventListener('online', sendHeartbeat);
      document.removeEventListener('visibilitychange', onWake);
      supabase.removeChannel(channel);
    };
  }, [activeKey, roomCode, currentUserId]);

  const opponents = useMemo(
    () => (Array.isArray(players) ? players.filter((p) => p?.id && !p.isBot && p.id !== currentUserId) : []),
    [players, currentUserId]
  );

  return useMemo(() => {
    if (!activeKey || state.key !== activeKey) {
      return {
        disconnectedOpponents: [],
        canClaimDisconnect: false,
        claimRemainingSec: DISCONNECT_GRACE_SEC,
      };
    }
    return computePresenceStatus({
      opponents,
      presenceIds: new Set(state.presenceIds),
      presenceSynced: state.presenceSynced,
      peerLastSeen: state.peerLastSeen,
      hasServerHeartbeat: state.hasServerHeartbeat,
      serverNowMs: state.serverNowMs,
      elapsedSinceSyncMs: Math.max(0, state.tickMs - state.syncedAtMs),
      joinedElapsedMs: Math.max(0, state.tickMs - state.startedAtMs),
    });
  }, [activeKey, state, opponents]);
}