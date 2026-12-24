export const PLAYER_SLOTS = [
  { id: 0, defaultName: 'RED', color: '#f43f5e', startIdx: 0 },
  { id: 1, defaultName: 'GREEN', color: '#22c55e', startIdx: 13 },
  { id: 2, defaultName: 'YELLOW', color: '#facc15', startIdx: 26 },
  { id: 3, defaultName: 'BLUE', color: '#3b82f6', startIdx: 39 },
];

export const SAFE_GLOBAL_INDICES = new Set([0, 8, 13, 21, 26, 34, 39, 47]);

function getGlobalIndex(slotId, step) {
  if (step < 0 || step > 50) return -1;
  const startIdx = PLAYER_SLOTS[Number(slotId) || 0].startIdx;
  return (startIdx + step) % 52;
}

function countTokensAtGlobal(player, globalIdx) {
  if (globalIdx < 0) return 0;
  return (player.tokens || []).reduce(
    (sum, s) => sum + (getGlobalIndex(player.slotId, s) === globalIdx ? 1 : 0),
    0
  );
}

export function getMovableTokens(tokens, dice) {
  const movable = [];
  (tokens || []).forEach((step, idx) => {
    if (step === -1 && dice === 6) movable.push(idx);
    else if (step >= 0 && step + dice <= 56) movable.push(idx);
  });
  return movable;
}

// Auto-play when only 1 token is legal, or when all legal tokens share the same step (e.g., all in yard on 6).
export function shouldAutoSelectToken(tokens, movable) {
  if (!Array.isArray(movable) || movable.length === 0) return false;
  if (movable.length === 1) return true;
  const list = tokens || [];
  const firstStep = list[movable[0]];
  return movable.every((idx) => list[idx] === firstStep);
}

export function applyTokenMove(players, turnIdx, tokenIdx, rolledValue) {
  const current = players[turnIdx];
  const step = current.tokens[tokenIdx];
  const newStep = step === -1 ? 0 : step + rolledValue;
  let captured = false;
  let capturedCount = 0;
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
    const myGlobal = getGlobalIndex(current.slotId, newStep);
    if (!SAFE_GLOBAL_INDICES.has(myGlobal)) {
      const myGroupCount = countTokensAtGlobal(nextPlayers[turnIdx], myGlobal);

      nextPlayers.forEach((opp, oIdx) => {
        if (oIdx === turnIdx) return;
        const oppCount = countTokensAtGlobal(opp, myGlobal);
        // Same-color group rule: opponent stack is safe until attacker matches or exceeds its size.
        if (oppCount > 0 && myGroupCount >= oppCount) {
          let cutAny = false;
          opp.tokens = (opp.tokens || []).map((oppStep) => {
            if (getGlobalIndex(opp.slotId, oppStep) === myGlobal) {
              cutAny = true;
              capturedCount += 1;
              return -1;
            }
            return oppStep;
          });
          if (cutAny) {
            captured = true;
            const oppName = opp.name || opp.username || 'player';
            if (!capturedNames.includes(oppName)) {
              capturedNames.push(oppName);
            }
          }
        }
      });
    }
  }

  const reachedHome = newStep === 56;
  const won = nextPlayers[turnIdx].tokens.every((t) => t === 56);
  const extraTurn = rolledValue === 6 || captured || reachedHome;

  return { nextPlayers, captured, capturedNames, capturedCount, reachedHome, won, extraTurn };
}

export function chooseBestBotToken(players, turnIdx, movable, dice) {
  const current = players[turnIdx];
  const curTokens = current.tokens || [];

  const oppGlobals = [];
  const oppCountByGlobal = new Map();
  players.forEach((opp, oIdx) => {
    if (oIdx === turnIdx) return;
    (opp.tokens || []).forEach((step) => {
      const g = getGlobalIndex(opp.slotId, step);
      if (g >= 0) {
        oppGlobals.push(g);
        const key = `${oIdx}:${g}`;
        oppCountByGlobal.set(key, (oppCountByGlobal.get(key) || 0) + 1);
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
      const curGlobal = getGlobalIndex(current.slotId, st);
      const curMyCount = countTokensAtGlobal(current, curGlobal);
      if (SAFE_GLOBAL_INDICES.has(curGlobal)) {
        score -= 25;
      } else if (curMyCount >= 2) {
        score -= 15; // Slightly prefer keeping a defensive pair intact
      } else {
        const inDanger = oppGlobals.some((og) => {
          const dist = (curGlobal - og + 52) % 52;
          return dist >= 1 && dist <= 6;
        });
        if (inDanger) score += 45;
      }
    }

    if (newStep >= 0 && newStep <= 50) {
      const newGlobal = getGlobalIndex(current.slotId, newStep);
      const myCountAfter =
        curTokens.reduce(
          (sum, s, i) => sum + (i !== idx && getGlobalIndex(current.slotId, s) === newGlobal ? 1 : 0),
          0
        ) + 1;

      if (SAFE_GLOBAL_INDICES.has(newGlobal)) {
        score += 60;
      } else {
        let canCaptureCount = 0;
        let blockedByLarger = false;
        players.forEach((_, oIdx) => {
          if (oIdx === turnIdx) return;
          const oc = oppCountByGlobal.get(`${oIdx}:${newGlobal}`) || 0;
          if (oc > 0) {
            if (myCountAfter >= oc) canCaptureCount += oc;
            else blockedByLarger = true;
          }
        });
        if (canCaptureCount > 0) {
          score += 130 + (canCaptureCount - 1) * 40;
        } else if (blockedByLarger) {
          score -= 20;
        }
        if (myCountAfter >= 2) {
          score += 35; // Bonus for forming a protected same-color group
        }
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestIdx = idx;
    }
  }

  return bestIdx;
}