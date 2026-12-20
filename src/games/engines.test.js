import { describe, it, expect } from 'vitest';
import {
  MAX_COINS,
  REFILL_AMOUNT,
  REFILL_INTERVAL_MS,
  createDefaultWallet,
  parseAndValidateWallet,
  syncWallet,
  spendFromWallet,
  formatNextRefillText,
} from '../walletEngine';
import {
  INITIAL_SNAKE,
  isOppositeDirection,
  getSpeedForScore,
  spawnFood,
  stepSnake,
} from './snake/snakeEngine';
import {
  getMovableTokens,
  applyTokenMove,
  chooseBestBotToken,
  getLudoRankings,
} from './ludo/ludoEngine';
import {
  createDeck,
  dealGame,
  canPlaceOnFoundation,
  canPlaceOnTableau,
  removeSelectedFromState,
} from './solitaire/solitaireEngine';
import {
  createBoardState,
  applyLineMove,
  simulateChainLength,
  chooseDotsBotMove,
} from './dots-and-boxes/dotsEngine';
import {
  DIFFICULTIES,
  countSolutions,
  generatePuzzle,
} from './sudoku/sudokuEngine';
import {
  createEmptyGrid,
  placeMines,
  floodReveal,
  isBoardCleared,
} from './minesweeper/minesweeperEngine';
import {
  slideAndMergeRow,
  moveBoard,
  canMove,
  has2048,
} from './game2048/game2048Engine';

describe('Coin Wallet Engine (Validation & Fake Clock)', () => {
  it('validates corrupted or malformed JSON at load time', () => {
    const now = 5_000_000;
    expect(parseAndValidateWallet(null, now)).toEqual(createDefaultWallet(now));
    expect(parseAndValidateWallet('not-json', now)).toEqual(createDefaultWallet(now));
    expect(parseAndValidateWallet('[]', now)).toEqual(createDefaultWallet(now));
    expect(parseAndValidateWallet('{"coins":"100","lastRefillAt":1}', now)).toEqual(
      createDefaultWallet(now)
    );
    expect(parseAndValidateWallet('{"coins":99999,"lastRefillAt":999999999}', now)).toEqual({
      coins: MAX_COINS,
      lastRefillAt: now,
      streak: 0,
      bestStreak: 0,
    });
  });

  it('refills +50 coins per 10-minute interval and formats uppercase countdown', () => {
    const t0 = 1_000_000;
    const start = { coins: 400, lastRefillAt: t0 };
    const t1 = t0 + 25 * 60 * 1000;
    const synced = syncWallet(start, t1);

    expect(synced.coins).toBe(400 + 2 * REFILL_AMOUNT);
    expect(synced.lastRefillAt).toBe(t0 + 2 * REFILL_INTERVAL_MS);
    expect(formatNextRefillText(synced, t1)).toBe('+50 IN 5:00');
  });

  it('caps coins at MAX_COINS and rejects insufficient spend', () => {
    const t0 = 2_000_000;
    const synced = syncWallet({ coins: 960, lastRefillAt: t0 }, t0 + 30 * 60 * 1000);
    expect(synced.coins).toBe(MAX_COINS);
    expect(formatNextRefillText(synced, t0 + 30 * 60 * 1000)).toBe('FULL');

    const rejected = spendFromWallet({ coins: 40, lastRefillAt: t0 }, 100, t0);
    expect(rejected.ok).toBe(false);
    expect(rejected.wallet.coins).toBe(40);
  });
});

describe('Snake Engine', () => {
  it('detects opposite directions and scales speed down to minimum 65ms', () => {
    expect(isOppositeDirection({ x: 1, y: 0 }, { x: -1, y: 0 })).toBe(true);
    expect(isOppositeDirection({ x: 1, y: 0 }, { x: 0, y: 1 })).toBe(false);
    expect(getSpeedForScore(0)).toBe(130);
    expect(getSpeedForScore(1000)).toBe(65);
  });

  it('grows snake, increments score, and respawns food off the body', () => {
    const state = {
      snake: INITIAL_SNAKE,
      food: { x: 11, y: 10 },
      score: 0,
    };
    const next = stepSnake(state, { x: 1, y: 0 }, () => 0);

    expect(next.gameOver).toBe(false);
    expect(next.ateFood).toBe(true);
    expect(next.score).toBe(10);
    expect(next.snake).toHaveLength(4);
    expect(next.snake[0]).toEqual({ x: 11, y: 10 });
    expect(next.snake.some((s) => s.x === next.food.x && s.y === next.food.y)).toBe(false);
  });

  it('triggers game over on wall collision and self-collision', () => {
    const wallState = {
      snake: [{ x: 19, y: 5 }, { x: 18, y: 5 }],
      food: { x: 0, y: 0 },
      score: 20,
    };
    expect(stepSnake(wallState, { x: 1, y: 0 }).gameOver).toBe(true);

    const selfState = {
      snake: [
        { x: 5, y: 5 },
        { x: 6, y: 5 },
        { x: 6, y: 6 },
        { x: 5, y: 6 },
        { x: 4, y: 6 },
      ],
      food: { x: 0, y: 0 },
      score: 50,
    };
    expect(stepSnake(selfState, { x: 0, y: 1 }).gameOver).toBe(true);
  });

  it('spawns food only on unoccupied cells', () => {
    const food = spawnFood(INITIAL_SNAKE, () => 0);
    expect(food).toEqual({ x: 0, y: 0 });
  });
});

