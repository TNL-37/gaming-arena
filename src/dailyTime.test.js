import { describe, it, expect } from 'vitest';
import {
  getIstDateKey,
  getPrevIstDateKey,
  getMsUntilNextIstMidnight,
  formatIstCountdown,
} from './dailyTime';

describe('dailyTime IST helpers', () => {
  it('formats IST date keys independently of local timezone', () => {
    // 18:29:59Z = 23:59:59 IST; 18:30:00Z = 00:00:00 IST next day
    expect(getIstDateKey(Date.parse('2026-12-31T18:29:59Z'))).toBe('2026-12-31');
    expect(getIstDateKey(Date.parse('2026-12-31T18:30:00Z'))).toBe('2027-01-01');
  });

  it('computes previous IST date across month/year boundaries', () => {
    expect(getPrevIstDateKey('2027-01-01')).toBe('2026-12-31');
    expect(getPrevIstDateKey('2026-03-01')).toBe('2026-02-28');
  });

  it('calculates ms and HH:MM:SS countdown to next IST midnight', () => {
    // 17:00:15Z = 22:30:15 IST -> 01:29:45 left
    const now = Date.parse('2026-12-31T17:00:15Z');
    const msLeft = getMsUntilNextIstMidnight(now);
    expect(msLeft).toBe((1 * 3600 + 29 * 60 + 45) * 1000);
    expect(formatIstCountdown(msLeft)).toBe('01:29:45');
  });
});
