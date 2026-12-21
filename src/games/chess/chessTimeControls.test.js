import { describe, it, expect } from 'vitest';
import {
  DEFAULT_TIME_CONTROL,
  CHESS_TIME_CONTROLS,
  TIME_CONTROLS_BY_CATEGORY,
  isValidTimeControl,
  getTimeControlConfig,
  getCategoryForTimeControl,
  getKFactor,
  computeEloUpdate,
  getLiveClocks,
  formatClockMs,
} from './chessTimeControls';

describe('chessTimeControls', () => {
  it('defines all 7 ranked Bullet, Blitz, and Rapid time controls', () => {
    expect(TIME_CONTROLS_BY_CATEGORY.bullet).toEqual(['1|0', '2|1']);
    expect(TIME_CONTROLS_BY_CATEGORY.blitz).toEqual(['3|0', '3|2', '5|0']);
    expect(TIME_CONTROLS_BY_CATEGORY.rapid).toEqual(['10|0', '15|10']);
    expect(Object.keys(CHESS_TIME_CONTROLS)).toHaveLength(7);
    expect(isValidTimeControl('3|2')).toBe(true);
    expect(isValidTimeControl('99|0')).toBe(false);
    expect(getTimeControlConfig('invalid').id).toBe(DEFAULT_TIME_CONTROL);
    expect(getCategoryForTimeControl('2|1')).toBe('bullet');
    expect(getCategoryForTimeControl('5|0')).toBe('blitz');
    expect(getCategoryForTimeControl('15|10')).toBe('rapid');
  });

  it('computes Elo updates with provisional K-factor and floor at 100', () => {
    expect(getKFactor(1200, 0)).toBe(40);
    expect(getKFactor(1600, 30)).toBe(24);
    expect(getKFactor(2450, 50)).toBe(16);

    const evenWin = computeEloUpdate(1200, 1200, 1, 0, 0);
    expect(evenWin.ratingA).toBe(1220);
    expect(evenWin.ratingB).toBe(1180);
    expect(evenWin.deltaA).toBe(20);
    expect(evenWin.deltaB).toBe(-20);

    const evenDraw = computeEloUpdate(1200, 1200, 0.5, 40, 40);
    expect(evenDraw.deltaA).toBe(0);
    expect(evenDraw.deltaB).toBe(0);

    const floored = computeEloUpdate(105, 105, 0, 0, 0);
    expect(floored.ratingA).toBe(100);
    expect(floored.deltaA).toBe(-5);
  });

  it('computes live remaining clocks and formats tenths below 10s', () => {
    const start = '2026-12-22T00:00:00.000Z';
    const state = {
      turn: 'w',
      turnStartedAt: start,
      clocks: { w: 60_000, b: 60_000 },
    };
    const active = getLiveClocks(state, 'playing', Date.parse(start) + 12_500);
    expect(active.w).toBe(47_500);
    expect(active.b).toBe(60_000);

    const frozen = getLiveClocks(state, 'finished', Date.parse(start) + 30_000);
    expect(frozen.w).toBe(60_000);

    expect(formatClockMs(600_000)).toBe('10:00');
    expect(formatClockMs(59_500)).toBe('1:00');
    expect(formatClockMs(10_000)).toBe('0:10');
    expect(formatClockMs(9_950)).toBe('0:09.9');
    expect(formatClockMs(0)).toBe('0:00.0');
  });
});