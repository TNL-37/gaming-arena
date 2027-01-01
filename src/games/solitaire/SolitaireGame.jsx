import { createCloudStateSaver } from '../../cloudSave';
import { createSeededRng } from '../../../supabase/functions/_shared/seededRng.js';
import { useState, useEffect, useCallback, useRef } from 'react';
import ResultModal from '../../components/ResultModal';
import {
  SUITS,
  dealGame,
  canPlaceOnFoundation,
  canPlaceOnTableau,
  removeSelectedFromState,
} from './solitaireEngine';

function CardFace({ card, isSelected }) {
  if (!card.faceUp) {
    return (
      <div
        style={{
          width: '100%',
          height: '100%',
          background: '#1d356b',
          border: '2px solid #3b82f6',
          borderRadius: '4px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          fontFamily: 'var(--font-pixel)',
          fontSize: 'clamp(10px, 3vw, 14px)',
          color: '#60a5fa',
          userSelect: 'none',
          WebkitUserSelect: 'none',
          pointerEvents: 'none',
        }}
      >
        {'\u2605'}
      </div>
    );
  }

  return (
    <div
      className="solitaire-card-face"
      style={{
        width: '100%',
        height: '100%',
        background: '#f8fafc',
        color: card.color === 'red' ? '#e11d48' : '#0f172a',
        border: isSelected ? '3px solid #facc15' : '2px solid #000',
        boxShadow: isSelected ? '0 0 12px #facc15' : '0 2px 0 rgba(0,0,0,0.45)',
        borderRadius: '4px',
        padding: 'clamp(2px, 0.8vw, 6px)',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        alignItems: 'flex-start',
        fontFamily: 'var(--font-pixel)',
        lineHeight: 1.1,
        userSelect: 'none',
        WebkitUserSelect: 'none',
        pointerEvents: 'none',
      }}
    >
      <div style={{ whiteSpace: 'nowrap' }}>
        {card.label}
        {card.suit}
      </div>
      <div className="solitaire-card-suit" style={{ width: '100%', textAlign: 'center' }}>
        {card.suit}
      </div>
    </div>
  );
}

const slotResetStyle = {
  width: '100%',
  aspectRatio: '3 / 4',
  padding: 0,
  background: 'transparent',
  border: 'none',
  touchAction: 'manipulation',
  WebkitTapHighlightColor: 'transparent',
  cursor: 'pointer',
  display: 'block',
};

