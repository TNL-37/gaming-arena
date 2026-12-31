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

const ABS_VALUES = [0, 100, 320, 330, 500, 900, 20000];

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

const PST_BY_TYPE = [null, PST.p, PST.n, PST.b, PST.r, PST.q, PST.k];
const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
const PROMO_CHAR = ['', '', 'n', 'b', 'r', 'q'];
const CHAR_TO_PIECE = { p: 1, n: 2, b: 3, r: 4, q: 5, k: 6 };

const FLAG_EP = 1;
const FLAG_CASTLE = 2;
const FLAG_DOUBLE = 4;

const KNIGHT_DIRS = [
  [-2, -1], [-2, 1], [-1, -2], [-1, 2],
  [1, -2], [1, 2], [2, -1], [2, 1],
];
const KING_DIRS = [
  [-1, -1], [-1, 0], [-1, 1],
  [0, -1], [0, 1],
  [1, -1], [1, 0], [1, 1],
];
const BISHOP_DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
const ROOK_DIRS = [[-1, 0], [1, 0], [0, -1], [0, 1]];

// Clears castling rights when a king or corner rook moves or is captured
const CASTLE_MASK = new Uint8Array(64).fill(15);
CASTLE_MASK[60] = 15 & ~3; // e1
CASTLE_MASK[63] = 15 & ~1; // h1
CASTLE_MASK[56] = 15 & ~2; // a1
CASTLE_MASK[4] = 15 & ~12; // e8
CASTLE_MASK[7] = 15 & ~4;  // h8
CASTLE_MASK[0] = 15 & ~8;  // a8

function packMove(from, to, promo, flags, cap) {
  return from | (to << 6) | (promo << 12) | (flags << 15) | (cap << 18);
}

function sqToIndex(sq) {
  if (!sq || sq.length !== 2) return -1;
  const c = sq.charCodeAt(0) - 97;
  const r = 8 - (sq.charCodeAt(1) - 48);
  if (c < 0 || c > 7 || r < 0 || r > 7) return -1;
  return (r << 3) | c;
}

function indexToSq(idx) {
  return FILES[idx & 7] + (8 - (idx >> 3));
}

function fenToState(fen) {
  const parts = String(fen || '').trim().split(/\s+/);
  const board = new Int8Array(64);
  let wKing = -1;
  let bKing = -1;
  const rows = (parts[0] || '').split('/');
  for (let r = 0; r < 8; r++) {
    let c = 0;
    const row = rows[r] || '';
    for (let i = 0; i < row.length; i++) {
      const ch = row[i];
      const digit = ch.charCodeAt(0) - 48;
      if (digit >= 1 && digit <= 8) {
        c += digit;
      } else {
        const lower = ch.toLowerCase();
        const t = CHAR_TO_PIECE[lower] || 0;
        const p = ch === lower ? -t : t;
        const sq = (r << 3) | c;
        board[sq] = p;
        if (p === 6) wKing = sq;
        else if (p === -6) bKing = sq;
        c++;
      }
    }
  }
  const turn = parts[1] === 'b' ? -1 : 1;
  const cStr = parts[2] || '-';
  let castle = 0;
  if (cStr.includes('K')) castle |= 1;
  if (cStr.includes('Q')) castle |= 2;
  if (cStr.includes('k')) castle |= 4;
  if (cStr.includes('q')) castle |= 8;
  const epSq = parts[3] && parts[3] !== '-' ? sqToIndex(parts[3]) : -1;
  const halfmove = parseInt(parts[4] || '0', 10) || 0;
  return { board, turn, castle, epSq, halfmove, wKing, bKing };
}

