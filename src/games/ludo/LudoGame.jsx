import { useState, useEffect, useCallback, useRef } from 'react';
import ResultModal from '../../components/ResultModal';
import {
  PLAYER_SLOTS,
  SAFE_COORD_KEYS,
  START_COORD_COLORS,
  getTokenCoord,
  getStepSequence,
  getMovableTokens,
  applyTokenMove,
  chooseBestBotToken,
  getLudoRankings,
} from './ludoEngine';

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
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={disabled ? '' : 'Click to roll dice'}
      style={{
        width: 'clamp(54px, 15vw, 68px)',
        height: 'clamp(54px, 15vw, 68px)',
        background: '#f8fafc',
        border: `4px solid ${color}`,
        boxShadow: rolling
          ? `0 0 18px ${color}`
          : '0 5px 0 rgba(0,0,0,0.6), inset -3px -3px 0 #cbd5e1',
        borderRadius: '10px',
        padding: 'clamp(7px, 2vw, 10px)',
        display: 'grid',
        gridTemplateColumns: 'repeat(3, 1fr)',
        gridTemplateRows: 'repeat(3, 1fr)',
        gap: '3px',
        cursor: disabled ? 'default' : 'pointer',
        touchAction: 'manipulation',
        WebkitTapHighlightColor: 'transparent',
        animation: rolling ? 'ludoDiceShake 0.14s infinite' : 'none',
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

export default function LudoGame({ onMatchEnd, onConsumeTicket }) {
  const [phase, setPhase] = useState('SETUP');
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
  const [isAnimating, setIsAnimating] = useState(false);
  const [homeBurst, setHomeBurst] = useState(null);
  const [eventBanner, setEventBanner] = useState('');
  const [message, setMessage] = useState('');

  const timersRef = useRef([]);
  const rollIntervalRef = useRef(null);

  const clearTimers = useCallback(() => {
    timersRef.current.forEach((id) => clearTimeout(id));
    timersRef.current = [];
    if (rollIntervalRef.current) {
      clearInterval(rollIntervalRef.current);
      rollIntervalRef.current = null;
    }
  }, []);

  useEffect(() => () => clearTimers(), [clearTimers]);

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
    const humanCount = initialized.filter((p) => !p.isBot).length;
    const botCount = initialized.filter((p) => p.isBot).length;
    const matchMode =
      humanCount === 1 && botCount >= 1 ? `bot_${playerCount}p` : 'local_pvp';
    if (onConsumeTicket && !onConsumeTicket(matchMode)) return;
    clearTimers();
    setPlayers(initialized);
    setTurnIdx(0);
    setDice(null);
    setDisplayDice(1);
    setIsRolling(false);
    setIsAnimating(false);
    setHomeBurst(null);
    setEventBanner('');
    setMessage(`${initialized[0].name}'S TURN \u2014 ROLL THE DICE!`);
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
        setMessage(`${nextPlayers[nextIdx].name}'S TURN \u2014 ROLL THE DICE!`);
      }
    },
    [turnIdx]
  );

  const moveToken = useCallback(
    (tokenIdx, rolledValue) => {
      if (isAnimating) return;
      const current = players[turnIdx];
      const fromStep = current.tokens[tokenIdx];
      const steps = getStepSequence(fromStep, rolledValue);

      setIsAnimating(true);

      steps.forEach((intermediateStep, i) => {
        const isLast = i === steps.length - 1;
        const t = setTimeout(() => {
          if (!isLast) {
            setPlayers((prev) =>
              prev.map((p, pIdx) => {
                if (pIdx !== turnIdx) return p;
                const updated = [...p.tokens];
                updated[tokenIdx] = intermediateStep;
                return { ...p, tokens: updated };
              })
            );
            return;
          }

          const { nextPlayers, captured, capturedNames, reachedHome, won, extraTurn } =
            applyTokenMove(players, turnIdx, tokenIdx, rolledValue);
          setPlayers(nextPlayers);
          setIsAnimating(false);

          if (reachedHome) {
            setHomeBurst(current.color);
            setEventBanner(`\u{1F3E0} ${current.name} REACHED HOME!`);
            const bt = setTimeout(() => {
              setHomeBurst(null);
              setEventBanner('');
            }, 1300);
            timersRef.current.push(bt);
          } else if (captured) {
            setEventBanner(`\u{1F4A5} ${current.name} CUT ${capturedNames.join(', ')}!`);
            const ct = setTimeout(() => setEventBanner(''), 1300);
            timersRef.current.push(ct);
          }

          if (won) {
            setPhase('OVER');
            setMessage(`\u{1F3C6} ${nextPlayers[turnIdx].name} WINS!`);
            const humanWon = !nextPlayers[turnIdx].isBot;
            onMatchEnd?.(humanWon);
            return;
          }

          advanceTurn(nextPlayers, extraTurn);
        }, (i + 1) * 110);

        timersRef.current.push(t);
      });
    },
    [isAnimating, players, turnIdx, advanceTurn, onMatchEnd]
  );

  const handleRoll = useCallback(() => {
    if (phase !== 'PLAYING' || dice !== null || isRolling || isAnimating) return;
    const current = players[turnIdx];
    const finalRoll = Math.floor(Math.random() * 6) + 1;

    setIsRolling(true);
    setMessage(`${current.name} IS ROLLING...`);

    let ticks = 0;
    if (rollIntervalRef.current) clearInterval(rollIntervalRef.current);
    rollIntervalRef.current = setInterval(() => {
      setDisplayDice(Math.floor(Math.random() * 6) + 1);
      ticks++;
      if (ticks >= 7) {
        clearInterval(rollIntervalRef.current);
        rollIntervalRef.current = null;
        setDisplayDice(finalRoll);
        setIsRolling(false);
        setDice(finalRoll);

        const movable = getMovableTokens(current.tokens, finalRoll);
        if (movable.length === 0) {
          setMessage(`${current.name} ROLLED ${finalRoll} \u2014 NO MOVES!`);
          const t = setTimeout(() => advanceTurn(players, false), 700);
          timersRef.current.push(t);
        } else if (movable.length === 1 && !current.isBot) {
          setMessage(`${current.name} ROLLED ${finalRoll}!`);
          const t = setTimeout(() => moveToken(movable[0], finalRoll), 300);
          timersRef.current.push(t);
        } else {
          setMessage(`${current.name} ROLLED ${finalRoll} \u2014 TAP A TOKEN`);
        }
      }
    }, 70);
  }, [phase, dice, isRolling, isAnimating, players, turnIdx, advanceTurn, moveToken]);

  useEffect(() => {
    if (phase !== 'PLAYING' || players.length === 0 || isRolling || isAnimating) return;
    const current = players[turnIdx];
    if (!current.isBot) return;

    if (dice === null) {
      const t = setTimeout(() => handleRoll(), 500);
      return () => clearTimeout(t);
    }

    const movable = getMovableTokens(current.tokens, dice);
    if (movable.length > 0) {
      const t = setTimeout(() => {
        const best = chooseBestBotToken(players, turnIdx, movable, dice);
        moveToken(best, dice);
      }, 550);
      return () => clearTimeout(t);
    }
  }, [phase, players, turnIdx, dice, isRolling, isAnimating, handleRoll, moveToken]);

  if (phase === 'SETUP') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '18px', width: '100%', maxWidth: '480px' }}>
        <h2 style={{ fontFamily: 'var(--font-pixel)', fontSize: 'clamp(12px, 3vw, 14px)', color: '#3b82f6', textAlign: 'center' }}>
          LUDO MATCH SETUP
        </h2>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
          {[2, 3, 4].map((cnt) => (
            <button
              key={cnt}
              type="button"
              className={`pixel-tab ${playerCount === cnt ? 'active' : ''}`}
              style={{ touchAction: 'manipulation' }}
              onClick={() => setPlayerCount(cnt)}
            >
              {cnt} PLAYERS
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', width: '100%' }}>
          {activeSlots.map((slotId) => {
            const cfg = configs[slotId];
            return (
              <div
                key={slotId}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '8px',
                  background: '#0b1021',
                  border: `3px solid ${cfg.color}`,
                  padding: '10px',
                }}
              >
                <span style={{ width: '14px', height: '14px', background: cfg.color, display: 'inline-block', flexShrink: 0 }} />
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
                    minWidth: '100px',
                    background: '#131b36',
                    color: '#fff',
                    border: '2px solid #334a8a',
                    padding: '6px 10px',
                    fontFamily: 'var(--font-body)',
                    fontSize: '20px',
                  }}
                />
                <button
                  type="button"
                  className={`pixel-tab ${cfg.isBot ? 'active' : ''}`}
                  style={{ padding: '8px 10px', touchAction: 'manipulation' }}
                  onClick={() =>
                    setConfigs((prev) =>
                      prev.map((c, i) => (i === slotId ? { ...c, isBot: !c.isBot } : c))
                    )
                  }
                >
                  {cfg.isBot ? '\u{1F916} BOT' : '\u{1F464} HUMAN'}
                </button>
              </div>
            );
          })}
        </div>
        <button
          type="button"
          className="pixel-btn"
          style={{ '--card-color': '#3b82f6', touchAction: 'manipulation' }}
          onClick={startGame}
        >
          START LUDO MATCH
        </button>
      </div>
    );
  }

  const currentPlayer = players[turnIdx];
  const movable = dice ? getMovableTokens(currentPlayer.tokens, dice) : [];
  const rankings = getLudoRankings(players);

  const tokenMap = {};
  players.forEach((p, pIdx) => {
    p.tokens.forEach((step, tIdx) => {
      const [r, c] = getTokenCoord(p.slotId, step, tIdx);
      const key = `${r}-${c}`;
      if (!tokenMap[key]) tokenMap[key] = [];
      tokenMap[key].push({ pIdx, tIdx, color: p.color, step });
    });
  });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '14px', width: '100%' }}>
      <style>{`
        @keyframes ludoDiceShake {
          0% { transform: rotate(0deg) scale(1); }
          25% { transform: rotate(-14deg) scale(1.08); }
          50% { transform: rotate(12deg) scale(0.95); }
          75% { transform: rotate(-10deg) scale(1.06); }
          100% { transform: rotate(0deg) scale(1); }
        }
        @keyframes ludoHomePulse {
          0% { transform: scale(1); box-shadow: 0 0 0 0 rgba(250, 204, 21, 0.9); }
          50% { transform: scale(1.25); box-shadow: 0 0 22px 6px rgba(250, 204, 21, 0.85); }
          100% { transform: scale(1); box-shadow: 0 0 0 0 rgba(250, 204, 21, 0); }
        }
        @keyframes ludoTokenPulse {
          0%, 100% { transform: scale(1); }
          50% { transform: scale(1.16); }
        }
      `}</style>

      <div style={{ fontFamily: 'var(--font-pixel)', fontSize: 'clamp(9px, 2.5vw, 11px)', color: currentPlayer.color, textAlign: 'center', lineHeight: 1.4 }}>
        {message}
      </div>

      {eventBanner && (
        <div
          style={{
            fontFamily: 'var(--font-pixel)',
            fontSize: 'clamp(9px, 2.4vw, 11px)',
            color: '#0f172a',
            background: '#facc15',
            padding: '6px 12px',
            border: '2px solid #000',
            textAlign: 'center',
          }}
        >
          {eventBanner}
        </div>
      )}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(15, minmax(0, 1fr))',
          gridTemplateRows: 'repeat(15, minmax(0, 1fr))',
          width: '100%',
          maxWidth: '480px',
          aspectRatio: '1 / 1',
          background: '#0b1021',
          border: '4px solid #3b82f6',
          touchAction: 'manipulation',
        }}
      >
        {Array.from({ length: 15 }).map((_, r) =>
          Array.from({ length: 15 }).map((__, c) => {
            const key = `${r}-${c}`;
            const isSafe = SAFE_COORD_KEYS.has(key);
            const startColor = START_COORD_COLORS[key];
            const isCenterHome = r === 7 && c === 7;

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
            else if (startColor) bg = `${startColor}55`;
            else if (isSafe) bg = '#1e3a5f';

            const cellTokens = tokenMap[key] || [];
            const isStacked = cellTokens.length > 1;
            const movableInCell =
              phase === 'PLAYING' && !currentPlayer.isBot && !isRolling && !isAnimating
                ? cellTokens.filter((tok) => tok.pIdx === turnIdx && movable.includes(tok.tIdx))
                : [];
            const cellHasMovable = movableInCell.length > 0;

            return (
              <div
                key={key}
                onClick={() => {
                  if (cellHasMovable) moveToken(movableInCell[0].tIdx, dice);
                }}
                style={{
                  width: '100%',
                  height: '100%',
                  minWidth: 0,
                  minHeight: 0,
                  background: isCenterHome && homeBurst ? homeBurst : bg,
                  border: cellHasMovable
                    ? '1.5px solid #fff'
                    : isSafe
                      ? '1px solid #facc15'
                      : '1px solid #1e2a54',
                  display: isStacked ? 'grid' : 'flex',
                  gridTemplateColumns: isStacked ? 'repeat(2, minmax(0, 1fr))' : undefined,
                  placeItems: 'center',
                  alignItems: 'center',
                  justifyContent: 'center',
                  position: 'relative',
                  padding: isStacked ? '1px' : 0,
                  gap: isStacked ? '1px' : 0,
                  cursor: cellHasMovable ? 'pointer' : 'default',
                  touchAction: 'manipulation',
                  WebkitTapHighlightColor: 'transparent',
                  animation: isCenterHome && homeBurst ? 'ludoHomePulse 0.6s ease-in-out 2' : 'none',
                }}
              >
                {isSafe && cellTokens.length === 0 && (
                  <span
                    style={{
                      fontSize: 'clamp(8px, 2.8vw, 13px)',
                      color: startColor || '#facc15',
                      lineHeight: 1,
                      pointerEvents: 'none',
                    }}
                  >
                    {'\u2605'}
                  </span>
                )}
                {isCenterHome && cellTokens.length === 0 && (
                  <span style={{ fontSize: 'clamp(8px, 2.8vw, 13px)', lineHeight: 1, pointerEvents: 'none' }}>
                    {'\u{1F3C6}'}
                  </span>
                )}

                {cellTokens.map((tok) => {
                  const isMine = tok.pIdx === turnIdx;
                  const canClick =
                    phase === 'PLAYING' &&
                    !currentPlayer.isBot &&
                    !isRolling &&
                    !isAnimating &&
                    isMine &&
                    movable.includes(tok.tIdx);

                  return (
                    <button
                      key={`${tok.pIdx}-${tok.tIdx}`}
                      type="button"
                      onClick={(e) => {
                        if (canClick) {
                          e.stopPropagation();
                          moveToken(tok.tIdx, dice);
                        }
                      }}
                      aria-label={`Player ${tok.pIdx + 1} Token ${tok.tIdx + 1}`}
                      style={{
                        width: isStacked ? '86%' : '70%',
                        aspectRatio: '1 / 1',
                        borderRadius: '50%',
                        background: tok.color,
                        border: canClick ? '2px solid #fff' : '1.5px solid #000',
                        boxShadow: canClick ? '0 0 8px #fff' : 'none',
                        cursor: canClick ? 'pointer' : 'default',
                        padding: 0,
                        touchAction: 'manipulation',
                        animation: canClick ? 'ludoTokenPulse 0.7s infinite' : 'none',
                      }}
                    />
                  );
                })}
              </div>
            );
          })
        )}
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap', justifyContent: 'center' }}>
        {phase === 'PLAYING' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap', justifyContent: 'center' }}>
            <DiceFace
              value={displayDice}
              rolling={isRolling}
              color={currentPlayer.color}
              disabled={dice !== null || isRolling || isAnimating || currentPlayer.isBot}
              onClick={handleRoll}
            />
            <button
              type="button"
              className="pixel-btn"
              style={{ width: 'auto', '--card-color': currentPlayer.color, touchAction: 'manipulation' }}
              disabled={dice !== null || isRolling || isAnimating || currentPlayer.isBot}
              onClick={handleRoll}
            >
              {isRolling
                ? 'ROLLING...'
                : isAnimating
                  ? 'MOVING...'
                  : currentPlayer.isBot
                    ? 'BOT TURN'
                    : dice
                      ? 'TAP TOKEN'
                      : 'ROLL DICE'}
            </button>
          </div>
        )}
        <button
          type="button"
          className="pixel-tab"
          style={{ touchAction: 'manipulation' }}
          onClick={() => setPhase('SETUP')}
        >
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
