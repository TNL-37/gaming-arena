import { encodeDirectionRle } from '../../../supabase/functions/_shared/seededRng.js';
import { makeTrackedRng, createCloudStateSaver } from '../../cloudSave';
import { isGuestStorageMode } from '../../localMatchStorage';
import { useState, useEffect, useRef, useCallback } from 'react';
import ResultModal from '../../components/ResultModal';
import { playSound } from '../../soundEngine';
import {
  GRID_SIZE,
  CELL_SIZE,
  BOARD_PX,
  INITIAL_SNAKE,
  SNAKE_MODES,
  isOppositeDirection,
  getSpeedForScore,
  spawnFood,
  stepSnake,
} from './snakeEngine';

const LEGACY_HIGH_SCORE_KEY = 'gaming_arena_snake_highscore';
const BEST_SCORES_KEY = 'gaming_arena_snake_best_scores_v1';
const BEST_TIMES_KEY = 'gaming_arena_snake_best_times_v1';

function loadBestScores() {
  const empty = { EASY: 0, MEDIUM: 0, HARD: 0 };
  if (isGuestStorageMode()) return empty;
  try {
    const raw = localStorage.getItem(BEST_SCORES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        for (const key of Object.keys(SNAKE_MODES)) {
          const val = Number(parsed[key]);
          if (Number.isFinite(val) && val >= 0) empty[key] = val;
        }
        return empty;
      }
    }
    const legacy = Number(localStorage.getItem(LEGACY_HIGH_SCORE_KEY));
    if (Number.isFinite(legacy) && legacy > 0) {
      empty.MEDIUM = legacy;
    }
    return empty;
  } catch {
    return empty;
  }
}

function loadBestTimes() {
  const empty = { EASY: null, MEDIUM: null, HARD: null };
  if (isGuestStorageMode()) return empty;
  try {
    const raw = localStorage.getItem(BEST_TIMES_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return empty;
    for (const key of Object.keys(SNAKE_MODES)) {
      const val = parsed[key];
      if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
        empty[key] = val;
      }
    }
    return empty;
  } catch {
    return empty;
  }
}

