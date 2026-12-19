export const DEFAULT_PLAYERS = [
  { name: 'PLAYER 1', color: '#ec4899', isBot: false },
  { name: 'PLAYER 2', color: '#22d3ee', isBot: true },
  { name: 'PLAYER 3', color: '#facc15', isBot: true },
  { name: 'PLAYER 4', color: '#22c55e', isBot: true },
];

export const BOARD_SIZES = [
  { label: 'MEDIUM (5x5)', size: 5, boxPx: 46, dotPx: 12 },
  { label: 'LARGE (7x7)', size: 7, boxPx: 38, dotPx: 10 },
  { label: 'MEGA (9x9)', size: 9, boxPx: 30, dotPx: 9 },
];

export function createBoardState(size) {
  return {
    hLines: Array.from({ length: size + 1 }, () => Array(size).fill(null)),
    vLines: Array.from({ length: size }, () => Array(size + 1).fill(null)),
    boxes: Array.from({ length: size }, () => Array(size).fill(null)),
  };
}

export function countBoxSides(hLines, vLines, r, c) {
  let count = 0;
  if (hLines[r][c] !== null) count++;
  if (hLines[r + 1][c] !== null) count++;
  if (vLines[r][c] !== null) count++;
  if (vLines[r][c + 1] !== null) count++;
  return count;
}

export function getAvailableMoves(board, gridSize) {
  const moves = [];
  for (let r = 0; r <= gridSize; r++) {
    for (let c = 0; c < gridSize; c++) {
      if (board.hLines[r][c] === null) moves.push({ type: 'h', r, c });
    }
  }
  for (let r = 0; r < gridSize; r++) {
    for (let c = 0; c <= gridSize; c++) {
      if (board.vLines[r][c] === null) moves.push({ type: 'v', r, c });
    }
  }
  return moves;
}

export function applyLineMove(board, players, turnIdx, gridSize, type, r, c) {
  if (type === 'h' && board.hLines[r][c] !== null) return null;
  if (type === 'v' && board.vLines[r][c] !== null) return null;

  const hLines = board.hLines.map((row) => [...row]);
  const vLines = board.vLines.map((row) => [...row]);
  const boxes = board.boxes.map((row) => [...row]);

  if (type === 'h') hLines[r][c] = turnIdx;
  else vLines[r][c] = turnIdx;

  let completed = 0;
  for (let br = 0; br < gridSize; br++) {
    for (let bc = 0; bc < gridSize; bc++) {
      if (boxes[br][bc] === null && countBoxSides(hLines, vLines, br, bc) === 4) {
        boxes[br][bc] = turnIdx;
        completed++;
      }
    }
  }

  const nextPlayers = players.map((p, i) =>
    i === turnIdx ? { ...p, score: p.score + completed } : p
  );

  const totalBoxes = gridSize * gridSize;
  const claimed = nextPlayers.reduce((sum, p) => sum + p.score, 0);
  const isOver = claimed === totalBoxes;
  const nextTurnIdx = completed > 0 ? turnIdx : (turnIdx + 1) % players.length;

  return {
    board: { hLines, vLines, boxes },
    players: nextPlayers,
    completed,
    isOver,
    nextTurnIdx,
  };
}

// Simulates how many boxes an opponent can greedily chain-capture after a sacrifice move
export function simulateChainLength(board, gridSize, move) {
  const hLines = board.hLines.map((row) => [...row]);
  const vLines = board.vLines.map((row) => [...row]);

  if (move.type === 'h') hLines[move.r][move.c] = 99;
  else vLines[move.r][move.c] = 99;

  let captured = 0;
  let progress = true;

  while (progress) {
    progress = false;
    for (let r = 0; r < gridSize; r++) {
      for (let c = 0; c < gridSize; c++) {
        if (countBoxSides(hLines, vLines, r, c) === 3) {
          if (hLines[r][c] === null) hLines[r][c] = 99;
          else if (hLines[r + 1][c] === null) hLines[r + 1][c] = 99;
          else if (vLines[r][c] === null) vLines[r][c] = 99;
          else if (vLines[r][c + 1] === null) vLines[r][c + 1] = 99;
          captured++;
          progress = true;
        }
      }
    }
  }

  return captured;
}

export function chooseDotsBotMove(board, gridSize, rng = Math.random) {
  const moves = getAvailableMoves(board, gridSize);
  if (moves.length === 0) return null;

  const scoringMoves = [];
  const safeMoves = [];

  for (const m of moves) {
    const adjBoxes = [];
    if (m.type === 'h') {
      if (m.r > 0) adjBoxes.push([m.r - 1, m.c]);
      if (m.r < gridSize) adjBoxes.push([m.r, m.c]);
    } else {
      if (m.c > 0) adjBoxes.push([m.r, m.c - 1]);
      if (m.c < gridSize) adjBoxes.push([m.r, m.c]);
    }

    const sides = adjBoxes.map(([br, bc]) =>
      countBoxSides(board.hLines, board.vLines, br, bc)
    );
    if (sides.some((s) => s === 3)) scoringMoves.push(m);
    else if (sides.every((s) => s < 2)) safeMoves.push(m);
  }

  if (scoringMoves.length > 0) {
    return scoringMoves[Math.floor(rng() * scoringMoves.length)];
  }
  if (safeMoves.length > 0) {
    return safeMoves[Math.floor(rng() * safeMoves.length)];
  }

  let minChain = Infinity;
  let bestSacrifices = [];
  for (const m of moves) {
    const chain = simulateChainLength(board, gridSize, m);
    if (chain < minChain) {
      minChain = chain;
      bestSacrifices = [m];
    } else if (chain === minChain) {
      bestSacrifices.push(m);
    }
  }
  return bestSacrifices[Math.floor(rng() * bestSacrifices.length)];
}

export function getDotsRankings(players) {
  return [...players]
    .sort((a, b) => b.score - a.score)
    .map((p) => ({
      name: p.name,
      color: p.color,
      isBot: p.isBot,
      detail: `${p.score} BOX${p.score === 1 ? '' : 'ES'}`,
    }));
}