// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  channel: vi.fn(),
  removeChannel: vi.fn(),
}));

vi.mock('./supabaseClient', () => ({
  supabase: {
    rpc: mocks.rpc,
    channel: mocks.channel,
    removeChannel: mocks.removeChannel,
  },
}));

import {
  computePresenceStatus,
  useRoomPresence,
  DISCONNECT_GRACE_SEC,
} from './useRoomPresence';

function createMockChannel() {
  const presenceHandlers = {};
  let subscribeCb = null;
  const ch = {
    on: vi.fn((type, filter, handler) => {
      if (type === 'presence' && filter?.event) {
        presenceHandlers[filter.event] = handler;
      }
      return ch;
    }),
    subscribe: vi.fn((cb) => {
      subscribeCb = cb;
      return ch;
    }),
    presenceState: vi.fn(() => ({})),
    track: vi.fn(() => Promise.resolve('ok')),
    triggerPresence: (event) => presenceHandlers[event]?.(),
    triggerStatus: (status) => subscribeCb?.(status),
  };
  return ch;
}

describe('computePresenceStatus', () => {
  const baseNow = Date.parse('2026-12-22T00:02:00.000Z');
  const opp = [{ id: 'p2', username: 'bob' }];

  it('returns default values when opponents list is empty or invalid', () => {
    expect(computePresenceStatus({ opponents: [] })).toEqual({
      disconnectedOpponents: [],
      canClaimDisconnect: false,
      claimRemainingSec: DISCONNECT_GRACE_SEC,
    });
    expect(computePresenceStatus({ opponents: null })).toEqual({
      disconnectedOpponents: [],
      canClaimDisconnect: false,
      claimRemainingSec: DISCONNECT_GRACE_SEC,
    });
    expect(
      computePresenceStatus({
        opponents: [{ username: 'ghost' }],
        hasServerHeartbeat: true,
        serverNowMs: baseNow,
      })
    ).toEqual({
      disconnectedOpponents: [],
      canClaimDisconnect: false,
      claimRemainingSec: DISCONNECT_GRACE_SEC,
    });
  });

  it('reports healthy opponent when present and recently seen', () => {
    const res = computePresenceStatus({
      opponents: opp,
      presenceIds: new Set(['p2']),
      presenceSynced: true,
      peerLastSeen: { p2: '2026-12-22T00:01:50.000Z' },
      hasServerHeartbeat: true,
      serverNowMs: baseNow,
      elapsedSinceSyncMs: 0,
      joinedElapsedMs: 20_000,
    });
    expect(res.disconnectedOpponents).toHaveLength(0);
    expect(res.canClaimDisconnect).toBe(false);
    expect(res.claimRemainingSec).toBe(50);
  });

  it('warns on server silence >= 30s even while present, and respects initial realtime grace', () => {
    const tooEarly = computePresenceStatus({
      opponents: [{ id: 'p2', name: 'bobby' }],
      presenceIds: new Set(),
      presenceSynced: true,
      peerLastSeen: { p2: 'not-a-date' },
      hasServerHeartbeat: false,
      serverNowMs: baseNow,
      elapsedSinceSyncMs: 0,
      joinedElapsedMs: 1_000,
    });
    expect(tooEarly.disconnectedOpponents).toHaveLength(0);
    expect(tooEarly.canClaimDisconnect).toBe(false);
    expect(tooEarly.claimRemainingSec).toBe(DISCONNECT_GRACE_SEC);

    const silentOnServer = computePresenceStatus({
      opponents: [{ id: 'p2' }],
      presenceIds: new Set(['p2']),
      presenceSynced: true,
      peerLastSeen: { p2: '2026-12-22T00:01:25.000Z' },
      hasServerHeartbeat: true,
      serverNowMs: baseNow,
      elapsedSinceSyncMs: 0,
      joinedElapsedMs: 2_000,
    });
    expect(silentOnServer.disconnectedOpponents).toEqual([
      { id: 'p2', username: 'opponent', serverSilentSec: 35, remainingSec: 25 },
    ]);
    expect(silentOnServer.canClaimDisconnect).toBe(false);
  });

  it('warns immediately when absent from realtime presence and unlocks claim at 60s server time', () => {
    const warn = computePresenceStatus({
      opponents: opp,
      presenceIds: new Set(),
      presenceSynced: true,
      peerLastSeen: { p2: '2026-12-22T00:01:40.000Z' },
      hasServerHeartbeat: true,
      serverNowMs: baseNow,
      elapsedSinceSyncMs: 0,
      joinedElapsedMs: 10_000,
    });
    expect(warn.disconnectedOpponents).toHaveLength(1);
    expect(warn.canClaimDisconnect).toBe(false);
    expect(warn.claimRemainingSec).toBe(40);

    const ready = computePresenceStatus({
      opponents: opp,
      presenceIds: new Set(),
      presenceSynced: true,
      peerLastSeen: { p2: '2026-12-22T00:01:00.000Z' },
      hasServerHeartbeat: true,
      serverNowMs: baseNow,
      elapsedSinceSyncMs: 1_000,
      joinedElapsedMs: 70_000,
    });
    expect(ready.canClaimDisconnect).toBe(true);
    expect(ready.claimRemainingSec).toBe(0);
  });

  it('requires ALL opponents offline >= 60s in 3P/4P matches', () => {
    const twoOpps = [
      { id: 'p2', username: 'bob' },
      { id: 'p3', username: 'cara' },
    ];
    const partial = computePresenceStatus({
      opponents: twoOpps,
      presenceIds: new Set(['p3']),
      presenceSynced: true,
      peerLastSeen: {
        p2: '2026-12-22T00:00:40.000Z',
        p3: '2026-12-22T00:01:55.000Z',
      },
      hasServerHeartbeat: true,
      serverNowMs: baseNow,
      elapsedSinceSyncMs: 0,
      joinedElapsedMs: 90_000,
    });
    expect(partial.disconnectedOpponents.map((d) => d.username)).toEqual(['bob']);
    expect(partial.canClaimDisconnect).toBe(false);
    expect(partial.claimRemainingSec).toBe(DISCONNECT_GRACE_SEC - 5);

    const allGone = computePresenceStatus({
      opponents: twoOpps,
      presenceIds: new Set(),
      presenceSynced: true,
      peerLastSeen: {
        p2: '2026-12-22T00:00:40.000Z',
        p3: '2026-12-22T00:00:55.000Z',
      },
      hasServerHeartbeat: true,
      serverNowMs: baseNow,
      elapsedSinceSyncMs: 0,
      joinedElapsedMs: 90_000,
    });
    expect(allGone.canClaimDisconnect).toBe(true);
    expect(allGone.claimRemainingSec).toBe(0);
  });
});