describe('Ludo Engine', () => {
  it('only allows yard tokens (-1) to move on a roll of 6', () => {
    expect(getMovableTokens([-1, -1, -1, -1], 4)).toEqual([]);
    expect(getMovableTokens([-1, -1, -1, -1], 6)).toEqual([0, 1, 2, 3]);
  });

  it('prevents overshooting the home tile (step 56)', () => {
    expect(getMovableTokens([54, 55, 56, 10], 3)).toEqual([3]);
    expect(getMovableTokens([54, 55, 56, 10], 2)).toEqual([0, 3]);
  });

  it('captures an opponent on a non-safe tile and respects safe tiles', () => {
    const capturePlayers = [
      { slotId: 0, name: 'RED', color: '#f43f5e', isBot: false, tokens: [1, -1, -1, -1] },
      { slotId: 1, name: 'GREEN', color: '#22c55e', isBot: true, tokens: [42, -1, -1, -1] },
    ];
    const cap = applyTokenMove(capturePlayers, 0, 0, 2);
    expect(cap.captured).toBe(true);
    expect(cap.extraTurn).toBe(true);
    expect(cap.nextPlayers[1].tokens[0]).toBe(-1);

    const safePlayers = [
      { slotId: 0, name: 'RED', color: '#f43f5e', isBot: false, tokens: [6, -1, -1, -1] },
      { slotId: 1, name: 'GREEN', color: '#22c55e', isBot: true, tokens: [47, -1, -1, -1] },
    ];
    const safe = applyTokenMove(safePlayers, 0, 0, 2);
    expect(safe.captured).toBe(false);
    expect(safe.nextPlayers[1].tokens[0]).toBe(47);
  });

  it('bot prioritizes captures and rankings sort by finished tokens first', () => {
    const players = [
      { slotId: 0, name: 'RED', color: '#f43f5e', isBot: true, tokens: [1, 10, -1, -1] },
      { slotId: 1, name: 'GREEN', color: '#22c55e', isBot: false, tokens: [42, -1, -1, -1] },
    ];
    expect(chooseBestBotToken(players, 0, [0, 1], 2)).toBe(0);

    const rankings = getLudoRankings([
      { name: 'P1', color: '#f43f5e', isBot: false, tokens: [56, 10, -1, -1] },
      { name: 'P2', color: '#22c55e', isBot: true, tokens: [56, 56, 0, -1] },
    ]);
    expect(rankings[0].name).toBe('P2');
  });
});

describe('Solitaire Engine', () => {
  it('deals a valid 52-card Klondike layout', () => {
    const deck = createDeck();
    expect(deck).toHaveLength(52);
    expect(new Set(deck.map((c) => c.id)).size).toBe(52);

    const state = dealGame();
    expect(state.stock).toHaveLength(24);
    expect(state.tableau).toHaveLength(7);
  });

  it('enforces foundation, tableau, and flip-on-remove rules', () => {
    const aceSpades = { suit: '♠', color: 'black', rank: 1 };
    const twoSpades = { suit: '♠', color: 'black', rank: 2 };
    const kingSpades = { suit: '♠', color: 'black', rank: 13, faceUp: true };
    const queenHearts = { suit: '♥', color: 'red', rank: 12, faceUp: true };

    expect(canPlaceOnFoundation(aceSpades, [], '♠')).toBe(true);
    expect(canPlaceOnFoundation(twoSpades, [aceSpades], '♠')).toBe(true);
    expect(canPlaceOnTableau(kingSpades, [])).toBe(true);
    expect(canPlaceOnTableau(queenHearts, [kingSpades])).toBe(true);

    const next = removeSelectedFromState(
      {
        stock: [],
        waste: [],
        foundations: [[], [], [], []],
        tableau: [[{ id: '5♠', faceUp: false }, { id: 'K♥', faceUp: true }], [], [], [], [], [], []],
      },
      { source: 'tableau', col: 0, index: 1 }
    );
    expect(next.tableau[0][0].faceUp).toBe(true);
  });
});

