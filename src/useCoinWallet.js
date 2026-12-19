import { useState, useEffect, useCallback } from 'react';

export const MAX_COINS = 1000;
export const REFILL_AMOUNT = 50;
export const REFILL_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes
const STORAGE_KEY = 'gaming_arena_wallet_v1';

function loadWallet() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { coins: MAX_COINS, lastRefillAt: Date.now() };
    }
    const parsed = JSON.parse(raw);
    const coins = typeof parsed.coins === 'number' ? parsed.coins : MAX_COINS;
    const lastRefillAt =
      typeof parsed.lastRefillAt === 'number' ? parsed.lastRefillAt : Date.now();
    return { coins: Math.min(MAX_COINS, Math.max(0, coins)), lastRefillAt };
  } catch {
    return { coins: MAX_COINS, lastRefillAt: Date.now() };
  }
}

function syncWallet(wallet, now = Date.now()) {
  if (wallet.coins >= MAX_COINS) {
    return { coins: MAX_COINS, lastRefillAt: now };
  }

  const elapsed = now - wallet.lastRefillAt;
  if (elapsed < REFILL_INTERVAL_MS) {
    return wallet;
  }

  const ticks = Math.floor(elapsed / REFILL_INTERVAL_MS);
  const newCoins = Math.min(MAX_COINS, wallet.coins + ticks * REFILL_AMOUNT);
  const newLastRefillAt =
    newCoins >= MAX_COINS
      ? now
      : wallet.lastRefillAt + ticks * REFILL_INTERVAL_MS;

  return { coins: newCoins, lastRefillAt: newLastRefillAt };
}

export function useCoinWallet() {
  const [wallet, setWallet] = useState(() => syncWallet(loadWallet()));
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(wallet));
  }, [wallet]);

  useEffect(() => {
    const timer = setInterval(() => {
      const current = Date.now();
      setNow(current);
      setWallet((prev) => {
        const updated = syncWallet(prev, current);
        if (
          updated.coins === prev.coins &&
          updated.lastRefillAt === prev.lastRefillAt
        ) {
          return prev;
        }
        return updated;
      });
    }, 1000);

    return () => clearInterval(timer);
  }, []);

  const spendCoins = useCallback(
    (amount) => {
      const synced = syncWallet(wallet, Date.now());
      if (synced.coins < amount) {
        return false;
      }
      const wasFull = synced.coins >= MAX_COINS;
      setWallet({
        coins: synced.coins - amount,
        lastRefillAt: wasFull ? Date.now() : synced.lastRefillAt,
      });
      return true;
    },
    [wallet]
  );

  const msUntilNextRefill =
    wallet.coins >= MAX_COINS
      ? 0
      : Math.max(0, REFILL_INTERVAL_MS - (now - wallet.lastRefillAt));

  const minutes = Math.floor(msUntilNextRefill / 60000);
  const seconds = Math.floor((msUntilNextRefill % 60000) / 1000);
  const nextRefillText =
    wallet.coins >= MAX_COINS
      ? 'FULL'
      : `+${REFILL_AMOUNT} IN ${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;

  return {
    coins: wallet.coins,
    maxCoins: MAX_COINS,
    nextRefillText,
    spendCoins,
  };
}