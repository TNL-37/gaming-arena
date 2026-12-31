import { Chess } from 'npm:chess.js@1.4.0';
import {
  chooseBestChessMoveWithChess,
  getChessStatus,
  rebuildChessFromHistoryWithChess,
} from './chessRules.js';
import { createSeededRng, decodeDirectionRle } from './seededRng.js';
import { getMovableTokens, shouldAutoSelectToken, applyTokenMove, chooseBestBotToken } from './ludoRules.js';
import {
  WORDLE_LENGTH,
  WORDLE_MAX_ATTEMPTS,
  normalizeWordleGuess,
  isValidWordleGuess,
  pickWordleTarget,
  evaluateWordleGuess,
} from './wordleRules.js';
import {
  normalizeLadderWord,
  pickPathToDoomPuzzle,
  validateLadderStep,
} from './pathToDoomRules.js';

export {
  WORDLE_LENGTH,
  WORDLE_MAX_ATTEMPTS,
  normalizeWordleGuess,
  isValidWordleGuess,
  pickWordleTarget,
  evaluateWordleGuess,
  pickPathToDoomPuzzle,
  getChessStatus,
};

export function rebuildChessFromHistory(history: unknown, fallbackFen = ''): Chess {
  return rebuildChessFromHistoryWithChess(Chess, history, fallbackFen);
}

export function chooseBestChessMove(
  fen: string,
  difficulty = 'medium',
  history: unknown = null,
  rng: () => number = Math.random
) {
  return chooseBestChessMoveWithChess(Chess, fen, difficulty, history, rng);
}

export function chessDifficultyFromMode(mode: string): 'easy' | 'medium' | 'hard' {
  const m = String(mode || '').toLowerCase();
  if (m === 'bot_easy') return 'easy';
  if (m === 'bot_hard') return 'hard';
  return 'medium';
}

export function createNewChess() {
  return new Chess();
}

export interface VerifyResult {
  verified: boolean;
  won: boolean;
  score: number | null;
  error?: string;
}

const VALID_MODES: Record<string, Set<string>> = {
  snake: new Set(['default']),
  '2048': new Set(['default']),
  solitaire: new Set(['default']),
  minesweeper: new Set(['default', 'easy', 'medium', 'hard']),
  sudoku: new Set(['default', 'easy', 'medium', 'hard', 'daily']),
  wordle: new Set(['default', 'simple', 'daily']),
  'path-to-doom': new Set(['default', 'simple', 'daily']),
  'dots-and-boxes': new Set(['default', 'bot_2p', 'bot_3p', 'bot_4p', 'local_pvp']),
  chess: new Set(['default', 'bot_easy', 'bot_medium', 'bot_hard', 'local_pvp']),
  ludo: new Set(['default', 'bot_2p', 'bot_3p', 'bot_4p', 'local_pvp']),
};

export function isValidSoloGameMode(gameId: string, mode: string): boolean {
  const set = VALID_MODES[gameId];
  return Boolean(set && set.has(mode));
}

// ============================================================================
// Snake replay verifier
// ============================================================================
const SNAKE_GRID = 20;
const SNAKE_INITIAL = [
  { x: 10, y: 10 },
  { x: 9, y: 10 },
  { x: 8, y: 10 },
];
const SNAKE_DIRS: Record<string, { x: number; y: number }> = {
  U: { x: 0, y: -1 },
  D: { x: 0, y: 1 },
  L: { x: -1, y: 0 },
  R: { x: 1, y: 0 },
};

function snakeSpawnFood(snake: { x: number; y: number }[], rng: () => number) {
  const occupied = new Set(snake.map((s) => `${s.x},${s.y}`));
  const empty: { x: number; y: number }[] = [];
  for (let x = 0; x < SNAKE_GRID; x++) {
    for (let y = 0; y < SNAKE_GRID; y++) {
      if (!occupied.has(`${x},${y}`)) empty.push({ x, y });
    }
  }
  if (empty.length === 0) return null;
  return empty[Math.floor(rng() * empty.length)];
}

export function verifySnakeReplay(seed: string, replay: Record<string, unknown>): VerifyResult {
  const rle = typeof replay?.rle === 'string' ? replay.rle : '';
  const dirs = decodeDirectionRle(rle, 15000);
  if (!dirs || dirs.length === 0) {
    return { verified: false, won: false, score: null, error: 'invalid_replay' };
  }

  const rng = createSeededRng(seed);
  let snake = SNAKE_INITIAL.map((s) => ({ ...s }));
  let food = snakeSpawnFood(snake, rng);
  let score = 0;
  let prevDir = { x: 1, y: 0 };
  let ended = false;

  for (let i = 0; i < dirs.length; i++) {
    const d = SNAKE_DIRS[dirs[i]];
    if (!d) return { verified: false, won: false, score: null, error: 'invalid_replay' };
    if (prevDir.x + d.x === 0 && prevDir.y + d.y === 0) {
      return { verified: false, won: false, score: null, error: 'invalid_replay' };
    }
    prevDir = d;

    const head = { x: snake[0].x + d.x, y: snake[0].y + d.y };
    if (head.x < 0 || head.x >= SNAKE_GRID || head.y < 0 || head.y >= SNAKE_GRID) {
      ended = true;
      if (i !== dirs.length - 1) return { verified: false, won: false, score: null, error: 'invalid_replay' };
      break;
    }

    const ateFood = food !== null && head.x === food.x && head.y === food.y;
    const bodyToCheck = ateFood ? snake : snake.slice(0, -1);
    if (bodyToCheck.some((seg) => seg.x === head.x && seg.y === head.y)) {
      ended = true;
      if (i !== dirs.length - 1) return { verified: false, won: false, score: null, error: 'invalid_replay' };
      break;
    }

    snake = [head, ...snake];
    if (!ateFood) {
      snake.pop();
    } else {
      score += 10;
      food = snakeSpawnFood(snake, rng);
      if (food === null) {
        ended = true;
        if (i !== dirs.length - 1) return { verified: false, won: false, score: null, error: 'invalid_replay' };
        break;
      }
    }
  }

  if (!ended) {
    return { verified: false, won: false, score: null, error: 'invalid_replay' };
  }
  return { verified: true, won: score >= 100, score };
}