describe('useRoomPresence', () => {
  let mockCh;
  let visState;
  const origVis = Object.getOwnPropertyDescriptor(document, 'visibilityState');

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-22T00:02:00.000Z'));
    visState = 'visible';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => visState,
    });
    mockCh = createMockChannel();
    mocks.rpc.mockReset();
    mocks.channel.mockReset().mockReturnValue(mockCh);
    mocks.removeChannel.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    if (origVis) {
      Object.defineProperty(document, 'visibilityState', origVis);
    } else {
      delete document.visibilityState;
    }
  });

  it('stays inactive when disabled or missing required params', () => {
    const { result } = renderHook(() =>
      useRoomPresence({
        roomCode: 'ABC123',
        players: [{ id: 'p2', username: 'bob' }],
        currentUserId: 'p1',
        enabled: false,
      })
    );
    expect(result.current).toEqual({
      disconnectedOpponents: [],
      canClaimDisconnect: false,
      claimRemainingSec: DISCONNECT_GRACE_SEC,
    });
    expect(mocks.channel).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('tracks realtime presence, runs heartbeat + tick timers, handles wake events, and cleans up', async () => {
    mocks.rpc.mockResolvedValue({
      data: {
        ok: true,
        server_now: '2026-12-22T00:02:00.000Z',
        peers: { p1: '2026-12-22T00:02:00.000Z', p2: '2026-12-22T00:01:35.000Z' },
      },
      error: null,
    });

    const players = [
      { id: 'p1', username: 'alice' },
      { id: 'p2', username: 'bob' },
    ];
    const { result, unmount } = renderHook(() =>
      useRoomPresence({
        roomCode: 'ABC123',
        players,
        currentUserId: 'p1',
        enabled: true,
      })
    );

    expect(mocks.channel).toHaveBeenCalledWith('presence-room-ABC123', {
      config: { presence: { key: 'p1' } },
    });
    expect(mocks.rpc).toHaveBeenCalledWith('room_heartbeat', { p_code: 'ABC123' });

    // Sync presence BEFORE first heartbeat finishes resolving to cover initial prev.key branch
    mockCh.presenceState.mockReturnValue({ p1: [{}], p2: [{}] });
    act(() => {
      mockCh.triggerPresence('sync');
    });

    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current.claimRemainingSec).toBe(35);
    expect(result.current.disconnectedOpponents).toHaveLength(0);

    // Trigger SUBSCRIBED (including track rejection catch branch)
    mockCh.track.mockRejectedValueOnce(new Error('track_failed'));
    await act(async () => {
      mockCh.triggerStatus('SUBSCRIBED');
      await Promise.resolve();
    });
    expect(mockCh.track).toHaveBeenCalledWith({
      user_id: 'p1',
      online_at: expect.any(String),
    });

    // Advance 6s via 1s tick interval -> opponent crosses 30s server silence threshold
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_000);
    });
    expect(result.current.disconnectedOpponents).toHaveLength(1);
    expect(result.current.claimRemainingSec).toBe(29);

    // Heartbeat interval fires at 15s
    const callsBeforeInterval = mocks.rpc.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9_000);
    });
    expect(mocks.rpc.mock.calls.length).toBeGreaterThan(callsBeforeInterval);

    // Wake events: focus, online, visibilitychange (hidden skipped, visible sends)
    const callsBeforeWake = mocks.rpc.mock.calls.length;
    visState = 'hidden';
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(mocks.rpc.mock.calls.length).toBe(callsBeforeWake);

    visState = 'visible';
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('online'));
      await Promise.resolve();
    });
    expect(mocks.rpc.mock.calls.length).toBe(callsBeforeWake + 3);

    // Realtime leave removes opponent from presenceState
    mockCh.presenceState.mockReturnValue({ p1: [{}] });
    act(() => {
      mockCh.triggerPresence('leave');
      mockCh.triggerPresence('join');
    });

    unmount();
    expect(mocks.removeChannel).toHaveBeenCalledWith(mockCh);

    const callsAfterUnmount = mocks.rpc.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
      window.dispatchEvent(new Event('focus'));
    });
    expect(mocks.rpc.mock.calls.length).toBe(callsAfterUnmount);
  });

  it('ignores failed heartbeats, invalid server_now, non-object peers, and non-array players', async () => {
    mocks.rpc
      .mockResolvedValueOnce({ data: { ok: false }, error: null })
      .mockRejectedValueOnce(new Error('network_down'))
      .mockResolvedValueOnce({
        data: { ok: true, server_now: 'bad-date', peers: null },
        error: null,
      });

    const { result, unmount } = renderHook(() =>
      useRoomPresence({
        roomCode: 'XYZ789',
        players: null,
        currentUserId: 'p1',
        enabled: true,
      })
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.canClaimDisconnect).toBe(false);

    await act(async () => {
      window.dispatchEvent(new Event('online'));
      await Promise.resolve();
    });
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
    });
    expect(result.current.disconnectedOpponents).toHaveLength(0);

    unmount();
    expect(mocks.removeChannel).toHaveBeenCalledWith(mockCh);
  });
});