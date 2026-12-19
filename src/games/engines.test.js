import { describe, it, expect } from 'vitest';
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
    // Red (startIdx 0) at step 1 -> moves 2 to global 3 (non-safe)
    // Green (startIdx 13) at step 42 -> (13 + 42) % 52 = 3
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
    // Red moves 2 from step 6 -> global 8 (safe)
    // Green at step 47 -> (13 + 47) % 52 = 8 (safe)
    const players = [
      { slotId: 0, name: 'RED', color: '#f43f5e', isBot: false, tokens: [6, -1, -1, -1] },
      { slotId: 1, name: 'GREEN', color: '#22c55e', isBot: true, tokens: [47, -1, -1, -1] },
    ];

    const { nextPlayers, captured } = applyTokenMove(players, 0, 0, 2);
    expect(captured).toBe(false);
    expect(nextPlayers[1].tokens[0]).toBe(47);
  });

  it('bot heuristic prioritizes capturing an opponent over a plain advance', () => {
    // Token 0 can capture Green at global 3; Token 1 would just move 10 -> 12
    const players = [
      { slotId: 0, name: 'RED', color: '#f43f5e', isBot: true, tokens: [1, 10, -1, -1] },
      { slotId: 1, name: 'GREEN', color: '#22c55e', isBot: false, tokens: [42, -1, -1, -1] },
    ];

    const pick = chooseBestBotToken(players, 0, [0, 1], 2);
    expect(pick).toBe(0);
  });

  it('ranks players by finished tokens first, then total progress', () => {
    const players = [
      { name: 'P1', color: '#f43f5e', isBot: false, tokens: [56, 10, -1, -1] },
      { name: 'P2', color: '#22c55e', isBot: true, tokens: [56, 56, 0, -1] },
    ];

    const rankings = getLudoRankings(players);
    expect(rankings[0].name).toBe('P2');
    expect(rankings[0].detail).toBe('2/4 HOME');
    expect(rankings[1].name).toBe('P1');
  });
});

describe('Solitaire Engine', () => {
  it('creates a standard 52-card deck with unique IDs', () => {
    const deck = createDeck();
    expect(deck).toHaveLength(52);
    const uniqueIds = new Set(deck.map((c) => c.id));
    expect(uniqueIds.size).toBe(52);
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

  it('enforces Ace-to-King same-suit foundation rules', () => {
    const aceSpades = { suit: '♠', color: 'black', rank: 1 };
    const twoSpades = { suit: '♠', color: 'black', rank: 2 };
    const twoHearts = { suit: '♥', color: 'red', rank: 2 };

    expect(canPlaceOnFoundation(aceSpades, [], '♠')).toBe(true);
    expect(canPlaceOnFoundation(twoSpades, [], '♠')).toBe(false);
    expect(canPlaceOnFoundation(twoSpades, [aceSpades], '♠')).toBe(true);
    expect(canPlaceOnFoundation(twoHearts, [aceSpades], '♠')).toBe(false);
  });

  it('enforces alternating-color descending tableau rules and King on empty column', () => {
    const kingSpades = { suit: '♠', color: 'black', rank: 13, faceUp: true };
    const queenHearts = { suit: '♥', color: 'red', rank: 12, faceUp: true };
    const queenClubs = { suit: '♣', color: 'black', rank: 12, faceUp: true };

    expect(canPlaceOnTableau(kingSpades, [])).toBe(true);
    expect(canPlaceOnTableau(queenHearts, [])).toBe(false);
    expect(canPlaceOnTableau(queenHearts, [kingSpades])).toBe(true);
    expect(canPlaceOnTableau(queenClubs, [kingSpades])).toBe(false);
  });

  it('flips the newly exposed tableau card face-up after removing a card', () => {
    const state = {
      stock: [],
      waste: [],
      foundations: [[], [], [], []],
      tableau: [
        [
          { id: '5♠', faceUp: false },
          { id: 'K♥', faceUp: true },
        ],
        [], [], [], [], [], [],
      ],
    };

    const next = removeSelectedFromState(state, { source: 'tableau', col: 0, index: 1 });
    expect(next.tableau[0]).toHaveLength(1);
    expect(next.tableau[0][0].faceUp).toBe(true);
  });
});