// ============================================================================
// 2048 replay verifier
// ============================================================================
const G2048_SIZE = 4;

function g2048Empty(): number[][] {
  return Array.from({ length: G2048_SIZE }, () => Array(G2048_SIZE).fill(0));
}

function g2048AddTile(board: number[][], rng: () => number): number[][] {
  const empty: [number, number][] = [];
  for (let r = 0; r < G2048_SIZE; r++) {
    for (let c = 0; c < G2048_SIZE; c++) {
      if (board[r][c] === 0) empty.push([r, c]);
    }
  }
  if (empty.length === 0) return board;
  const [r, c] = empty[Math.floor(rng() * empty.length)];
  const next = board.map((row) => [...row]);
  next[r][c] = rng() < 0.9 ? 2 : 4;
  return next;
}

function g2048Rotate(board: number[][]): number[][] {
  return board[0].map((_, c) => board.map((row) => row[c]).reverse());
}

function g2048Move(board: number[][], dir: 'left' | 'down' | 'right' | 'up') {
  let rotated = board.map((r) => [...r]);
  const rotations = { left: 0, down: 1, right: 2, up: 3 }[dir];
  for (let i = 0; i < rotations; i++) rotated = g2048Rotate(rotated);

  let gained = 0;
  let moved = false;
  const next = rotated.map((row) => {
    const nonZero = row.filter((v) => v !== 0);
    const merged: number[] = [];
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
    while (merged.length < G2048_SIZE) merged.push(0);
    if (merged.some((val, idx) => val !== row[idx])) moved = true;
    return merged;
  });

  let restored = next;
  for (let i = 0; i < (4 - rotations) % 4; i++) restored = g2048Rotate(restored);
  return { board: restored, gained, moved };
}

function g2048CanMove(board: number[][]): boolean {
  for (let r = 0; r < G2048_SIZE; r++) {
    for (let c = 0; c < G2048_SIZE; c++) {
      if (board[r][c] === 0) return true;
      if (c + 1 < G2048_SIZE && board[r][c] === board[r][c + 1]) return true;
      if (r + 1 < G2048_SIZE && board[r][c] === board[r + 1][c]) return true;
    }
  }
  return false;
}

function g2048Has2048(board: number[][]): boolean {
  return board.some((row) => row.some((v) => v >= 2048));
}

const G2048_CHAR_DIR: Record<string, 'left' | 'down' | 'right' | 'up'> = {
  L: 'left',
  D: 'down',
  R: 'right',
  U: 'up',
};

export function verify2048Replay(seed: string, replay: Record<string, unknown>): VerifyResult {
  const moves = typeof replay?.moves === 'string' ? replay.moves : '';
  if (moves.length === 0 || moves.length > 10000) {
    return { verified: false, won: false, score: null, error: 'invalid_replay' };
  }

  const rng = createSeededRng(seed);
  let board = g2048AddTile(g2048AddTile(g2048Empty(), rng), rng);
  let score = 0;

  for (let i = 0; i < moves.length; i++) {
    const dir = G2048_CHAR_DIR[moves[i]];
    if (!dir) return { verified: false, won: false, score: null, error: 'invalid_replay' };
    const res = g2048Move(board, dir);
    if (!res.moved) return { verified: false, won: false, score: null, error: 'invalid_replay' };
    board = g2048AddTile(res.board, rng);
    score += res.gained;
  }

  if (g2048Has2048(board)) {
    return { verified: true, won: true, score };
  }
  if (!g2048CanMove(board)) {
    return { verified: true, won: false, score };
  }
  return { verified: false, won: false, score: null, error: 'invalid_replay' };
}

// ============================================================================
// Minesweeper replay verifier
// ============================================================================
export const MINE_DIFFS: Record<string, { rows: number; cols: number; mines: number }> = {
  easy: { rows: 9, cols: 9, mines: 10 },
  medium: { rows: 12, cols: 12, mines: 22 },
  hard: { rows: 16, cols: 16, mines: 40 },
};

function mineNeighbors(r: number, c: number, rows: number, cols: number): [number, number][] {
  const res: [number, number][] = [];
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      if (dr === 0 && dc === 0) continue;
      const nr = r + dr;
      const nc = c + dc;
      if (nr >= 0 && nr < rows && nc >= 0 && nc < cols) res.push([nr, nc]);
    }
  }
  return res;
}

