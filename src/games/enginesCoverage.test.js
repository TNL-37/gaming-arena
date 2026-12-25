import { describe, it, expect, vi, afterEach } from 'vitest';
import { Chess } from 'chess.js';
import {
  MAX_COINS,
  HARD_MAX_COINS,
  REFILL_INTERVAL_MS,
  syncWallet,
  spendFromWallet,
  rewardWinInWallet,
  resetStreakInWallet,
} from '../walletEngine';
import {
  OUTER_TRACK,
  HOME_PATHS,
  YARD_SPOTS,
  getTokenCoord,
  getStepSequence,
  getLudoRankings,
  shouldAutoSelectToken,
  applyTokenMove,
  chooseBestBotToken,
} from './ludo/ludoEngine';
import { createEmptyBoard, addRandomTile, initBoard } from './game2048/game2048Engine';
import {
  createBoardState,
  applyLineMove,
  chooseDotsBotMove,
  getDotsRankings,
} from './dots-and-boxes/dotsEngine';
import { GRID_SIZE, INITIAL_SNAKE, getSpeedForScore, spawnFood, stepSnake } from './snake/snakeEngine';
import { canPlaceOnFoundation, canPlaceOnTableau, removeSelectedFromState } from './solitaire/solitaireEngine';
import {
  DIFFICULTIES,
  createSeededRng,
  getTodayDateKey,
  generatePuzzle,
  generateDailyPuzzle,
} from './sudoku/sudokuEngine';
import { chooseBestChessMove } from './chess/chessEngine';
import { getLiveClocks, formatClockMs } from './chess/chessTimeControls';
import {
  createSeededRng as sharedSeededRng,
  encodeDirectionRle,
  decodeDirectionRle,
} from '../../supabase/functions/_shared/seededRng.js';

describe('Wallet Engine edge branches', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('normalizes invalid fields, clamps rewards, and handles refill resets', () => {
    const t0 = 10_000_000;
    const cleaned = syncWallet({ coins: 'bad', lastRefillAt: 0, streak: -3, bestStreak: 1 }, t0);
    expect(cleaned).toEqual({ coins: 0, lastRefillAt: t0, streak: 0, bestStreak: 1 });

    expect(spendFromWallet({ coins: 500, lastRefillAt: t0 }, 0, t0).ok).toBe(false);
    const fromBelowCap = spendFromWallet({ coins: 600, lastRefillAt: t0 - 5000 }, 100, t0);
    expect(fromBelowCap.ok).toBe(true);
    expect(fromBelowCap.wallet.lastRefillAt).toBe(t0 - 5000);

    const fromFull = spendFromWallet({ coins: MAX_COINS, lastRefillAt: t0 - 5000 }, 100, t0);
    expect(fromFull.wallet.lastRefillAt).toBe(t0);

    const winZeroCost = rewardWinInWallet({ coins: 500, lastRefillAt: t0 - REFILL_INTERVAL_MS / 2, streak: 0 }, 0, t0);
    expect(winZeroCost.payout).toBe(0);
    expect(winZeroCost.streak).toBe(1);

    const winCap = rewardWinInWallet({ coins: HARD_MAX_COINS - 10, lastRefillAt: t0 - 1000, streak: 5 }, 500, t0);
    expect(winCap.wallet.coins).toBe(HARD_MAX_COINS);
    expect(winCap.wallet.lastRefillAt).toBe(t0);

    const reset = resetStreakInWallet({ coins: 800, lastRefillAt: t0, streak: 4, bestStreak: 7 }, t0);
    expect(reset.streak).toBe(0);
    expect(reset.bestStreak).toBe(7);
  });
});

