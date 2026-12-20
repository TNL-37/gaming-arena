export const PLAYER_SLOTS = [
  { id: 0, defaultName: 'RED', color: '#f43f5e', startIdx: 0 },
  { id: 1, defaultName: 'GREEN', color: '#22c55e', startIdx: 13 },
  { id: 2, defaultName: 'YELLOW', color: '#facc15', startIdx: 26 },
  { id: 3, defaultName: 'BLUE', color: '#3b82f6', startIdx: 39 },
];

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

export const SAFE_GLOBAL_INDICES = new Set([0, 8, 13, 21, 26, 34, 39, 47]);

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

export function getMovableTokens(tokens, dice) {
  const movable = [];
  tokens.forEach((step, idx) => {
    if (step === -1 && dice === 6) movable.push(idx);
    else if (step >= 0 && step + dice <= 56) movable.push(idx);
  });
  return movable;
}

export function applyTokenMove(players, turnIdx, tokenIdx, rolledValue) {
  const current = players[turnIdx];
  const step = current.tokens[tokenIdx];
  const newStep = step === -1 ? 0 : step + rolledValue;
  let captured = false;
  const capturedNames = [];

  const nextPlayers = players.map((p, pIdx) => {
    if (pIdx === turnIdx) {
      const updatedTokens = [...p.tokens];
      updatedTokens[tokenIdx] = newStep;
      return { ...p, tokens: updatedTokens };
    }
    return { ...p, tokens: [...p.tokens] };
  });

  if (newStep >= 0 && newStep <= 50) {
    const myGlobal = (PLAYER_SLOTS[current.slotId].startIdx + newStep) % 52;
    if (!SAFE_GLOBAL_INDICES.has(myGlobal)) {
      nextPlayers.forEach((opp, oIdx) => {
        if (oIdx === turnIdx) return;
        opp.tokens = opp.tokens.map((oppStep) => {
          if (oppStep >= 0 && oppStep <= 50) {
            const oppGlobal = (PLAYER_SLOTS[opp.slotId].startIdx + oppStep) % 52;
            if (oppGlobal === myGlobal) {
              captured = true;
              capturedNames.push(opp.name);
              return -1;
            }
          }
          return oppStep;
        });
      });
    }
  }

  const reachedHome = newStep === 56;
  const won = nextPlayers[turnIdx].tokens.every((t) => t === 56);
  const extraTurn = rolledValue === 6 || captured || reachedHome;

  return { nextPlayers, captured, capturedNames, reachedHome, won, extraTurn };
}

export function chooseBestBotToken(players, turnIdx, movable, dice) {
  const current = players[turnIdx];
  const myStart = PLAYER_SLOTS[current.slotId].startIdx;

  const oppGlobals = [];
  players.forEach((opp, oIdx) => {
    if (oIdx === turnIdx) return;
    const oppStart = PLAYER_SLOTS[opp.slotId].startIdx;
    opp.tokens.forEach((step) => {
      if (step >= 0 && step <= 50) {
        oppGlobals.push((oppStart + step) % 52);
      }
    });
  });

  let bestIdx = movable[0];
  let bestScore = -Infinity;

  for (const idx of movable) {
    const st = current.tokens[idx];
    const newStep = st === -1 ? 0 : st + dice;
    let score = newStep * 0.5;

    if (newStep === 56) score += 150;
    if (st === -1) score += 55;
    if (st <= 50 && newStep >= 51) score += 90;

    if (st >= 0 && st <= 50) {
      const curGlobal = (myStart + st) % 52;
      if (SAFE_GLOBAL_INDICES.has(curGlobal)) {
        score -= 25;
      } else {
        const inDanger = oppGlobals.some((og) => {
          const dist = (curGlobal - og + 52) % 52;
          return dist >= 1 && dist <= 6;
        });
        if (inDanger) score += 45;
      }
    }

    if (newStep >= 0 && newStep <= 50) {
      const newGlobal = (myStart + newStep) % 52;
      if (SAFE_GLOBAL_INDICES.has(newGlobal)) {
        score += 60;
      } else if (oppGlobals.includes(newGlobal)) {
        score += 130;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestIdx = idx;
    }
  }

  return bestIdx;
}

export function getLudoRankings(players) {
  return [...players]
    .sort((a, b) => {
      const aHome = a.tokens.filter((t) => t === 56).length;
      const bHome = b.tokens.filter((t) => t === 56).length;
      if (bHome !== aHome) return bHome - aHome;
      const aProg = a.tokens.reduce((s, t) => s + Math.max(0, t), 0);
      const bProg = b.tokens.reduce((s, t) => s + Math.max(0, t), 0);
      return bProg - aProg;
    })
    .map((p) => ({
      name: p.name,
      color: p.color,
      isBot: p.isBot,
      detail: `${p.tokens.filter((t) => t === 56).length}/4 HOME`,
    }));
}