function saveBestMap(key, map) {
  if (isGuestStorageMode()) return;
  try {
    localStorage.setItem(key, JSON.stringify(map));
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

function formatBestTime(val) {
  return val === null || val === undefined ? '--' : `${String(val).padStart(3, '0')}s`;
}

export default function SnakeGame({ onMatchEnd, onStartSession, onSoloServerAction = null, isGuest = false, resumeData = null }) {
  const canvasRef = useRef(null);
  const initCs = resumeData?.ticketId ? (resumeData.clientState || null) : null;
  const initHasSave = Boolean(
    initCs &&
    initCs.game &&
    Array.isArray(initCs.game.snake) &&
    initCs.game.snake.length > 0 &&
    initCs.game.food
  );
  const initMode = initHasSave && SNAKE_MODES[initCs.mode] ? initCs.mode : 'MEDIUM';
  const initDir = initHasSave && initCs.dir ? initCs.dir : { x: 1, y: 0 };
  const initNextDir = initHasSave && initCs.nextDir ? initCs.nextDir : initDir;
  const initSeconds = initHasSave ? Math.max(0, Math.floor(Number(initCs.seconds) || 0)) : 0;
  const initDirLog = initHasSave && typeof initCs.dirLog === 'string' ? Array.from(initCs.dirLog) : [];
  const initSeed = resumeData?.resumeState?.seed || null;
  const initRngCalls = initHasSave ? Math.max(0, Math.floor(Number(initCs.rngCalls) || 0)) : 0;

  const dirRef = useRef(initDir);
  const nextDirRef = useRef(initNextDir);
  const pointerIdRef = useRef(null);
  const swipeOriginRef = useRef(null);

  const [mode, setMode] = useState(() => initMode);
  const [game, setGame] = useState(() =>
    initHasSave
      ? initCs.game
      : {
          snake: INITIAL_SNAKE,
          food: spawnFood(INITIAL_SNAKE),
          score: 0,
        }
  );
  const [bestScores, setBestScores] = useState(() => loadBestScores());
  const [bestTimes, setBestTimes] = useState(() => loadBestTimes());
  const [seconds, setSeconds] = useState(() => initSeconds);
  const [isNewBest, setIsNewBest] = useState(false);
  const [isNewBestTime, setIsNewBestTime] = useState(false);
  const [status, setStatus] = useState(() => (initHasSave ? 'PAUSED' : 'READY')); // READY | PLAYING | PAUSED | OVER

  const modeRef = useRef(mode);
  const gameRef = useRef(game);
  const bestScoresRef = useRef(bestScores);
  const bestTimesRef = useRef(bestTimes);
  const secondsRef = useRef(initSeconds);
  const isNewBestRef = useRef(false);
  const isNewBestTimeRef = useRef(false);
  const statusRef = useRef(status);
  const rngRef = useRef(Math.random);
  const rngCallsRef = useRef(initRngCalls);
  const ticketIdRef = useRef(initHasSave ? resumeData.ticketId : null);
  const dirLogRef = useRef(initDirLog);
  const startingRef = useRef(false);
  const saverRef = useRef(null);
  const hydratedRngRef = useRef(false);

  useEffect(() => {
    if (hydratedRngRef.current) return;
    hydratedRngRef.current = true;
    if (initHasSave && initSeed) {
      rngRef.current = makeTrackedRng(initSeed, initRngCalls, rngCallsRef);
    }
  }, [initHasSave, initSeed, initRngCalls]);

  useEffect(() => {
    const saver = createCloudStateSaver(
      isGuest ? null : onSoloServerAction,
      () => ticketIdRef.current,
      { debounceMs: 500 }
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

  const highScore = bestScores[mode] || 0;
  const currentBestTime = bestTimes[mode] ?? null;

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  useEffect(() => {
    secondsRef.current = seconds;
  }, [seconds]);

  useEffect(() => {
    if (status !== 'PLAYING') return;
    const id = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, [status]);

  const selectMode = useCallback((nextMode) => {
    if (!SNAKE_MODES[nextMode]) return;
    dirRef.current = { x: 1, y: 0 };
    nextDirRef.current = { x: 1, y: 0 };
    const fresh = {
      snake: INITIAL_SNAKE,
      food: spawnFood(INITIAL_SNAKE),
      score: 0,
    };
    modeRef.current = nextMode;
    gameRef.current = fresh;
    secondsRef.current = 0;
    isNewBestRef.current = false;
    isNewBestTimeRef.current = false;
    statusRef.current = 'READY';
    setMode(nextMode);
    setGame(fresh);
    setSeconds(0);
    setIsNewBest(false);
    setIsNewBestTime(false);
    setStatus('READY');
  }, []);

  const beginSeededSnake = useCallback(async (initialCandidate = { x: 1, y: 0 }) => {
    if (startingRef.current) return;
    startingRef.current = true;
    try {
      let rng = Math.random;
      saverRef.current?.reset();
      ticketIdRef.current = null;
      rngCallsRef.current = 0;
      if (onStartSession) {
        const res = await onStartSession('default');
        if (!res?.ok) return;
        ticketIdRef.current = res.ticketId || null;
        if (res.seed) rng = makeTrackedRng(res.seed, 0, rngCallsRef);
      }
      rngRef.current = rng;
      dirLogRef.current = [];
      dirRef.current = { x: 1, y: 0 };
      nextDirRef.current = initialCandidate;
      const fresh = {
        snake: INITIAL_SNAKE,
        food: spawnFood(INITIAL_SNAKE, rng),
        score: 0,
      };
      gameRef.current = fresh;
      secondsRef.current = 0;
      isNewBestRef.current = false;
      isNewBestTimeRef.current = false;
      statusRef.current = 'PLAYING';
      setGame(fresh);
      setSeconds(0);
      setIsNewBest(false);
      setIsNewBestTime(false);
      setStatus('PLAYING');
    } finally {
      startingRef.current = false;
    }
  }, [onStartSession]);

  const resetGame = useCallback(() => {
    beginSeededSnake({ x: 1, y: 0 });
  }, [beginSeededSnake]);

  const changeDirection = useCallback(
    (nx, ny) => {
      if (statusRef.current === 'OVER' || statusRef.current === 'PAUSED') return;
      const candidate = { x: nx, y: ny };
      if (isOppositeDirection(dirRef.current, candidate)) return;
      if (statusRef.current === 'READY') {
        beginSeededSnake(candidate);
        return;
      }
      nextDirRef.current = candidate;
    },
    [beginSeededSnake]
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
        if (statusRef.current === 'PLAYING') saverRef.current?.flush();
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

    const speed = getSpeedForScore(game.score, mode);
    const interval = setInterval(() => {
      const dir = nextDirRef.current;
      dirRef.current = dir;
      const curMode = modeRef.current;

      const dirCh = dir.y < 0 ? 'U' : dir.y > 0 ? 'D' : dir.x < 0 ? 'L' : 'R';
      dirLogRef.current.push(dirCh);
      const result = stepSnake(gameRef.current, dir, rngRef.current);
      if (result.ateFood) {
        playSound('capture');
      }
      if (result.ateFood && result.score > (bestScoresRef.current[curMode] || 0)) {
        const nextBestScores = { ...bestScoresRef.current, [curMode]: result.score };
        bestScoresRef.current = nextBestScores;
        isNewBestRef.current = true;
        setBestScores(nextBestScores);
        setIsNewBest(true);
        saveBestMap(BEST_SCORES_KEY, nextBestScores);
      }
      if (result.gameOver) {
        statusRef.current = 'OVER';
        const finalScore = result.score ?? gameRef.current.score;
        const finalSeconds = secondsRef.current;
        const prevBestTime = bestTimesRef.current[curMode];
        if (finalSeconds > 0 && (prevBestTime === null || finalSeconds > prevBestTime)) {
          const nextBestTimes = { ...bestTimesRef.current, [curMode]: finalSeconds };
          bestTimesRef.current = nextBestTimes;
          isNewBestTimeRef.current = true;
          setBestTimes(nextBestTimes);
          setIsNewBestTime(true);
          saveBestMap(BEST_TIMES_KEY, nextBestTimes);
        }
        saverRef.current?.reset();
        ticketIdRef.current = null;
        setStatus('OVER');
        onMatchEnd?.(finalScore >= 100, finalScore, { rle: encodeDirectionRle(dirLogRef.current) });
        return;
      }
      const nextGame = {
        snake: result.snake,
        food: result.food,
        score: result.score,
      };
      gameRef.current = nextGame;
      setGame(nextGame);
      if (ticketIdRef.current) {
        saverRef.current?.schedule({
          mode: curMode,
          game: nextGame,
          dir: dirRef.current,
          nextDir: nextDirRef.current,
          seconds: secondsRef.current,
          dirLog: dirLogRef.current.join(''),
          rngCalls: rngCallsRef.current,
        });
      }
    }, speed);

    return () => clearInterval(interval);
  }, [status, game.score, mode, onMatchEnd]);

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

  const SWIPE_STEP_PX = 16;

  const onPointerDown = (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.target instanceof Element && e.target.closest('button')) return;
    pointerIdRef.current = e.pointerId;
    swipeOriginRef.current = { x: e.clientX, y: e.clientY };
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // Ignore unsupported pointer capture
    }
  };

  const onPointerMove = (e) => {
    if (pointerIdRef.current !== e.pointerId || !swipeOriginRef.current) return;
    const dx = e.clientX - swipeOriginRef.current.x;
    const dy = e.clientY - swipeOriginRef.current.y;
    if (Math.abs(dx) < SWIPE_STEP_PX && Math.abs(dy) < SWIPE_STEP_PX) return;

    if (Math.abs(dx) > Math.abs(dy)) {
      changeDirection(dx > 0 ? 1 : -1, 0);
    } else {
      changeDirection(0, dy > 0 ? 1 : -1);
    }
    swipeOriginRef.current = { x: e.clientX, y: e.clientY };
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
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '16px', width: '100%' }}>
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
        {Object.keys(SNAKE_MODES).map((key) => (
          <button
            key={key}
            type="button"
            className={`pixel-tab ${mode === key ? 'active' : ''}`}
            onClick={() => selectMode(key)}
          >
            {key}
          </button>
        ))}
      </div>

      <div className="game-auto-layout">
      <div className="game-hud-top">
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: '6px',
          width: '100%',
          maxWidth: '100%',
          fontFamily: 'var(--font-pixel)',
          fontSize: 'clamp(8px, 2.2vw, 10px)',
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
          <span style={{ color: '#facc15' }}>SCORE: {game.score}</span>
          <span style={{ color: '#22d3ee' }}>BEST: {highScore}</span>
        </div>
        <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
          <span style={{ color: '#a855f7' }}>{'\u23F1'} TIME: {String(seconds).padStart(3, '0')}s</span>
          <span style={{ color: '#22c55e' }}>BEST TIME: {formatBestTime(currentBestTime)}</span>
        </div>
      </div>

      </div>

      <div className="game-board-slot">
      <div
        className="swipe-board game-board-frame"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        style={{
          position: 'relative',
          width: '100%',
          border: '4px solid #facc15',
          lineHeight: 0,
          touchAction: 'none',
        }}
      >
        <canvas
          ref={canvasRef}
          width={BOARD_PX}
          height={BOARD_PX}
          style={{ width: '100%', height: 'auto', display: 'block', imageRendering: 'pixelated', touchAction: 'none' }}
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
      </div>

      <div className="game-hud-bottom">
      <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', justifyContent: 'center' }}>
        {status === 'PLAYING' && (
          <button
            type="button"
            className="pixel-tab"
            style={{ touchAction: 'manipulation' }}
            onClick={() => { saverRef.current?.flush(); setStatus('PAUSED'); }}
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
        className="swipe-hint"
        style={{
          fontFamily: 'var(--font-pixel)',
          fontSize: '8px',
          color: '#94a3b8',
          letterSpacing: '0.5px',
          textAlign: 'center',
        }}
      >
        SWIPE ON BOARD TO STEER
      </div>

      <div
        className="touch-dpad"
        style={{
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
      </div>
      </div>

      {status === 'OVER' && (
        <ResultModal
          type={isNewBest || game.score >= 100 ? 'win' : 'lose'}
          title={isNewBest ? 'NEW HIGH SCORE!' : isNewBestTime ? 'NEW BEST TIME!' : 'GAME OVER'}
          subtitle={`MODE: ${mode} \u2022 SCORE: ${game.score} (BEST ${highScore}) \u2022 TIME: ${seconds}s (BEST ${formatBestTime(currentBestTime)})`}
          accentColor="#facc15"
          onPlayAgain={resetGame}
        />
      )}
    </div>
  );
}
