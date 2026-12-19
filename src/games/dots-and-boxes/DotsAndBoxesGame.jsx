import { useState, useEffect, useCallback } from 'react';
import ResultModal from '../../components/ResultModal';

const DEFAULT_PLAYERS = [
  { name: 'PLAYER 1', color: '#ec4899', isBot: false },
  { name: 'PLAYER 2', color: '#22d3ee', isBot: true },
  { name: 'PLAYER 3', color: '#facc15', isBot: true },
  { name: 'PLAYER 4', color: '#22c55e', isBot: true },
];

const BOARD_SIZES = [
  { label: 'MEDIUM (5x5)', size: 5, boxPx: 46, dotPx: 12 },
  { label: 'LARGE (7x7)', size: 7, boxPx: 38, dotPx: 10 },
  { label: 'MEGA (9x9)', size: 9, boxPx: 30, dotPx: 9 },
];

function createBoardState(size) {
  return {
    hLines: Array.from({ length: size + 1 }, () => Array(size).fill(null)),
    vLines: Array.from({ length: size }, () => Array(size + 1).fill(null)),
    boxes: Array.from({ length: size }, () => Array(size).fill(null)),
  };
}

function countBoxSides(hLines, vLines, r, c) {
  let count = 0;
  if (hLines[r][c] !== null) count++;
  if (hLines[r + 1][c] !== null) count++;
  if (vLines[r][c] !== null) count++;
  if (vLines[r][c + 1] !== null) count++;
  return count;
}

// Simulates how many boxes an opponent can greedily chain-capture after a sacrifice move
function simulateChainLength(board, gridSize, move) {
  const hLines = board.hLines.map((row) => [...row]);
  const vLines = board.vLines.map((row) => [...row]);

  if (move.type === 'h') hLines[move.r][move.c] = 99;
  else vLines[move.r][move.c] = 99;

  let captured = 0;
  let progress = true;

  while (progress) {
    progress = false;
    for (let r = 0; r < gridSize; r++) {
      for (let c = 0; c < gridSize; c++) {
        if (countBoxSides(hLines, vLines, r, c) === 3) {
          if (hLines[r][c] === null) hLines[r][c] = 99;
          else if (hLines[r + 1][c] === null) hLines[r + 1][c] = 99;
          else if (vLines[r][c] === null) vLines[r][c] = 99;
          else if (vLines[r][c + 1] === null) vLines[r][c + 1] = 99;
          captured++;
          progress = true;
        }
      }
    }
  }

  return captured;
}

