import { isGuestStorageMode } from '../../localMatchStorage';
import { useState, useEffect, useCallback, useRef } from 'react';
import ResultModal from '../../components/ResultModal';
import {
  DIFFICULTIES,
  MAX_HINTS,
  MAX_MISTAKES,
  getTodayDateKey,
  generatePuzzle,
  generateDailyPuzzle,
} from './sudokuEngine';

const DAILY_STREAK_KEY = 'gaming_arena_daily_sudoku_v1';

function loadDailyMeta() {
  if (isGuestStorageMode()) return { streak: 0, lastCompleted: null };
  try {
    const raw = localStorage.getItem(DAILY_STREAK_KEY);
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

function recordDailyWin(todayKey) {
  const meta = loadDailyMeta();
  if (meta.lastCompleted === todayKey) return meta;

  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayKey = getTodayDateKey(yesterday);

  const nextStreak = meta.lastCompleted === yesterdayKey ? meta.streak + 1 : 1;
  const updated = { streak: nextStreak, lastCompleted: todayKey };
  try {
    if (!isGuestStorageMode()) localStorage.setItem(DAILY_STREAK_KEY, JSON.stringify(updated));
  } catch {
    // Ignore storage errors
  }
  return updated;
}

export default function SudokuGame({ onMatchEnd, onConsumeTicket }) {
  const [mode, setMode] = useState('EASY'); // EASY | MEDIUM | HARD | DAILY
  const [puzzleData, setPuzzleData] = useState(() => generatePuzzle(DIFFICULTIES.EASY));
  const [board, setBoard] = useState(() => puzzleData.puzzle.map((r) => [...r]));
  const [selected, setSelected] = useState(null);
  const [mistakes, setMistakes] = useState(0);
  const [hintsLeft, setHintsLeft] = useState(MAX_HINTS);
  const [won, setWon] = useState(false);
  const [lost, setLost] = useState(false);
  const [dailyMeta, setDailyMeta] = useState(() => loadDailyMeta());

  const hasTicketRef = useRef(false);
  const hasMadeMoveRef = useRef(false);

  const startNewGame = useCallback(
    (nextMode = mode) => {
      hasTicketRef.current = false;
      hasMadeMoveRef.current = false;

      const data =
        nextMode === 'DAILY'
          ? generateDailyPuzzle(getTodayDateKey())
          : generatePuzzle(DIFFICULTIES[nextMode]);
      setMode(nextMode);
      setPuzzleData(data);
      setBoard(data.puzzle.map((r) => [...r]));
      setSelected(null);
      setMistakes(0);
      setHintsLeft(MAX_HINTS);
      setWon(false);
      setLost(false);
    },
    [mode]
  );

  const placeNumber = useCallback(
    (num) => {
      if (!selected || won || lost) return false;
      const [r, c] = selected;
      if (puzzleData.puzzle[r][c] !== 0) return false;
      if (board[r][c] === num) return false;

      if (!hasTicketRef.current) {
        if (onConsumeTicket && !onConsumeTicket(mode.toLowerCase())) return false;
        hasTicketRef.current = true;
      }
      hasMadeMoveRef.current = true;

      const next = board.map((row) => [...row]);
      next[r][c] = num;
      setBoard(next);

      if (num !== 0 && num !== puzzleData.solution[r][c]) {
        const nextMistakes = mistakes + 1;
        setMistakes(nextMistakes);
        if (nextMistakes >= MAX_MISTAKES) {
          setLost(true);
          hasTicketRef.current = false;
          hasMadeMoveRef.current = false;
          onMatchEnd?.(false);
        }
        return true;
      }

      const isComplete = next.every((row, ri) =>
        row.every((val, ci) => val === puzzleData.solution[ri][ci])
      );
      if (isComplete) {
        setWon(true);
        hasTicketRef.current = false;
        hasMadeMoveRef.current = false;
        if (mode === 'DAILY') {
          setDailyMeta(recordDailyWin(getTodayDateKey()));
        }
        onMatchEnd?.(true);
      }
      return true;
    },
    [selected, won, lost, mistakes, puzzleData, board, mode, onConsumeTicket, onMatchEnd]
  );

  const handleHint = () => {
    if (!selected || won || lost || hintsLeft <= 0) return;
    const [r, c] = selected;
    if (puzzleData.puzzle[r][c] !== 0) return;
    if (board[r][c] === puzzleData.solution[r][c]) return;

    const placed = placeNumber(puzzleData.solution[r][c]);
    if (placed) {
      setHintsLeft((h) => h - 1);
    }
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

      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          width: '100%',
          maxWidth: '396px',
          fontFamily: 'var(--font-pixel)',
          fontSize: 'clamp(8px, 2.2vw, 10px)',
          gap: '8px',
        }}
      >
        <span style={{ color: '#a855f7' }}>
          {mode === 'DAILY' ? `DAILY ${getTodayDateKey()}` : `MODE: ${mode}`}
        </span>
        <span style={{ color: '#facc15' }}>HINTS: {hintsLeft}/{MAX_HINTS}</span>
        <span style={{ color: '#f43f5e' }}>ERR: {mistakes}/{MAX_MISTAKES}</span>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(9, minmax(0, 1fr))',
          width: '100%',
          maxWidth: '396px',
          background: '#0b1021',
          border: '4px solid #a855f7',
        }}
      >
        {board.map((row, r) =>
          row.map((val, c) => {
            const isGiven = puzzleData.puzzle[r][c] !== 0;
            const isSelected = selected && selected[0] === r && selected[1] === c;
            const isWrong = !isGiven && val !== 0 && val !== puzzleData.solution[r][c];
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
                  fontSize: 'clamp(10px, 3.2vw, 14px)',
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

      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', justifyContent: 'center', width: '100%', maxWidth: '396px' }}>
        {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
          <button
            key={n}
            className="pixel-tab"
            disabled={won || lost}
            style={{ minWidth: '36px', padding: 'clamp(8px, 2vw, 10px) clamp(10px, 2.6vw, 12px)', touchAction: 'manipulation' }}
            onClick={() => placeNumber(n)}
          >
            {n}
          </button>
        ))}
        <button
          className="pixel-tab"
          disabled={won || lost}
          style={{ touchAction: 'manipulation' }}
          onClick={() => placeNumber(0)}
        >
          CLEAR
        </button>
        <button
          className="pixel-tab"
          disabled={hintsLeft <= 0 || won || lost}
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
          onPlayAgain={() => startNewGame(mode)}
        />
      )}
      {lost && (
        <ResultModal
          type="lose"
          title="GAME OVER"
          subtitle={`TOO MANY MISTAKES (${mistakes}/${MAX_MISTAKES}) \u2022 MODE: ${mode}`}
          accentColor="#f43f5e"
          onPlayAgain={() => startNewGame(mode)}
        />
      )}
    </div>
  );
}