export function verifyMinesweeperReplay(
  vData: { seed: string; difficulty: string; safeR: number; safeC: number },
  replay: Record<string, unknown>
): VerifyResult {
  const cfg = MINE_DIFFS[vData.difficulty] || MINE_DIFFS.easy;
  const actions = Array.isArray(replay?.actions) ? replay.actions : null;
  if (!actions || actions.length === 0 || actions.length > 2000) {
    return { verified: false, won: false, score: null, error: 'invalid_replay' };
  }
  if (
    !Number.isInteger(vData.safeR) || !Number.isInteger(vData.safeC) ||
    vData.safeR < 0 || vData.safeR >= cfg.rows ||
    vData.safeC < 0 || vData.safeC >= cfg.cols
  ) {
    return { verified: false, won: false, score: null, error: 'invalid_replay' };
  }

  const rng = createSeededRng(vData.seed);
  const grid = Array.from({ length: cfg.rows }, () =>
    Array.from({ length: cfg.cols }, () => ({
      isMine: false,
      isRevealed: false,
      isFlagged: false,
      adjacent: 0,
    }))
  );
  const safeSet = new Set([`${vData.safeR},${vData.safeC}`]);
  for (const [nr, nc] of mineNeighbors(vData.safeR, vData.safeC, cfg.rows, cfg.cols)) {
    safeSet.add(`${nr},${nc}`);
  }
  let placed = 0;
  while (placed < cfg.mines) {
    const r = Math.floor(rng() * cfg.rows);
    const c = Math.floor(rng() * cfg.cols);
    if (!grid[r][c].isMine && !safeSet.has(`${r},${c}`)) {
      grid[r][c].isMine = true;
      placed++;
    }
  }
  for (let r = 0; r < cfg.rows; r++) {
    for (let c = 0; c < cfg.cols; c++) {
      if (grid[r][c].isMine) continue;
      let count = 0;
      for (const [nr, nc] of mineNeighbors(r, c, cfg.rows, cfg.cols)) {
        if (grid[nr][nc].isMine) count++;
      }
      grid[r][c].adjacent = count;
    }
  }

  for (const act of actions) {
    if (!Array.isArray(act) || act.length !== 3) {
      return { verified: false, won: false, score: null, error: 'invalid_replay' };
    }
    const [kind, r, c] = act;
    if (!Number.isInteger(r) || !Number.isInteger(c) || r < 0 || r >= cfg.rows || c < 0 || c >= cfg.cols) {
      return { verified: false, won: false, score: null, error: 'invalid_replay' };
    }
    if (kind === 'f') {
      if (!grid[r][c].isRevealed) grid[r][c].isFlagged = !grid[r][c].isFlagged;
    } else if (kind === 'r') {
      const target = grid[r][c];
      if (target.isRevealed || target.isFlagged) continue;
      if (target.isMine) return { verified: true, won: false, score: null };
      const queue: [number, number][] = [[r, c]];
      while (queue.length > 0) {
        const [qr, qc] = queue.shift()!;
        const cell = grid[qr][qc];
        if (cell.isRevealed || cell.isFlagged) continue;
        cell.isRevealed = true;
        if (cell.adjacent === 0 && !cell.isMine) {
          for (const [nr, nc] of mineNeighbors(qr, qc, cfg.rows, cfg.cols)) {
            if (!grid[nr][nc].isRevealed && !grid[nr][nc].isFlagged) queue.push([nr, nc]);
          }
        }
      }
    } else {
      return { verified: false, won: false, score: null, error: 'invalid_replay' };
    }
  }

  const cleared = grid.every((row) => row.every((cell) => cell.isMine || cell.isRevealed));
  if (!cleared) return { verified: false, won: false, score: null, error: 'invalid_replay' };
  return { verified: true, won: true, score: null };
}

// ============================================================================
// Sudoku generator & solution verifier (solution never leaves server)
// ============================================================================
const SUDOKU_REMOVALS: Record<string, number> = {
  easy: 36,
  medium: 46,
  hard: 54,
  daily: 46,
  default: 36,
};

