import { useState, useEffect, useCallback } from 'react';
import {
  WALLET_STORAGE_KEY,
  MAX_COINS,
  createDefaultWallet,
  syncWallet,
  spendFromWallet,
  formatNextRefillText,
} from './walletEngine';

function loadWallet() {
  try {
    const raw = localStorage.getItem(WALLET_STORAGE_KEY);
    if (!raw) return createDefaultWallet();
    return JSON.parse(raw);
  } catch {
    return createDefaultWallet();
  }
}

function saveWallet(wallet) {
  try {
    localStorage.setItem(WALLET_STORAGE_KEY, JSON.stringify(wallet));
  } catch {
    // Ignore storage quota errors in private mode
  }
}

export function useCoinWallet() {
  const [wallet, setWallet] = useState(() => {
    const synced = syncWallet(loadWallet());
    saveWallet(synced);
    return synced;
  });
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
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
  }, []);

  const spendCoins = useCallback((amount) => {
    const current = Date.now();
    const { ok, wallet: nextWallet } = spendFromWallet(loadWallet(), amount, current);
    saveWallet(nextWallet);
    setWallet(nextWallet);
    setNow(current);
    return ok;
  }, []);

  return {
    coins: wallet.coins,
    maxCoins: MAX_COINS,
    nextRefillText: formatNextRefillText(wallet, now),
    spendCoins,
  };
}