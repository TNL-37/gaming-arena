import { describe, it, expect } from 'vitest';
import {
  MAX_COINS,
  REFILL_AMOUNT,
  REFILL_INTERVAL_MS,
  createDefaultWallet,
  syncWallet,
  spendFromWallet,
  formatNextRefillText,
} from '../walletEngine';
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
  isValidPlacement,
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

describe('Coin Wallet Engine (Fake Clock)', () => {
  it('refills +50 coins per 10-minute interval and preserves partial progress', () => {
    const t0 = 1_000_000;
    const start = { coins: 400, lastRefillAt: t0 };

    // 25 minutes later -> 2 full ticks (+100 coins), 5 minutes carried over
    const t1 = t0 + 25 * 60 * 1000;
    const synced = syncWallet(start, t1);

    expect(synced.coins).toBe(400 + 2 * REFILL_AMOUNT);
    expect(synced.lastRefillAt).toBe(t0 + 2 * REFILL_INTERVAL_MS);
    expect(formatNextRefillText(synced, t1)).toBe('+50 in 5:00');
  });

  it('caps coins at MAX_COINS and formats FULL', () => {
    const t0 = 1_000_000;
    const start = { coins: 960, lastRefillAt: t0 };
    const t1 = t0 + 30 * 60 * 1000;
    const synced = syncWallet(start, t1);

    expect(synced.coins).toBe(MAX_COINS);
    expect(formatNextRefillText(synced, t1)).toBe('FULL');
  });

  it('deducts coins on valid spend and rejects insufficient balance', () => {
    const t0 = 2_000_000;
    const full = createDefaultWallet(t0);

    const spent = spendFromWallet(full, 150, t0 + 5000);
    expect(spent.ok).toBe(true);
    expect(spent.wallet.coins).toBe(850);
    expect(spent.wallet.lastRefillAt).toBe(t0 + 5000);

    const rejected = spendFromWallet({ coins: 40, lastRefillAt: t0 }, 100, t0);
    expect(rejected.ok).toBe(false);
    expect(rejected.wallet.coins).toBe(40);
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

  it('captures an opponent token on a non-safe tile and grants an extra turn', () => {
    const players = [
      { slotId: 0, name: 'RED', color: '#f43f5e', isBot: false, tokens: [1, -1, -1, -1] },
      { slotId: 1, name: 'GREEN', color: '#22c55e', isBot: true, tokens: [42, -1, -1, -1] },
    ];

    const { nextPlayers, captured, extraTurn, won } = applyTokenMove(players, 0, 0, 2);
    expect(captured).toBe(true);
    expect(extraTurn).toBe(true);
    expect(won).toBe(false);
    expect(nextPlayers[1].tokens[0]).toBe(-1);
  });

  it('does not capture an opponent sitting on a safe tile (global index 8)', () => {
    const players = [
      { slotId: 0, name: 'RED', color: '#f43f5e', isBot: false, tokens: [6, -1, -1, -1] },
      { slotId: 1, name: 'GREEN', color: '#22c55e', isBot: true, tokens: [47, -1, -1, -1] },
    ];

    const { nextPlayers, captured } = applyTokenMove(players, 0, 0, 2);
    expect(captured).toBe(false);
    expect(nextPlayers[1].tokens[0]).toBe(47);
  });

  it('bot heuristic prioritizes capturing an opponent over a plain advance', () => {
    const players = [
      { slotId: 0, name: 'RED', color: '#f43f5e', isBot: true, tokens: [1, 10, -1, -1] },
      { slotId: 1, name: 'GREEN', color: '#22c55e', isBot: false, tokens: [42, -1, -1, -1] },
    ];

    expect(chooseBestBotToken(players, 0, [0, 1], 2)).toBe(0);
  });

  it('ranks players by finished tokens first, then total progress', () => {
    const players = [
      { name: 'P1', color: '#f43f5e', isBot: false, tokens: [56, 10, -1, -1] },
      { name: 'P2', color: '#22c55e', isBot: true, tokens: [56, 56, 0, -1] },
    ];

    const rankings = getLudoRankings(players);
    expect(rankings[0].name).toBe('P2');
    expect(rankings[0].detail).toBe('2/4 HOME');
  });
});

describe('Solitaire Engine', () => {
  it('creates a standard 52-card deck with unique IDs', () => {
    const deck = createDeck();
    expect(deck).toHaveLength(52);
    expect(new Set(deck.map((c) => c.id)).size).toBe(52);
  });

  it('deals 7 tableau columns (28 cards) and 24 stock cards', () => {
    const state = dealGame();
    expect(state.tableau).toHaveLength(7);
    expect(state.stock).toHaveLength(24);
    state.tableau.forEach((col, idx) => {
      expect(col).toHaveLength(idx + 1);
      expect(col[col.length - 1].faceUp).toBe(true);
    });
  });

  it('enforces Ace-to-King foundation and alternating-color tableau rules', () => {
    const aceSpades = { suit: '♠', color: 'black', rank: 1 };
    const twoSpades = { suit: '♠', color: 'black', rank: 2 };
    const kingSpades = { suit: '♠', color: 'black', rank: 13, faceUp: true };
    const queenHearts = { suit: '♥', color: 'red', rank: 12, faceUp: true };

    expect(canPlaceOnFoundation(aceSpades, [], '♠')).toBe(true);
    expect(canPlaceOnFoundation(twoSpades, [aceSpades], '♠')).toBe(true);
    expect(canPlaceOnTableau(kingSpades, [])).toBe(true);
    expect(canPlaceOnTableau(queenHearts, [kingSpades])).toBe(true);
  });

  it('flips newly exposed tableau card face-up', () => {
    const state = {
      stock: [],
      waste: [],
      foundations: [[], [], [], []],
      tableau: [
        [{ id: '5♠', faceUp: false }, { id: 'K♥', faceUp: true }],
        [], [], [], [], [], [],
      ],
    };

    const next = removeSelectedFromState(state, { source: 'tableau', col: 0, index: 1 });
    expect(next.tableau[0][0].faceUp).toBe(true);
  });
});

describe('Dots & Boxes Engine', () => {
  it('awards a box and keeps the turn when completing the 4th side', () => {
    const board = createBoardState(2);
    board.hLines[0][0] = 0;
    board.hLines[1][0] = 1;
    board.vLines[0][0] = 0;

    const players = [
      { name: 'P1', color: '#ec4899', isBot: false, score: 0 },
      { name: 'P2', color: '#22d3ee', isBot: true, score: 0 },
    ];

    const res = applyLineMove(board, players, 1, 2, 'v', 0, 1);
    expect(res.completed).toBe(1);
    expect(res.players[1].score).toBe(1);
    expect(res.nextTurnIdx).toBe(1);
  });

  it('bot picks the scoring move when a 3-sided box is available', () => {
    const board = createBoardState(2);
    board.hLines[0][0] = 0;
    board.hLines[1][0] = 1;
    board.vLines[0][0] = 0;

    const pick = chooseDotsBotMove(board, 2, () => 0);
    expect(pick).toEqual({ type: 'v', r: 0, c: 1 });
  });

  it('simulates chain length accurately on a forced sacrifice', () => {
    const board = createBoardState(2);
    // Box (0,0) has top & left; Box (0,1) has top, bottom, right -> closing shared wall opens a 2-box chain
    board.hLines[0][0] = 0;
    board.vLines[0][0] = 0;
    board.hLines[0][1] = 0;
    board.vLines[0][2] = 0;

    expect(simulateChainLength(board, 2, { type: 'h', r: 1, c: 0 })).toBe(2);
  });
});

describe('Sudoku Engine', () => {
  it('generates a puzzle with a strictly unique solution', () => {
    const { puzzle, solution } = generatePuzzle(36);
    const copy = puzzle.map((row) => [...row]);

    expect(countSolutions(copy, 2)).toBe(1);
    expect(isValidPlacement(solution, 0, 0, solution[0][0])).toBe(false);
  });
});

describe('Minesweeper Engine', () => {
  it('keeps the first-click cell and its neighbors mine-free', () => {
    const grid = placeMines(9, 9, 10, 4, 4);
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        expect(grid[4 + dr][4 + dc].isMine).toBe(false);
      }
    }
  });

  it('flood-reveals connected zero cells and detects board completion', () => {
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
    const { row, gained } = slideAndMergeRow([2, 2, 2, 2]);
    expect(row).toEqual([4, 4, 0, 0]);
    expect(gained).toBe(8);
  });

  it('moves board upward and detects 2048 / game-over states', () => {
    const board = [
      [2, 0, 0, 0],
      [2, 0, 0, 0],
      [4, 0, 0, 0],
      [0, 0, 0, 0],
    ];
    const { board: next, gained, moved } = moveBoard(board, 'up');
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