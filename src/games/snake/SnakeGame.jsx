import { useState, useEffect, useRef, useCallback } from 'react';
import ResultModal from '../../components/ResultModal';
import {
  GRID_SIZE,
  CELL_SIZE,
  BOARD_PX,
  INITIAL_SNAKE,
  isOppositeDirection,
  getSpeedForScore,
  spawnFood,
  stepSnake,
} from './snakeEngine';

const HIGH_SCORE_KEY = 'gaming_arena_snake_highscore';

export default function SnakeGame() {
  const canvasRef = useRef(null);
  const dirRef = useRef({ x: 1, y: 0 });
  const nextDirRef = useRef({ x: 1, y: 0 });

  const [game, setGame] = useState(() => ({
    snake: INITIAL_SNAKE,
    food: spawnFood(INITIAL_SNAKE),
    score: 0,
  }));
  const [highScore, setHighScore] = useState(() => {
    return Number(localStorage.getItem(HIGH_SCORE_KEY)) || 0;
  });
  const [isNewBest, setIsNewBest] = useState(false);
  const [status, setStatus] = useState('READY'); // READY | PLAYING | PAUSED | OVER

  const resetGame = useCallback(() => {
    dirRef.current = { x: 1, y: 0 };
    nextDirRef.current = { x: 1, y: 0 };
    setGame({
      snake: INITIAL_SNAKE,
      food: spawnFood(INITIAL_SNAKE),
      score: 0,
    });
    setIsNewBest(false);
    setStatus('PLAYING');
  }, []);

  const changeDirection = useCallback((nx, ny) => {
    const candidate = { x: nx, y: ny };
    if (isOppositeDirection(dirRef.current, candidate)) return;
    nextDirRef.current = candidate;
    setStatus((prev) => (prev === 'READY' ? 'PLAYING' : prev));
  }, []);

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].includes(e.key)) {
        e.preventDefault();
      }
      if (e.key === 'ArrowUp' || e.key === 'w' || e.key === 'W') changeDirection(0, -1);
      else if (e.key === 'ArrowDown' || e.key === 's' || e.key === 'S') changeDirection(0, 1);
      else if (e.key === 'ArrowLeft' || e.key === 'a' || e.key === 'A') changeDirection(-1, 0);
      else if (e.key === 'ArrowRight' || e.key === 'd' || e.key === 'D') changeDirection(1, 0);
      else if (e.key === ' ') {
        setStatus((prev) =>
          prev === 'PLAYING' ? 'PAUSED' : prev === 'PAUSED' ? 'PLAYING' : prev
        );
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [changeDirection]);

  useEffect(() => {
    if (status !== 'PLAYING') return;

    const speed = getSpeedForScore(game.score);
    const interval = setInterval(() => {
      const dir = nextDirRef.current;
      dirRef.current = dir;

      setGame((prev) => {
        const result = stepSnake(prev, dir);
        if (result.gameOver) {
          setStatus('OVER');
          return prev;
        }
        if (result.ateFood && result.score > highScore) {
          setHighScore(result.score);
          setIsNewBest(true);
          localStorage.setItem(HIGH_SCORE_KEY, String(result.score));
        }
        return {
          snake: result.snake,
          food: result.food,
          score: result.score,
        };
      });
    }, speed);

    return () => clearInterval(interval);
  }, [status, game.score, highScore]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');

    ctx.fillStyle = '#0b1021';
    ctx.fillRect(0, 0, BOARD_PX, BOARD_PX);

    ctx.strokeStyle = '#162044';
    ctx.lineWidth = 1;
    for (let i = 0; i <= GRID_SIZE; i++) {
      ctx.beginPath();
      ctx.moveTo(i * CELL_SIZE, 0);
      ctx.lineTo(i * CELL_SIZE, BOARD_PX);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(0, i * CELL_SIZE);
      ctx.lineTo(BOARD_PX, i * CELL_SIZE);
      ctx.stroke();
    }

    if (game.food) {
      ctx.fillStyle = '#f43f5e';
      ctx.fillRect(
        game.food.x * CELL_SIZE + 2,
        game.food.y * CELL_SIZE + 2,
        CELL_SIZE - 4,
        CELL_SIZE - 4
      );
    }

    game.snake.forEach((seg, idx) => {
      ctx.fillStyle = idx === 0 ? '#facc15' : '#22c55e';
      ctx.fillRect(
        seg.x * CELL_SIZE + 1,
        seg.y * CELL_SIZE + 1,
        CELL_SIZE - 2,
        CELL_SIZE - 2
      );
    });
  }, [game]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '16px', width: '100%' }}>
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          width: '100%',
          maxWidth: `${BOARD_PX}px`,
          fontFamily: 'var(--font-pixel)',
          fontSize: '11px',
        }}
      >
        <span style={{ color: '#facc15' }}>SCORE: {game.score}</span>
        <span style={{ color: '#22d3ee' }}>BEST: {highScore}</span>
      </div>

      <div style={{ position: 'relative', border: '4px solid #facc15', lineHeight: 0 }}>
        <canvas
          ref={canvasRef}
          width={BOARD_PX}
          height={BOARD_PX}
          style={{ maxWidth: '100%', height: 'auto', display: 'block' }}
        />

        {(status === 'READY' || status === 'PAUSED') && (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              background: 'rgba(11, 16, 33, 0.82)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '16px',
              textAlign: 'center',
              padding: '16px',
            }}
          >
            <div style={{ fontFamily: 'var(--font-pixel)', fontSize: '16px', color: '#facc15' }}>
              {status === 'READY' ? 'PRESS START' : 'PAUSED'}
            </div>
            <button
              className="pixel-btn"
              style={{ width: 'auto', '--card-color': '#facc15' }}
              onClick={() => (status === 'PAUSED' ? setStatus('PLAYING') : resetGame())}
            >
              {status === 'PAUSED' ? 'RESUME' : 'START GAME'}
            </button>
          </div>
        )}
      </div>

      <div style={{ display: 'flex', gap: '12px' }}>
        {status === 'PLAYING' && (
          <button className="pixel-tab" onClick={() => setStatus('PAUSED')}>
            PAUSE
          </button>
        )}
        <button className="pixel-tab" onClick={resetGame}>
          RESTART
        </button>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(3, 52px)',
          gap: '6px',
          marginTop: '4px',
        }}
      >
        <div />
        <button className="pixel-tab" onClick={() => changeDirection(0, -1)}>▲</button>
        <div />
        <button className="pixel-tab" onClick={() => changeDirection(-1, 0)}>◀</button>
        <button className="pixel-tab" onClick={() => changeDirection(0, 1)}>▼</button>
        <button className="pixel-tab" onClick={() => changeDirection(1, 0)}>▶</button>
      </div>

      {status === 'OVER' && (
        <ResultModal
          type={isNewBest ? 'win' : 'lose'}
          title={isNewBest ? 'NEW HIGH SCORE!' : 'GAME OVER'}
          subtitle={`SCORE: ${game.score} • BEST: ${highScore}`}
          accentColor="#facc15"
          onPlayAgain={resetGame}
        />
      )}
    </div>
  );
}