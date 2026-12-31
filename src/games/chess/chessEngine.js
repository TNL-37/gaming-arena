import { Chess } from 'chess.js';

export const DIFFICULTY_LEVELS = {
  easy: { label: 'EASY', depth: 1, randomness: 0.35 },
  medium: { label: 'MEDIUM', depth: 2, randomness: 0.08 },
  hard: { label: 'HARD', depth: 3, randomness: 0 },
};

const PIECE_VALUES = {
  p: 100,
  n: 320,
  b: 330,
  r: 500,
  q: 900,
  k: 20000,
};

const PST = {
  p: [
    0, 0, 0, 0, 0, 0, 0, 0,
    50, 50, 50, 50, 50, 50, 50, 50,
    10, 10, 20, 30, 30, 20, 10, 10,
    5, 5, 10, 25, 25, 10, 5, 5,
    0, 0, 0, 20, 20, 0, 0, 0,
    5, -5, -10, 0, 0, -10, -5, 5,
    5, 10, 10, -20, -20, 10, 10, 5,
    0, 0, 0, 0, 0, 0, 0, 0,
  ],
  n: [
    -50, -40, -30, -30, -30, -30, -40, -50,
    -40, -20, 0, 0, 0, 0, -20, -40,
    -30, 0, 10, 15, 15, 10, 0, -30,
    -30, 5, 15, 20, 20, 15, 5, -30,
    -30, 0, 15, 20, 20, 15, 0, -30,
    -30, 5, 10, 15, 15, 10, 5, -30,
    -40, -20, 0, 5, 5, 0, -20, -40,
    -50, -40, -30, -30, -30, -30, -40, -50,
  ],
  b: [
    -20, -10, -10, -10, -10, -10, -10, -20,
    -10, 0, 0, 0, 0, 0, 0, -10,
    -10, 0, 5, 10, 10, 5, 0, -10,
    -10, 5, 5, 10, 10, 5, 5, -10,
    -10, 0, 10, 10, 10, 10, 0, -10,
    -10, 10, 10, 10, 10, 10, 10, -10,
    -10, 5, 0, 0, 0, 0, 5, -10,
    -20, -10, -10, -10, -10, -10, -10, -20,
  ],
  r: [
    0, 0, 0, 0, 0, 0, 0, 0,
    5, 10, 10, 10, 10, 10, 10, 5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    -5, 0, 0, 0, 0, 0, 0, -5,
    0, 0, 0, 5, 5, 0, 0, 0,
  ],
  q: [
    -20, -10, -10, -5, -5, -10, -10, -20,
    -10, 0, 0, 0, 0, 0, 0, -10,
    -10, 0, 5, 5, 5, 5, 0, -10,
    -5, 0, 5, 5, 5, 5, 0, -5,
    0, 0, 5, 5, 5, 5, 0, -5,
    -10, 5, 5, 5, 5, 5, 0, -10,
    -10, 0, 5, 0, 0, 0, 0, -10,
    -20, -10, -10, -5, -5, -10, -10, -20,
  ],
  k: [
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -30, -40, -40, -50, -50, -40, -40, -30,
    -20, -30, -30, -40, -40, -30, -30, -20,
    -10, -20, -20, -20, -20, -20, -20, -10,
    20, 20, 0, 0, 0, 0, 20, 20,
    20, 30, 10, 0, 0, 10, 30, 20,
  ],
};

export function evaluateBoard(chess) {
  if (chess.isCheckmate()) {
    return chess.turn() === 'w' ? -99999 : 99999;
  }
  if (chess.isDraw() || chess.isStalemate() || chess.isThreefoldRepetition()) {
    return 0;
  }

  const board = chess.board();
  let score = 0;

  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const piece = board[r][c];
      if (!piece) continue;
      const base = PIECE_VALUES[piece.type] || 0;
      const idx = piece.color === 'w' ? r * 8 + c : (7 - r) * 8 + c;
      const positional = PST[piece.type]?.[idx] || 0;
      score += piece.color === 'w' ? base + positional : -(base + positional);
    }
  }

  return score;
}

