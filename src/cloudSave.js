import { createSeededRng } from '../supabase/functions/_shared/seededRng.js';

export function makeTrackedRng(seed, initialCalls = 0, counterRef = null) {
  const safeSkip = Math.max(0, Math.floor(Number(initialCalls) || 0));
  const base = seed ? createSeededRng(seed) : Math.random;
  if (seed && safeSkip > 0) {
    for (let i = 0; i < safeSkip; i++) base();
  }
  if (counterRef) counterRef.current = safeSkip;
  return () => {
    if (counterRef) counterRef.current += 1;
    return base();
  };
}

export function createCloudStateSaver(callSoloServer, getTicketId, options = {}) {
  const debounceMs = Number.isFinite(options.debounceMs) ? options.debounceMs : 250;
  let timer = null;
  let pendingState = null;
  let lastSavedJson = '';

  const sendNow = (state) => {
    const ticketId = getTicketId();
    if (!callSoloServer || !ticketId || !state || typeof state !== 'object') return;
    let json = '';
    try {
      json = JSON.stringify(state);
    } catch {
      return;
    }
    if (!json || json === lastSavedJson) return;
    lastSavedJson = json;
    Promise.resolve(
      callSoloServer({
        action: 'save_client_state',
        ticketId,
        state,
      })
    )
      .then((res) => {
        if (!res?.ok && lastSavedJson === json) lastSavedJson = '';
      })
      .catch(() => {
        if (lastSavedJson === json) lastSavedJson = '';
      });
  };

  return {
    schedule(state) {
      pendingState = state;
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        const s = pendingState;
        pendingState = null;
        sendNow(s);
      }, debounceMs);
    },
    flush(overrideState = null) {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      const s = overrideState || pendingState;
      pendingState = null;
      if (s) sendNow(s);
    },
    reset() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      pendingState = null;
      lastSavedJson = '';
    },
  };
}

export function formatModeBadge(rawMode) {
  const m = String(rawMode || 'default').toLowerCase();
  if (m === 'daily') return 'DAILY';
  if (m === 'simple') return 'SIMPLE';
  if (m === 'default') return 'SOLO';
  if (m === 'local_pvp') return 'LOCAL PVP';
  return m.replace(/_/g, ' ').toUpperCase();
}

export function formatProgressHint(gameId, session) {
  const rs = session?.resumeState && typeof session.resumeState === 'object' ? session.resumeState : null;
  if (!rs) return '';
  if (gameId === 'wordle' && Array.isArray(rs.guesses)) {
    return `${rs.guesses.length}/${Number(rs.maxAttempts) || 6} guesses`;
  }
  if (gameId === 'path-to-doom' && Array.isArray(rs.ladder)) {
    const steps = Math.max(0, rs.ladder.length - 1);
    return `${steps} ${steps === 1 ? 'step' : 'steps'}`;
  }
  if (gameId === 'sudoku' && rs.filled && typeof rs.filled === 'object') {
    const count = Object.keys(rs.filled).length;
    return `${count} cells filled`;
  }
  return '';
}
