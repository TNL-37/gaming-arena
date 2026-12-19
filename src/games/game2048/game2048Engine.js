export const GRID_SIZE = 4;

export function createEmptyBoard() {
  return Array.from({ length: GRID_SIZE }, () => Array(GRID_SIZE).fill(0));
}

export function addRandomTile(board, rng = Math.random) {
  const empty = [];
  for (let r = 0; r < GRID_SIZE; r++) {
    for (let c = 0; c < GRID_SIZE; c++) {
      if (board[r][c] === 0) empty.push([r, c]);
    }
  }
  if (empty.length === 0) return board;
  const [r, c] = empty[Math.floor(rng() * empty.length)];
  const next = board.map((row) => [...row]);
  next[r][c] = rng() < 0.9 ? 2 : 4;
  return next;
}

export function initBoard(rng = Math.random) {
  return addRandomTile(addRandomTile(createEmptyBoard(), rng), rng);
}

export function slideAndMergeRow(row) {
  const nonZero = row.filter((v) => v !== 0);
  const merged = [];
  let gained = 0;

  for (let i = 0; i < nonZero.length; i++) {
    if (i + 1 < nonZero.length && nonZero[i] === nonZero[i + 1]) {
      const val = nonZero[i] * 2;
      merged.push(val);
      gained += val;
      i++;
    } else {
      merged.push(nonZero[i]);
    }
  }

  while (merged.length < GRID_SIZE) merged.push(0);
  return { row: merged, gained };
}

export function rotateClockwise(board) {
  return board[0].map((_, c) => board.map((row) => row[c]).reverse());
}

export function moveBoard(board, direction) {
  let rotated = board.map((r) => [...r]);
  const rotations = { left: 0, down: 1, right: 2, up: 3 }[direction];
  for (let i = 0; i < rotations; i++) rotated = rotateClockwise(rotated);

  let totalGained = 0;
  let moved = false;
  const next = rotated.map((row) => {
    const { row: newRow, gained } = slideAndMergeRow(row);
    totalGained += gained;
    if (newRow.some((val, idx) => val !== row[idx])) moved = true;
    return newRow;
  });

  let restored = next;
  for (let i = 0; i < (4 - rotations) % 4; i++) {
    restored = rotateClockwise(restored);
  }

  return { board: restored, gained: totalGained, moved };
}

export function canMove(board) {
  for (let r = 0; r < GRID_SIZE; r++) {
    for (let c = 0; c < GRID_SIZE; c++) {
      if (board[r][c] === 0) return true;
      if (c + 1 < GRID_SIZE && board[r][c] === board[r][c + 1]) return true;
      if (r + 1 < GRID_SIZE && board[r][c] === board[r + 1][c]) return true;
    }
  }
  return false;
}

export function has2048(board) {
  return board.some((row) => row.some((val) => val >= 2048));
}