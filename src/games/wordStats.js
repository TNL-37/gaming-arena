import { isGuestStorageMode } from '../localMatchStorage';

export function loadWordStats(storageKey) {
  const empty = {
    played: 0,
    won: 0,
    streak: 0,
    bestStreak: 0,
    bestAttempt: null,
    distribution: {},
  };
  if (isGuestStorageMode()) return empty;
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return empty;
    const p = JSON.parse(raw);
    return {
      played: Math.max(0, Number(p?.played) || 0),
      won: Math.max(0, Number(p?.won) || 0),
      streak: Math.max(0, Number(p?.streak) || 0),
      bestStreak: Math.max(0, Number(p?.bestStreak) || 0),
      bestAttempt:
        Number.isFinite(Number(p?.bestAttempt)) && Number(p?.bestAttempt) > 0
          ? Math.floor(Number(p.bestAttempt))
          : null,
      distribution:
        p?.distribution && typeof p.distribution === 'object' && !Array.isArray(p.distribution)
          ? p.distribution
          : {},
    };
  } catch {
    return empty;
  }
}

export function recordWordStats(storageKey, { won, attempts }) {
  const prev = loadWordStats(storageKey);
  const nextPlayed = prev.played + 1;
  const nextWon = won ? prev.won + 1 : prev.won;
  const nextStreak = won ? prev.streak + 1 : 0;
  const nextBestStreak = Math.max(prev.bestStreak, nextStreak);
  const safeAttempts =
    Number.isFinite(Number(attempts)) && Number(attempts) > 0
      ? Math.floor(Number(attempts))
      : null;
  const nextBestAttempt =
    won && safeAttempts !== null
      ? prev.bestAttempt === null
        ? safeAttempts
        : Math.min(prev.bestAttempt, safeAttempts)
      : prev.bestAttempt;
  const nextDist = { ...prev.distribution };
  if (won && safeAttempts !== null) {
    const key = String(safeAttempts);
    nextDist[key] = (Number(nextDist[key]) || 0) + 1;
  }
  const updated = {
    played: nextPlayed,
    won: nextWon,
    streak: nextStreak,
    bestStreak: nextBestStreak,
    bestAttempt: nextBestAttempt,
    distribution: nextDist,
  };
  try {
    if (!isGuestStorageMode()) {
      localStorage.setItem(storageKey, JSON.stringify(updated));
    }
  } catch {
    // Ignore storage errors
  }
  return updated;
}
