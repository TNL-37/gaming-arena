export const SUITS = [
  { symbol: '♠', color: 'black' },
  { symbol: '♥', color: 'red' },
  { symbol: '♣', color: 'black' },
  { symbol: '♦', color: 'red' },
];

export const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

export function createDeck() {
  const deck = [];
  for (const suit of SUITS) {
    for (let i = 0; i < RANKS.length; i++) {
      deck.push({
        id: `${RANKS[i]}${suit.symbol}`,
        suit: suit.symbol,
        color: suit.color,
        rank: i + 1,
        label: RANKS[i],
        faceUp: false,
      });
    }
  }
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

export function dealGame() {
  const deck = createDeck();
  const tableau = Array.from({ length: 7 }, () => []);
  let idx = 0;

  for (let col = 0; col < 7; col++) {
    for (let row = 0; row <= col; row++) {
      tableau[col].push({ ...deck[idx++], faceUp: row === col });
    }
  }

  return {
    stock: deck.slice(idx).map((c) => ({ ...c, faceUp: false })),
    waste: [],
    foundations: [[], [], [], []],
    tableau,
  };
}

export function canPlaceOnFoundation(card, pile, expectedSuit) {
  if (card.suit !== expectedSuit) return false;
  if (pile.length === 0) return card.rank === 1;
  return card.rank === pile[pile.length - 1].rank + 1;
}

export function canPlaceOnTableau(movingTop, destPile) {
  if (destPile.length === 0) return movingTop.rank === 13;
  const destTop = destPile[destPile.length - 1];
  if (!destTop.faceUp) return false;
  return destTop.color !== movingTop.color && destTop.rank === movingTop.rank + 1;
}

export function removeSelectedFromState(prev, sel) {
  const next = {
    stock: [...prev.stock],
    waste: [...prev.waste],
    foundations: prev.foundations.map((f) => [...f]),
    tableau: prev.tableau.map((col) => [...col]),
  };

  if (sel.source === 'waste') {
    next.waste.pop();
  } else if (sel.source === 'tableau') {
    next.tableau[sel.col] = next.tableau[sel.col].slice(0, sel.index);
    const col = next.tableau[sel.col];
    if (col.length > 0 && !col[col.length - 1].faceUp) {
      col[col.length - 1] = { ...col[col.length - 1], faceUp: true };
    }
  }
  return next;
}