function isSquareAttacked(board, sq, bySide) {
  const r = sq >> 3;
  const c = sq & 7;

  // Pawn attacks
  const pr = r + bySide;
  if (pr >= 0 && pr < 8) {
    const pawn = bySide;
    if (c > 0 && board[(pr << 3) | (c - 1)] === pawn) return true;
    if (c < 7 && board[(pr << 3) | (c + 1)] === pawn) return true;
  }

  // Knight attacks
  const knight = bySide * 2;
  for (let i = 0; i < 8; i++) {
    const nr = r + KNIGHT_DIRS[i][0];
    const nc = c + KNIGHT_DIRS[i][1];
    if (nr >= 0 && nr < 8 && nc >= 0 && nc < 8 && board[(nr << 3) | nc] === knight) {
      return true;
    }
  }

  // King attacks
  const king = bySide * 6;
  for (let i = 0; i < 8; i++) {
    const nr = r + KING_DIRS[i][0];
    const nc = c + KING_DIRS[i][1];
    if (nr >= 0 && nr < 8 && nc >= 0 && nc < 8 && board[(nr << 3) | nc] === king) {
      return true;
    }
  }

  // Diagonal sliders (bishop / queen)
  const bishop = bySide * 3;
  const queen = bySide * 5;
  for (let i = 0; i < 4; i++) {
    const dr = BISHOP_DIRS[i][0];
    const dc = BISHOP_DIRS[i][1];
    let nr = r + dr;
    let nc = c + dc;
    while (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
      const p = board[(nr << 3) | nc];
      if (p !== 0) {
        if (p === bishop || p === queen) return true;
        break;
      }
      nr += dr;
      nc += dc;
    }
  }

  // Orthogonal sliders (rook / queen)
  const rook = bySide * 4;
  for (let i = 0; i < 4; i++) {
    const dr = ROOK_DIRS[i][0];
    const dc = ROOK_DIRS[i][1];
    let nr = r + dr;
    let nc = c + dc;
    while (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
      const p = board[(nr << 3) | nc];
      if (p !== 0) {
        if (p === rook || p === queen) return true;
        break;
      }
      nr += dr;
      nc += dc;
    }
  }

  return false;
}

function evalState(state) {
  const board = state.board;
  let score = 0;
  for (let sq = 0; sq < 64; sq++) {
    const p = board[sq];
    if (p === 0) continue;
    if (p > 0) {
      score += ABS_VALUES[p] + PST_BY_TYPE[p][sq];
    } else {
      const t = -p;
      score -= ABS_VALUES[t] + PST_BY_TYPE[t][sq ^ 56];
    }
  }
  return score;
}