describe('Ludo Engine & Rules edge branches', () => {
  it('maps yard, outer track, home path, and center coordinates plus step sequences', () => {
    expect(getTokenCoord(0, -1, 2)).toEqual(YARD_SPOTS[0][2]);
    expect(getTokenCoord(0, 0, 0)).toEqual(OUTER_TRACK[0]);
    expect(getTokenCoord(1, 51, 0)).toEqual(HOME_PATHS[1][0]);
    expect(getTokenCoord(2, 56, 0)).toEqual([7, 7]);
    expect(getStepSequence(-1, 6)).toEqual([0]);
    expect(getStepSequence(4, 3)).toEqual([5, 6, 7]);
  });

  it('ranks active players ahead of left/suspended players and breaks ties by progress', () => {
    const rankings = getLudoRankings([
      { name: 'LEFT_LATE', color: '#3b82f6', isBot: false, tokens: [56, 56, 56, 0], leftReason: 'suspended' },
      { name: 'LEFT_FIRST', color: '#facc15', isBot: false, tokens: [56, -1, -1, -1], leftReason: 'left', finalRank: 2 },
      { name: 'ACTIVE_BEHIND', color: '#f43f5e', isBot: false, tokens: [56, 5, -1, -1] },
      { name: 'ACTIVE_AHEAD', color: '#22c55e', isBot: true, tokens: [56, 20, -1, -1] },
    ]);
    expect(rankings.map((r) => r.name)).toEqual(['ACTIVE_AHEAD', 'ACTIVE_BEHIND', 'LEFT_FIRST', 'LEFT_LATE']);
    expect(rankings[2].detail).toContain('LEFT');
    expect(rankings[3].detail).toContain('SUSPENDED');
  });

  it('covers auto-select, safe landing, group formation, larger-stack block, and group capture', () => {
    expect(shouldAutoSelectToken([-1, -1, -1, -1], [])).toBe(false);
    expect(shouldAutoSelectToken([1, 2, -1, -1], [0])).toBe(true);
    expect(shouldAutoSelectToken([-1, -1, -1, -1], [0, 1, 2, 3])).toBe(true);
    expect(shouldAutoSelectToken([2, 8, -1, -1], [0, 1])).toBe(false);

    // Safe tile bonus (step 6 + 2 = 8, global index 8 is safe)
    const safePlayers = [
      { slotId: 0, name: 'RED', color: '#f43f5e', isBot: true, tokens: [6, 20, -1, -1] },
      { slotId: 1, name: 'GREEN', color: '#22c55e', isBot: false, tokens: [-1, -1, -1, -1] },
    ];
    expect(chooseBestBotToken(safePlayers, 0, [0, 1], 2)).toBe(0);

    // Blocked by larger opponent stack (opponent has 2 tokens at global 3)
    const blockedPlayers = [
      { slotId: 0, name: 'RED', color: '#f43f5e', isBot: true, tokens: [1, 25, -1, -1] },
      { slotId: 1, name: 'GREEN', color: '#22c55e', isBot: false, tokens: [42, 42, -1, -1] },
    ];
    const blockedMove = applyTokenMove(blockedPlayers, 0, 0, 2);
    expect(blockedMove.captured).toBe(false);
    expect(chooseBestBotToken(blockedPlayers, 0, [0, 1], 2)).toBe(1);

    // Matching group size (2 attacking 2) captures both and triggers group bonus
    const groupPlayers = [
      { slotId: 0, name: 'RED', color: '#f43f5e', isBot: true, tokens: [1, 3, 25, -1] },
      { slotId: 1, name: 'GREEN', color: '#22c55e', isBot: false, tokens: [42, 42, -1, -1] },
    ];
    expect(chooseBestBotToken(groupPlayers, 0, [0, 2], 2)).toBe(0);
    const groupCapture = applyTokenMove(groupPlayers, 0, 0, 2);
    expect(groupCapture.captured).toBe(true);
    expect(groupCapture.capturedCount).toBe(2);
    expect(groupCapture.nextPlayers[1].tokens).toEqual([-1, -1, -1, -1]);

    // Forming a friendly pair on an empty non-safe tile
    const pairPlayers = [
      { slotId: 0, name: 'RED', color: '#f43f5e', isBot: true, tokens: [1, 3, 20, -1] },
      { slotId: 1, name: 'GREEN', color: '#22c55e', isBot: false, tokens: [-1, -1, -1, -1] },
    ];
    expect(chooseBestBotToken(pairPlayers, 0, [0, 2], 2)).toBe(0);
  });
});

describe('2048 Engine initialization & spawning', () => {
  it('creates empty boards, spawns 2/4 tiles, leaves full board intact, and initializes 2 tiles', () => {
    const empty = createEmptyBoard();
    expect(empty.flat().every((v) => v === 0)).toBe(true);

    const withTwo = addRandomTile(empty, () => 0);
    expect(withTwo[0][0]).toBe(2);

    const withFour = addRandomTile(empty, () => 0.99);
    expect(withFour[3][3]).toBe(4);

    const full = Array.from({ length: 4 }, () => [2, 4, 8, 16]);
    expect(addRandomTile(full, () => 0)).toBe(full);

    const initial = initBoard(() => 0);
    expect(initial.flat().filter((v) => v > 0)).toHaveLength(2);
  });
});

describe('Dots & Boxes Engine bot choices & rankings', () => {
  it('picks scoring moves, safe moves, and formats singular/plural rankings', () => {
    const empty = createBoardState(5);
    const safePick = chooseDotsBotMove(empty, 5, () => 0);
    expect(safePick).toEqual({ type: 'h', r: 0, c: 0 });

    const players = [
      { name: 'P1', color: '#ec4899', isBot: false, score: 0 },
      { name: 'P2', color: '#22d3ee', isBot: true, score: 0 },
    ];
    let step = applyLineMove(empty, players, 0, 5, 'h', 0, 0);
    step = applyLineMove(step.board, step.players, 1, 5, 'h', 1, 0);
    step = applyLineMove(step.board, step.players, 0, 5, 'v', 0, 0);
    const scorePick = chooseDotsBotMove(step.board, 5, () => 0);
    expect(scorePick).toEqual({ type: 'v', r: 0, c: 1 });

    const ranks = getDotsRankings([
      { name: 'A', color: '#ec4899', isBot: false, score: 1 },
      { name: 'B', color: '#22d3ee', isBot: true, score: 4 },
      { name: 'C', color: '#facc15', isBot: true, score: 0 },
    ]);
    expect(ranks.map((r) => r.detail)).toEqual(['4 BOXES', '1 BOX', '0 BOXES']);
  });
});

