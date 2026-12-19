import { useState, useEffect, useRef, useCallback } from 'react';

const GRID_SIZE = 20;
const CELL_SIZE = 20;
const BOARD_PX = GRID_SIZE * CELL_SIZE;
const INITIAL_SPEED = 130;
const HIGH_SCORE_KEY = 'gaming_arena_snake_highscore';

const INITIAL_SNAKE = [
  { x: 10, y: 10 },
  { x: 9, y: 10 },
  { x: 8, y: 10 },
];

function spawnFood(snake) {
  while (true) {
    const pos = {
      x: Math.floor(Math.random() * GRID_SIZE),
      y: Math.floor(Math.random() * GRID_SIZE),
    };
    const onSnake = snake.some((seg) => seg.x === pos.x && seg.y === pos.y);
    if (!onSnake) return pos;
  }
}

export default function SnakeGame() {
  const canvasRef = useRef(null);
  const dirRef = useRef({ x: 1, y: 0 });
  const nextDirRef = useRef({ x: 1, y: 0 });

  const [snake, setSnake] = useState(INITIAL_SNAKE);
  const [food, setFood] = useState(() => spawnFood(INITIAL_SNAKE));
  const [score, setScore] = useState(0);
  const [highScore, setHighScore] = useState(() => {
    return Number(localStorage.getItem(HIGH_SCORE_KEY)) || 0;
  });
  const [status, setStatus] = useState('READY'); // READY | PLAYING | PAUSED | OVER

  const resetGame = useCallback(() => {
    dirRef.current = { x: 1, y: 0 };
    nextDirRef.current = { x: 1, y: 0 };
    setSnake(INITIAL_SNAKE);
    setFood(spawnFood(INITIAL_SNAKE));
    setScore(0);
    setStatus('PLAYING');
  }, []);

  const changeDirection = useCallback((nx, ny) => {
    const cur = dirRef.current;
    // Prevent reversing directly into yourself
    if (cur.x + nx === 0 && cur.y + ny === 0) return;
    nextDirRef.current = { x: nx, y: ny };
    setStatus((prev) => (prev === 'READY' ? 'PLAYING' : prev));
  }, []);

  // Keyboard controls (Arrow keys + WASD + Space to pause)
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

  // Game loop
  useEffect(() => {
    if (status !== 'PLAYING') return;

    const speed = Math.max(65, INITIAL_SPEED - Math.floor(score / 50) * 8);
    const interval = setInterval(() => {
      setSnake((prevSnake) => {
        const dir = nextDirRef.current;
        dirRef.current = dir;
        const head = {
          x: prevSnake[0].x + dir.x,
          y: prevSnake[0].y + dir.y,
        };

        // Wall collision
        if (
          head.x < 0 ||
          head.x >= GRID_SIZE ||
          head.y < 0 ||
          head.y >= GRID_SIZE
        ) {
          setStatus('OVER');
          return prevSnake;
        }

        // Self collision
        if (prevSnake.some((seg) => seg.x === head.x && seg.y === head.y)) {
          setStatus('OVER');
          return prevSnake;
        }

        const nextSnake = [head, ...prevSnake];

        // Eat food
        if (head.x === food.x && head.y === food.y) {
          setScore((s) => {
            const updated = s + 10;
            if (updated > highScore) {
              setHighScore(updated);
              localStorage.setItem(HIGH_SCORE_KEY, String(updated));
            }
            return updated;
          });
          setFood(spawnFood(nextSnake));
        } else {
          nextSnake.pop();
        }

        return nextSnake;
      });
    }, speed);

    return () => clearInterval(interval);
  }, [status, food, score, highScore]);

  // Draw on Canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');

    // Background
    ctx.fillStyle = '#0b1021';
    ctx.fillRect(0, 0, BOARD_PX, BOARD_PX);

    // Subtle retro grid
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

    // Food (red pixel apple)
    ctx.fillStyle = '#f43f5e';
    ctx.fillRect(
      food.x * CELL_SIZE + 2,
      food.y * CELL_SIZE + 2,
      CELL_SIZE - 4,
      CELL_SIZE - 4
    );

    // Snake
    snake.forEach((seg, idx) => {
      ctx.fillStyle = idx === 0 ? '#facc15' : '#22c55e';
      ctx.fillRect(
        seg.x * CELL_SIZE + 1,
        seg.y * CELL_SIZE + 1,
        CELL_SIZE - 2,
        CELL_SIZE - 2
      );
    });
  }, [snake, food]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '16px', width: '100%' }}>
      {/* Scoreboard */}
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
        <span style={{ color: '#facc15' }}>SCORE: {score}</span>
        <span style={{ color: '#22d3ee' }}>BEST: {highScore}</span>
      </div>

      {/* Canvas Wrapper */}
      <div style={{ position: 'relative', border: '4px solid #facc15', lineHeight: 0 }}>
        <canvas
          ref={canvasRef}
          width={BOARD_PX}
          height={BOARD_PX}
          style={{ maxWidth: '100%', height: 'auto', display: 'block' }}
        />

        {status !== 'PLAYING' && (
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
            <div
              style={{
                fontFamily: 'var(--font-pixel)',
                fontSize: '16px',
                color: status === 'OVER' ? '#f43f5e' : '#facc15',
              }}
            >
              {status === 'READY' && 'PRESS START'}
              {status === 'PAUSED' && 'PAUSED'}
              {status === 'OVER' && 'GAME OVER'}
            </div>
            <button
              className="pixel-btn"
              style={{ width: 'auto', '--card-color': '#facc15' }}
              onClick={() =>
                status === 'PAUSED' ? setStatus('PLAYING') : resetGame()
              }
            >
              {status === 'PAUSED' ? 'RESUME' : status === 'OVER' ? 'PLAY AGAIN' : 'START GAME'}
            </button>
          </div>
        )}
      </div>

      {/* Action + Mobile D-Pad */}
      <div style={{ display: 'flex', gap: '12px' }}>
        {status === 'PLAYING' && (
          <button
            className="pixel-tab"
            onClick={() => setStatus('PAUSED')}
          >
            PAUSE
          </button>
        )}
        <button className="pixel-tab" onClick={resetGame}>
          RESTART
        </button>
      </div>

      {/* Touch D-Pad for Mobile */}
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
    </div>
  );
}