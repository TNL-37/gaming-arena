import { useState, useEffect, useCallback } from 'react';
import ResultModal from '../../components/ResultModal';

const PLAYER_SLOTS = [
  { id: 0, defaultName: 'RED', color: '#f43f5e', startIdx: 0 },
  { id: 1, defaultName: 'GREEN', color: '#22c55e', startIdx: 13 },
  { id: 2, defaultName: 'YELLOW', color: '#facc15', startIdx: 26 },
  { id: 3, defaultName: 'BLUE', color: '#3b82f6', startIdx: 39 },
];

const OUTER_TRACK = [
  [6, 1], [6, 2], [6, 3], [6, 4], [6, 5],
  [5, 6], [4, 6], [3, 6], [2, 6], [1, 6], [0, 6],
  [0, 7], [0, 8],
  [1, 8], [2, 8], [3, 8], [4, 8], [5, 8],
  [6, 9], [6, 10], [6, 11], [6, 12], [6, 13], [6, 14],
  [7, 14], [8, 14],
  [8, 13], [8, 12], [8, 11], [8, 10], [8, 9],
  [9, 8], [10, 8], [11, 8], [12, 8], [13, 8], [14, 8],
  [14, 7], [14, 6],
  [13, 6], [12, 6], [11, 6], [10, 6], [9, 6],
  [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0],
  [7, 0], [6, 0],
];

const HOME_PATHS = {
  0: [[7, 1], [7, 2], [7, 3], [7, 4], [7, 5]],
  1: [[1, 7], [2, 7], [3, 7], [4, 7], [5, 7]],
  2: [[7, 13], [7, 12], [7, 11], [7, 10], [7, 9]],
  3: [[13, 7], [12, 7], [11, 7], [10, 7], [9, 7]],
};

const YARD_SPOTS = {
  0: [[2, 2], [2, 3], [3, 2], [3, 3]],
  1: [[2, 11], [2, 12], [3, 11], [3, 12]],
  2: [[11, 11], [11, 12], [12, 11], [12, 12]],
  3: [[11, 2], [11, 3], [12, 2], [12, 3]],
};

const SAFE_GLOBAL_INDICES = new Set([0, 8, 13, 21, 26, 34, 39, 47]);

const DICE_PIPS = {
  1: [4],
  2: [0, 8],
  3: [0, 4, 8],
  4: [0, 2, 6, 8],
  5: [0, 2, 4, 6, 8],
  6: [0, 2, 3, 5, 6, 8],
};

function DiceFace({ value, rolling, color, onClick, disabled }) {
  const pips = DICE_PIPS[value || 1];

  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={disabled ? '' : 'Click to roll dice'}
      style={{
        width: '68px',
        height: '68px',
        background: '#f8fafc',
        border: `4px solid ${color}`,
        boxShadow: rolling
          ? `0 0 18px ${color}`
          : '0 5px 0 rgba(0,0,0,0.6), inset -3px -3px 0 #cbd5e1',
        borderRadius: '10px',
        padding: '10px',
        display: 'grid',
        gridTemplateColumns: 'repeat(3, 1fr)',
        gridTemplateRows: 'repeat(3, 1fr)',
        gap: '4px',
        cursor: disabled ? 'default' : 'pointer',
        animation: rolling ? 'ludoDiceShake 0.14s infinite' : 'none',
        transition: 'transform 0.1s ease',
      }}
    >
      {Array.from({ length: 9 }).map((_, idx) => (
        <span
          key={idx}
          style={{
            width: '100%',
            height: '100%',
            borderRadius: '50%',
            background: pips.includes(idx) ? '#0f172a' : 'transparent',
            display: 'block',
          }}
        />
      ))}
    </button>
  );
}

function getTokenCoord(slotId, step, tokenIdx) {
  if (step === -1) return YARD_SPOTS[slotId][tokenIdx];
  if (step >= 0 && step <= 50) {
    const globalIdx = (PLAYER_SLOTS[slotId].startIdx + step) % 52;
    return OUTER_TRACK[globalIdx];
  }
  if (step >= 51 && step <= 55) {
    return HOME_PATHS[slotId][step - 51];
  }
  return [7, 7];
}

function getMovableTokens(tokens, dice) {
  const movable = [];
  tokens.forEach((step, idx) => {
    if (step === -1 && dice === 6) movable.push(idx);
    else if (step >= 0 && step + dice <= 56) movable.push(idx);
  });
  return movable;
}

