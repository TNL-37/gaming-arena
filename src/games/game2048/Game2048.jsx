import { useState, useEffect, useCallback, useRef } from 'react';
import ResultModal from '../../components/ResultModal';

const GRID_SIZE = 4;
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

function createEmptyBoard() {
  return Array.from({ length: GRID_SIZE }, () => Array(GRID_SIZE).fill(0));
}

function addRandomTile(board) {
  const empty = [];
  for (let r = 0; r < GRID_SIZE; r++) {
    for (let c = 0; c < GRID_SIZE; c++) {
      if (board[r][c] === 0) empty.push([r, c]);
    }
  }
  if (empty.length === 0) return board;
  const [r, c] = empty[Math.floor(Math.random() * empty.length)];
  const next = board.map((row) => [...row]);
  next[r][c] = Math.random() < 0.9 ? 2 : 4;
  return next;
}

function initBoard() {
  return addRandomTile(addRandomTile(createEmptyBoard()));
}

function slideAndMergeRow(row) {
  const nonZero = row.filter((v) => v !== 0);
  const merged = [];
  let gained = 0;

  for (let i = 0; i < nonZero.length; i++) {
    if (i + 1 < nonZero.length && nonZero[i] === nonZero[i + 1]) {
      const val = nonZero[i] * 2;
      merged.push(val);
      gained += val;
      i++;
    } else {
      merged.push(nonZero[i]);
    }
  }

  while (merged.length < GRID_SIZE) merged.push(0);
  return { row: merged, gained };
}

function rotateClockwise(board) {
  return board[0].map((_, c) => board.map((row) => row[c]).reverse());
}

function moveBoard(board, direction) {
  let rotated = board.map((r) => [...r]);
  const rotations = { left: 0, down: 1, right: 2, up: 3 }[direction];
  for (let i = 0; i < rotations; i++) rotated = rotateClockwise(rotated);

  let totalGained = 0;
  let moved = false;
  const next = rotated.map((row) => {
    const { row: newRow, gained } = slideAndMergeRow(row);
    totalGained += gained;
    if (newRow.some((val, idx) => val !== row[idx])) moved = true;
    return newRow;
  });

  let restored = next;
  for (let i = 0; i < (4 - rotations) % 4; i++) {
    restored = rotateClockwise(restored);
  }

  return { board: restored, gained: totalGained, moved };
}

function canMove(board) {
  for (let r = 0; r < GRID_SIZE; r++) {
    for (let c = 0; c < GRID_SIZE; c++) {
      if (board[r][c] === 0) return true;
      if (c + 1 < GRID_SIZE && board[r][c] === board[r][c + 1]) return true;
      if (r + 1 < GRID_SIZE && board[r][c] === board[r + 1][c]) return true;
    }
  }
  return false;
}

function has2048(board) {
  return board.some((row) => row.some((val) => val >= 2048));
}

export default function Game2048() {
  const [board, setBoard] = useState(initBoard);
  const [score, setScore] = useState(0);
  const [highScore, setHighScore] = useState(() => {
    return Number(localStorage.getItem(HIGH_SCORE_KEY)) || 0;
  });
  const [status, setStatus] = useState('PLAYING'); // PLAYING | WON | OVER
  const [keepPlaying, setKeepPlaying] = useState(false);
  const touchStartRef = useRef(null);

  const resetGame = useCallback(() => {
    setBoard(initBoard());
    setScore(0);
    setStatus('PLAYING');
    setKeepPlaying(false);
  }, []);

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
        localStorage.setItem(HIGH_SCORE_KEY, String(nextScore));
      }

      if (!keepPlaying && has2048(withNewTile)) {
        setStatus('WON');
      } else if (!canMove(withNewTile)) {
        setStatus('OVER');
      }
    },
    [board, score, highScore, status, keepPlaying]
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
          width: '100%',
          maxWidth: '380px',
          fontFamily: 'var(--font-pixel)',
          fontSize: '11px',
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
          gridTemplateColumns: 'repeat(4, 1fr)',
          gap: '10px',
          background: '#0b1021',
          border: '4px solid #f43f5e',
          padding: '12px',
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
                fontFamily: 'var(--font-pixel)',
                fontSize: val >= 1024 ? '14px' : val >= 128 ? '17px' : '20px',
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
        <button className="pixel-tab" onClick={() => handleMove('up')}>▲</button>
        <div />
        <button className="pixel-tab" onClick={() => handleMove('left')}>◀</button>
        <button className="pixel-tab" onClick={() => handleMove('down')}>▼</button>
        <button className="pixel-tab" onClick={() => handleMove('right')}>▶</button>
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
          subtitle={`FINAL SCORE: ${score} • BEST: ${highScore}`}
          accentColor="#f43f5e"
          onPlayAgain={resetGame}
        />
      )}
    </div>
  );
}