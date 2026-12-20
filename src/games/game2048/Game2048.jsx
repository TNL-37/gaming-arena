import { useState, useEffect, useCallback, useRef } from 'react';
import ResultModal from '../../components/ResultModal';
import {
  initBoard,
  addRandomTile,
  moveBoard,
  canMove,
  has2048,
} from './game2048Engine';

const HIGH_SCORE_KEY = 'gaming_arena_2048_highscore';

const TILE_COLORS = {
  0: { bg: '#0e1630', text: 'transparent' },
  2: { bg: '#1e293b', text: '#f8fafc' },
  4: { bg: '#334155', text: '#f8fafc' },
  8: { bg: '#f97316', text: '#0b1021' },
  16: { bg: '#fb923c', text: '#0b1021' },
  32: { bg: '#f43f5e', text: '#ffffff' },
  64: { bg: '#e11d48', text: '#ffffff' },
  128: { bg: '#facc15', text: '#0b1021' },
  256: { bg: '#eab308', text: '#0b1021' },
  512: { bg: '#22c55e', text: '#0b1021' },
  1024: { bg: '#22d3ee', text: '#0b1021' },
  2048: { bg: '#a855f7', text: '#ffffff' },
};

function loadHighScore() {
  try {
    return Number(localStorage.getItem(HIGH_SCORE_KEY)) || 0;
  } catch {
    return 0;
  }
}

