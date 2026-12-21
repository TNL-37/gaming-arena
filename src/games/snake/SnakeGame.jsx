import { useState, useEffect, useRef, useCallback } from 'react';
import ResultModal from '../../components/ResultModal';
import { playSound } from '../../soundEngine';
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

function loadHighScore() {
  try {
    return Number(localStorage.getItem(HIGH_SCORE_KEY)) || 0;
  } catch {
    return 0;
  }
}

export default function SnakeGame({ onMatchEnd, onConsumeTicket }) {
  const canvasRef = useRef(null);
  const dirRef = useRef({ x: 1, y: 0 });
  const nextDirRef = useRef({ x: 1, y: 0 });
  const touchStartRef = useRef(null);

  const [game, setGame] = useState(() => ({
    snake: INITIAL_SNAKE,
    food: spawnFood(INITIAL_SNAKE),
    score: 0,
  }));
  const [highScore, setHighScore] = useState(() => loadHighScore());
  const [isNewBest, setIsNewBest] = useState(false);
  const [status, setStatus] = useState('READY'); // READY | PLAYING | PAUSED | OVER

  const gameRef = useRef(game);
  const highScoreRef = useRef(highScore);
  const isNewBestRef = useRef(false);
  const statusRef = useRef(status);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  const resetGame = useCallback(() => {
    if (onConsumeTicket && !onConsumeTicket('default')) return;
    dirRef.current = { x: 1, y: 0 };
    nextDirRef.current = { x: 1, y: 0 };
    const fresh = {
      snake: INITIAL_SNAKE,
      food: spawnFood(INITIAL_SNAKE),
      score: 0,
    };
    gameRef.current = fresh;
    isNewBestRef.current = false;
    statusRef.current = 'PLAYING';
    setGame(fresh);
    setIsNewBest(false);
    setStatus('PLAYING');
  }, [onConsumeTicket]);

  const changeDirection = useCallback(
    (nx, ny) => {
      if (statusRef.current === 'OVER' || statusRef.current === 'PAUSED') return;
      const candidate = { x: nx, y: ny };
      if (isOppositeDirection(dirRef.current, candidate)) return;
      if (statusRef.current === 'READY') {
        if (onConsumeTicket && !onConsumeTicket('default')) return;
        isNewBestRef.current = false;
        setIsNewBest(false);
        statusRef.current = 'PLAYING';
        setStatus('PLAYING');
      }
      nextDirRef.current = candidate;
    },
    [onConsumeTicket]
  );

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

      const result = stepSnake(gameRef.current, dir);
      if (result.gameOver) {
        statusRef.current = 'OVER';
        setStatus('OVER');
        const finalScore = result.score ?? gameRef.current.score; onMatchEnd?.(finalScore >= 100, finalScore);
        return;
      }
      if (result.ateFood) {
        playSound('capture');
      }
      if (result.ateFood && result.score > highScoreRef.current) {
        highScoreRef.current = result.score;
        isNewBestRef.current = true;
        setHighScore(result.score);
        setIsNewBest(true);
        try {
          localStorage.setItem(HIGH_SCORE_KEY, String(result.score));
        } catch {
          // Ignore storage errors
        }
      }
      const nextGame = {
        snake: result.snake,
        food: result.food,
        score: result.score,
      };
      gameRef.current = nextGame;
      setGame(nextGame);
    }, speed);

    return () => clearInterval(interval);
  }, [status, game.score, onMatchEnd]);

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

    if (Math.abs(dx) < 20 && Math.abs(dy) < 20) return;
    if (Math.abs(dx) > Math.abs(dy)) {
      changeDirection(dx > 0 ? 1 : -1, 0);
    } else {
      changeDirection(0, dy > 0 ? 1 : -1);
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
          maxWidth: `${BOARD_PX + 8}px`,
          fontFamily: 'var(--font-pixel)',
          fontSize: 'clamp(9px, 2.5vw, 11px)',
        }}
      >
        <span style={{ color: '#facc15' }}>SCORE: {game.score}</span>
        <span style={{ color: '#22d3ee' }}>BEST: {highScore}</span>
      </div>

      <div
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
        style={{
          position: 'relative',
          width: '100%',
          maxWidth: `${BOARD_PX + 8}px`,
          border: '4px solid #facc15',
          lineHeight: 0,
          touchAction: 'none',
        }}
      >
        <canvas
          ref={canvasRef}
          width={BOARD_PX}
          height={BOARD_PX}
          style={{ width: '100%', height: 'auto', display: 'block', touchAction: 'none' }}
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
            <div style={{ fontFamily: 'var(--font-pixel)', fontSize: 'clamp(12px, 4vw, 16px)', color: '#facc15' }}>
              {status === 'READY' ? 'PRESS START' : 'PAUSED'}
            </div>
            <button
              type="button"
              className="pixel-btn"
              style={{ width: 'auto', '--card-color': '#facc15', touchAction: 'manipulation' }}
              onClick={() => (status === 'PAUSED' ? setStatus('PLAYING') : resetGame())}
            >
              {status === 'PAUSED' ? 'RESUME' : 'START GAME'}
            </button>
          </div>
        )}
      </div>

      <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', justifyContent: 'center' }}>
        {status === 'PLAYING' && (
          <button
            type="button"
            className="pixel-tab"
            style={{ touchAction: 'manipulation' }}
            onClick={() => setStatus('PAUSED')}
          >
            PAUSE
          </button>
        )}
        <button
          type="button"
          className="pixel-tab"
          style={{ touchAction: 'manipulation' }}
          onClick={resetGame}
        >
          RESTART
        </button>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(3, 56px)',
          gap: '6px',
          marginTop: '4px',
        }}
      >
        <div />
        <button
          type="button"
          className="pixel-tab"
          style={{ padding: '12px 0', minHeight: '48px', touchAction: 'manipulation' }}
          onClick={() => changeDirection(0, -1)}
        >
          {'\u25B2'}
        </button>
        <div />
        <button
          type="button"
          className="pixel-tab"
          style={{ padding: '12px 0', minHeight: '48px', touchAction: 'manipulation' }}
          onClick={() => changeDirection(-1, 0)}
        >
          {'\u25C0'}
        </button>
        <button
          type="button"
          className="pixel-tab"
          style={{ padding: '12px 0', minHeight: '48px', touchAction: 'manipulation' }}
          onClick={() => changeDirection(0, 1)}
        >
          {'\u25BC'}
        </button>
        <button
          type="button"
          className="pixel-tab"
          style={{ padding: '12px 0', minHeight: '48px', touchAction: 'manipulation' }}
          onClick={() => changeDirection(1, 0)}
        >
          {'\u25B6'}
        </button>
      </div>

      {status === 'OVER' && (
        <ResultModal
          type={isNewBest || game.score >= 100 ? 'win' : 'lose'}
          title={isNewBest ? 'NEW HIGH SCORE!' : 'GAME OVER'}
          subtitle={`SCORE: ${game.score} \u2022 BEST: ${highScore}`}
          accentColor="#facc15"
          onPlayAgain={resetGame}
        />
      )}
    </div>
  );
}