function genMoves(state, moveBuf, scoreBuf) {
  const board = state.board;
  const side = state.turn;
  const castle = state.castle;
  const epSq = state.epSq;
  let count = 0;

  const pushMove = (m, s) => {
    moveBuf[count] = m;
    scoreBuf[count] = s;
    count++;
  };

  for (let sq = 0; sq < 64; sq++) {
    const p = board[sq];
    if (p === 0 || (p > 0 ? 1 : -1) !== side) continue;
    const t = p > 0 ? p : -p;
    const r = sq >> 3;
    const c = sq & 7;

    if (t === 1) {
      const dr = side === 1 ? -1 : 1;
      const startRank = side === 1 ? 6 : 1;
      const promoRank = side === 1 ? 0 : 7;
      const nr = r + dr;
      if (nr >= 0 && nr < 8) {
        const fwd = (nr << 3) | c;
        if (board[fwd] === 0) {
          if (nr === promoRank) {
            pushMove(packMove(sq, fwd, 5, 0, 0), 900);
            pushMove(packMove(sq, fwd, 4, 0, 0), 500);
            pushMove(packMove(sq, fwd, 3, 0, 0), 330);
            pushMove(packMove(sq, fwd, 2, 0, 0), 320);
          } else {
            pushMove(packMove(sq, fwd, 0, 0, 0), 0);
            if (r === startRank) {
              const fwd2 = ((r + dr * 2) << 3) | c;
              if (board[fwd2] === 0) {
                pushMove(packMove(sq, fwd2, 0, FLAG_DOUBLE, 0), 0);
              }
            }
          }
        }
        for (let k = -1; k <= 1; k += 2) {
          const nc = c + k;
          if (nc < 0 || nc > 7) continue;
          const target = (nr << 3) | nc;
          const tp = board[target];
          if (tp !== 0 && (tp > 0 ? 1 : -1) === -side) {
            const cap = tp > 0 ? tp : -tp;
            const mvv = 10 * ABS_VALUES[cap] - 100;
            if (nr === promoRank) {
              pushMove(packMove(sq, target, 5, 0, cap), mvv + 900);
              pushMove(packMove(sq, target, 4, 0, cap), mvv + 500);
              pushMove(packMove(sq, target, 3, 0, cap), mvv + 330);
              pushMove(packMove(sq, target, 2, 0, cap), mvv + 320);
            } else {
              pushMove(packMove(sq, target, 0, 0, cap), mvv);
            }
          } else if (target === epSq) {
            pushMove(packMove(sq, target, 0, FLAG_EP, 1), 900);
          }
        }
      }
    } else if (t === 2) {
      for (let i = 0; i < 8; i++) {
        const nr = r + KNIGHT_DIRS[i][0];
        const nc = c + KNIGHT_DIRS[i][1];
        if (nr < 0 || nr > 7 || nc < 0 || nc > 7) continue;
        const target = (nr << 3) | nc;
        const tp = board[target];
        if (tp === 0) {
          pushMove(packMove(sq, target, 0, 0, 0), 0);
        } else if ((tp > 0 ? 1 : -1) === -side) {
          const cap = tp > 0 ? tp : -tp;
          pushMove(packMove(sq, target, 0, 0, cap), 10 * ABS_VALUES[cap] - 320);
        }
      }
    } else if (t === 3 || t === 4 || t === 5) {
      const dirs = t === 3 ? BISHOP_DIRS : t === 4 ? ROOK_DIRS : KING_DIRS;
      const myVal = ABS_VALUES[t];
      for (let i = 0; i < dirs.length; i++) {
        const dr = dirs[i][0];
        const dc = dirs[i][1];
        let nr = r + dr;
        let nc = c + dc;
        while (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
          const target = (nr << 3) | nc;
          const tp = board[target];
          if (tp === 0) {
            pushMove(packMove(sq, target, 0, 0, 0), 0);
          } else {
            if ((tp > 0 ? 1 : -1) === -side) {
              const cap = tp > 0 ? tp : -tp;
              pushMove(packMove(sq, target, 0, 0, cap), 10 * ABS_VALUES[cap] - myVal);
            }
            break;
          }
          nr += dr;
          nc += dc;
        }
      }
    } else {
      for (let i = 0; i < 8; i++) {
        const nr = r + KING_DIRS[i][0];
        const nc = c + KING_DIRS[i][1];
        if (nr < 0 || nr > 7 || nc < 0 || nc > 7) continue;
        const target = (nr << 3) | nc;
        const tp = board[target];
        if (tp === 0) {
          pushMove(packMove(sq, target, 0, 0, 0), 0);
        } else if ((tp > 0 ? 1 : -1) === -side) {
          const cap = tp > 0 ? tp : -tp;
          pushMove(packMove(sq, target, 0, 0, cap), 10 * ABS_VALUES[cap] - 20000);
        }
      }
      if (side === 1 && sq === 60) {
        if (
          (castle & 1) &&
          board[61] === 0 && board[62] === 0 && board[63] === 4 &&
          !isSquareAttacked(board, 60, -1) &&
          !isSquareAttacked(board, 61, -1) &&
          !isSquareAttacked(board, 62, -1)
        ) {
          pushMove(packMove(60, 62, 0, FLAG_CASTLE, 0), 40);
        }
        if (
          (castle & 2) &&
          board[59] === 0 && board[58] === 0 && board[57] === 0 && board[56] === 4 &&
          !isSquareAttacked(board, 60, -1) &&
          !isSquareAttacked(board, 59, -1) &&
          !isSquareAttacked(board, 58, -1)
        ) {
          pushMove(packMove(60, 58, 0, FLAG_CASTLE, 0), 35);
        }
      } else if (side === -1 && sq === 4) {
        if (
          (castle & 4) &&
          board[5] === 0 && board[6] === 0 && board[7] === -4 &&
          !isSquareAttacked(board, 4, 1) &&
          !isSquareAttacked(board, 5, 1) &&
          !isSquareAttacked(board, 6, 1)
        ) {
          pushMove(packMove(4, 6, 0, FLAG_CASTLE, 0), 40);
        }
        if (
          (castle & 8) &&
          board[3] === 0 && board[2] === 0 && board[1] === 0 && board[0] === -4 &&
          !isSquareAttacked(board, 4, 1) &&
          !isSquareAttacked(board, 3, 1) &&
          !isSquareAttacked(board, 2, 1)
        ) {
          pushMove(packMove(4, 2, 0, FLAG_CASTLE, 0), 35);
        }
      }
    }
  }

  // Insertion sort descending by score (fast & zero-allocation for ~35 moves)
  for (let i = 1; i < count; i++) {
    const m = moveBuf[i];
    const s = scoreBuf[i];
    let j = i - 1;
    while (j >= 0 && scoreBuf[j] < s) {
      moveBuf[j + 1] = moveBuf[j];
      scoreBuf[j + 1] = scoreBuf[j];
      j--;
    }
    moveBuf[j + 1] = m;
    scoreBuf[j + 1] = s;
  }

  return count;
}