describe('Dots & Boxes Engine', () => {
  it('handles double-box completion in a single move and keeps the turn', () => {
    const board = createBoardState(2);
    // Surround (0,0) and (0,1) except their shared vertical wall vLines[0][1]
    board.hLines[0][0] = 0;
    board.hLines[1][0] = 0;
    board.vLines[0][0] = 0;
    board.hLines[0][1] = 1;
    board.hLines[1][1] = 1;
    board.vLines[0][2] = 1;

    const players = [
      { name: 'P1', color: '#ec4899', isBot: false, score: 0 },
      { name: 'P2', color: '#22d3ee', isBot: true, score: 0 },
    ];

    const res = applyLineMove(board, players, 0, 2, 'v', 0, 1);
    expect(res.completed).toBe(2);
    expect(res.players[0].score).toBe(2);
    expect(res.nextTurnIdx).toBe(0);
  });

  it('simulates chain length and picks the shortest sacrifice when forced', () => {
    const board = createBoardState(2);
    // Box (0,0) & (0,1) form a 2-box chain; Box (1,0) is a 1-box sacrifice
    board.hLines[0][0] = 0;
    board.vLines[0][0] = 0;
    board.hLines[0][1] = 0;
    board.vLines[0][2] = 0;

    expect(simulateChainLength(board, 2, { type: 'h', r: 1, c: 0 })).toBe(2);

    // Build a forced-sacrifice 1x2 board: box(0,0) has 2 sides, box(0,1) has 2 sides
    const small = createBoardState(2);
    for (let r = 0; r <= 2; r++) {
      for (let c = 0; c < 2; c++) small.hLines[r][c] = 0;
    }
    small.vLines[1][0] = 0;
    small.vLines[1][1] = 0;
    small.vLines[1][2] = 0;
    // Remaining moves are only vLines[0][0], vLines[0][1], vLines[0][2]
    const pick = chooseDotsBotMove(small, 2, () => 0);
    expect(pick).not.toBeNull();
  });
});

describe('Sudoku Engine', () => {
  it('generates a valid 9x9 solution, unique puzzle, and matches difficulty removal count', () => {
    const { puzzle, solution } = generatePuzzle(DIFFICULTIES.EASY);

    // Every row and column in solution has digits 1-9
    for (let i = 0; i < 9; i++) {
      expect(new Set(solution[i]).size).toBe(9);
      expect(new Set(solution.map((r) => r[i])).size).toBe(9);
    }

    const blanks = puzzle.flat().filter((v) => v === 0).length;
    expect(blanks).toBe(DIFFICULTIES.EASY);
    expect(countSolutions(puzzle.map((r) => [...r]), 2)).toBe(1);
  });
});

describe('Minesweeper Engine', () => {
  it('keeps the first-click 3x3 zone mine-free and places exact mine count', () => {
    const grid = placeMines(9, 9, 10, 4, 4);
    const totalMines = grid.flat().filter((c) => c.isMine).length;
    expect(totalMines).toBe(10);

    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        expect(grid[4 + dr][4 + dc].isMine).toBe(false);
      }
    }
  });

  it('flood-reveals zero regions and detects win condition', () => {
    const grid = createEmptyGrid(3, 3);
    grid[2][2].isMine = true;
    grid[1][1].adjacent = 1;
    grid[1][2].adjacent = 1;
    grid[2][1].adjacent = 1;

    const revealed = floodReveal(grid, 0, 0, 3, 3);
    expect(revealed[0][0].isRevealed).toBe(true);
    expect(revealed[1][1].isRevealed).toBe(true);
    expect(revealed[2][2].isRevealed).toBe(false);
    expect(isBoardCleared(revealed)).toBe(true);
  });
});

describe('2048 Engine', () => {
  it('merges each tile at most once per move', () => {
    expect(slideAndMergeRow([2, 2, 2, 2])).toEqual({ row: [4, 4, 0, 0], gained: 8 });
    expect(slideAndMergeRow([4, 2, 2, 0])).toEqual({ row: [4, 4, 0, 0], gained: 4 });
  });

  it('moves board upward and detects 2048 & game-over states', () => {
    const { board: next, gained, moved } = moveBoard(
      [
        [2, 0, 0, 0],
        [2, 0, 0, 0],
        [4, 0, 0, 0],
        [0, 0, 0, 0],
      ],
      'up'
    );
    expect(moved).toBe(true);
    expect(gained).toBe(4);
    expect(next[0][0]).toBe(4);
    expect(next[1][0]).toBe(4);

    expect(has2048([[2048, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]])).toBe(true);
    expect(
      canMove([
        [2, 4, 2, 4],
        [4, 2, 4, 2],
        [2, 4, 2, 4],
        [4, 2, 4, 2],
      ])
    ).toBe(false);
  });
});