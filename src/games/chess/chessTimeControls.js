export const DEFAULT_TIME_CONTROL = '10|0';
export const DEFAULT_ELO = 1200;
export const MIN_ELO = 100;

export const CHESS_CATEGORIES = [
  { id: 'bullet', label: 'BULLET', color: '#f43f5e' },
  { id: 'blitz', label: 'BLITZ', color: '#facc15' },
  { id: 'rapid', label: 'RAPID', color: '#10b981' },
];

export const CHESS_TIME_CONTROLS = {
  '1|0': { id: '1|0', label: '1|0', category: 'bullet', initialMs: 60_000, incrementMs: 0 },
  '2|1': { id: '2|1', label: '2|1', category: 'bullet', initialMs: 120_000, incrementMs: 1_000 },
  '3|0': { id: '3|0', label: '3|0', category: 'blitz', initialMs: 180_000, incrementMs: 0 },
  '3|2': { id: '3|2', label: '3|2', category: 'blitz', initialMs: 180_000, incrementMs: 2_000 },
  '5|0': { id: '5|0', label: '5|0', category: 'blitz', initialMs: 300_000, incrementMs: 0 },
  '10|0': { id: '10|0', label: '10|0', category: 'rapid', initialMs: 600_000, incrementMs: 0 },
  '15|10': { id: '15|10', label: '15|10', category: 'rapid', initialMs: 900_000, incrementMs: 10_000 },
};

export const TIME_CONTROLS_BY_CATEGORY = {
  bullet: ['1|0', '2|1'],
  blitz: ['3|0', '3|2', '5|0'],
  rapid: ['10|0', '15|10'],
};

export function isValidTimeControl(id) {
  return typeof id === 'string' && Object.prototype.hasOwnProperty.call(CHESS_TIME_CONTROLS, id);
}

export function getTimeControlConfig(id) {
  return isValidTimeControl(id) ? CHESS_TIME_CONTROLS[id] : CHESS_TIME_CONTROLS[DEFAULT_TIME_CONTROL];
}

export function getCategoryForTimeControl(id) {
  return getTimeControlConfig(id).category;
}

export function getKFactor(rating, gamesPlayed = 0) {
  if (gamesPlayed < 30) return 40;
  if (rating >= 2400) return 16;
  return 24;
}

export function computeEloUpdate(ratingA, ratingB, scoreA, gamesPlayedA = 0, gamesPlayedB = 0) {
  const safeA = Number.isFinite(ratingA) ? ratingA : DEFAULT_ELO;
  const safeB = Number.isFinite(ratingB) ? ratingB : DEFAULT_ELO;
  const expectedA = 1 / (1 + Math.pow(10, (safeB - safeA) / 400));
  const expectedB = 1 - expectedA;
  const kA = getKFactor(safeA, gamesPlayedA);
  const kB = getKFactor(safeB, gamesPlayedB);
  const nextA = Math.max(MIN_ELO, Math.round(safeA + kA * (scoreA - expectedA)));
  const nextB = Math.max(MIN_ELO, Math.round(safeB + kB * ((1 - scoreA) - expectedB)));

  return {
    ratingA: nextA,
    ratingB: nextB,
    deltaA: nextA - safeA,
    deltaB: nextB - safeB,
  };
}

export function getLiveClocks(state, status, nowMs) {
  const clocks = state?.clocks;
  if (!clocks || typeof clocks.w !== 'number' || typeof clocks.b !== 'number') {
    return null;
  }
  let w = Math.max(0, clocks.w);
  let b = Math.max(0, clocks.b);

  if (status === 'playing' && state?.turnStartedAt) {
    const startedMs = Date.parse(state.turnStartedAt);
    if (Number.isFinite(startedMs)) {
      const elapsed = Math.max(0, nowMs - startedMs);
      if (state.turn === 'w') w = Math.max(0, w - elapsed);
      else if (state.turn === 'b') b = Math.max(0, b - elapsed);
    }
  }

  return { w, b };
}

export function formatClockMs(ms) {
  const safe = Math.max(0, Number.isFinite(ms) ? ms : 0);
  if (safe < 10_000) {
    const totalTenths = Math.floor(safe / 100);
    const secs = Math.floor(totalTenths / 10);
    const tenths = totalTenths % 10;
    return `0:0${secs}.${tenths}`;
  }
  const totalSec = Math.ceil(safe / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}