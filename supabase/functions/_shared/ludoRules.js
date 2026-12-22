export const PLAYER_SLOTS = [
  { id: 0, defaultName: 'RED', color: '#f43f5e', startIdx: 0 },
  { id: 1, defaultName: 'GREEN', color: '#22c55e', startIdx: 13 },
  { id: 2, defaultName: 'YELLOW', color: '#facc15', startIdx: 26 },
  { id: 3, defaultName: 'BLUE', color: '#3b82f6', startIdx: 39 },
];

export const SAFE_GLOBAL_INDICES = new Set([0, 8, 13, 21, 26, 34, 39, 47]);

export function getMovableTokens(tokens, dice) {
  const movable = [];
  (tokens || []).forEach((step, idx) => {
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
    return { ...p, tokens: [...(p.tokens || [])] };
  });

  if (newStep >= 0 && newStep <= 50) {
    const curStart = PLAYER_SLOTS[Number(current.slotId) || 0].startIdx;
    const myGlobal = (curStart + newStep) % 52;
    if (!SAFE_GLOBAL_INDICES.has(myGlobal)) {
      nextPlayers.forEach((opp, oIdx) => {
        if (oIdx === turnIdx) return;
        const oppStart = PLAYER_SLOTS[Number(opp.slotId) || 0].startIdx;
        opp.tokens = (opp.tokens || []).map((oppStep) => {
          if (oppStep >= 0 && oppStep <= 50) {
            const oppGlobal = (oppStart + oppStep) % 52;
            if (oppGlobal === myGlobal) {
              captured = true;
              capturedNames.push(opp.name || opp.username || 'player');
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
  const myStart = PLAYER_SLOTS[Number(current.slotId) || 0].startIdx;
  const curTokens = current.tokens || [];

  const oppGlobals = [];
  players.forEach((opp, oIdx) => {
    if (oIdx === turnIdx) return;
    const oppStart = PLAYER_SLOTS[Number(opp.slotId) || 0].startIdx;
    (opp.tokens || []).forEach((step) => {
      if (step >= 0 && step <= 50) {
        oppGlobals.push((oppStart + step) % 52);
      }
    });
  });

  let bestIdx = movable[0];
  let bestScore = -Infinity;

  for (const idx of movable) {
    const st = curTokens[idx];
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