function orderMoves(moves) {
  return [...moves].sort((a, b) => {
    const scoreMove = (m) => {
      let s = 0;
      if (m.captured) {
        s += 10 * (PIECE_VALUES[m.captured] || 0) - (PIECE_VALUES[m.piece] || 0);
      }
      if (m.promotion) s += PIECE_VALUES[m.promotion] || 800;
      if (m.san.includes('+')) s += 50;
      return s;
    };
    return scoreMove(b) - scoreMove(a);
  });
}

function minimax(chess, depth, alpha, beta, maximizingWhite) {
  if (depth === 0 || chess.isGameOver()) {
    return evaluateBoard(chess);
  }

  const moves = orderMoves(chess.moves({ verbose: true }));

  if (maximizingWhite) {
    let maxEval = -Infinity;
    for (const move of moves) {
      chess.move(move);
      const val = minimax(chess, depth - 1, alpha, beta, false);
      chess.undo();
      if (val > maxEval) maxEval = val;
      if (val > alpha) alpha = val;
      if (beta <= alpha) break;
    }
    return maxEval;
  } else {
    let minEval = Infinity;
    for (const move of moves) {
      chess.move(move);
      const val = minimax(chess, depth - 1, alpha, beta, true);
      chess.undo();
      if (val < minEval) minEval = val;
      if (val < beta) beta = val;
      if (beta <= alpha) break;
    }
    return minEval;
  }
}

export function rebuildChessFromHistory(history, fallbackFen = '') {
  const safeFen = typeof fallbackFen === 'string' ? fallbackFen.trim() : '';
  if (Array.isArray(history) && history.length > 0) {
    const replay = new Chess();
    let ok = true;
    for (const san of history) {
      if (typeof san !== 'string' || !san) {
        ok = false;
        break;
      }
      try {
        const m = replay.move(san);
        if (!m) {
          ok = false;
          break;
        }
      } catch {
        ok = false;
        break;
      }
    }
    if (ok) {
      if (!safeFen) return replay;
      const rKey = replay.fen().split(' ').slice(0, 4).join(' ');
      const fKey = safeFen.split(' ').slice(0, 4).join(' ');
      if (rKey === fKey) return replay;
    }
  }
  return safeFen ? new Chess(safeFen) : new Chess();
}

export function chooseBestChessMove(fen, difficulty = 'medium', history = null) {
  const chess = rebuildChessFromHistory(history, fen);
  const moves = orderMoves(chess.moves({ verbose: true }));
  if (moves.length === 0) return null;

  const cfg = DIFFICULTY_LEVELS[difficulty] || DIFFICULTY_LEVELS.medium;
  if (cfg.randomness > 0 && Math.random() < cfg.randomness) {
    return moves[Math.floor(Math.random() * moves.length)];
  }

  const maximizingWhite = chess.turn() === 'w';
  let bestMove = moves[0];
  let bestScore = maximizingWhite ? -Infinity : Infinity;

  for (const move of moves) {
    chess.move(move);
    const score = minimax(
      chess,
      cfg.depth - 1,
      -Infinity,
      Infinity,
      !maximizingWhite
    );
    chess.undo();

    if (maximizingWhite ? score > bestScore : score < bestScore) {
      bestScore = score;
      bestMove = move;
    }
  }

  return bestMove;
}

export function getChessStatus(chess) {
  if (chess.isCheckmate()) {
    const winner = chess.turn() === 'w' ? 'b' : 'w';
    return {
      isOver: true,
      winner,
      reason: `CHECKMATE! ${winner === 'w' ? 'WHITE' : 'BLACK'} WINS!`,
    };
  }
  if (chess.isStalemate()) {
    return { isOver: true, winner: 'draw', reason: 'STALEMATE — DRAW!' };
  }
  if (chess.isThreefoldRepetition()) {
    return { isOver: true, winner: 'draw', reason: 'THREEFOLD REPETITION — DRAW!' };
  }
  if (chess.isInsufficientMaterial()) {
    return { isOver: true, winner: 'draw', reason: 'INSUFFICIENT MATERIAL — DRAW!' };
  }
  if (chess.isDraw()) {
    return { isOver: true, winner: 'draw', reason: '50-MOVE DRAW!' };
  }
  return { isOver: false, winner: null, reason: '' };
}