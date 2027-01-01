import { isGuestStorageMode } from '../../localMatchStorage';
import { getPrevIstDateKey, useIstDailyCountdown } from '../../dailyTime';
import { useState, useEffect, useCallback, useRef } from 'react';
import ResultModal from '../../components/ResultModal';
import {
  DIFFICULTIES,
  MAX_HINTS,
  MAX_MISTAKES,
  generatePuzzle,
  generateDailyPuzzle,
} from './sudokuEngine';

const DAILY_STREAK_KEY = 'gaming_arena_daily_sudoku_v1';

function loadDailyMeta(userId = null) {
  if (isGuestStorageMode()) return { streak: 0, lastCompleted: null };
  try {
    const key = userId ? `${DAILY_STREAK_KEY}:${userId}` : DAILY_STREAK_KEY;
    const raw = localStorage.getItem(key);
    if (!raw) return { streak: 0, lastCompleted: null };
    const parsed = JSON.parse(raw);
    return {
      streak: Number(parsed?.streak) || 0,
      lastCompleted: typeof parsed?.lastCompleted === 'string' ? parsed.lastCompleted : null,
    };
  } catch {
    return { streak: 0, lastCompleted: null };
  }
}

function recordDailyWin(todayKey, userId = null) {
  const meta = loadDailyMeta(userId);
  if (meta.lastCompleted === todayKey) return meta;

  const yesterdayKey = getPrevIstDateKey(todayKey);

  const nextStreak = meta.lastCompleted === yesterdayKey ? meta.streak + 1 : 1;
  const updated = { streak: nextStreak, lastCompleted: todayKey };
  try {
    const key = userId ? `${DAILY_STREAK_KEY}:${userId}` : DAILY_STREAK_KEY;
    if (!isGuestStorageMode()) localStorage.setItem(key, JSON.stringify(updated));
  } catch {
    // Ignore storage errors
  }
  return updated;
}

function applySudokuFilled(puzzle, filled) {
  const nextBoard = puzzle.map((row) => [...row]);
  if (filled && typeof filled === 'object') {
    for (const [k, v] of Object.entries(filled)) {
      const parts = k.split('-');
      const rr = Number(parts[0]);
      const cc = Number(parts[1]);
      const num = Number(v);
      if (
        Number.isInteger(rr) && Number.isInteger(cc) &&
        rr >= 0 && rr <= 8 && cc >= 0 && cc <= 8 &&
        puzzle[rr]?.[cc] === 0 &&
        Number.isInteger(num) && num >= 1 && num <= 9
      ) {
        nextBoard[rr][cc] = num;
      }
    }
  }
  return nextBoard;
}

