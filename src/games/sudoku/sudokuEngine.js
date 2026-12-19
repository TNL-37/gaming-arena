export const DIFFICULTIES = {
  EASY: 36,
  MEDIUM: 46,
  HARD: 54,
};

export const MAX_HINTS = 3;

export function isValidPlacement(board, r, c, num) {
  for (let i = 0; i < 9; i++) {
    if (board[r][i] === num || board[i][c] === num) return false;
  }
  const br = Math.floor(r / 3) * 3;
  const bc = Math.floor(c / 3) * 3;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      if (board[br + i][bc + j] === num) return false;
    }
  }
  return true;
}

function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function solveBoard(board) {
  for (let r = 0; r < 9; r++) {
    for (let c = 0; c < 9; c++) {
      if (board[r][c] === 0) {
        for (const num of shuffle([1, 2, 3, 4, 5, 6, 7, 8, 9])) {
          if (isValidPlacement(board, r, c, num)) {
            board[r][c] = num;
            if (solveBoard(board)) return true;
            board[r][c] = 0;
          }
        }
        return false;
      }
    }
  }
  return true;
}

// Counts solutions up to `limit` (stops early at 2 to verify uniqueness)
export function countSolutions(board, limit = 2) {
  let count = 0;

  function backtrack() {
    if (count >= limit) return;

    let bestR = -1;
    let bestC = -1;
    let bestCandidates = null;

    for (let r = 0; r < 9; r++) {
      for (let c = 0; c < 9; c++) {
        if (board[r][c] === 0) {
          const candidates = [];
          for (let num = 1; num <= 9; num++) {
            if (isValidPlacement(board, r, c, num)) candidates.push(num);
          }
          if (candidates.length === 0) return;
          if (!bestCandidates || candidates.length < bestCandidates.length) {
            bestR = r;
            bestC = c;
            bestCandidates = candidates;
            if (candidates.length === 1) break;
          }
        }
      }
      if (bestCandidates && bestCandidates.length === 1) break;
    }

    if (bestR === -1) {
      count++;
      return;
    }

    for (const num of bestCandidates) {
      board[bestR][bestC] = num;
      backtrack();
      board[bestR][bestC] = 0;
      if (count >= limit) return;
    }
  }

  backtrack();
  return count;
}

export function generatePuzzle(targetRemove) {
  const solution = Array.from({ length: 9 }, () => Array(9).fill(0));
  solveBoard(solution);

  const puzzle = solution.map((row) => [...row]);
  const cells = shuffle(Array.from({ length: 81 }, (_, i) => i));

  let removed = 0;
  for (const idx of cells) {
    if (removed >= targetRemove) break;
    const r = Math.floor(idx / 9);
    const c = idx % 9;
    const backup = puzzle[r][c];
    puzzle[r][c] = 0;

    const testCopy = puzzle.map((row) => [...row]);
    if (countSolutions(testCopy, 2) === 1) {
      removed++;
    } else {
      puzzle[r][c] = backup;
    }
  }

  return { puzzle, solution };
}