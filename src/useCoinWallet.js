import { useState, useEffect, useCallback } from 'react';
import {
  WALLET_STORAGE_KEY,
  MAX_COINS,
  createDefaultWallet,
  parseAndValidateWallet,
  syncWallet,
  spendFromWallet,
  rewardWinInWallet,
  resetStreakInWallet,
  formatNextRefillText,
} from './walletEngine';

function loadWallet(now = Date.now()) {
  try {
    return parseAndValidateWallet(localStorage.getItem(WALLET_STORAGE_KEY), now);
  } catch {
    return createDefaultWallet(now);
  }
}

function saveWallet(wallet) {
  try {
    localStorage.setItem(WALLET_STORAGE_KEY, JSON.stringify(wallet));
  } catch {
    // Ignore storage quota errors in private mode
  }
}

export function useCoinWallet({ paused = false } = {}) {
  const [wallet, setWallet] = useState(() => {
    const now = Date.now();
    const synced = syncWallet(loadWallet(now), now);
    saveWallet(synced);
    return synced;
  });
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (paused) return undefined;
    const id = setInterval(() => {
      const current = Date.now();
      setNow(current);
      setWallet((prev) => {
        const synced = syncWallet(prev, current);
        if (synced.coins !== prev.coins || synced.lastRefillAt !== prev.lastRefillAt) {
          saveWallet(synced);
          return synced;
        }
        return prev;
      });
    }, 1000);

    return () => clearInterval(id);
  }, [paused]);

  const spendCoins = useCallback((amount) => {
    const current = Date.now();
    const { ok, wallet: nextWallet } = spendFromWallet(loadWallet(current), amount, current);
    saveWallet(nextWallet);
    setWallet(nextWallet);
    setNow(current);
    return ok;
  }, []);

  const recordWin = useCallback((entryCost) => {
    const current = Date.now();
    const result = rewardWinInWallet(loadWallet(current), entryCost, current);
    saveWallet(result.wallet);
    setWallet(result.wallet);
    setNow(current);
    return result;
  }, []);

  const recordLoss = useCallback(() => {
    const current = Date.now();
    const nextWallet = resetStreakInWallet(loadWallet(current), current);
    saveWallet(nextWallet);
    setWallet(nextWallet);
    setNow(current);
  }, []);

  return {
    coins: wallet.coins,
    maxCoins: MAX_COINS,
    streak: wallet.streak,
    bestStreak: wallet.bestStreak,
    nextRefillText: formatNextRefillText(wallet, now),
    spendCoins,
    recordWin,
    recordLoss,
  };
}