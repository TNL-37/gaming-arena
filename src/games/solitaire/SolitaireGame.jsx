import { useState, useCallback } from 'react';
import ResultModal from '../../components/ResultModal';

const SUITS = [
  { symbol: '♠', color: 'black' },
  { symbol: '♥', color: 'red' },
  { symbol: '♣', color: 'black' },
  { symbol: '♦', color: 'red' },
];

const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

function createDeck() {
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

function dealGame() {
  const deck = createDeck();
  const tableau = Array.from({ length: 7 }, () => []);
  let idx = 0;

  for (let col = 0; col < 7; col++) {
    for (let row = 0; row <= col; row++) {
      const card = { ...deck[idx++], faceUp: row === col };
      tableau[col].push(card);
    }
  }

  const stock = deck.slice(idx).map((c) => ({ ...c, faceUp: false }));
  return {
    stock,
    waste: [],
    foundations: [[], [], [], []],
    tableau,
  };
}

export default function SolitaireGame() {
  const [game, setGame] = useState(dealGame);
  const [selected, setSelected] = useState(null);
  const [moves, setMoves] = useState(0);

  const resetGame = useCallback(() => {
    setGame(dealGame());
    setSelected(null);
    setMoves(0);
  }, []);

  const won = game.foundations.every((f) => f.length === 13);

  const drawFromStock = () => {
    setSelected(null);
    setGame((prev) => {
      if (prev.stock.length === 0) {
        if (prev.waste.length === 0) return prev;
        const recycled = [...prev.waste]
          .reverse()
          .map((c) => ({ ...c, faceUp: false }));
        return { ...prev, stock: recycled, waste: [] };
      }
      const nextStock = [...prev.stock];
      const drawn = { ...nextStock.pop(), faceUp: true };
      return {
        ...prev,
        stock: nextStock,
        waste: [...prev.waste, drawn],
      };
    });
    setMoves((m) => m + 1);
  };

  const getSelectedCards = () => {
    if (!selected) return null;
    if (selected.source === 'waste') {
      if (game.waste.length === 0) return null;
      return [game.waste[game.waste.length - 1]];
    }
    if (selected.source === 'tableau') {
      return game.tableau[selected.col].slice(selected.index);
    }
    return null;
  };

  const removeSelectedFromState = (prev, sel) => {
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
  };

  const tryMoveToFoundation = (fIdx) => {
    const cards = getSelectedCards();
    if (!cards || cards.length !== 1) return;
    const card = cards[0];
    const pile = game.foundations[fIdx];
    const expectedSuit = SUITS[fIdx].symbol;

    if (card.suit !== expectedSuit) return;
    if (pile.length === 0 && card.rank !== 1) return;
    if (pile.length > 0 && card.rank !== pile[pile.length - 1].rank + 1) return;

    setGame((prev) => {
      const next = removeSelectedFromState(prev, selected);
      next.foundations[fIdx].push(card);
      return next;
    });
    setSelected(null);
    setMoves((m) => m + 1);
  };

  const tryMoveToTableau = (targetCol) => {
    const cards = getSelectedCards();
    if (!cards || cards.length === 0) return;
    if (selected.source === 'tableau' && selected.col === targetCol) {
      setSelected(null);
      return;
    }

    const movingTop = cards[0];
    const destPile = game.tableau[targetCol];

    if (destPile.length === 0) {
      if (movingTop.rank !== 13) return;
    } else {
      const destTop = destPile[destPile.length - 1];
      if (!destTop.faceUp) return;
      if (destTop.color === movingTop.color) return;
      if (destTop.rank !== movingTop.rank + 1) return;
    }

    setGame((prev) => {
      const next = removeSelectedFromState(prev, selected);
      next.tableau[targetCol] = [...next.tableau[targetCol], ...cards];
      return next;
    });
    setSelected(null);
    setMoves((m) => m + 1);
  };

  const renderCard = (card, isSelected, onClick, style = {}) => {
    if (!card.faceUp) {
      return (
        <div
          key={card.id}
          onClick={onClick}
          style={{
            width: '72px',
            height: '96px',
            background: '#1d356b',
            border: '3px solid #3b82f6',
            borderRadius: '4px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontFamily: 'var(--font-pixel)',
            fontSize: '14px',
            color: '#60a5fa',
            userSelect: 'none',
            ...style,
          }}
        >
          ★
        </div>
      );
    }

    return (
      <div
        key={card.id}
        onClick={onClick}
        style={{
          width: '72px',
          height: '96px',
          background: '#f8fafc',
          color: card.color === 'red' ? '#e11d48' : '#0f172a',
          border: isSelected ? '4px solid #facc15' : '3px solid #000',
          boxShadow: isSelected ? '0 0 12px #facc15' : '0 3px 0 rgba(0,0,0,0.45)',
          borderRadius: '4px',
          padding: '6px',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          fontFamily: 'var(--font-pixel)',
          fontSize: '12px',
          cursor: 'pointer',
          userSelect: 'none',
          ...style,
        }}
      >
        <div>
          {card.label}
          {card.suit}
        </div>
        <div style={{ fontSize: '20px', textAlign: 'center' }}>{card.suit}</div>
      </div>
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '18px', width: '100%' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%', maxWidth: '600px', fontFamily: 'var(--font-pixel)', fontSize: '11px' }}>
        <span style={{ color: '#22c55e' }}>MOVES: {moves}</span>
        <button className="pixel-tab" onClick={resetGame}>
          NEW DEAL
        </button>
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', width: '100%', maxWidth: '600px', gap: '8px', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: '10px' }}>
          <div
            onClick={drawFromStock}
            style={{
              width: '72px',
              height: '96px',
              background: game.stock.length > 0 ? '#1d356b' : '#0e1630',
              border: '3px solid #22c55e',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontFamily: 'var(--font-pixel)',
              fontSize: '11px',
              color: '#22c55e',
              cursor: 'pointer',
            }}
          >
            {game.stock.length > 0 ? `${game.stock.length}` : '↻'}
          </div>

          <div style={{ width: '72px', height: '96px', border: '2px dashed #334a8a' }}>
            {game.waste.length > 0 &&
              renderCard(
                game.waste[game.waste.length - 1],
                selected?.source === 'waste',
                () =>
                  setSelected(
                    selected?.source === 'waste' ? null : { source: 'waste' }
                  )
              )}
          </div>
        </div>

        <div style={{ display: 'flex', gap: '8px' }}>
          {game.foundations.map((pile, fIdx) => (
            <div
              key={fIdx}
              onClick={() => tryMoveToFoundation(fIdx)}
              style={{
                width: '72px',
                height: '96px',
                border: '3px dashed #22c55e',
                background: '#0e1630',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontSize: '24px',
                color: SUITS[fIdx].color === 'red' ? '#f43f5e' : '#94a3b8',
                cursor: 'pointer',
              }}
            >
              {pile.length > 0
                ? renderCard(pile[pile.length - 1], false, () =>
                    tryMoveToFoundation(fIdx)
                  )
                : SUITS[fIdx].symbol}
            </div>
          ))}
        </div>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(7, 72px)',
          gap: '10px',
          overflowX: 'auto',
          maxWidth: '100%',
          paddingBottom: '120px',
        }}
      >
        {game.tableau.map((col, colIdx) => (
          <div
            key={colIdx}
            onClick={() => {
              if (col.length === 0) tryMoveToTableau(colIdx);
            }}
            style={{
              position: 'relative',
              minHeight: '110px',
              border: col.length === 0 ? '2px dashed #334a8a' : 'none',
            }}
          >
            {col.map((card, cardIdx) => {
              const isSel =
                selected?.source === 'tableau' &&
                selected.col === colIdx &&
                cardIdx >= selected.index;

              return renderCard(
                card,
                isSel,
                (e) => {
                  e.stopPropagation();
                  if (!card.faceUp) return;
                  if (selected) {
                    if (
                      selected.source === 'tableau' &&
                      selected.col === colIdx &&
                      selected.index === cardIdx
                    ) {
                      setSelected(null);
                    } else {
                      tryMoveToTableau(colIdx);
                    }
                  } else {
                    setSelected({ source: 'tableau', col: colIdx, index: cardIdx });
                  }
                },
                {
                  position: 'absolute',
                  top: `${cardIdx * 24}px`,
                  left: 0,
                  zIndex: cardIdx + 1,
                }
              );
            })}
          </div>
        ))}
      </div>

      {won && (
        <ResultModal
          type="win"
          title="SOLITAIRE VICTORY!"
          subtitle={`CLEARED IN ${moves} MOVES`}
          accentColor="#22c55e"
          onPlayAgain={resetGame}
        />
      )}
    </div>
  );
}