describe('Snake Engine normal movement & modes', () => {
  it('advances without eating food, supports EASY/HARD speeds, and detects full board', () => {
    const next = stepSnake({ snake: INITIAL_SNAKE, food: { x: 0, y: 0 }, score: 0 }, { x: 1, y: 0 });
    expect(next.ateFood).toBe(false);
    expect(next.gameOver).toBe(false);
    expect(next.snake).toHaveLength(3);
    expect(next.snake[0]).toEqual({ x: 11, y: 10 });
    expect(getSpeedForScore(0, 'EASY')).toBe(165);
    expect(getSpeedForScore(500, 'HARD')).toBe(48);

    const fullSnake = [];
    for (let x = 0; x < GRID_SIZE; x++) {
      for (let y = 0; y < GRID_SIZE; y++) fullSnake.push({ x, y });
    }
    expect(spawnFood(fullSnake, () => 0)).toBeNull();
  });
});

describe('Solitaire Engine waste & placement edge cases', () => {
  it('removes waste card and enforces foundation/tableau placement guards', () => {
    const prev = {
      stock: [],
      waste: [{ id: 'A♠', suit: '♠', color: 'black', rank: 1, faceUp: true }],
      foundations: [[], [], [], []],
      tableau: [[{ id: '2♥', suit: '♥', color: 'red', rank: 2, faceUp: false }], [], [], [], [], [], []],
    };
    const next = removeSelectedFromState(prev, { source: 'waste' });
    expect(next.waste).toHaveLength(0);

    expect(canPlaceOnFoundation(prev.waste[0], [], '♥')).toBe(false);
    expect(canPlaceOnFoundation(prev.waste[0], [], '♠')).toBe(true);
    expect(canPlaceOnTableau(prev.waste[0], prev.tableau[0])).toBe(false);
  });
});

describe('Sudoku Engine seeded RNG & daily puzzles', () => {
  it('generates deterministic daily puzzles, date keys, and hard puzzles', () => {
    const r1 = createSeededRng('daily-check');
    const r2 = createSeededRng('daily-check');
    expect([r1(), r1()]).toEqual([r2(), r2()]);
    expect(getTodayDateKey(new Date(2026, 11, 5))).toBe('2026-12-05');

    const d1 = generateDailyPuzzle('2026-12-25');
    const d2 = generateDailyPuzzle('2026-12-25');
    expect(d1.puzzle).toEqual(d2.puzzle);
    expect(d1.solution).toEqual(d2.solution);

    const hard = generatePuzzle(DIFFICULTIES.HARD, createSeededRng('hard-seed-1'));
    const blanks = hard.puzzle.flat().filter((v) => v === 0).length;
    expect(blanks).toBeGreaterThanOrEqual(45);
  });
});

describe('Chess Engine randomness & Clock formatting', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('picks a random legal move on easy difficulty when randomness triggers', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const chess = new Chess();
    const move = chooseBestChessMove(chess.fen(), 'easy');
    expect(move).not.toBeNull();
    expect(chess.move(move)).not.toBeNull();
  });

  it('handles missing clocks and decrements active black clock', () => {
    expect(getLiveClocks({}, 'playing', 1000)).toBeNull();
    const startedAt = new Date(10_000).toISOString();
    const clocks = getLiveClocks({ clocks: { w: 60_000, b: 60_000 }, turn: 'b', turnStartedAt: startedAt }, 'playing', 15_000);
    expect(clocks).toEqual({ w: 60_000, b: 55_000 });
    expect(formatClockMs(5_300)).toBe('0:05.3');
    expect(formatClockMs(65_000)).toBe('1:05');
  });
});

describe('Shared seededRng & direction RLE', () => {
  it('matches determinism and rejects malformed RLE payloads', () => {
    const a = sharedSeededRng('same-seed');
    const b = sharedSeededRng('same-seed');
    const c = sharedSeededRng('other-seed');
    const av = a();
    expect(av).toBe(b());
    expect(av).not.toBe(c());

    expect(encodeDirectionRle([])).toBe('');
    expect(encodeDirectionRle(['R', 'R', 'D', 'L', 'L', 'L', 'U'])).toBe('R2DL3U');
    expect(decodeDirectionRle('R2DL3U')).toEqual(['R', 'R', 'D', 'L', 'L', 'L', 'U']);
    expect(decodeDirectionRle('')).toBeNull();
    expect(decodeDirectionRle('Z2')).toBeNull();
    expect(decodeDirectionRle('R999999')).toBeNull();
  });
});