export default function Game2048({ onMatchEnd, onConsumeTicket }) {
  const [board, setBoard] = useState(() => initBoard());
  const [score, setScore] = useState(0);
  const [highScore, setHighScore] = useState(() => loadHighScore());
  const [status, setStatus] = useState('PLAYING'); // PLAYING | WON | OVER
  const [keepPlaying, setKeepPlaying] = useState(false);
  const touchStartRef = useRef(null);
  const didConsumeInitialRef = useRef(false);

  // Consume the HomeHub entry ticket on first mount so mid-game RESTART charges properly
  useEffect(() => {
    if (didConsumeInitialRef.current) return;
    didConsumeInitialRef.current = true;
    onConsumeTicket?.('default');
  }, [onConsumeTicket]);

  const resetGame = useCallback(() => {
    if (onConsumeTicket && !onConsumeTicket('default')) return;
    setBoard(initBoard());
    setScore(0);
    setStatus('PLAYING');
    setKeepPlaying(false);
  }, [onConsumeTicket]);

  const handleMove = useCallback(
    (direction) => {
      if (status !== 'PLAYING') return;

      const { board: movedBoard, gained, moved } = moveBoard(board, direction);
      if (!moved) return;

      const withNewTile = addRandomTile(movedBoard);
      const nextScore = score + gained;

      setBoard(withNewTile);
      setScore(nextScore);

      if (nextScore > highScore) {
        setHighScore(nextScore);
        try {
          localStorage.setItem(HIGH_SCORE_KEY, String(nextScore));
        } catch {
          // Ignore storage errors
        }
      }

      if (!keepPlaying && has2048(withNewTile)) {
        setStatus('WON');
        onMatchEnd?.(true, nextScore);
      } else if (!canMove(withNewTile)) {
        setStatus('OVER');
        if (!keepPlaying) {
          onMatchEnd?.(false, nextScore);
        }
      }
    },
    [board, score, highScore, status, keepPlaying, onMatchEnd]
  );

  useEffect(() => {
    const onKeyDown = (e) => {
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
        e.preventDefault();
      }
      if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') handleMove('left');
      else if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') handleMove('right');
      else if (e.key === 'ArrowUp' || e.key === 'w' || e.key === 'W') handleMove('up');
      else if (e.key === 'ArrowDown' || e.key === 's' || e.key === 'S') handleMove('down');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleMove]);

  const onTouchStart = (e) => {
    const t = e.touches[0];
    touchStartRef.current = { x: t.clientX, y: t.clientY };
  };

  const onTouchEnd = (e) => {
    if (!touchStartRef.current) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - touchStartRef.current.x;
    const dy = t.clientY - touchStartRef.current.y;
    touchStartRef.current = null;

    if (Math.abs(dx) < 25 && Math.abs(dy) < 25) return;
    if (Math.abs(dx) > Math.abs(dy)) {
      handleMove(dx > 0 ? 'right' : 'left');
    } else {
      handleMove(dy > 0 ? 'down' : 'up');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '16px', width: '100%' }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '8px',
          width: '100%',
          maxWidth: '380px',
          fontFamily: 'var(--font-pixel)',
          fontSize: 'clamp(9px, 2.5vw, 11px)',
        }}
      >
        <span style={{ color: '#f43f5e' }}>SCORE: {score}</span>
        <span style={{ color: '#facc15' }}>BEST: {highScore}</span>
      </div>

      <div
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
        style={{
          position: 'relative',
          display: 'grid',
          gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
          gap: 'clamp(6px, 2vw, 10px)',
          background: '#0b1021',
          border: '4px solid #f43f5e',
          padding: 'clamp(6px, 2.5vw, 12px)',
          width: '100%',
          maxWidth: '380px',
          aspectRatio: '1 / 1',
          touchAction: 'none',
        }}
      >
        {board.flat().map((val, idx) => {
          const style = TILE_COLORS[val] || { bg: '#ec4899', text: '#ffffff' };
          return (
            <div
              key={idx}
              style={{
                background: style.bg,
                color: style.text,
                border: val ? '3px solid #000' : '2px solid #1e2a54',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                minWidth: 0,
                minHeight: 0,
                overflow: 'hidden',
                fontFamily: 'var(--font-pixel)',
                fontSize:
                  val >= 1024
                    ? 'clamp(9px, 3vw, 14px)'
                    : val >= 128
                      ? 'clamp(11px, 3.8vw, 17px)'
                      : 'clamp(14px, 4.5vw, 20px)',
                userSelect: 'none',
              }}
            >
              {val !== 0 ? val : ''}
            </div>
          );
        })}
      </div>

      <button className="pixel-tab" onClick={resetGame}>
        RESTART
      </button>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 52px)', gap: '6px' }}>
        <div />
        <button
          className="pixel-tab"
          style={{ padding: '10px 0', minHeight: '44px', touchAction: 'manipulation' }}
          onClick={() => handleMove('up')}
        >
          {'\u25B2'}
        </button>
        <div />
        <button
          className="pixel-tab"
          style={{ padding: '10px 0', minHeight: '44px', touchAction: 'manipulation' }}
          onClick={() => handleMove('left')}
        >
          {'\u25C0'}
        </button>
        <button
          className="pixel-tab"
          style={{ padding: '10px 0', minHeight: '44px', touchAction: 'manipulation' }}
          onClick={() => handleMove('down')}
        >
          {'\u25BC'}
        </button>
        <button
          className="pixel-tab"
          style={{ padding: '10px 0', minHeight: '44px', touchAction: 'manipulation' }}
          onClick={() => handleMove('right')}
        >
          {'\u25B6'}
        </button>
      </div>

      {status === 'WON' && (
        <ResultModal
          type="win"
          title="YOU REACHED 2048!"
          subtitle={`SCORE: ${score}`}
          accentColor="#22c55e"
          onPlayAgain={resetGame}
          secondaryLabel="KEEP PLAYING"
          onSecondary={() => {
            setKeepPlaying(true);
            setStatus('PLAYING');
          }}
        />
      )}

      {status === 'OVER' && (
        <ResultModal
          type="lose"
          title="GAME OVER"
          subtitle={`FINAL SCORE: ${score} \u2022 BEST: ${highScore}`}
          accentColor="#f43f5e"
          onPlayAgain={resetGame}
        />
      )}
    </div>
  );
}
