import { useState, useEffect, useCallback, useRef } from 'react';
import ResultModal from '../../components/ResultModal';
import {
  DIFFICULTIES,
  createEmptyGrid,
  placeMines,
  floodReveal,
  isBoardCleared,
} from './minesweeperEngine';

const NUM_COLORS = {
  1: '#22d3ee',
  2: '#22c55e',
  3: '#f43f5e',
  4: '#a855f7',
  5: '#facc15',
  6: '#ec4899',
  7: '#fb923c',
  8: '#e2e8f0',
};

export default function MinesweeperGame({ onMatchEnd, onConsumeTicket }) {
  const [difficulty, setDifficulty] = useState('EASY');
  const { rows, cols, mines, cellPx } = DIFFICULTIES[difficulty];

  const [grid, setGrid] = useState(() => createEmptyGrid(rows, cols));
  const [firstClick, setFirstClick] = useState(true);
  const [status, setStatus] = useState('READY'); // READY | PLAYING | WON | LOST
  const [flagMode, setFlagMode] = useState(false);
  const [seconds, setSeconds] = useState(0);

  const hasTicketRef = useRef(false);

  const boardMaxWidth = cols * cellPx + (cols - 1) * 2 + 16;
  const boardMinWidth = cols * 24 + (cols - 1) * 2 + 16;

  const resetGame = useCallback(
    (diffKey = difficulty) => {
      hasTicketRef.current = false;
      const cfg = DIFFICULTIES[diffKey];
      setDifficulty(diffKey);
      setGrid(createEmptyGrid(cfg.rows, cfg.cols));
      setFirstClick(true);
      setStatus('READY');
      setSeconds(0);
    },
    [difficulty]
  );

  useEffect(() => {
    if (status !== 'PLAYING') return;
    const id = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, [status]);

  const flagCount = grid.flat().filter((c) => c.isFlagged).length;
  const minesLeft = mines - flagCount;

  const toggleFlag = (r, c) => {
    if (status === 'WON' || status === 'LOST') return;
    if (grid[r][c].isRevealed) return;

    setGrid((prev) => {
      const next = prev.map((row) => row.map((cell) => ({ ...cell })));
      next[r][c].isFlagged = !next[r][c].isFlagged;
      return next;
    });
  };

  const handleCellClick = (r, c) => {
    if (status === 'WON' || status === 'LOST') return;
    if (flagMode) {
      toggleFlag(r, c);
      return;
    }

    let currentGrid = grid;
    if (firstClick) {
      if (!hasTicketRef.current) {
        if (onConsumeTicket && !onConsumeTicket(difficulty.toLowerCase())) return;
        hasTicketRef.current = true;
      }
      currentGrid = placeMines(rows, cols, mines, r, c);
      setFirstClick(false);
      setStatus('PLAYING');
    }

    const target = currentGrid[r][c];
    if (target.isRevealed || target.isFlagged) return;

    if (target.isMine) {
      const revealed = currentGrid.map((row) =>
        row.map((cell) => (cell.isMine ? { ...cell, isRevealed: true } : { ...cell }))
      );
      setGrid(revealed);
      setStatus('LOST');
      hasTicketRef.current = false;
      onMatchEnd?.(false);
      return;
    }

    const updated = floodReveal(currentGrid, r, c, rows, cols);
    setGrid(updated);

    if (isBoardCleared(updated)) {
      setStatus('WON');
      hasTicketRef.current = false;
      onMatchEnd?.(true);
    }
  };

  const handleRightClick = (e, r, c) => {
    e.preventDefault();
    toggleFlag(r, c);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '16px', width: '100%' }}>
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
        {Object.keys(DIFFICULTIES).map((key) => (
          <button
            key={key}
            className={`pixel-tab ${difficulty === key ? 'active' : ''}`}
            onClick={() => resetGame(key)}
          >
            {key}
          </button>
        ))}
      </div>

      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
          width: '100%',
          maxWidth: `${boardMaxWidth}px`,
          fontFamily: 'var(--font-pixel)',
          fontSize: 'clamp(9px, 2.5vw, 11px)',
        }}
      >
        <span style={{ color: '#f43f5e' }}>{'\u{1F4A3}'} {minesLeft}</span>
        <span style={{ color: '#22d3ee' }}>{'\u23F1'} {String(seconds).padStart(3, '0')}s</span>
      </div>

      <div
        style={{
          position: 'relative',
          width: '100%',
          maxWidth: '100%',
          overflowX: 'auto',
          WebkitOverflowScrolling: 'touch',
          paddingBottom: '4px',
        }}
      >
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
            width: `min(100%, ${boardMaxWidth}px)`,
            minWidth: `${boardMinWidth}px`,
            margin: '0 auto',
            background: '#0b1021',
            border: '4px solid #22d3ee',
            padding: '4px',
            gap: '2px',
          }}
        >
          {grid.map((row, r) =>
            row.map((cell, c) => {
              let content = '';
              let bg = '#1e2a54';
              let color = '#fff';

              if (cell.isRevealed) {
                bg = cell.isMine ? '#f43f5e' : '#0e1630';
                if (cell.isMine) {
                  content = '\u{1F4A3}';
                } else if (cell.adjacent > 0) {
                  content = cell.adjacent;
                  color = NUM_COLORS[cell.adjacent] || '#fff';
                }
              } else if (cell.isFlagged) {
                content = '\u{1F6A9}';
              }

              return (
                <button
                  key={`${r}-${c}`}
                  onClick={() => handleCellClick(r, c)}
                  onContextMenu={(e) => handleRightClick(e, r, c)}
                  style={{
                    width: '100%',
                    aspectRatio: '1 / 1',
                    minWidth: 0,
                    overflow: 'hidden',
                    background: bg,
                    color,
                    border: cell.isRevealed
                      ? '1px solid #162044'
                      : '2px outset #3b5296',
                    fontFamily: 'var(--font-pixel)',
                    fontSize: `clamp(9px, 2.5vw, ${cellPx <= 26 ? '10px' : '12px'})`,
                    lineHeight: 1,
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: 0,
                    userSelect: 'none',
                    WebkitTouchCallout: 'none',
                    touchAction: 'manipulation',
                  }}
                >
                  {content}
                </button>
              );
            })
          )}
        </div>
      </div>

      <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', justifyContent: 'center' }}>
        <button
          className={`pixel-tab ${flagMode ? 'active' : ''}`}
          onClick={() => setFlagMode((f) => !f)}
        >
          {flagMode ? '\u{1F6A9} FLAG MODE: ON' : '\u26CF\uFE0F DIG MODE'}
        </button>
        <button className="pixel-tab" onClick={() => resetGame(difficulty)}>
          RESTART
        </button>
      </div>

      {(status === 'WON' || status === 'LOST') && (
        <ResultModal
          type={status === 'WON' ? 'win' : 'lose'}
          title={status === 'WON' ? 'FIELD CLEARED!' : 'BOOM! GAME OVER'}
          subtitle={`TIME: ${seconds}s \u2022 MODE: ${difficulty}`}
          accentColor="#22d3ee"
          onPlayAgain={() => resetGame(difficulty)}
        />
      )}
    </div>
  );
}
