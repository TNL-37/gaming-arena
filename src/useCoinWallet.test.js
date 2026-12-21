// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useCoinWallet } from './useCoinWallet';
import {
  WALLET_STORAGE_KEY,
  MAX_COINS,
  REFILL_AMOUNT,
  REFILL_INTERVAL_MS,
} from './walletEngine';

describe('useCoinWallet', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('initializes with default full wallet and persists it to localStorage', () => {
    const { result } = renderHook(() => useCoinWallet());

    expect(result.current.coins).toBe(MAX_COINS);
    expect(result.current.maxCoins).toBe(MAX_COINS);
    expect(result.current.streak).toBe(0);
    expect(result.current.bestStreak).toBe(0);
    expect(result.current.nextRefillText).toBe('FULL');

    const stored = JSON.parse(localStorage.getItem(WALLET_STORAGE_KEY));
    expect(stored.coins).toBe(MAX_COINS);
  });

  it('hydrates an existing wallet and applies missed refill ticks on mount', () => {
    const now = Date.now();
    localStorage.setItem(
      WALLET_STORAGE_KEY,
      JSON.stringify({
        coins: 800,
        lastRefillAt: now - (2 * REFILL_INTERVAL_MS + 5000),
        streak: 3,
        bestStreak: 4,
      })
    );

    const { result } = renderHook(() => useCoinWallet());

    expect(result.current.coins).toBe(800 + 2 * REFILL_AMOUNT);
    expect(result.current.streak).toBe(3);
    expect(result.current.bestStreak).toBe(4);
    expect(result.current.nextRefillText).toContain(`+${REFILL_AMOUNT} IN`);
  });

  it('spends coins when affordable and rejects when balance is insufficient', () => {
    const { result } = renderHook(() => useCoinWallet());

    let ok;
    act(() => {
      ok = result.current.spendCoins(200);
    });
    expect(ok).toBe(true);
    expect(result.current.coins).toBe(800);
    expect(result.current.nextRefillText).toBe(`+${REFILL_AMOUNT} IN 10:00`);

    let fail;
    act(() => {
      fail = result.current.spendCoins(950);
    });
    expect(fail).toBe(false);
    expect(result.current.coins).toBe(800);
  });

  it('records wins with streak multiplier and resets streak on loss while keeping bestStreak', () => {
    const { result } = renderHook(() => useCoinWallet());

    act(() => {
      result.current.spendCoins(200);
    });

    let win1;
    act(() => {
      win1 = result.current.recordWin(200);
    });
    expect(win1.payout).toBe(200);
    expect(win1.multiplier).toBe(1.0);
    expect(result.current.coins).toBe(1000);
    expect(result.current.streak).toBe(1);
    expect(result.current.bestStreak).toBe(1);

    let win2;
    act(() => {
      win2 = result.current.recordWin(200);
    });
    expect(win2.payout).toBe(250);
    expect(win2.multiplier).toBe(1.25);
    expect(result.current.coins).toBe(1250);
    expect(result.current.streak).toBe(2);
    expect(result.current.bestStreak).toBe(2);

    act(() => {
      result.current.recordLoss();
    });
    expect(result.current.streak).toBe(0);
    expect(result.current.bestStreak).toBe(2);
    expect(result.current.coins).toBe(1250);
  });

  it('auto-refills coins on the interval timer and skips writes when unchanged', () => {
    const { result } = renderHook(() => useCoinWallet());

    act(() => {
      result.current.spendCoins(100);
    });
    expect(result.current.coins).toBe(900);

    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
    setItemSpy.mockClear();

    // 1 second elapsed: timer ticks, countdown updates, coins unchanged (no write)
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(result.current.coins).toBe(900);
    expect(setItemSpy).not.toHaveBeenCalled();

    // Jump forward one full refill interval and trigger one tick
    act(() => {
      vi.setSystemTime(Date.now() + REFILL_INTERVAL_MS);
      vi.advanceTimersByTime(1000);
    });
    expect(result.current.coins).toBe(950);
    expect(setItemSpy).toHaveBeenCalled();

    // Jump forward another refill interval to reach FULL
    act(() => {
      vi.setSystemTime(Date.now() + REFILL_INTERVAL_MS);
      vi.advanceTimersByTime(1000);
    });
    expect(result.current.coins).toBe(1000);
    expect(result.current.nextRefillText).toBe('FULL');
  });

  it('falls back safely when localStorage throws errors', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota exceeded');
    });

    const { result } = renderHook(() => useCoinWallet());
    expect(result.current.coins).toBe(MAX_COINS);

    act(() => {
      expect(result.current.spendCoins(50)).toBe(true);
    });
    // Reloads default wallet on each read because storage throws
    expect(result.current.coins).toBe(MAX_COINS - 50);
  });
});