import { describe, it, expect } from 'vitest';
import { computePresenceStatus, DISCONNECT_GRACE_SEC } from './useRoomPresence';

describe('computePresenceStatus', () => {
  const baseNow = Date.parse('2026-12-22T00:02:00.000Z');
  const opp = [{ id: 'p2', username: 'bob' }];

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