// Heuristic scoring for Ludo Bot AI: captures, safe tiles, home entry, escaping danger
function chooseBestBotToken(players, turnIdx, movable, dice) {
  const current = players[turnIdx];
  const myStart = PLAYER_SLOTS[current.slotId].startIdx;

  // Collect all opponent outer-track positions
  const oppGlobals = [];
  players.forEach((opp, oIdx) => {
    if (oIdx === turnIdx) return;
    const oppStart = PLAYER_SLOTS[opp.slotId].startIdx;
    opp.tokens.forEach((step) => {
      if (step >= 0 && step <= 50) {
        oppGlobals.push((oppStart + step) % 52);
      }
    });
  });

  let bestIdx = movable[0];
  let bestScore = -Infinity;

  for (const idx of movable) {
    const st = current.tokens[idx];
    const newStep = st === -1 ? 0 : st + dice;
    let score = newStep * 0.5;

    if (newStep === 56) score += 150; // Finish token
    if (st === -1) score += 55; // Bring token out of yard
    if (st <= 50 && newStep >= 51) score += 90; // Enter safe home stretch

    // Check current position safety / danger
    if (st >= 0 && st <= 50) {
      const curGlobal = (myStart + st) % 52;
      if (SAFE_GLOBAL_INDICES.has(curGlobal)) {
        score -= 25; // Prefer staying on a safe tile unless there's a strong reason
      } else {
        const inDanger = oppGlobals.some((og) => {
          const dist = (curGlobal - og + 52) % 52;
          return dist >= 1 && dist <= 6;
        });
        if (inDanger) score += 45; // Escape nearby opponent
      }
    }

    // Check destination tile for capture or safety
    if (newStep >= 0 && newStep <= 50) {
      const newGlobal = (myStart + newStep) % 52;
      if (SAFE_GLOBAL_INDICES.has(newGlobal)) {
        score += 60; // Land on safe tile
      } else if (oppGlobals.includes(newGlobal)) {
        score += 130; // Capture opponent
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestIdx = idx;
    }
  }

  return bestIdx;
}

export default function LudoGame() {
  const [phase, setPhase] = useState('SETUP'); // SETUP | PLAYING | OVER
  const [playerCount, setPlayerCount] = useState(2);
  const [configs, setConfigs] = useState(
    PLAYER_SLOTS.map((s, i) => ({
      slotId: s.id,
      name: s.defaultName,
      isBot: i > 0,
      color: s.color,
    }))
  );

  const [players, setPlayers] = useState([]);
  const [turnIdx, setTurnIdx] = useState(0);
  const [dice, setDice] = useState(null);
  const [displayDice, setDisplayDice] = useState(1);
  const [isRolling, setIsRolling] = useState(false);
  const [message, setMessage] = useState('');

  const activeSlots =
    playerCount === 2 ? [0, 2] : playerCount === 3 ? [0, 1, 2] : [0, 1, 2, 3];

  const startGame = () => {
    const initialized = activeSlots.map((slotId) => {
      const cfg = configs[slotId];
      return {
        ...cfg,
        name: cfg.name.trim() || PLAYER_SLOTS[slotId].defaultName,
        tokens: [-1, -1, -1, -1],
      };
    });
    setPlayers(initialized);
    setTurnIdx(0);
    setDice(null);
    setDisplayDice(1);
    setIsRolling(false);
    setMessage(`${initialized[0].name}'S TURN — ROLL THE DICE!`);
    setPhase('PLAYING');
  };

  const advanceTurn = useCallback(
    (nextPlayers, extraTurn) => {
      if (extraTurn) {
        setDice(null);
        setMessage(`${nextPlayers[turnIdx].name} GETS AN EXTRA TURN!`);
      } else {
        const nextIdx = (turnIdx + 1) % nextPlayers.length;
        setTurnIdx(nextIdx);
        setDice(null);
        setMessage(`${nextPlayers[nextIdx].name}'S TURN — ROLL THE DICE!`);
      }
    },
    [turnIdx]
  );

  const moveToken = useCallback(
    (tokenIdx, rolledValue) => {
      const current = players[turnIdx];
      const step = current.tokens[tokenIdx];
      const newStep = step === -1 ? 0 : step + rolledValue;
      let captured = false;

      const nextPlayers = players.map((p, pIdx) => {
        if (pIdx === turnIdx) {
          const updatedTokens = [...p.tokens];
          updatedTokens[tokenIdx] = newStep;
          return { ...p, tokens: updatedTokens };
        }
        return { ...p, tokens: [...p.tokens] };
      });

      if (newStep >= 0 && newStep <= 50) {
        const myGlobal = (PLAYER_SLOTS[current.slotId].startIdx + newStep) % 52;
        if (!SAFE_GLOBAL_INDICES.has(myGlobal)) {
          nextPlayers.forEach((opp, oIdx) => {
            if (oIdx === turnIdx) return;
            opp.tokens = opp.tokens.map((oppStep) => {
              if (oppStep >= 0 && oppStep <= 50) {
                const oppGlobal = (PLAYER_SLOTS[opp.slotId].startIdx + oppStep) % 52;
                if (oppGlobal === myGlobal) {
                  captured = true;
                  return -1;
                }
              }
              return oppStep;
            });
          });
        }
      }

      setPlayers(nextPlayers);

      if (nextPlayers[turnIdx].tokens.every((t) => t === 56)) {
        setPhase('OVER');
        setMessage(`🏆 ${nextPlayers[turnIdx].name} WINS!`);
        return;
      }

      advanceTurn(nextPlayers, rolledValue === 6 || captured || newStep === 56);
    },
    [players, turnIdx, advanceTurn]
  );

  const handleRoll = useCallback(() => {
    if (phase !== 'PLAYING' || dice !== null || isRolling) return;
    const current = players[turnIdx];
    const finalRoll = Math.floor(Math.random() * 6) + 1;

    setIsRolling(true);
    setMessage(`${current.name} IS ROLLING...`);

    let ticks = 0;
    const animInterval = setInterval(() => {
      setDisplayDice(Math.floor(Math.random() * 6) + 1);
      ticks++;
      if (ticks >= 7) {
        clearInterval(animInterval);
        setDisplayDice(finalRoll);
        setIsRolling(false);
        setDice(finalRoll);

        const movable = getMovableTokens(current.tokens, finalRoll);
        if (movable.length === 0) {
          setMessage(`${current.name} ROLLED ${finalRoll} — NO MOVES!`);
          setTimeout(() => {
            advanceTurn(players, false);
          }, 750);
        } else if (movable.length === 1 && !current.isBot) {
          setMessage(`${current.name} ROLLED ${finalRoll}!`);
          setTimeout(() => moveToken(movable[0], finalRoll), 350);
        } else {
          setMessage(`${current.name} ROLLED ${finalRoll} — PICK A TOKEN`);
        }
      }
    }, 75);
  }, [phase, dice, isRolling, players, turnIdx, advanceTurn, moveToken]);

  useEffect(() => {
    if (phase !== 'PLAYING' || players.length === 0 || isRolling) return;
    const current = players[turnIdx];
    if (!current.isBot) return;

    if (dice === null) {
      const t = setTimeout(() => handleRoll(), 550);
      return () => clearTimeout(t);
    }

    const movable = getMovableTokens(current.tokens, dice);
    if (movable.length > 0) {
      const t = setTimeout(() => {
        const best = chooseBestBotToken(players, turnIdx, movable, dice);
        moveToken(best, dice);
      }, 650);
      return () => clearTimeout(t);
    }
  }, [phase, players, turnIdx, dice, isRolling, handleRoll, moveToken]);

  if (phase === 'SETUP') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '20px', width: '100%', maxWidth: '480px' }}>
        <h2 style={{ fontFamily: 'var(--font-pixel)', fontSize: '14px', color: '#3b82f6' }}>
          LUDO MATCH SETUP
        </h2>

        <div style={{ display: 'flex', gap: '10px' }}>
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

        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', width: '100%' }}>
          {activeSlots.map((slotId) => {
            const cfg = configs[slotId];
            return (
              <div
                key={slotId}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  background: '#0b1021',
                  border: `3px solid ${cfg.color}`,
                  padding: '10px',
                }}
              >
                <span style={{ width: '16px', height: '16px', background: cfg.color, display: 'inline-block' }} />
                <input
                  value={cfg.name}
                  maxLength={12}
                  onChange={(e) =>
                    setConfigs((prev) =>
                      prev.map((c, i) => (i === slotId ? { ...c, name: e.target.value } : c))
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
                      prev.map((c, i) => (i === slotId ? { ...c, isBot: !c.isBot } : c))
                    )
                  }
                >
                  {cfg.isBot ? '🤖 BOT' : '👤 HUMAN'}
                </button>
              </div>
            );
          })}
        </div>

        <button className="pixel-btn" style={{ '--card-color': '#3b82f6' }} onClick={startGame}>
          START LUDO MATCH
        </button>
      </div>
    );
  }

  const currentPlayer = players[turnIdx];
  const movable = dice ? getMovableTokens(currentPlayer.tokens, dice) : [];

  const tokenMap = {};
  players.forEach((p, pIdx) => {
    p.tokens.forEach((step, tIdx) => {
      const [r, c] = getTokenCoord(p.slotId, step, tIdx);
      const key = `${r}-${c}`;
      if (!tokenMap[key]) tokenMap[key] = [];
      tokenMap[key].push({ pIdx, tIdx, color: p.color });
    });
  });

  const rankings = [...players]
    .sort((a, b) => {
      const aHome = a.tokens.filter((t) => t === 56).length;
      const bHome = b.tokens.filter((t) => t === 56).length;
      if (bHome !== aHome) return bHome - aHome;
      const aProg = a.tokens.reduce((s, t) => s + Math.max(0, t), 0);
      const bProg = b.tokens.reduce((s, t) => s + Math.max(0, t), 0);
      return bProg - aProg;
    })
    .map((p) => ({
      name: p.name,
      color: p.color,
      isBot: p.isBot,
      detail: `${p.tokens.filter((t) => t === 56).length}/4 HOME`,
    }));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '16px', width: '100%' }}>
      <style>{`
        @keyframes ludoDiceShake {
          0% { transform: rotate(0deg) scale(1); }
          25% { transform: rotate(-14deg) scale(1.08); }
          50% { transform: rotate(12deg) scale(0.95); }
          75% { transform: rotate(-10deg) scale(1.06); }
          100% { transform: rotate(0deg) scale(1); }
        }
      `}</style>

      <div style={{ fontFamily: 'var(--font-pixel)', fontSize: '11px', color: currentPlayer.color, textAlign: 'center' }}>
        {message}
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(15, 24px)',
          gridTemplateRows: 'repeat(15, 24px)',
          background: '#0b1021',
          border: '4px solid #3b82f6',
          maxWidth: '100%',
          overflowX: 'auto',
        }}
      >
        {Array.from({ length: 15 }).map((_, r) =>
          Array.from({ length: 15 }).map((__, c) => {
            let bg = '#0e1630';
            if (r < 6 && c < 6) bg = '#3d1522';
            else if (r < 6 && c > 8) bg = '#123824';
            else if (r > 8 && c > 8) bg = '#423710';
            else if (r > 8 && c < 6) bg = '#15294d';
            else if (r >= 6 && r <= 8 && c >= 6 && c <= 8) bg = '#1e293b';
            else if (r === 7 && c >= 1 && c <= 5) bg = '#f43f5e44';
            else if (c === 7 && r >= 1 && r <= 5) bg = '#22c55e44';
            else if (r === 7 && c >= 9 && c <= 13) bg = '#facc1544';
            else if (c === 7 && r >= 9 && r <= 13) bg = '#3b82f644';

            const cellTokens = tokenMap[`${r}-${c}`] || [];

            return (
              <div
                key={`${r}-${c}`}
                style={{
                  width: '24px',
                  height: '24px',
                  background: bg,
                  border: '1px solid #1e2a54',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  position: 'relative',
                }}
              >
                {cellTokens.map((tok, i) => {
                  const isMine = tok.pIdx === turnIdx;
                  const canClick =
                    phase === 'PLAYING' &&
                    !currentPlayer.isBot &&
                    !isRolling &&
                    isMine &&
                    movable.includes(tok.tIdx);

                  return (
                    <button
                      key={`${tok.pIdx}-${tok.tIdx}`}
                      onClick={() => canClick && moveToken(tok.tIdx, dice)}
                      style={{
                        width: '16px',
                        height: '16px',
                        borderRadius: '50%',
                        background: tok.color,
                        border: canClick ? '2px solid #fff' : '2px solid #000',
                        boxShadow: canClick ? '0 0 8px #fff' : 'none',
                        cursor: canClick ? 'pointer' : 'default',
                        padding: 0,
                        position: i > 0 ? 'absolute' : 'static',
                      }}
                    />
                  );
                })}
              </div>
            );
          })
        )}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: '18px', flexWrap: 'wrap', justifyContent: 'center' }}>
        {phase === 'PLAYING' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
            <DiceFace
              value={displayDice}
              rolling={isRolling}
              color={currentPlayer.color}
              disabled={dice !== null || isRolling || currentPlayer.isBot}
              onClick={handleRoll}
            />
            <button
              className="pixel-btn"
              style={{ width: 'auto', '--card-color': currentPlayer.color }}
              disabled={dice !== null || isRolling || currentPlayer.isBot}
              onClick={handleRoll}
            >
              {isRolling
                ? 'ROLLING...'
                : currentPlayer.isBot
                ? 'BOT TURN'
                : dice
                ? 'PICK TOKEN'
                : 'ROLL DICE'}
            </button>
          </div>
        )}

        <button className="pixel-tab" onClick={() => setPhase('SETUP')}>
          CHANGE PLAYERS
        </button>
      </div>

      {phase === 'OVER' && (
        <ResultModal
          type="multi"
          title="MATCH COMPLETE!"
          subtitle={`${rankings[0]?.name} TAKES 1ST PLACE!`}
          rankings={rankings}
          accentColor="#3b82f6"
          onPlayAgain={startGame}
          secondaryLabel="CHANGE PLAYERS"
          onSecondary={() => setPhase('SETUP')}
        />
      )}
    </div>
  );
}