export const WALLET_STORAGE_KEY = 'gaming_arena_wallet_v1';
export const MAX_COINS = 1000;
export const HARD_MAX_COINS = 50000;
export const REFILL_AMOUNT = 50;
export const REFILL_INTERVAL_MS = 10 * 60 * 1000; // 10 minutes

export function createDefaultWallet(now = Date.now()) {
  return {
    coins: MAX_COINS,
    lastRefillAt: now,
    streak: 0,
    bestStreak: 0,
  };
}

export function getStreakMultiplier(streak) {
  if (streak <= 1) return 1.0;
  return Math.min(2.0, 1 + (streak - 1) * 0.25);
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
    const streak =
      typeof parsed.streak === 'number' && Number.isFinite(parsed.streak)
        ? Math.max(0, Math.floor(parsed.streak))
        : 0;
    const bestStreak =
      typeof parsed.bestStreak === 'number' && Number.isFinite(parsed.bestStreak)
        ? Math.max(streak, Math.floor(parsed.bestStreak))
        : streak;

    return {
      coins: Math.max(0, Math.min(HARD_MAX_COINS, Math.floor(parsed.coins))),
      lastRefillAt: Math.min(now, parsed.lastRefillAt),
      streak,
      bestStreak,
    };
  } catch {
    return createDefaultWallet(now);
  }
}

export function syncWallet(wallet, now = Date.now()) {
  const safeCoins = Math.max(
    0,
    Math.min(HARD_MAX_COINS, Math.floor(Number(wallet?.coins) || 0))
  );
  const lastRefillAt = Number(wallet?.lastRefillAt) || now;
  const streak = Math.max(0, Math.floor(Number(wallet?.streak) || 0));
  const bestStreak = Math.max(streak, Math.floor(Number(wallet?.bestStreak) || 0));

  if (safeCoins >= MAX_COINS) {
    return { coins: safeCoins, lastRefillAt: now, streak, bestStreak };
  }

  const elapsed = Math.max(0, now - lastRefillAt);
  const ticks = Math.floor(elapsed / REFILL_INTERVAL_MS);

  if (ticks <= 0) {
    return { coins: safeCoins, lastRefillAt, streak, bestStreak };
  }

  const nextCoins = Math.min(MAX_COINS, safeCoins + ticks * REFILL_AMOUNT);
  const nextLastRefillAt =
    nextCoins >= MAX_COINS ? now : lastRefillAt + ticks * REFILL_INTERVAL_MS;

  return {
    coins: nextCoins,
    lastRefillAt: nextLastRefillAt,
    streak,
    bestStreak,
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
      ...synced,
      coins: nextCoins,
      lastRefillAt: wasFull || nextCoins >= MAX_COINS ? now : synced.lastRefillAt,
    },
  };
}

export function rewardWinInWallet(wallet, entryCost, now = Date.now()) {
  const synced = syncWallet(wallet, now);
  const nextStreak = synced.streak + 1;
  const multiplier = getStreakMultiplier(nextStreak);
  const safeCost = Math.max(0, Math.floor(Number(entryCost) || 0));
  const payout = Math.round(safeCost * multiplier);
  const nextCoins = Math.min(HARD_MAX_COINS, synced.coins + payout);

  return {
    payout,
    multiplier,
    streak: nextStreak,
    wallet: {
      coins: nextCoins,
      lastRefillAt: nextCoins >= MAX_COINS ? now : synced.lastRefillAt,
      streak: nextStreak,
      bestStreak: Math.max(synced.bestStreak, nextStreak),
    },
  };
}

export function resetStreakInWallet(wallet, now = Date.now()) {
  const synced = syncWallet(wallet, now);
  return {
    ...synced,
    streak: 0,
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