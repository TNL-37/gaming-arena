export const WALLET_STORAGE_KEY = 'gaming_arena_wallet_v1';
export const MAX_COINS = 1000;
export const REFILL_AMOUNT = 50;
export const REFILL_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes

export function createDefaultWallet(now = Date.now()) {
  return {
    coins: MAX_COINS,
    lastRefillAt: now,
  };
}

export function parseAndValidateWallet(raw, now = Date.now()) {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return createDefaultWallet(now);
  }
  try {
    const parsed = JSON.parse(raw);
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed) ||
      typeof parsed.coins !== 'number' ||
      !Number.isFinite(parsed.coins) ||
      typeof parsed.lastRefillAt !== 'number' ||
      !Number.isFinite(parsed.lastRefillAt)
    ) {
      return createDefaultWallet(now);
    }
    return {
      coins: Math.max(0, Math.min(MAX_COINS, Math.floor(parsed.coins))),
      lastRefillAt: Math.min(now, parsed.lastRefillAt),
    };
  } catch {
    return createDefaultWallet(now);
  }
}

export function syncWallet(wallet, now = Date.now()) {
  const safeCoins = Math.max(0, Math.min(MAX_COINS, Number(wallet?.coins) || 0));
  const lastRefillAt = Number(wallet?.lastRefillAt) || now;

  if (safeCoins >= MAX_COINS) {
    return { coins: MAX_COINS, lastRefillAt: now };
  }

  const elapsed = Math.max(0, now - lastRefillAt);
  const ticks = Math.floor(elapsed / REFILL_INTERVAL_MS);

  if (ticks <= 0) {
    return { coins: safeCoins, lastRefillAt };
  }

  const nextCoins = Math.min(MAX_COINS, safeCoins + ticks * REFILL_AMOUNT);
  const nextLastRefillAt =
    nextCoins >= MAX_COINS ? now : lastRefillAt + ticks * REFILL_INTERVAL_MS;

  return {
    coins: nextCoins,
    lastRefillAt: nextLastRefillAt,
  };
}

export function spendFromWallet(wallet, amount, now = Date.now()) {
  const synced = syncWallet(wallet, now);
  if (amount <= 0 || synced.coins < amount) {
    return { ok: false, wallet: synced };
  }

  const wasFull = synced.coins >= MAX_COINS;
  const nextCoins = synced.coins - amount;

  return {
    ok: true,
    wallet: {
      coins: nextCoins,
      lastRefillAt: wasFull ? now : synced.lastRefillAt,
    },
  };
}

export function formatNextRefillText(wallet, now = Date.now()) {
  if (wallet.coins >= MAX_COINS) return 'FULL';
  const elapsed = Math.max(0, now - wallet.lastRefillAt);
  const remainingMs = Math.max(0, REFILL_INTERVAL_MS - (elapsed % REFILL_INTERVAL_MS));
  const totalSeconds = Math.ceil(remainingMs / 1000);
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `+${REFILL_AMOUNT} IN ${mins}:${String(secs).padStart(2, '0')}`;
}