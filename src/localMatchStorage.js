const PREFIX = 'gaming_arena_local_match_v1';
const MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours

function getKey(gameId, userId) {
  return `${PREFIX}:${userId || 'guest'}:${gameId}`;
}

export function saveLocalMatch(gameId, userId, payload) {
  try {
    if (!payload) return;
    localStorage.setItem(
      getKey(gameId, userId),
      JSON.stringify({ ...payload, savedAt: Date.now() })
    );
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

export function loadLocalMatch(gameId, userId) {
  try {
    const raw = localStorage.getItem(getKey(gameId, userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    if (Date.now() - Number(parsed.savedAt || 0) > MAX_AGE_MS) {
      localStorage.removeItem(getKey(gameId, userId));
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearLocalMatch(gameId, userId) {
  try {
    localStorage.removeItem(getKey(gameId, userId));
  } catch {
    // Ignore
  }
}