export default function DotsAndBoxesGame() {
  const [phase, setPhase] = useState('SETUP'); // SETUP | PLAYING | OVER
  const [playerCount, setPlayerCount] = useState(2);
  const [sizeIdx, setSizeIdx] = useState(0);
  const [configs, setConfigs] = useState(DEFAULT_PLAYERS);

  const selectedSize = BOARD_SIZES[sizeIdx];
  const gridSize = selectedSize.size;

  const [players, setPlayers] = useState([]);
  const [board, setBoard] = useState(() => createBoardState(BOARD_SIZES[0].size));
  const [turnIdx, setTurnIdx] = useState(0);

  const startGame = () => {
    const active = configs.slice(0, playerCount).map((p, i) => ({
      ...p,
      name: p.name.trim() || `PLAYER ${i + 1}`,
      score: 0,
    }));
    setPlayers(active);
    setBoard(createBoardState(gridSize));
    setTurnIdx(0);
    setPhase('PLAYING');
  };

  const applyMove = useCallback(
    (type, r, c) => {
      if (phase !== 'PLAYING') return;
      if (type === 'h' && board.hLines[r][c] !== null) return;
      if (type === 'v' && board.vLines[r][c] !== null) return;

      const hLines = board.hLines.map((row) => [...row]);
      const vLines = board.vLines.map((row) => [...row]);
      const boxes = board.boxes.map((row) => [...row]);

      if (type === 'h') hLines[r][c] = turnIdx;
      else vLines[r][c] = turnIdx;

      let completed = 0;
      for (let br = 0; br < gridSize; br++) {
        for (let bc = 0; bc < gridSize; bc++) {
          if (boxes[br][bc] === null && countBoxSides(hLines, vLines, br, bc) === 4) {
            boxes[br][bc] = turnIdx;
            completed++;
          }
        }
      }

      const nextPlayers = players.map((p, i) =>
        i === turnIdx ? { ...p, score: p.score + completed } : p
      );

      setBoard({ hLines, vLines, boxes });
      setPlayers(nextPlayers);

      const totalBoxes = gridSize * gridSize;
      const claimed = nextPlayers.reduce((sum, p) => sum + p.score, 0);
      if (claimed === totalBoxes) {
        setPhase('OVER');
        return;
      }

      if (completed === 0) {
        setTurnIdx((turnIdx + 1) % players.length);
      }
    },
    [phase, board, turnIdx, gridSize, players]
  );

  useEffect(() => {
    if (phase !== 'PLAYING' || players.length === 0) return;
    const current = players[turnIdx];
    if (!current.isBot) return;

    const timer = setTimeout(() => {
      const moves = [];
      for (let r = 0; r <= gridSize; r++) {
        for (let c = 0; c < gridSize; c++) {
          if (board.hLines[r][c] === null) moves.push({ type: 'h', r, c });
        }
      }
      for (let r = 0; r < gridSize; r++) {
        for (let c = 0; c <= gridSize; c++) {
          if (board.vLines[r][c] === null) moves.push({ type: 'v', r, c });
        }
      }
      if (moves.length === 0) return;

      const scoringMoves = [];
      const safeMoves = [];
      for (const m of moves) {
        const adjBoxes = [];
        if (m.type === 'h') {
          if (m.r > 0) adjBoxes.push([m.r - 1, m.c]);
          if (m.r < gridSize) adjBoxes.push([m.r, m.c]);
        } else {
          if (m.c > 0) adjBoxes.push([m.r, m.c - 1]);
          if (m.c < gridSize) adjBoxes.push([m.r, m.c]);
        }

        const sides = adjBoxes.map(([br, bc]) =>
          countBoxSides(board.hLines, board.vLines, br, bc)
        );
        if (sides.some((s) => s === 3)) scoringMoves.push(m);
        else if (sides.every((s) => s < 2)) safeMoves.push(m);
      }

      let pick;
      if (scoringMoves.length > 0) {
        pick = scoringMoves[Math.floor(Math.random() * scoringMoves.length)];
      } else if (safeMoves.length > 0) {
        pick = safeMoves[Math.floor(Math.random() * safeMoves.length)];
      } else {
        // Forced sacrifice: give away the shortest chain
        let minChain = Infinity;
        let bestSacrifices = [];
        for (const m of moves) {
          const chain = simulateChainLength(board, gridSize, m);
          if (chain < minChain) {
            minChain = chain;
            bestSacrifices = [m];
          } else if (chain === minChain) {
            bestSacrifices.push(m);
          }
        }
        pick = bestSacrifices[Math.floor(Math.random() * bestSacrifices.length)];
      }

      applyMove(pick.type, pick.r, pick.c);
    }, 350);

    return () => clearTimeout(timer);
  }, [phase, players, turnIdx, board, gridSize, applyMove]);

  if (phase === 'SETUP') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '18px', width: '100%', maxWidth: '500px' }}>
        <h2 style={{ fontFamily: 'var(--font-pixel)', fontSize: '14px', color: '#ec4899' }}>
          DOTS &amp; BOXES SETUP
        </h2>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
          {[2, 3, 4].map((cnt) => (
            <button
              key={cnt}
              className={`pixel-tab ${playerCount === cnt ? 'active' : ''}`}
              onClick={() => setPlayerCount(cnt)}
            >
              {cnt} PLAYERS
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
          {BOARD_SIZES.map((opt, idx) => (
            <button
              key={opt.size}
              className={`pixel-tab ${sizeIdx === idx ? 'active' : ''}`}
              onClick={() => setSizeIdx(idx)}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', width: '100%' }}>
          {configs.slice(0, playerCount).map((cfg, idx) => (
            <div
              key={idx}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                background: '#0b1021',
                border: `3px solid ${cfg.color}`,
                padding: '10px',
              }}
            >
              <span style={{ width: '16px', height: '16px', background: cfg.color }} />
              <input
                value={cfg.name}
                maxLength={12}
                onChange={(e) =>
                  setConfigs((prev) =>
                    prev.map((c, i) => (i === idx ? { ...c, name: e.target.value } : c))
                  )
                }
                style={{
                  flex: 1,
                  background: '#131b36',
                  color: '#fff',
                  border: '2px solid #334a8a',
                  padding: '6px 10px',
                  fontFamily: 'var(--font-body)',
                  fontSize: '20px',
                }}
              />
              <button
                className={`pixel-tab ${cfg.isBot ? 'active' : ''}`}
                style={{ padding: '8px 10px' }}
                onClick={() =>
                  setConfigs((prev) =>
                    prev.map((c, i) => (i === idx ? { ...c, isBot: !c.isBot } : c))
                  )
                }
              >
                {cfg.isBot ? '🤖 BOT' : '👤 HUMAN'}
              </button>
            </div>
          ))}
        </div>

        <button className="pixel-btn" style={{ '--card-color': '#ec4899' }} onClick={startGame}>
          START MATCH
        </button>
      </div>
    );
  }

  const currentPlayer = players[turnIdx];
  const { boxPx, dotPx } = selectedSize;

  const rankings = [...players]
    .sort((a, b) => b.score - a.score)
    .map((p) => ({
      name: p.name,
      color: p.color,
      isBot: p.isBot,
      detail: `${p.score} BOX${p.score === 1 ? '' : 'ES'}`,
    }));

  const isTie = rankings.length > 1 && rankings[0].detail === rankings[1].detail;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '18px', width: '100%' }}>
      <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', justifyContent: 'center' }}>
        {players.map((p, idx) => (
          <div
            key={idx}
            style={{
              padding: '8px 14px',
              background: '#0b1021',
              border: `3px solid ${p.color}`,
              boxShadow: idx === turnIdx && phase === 'PLAYING' ? `0 0 12px ${p.color}` : 'none',
              fontFamily: 'var(--font-pixel)',
              fontSize: '10px',
              color: p.color,
            }}
          >
            {p.name}: {p.score}
          </div>
        ))}
      </div>

      {phase === 'PLAYING' && (
        <div style={{ fontFamily: 'var(--font-pixel)', fontSize: '11px', color: currentPlayer.color }}>
          {currentPlayer.isBot ? `🤖 ${currentPlayer.name} THINKING...` : `${currentPlayer.name}'S TURN`}
        </div>
      )}

      <div style={{ maxWidth: '100%', overflowX: 'auto' }}>
        <div style={{ background: '#0b1021', border: '4px solid #ec4899', padding: '14px', display: 'inline-block' }}>
          {Array.from({ length: gridSize * 2 + 1 }).map((_, rowIdx) => {
            const isDotRow = rowIdx % 2 === 0;
            const r = Math.floor(rowIdx / 2);

            return (
              <div key={rowIdx} style={{ display: 'flex', alignItems: 'center' }}>
                {Array.from({ length: gridSize * 2 + 1 }).map((__, colIdx) => {
                  const isDotCol = colIdx % 2 === 0;
                  const c = Math.floor(colIdx / 2);

                  if (isDotRow && isDotCol) {
                    return (
                      <div
                        key={colIdx}
                        style={{
                          width: `${dotPx}px`,
                          height: `${dotPx}px`,
                          borderRadius: '50%',
                          background: '#f8fafc',
                        }}
                      />
                    );
                  }

                  if (isDotRow && !isDotCol) {
                    const owner = board.hLines[r][c];
                    return (
                      <button
                        key={colIdx}
                        disabled={owner !== null || currentPlayer.isBot || phase !== 'PLAYING'}
                        onClick={() => applyMove('h', r, c)}
                        style={{
                          width: `${boxPx}px`,
                          height: `${dotPx}px`,
                          background: owner !== null ? players[owner].color : '#1e2a54',
                          border: 'none',
                          cursor: owner === null && !currentPlayer.isBot ? 'pointer' : 'default',
                        }}
                      />
                    );
                  }

                  if (!isDotRow && isDotCol) {
                    const owner = board.vLines[r][c];
                    return (
                      <button
                        key={colIdx}
                        disabled={owner !== null || currentPlayer.isBot || phase !== 'PLAYING'}
                        onClick={() => applyMove('v', r, c)}
                        style={{
                          width: `${dotPx}px`,
                          height: `${boxPx}px`,
                          background: owner !== null ? players[owner].color : '#1e2a54',
                          border: 'none',
                          cursor: owner === null && !currentPlayer.isBot ? 'pointer' : 'default',
                        }}
                      />
                    );
                  }

                  const boxOwner = board.boxes[r][c];
                  return (
                    <div
                      key={colIdx}
                      style={{
                        width: `${boxPx}px`,
                        height: `${boxPx}px`,
                        background: boxOwner !== null ? `${players[boxOwner].color}44` : 'transparent',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontFamily: 'var(--font-pixel)',
                        fontSize: boxPx <= 30 ? '9px' : '11px',
                        color: boxOwner !== null ? players[boxOwner].color : 'transparent',
                      }}
                    >
                      {boxOwner !== null ? players[boxOwner].name.slice(0, 2) : ''}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>

      <div style={{ display: 'flex', gap: '12px' }}>
        <button className="pixel-tab" onClick={startGame}>
          PLAY AGAIN
        </button>
        <button className="pixel-tab" onClick={() => setPhase('SETUP')}>
          CHANGE SETUP
        </button>
      </div>

      {phase === 'OVER' && (
        <ResultModal
          type="multi"
          title={isTie ? 'IT IS A TIE!' : 'MATCH COMPLETE!'}
          subtitle={
            isTie
              ? 'TOP PLAYERS TIED FOR 1ST!'
              : `${rankings[0]?.name} CLAIMS THE BOARD!`
          }
          rankings={rankings}
          accentColor="#ec4899"
          onPlayAgain={startGame}
          secondaryLabel="CHANGE SETUP"
          onSecondary={() => setPhase('SETUP')}
        />
      )}
    </div>
  );
}