function makeFastMove(state, m) {
  const board = state.board;
  const from = m & 63;
  const to = (m >> 6) & 63;
  const promo = (m >> 12) & 7;
  const flags = (m >> 15) & 7;
  const cap = (m >> 18) & 7;
  const side = state.turn;
  const piece = board[from];
  const absP = piece > 0 ? piece : -piece;

  board[from] = 0;
  if (flags & FLAG_EP) {
    board[to + (side === 1 ? 8 : -8)] = 0;
  }
  board[to] = promo > 0 ? side * promo : piece;

  if (flags & FLAG_CASTLE) {
    if (to === 62) { board[61] = 4; board[63] = 0; }
    else if (to === 58) { board[59] = 4; board[56] = 0; }
    else if (to === 6) { board[5] = -4; board[7] = 0; }
    else if (to === 2) { board[3] = -4; board[0] = 0; }
  }

  if (absP === 6) {
    if (side === 1) state.wKing = to;
    else state.bKing = to;
  }

  state.castle &= CASTLE_MASK[from] & CASTLE_MASK[to];
  state.epSq = (flags & FLAG_DOUBLE) ? (from + to) >> 1 : -1;
  state.halfmove = absP === 1 || cap > 0 ? 0 : state.halfmove + 1;
  state.turn = -side;
}

function unmakeFastMove(state, m, prevCastle, prevEp, prevHalf) {
  const board = state.board;
  const from = m & 63;
  const to = (m >> 6) & 63;
  const promo = (m >> 12) & 7;
  const flags = (m >> 15) & 7;
  const cap = (m >> 18) & 7;
  const side = -state.turn;
  const movedPiece = promo > 0 ? side : board[to];
  const absP = movedPiece > 0 ? movedPiece : -movedPiece;

  board[from] = movedPiece;
  if (flags & FLAG_EP) {
    board[to] = 0;
    board[to + (side === 1 ? 8 : -8)] = -side;
  } else {
    board[to] = cap > 0 ? -side * cap : 0;
  }

  if (flags & FLAG_CASTLE) {
    if (to === 62) { board[63] = 4; board[61] = 0; }
    else if (to === 58) { board[56] = 4; board[59] = 0; }
    else if (to === 6) { board[7] = -4; board[5] = 0; }
    else if (to === 2) { board[0] = -4; board[3] = 0; }
  }

  if (absP === 6) {
    if (side === 1) state.wKing = from;
    else state.bKing = from;
  }

  state.castle = prevCastle;
  state.epSq = prevEp;
  state.halfmove = prevHalf;
  state.turn = side;
}

function minimaxFast(state, depth, alpha, beta, maximizingWhite, moveBufs, scoreBufs) {
  if (state.halfmove >= 100) return 0;
  if (depth === 0) return evalState(state);

  const moveBuf = moveBufs[depth];
  const scoreBuf = scoreBufs[depth];
  const count = genMoves(state, moveBuf, scoreBuf);
  const prevCastle = state.castle;
  const prevEp = state.epSq;
  const prevHalf = state.halfmove;
  let legalCount = 0;

  if (maximizingWhite) {
    let maxEval = -Infinity;
    for (let i = 0; i < count; i++) {
      const m = moveBuf[i];
      makeFastMove(state, m);
      if (isSquareAttacked(state.board, state.wKing, -1)) {
        unmakeFastMove(state, m, prevCastle, prevEp, prevHalf);
        continue;
      }
      legalCount++;
      const val = minimaxFast(state, depth - 1, alpha, beta, false, moveBufs, scoreBufs);
      unmakeFastMove(state, m, prevCastle, prevEp, prevHalf);
      if (val > maxEval) maxEval = val;
      if (val > alpha) alpha = val;
      if (beta <= alpha) break;
    }
    if (legalCount === 0) {
      return isSquareAttacked(state.board, state.wKing, -1) ? -(99999 + depth) : 0;
    }
    return maxEval;
  }

  let minEval = Infinity;
  for (let i = 0; i < count; i++) {
    const m = moveBuf[i];
    makeFastMove(state, m);
    if (isSquareAttacked(state.board, state.bKing, 1)) {
      unmakeFastMove(state, m, prevCastle, prevEp, prevHalf);
      continue;
    }
    legalCount++;
    const val = minimaxFast(state, depth - 1, alpha, beta, true, moveBufs, scoreBufs);
    unmakeFastMove(state, m, prevCastle, prevEp, prevHalf);
    if (val < minEval) minEval = val;
    if (val < beta) beta = val;
    if (beta <= alpha) break;
  }
  if (legalCount === 0) {
    return isSquareAttacked(state.board, state.bKing, 1) ? 99999 + depth : 0;
  }
  return minEval;
}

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

