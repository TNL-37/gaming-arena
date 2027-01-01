import { makeTrackedRng, createCloudStateSaver } from '../../cloudSave';
import { isGuestStorageMode } from '../../localMatchStorage';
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

const BEST_TIMES_KEY = 'gaming_arena_minesweeper_best_times_v1';

function loadBestTimes() {
  const empty = { EASY: null, MEDIUM: null, HARD: null };
  if (isGuestStorageMode()) return empty;
  try {
    const raw = localStorage.getItem(BEST_TIMES_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return empty;
    for (const key of Object.keys(DIFFICULTIES)) {
      const val = parsed[key];
      if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
        empty[key] = val;
      }
    }
    return empty;
  } catch {
    return empty;
  }
}

function saveBestTimes(times) {
  if (isGuestStorageMode()) return;
  try {
    localStorage.setItem(BEST_TIMES_KEY, JSON.stringify(times));
  } catch {
    // Ignore storage quota or privacy-mode errors
  }
}

function formatBestTime(val) {
  return val === null || val === undefined ? '--' : `${String(val).padStart(3, '0')}s`;
}

function buildMinesweeperResumeGrid(diffKey, seed, safeR, safeC, actions) {
  const cfg = DIFFICULTIES[diffKey] || DIFFICULTIES.EASY;
  let g = placeMines(cfg.rows, cfg.cols, cfg.mines, safeR, safeC, makeTrackedRng(seed));
  if (Array.isArray(actions)) {
    for (const act of actions) {
      if (!Array.isArray(act) || act.length < 3) continue;
      const [op, ar, ac] = act;
      if (!Number.isInteger(ar) || !Number.isInteger(ac)) continue;
      if (ar < 0 || ar >= cfg.rows || ac < 0 || ac >= cfg.cols) continue;
      if (op === 'f') {
        if (!g[ar][ac].isRevealed) {
          g = g.map((row, ri) =>
            ri === ar
              ? row.map((cell, ci) => (ci === ac ? { ...cell, isFlagged: !cell.isFlagged } : cell))
              : row
          );
        }
      } else if (op === 'r') {
        if (!g[ar][ac].isRevealed && !g[ar][ac].isFlagged && !g[ar][ac].isMine) {
          g = floodReveal(g, ar, ac, cfg.rows, cfg.cols);
        }
      }
    }
  }
  return g;
}