export default function SolitaireGame({ onMatchEnd, onStartSession, onSoloServerAction = null, isGuest = false, resumeData = null }) {
  const initCs = resumeData?.ticketId ? (resumeData.clientState || null) : null;
  const initSeed = resumeData?.resumeState?.seed || null;
  const initHasTicket = Boolean(resumeData?.ticketId);
  const initHasSave = Boolean(
    initHasTicket &&
    initCs?.game &&
    Array.isArray(initCs.game.foundations) &&
    Array.isArray(initCs.game.tableau)
  );
  const initMoveLog = initHasSave && Array.isArray(initCs.moveLog) ? initCs.moveLog : [];

  const [game, setGame] = useState(() => (initHasSave ? initCs.game : dealGame()));
  const [selected, setSelected] = useState(null);
  const [moves, setMoves] = useState(() => (initHasSave ? Math.max(0, Number(initCs.moves) || 0) : 0));

  const hasTicketRef = useRef(initHasTicket);
  const ticketIdRef = useRef(initHasTicket ? resumeData.ticketId : null);
  const hasMadeMoveRef = useRef(initHasSave && initMoveLog.length > 0);
  const moveLogRef = useRef(initMoveLog);
  const didInitRef = useRef(initHasTicket);
  const saverRef = useRef(null);
  const hydratedSeedRef = useRef(false);

  const won = game.foundations.every((f) => f.length === 13);

  useEffect(() => {
    const saver = createCloudStateSaver(
      isGuest ? null : onSoloServerAction,
      () => ticketIdRef.current,
      { debounceMs: 250 }
    );
    saverRef.current = saver;
    const onVis = () => {
      if (document.visibilityState === 'hidden') saver.flush();
    };
    const onHide = () => saver.flush();
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', onHide);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', onHide);
      saver.flush();
      saverRef.current = null;
    };
  }, [onSoloServerAction, isGuest]);

  useEffect(() => {
    if (!ticketIdRef.current || !hasMadeMoveRef.current || won) return;
    saverRef.current?.schedule({
      game,
      moves,
      moveLog: moveLogRef.current,
    });
  }, [game, moves, won]);

  const dealSeededGame = (seed) => {
    const rng = seed ? createSeededRng(seed) : Math.random;
    const deck = [];
    for (const suit of SUITS) {
      const ranks = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
      for (let i = 0; i < ranks.length; i++) {
        deck.push({
          id: `${ranks[i]}${suit.symbol}`,
          suit: suit.symbol,
          color: suit.color,
          rank: i + 1,
          label: ranks[i],
          faceUp: false,
        });
      }
    }
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [deck[i], deck[j]] = [deck[j], deck[i]];
    }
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
  };

  const resetGame = useCallback(async () => {
    saverRef.current?.reset();
    ticketIdRef.current = null;
    moveLogRef.current = [];
    let seed = null;
    if (onStartSession) {
      const res = await onStartSession('default');
      if (!res?.ok) return;
      seed = res.seed || null;
      ticketIdRef.current = res.ticketId || null;
      hasTicketRef.current = true;
    }
    hasMadeMoveRef.current = false;
    setGame(seed ? dealSeededGame(seed) : dealGame());
    setSelected(null);
    setMoves(0);
  }, [onStartSession]);

  useEffect(() => {
    if (initHasTicket && !initHasSave && initSeed && !hydratedSeedRef.current) {
      hydratedSeedRef.current = true;
      setGame(dealSeededGame(initSeed));
    }
  }, [initHasTicket, initHasSave, initSeed]);

  useEffect(() => {
    if (didInitRef.current || !onStartSession) return;
    didInitRef.current = true;
    resetGame();
  }, [onStartSession, resetGame]);

  const ensureTicket = useCallback(() => {
    if (!hasTicketRef.current && onStartSession) {
      return false;
    }
    hasMadeMoveRef.current = true;
    return true;
  }, [onStartSession]);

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
    moveLogRef.current.push(['d']);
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
    moveLogRef.current.push(selected.source === 'waste' ? ['wf', fIdx] : ['tf', selected.col, selected.index, fIdx]);
    setMoves((m) => m + 1);

    if (nextFoundations.every((f) => f.length === 13)) {
      saverRef.current?.reset();
      ticketIdRef.current = null;
      hasTicketRef.current = false;
      hasMadeMoveRef.current = false;
      onMatchEnd?.(true, null, { moves: moveLogRef.current });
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

    moveLogRef.current.push(selected.source === 'waste' ? ['wt', targetCol] : ['tt', selected.col, selected.index, targetCol]);
    setGame({ ...next, tableau: nextTableau });
    setSelected(null);
    setMoves((m) => m + 1);
  };

  const gridStyle = {
    display: 'grid',
    gridTemplateColumns: 'repeat(7, minmax(0, 1fr))',
    gap: 'clamp(3px, 1.2vw, 12px)',
    width: '100%',
    maxWidth: 'var(--game-solitaire-w)',
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 'clamp(8px, 1.8vw, 14px)', width: '100%' }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '8px',
          width: '100%',
          maxWidth: 'var(--game-solitaire-w)',
          fontFamily: 'var(--font-pixel)',
          fontSize: 'clamp(9px, 2.5vw, 11px)',
        }}
      >
        <span style={{ color: '#22c55e' }}>MOVES: {moves}</span>
        <button
          type="button"
          className="pixel-tab"
          style={{ touchAction: 'manipulation' }}
          onClick={resetGame}
        >
          NEW DEAL
        </button>
      </div>

      {/* Top Row: Stock, Waste, Spacer, 4 Foundations aligned above tableau */}
      <div style={gridStyle}>
        <button
          type="button"
          onClick={drawFromStock}
          aria-label="Draw from stock"
          style={{
            ...slotResetStyle,
            background: game.stock.length > 0 ? '#1d356b' : '#0e1630',
            border: '2px solid #22c55e',
            borderRadius: '4px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontFamily: 'var(--font-pixel)',
            fontSize: 'clamp(8px, 2.4vw, 12px)',
            color: '#22c55e',
          }}
        >
          {game.stock.length > 0 ? `${game.stock.length}` : '\u21BB'}
        </button>

        <div
          style={{
            width: '100%',
            aspectRatio: '3 / 4',
            border: game.waste.length > 0 ? 'none' : '2px dashed #334a8a',
            borderRadius: '4px',
          }}
        >
          {game.waste.length > 0 && (
            <button
              type="button"
              onClick={() =>
                setSelected(selected?.source === 'waste' ? null : { source: 'waste' })
              }
              style={slotResetStyle}
            >
              <CardFace
                card={game.waste[game.waste.length - 1]}
                isSelected={selected?.source === 'waste'}
              />
            </button>
          )}
        </div>

        <div aria-hidden="true" />

        {game.foundations.map((pile, fIdx) => (
          <button
            key={fIdx}
            type="button"
            onClick={() => tryMoveToFoundation(fIdx)}
            aria-label={`Foundation ${SUITS[fIdx].symbol}`}
            style={{
              ...slotResetStyle,
              border: pile.length > 0 ? 'none' : '2px dashed #22c55e',
              borderRadius: '4px',
              background: pile.length > 0 ? 'transparent' : '#0e1630',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 'clamp(14px, 4.2vw, 24px)',
              color: SUITS[fIdx].color === 'red' ? '#f43f5e' : '#94a3b8',
            }}
          >
            {pile.length > 0 ? (
              <CardFace card={pile[pile.length - 1]} isSelected={false} />
            ) : (
              SUITS[fIdx].symbol
            )}
          </button>
        ))}
      </div>

      {/* Tableau */}
      <div style={{ ...gridStyle, paddingBottom: '12px' }}>
        {game.tableau.map((col, colIdx) => {
          const stackMinHeight = `calc(${Math.max(0, col.length - 1)} * var(--solitaire-step) + var(--solitaire-card-h))`;

          return (
            <div
              key={colIdx}
              style={{
                position: 'relative',
                minHeight: col.length === 0 ? 'auto' : stackMinHeight,
              }}
            >
              {col.length === 0 && (
                <button
                  type="button"
                  aria-label={`Empty column ${colIdx + 1}`}
                  onClick={() => tryMoveToTableau(colIdx)}
                  style={{
                    ...slotResetStyle,
                    border: '2px dashed #334a8a',
                    borderRadius: '4px',
                    background: 'transparent',
                  }}
                />
              )}

              {col.map((card, cardIdx) => {
                const isSel =
                  selected?.source === 'tableau' &&
                  selected.col === colIdx &&
                  cardIdx >= selected.index;

                const cardPosStyle = {
                  position: 'absolute',
                  top: `calc(${cardIdx} * var(--solitaire-step))`,
                  left: 0,
                  width: '100%',
                  aspectRatio: '3 / 4',
                  zIndex: cardIdx + 1,
                };

                if (!card.faceUp) {
                  return (
                    <div key={card.id} style={cardPosStyle}>
                      <CardFace card={card} isSelected={false} />
                    </div>
                  );
                }

                return (
                  <button
                    key={card.id}
                    type="button"
                    onClick={() => {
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
                    }}
                    style={{
                      ...slotResetStyle,
                      ...cardPosStyle,
                    }}
                  >
                    <CardFace card={card} isSelected={isSel} />
                  </button>
                );
              })}
            </div>
          );
        })}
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
