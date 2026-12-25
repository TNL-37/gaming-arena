import { createSeededRng } from '../../../supabase/functions/_shared/seededRng.js';
import { isGuestStorageMode } from '../../localMatchStorage';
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
  if (isGuestStorageMode()) return 0;
  try {
    return Number(localStorage.getItem(HIGH_SCORE_KEY)) || 0;
  } catch {
    return 0;
  }
}

export default function Game2048({ onMatchEnd, onStartSession }) {
  const [board, setBoard] = useState(() => initBoard());
  const [score, setScore] = useState(0);
  const [highScore, setHighScore] = useState(() => loadHighScore());
  const [status, setStatus] = useState('PLAYING'); // PLAYING | WON | OVER
  const [keepPlaying, setKeepPlaying] = useState(false);
  const pointerIdRef = useRef(null);
  const swipeOriginRef = useRef(null);
  const swipeConsumedRef = useRef(false);
  const didConsumeInitialRef = useRef(false);
  const startingRef = useRef(false);
  const rngRef = useRef(Math.random);
  const moveLogRef = useRef([]);

  // Consume the HomeHub entry ticket on first mount so mid-game RESTART charges properly
  const beginSeededGame = useCallback(async () => {
    if (startingRef.current) return;
    startingRef.current = true;
    try {
      moveLogRef.current = [];
      if (onStartSession) {
        const res = await onStartSession('default');
        if (!res?.ok) return;
        rngRef.current = res.seed ? createSeededRng(res.seed) : Math.random;
      } else {
        rngRef.current = Math.random;
      }
      setBoard(initBoard(rngRef.current));
      setScore(0);
      setStatus('PLAYING');
      setKeepPlaying(false);
    } finally {
      startingRef.current = false;
    }
  }, [onStartSession]);

  useEffect(() => {
    if (didConsumeInitialRef.current) return;
    didConsumeInitialRef.current = true;
    beginSeededGame();
  }, [beginSeededGame]);

  const resetGame = useCallback(() => {
    beginSeededGame();
  }, [beginSeededGame]);

  const handleMove = useCallback(
    (direction) => {
      if (status !== 'PLAYING' || startingRef.current) return;

      const { board: movedBoard, gained, moved } = moveBoard(board, direction);
      if (!moved) return;

      const dirChar = direction === 'left' ? 'L' : direction === 'right' ? 'R' : direction === 'up' ? 'U' : 'D';
      moveLogRef.current.push(dirChar);
      const withNewTile = addRandomTile(movedBoard, rngRef.current);
      const nextScore = score + gained;

      setBoard(withNewTile);
      setScore(nextScore);

      if (nextScore > highScore) {
        setHighScore(nextScore);
        try {
          if (!isGuestStorageMode()) localStorage.setItem(HIGH_SCORE_KEY, String(nextScore));
        } catch {
          // Ignore storage errors
        }
      }

      if (!keepPlaying && has2048(withNewTile)) {
        setStatus('WON');
        onMatchEnd?.(true, nextScore, { moves: moveLogRef.current.join('') });
      } else if (!canMove(withNewTile)) {
        setStatus('OVER');
        if (!keepPlaying) {
          onMatchEnd?.(false, nextScore, { moves: moveLogRef.current.join('') });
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

  const SWIPE_THRESHOLD_PX = 18;

  const onPointerDown = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.target instanceof Element && e.target.closest('button')) return;
    pointerIdRef.current = e.pointerId;
    swipeOriginRef.current = { x: e.clientX, y: e.clientY };
    swipeConsumedRef.current = false;
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // Ignore unsupported pointer capture
    }
  };

  const onPointerMove = (e) => {
    if (
      pointerIdRef.current !== e.pointerId ||
      !swipeOriginRef.current ||
      swipeConsumedRef.current
    ) {
      return;
    }
    const dx = e.clientX - swipeOriginRef.current.x;
    const dy = e.clientY - swipeOriginRef.current.y;
    if (Math.abs(dx) < SWIPE_THRESHOLD_PX && Math.abs(dy) < SWIPE_THRESHOLD_PX) return;

    swipeConsumedRef.current = true;
    if (Math.abs(dx) > Math.abs(dy)) {
      handleMove(dx > 0 ? 'right' : 'left');
    } else {
      handleMove(dy > 0 ? 'down' : 'up');
    }
  };

  const onPointerEnd = (e) => {
    if (pointerIdRef.current !== e.pointerId) return;
    try {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    } catch {
      // Ignore
    }
    pointerIdRef.current = null;
    swipeOriginRef.current = null;
    swipeConsumedRef.current = false;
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
        className="swipe-board"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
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

      <div
        className="swipe-hint"
        style={{
          fontFamily: 'var(--font-pixel)',
          fontSize: '8px',
          color: '#94a3b8',
          letterSpacing: '0.5px',
          textAlign: 'center',
        }}
      >
        SWIPE ON BOARD TO SLIDE
      </div>

      <div className="touch-dpad" style={{ gridTemplateColumns: 'repeat(3, 52px)', gap: '6px' }}>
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