function sudokuValid(board: number[][], r: number, c: number, num: number): boolean {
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

function sudokuShuffle<T>(arr: T[], rng: () => number): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function sudokuSolve(board: number[][], rng: () => number): boolean {
  for (let r = 0; r < 9; r++) {
    for (let c = 0; c < 9; c++) {
      if (board[r][c] === 0) {
        for (const num of sudokuShuffle([1, 2, 3, 4, 5, 6, 7, 8, 9], rng)) {
          if (sudokuValid(board, r, c, num)) {
            board[r][c] = num;
            if (sudokuSolve(board, rng)) return true;
            board[r][c] = 0;
          }
        }
        return false;
      }
    }
  }
  return true;
}

function sudokuCountSolutions(board: number[][], limit = 2): number {
  let count = 0;
  function backtrack() {
    if (count >= limit) return;
    let bestR = -1;
    let bestC = -1;
    let bestCandidates: number[] | null = null;
    for (let r = 0; r < 9; r++) {
      for (let c = 0; c < 9; c++) {
        if (board[r][c] === 0) {
          const cands: number[] = [];
          for (let n = 1; n <= 9; n++) {
            if (sudokuValid(board, r, c, n)) cands.push(n);
          }
          if (cands.length === 0) return;
          if (!bestCandidates || cands.length < bestCandidates.length) {
            bestR = r;
            bestC = c;
            bestCandidates = cands;
            if (cands.length === 1) break;
          }
        }
      }
      if (bestCandidates && bestCandidates.length === 1) break;
    }
    if (bestR === -1) {
      count++;
      return;
    }
    for (const n of bestCandidates!) {
      board[bestR][bestC] = n;
      backtrack();
      board[bestR][bestC] = 0;
      if (count >= limit) return;
    }
  }
  backtrack();
  return count;
}

export function generateSudokuState(
  mode: string,
  seed: string,
  dateKey?: string,
  options?: { useProvidedSeed?: boolean }
) {
  const safeMode = mode in SUDOKU_REMOVALS ? mode : 'easy';
  const rng =
    safeMode === 'daily' && dateKey && !options?.useProvidedSeed
      ? createSeededRng(`gaming-arena-daily-${dateKey}`)
      : createSeededRng(seed);
  const solution = Array.from({ length: 9 }, () => Array(9).fill(0));
  sudokuSolve(solution, rng);
  const puzzle = solution.map((row) => [...row]);
  const targetRemove = SUDOKU_REMOVALS[safeMode];
  const cells = sudokuShuffle(Array.from({ length: 81 }, (_, i) => i), rng);
  let removed = 0;
  for (const idx of cells) {
    if (removed >= targetRemove) break;
    const r = Math.floor(idx / 9);
    const c = idx % 9;
    const backup = puzzle[r][c];
    puzzle[r][c] = 0;
    if (sudokuCountSolutions(puzzle.map((row) => [...row]), 2) === 1) {
      removed++;
    } else {
      puzzle[r][c] = backup;
    }
  }
  return {
    puzzle,
    solution,
    mistakes: 0,
    hintsUsed: 0,
    maxHints: 3,
    maxMistakes: 3,
    mode: safeMode,
    dateKey: dateKey || null,
  };
}

const IST_OFFSET_MS = 330 * 60 * 1000; // UTC+05:30 (no DST)

export function getIstDateKey(now = new Date()): string {
  return new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export async function deriveDailySeed(
  secret: string,
  gameId: string,
  istDateKey: string
): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign(
    'HMAC',
    key,
    enc.encode(`gaming-arena-daily-v1:${gameId}:${istDateKey}`)
  );
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function isValidDailyDateKey(dateKey: string, now = new Date()): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return false;
  return dateKey === getIstDateKey(now);
}

export function verifySudokuSolution(
  vData: { puzzle: number[][]; solution: number[][]; mistakes?: number; maxMistakes?: number },
  replay: Record<string, unknown>
): VerifyResult {
  if ((Number(vData.mistakes) || 0) >= (Number(vData.maxMistakes) || 3)) {
    return { verified: true, won: false, score: null };
  }
  const board = Array.isArray(replay?.board) ? replay.board : null;
  if (!board || board.length !== 9) {
    return { verified: false, won: false, score: null, error: 'invalid_replay' };
  }
  for (let r = 0; r < 9; r++) {
    const row = board[r];
    if (!Array.isArray(row) || row.length !== 9) {
      return { verified: false, won: false, score: null, error: 'invalid_replay' };
    }
    for (let c = 0; c < 9; c++) {
      const val = row[c];
      if (!Number.isInteger(val) || val < 1 || val > 9) {
        return { verified: false, won: false, score: null, error: 'invalid_replay' };
      }
      if (vData.puzzle[r][c] !== 0 && val !== vData.puzzle[r][c]) {
        return { verified: false, won: false, score: null, error: 'invalid_replay' };
      }
      if (val !== vData.solution[r][c]) {
        return { verified: false, won: false, score: null, error: 'invalid_replay' };
      }
    }
  }
  return { verified: true, won: true, score: null };
}

// ============================================================================
// Solitaire replay verifier
// ============================================================================
const SOL_SUITS = [
  { symbol: '♠', color: 'black' },
  { symbol: '♥', color: 'red' },
  { symbol: '♣', color: 'black' },
  { symbol: '♦', color: 'red' },
];
const SOL_RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

interface SolCard {
  id: string;
  suit: string;
  color: string;
  rank: number;
  faceUp: boolean;
}

function solDeal(seed: string) {
  const rng = createSeededRng(seed);
  const deck: SolCard[] = [];
  for (const suit of SOL_SUITS) {
    for (let i = 0; i < SOL_RANKS.length; i++) {
      deck.push({
        id: `${SOL_RANKS[i]}${suit.symbol}`,
        suit: suit.symbol,
        color: suit.color,
        rank: i + 1,
        faceUp: false,
      });
    }
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  const tableau: SolCard[][] = Array.from({ length: 7 }, () => []);
  let idx = 0;
  for (let col = 0; col < 7; col++) {
    for (let row = 0; row <= col; row++) {
      tableau[col].push({ ...deck[idx++], faceUp: row === col });
    }
  }
  return {
    stock: deck.slice(idx).map((c) => ({ ...c, faceUp: false })),
    waste: [] as SolCard[],
    foundations: [[], [], [], []] as SolCard[][],
    tableau,
  };
}

function solCanFoundation(card: SolCard, pile: SolCard[], expectedSuit: string): boolean {
  if (card.suit !== expectedSuit) return false;
  if (pile.length === 0) return card.rank === 1;
  return card.rank === pile[pile.length - 1].rank + 1;
}

function solCanTableau(card: SolCard, dest: SolCard[]): boolean {
  if (dest.length === 0) return card.rank === 13;
  const top = dest[dest.length - 1];
  if (!top.faceUp) return false;
  return top.color !== card.color && top.rank === card.rank + 1;
}

export function verifySolitaireReplay(seed: string, replay: Record<string, unknown>): VerifyResult {
  const moves = Array.isArray(replay?.moves) ? replay.moves : null;
  if (!moves || moves.length === 0 || moves.length > 5000) {
    return { verified: false, won: false, score: null, error: 'invalid_replay' };
  }

  const g = solDeal(seed);
  for (const m of moves) {
    if (!Array.isArray(m) || m.length < 1) {
      return { verified: false, won: false, score: null, error: 'invalid_replay' };
    }
    const kind = m[0];
    if (kind === 'd' && m.length === 1) {
      if (g.stock.length === 0) {
        if (g.waste.length === 0) return { verified: false, won: false, score: null, error: 'invalid_replay' };
        g.stock = [...g.waste].reverse().map((c) => ({ ...c, faceUp: false }));
        g.waste = [];
      } else {
        const drawn = { ...g.stock.pop()!, faceUp: true };
        g.waste.push(drawn);
      }
    } else if (kind === 'wf' && m.length === 2) {
      const fIdx = m[1];
      if (!Number.isInteger(fIdx) || fIdx < 0 || fIdx > 3 || g.waste.length === 0) {
        return { verified: false, won: false, score: null, error: 'invalid_replay' };
      }
      const card = g.waste[g.waste.length - 1];
      if (!solCanFoundation(card, g.foundations[fIdx], SOL_SUITS[fIdx].symbol)) {
        return { verified: false, won: false, score: null, error: 'invalid_replay' };
      }
      g.waste.pop();
      g.foundations[fIdx].push(card);
    } else if (kind === 'tf' && m.length === 4) {
      const [, col, index, fIdx] = m;
      if (
        !Number.isInteger(col) || col < 0 || col > 6 ||
        !Number.isInteger(fIdx) || fIdx < 0 || fIdx > 3 ||
        !Number.isInteger(index) || index !== g.tableau[col].length - 1
      ) {
        return { verified: false, won: false, score: null, error: 'invalid_replay' };
      }
      const card = g.tableau[col][index];
      if (!card?.faceUp || !solCanFoundation(card, g.foundations[fIdx], SOL_SUITS[fIdx].symbol)) {
        return { verified: false, won: false, score: null, error: 'invalid_replay' };
      }
      g.tableau[col].pop();
      const pile = g.tableau[col];
      if (pile.length > 0 && !pile[pile.length - 1].faceUp) pile[pile.length - 1].faceUp = true;
      g.foundations[fIdx].push(card);
    } else if (kind === 'wt' && m.length === 2) {
      const targetCol = m[1];
      if (!Number.isInteger(targetCol) || targetCol < 0 || targetCol > 6 || g.waste.length === 0) {
        return { verified: false, won: false, score: null, error: 'invalid_replay' };
      }
      const card = g.waste[g.waste.length - 1];
      if (!solCanTableau(card, g.tableau[targetCol])) {
        return { verified: false, won: false, score: null, error: 'invalid_replay' };
      }
      g.waste.pop();
      g.tableau[targetCol].push(card);
    } else if (kind === 'tt' && m.length === 4) {
      const [, col, index, targetCol] = m;
      if (
        !Number.isInteger(col) || col < 0 || col > 6 ||
        !Number.isInteger(targetCol) || targetCol < 0 || targetCol > 6 ||
        col === targetCol ||
        !Number.isInteger(index) || index < 0 || index >= g.tableau[col].length
      ) {
        return { verified: false, won: false, score: null, error: 'invalid_replay' };
      }
      const cards = g.tableau[col].slice(index);
      if (!cards[0]?.faceUp || !solCanTableau(cards[0], g.tableau[targetCol])) {
        return { verified: false, won: false, score: null, error: 'invalid_replay' };
      }
      g.tableau[col] = g.tableau[col].slice(0, index);
      const src = g.tableau[col];
      if (src.length > 0 && !src[src.length - 1].faceUp) src[src.length - 1].faceUp = true;
      g.tableau[targetCol].push(...cards);
    } else {
      return { verified: false, won: false, score: null, error: 'invalid_replay' };
    }
  }

  const won = g.foundations.every((f) => f.length === 13);
  if (!won) return { verified: false, won: false, score: null, error: 'invalid_replay' };
  return { verified: true, won: true, score: null };
}

// ============================================================================
// Dots & Boxes replay verifier (local bot / local_pvp)
// ============================================================================
function dotsCountSides(h: (number | null)[][], v: (number | null)[][], r: number, c: number): number {
  let n = 0;
  if (h[r][c] !== null) n++;
  if (h[r + 1][c] !== null) n++;
  if (v[r][c] !== null) n++;
  if (v[r][c + 1] !== null) n++;
  return n;
}

function dotsChainLen(
  hIn: (number | null)[][],
  vIn: (number | null)[][],
  gridSize: number,
  move: { type: 'h' | 'v'; r: number; c: number }
): number {
  const h = hIn.map((row) => [...row]);
  const v = vIn.map((row) => [...row]);
  if (move.type === 'h') h[move.r][move.c] = 99;
  else v[move.r][move.c] = 99;
  let captured = 0;
  let progress = true;
  while (progress) {
    progress = false;
    for (let r = 0; r < gridSize; r++) {
      for (let c = 0; c < gridSize; c++) {
        if (dotsCountSides(h, v, r, c) === 3) {
          if (h[r][c] === null) h[r][c] = 99;
          else if (h[r + 1][c] === null) h[r + 1][c] = 99;
          else if (v[r][c] === null) v[r][c] = 99;
          else if (v[r][c + 1] === null) v[r][c + 1] = 99;
          captured++;
          progress = true;
        }
      }
    }
  }
  return captured;
}

function dotsChooseBotMove(
  h: (number | null)[][],
  v: (number | null)[][],
  gridSize: number,
  rng: () => number
) {
  const moves: { type: 'h' | 'v'; r: number; c: number }[] = [];
  for (let r = 0; r <= gridSize; r++) {
    for (let c = 0; c < gridSize; c++) {
      if (h[r][c] === null) moves.push({ type: 'h', r, c });
    }
  }
  for (let r = 0; r < gridSize; r++) {
    for (let c = 0; c <= gridSize; c++) {
      if (v[r][c] === null) moves.push({ type: 'v', r, c });
    }
  }
  if (moves.length === 0) return null;

  const scoring: typeof moves = [];
  const safe: typeof moves = [];
  for (const m of moves) {
    const adj: [number, number][] = [];
    if (m.type === 'h') {
      if (m.r > 0) adj.push([m.r - 1, m.c]);
      if (m.r < gridSize) adj.push([m.r, m.c]);
    } else {
      if (m.c > 0) adj.push([m.r, m.c - 1]);
      if (m.c < gridSize) adj.push([m.r, m.c]);
    }
    const sides = adj.map(([br, bc]) => dotsCountSides(h, v, br, bc));
    if (sides.some((s) => s === 3)) scoring.push(m);
    else if (sides.every((s) => s < 2)) safe.push(m);
  }
  if (scoring.length > 0) return scoring[Math.floor(rng() * scoring.length)];
  if (safe.length > 0) return safe[Math.floor(rng() * safe.length)];

  let minChain = Infinity;
  let best: typeof moves = [];
  for (const m of moves) {
    const ch = dotsChainLen(h, v, gridSize, m);
    if (ch < minChain) {
      minChain = ch;
      best = [m];
    } else if (ch === minChain) {
      best.push(m);
    }
  }
  return best[Math.floor(rng() * best.length)];
}

export function validateBotMask(gameId: 'dots-and-boxes' | 'ludo', mode: string, playerCount: number, botMask: unknown): boolean[] | null {
  if (![2, 3, 4].includes(playerCount)) return null;
  if (!Array.isArray(botMask) || botMask.length !== playerCount) return null;
  if (!botMask.every((b) => typeof b === 'boolean')) return null;
  const mask = botMask as boolean[];
  const humans = mask.filter((b) => !b).length;
  const bots = mask.filter((b) => b).length;
  if (mode === 'local_pvp') {
    if (humans < 2) return null;
    return mask;
  }
  const expected = `bot_${playerCount}p`;
  if (mode !== expected && !(mode === 'default' && gameId === 'dots-and-boxes')) return null;
  if (humans !== 1 || bots !== playerCount - 1) return null;
  return mask;
}

export function verifyDotsReplay(
  vData: { seed: string; gridSize: number; playerCount: number; botMask: boolean[]; mode: string },
  replay: Record<string, unknown>
): VerifyResult {
  const { seed, gridSize, playerCount, botMask, mode } = vData;
  if (![5, 7, 9].includes(gridSize) || ![2, 3, 4].includes(playerCount) || botMask.length !== playerCount) {
    return { verified: false, won: false, score: null, error: 'invalid_replay' };
  }
  const moves = Array.isArray(replay?.moves) ? replay.moves : null;
  const maxLines = 2 * gridSize * (gridSize + 1);
  if (!moves || moves.length === 0 || moves.length > maxLines) {
    return { verified: false, won: false, score: null, error: 'invalid_replay' };
  }

  const rng = createSeededRng(seed);
  const h: (number | null)[][] = Array.from({ length: gridSize + 1 }, () => Array(gridSize).fill(null));
  const v: (number | null)[][] = Array.from({ length: gridSize }, () => Array(gridSize + 1).fill(null));
  const boxes: (number | null)[][] = Array.from({ length: gridSize }, () => Array(gridSize).fill(null));
  const scores = Array(playerCount).fill(0);
  let turnIdx = 0;

  for (const m of moves) {
    if (!Array.isArray(m) || m.length !== 3) {
      return { verified: false, won: false, score: null, error: 'invalid_replay' };
    }
    const [type, r, c] = m;
    if (
      (type !== 'h' && type !== 'v') ||
      !Number.isInteger(r) || !Number.isInteger(c) ||
      (type === 'h' && (r < 0 || r > gridSize || c < 0 || c >= gridSize || h[r][c] !== null)) ||
      (type === 'v' && (r < 0 || r >= gridSize || c < 0 || c > gridSize || v[r][c] !== null))
    ) {
      return { verified: false, won: false, score: null, error: 'invalid_replay' };
    }

    if (botMask[turnIdx]) {
      const botPick = dotsChooseBotMove(h, v, gridSize, rng);
      if (!botPick || botPick.type !== type || botPick.r !== r || botPick.c !== c) {
        return { verified: false, won: false, score: null, error: 'invalid_replay' };
      }
    }

    if (type === 'h') h[r][c] = turnIdx;
    else v[r][c] = turnIdx;

    let completed = 0;
    for (let br = 0; br < gridSize; br++) {
      for (let bc = 0; bc < gridSize; bc++) {
        if (boxes[br][bc] === null && dotsCountSides(h, v, br, bc) === 4) {
          boxes[br][bc] = turnIdx;
          completed++;
        }
      }
    }
    scores[turnIdx] += completed;
    if (completed === 0) turnIdx = (turnIdx + 1) % playerCount;
  }

  const totalClaimed = scores.reduce((a, b) => a + b, 0);
  if (totalClaimed !== gridSize * gridSize) {
    return { verified: false, won: false, score: null, error: 'invalid_replay' };
  }

  const maxScore = Math.max(...scores);
  const winners = scores.map((s, i) => ({ s, i })).filter((x) => x.s === maxScore);
  if (winners.length !== 1) {
    return { verified: true, won: false, score: null };
  }
  const winnerIsBot = botMask[winners[0].i];
  return {
    verified: true,
    won: mode === 'local_pvp' ? true : !winnerIsBot,
    score: null,
  };
}

// ============================================================================
// Ludo replay verifier (reuses _shared/ludoRules.js + server-seeded dice)
// ============================================================================
export function verifyLudoReplay(
  vData: { seed: string; playerCount: number; botMask: boolean[]; mode: string },
  replay: Record<string, unknown>
): VerifyResult {
  const { seed, playerCount, botMask, mode } = vData;
  if (![2, 3, 4].includes(playerCount) || botMask.length !== playerCount) {
    return { verified: false, won: false, score: null, error: 'invalid_replay' };
  }
  const humanChoices = Array.isArray(replay?.humanChoices) ? replay.humanChoices : null;
  if (!humanChoices || humanChoices.length > 2000 || !humanChoices.every((c) => Number.isInteger(c) && c >= 0 && c <= 3)) {
    return { verified: false, won: false, score: null, error: 'invalid_replay' };
  }

  const activeSlots = playerCount === 2 ? [0, 2] : playerCount === 3 ? [0, 1, 2] : [0, 1, 2, 3];
  let players = activeSlots.map((slotId, i) => ({
    slotId,
    isBot: botMask[i],
    name: `P${i + 1}`,
    tokens: [-1, -1, -1, -1],
  }));

  const rng = createSeededRng(seed);
  let turnIdx = 0;
  let consecutiveSixes = 0;
  let choiceCursor = 0;

  for (let step = 0; step < 5000; step++) {
    const rolled = Math.floor(rng() * 6) + 1;
    if (rolled === 6 && consecutiveSixes >= 2) {
      consecutiveSixes = 0;
      turnIdx = (turnIdx + 1) % players.length;
      continue;
    }
    const actor = players[turnIdx];
    const movable = getMovableTokens(actor.tokens, rolled) as number[];
    if (movable.length === 0) {
      consecutiveSixes = 0;
      turnIdx = (turnIdx + 1) % players.length;
      continue;
    }
    consecutiveSixes = rolled === 6 ? consecutiveSixes + 1 : 0;

    let tokenIdx: number;
    if (actor.isBot) {
      tokenIdx = chooseBestBotToken(players, turnIdx, movable, rolled);
    } else if (shouldAutoSelectToken(actor.tokens, movable)) {
      tokenIdx = movable[0];
    } else {
      if (choiceCursor >= humanChoices.length) {
        return { verified: false, won: false, score: null, error: 'invalid_replay' };
      }
      tokenIdx = humanChoices[choiceCursor++] as number;
      if (!movable.includes(tokenIdx)) {
        return { verified: false, won: false, score: null, error: 'invalid_replay' };
      }
    }

    const res = applyTokenMove(players, turnIdx, tokenIdx, rolled);
    players = res.nextPlayers;
    if (res.won) {
      if (choiceCursor !== humanChoices.length) {
        return { verified: false, won: false, score: null, error: 'invalid_replay' };
      }
      return {
        verified: true,
        won: mode === 'local_pvp' ? true : !actor.isBot,
        score: null,
      };
    }
    if (!res.extraTurn) {
      consecutiveSixes = 0;
      turnIdx = (turnIdx + 1) % players.length;
    }
  }

  return { verified: false, won: false, score: null, error: 'invalid_replay' };
}

// ============================================================================
// Chess replay verifier (local bot / local_pvp)
// ============================================================================
export function verifyChessReplay(
  vData: { mode: string; playerColor?: 'w' | 'b'; history?: unknown },
  replay: Record<string, unknown>
): VerifyResult {
  // Bot games ONLY verify against server-stored ticket history; client replays are ignored.
  const isLocalPvp = vData.mode === 'local_pvp';
  const history = isLocalPvp
    ? (Array.isArray(replay?.history) ? replay.history : null)
    : (Array.isArray(vData.history) ? vData.history : null);
  if (!history || history.length === 0 || history.length > 500) {
    return { verified: false, won: false, score: null, error: 'invalid_replay' };
  }

  const chess = new Chess();
  for (const san of history) {
    if (typeof san !== 'string' || san.length < 2 || san.length > 10) {
      return { verified: false, won: false, score: null, error: 'invalid_replay' };
    }
    try {
      const m = chess.move(san);
      if (!m) return { verified: false, won: false, score: null, error: 'invalid_replay' };
    } catch {
      return { verified: false, won: false, score: null, error: 'invalid_replay' };
    }
  }

  if (chess.isCheckmate()) {
    const winner = chess.turn() === 'w' ? 'b' : 'w';
    if (vData.mode === 'local_pvp') {
      return { verified: true, won: true, score: null };
    }
    return {
      verified: true,
      won: winner === (vData.playerColor || 'w'),
      score: null,
    };
  }
  if (
    chess.isStalemate() ||
    chess.isThreefoldRepetition() ||
    chess.isInsufficientMaterial() ||
    chess.isDraw()
  ) {
    return { verified: true, won: false, score: null };
  }
  return { verified: false, won: false, score: null, error: 'invalid_replay' };
}

// ============================================================================
// Wordle server-state verifier (target never leaves server)
// ============================================================================
export function verifyWordleState(
  vData: { target?: unknown; guesses?: unknown; maxAttempts?: unknown }
): VerifyResult {
  const target = normalizeWordleGuess(vData?.target ?? '');
  if (target.length !== WORDLE_LENGTH) {
    return { verified: false, won: false, score: null, error: 'invalid_replay' };
  }
  const maxAttempts = Number(vData?.maxAttempts) || WORDLE_MAX_ATTEMPTS;
  const guesses = Array.isArray(vData?.guesses) ? vData.guesses : [];
  if (guesses.length === 0 || guesses.length > maxAttempts) {
    return { verified: false, won: false, score: null, error: 'invalid_replay' };
  }
  for (let i = 0; i < guesses.length; i++) {
    const entry = guesses[i] as Record<string, unknown> | string;
    const word = normalizeWordleGuess(typeof entry === 'string' ? entry : entry?.guess);
    if (!isValidWordleGuess(word)) {
      return { verified: false, won: false, score: null, error: 'invalid_replay' };
    }
    if (word === target) {
      return { verified: true, won: true, score: i + 1 };
    }
  }
  if (guesses.length >= maxAttempts) {
    return { verified: true, won: false, score: guesses.length };
  }
  return { verified: false, won: false, score: null, error: 'invalid_replay' };
}

// ============================================================================
// Path to Doom replay verifier
// ============================================================================
export function verifyPathToDoomReplay(
  vData: { startWord?: unknown; goalWord?: unknown; maxAttempts?: unknown },
  replay: Record<string, unknown>
): VerifyResult {
  const startWord = normalizeLadderWord(vData?.startWord ?? '');
  const goalWord = normalizeLadderWord(vData?.goalWord ?? 'doom');
  const maxAttempts = Number(vData?.maxAttempts) || 10;
  const rawSteps = Array.isArray(replay?.steps) ? replay.steps : null;
  if (!startWord || !rawSteps || rawSteps.length < 2 || rawSteps.length > maxAttempts + 1) {
    return { verified: false, won: false, score: null, error: 'invalid_replay' };
  }
  const first = normalizeLadderWord(rawSteps[0]);
  if (first !== startWord) {
    return { verified: false, won: false, score: null, error: 'invalid_replay' };
  }
  const seen: string[] = [first];
  for (let i = 1; i < rawSteps.length; i++) {
    const step = validateLadderStep(seen[i - 1], rawSteps[i], seen);
    if (!step.ok) {
      return { verified: false, won: false, score: null, error: 'invalid_replay' };
    }
    const word = String(step.word);
    seen.push(word);
    if (word === goalWord) {
      if (i !== rawSteps.length - 1) {
        return { verified: false, won: false, score: null, error: 'invalid_replay' };
      }
      return { verified: true, won: true, score: i };
    }
  }
  if (seen.length - 1 >= maxAttempts) {
    return { verified: true, won: false, score: seen.length - 1 };
  }
  return { verified: false, won: false, score: null, error: 'invalid_replay' };
}

// ============================================================================
// Unified dispatch
// ============================================================================
export function verifySoloGameReplay(
  gameId: string,
  mode: string,
  verificationData: Record<string, unknown> | null | undefined,
  replay: unknown
): VerifyResult {
  if (!verificationData || typeof verificationData !== 'object') {
    return { verified: false, won: false, score: null, error: 'invalid_replay' };
  }
  if (!replay || typeof replay !== 'object' || Array.isArray(replay)) {
    return { verified: false, won: false, score: null, error: 'invalid_replay' };
  }
  const rep = replay as Record<string, unknown>;
  const seed = typeof verificationData.seed === 'string' ? verificationData.seed : '';

  if (gameId === 'snake') return verifySnakeReplay(seed, rep);
  if (gameId === '2048') return verify2048Replay(seed, rep);
  if (gameId === 'solitaire') return verifySolitaireReplay(seed, rep);
  if (gameId === 'minesweeper') {
    return verifyMinesweeperReplay(
      {
        seed,
        difficulty: String(verificationData.difficulty || 'easy'),
        safeR: Number(verificationData.safeR),
        safeC: Number(verificationData.safeC),
      },
      rep
    );
  }
  if (gameId === 'sudoku') {
    return verifySudokuSolution(
      {
        puzzle: verificationData.puzzle as number[][],
        solution: verificationData.solution as number[][],
        mistakes: Number(verificationData.mistakes) || 0,
        maxMistakes: Number(verificationData.maxMistakes) || 3,
      },
      rep
    );
  }
  if (gameId === 'dots-and-boxes') {
    return verifyDotsReplay(
      {
        seed,
        gridSize: Number(verificationData.gridSize),
        playerCount: Number(verificationData.playerCount),
        botMask: Array.isArray(verificationData.botMask) ? verificationData.botMask as boolean[] : [],
        mode,
      },
      rep
    );
  }
  if (gameId === 'ludo') {
    return verifyLudoReplay(
      {
        seed,
        playerCount: Number(verificationData.playerCount),
        botMask: Array.isArray(verificationData.botMask) ? verificationData.botMask as boolean[] : [],
        mode,
      },
      rep
    );
  }
  if (gameId === 'wordle') {
    return verifyWordleState({
      target: verificationData.target,
      guesses: verificationData.guesses,
      maxAttempts: verificationData.maxAttempts,
    });
  }
  if (gameId === 'path-to-doom') {
    return verifyPathToDoomReplay(
      {
        startWord: verificationData.startWord,
        goalWord: verificationData.goalWord,
        maxAttempts: verificationData.maxAttempts,
      },
      rep
    );
  }
  if (gameId === 'chess') {
    return verifyChessReplay(
      {
        mode,
        playerColor: verificationData.playerColor === 'b' ? 'b' : 'w',
        history: verificationData.history,
      },
      rep
    );
  }
  return { verified: false, won: false, score: null, error: 'invalid_game' };
}
