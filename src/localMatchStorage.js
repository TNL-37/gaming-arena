const PREFIX = 'gaming_arena_local_match_v1';
const MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours

let guestStorageDisabled = false;

export function setGuestStorageMode(enabled) {
  guestStorageDisabled = Boolean(enabled);
}

export function isGuestStorageMode() {
  return guestStorageDisabled;
}

function getKey(gameId, userId) {
  return `${PREFIX}:${userId || 'guest'}:${gameId}`;
}

export function saveLocalMatch(gameId, userId, payload) {
  if (guestStorageDisabled) return;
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
  if (guestStorageDisabled) return null;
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
  if (guestStorageDisabled) return;
  try {
    localStorage.removeItem(getKey(gameId, userId));
  } catch {
    // Ignore
  }
}
