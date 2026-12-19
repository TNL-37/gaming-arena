export const DIFFICULTIES = {
  EASY: { rows: 9, cols: 9, mines: 10, cellPx: 36 },
  MEDIUM: { rows: 12, cols: 12, mines: 22, cellPx: 30 },
  HARD: { rows: 16, cols: 16, mines: 40, cellPx: 26 },
};

export function createEmptyGrid(rows, cols) {
  return Array.from({ length: rows }, () =>
    Array.from({ length: cols }, () => ({
      isMine: false,
      isRevealed: false,
      isFlagged: false,
      adjacent: 0,
    }))
  );
}

export function getNeighbors(r, c, rows, cols) {
  const res = [];
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      if (dr === 0 && dc === 0) continue;
      const nr = r + dr;
      const nc = c + dc;
      if (nr >= 0 && nr < rows && nc >= 0 && nc < cols) {
        res.push([nr, nc]);
      }
    }
  }
  return res;
}

export function placeMines(rows, cols, mineCount, safeR, safeC, rng = Math.random) {
  const grid = createEmptyGrid(rows, cols);
  const safeSet = new Set([`${safeR},${safeC}`]);
  for (const [nr, nc] of getNeighbors(safeR, safeC, rows, cols)) {
    safeSet.add(`${nr},${nc}`);
  }

  let placed = 0;
  while (placed < mineCount) {
    const r = Math.floor(rng() * rows);
    const c = Math.floor(rng() * cols);
    if (!grid[r][c].isMine && !safeSet.has(`${r},${c}`)) {
      grid[r][c].isMine = true;
      placed++;
    }
  }

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (grid[r][c].isMine) continue;
      let count = 0;
      for (const [nr, nc] of getNeighbors(r, c, rows, cols)) {
        if (grid[nr][nc].isMine) count++;
      }
      grid[r][c].adjacent = count;
    }
  }

  return grid;
}

export function floodReveal(grid, startR, startC, rows, cols) {
  const next = grid.map((row) => row.map((cell) => ({ ...cell })));
  const queue = [[startR, startC]];

  while (queue.length > 0) {
    const [r, c] = queue.shift();
    const cell = next[r][c];
    if (cell.isRevealed || cell.isFlagged) continue;
    cell.isRevealed = true;

    if (cell.adjacent === 0 && !cell.isMine) {
      for (const [nr, nc] of getNeighbors(r, c, rows, cols)) {
        if (!next[nr][nc].isRevealed && !next[nr][nc].isFlagged) {
          queue.push([nr, nc]);
        }
      }
    }
  }

  return next;
}

export function isBoardCleared(grid) {
  return grid.flat().every((cell) => cell.isMine || cell.isRevealed);
}