export default function MinesweeperGame({ onMatchEnd, onStartSession, onSoloServerAction = null, isGuest = false, resumeData = null }) {
  const initCs = resumeData?.ticketId ? (resumeData.clientState || null) : null;
  const initRs = resumeData?.ticketId ? (resumeData.resumeState || null) : null;
  const rawInitDiff = String(initCs?.difficulty || resumeData?.mode || 'EASY').toUpperCase();
  const initDiff = DIFFICULTIES[rawInitDiff] ? rawInitDiff : 'EASY';
  const initSeed = initRs?.seed || null;
  const initSafeR = Number.isInteger(initRs?.safeR) ? initRs.safeR : (Number.isInteger(initCs?.safeR) ? initCs.safeR : null);
  const initSafeC = Number.isInteger(initRs?.safeC) ? initRs.safeC : (Number.isInteger(initCs?.safeC) ? initCs.safeC : null);
  const initActions = Array.isArray(initCs?.actions) ? initCs.actions : [];
  const initHasSave = Boolean(resumeData?.ticketId && initSeed && initSafeR !== null && initSafeC !== null);

  const [difficulty, setDifficulty] = useState(() => initDiff);
  const { rows, cols, mines, cellPx } = DIFFICULTIES[difficulty];

  const [grid, setGrid] = useState(() =>
    initHasSave
      ? buildMinesweeperResumeGrid(initDiff, initSeed, initSafeR, initSafeC, initActions)
      : createEmptyGrid(DIFFICULTIES[initDiff].rows, DIFFICULTIES[initDiff].cols)
  );
  const [firstClick, setFirstClick] = useState(() => !initHasSave);
  const [status, setStatus] = useState(() => (initHasSave ? 'PLAYING' : 'READY')); // READY | PLAYING | WON | LOST
  const [flagMode, setFlagMode] = useState(false);
  const [seconds, setSeconds] = useState(() => (initHasSave ? Math.max(0, Math.floor(Number(initCs?.seconds) || 0)) : 0));
  const [bestTimes, setBestTimes] = useState(() => loadBestTimes());
  const [isNewBestTime, setIsNewBestTime] = useState(false);

  const hasTicketRef = useRef(initHasSave);
  const ticketIdRef = useRef(initHasSave ? resumeData.ticketId : null);
  const safePosRef = useRef(initHasSave ? { r: initSafeR, c: initSafeC } : null);
  const actionLogRef = useRef(initHasSave ? initActions : []);
  const secondsRef = useRef(initHasSave ? Math.max(0, Math.floor(Number(initCs?.seconds) || 0)) : 0);
  const startingRef = useRef(false);
  const saverRef = useRef(null);
  const currentBestTime = bestTimes[difficulty] ?? null;

  useEffect(() => {
    secondsRef.current = seconds;
  }, [seconds]);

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

  const boardMinWidth = cols * 24 + (cols - 1) * 2 + 16;

  const resetGame = useCallback(
    (diffKey = difficulty) => {
      saverRef.current?.reset();
      hasTicketRef.current = false;
      ticketIdRef.current = null;
      safePosRef.current = null;
      actionLogRef.current = [];
      const cfg = DIFFICULTIES[diffKey];
      setDifficulty(diffKey);
      setGrid(createEmptyGrid(cfg.rows, cfg.cols));
      setFirstClick(true);
      setStatus('READY');
      setSeconds(0);
      setIsNewBestTime(false);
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

    actionLogRef.current.push(['f', r, c]);
    setGrid((prev) => {
      const next = prev.map((row) => row.map((cell) => ({ ...cell })));
      next[r][c].isFlagged = !next[r][c].isFlagged;
      return next;
    });
    if (ticketIdRef.current && safePosRef.current) {
      saverRef.current?.schedule({
        difficulty,
        safeR: safePosRef.current.r,
        safeC: safePosRef.current.c,
        actions: actionLogRef.current,
        seconds: secondsRef.current,
      });
    }
  };

  const handleCellClick = async (r, c) => {
    if (status === 'WON' || status === 'LOST' || startingRef.current) return;
    if (flagMode) {
      toggleFlag(r, c);
      return;
    }

    let currentGrid = grid;
    if (firstClick) {
      let rng = Math.random;
      if (!hasTicketRef.current && onStartSession) {
        startingRef.current = true;
        try {
          const res = await onStartSession(difficulty.toLowerCase(), { safeR: r, safeC: c });
          if (!res?.ok) return;
          ticketIdRef.current = res.ticketId || null;
          safePosRef.current = { r, c };
          if (res.seed) rng = makeTrackedRng(res.seed);
          hasTicketRef.current = true;
        } finally {
          startingRef.current = false;
        }
      }
      actionLogRef.current = [];
      currentGrid = placeMines(rows, cols, mines, r, c, rng);
      setFirstClick(false);
      setStatus('PLAYING');
    }

    const target = currentGrid[r][c];
    if (target.isRevealed || target.isFlagged) return;
    actionLogRef.current.push(['r', r, c]);

    if (target.isMine) {
      const revealed = currentGrid.map((row) =>
        row.map((cell) => (cell.isMine ? { ...cell, isRevealed: true } : { ...cell }))
      );
      setGrid(revealed);
      saverRef.current?.reset();
      ticketIdRef.current = null;
      setStatus('LOST');
      hasTicketRef.current = false;
      onMatchEnd?.(false, null, { actions: actionLogRef.current });
      return;
    }

    const updated = floodReveal(currentGrid, r, c, rows, cols);
    setGrid(updated);

    if (isBoardCleared(updated)) {
      const prevBest = bestTimes[difficulty];
      if (prevBest === null || seconds < prevBest) {
        const nextBestTimes = { ...bestTimes, [difficulty]: seconds };
        setBestTimes(nextBestTimes);
        saveBestTimes(nextBestTimes);
        setIsNewBestTime(true);
      } else {
        setIsNewBestTime(false);
      }
      saverRef.current?.reset();
      ticketIdRef.current = null;
      setStatus('WON');
      hasTicketRef.current = false;
      onMatchEnd?.(true, null, { actions: actionLogRef.current });
    } else if (ticketIdRef.current && safePosRef.current) {
      saverRef.current?.schedule({
        difficulty,
        safeR: safePosRef.current.r,
        safeC: safePosRef.current.c,
        actions: actionLogRef.current,
        seconds: secondsRef.current,
      });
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
          gap: '8px 12px',
          width: '100%',
          maxWidth: `min(100%, calc(var(--game-ms-max-h) * ${cols / rows}))`,
          fontFamily: 'var(--font-pixel)',
          fontSize: 'clamp(8px, 2.2vw, 10px)',
        }}
      >
        <span style={{ color: '#f43f5e' }}>{'\u{1F4A3}'} {minesLeft}</span>
        <span style={{ color: '#facc15' }}>BEST: {formatBestTime(currentBestTime)}</span>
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
            width: `min(100%, calc(var(--game-ms-max-h) * ${cols / rows}))`,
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
                  className="ms-cell-btn"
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
                    fontSize: `clamp(9px, 2.5vw, ${cellPx <= 26 ? '11px' : '14px'})`,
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
          title={
            status === 'WON'
              ? isNewBestTime
                ? 'NEW BEST TIME!'
                : 'FIELD CLEARED!'
              : 'BOOM! GAME OVER'
          }
          subtitle={`TIME: ${seconds}s \u2022 BEST: ${formatBestTime(currentBestTime)} \u2022 MODE: ${difficulty}`}
          accentColor="#22d3ee"
          onPlayAgain={() => resetGame(difficulty)}
        />
      )}
    </div>
  );
}
