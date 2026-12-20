import { useState, useCallback, useRef } from 'react';
import ResultModal from '../../components/ResultModal';
import {
  SUITS,
  dealGame,
  canPlaceOnFoundation,
  canPlaceOnTableau,
  removeSelectedFromState,
} from './solitaireEngine';

export default function SolitaireGame({ onMatchEnd, onConsumeTicket }) {
  const [game, setGame] = useState(dealGame);
  const [selected, setSelected] = useState(null);
  const [moves, setMoves] = useState(0);

  const hasTicketRef = useRef(false);
  const hasMadeMoveRef = useRef(false);

  const won = game.foundations.every((f) => f.length === 13);

  const ensureTicket = useCallback(() => {
    if (!hasTicketRef.current) {
      if (onConsumeTicket && !onConsumeTicket()) return false;
      hasTicketRef.current = true;
    }
    hasMadeMoveRef.current = true;
    return true;
  }, [onConsumeTicket]);

  const resetGame = useCallback(() => {
    if (won || hasMadeMoveRef.current) {
      if (onConsumeTicket && !onConsumeTicket()) return;
      hasTicketRef.current = true;
    }
    hasMadeMoveRef.current = false;
    setGame(dealGame());
    setSelected(null);
    setMoves(0);
  }, [won, onConsumeTicket]);

  const drawFromStock = () => {
    if (game.stock.length === 0 && game.waste.length === 0) return;
    if (!ensureTicket()) return;

    setSelected(null);
    setGame((prev) => {
      if (prev.stock.length === 0) {
        if (prev.waste.length === 0) return prev;
        const recycled = [...prev.waste].reverse().map((c) => ({ ...c, faceUp: false }));
        return { ...prev, stock: recycled, waste: [] };
      }
      const nextStock = [...prev.stock];
      const drawn = { ...nextStock.pop(), faceUp: true };
      return { ...prev, stock: nextStock, waste: [...prev.waste, drawn] };
    });
    setMoves((m) => m + 1);
  };

  const getSelectedCards = () => {
    if (!selected) return null;
    if (selected.source === 'waste') {
      return game.waste.length > 0 ? [game.waste[game.waste.length - 1]] : null;
    }
    if (selected.source === 'tableau') {
      return game.tableau[selected.col].slice(selected.index);
    }
    return null;
  };

  const tryMoveToFoundation = (fIdx) => {
    const cards = getSelectedCards();
    if (!cards || cards.length !== 1) return;
    if (!canPlaceOnFoundation(cards[0], game.foundations[fIdx], SUITS[fIdx].symbol)) return;
    if (!ensureTicket()) return;

    const next = removeSelectedFromState(game, selected);
    const nextFoundations = next.foundations.map((pile, i) =>
      i === fIdx ? [...pile, cards[0]] : pile
    );
    const updated = { ...next, foundations: nextFoundations };

    setGame(updated);
    setSelected(null);
    setMoves((m) => m + 1);

    if (nextFoundations.every((f) => f.length === 13)) {
      hasTicketRef.current = false;
      hasMadeMoveRef.current = false;
      onMatchEnd?.(true);
    }
  };

  const tryMoveToTableau = (targetCol) => {
    const cards = getSelectedCards();
    if (!cards || cards.length === 0) return;
    if (selected.source === 'tableau' && selected.col === targetCol) {
      setSelected(null);
      return;
    }
    if (!canPlaceOnTableau(cards[0], game.tableau[targetCol])) return;
    if (!ensureTicket()) return;

    const next = removeSelectedFromState(game, selected);
    const nextTableau = next.tableau.map((col, i) =>
      i === targetCol ? [...col, ...cards] : col
    );

    setGame({ ...next, tableau: nextTableau });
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
                () => setSelected(selected?.source === 'waste' ? null : { source: 'waste' })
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
                ? renderCard(pile[pile.length - 1], false, () => tryMoveToFoundation(fIdx))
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