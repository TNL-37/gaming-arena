import {
  PLAYER_SLOTS,
  SAFE_GLOBAL_INDICES,
  getMovableTokens,
  shouldAutoSelectToken,
  applyTokenMove,
  chooseBestBotToken,
} from '../../../supabase/functions/_shared/ludoRules.js';

export {
  PLAYER_SLOTS,
  SAFE_GLOBAL_INDICES,
  getMovableTokens,
  shouldAutoSelectToken,
  applyTokenMove,
  chooseBestBotToken,
};

export const OUTER_TRACK = [
  [6, 1], [6, 2], [6, 3], [6, 4], [6, 5],
  [5, 6], [4, 6], [3, 6], [2, 6], [1, 6], [0, 6],
  [0, 7], [0, 8],
  [1, 8], [2, 8], [3, 8], [4, 8], [5, 8],
  [6, 9], [6, 10], [6, 11], [6, 12], [6, 13], [6, 14],
  [7, 14], [8, 14],
  [8, 13], [8, 12], [8, 11], [8, 10], [8, 9],
  [9, 8], [10, 8], [11, 8], [12, 8], [13, 8], [14, 8],
  [14, 7], [14, 6],
  [13, 6], [12, 6], [11, 6], [10, 6], [9, 6],
  [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0],
  [7, 0], [6, 0],
];

export const HOME_PATHS = {
  0: [[7, 1], [7, 2], [7, 3], [7, 4], [7, 5]],
  1: [[1, 7], [2, 7], [3, 7], [4, 7], [5, 7]],
  2: [[7, 13], [7, 12], [7, 11], [7, 10], [7, 9]],
  3: [[13, 7], [12, 7], [11, 7], [10, 7], [9, 7]],
};

export const YARD_SPOTS = {
  0: [[2, 2], [2, 3], [3, 2], [3, 3]],
  1: [[2, 11], [2, 12], [3, 11], [3, 12]],
  2: [[11, 11], [11, 12], [12, 11], [12, 12]],
  3: [[11, 2], [11, 3], [12, 2], [12, 3]],
};

export const SAFE_COORD_KEYS = new Set(
  Array.from(SAFE_GLOBAL_INDICES).map((idx) => {
    const [r, c] = OUTER_TRACK[idx];
    return `${r}-${c}`;
  })
);

export const START_COORD_COLORS = Object.fromEntries(
  PLAYER_SLOTS.map((slot) => {
    const [r, c] = OUTER_TRACK[slot.startIdx];
    return [`${r}-${c}`, slot.color];
  })
);

export function getTokenCoord(slotId, step, tokenIdx) {
  if (step === -1) return YARD_SPOTS[slotId][tokenIdx];
  if (step >= 0 && step <= 50) {
    const globalIdx = (PLAYER_SLOTS[slotId].startIdx + step) % 52;
    return OUTER_TRACK[globalIdx];
  }
  if (step >= 51 && step <= 55) {
    return HOME_PATHS[slotId][step - 51];
  }
  return [7, 7];
}

export function getStepSequence(fromStep, rolledValue) {
  if (fromStep === -1) return [0];
  const steps = [];
  for (let s = fromStep + 1; s <= fromStep + rolledValue; s++) {
    steps.push(s);
  }
  return steps;
}


export function getLudoRankings(players) {
  return [...players]
    .sort((a, b) => {
      const aLeft = Boolean(a.leftReason);
      const bLeft = Boolean(b.leftReason);
      if (aLeft !== bLeft) return aLeft ? 1 : -1;
      if (aLeft && bLeft) {
        const aRank = Number.isFinite(Number(a.finalRank)) ? Number(a.finalRank) : 99;
        const bRank = Number.isFinite(Number(b.finalRank)) ? Number(b.finalRank) : 99;
        if (aRank !== bRank) return aRank - bRank;
      }
      const aHome = a.tokens.filter((t) => t === 56).length;
      const bHome = b.tokens.filter((t) => t === 56).length;
      if (bHome !== aHome) return bHome - aHome;
      const aProg = a.tokens.reduce((s, t) => s + Math.max(0, t), 0);
      const bProg = b.tokens.reduce((s, t) => s + Math.max(0, t), 0);
      return bProg - aProg;
    })
    .map((p) => {
      const home = p.tokens.filter((t) => t === 56).length;
      const suffix =
        p.leftReason === 'suspended'
          ? ' \u2022 SUSPENDED'
          : p.leftReason === 'left'
            ? ' \u2022 LEFT'
            : '';
      return {
        name: p.name,
        color: p.color,
        isBot: p.isBot,
        detail: `${home}/4 HOME${suffix}`,
      };
    });
}