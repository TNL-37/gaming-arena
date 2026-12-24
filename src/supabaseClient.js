import { createClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabasePublishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

export const isSupabaseConfigured = Boolean(supabaseUrl && supabasePublishableKey);

let useMemoryAuthStorage = false;
const memoryAuthStorage = new Map();

function isAnonymousSessionPayload(raw) {
  try {
    const parsed = JSON.parse(raw);
    return parsed?.user?.is_anonymous === true;
  } catch {
    return false;
  }
}

export function setGuestAuthStorage(enabled) {
  useMemoryAuthStorage = Boolean(enabled);
}

export function clearGuestAuthStorage() {
  memoryAuthStorage.clear();
}

const hybridAuthStorage = {
  getItem(key) {
    if (memoryAuthStorage.has(key)) return memoryAuthStorage.get(key);
    if (useMemoryAuthStorage) return null;
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem(key, value) {
    if (useMemoryAuthStorage || isAnonymousSessionPayload(value)) {
      memoryAuthStorage.set(key, value);
      return;
    }
    try {
      window.localStorage.setItem(key, value);
    } catch {
      memoryAuthStorage.set(key, value);
    }
  },
  removeItem(key) {
    memoryAuthStorage.delete(key);
    if (useMemoryAuthStorage) return;
    try {
      window.localStorage.removeItem(key);
    } catch {
      // Ignore storage errors
    }
  },
};

export const supabase = isSupabaseConfigured
  ? createClient(supabaseUrl, supabasePublishableKey, {
      auth: {
        storage: hybridAuthStorage,
        persistSession: true,
        autoRefreshToken: true,
      },
    })
  : null;