export default function SudokuGame({
  onMatchEnd,
  onStartSession,
  onSoloServerAction,
  clockOffsetMs = 0,
  currentUserId = null,
  resumeData = null,
  completedDailyDate = null,
  resumeHandled = false,
}) {
  const { istDateKey, countdown } = useIstDailyCountdown(clockOffsetMs);
  const initRs = resumeData?.resumeState || null;
  const initHasTicket = Boolean(resumeData?.ticketId && Array.isArray(initRs?.puzzle) && initRs.puzzle.length === 9);
  const initMode = initHasTicket
    ? String(resumeData.mode || 'EASY').toUpperCase()
    : 'EASY';
  const initValidMode = ['EASY', 'MEDIUM', 'HARD', 'DAILY'].includes(initMode) ? initMode : 'EASY';

  const [mode, setMode] = useState(() => initValidMode); // EASY | MEDIUM | HARD | DAILY
  const [puzzleData, setPuzzleData] = useState(() =>
    initHasTicket
      ? { puzzle: initRs.puzzle, solution: null }
      : onStartSession && onSoloServerAction
        ? { puzzle: Array.from({ length: 9 }, () => Array(9).fill(0)), solution: null }
        : generatePuzzle(DIFFICULTIES.EASY)
  );
  const [board, setBoard] = useState(() =>
    initHasTicket ? applySudokuFilled(initRs.puzzle, initRs.filled) : puzzleData.puzzle.map((r) => [...r])
  );
  const [selected, setSelected] = useState(null);
  const [mistakes, setMistakes] = useState(() => (initHasTicket ? Math.max(0, Number(initRs.mistakes) || 0) : 0));
  const [hintsLeft, setHintsLeft] = useState(() =>
    initHasTicket
      ? Math.max(0, (Number(initRs.maxHints) || MAX_HINTS) - (Number(initRs.hintsUsed) || 0))
      : MAX_HINTS
  );
  const [won, setWon] = useState(false);
  const [lost, setLost] = useState(() =>
    initHasTicket && (Number(initRs.mistakes) || 0) >= (Number(initRs.maxMistakes) || MAX_MISTAKES)
  );
  const [dailyMeta, setDailyMeta] = useState(() => loadDailyMeta(currentUserId));
  const [dailyDoneDate, setDailyDoneDate] = useState(() => completedDailyDate);
  const [dailyStatusMsg, setDailyStatusMsg] = useState(() =>
    initHasTicket
      ? initValidMode === 'DAILY'
        ? 'RESUMED TODAY\u2019S DAILY PUZZLE'
        : 'RESUMED PREVIOUS PUZZLE'
      : completedDailyDate
        ? `DAILY ${completedDailyDate} ALREADY COMPLETED`
        : ''
  );

  const hasTicketRef = useRef(initHasTicket);
  const hasMadeMoveRef = useRef(initHasTicket);
  const ticketIdRef = useRef(initHasTicket ? resumeData.ticketId : null);
  const [wrongCells, setWrongCells] = useState(() => new Set());
  const startingRef = useRef(false);
  const didInitRef = useRef(initHasTicket);
  const autoResumedRef = useRef(Boolean(resumeHandled || initHasTicket));

  useEffect(() => {
    if (autoResumedRef.current || !onSoloServerAction || !onStartSession) return;
    autoResumedRef.current = true;
    let cancelled = false;
    onSoloServerAction({ action: 'get_active', gameId: 'sudoku' }).then((res) => {
      if (cancelled || !res?.ok || !res.found) return;
      const dk = res.dateKey || istDateKey;
      if (res.completed) {
        setDailyDoneDate(dk);
        setDailyStatusMsg(`DAILY ${dk} ALREADY COMPLETED`);
        return;
      }
      if (res.ticket_id && Array.isArray(res.puzzle)) {
        hasTicketRef.current = true;
        ticketIdRef.current = res.ticket_id;
        setMode('DAILY');
        const nextBoard = res.puzzle.map((row) => [...row]);
        if (res.filled && typeof res.filled === 'object') {
          for (const [k, v] of Object.entries(res.filled)) {
            const parts = k.split('-');
            const rr = Number(parts[0]);
            const cc = Number(parts[1]);
            const num = Number(v);
            if (
              Number.isInteger(rr) && Number.isInteger(cc) &&
              rr >= 0 && rr <= 8 && cc >= 0 && cc <= 8 &&
              res.puzzle[rr]?.[cc] === 0 &&
              Number.isInteger(num) && num >= 1 && num <= 9
            ) {
              nextBoard[rr][cc] = num;
            }
          }
        }
        setPuzzleData({ puzzle: res.puzzle, solution: null });
        setBoard(nextBoard);
        setWrongCells(new Set());
        setMistakes(Math.max(0, Number(res.mistakes) || 0));
        setHintsLeft(Math.max(0, (Number(res.maxHints) || MAX_HINTS) - (Number(res.hintsUsed) || 0)));
        setDailyStatusMsg('RESUMED TODAY\u2019S DAILY PUZZLE');
      }
    }).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [onSoloServerAction, onStartSession, istDateKey]);

  const ensureServerPuzzle = useCallback(async (targetMode = mode) => {
    if (hasTicketRef.current) return { ok: true, puzzle: puzzleData.puzzle, ticketId: ticketIdRef.current };
    if (!onStartSession) return { ok: true, puzzle: puzzleData.puzzle, ticketId: null };
    if (startingRef.current) return { ok: false };
    startingRef.current = true;
    try {
      const res = await onStartSession(targetMode.toLowerCase(), {
        dateKey: targetMode === 'DAILY' ? istDateKey : undefined,
      });
      if (!res?.ok) {
        if (targetMode === 'DAILY' && res?.error === 'daily_already_completed') {
          const dk = res.dateKey || istDateKey;
          const emptyGrid = Array.from({ length: 9 }, () => Array(9).fill(0));
          setPuzzleData({ puzzle: emptyGrid, solution: null });
          setBoard(emptyGrid.map((row) => [...row]));
          setDailyDoneDate(dk);
          setDailyStatusMsg(`DAILY ${dk} ALREADY COMPLETED`);
        }
        return res;
      }
      hasTicketRef.current = true;
      ticketIdRef.current = res.ticketId || null;
      if (Array.isArray(res.puzzle)) {
        const serverData = { puzzle: res.puzzle, solution: null };
        const nextBoard = res.puzzle.map((row) => [...row]);
        if (res.resumed && res.filled && typeof res.filled === 'object') {
          for (const [k, v] of Object.entries(res.filled)) {
            const parts = k.split('-');
            const rr = Number(parts[0]);
            const cc = Number(parts[1]);
            const num = Number(v);
            if (
              Number.isInteger(rr) && Number.isInteger(cc) &&
              rr >= 0 && rr <= 8 && cc >= 0 && cc <= 8 &&
              res.puzzle[rr]?.[cc] === 0 &&
              Number.isInteger(num) && num >= 1 && num <= 9
            ) {
              nextBoard[rr][cc] = num;
            }
          }
        }
        setPuzzleData(serverData);
        setBoard(nextBoard);
        setWrongCells(new Set());
        if (res.resumed && targetMode === 'DAILY') {
          const restoredMistakes = Math.max(0, Number(res.mistakes) || 0);
          const maxM = Number(res.maxMistakes) || MAX_MISTAKES;
          const maxH = Number(res.maxHints) || MAX_HINTS;
          const restoredHintsUsed = Math.max(0, Number(res.hintsUsed) || 0);
          setMistakes(restoredMistakes);
          setHintsLeft(Math.max(0, maxH - restoredHintsUsed));
          if (restoredMistakes >= maxM) {
            setLost(true);
            setDailyDoneDate(res.dateKey || istDateKey);
            hasTicketRef.current = false;
            onMatchEnd?.(false, null, { board: nextBoard });
          } else {
            setDailyStatusMsg('RESUMED TODAY\u2019S DAILY PUZZLE');
          }
        }
        return { ok: true, puzzle: res.puzzle, ticketId: res.ticketId || null };
      }
      return { ok: true, puzzle: puzzleData.puzzle, ticketId: res.ticketId || null };
    } finally {
      startingRef.current = false;
    }
  }, [mode, onStartSession, puzzleData.puzzle, istDateKey, onMatchEnd]);

  useEffect(() => {
    if (didInitRef.current || !onStartSession || !onSoloServerAction) return;
    didInitRef.current = true;
    ensureServerPuzzle('EASY');
  }, [onStartSession, onSoloServerAction, ensureServerPuzzle]);

  const startNewGame = useCallback(
    async (nextMode = mode) => {
      hasTicketRef.current = false;
      hasMadeMoveRef.current = false;
      ticketIdRef.current = null;
      setWrongCells(new Set());
      setDailyStatusMsg('');
      setMode(nextMode);
      setSelected(null);
      setMistakes(0);
      setHintsLeft(MAX_HINTS);
      setWon(false);
      setLost(false);

      if (onStartSession && onSoloServerAction) {
        await ensureServerPuzzle(nextMode);
        return;
      }

      const data =
        nextMode === 'DAILY'
          ? generateDailyPuzzle(istDateKey)
          : generatePuzzle(DIFFICULTIES[nextMode]);
      setPuzzleData(data);
      setBoard(data.puzzle.map((r) => [...r]));
    },
    [mode, onStartSession, onSoloServerAction, ensureServerPuzzle, istDateKey]
  );

  const placeNumber = useCallback(
    async (num, skipServerCheck = false) => {
      if (!selected || won || lost || startingRef.current) return false;
      const [r, c] = selected;
      let activePuzzle = puzzleData.puzzle;
      let activeTicketId = ticketIdRef.current;

      if (!hasTicketRef.current && onStartSession) {
        const started = await ensureServerPuzzle(mode);
        if (!started?.ok) {
          setDailyStatusMsg(started?.message || 'COULD NOT START PUZZLE');
          return false;
        }
        activePuzzle = started.puzzle || activePuzzle;
        activeTicketId = started.ticketId || null;
        return false;
      }

      if (activePuzzle[r][c] !== 0) return false;
      if (board[r][c] === num) return false;
      hasMadeMoveRef.current = true;

      const next = board.map((row) => [...row]);
      next[r][c] = num;
      setBoard(next);

      const cellKey = `${r}-${c}`;
      if (num === 0) {
        setWrongCells((prev) => {
          if (!prev.has(cellKey)) return prev;
          const copy = new Set(prev);
          copy.delete(cellKey);
          return copy;
        });
        return true;
      }

      if (onSoloServerAction && activeTicketId && !skipServerCheck) {
        const check = await onSoloServerAction({
          action: 'sudoku_check',
          ticketId: activeTicketId,
          r,
          c,
          num,
        });
        if (!check?.ok) return false;
        if (!check.correct) {
          setWrongCells((prev) => {
            const copy = new Set(prev);
            copy.add(cellKey);
            return copy;
          });
          const nextMistakes = Number(check.mistakes) || mistakes + 1;
          setMistakes(nextMistakes);
          if (check.lost || nextMistakes >= MAX_MISTAKES) {
            setLost(true);
            hasTicketRef.current = false;
            hasMadeMoveRef.current = false;
            if (mode === 'DAILY') setDailyDoneDate(istDateKey);
            onMatchEnd?.(false, null, { board: next });
          }
          return true;
        }
        const nextWrong = new Set(wrongCells);
        nextWrong.delete(cellKey);
        setWrongCells(nextWrong);
        const allFilled = next.every((row, ri) =>
          row.every((val, ci) => val >= 1 && val <= 9 && !nextWrong.has(`${ri}-${ci}`))
        );
        if (allFilled) {
          setWon(true);
          hasTicketRef.current = false;
          hasMadeMoveRef.current = false;
          if (mode === 'DAILY') {
            setDailyMeta(recordDailyWin(istDateKey));
            setDailyDoneDate(istDateKey);
          }
          onMatchEnd?.(true, null, { board: next });
        }
        return true;
      }

      if (puzzleData.solution && num !== puzzleData.solution[r][c]) {
        setWrongCells((prev) => {
          const copy = new Set(prev);
          copy.add(cellKey);
          return copy;
        });
        const nextMistakes = mistakes + 1;
        setMistakes(nextMistakes);
        if (nextMistakes >= MAX_MISTAKES) {
          setLost(true);
          hasTicketRef.current = false;
          hasMadeMoveRef.current = false;
          onMatchEnd?.(false, null, { board: next });
        }
        return true;
      }

      setWrongCells((prev) => {
        if (!prev.has(cellKey)) return prev;
        const copy = new Set(prev);
        copy.delete(cellKey);
        return copy;
      });
      const isComplete = puzzleData.solution
        ? next.every((row, ri) => row.every((val, ci) => val === puzzleData.solution[ri][ci]))
        : next.every((row) => row.every((val) => val >= 1 && val <= 9));
      if (isComplete) {
        setWon(true);
        hasTicketRef.current = false;
        hasMadeMoveRef.current = false;
        if (mode === 'DAILY') {
          setDailyMeta(recordDailyWin(istDateKey));
          setDailyDoneDate(istDateKey);
        }
        onMatchEnd?.(true, null, { board: next });
      }
      return true;
    },
    [selected, won, lost, mistakes, puzzleData, board, mode, wrongCells, onStartSession, onSoloServerAction, ensureServerPuzzle, onMatchEnd, istDateKey]
  );

  const handleHint = async () => {
    if (!selected || won || lost || hintsLeft <= 0 || startingRef.current) return;
    const [r, c] = selected;
    if (onSoloServerAction && onStartSession) {
      const started = await ensureServerPuzzle(mode);
      if (!started?.ok || !started.ticketId) return;
      if ((started.puzzle || puzzleData.puzzle)[r][c] !== 0) return;
      const res = await onSoloServerAction({
        action: 'sudoku_hint',
        ticketId: started.ticketId,
        r,
        c,
      });
      if (!res?.ok || !Number.isInteger(res.value)) return;
      setHintsLeft(Number.isFinite(res.hintsLeft) ? res.hintsLeft : Math.max(0, hintsLeft - 1));
      await placeNumber(res.value, true);
      return;
    }
    if (puzzleData.puzzle[r][c] !== 0) return;
    if (!puzzleData.solution || board[r][c] === puzzleData.solution[r][c]) return;
    const placed = await placeNumber(puzzleData.solution[r][c]);
    if (placed) setHintsLeft((h) => h - 1);
  };

  useEffect(() => {
    const onKeyDown = (e) => {
      if (!selected || won || lost) return;
      if (e.key >= '1' && e.key <= '9') {
        placeNumber(Number(e.key));
      } else if (e.key === 'Backspace' || e.key === 'Delete' || e.key === '0') {
        placeNumber(0);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selected, won, lost, placeNumber]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '16px', width: '100%' }}>
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
        {['EASY', 'MEDIUM', 'HARD', 'DAILY'].map((key) => (
          <button
            key={key}
            className={`pixel-tab ${mode === key ? 'active' : ''}`}
            onClick={() => startNewGame(key)}
          >
            {key === 'DAILY' ? `\u2605 DAILY (${dailyMeta.streak}\u{1F525})` : key}
          </button>
        ))}
      </div>

      <div className="game-auto-layout">
      <div className="game-hud-top">
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          width: '100%',
          maxWidth: '100%',
          fontFamily: 'var(--font-pixel)',
          fontSize: 'clamp(8px, 2.2vw, 10px)',
          gap: '8px',
        }}
      >
        <span style={{ color: '#a855f7' }}>
          {mode === 'DAILY' ? `DAILY ${istDateKey} IST` : `MODE: ${mode}`}
        </span>
        {mode === 'DAILY' && (
          <span style={{ color: '#94a3b8' }}>RESETS IN {countdown} IST</span>
        )}
        <span style={{ color: '#facc15' }}>HINTS: {hintsLeft}/{MAX_HINTS}</span>
        <span style={{ color: '#f43f5e' }}>ERR: {mistakes}/{MAX_MISTAKES}</span>
      </div>

      </div>

      {mode === 'DAILY' && (dailyDoneDate === istDateKey || dailyStatusMsg) && (
        <div
          role="status"
          style={{
            fontFamily: 'var(--font-pixel)',
            fontSize: '8px',
            color: dailyDoneDate === istDateKey ? '#fb7185' : '#4ade80',
            textAlign: 'center',
            padding: '4px 8px',
          }}
        >
          {dailyDoneDate === istDateKey
            ? `DAILY COMPLETED \u2022 RESETS IN ${countdown} IST`
            : dailyStatusMsg}
        </div>
      )}
      <div className="game-board-slot">
      <div
        className="game-board-frame"
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(9, minmax(0, 1fr))',
          width: '100%',
          background: '#0b1021',
          border: '4px solid #a855f7',
        }}
      >
        {board.map((row, r) =>
          row.map((val, c) => {
            const isGiven = puzzleData.puzzle[r][c] !== 0;
            const isSelected = selected && selected[0] === r && selected[1] === c;
            const isWrong = !isGiven && val !== 0 && wrongCells.has(`${r}-${c}`);
            const isHighlighted =
              selected &&
              (selected[0] === r ||
                selected[1] === c ||
                (Math.floor(selected[0] / 3) === Math.floor(r / 3) &&
                  Math.floor(selected[1] / 3) === Math.floor(c / 3)));

            let bg = '#131b36';
            if (isHighlighted) bg = '#1c2852';
            if (isSelected) bg = '#3b2466';

            return (
              <button
                key={`${r}-${c}`}
                className="sudoku-cell-btn"
                onClick={() => setSelected([r, c])}
                style={{
                  width: '100%',
                  aspectRatio: '1 / 1',
                  minWidth: 0,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: bg,
                  color: isWrong ? '#f43f5e' : isGiven ? '#f8fafc' : '#22d3ee',
                  fontFamily: 'var(--font-pixel)',
                  lineHeight: 1,
                  border: '1px solid #263566',
                  borderRight: (c + 1) % 3 === 0 && c !== 8 ? '3px solid #a855f7' : '1px solid #263566',
                  borderBottom: (r + 1) % 3 === 0 && r !== 8 ? '3px solid #a855f7' : '1px solid #263566',
                  cursor: 'pointer',
                  padding: 0,
                  touchAction: 'manipulation',
                }}
              >
                {val !== 0 ? val : ''}
              </button>
            );
          })
        )}
      </div>
      </div>

      <div className="game-hud-bottom">
      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', justifyContent: 'center', width: '100%', maxWidth: '100%' }}>
        {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
          <button
            key={n}
            className="pixel-tab"
            disabled={won || lost || (mode === 'DAILY' && dailyDoneDate === istDateKey)}
            style={{ minWidth: '36px', padding: 'clamp(8px, 2vw, 10px) clamp(10px, 2.6vw, 12px)', touchAction: 'manipulation' }}
            onClick={() => placeNumber(n)}
          >
            {n}
          </button>
        ))}
        <button
          className="pixel-tab"
          disabled={won || lost || (mode === 'DAILY' && dailyDoneDate === istDateKey)}
          style={{ touchAction: 'manipulation' }}
          onClick={() => placeNumber(0)}
        >
          CLEAR
        </button>
        <button
          className="pixel-tab"
          disabled={hintsLeft <= 0 || won || lost || (mode === 'DAILY' && dailyDoneDate === istDateKey)}
          style={{
            borderColor: hintsLeft > 0 && !won && !lost ? '#facc15' : '#475569',
            color: hintsLeft > 0 && !won && !lost ? '#facc15' : '#64748b',
            opacity: hintsLeft > 0 && !won && !lost ? 1 : 0.5,
            cursor: hintsLeft > 0 && !won && !lost ? 'pointer' : 'not-allowed',
            touchAction: 'manipulation',
          }}
          onClick={handleHint}
        >
          HINT ({hintsLeft})
        </button>
      </div>
      </div>
      </div>

      {won && (
        <ResultModal
          type="win"
          title={mode === 'DAILY' ? 'DAILY CHALLENGE CLEARED!' : 'PUZZLE SOLVED!'}
          subtitle={
            mode === 'DAILY'
              ? `STREAK: ${dailyMeta.streak} DAY${dailyMeta.streak === 1 ? '' : 'S'} \u2022 MISTAKES: ${mistakes}/${MAX_MISTAKES}`
              : `MODE: ${mode} \u2022 MISTAKES: ${mistakes}/${MAX_MISTAKES}`
          }
          accentColor="#a855f7"
          onPlayAgain={mode === 'DAILY' ? undefined : () => startNewGame(mode)}
          secondaryLabel={mode === 'DAILY' ? 'PLAY EASY' : undefined}
          onSecondary={mode === 'DAILY' ? () => startNewGame('EASY') : undefined}
        />
      )}
      {lost && (
        <ResultModal
          type="lose"
          title="GAME OVER"
          subtitle={`TOO MANY MISTAKES (${mistakes}/${MAX_MISTAKES}) \u2022 MODE: ${mode}`}
          accentColor="#f43f5e"
          onPlayAgain={mode === 'DAILY' ? undefined : () => startNewGame(mode)}
          secondaryLabel={mode === 'DAILY' ? 'PLAY EASY' : undefined}
          onSecondary={mode === 'DAILY' ? () => startNewGame('EASY') : undefined}
        />
      )}
    </div>
  );
}
