import { describe, it, expect } from 'vitest';
import {
  getUtcDateKey,
  getPrevUtcDateKey,
  getMsUntilNextUtcMidnight,
  formatUtcCountdown,
} from './dailyTime';

describe('dailyTime UTC helpers', () => {
  it('formats UTC date keys independently of local timezone', () => {
    expect(getUtcDateKey(Date.parse('2026-12-31T23:59:59Z'))).toBe('2026-12-31');
    expect(getUtcDateKey(Date.parse('2027-01-01T00:00:00Z'))).toBe('2027-01-01');
  });

  it('computes previous UTC date across month/year boundaries', () => {
    expect(getPrevUtcDateKey('2027-01-01')).toBe('2026-12-31');
    expect(getPrevUtcDateKey('2026-03-01')).toBe('2026-02-28');
  });

  it('calculates ms and HH:MM:SS countdown to next UTC midnight', () => {
    const now = Date.parse('2026-12-31T22:30:15Z');
    const msLeft = getMsUntilNextUtcMidnight(now);
    expect(msLeft).toBe((1 * 3600 + 29 * 60 + 45) * 1000);
    expect(formatUtcCountdown(msLeft)).toBe('01:29:45');
  });
});