export function rebuildChessFromHistoryWithChess(ChessCtor, history, fallbackFen = '') {
  const safeFen = typeof fallbackFen === 'string' ? fallbackFen.trim() : '';
  if (Array.isArray(history) && history.length > 0) {
    const replay = new ChessCtor();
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
  return safeFen ? new ChessCtor(safeFen) : new ChessCtor();
}

/**
 * @param {any} ChessCtor
 * @param {string} fen
 * @param {string} [difficulty]
 * @param {unknown} [history]
 * @param {() => number} [rng]
 */
export function chooseBestChessMoveWithChess(
  ChessCtor,
  fen,
  difficulty = 'medium',
  history = null,
  rng = Math.random
) {
  const chess = rebuildChessFromHistoryWithChess(ChessCtor, history, fen);
  const rootMoves = chess.moves({ verbose: true });
  if (rootMoves.length === 0) return null;

  const cfg = DIFFICULTY_LEVELS[difficulty] || DIFFICULTY_LEVELS.medium;
  if (cfg.randomness > 0 && rng() < cfg.randomness) {
    return rootMoves[Math.floor(rng() * rootMoves.length)];
  }

  const state = fenToState(chess.fen());
  const depth = Math.max(1, cfg.depth);
  const moveBufs = Array.from({ length: depth + 1 }, () => new Int32Array(256));
  const scoreBufs = Array.from({ length: depth + 1 }, () => new Int32Array(256));
  const rootBuf = moveBufs[depth];
  const rootScores = scoreBufs[depth];
  const count = genMoves(state, rootBuf, rootScores);
  const side = state.turn;
  const maximizingWhite = side === 1;
  const prevCastle = state.castle;
  const prevEp = state.epSq;
  const prevHalf = state.halfmove;
  const kingCheck = (s) => (maximizingWhite ? s.wKing : s.bKing);

  let bestPacked = -1;
  let bestScore = maximizingWhite ? -Infinity : Infinity;
  let alpha = -Infinity;
  let beta = Infinity;

  for (let i = 0; i < count; i++) {
    const m = rootBuf[i];
    makeFastMove(state, m);
    if (isSquareAttacked(state.board, kingCheck(state), -side)) {
      unmakeFastMove(state, m, prevCastle, prevEp, prevHalf);
      continue;
    }
    const score = minimaxFast(
      state,
      depth - 1,
      alpha,
      beta,
      !maximizingWhite,
      moveBufs,
      scoreBufs
    );
    unmakeFastMove(state, m, prevCastle, prevEp, prevHalf);

    if (maximizingWhite) {
      if (score > bestScore) {
        bestScore = score;
        bestPacked = m;
      }
      if (score > alpha) alpha = score;
    } else {
      if (score < bestScore) {
        bestScore = score;
        bestPacked = m;
      }
      if (score < beta) beta = score;
    }
  }

  if (bestPacked < 0) return rootMoves[0];
  const from = indexToSq(bestPacked & 63);
  const to = indexToSq((bestPacked >> 6) & 63);
  const promo = PROMO_CHAR[(bestPacked >> 12) & 7] || '';
  const match = rootMoves.find(
    (rm) => rm.from === from && rm.to === to && (rm.promotion || '') === promo
  );
  return match || rootMoves[0];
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
    return { isOver: true, winner: 'draw', reason: 'STALEMATE \u2014 DRAW!' };
  }
  if (chess.isThreefoldRepetition()) {
    return { isOver: true, winner: 'draw', reason: 'THREEFOLD REPETITION \u2014 DRAW!' };
  }
  if (chess.isInsufficientMaterial()) {
    return { isOver: true, winner: 'draw', reason: 'INSUFFICIENT MATERIAL \u2014 DRAW!' };
  }
  if (chess.isDraw()) {
    return { isOver: true, winner: 'draw', reason: '50-MOVE DRAW!' };
  }
  return { isOver: false, winner: null, reason: '' };
}
