import { useState, useEffect, useCallback } from 'react';
import ResultModal from '../../components/ResultModal';

const DIFFICULTIES = {
  EASY: 36,
  MEDIUM: 46,
  HARD: 54,
};

const MAX_HINTS = 3;

function isValidPlacement(board, r, c, num) {
  for (let i = 0; i < 9; i++) {
    if (board[r][i] === num || board[i][c] === num) return false;
  }
  const br = Math.floor(r / 3) * 3;
  const bc = Math.floor(c / 3) * 3;
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      if (board[br + i][bc + j] === num) return false;
    }
  }
  return true;
}

function shuffle(arr) {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function solveBoard(board) {
  for (let r = 0; r < 9; r++) {
    for (let c = 0; c < 9; c++) {
      if (board[r][c] === 0) {
        for (const num of shuffle([1, 2, 3, 4, 5, 6, 7, 8, 9])) {
          if (isValidPlacement(board, r, c, num)) {
            board[r][c] = num;
            if (solveBoard(board)) return true;
            board[r][c] = 0;
          }
        }
        return false;
      }
    }
  }
  return true;
}

// Counts solutions up to `limit` (stops early at 2 to verify uniqueness)
function countSolutions(board, limit = 2) {
  let count = 0;

  function backtrack() {
    if (count >= limit) return;

    // Pick empty cell with fewest valid candidates (MRV heuristic) for speed
    let bestR = -1;
    let bestC = -1;
    let bestCandidates = null;

    for (let r = 0; r < 9; r++) {
      for (let c = 0; c < 9; c++) {
        if (board[r][c] === 0) {
          const candidates = [];
          for (let num = 1; num <= 9; num++) {
            if (isValidPlacement(board, r, c, num)) candidates.push(num);
          }
          if (candidates.length === 0) return;
          if (!bestCandidates || candidates.length < bestCandidates.length) {
            bestR = r;
            bestC = c;
            bestCandidates = candidates;
            if (candidates.length === 1) break;
          }
        }
      }
      if (bestCandidates && bestCandidates.length === 1) break;
    }

    if (bestR === -1) {
      count++;
      return;
    }

    for (const num of bestCandidates) {
      board[bestR][bestC] = num;
      backtrack();
      board[bestR][bestC] = 0;
      if (count >= limit) return;
    }
  }

  backtrack();
  return count;
}

function generatePuzzle(targetRemove) {
  const solution = Array.from({ length: 9 }, () => Array(9).fill(0));
  solveBoard(solution);

  const puzzle = solution.map((row) => [...row]);
  const cells = shuffle(Array.from({ length: 81 }, (_, i) => i));

  let removed = 0;
  for (const idx of cells) {
    if (removed >= targetRemove) break;
    const r = Math.floor(idx / 9);
    const c = idx % 9;
    const backup = puzzle[r][c];
    puzzle[r][c] = 0;

    // Only keep removal if the puzzle still has a unique solution
    const testCopy = puzzle.map((row) => [...row]);
    if (countSolutions(testCopy, 2) === 1) {
      removed++;
    } else {
      puzzle[r][c] = backup;
    }
  }

  return { puzzle, solution };
}

export default function SudokuGame() {
  const [difficulty, setDifficulty] = useState('EASY');
  const [puzzleData, setPuzzleData] = useState(() =>
    generatePuzzle(DIFFICULTIES.EASY)
  );
  const [board, setBoard] = useState(() =>
    puzzleData.puzzle.map((r) => [...r])
  );
  const [selected, setSelected] = useState(null);
  const [mistakes, setMistakes] = useState(0);
  const [hintsLeft, setHintsLeft] = useState(MAX_HINTS);
  const [won, setWon] = useState(false);

  const startNewGame = useCallback(
    (diffKey = difficulty) => {
      const data = generatePuzzle(DIFFICULTIES[diffKey]);
      setDifficulty(diffKey);
      setPuzzleData(data);
      setBoard(data.puzzle.map((r) => [...r]));
      setSelected(null);
      setMistakes(0);
      setHintsLeft(MAX_HINTS);
      setWon(false);
    },
    [difficulty]
  );

  const placeNumber = useCallback(
    (num) => {
      if (!selected || won) return;
      const [r, c] = selected;
      if (puzzleData.puzzle[r][c] !== 0) return;

      const next = board.map((row) => [...row]);
      next[r][c] = num;
      setBoard(next);

      if (num !== 0 && num !== puzzleData.solution[r][c]) {
        setMistakes((m) => m + 1);
      }

      const isComplete = next.every((row, ri) =>
        row.every((val, ci) => val === puzzleData.solution[ri][ci])
      );
      if (isComplete) setWon(true);
    },
    [selected, won, puzzleData, board]
  );

  const handleHint = () => {
    if (!selected || won || hintsLeft <= 0) return;
    const [r, c] = selected;
    if (puzzleData.puzzle[r][c] !== 0) return;
    if (board[r][c] === puzzleData.solution[r][c]) return;

    placeNumber(puzzleData.solution[r][c]);
    setHintsLeft((h) => h - 1);
  };

  useEffect(() => {
    const onKeyDown = (e) => {
      if (!selected || won) return;
      if (e.key >= '1' && e.key <= '9') {
        placeNumber(Number(e.key));
      } else if (e.key === 'Backspace' || e.key === 'Delete' || e.key === '0') {
        placeNumber(0);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selected, won, placeNumber]);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '16px', width: '100%' }}>
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
        {Object.keys(DIFFICULTIES).map((key) => (
          <button
            key={key}
            className={`pixel-tab ${difficulty === key ? 'active' : ''}`}
            onClick={() => startNewGame(key)}
          >
            {key}
          </button>
        ))}
      </div>

      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          width: '100%',
          maxWidth: '378px',
          fontFamily: 'var(--font-pixel)',
          fontSize: '10px',
          gap: '8px',
        }}
      >
        <span style={{ color: '#a855f7' }}>MODE: {difficulty}</span>
        <span style={{ color: '#facc15' }}>HINTS: {hintsLeft}/{MAX_HINTS}</span>
        <span style={{ color: '#f43f5e' }}>ERR: {mistakes}</span>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(9, 40px)',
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
                  width: '40px',
                  height: '40px',
                  background: bg,
                  color: isWrong ? '#f43f5e' : isGiven ? '#f8fafc' : '#22d3ee',
                  fontFamily: 'var(--font-pixel)',
                  fontSize: '13px',
                  border: '1px solid #263566',
                  borderRight: (c + 1) % 3 === 0 && c !== 8 ? '3px solid #a855f7' : '1px solid #263566',
                  borderBottom: (r + 1) % 3 === 0 && r !== 8 ? '3px solid #a855f7' : '1px solid #263566',
                  cursor: 'pointer',
                  padding: 0,
                }}
              >
                {val !== 0 ? val : ''}
              </button>
            );
          })
        )}
      </div>

      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', justifyContent: 'center', maxWidth: '378px' }}>
        {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
          <button
            key={n}
            className="pixel-tab"
            style={{ padding: '10px 12px' }}
            onClick={() => placeNumber(n)}
          >
            {n}
          </button>
        ))}
        <button className="pixel-tab" onClick={() => placeNumber(0)}>
          CLEAR
        </button>
        <button
          className="pixel-tab"
          disabled={hintsLeft <= 0}
          style={{
            borderColor: hintsLeft > 0 ? '#facc15' : '#475569',
            color: hintsLeft > 0 ? '#facc15' : '#64748b',
            opacity: hintsLeft > 0 ? 1 : 0.5,
            cursor: hintsLeft > 0 ? 'pointer' : 'not-allowed',
          }}
          onClick={handleHint}
        >
          HINT ({hintsLeft})
        </button>
      </div>

      {won && (
        <ResultModal
          type="win"
          title="PUZZLE SOLVED!"
          subtitle={`MODE: ${difficulty} • MISTAKES: ${mistakes}`}
          accentColor="#a855f7"
          onPlayAgain={() => startNewGame(difficulty)}
        />
      )}
    </div>
  );
}