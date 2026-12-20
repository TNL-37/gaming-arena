import { useState, useEffect, useCallback } from 'react';
import ResultModal from '../../components/ResultModal';
import {
  DEFAULT_PLAYERS,
  BOARD_SIZES,
  createBoardState,
  applyLineMove,
  chooseDotsBotMove,
  getDotsRankings,
} from './dotsEngine';

export default function DotsAndBoxesGame({ onMatchEnd, onConsumeTicket }) {
  const [phase, setPhase] = useState('SETUP');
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
    const humanCount = active.filter((p) => !p.isBot).length;
    const botCount = active.filter((p) => p.isBot).length;
    const matchMode =
      humanCount === 1 && botCount >= 1 ? `bot_${playerCount}p` : 'local_pvp';
    if (onConsumeTicket && !onConsumeTicket(matchMode)) return;
    setPlayers(active);
    setBoard(createBoardState(gridSize));
    setTurnIdx(0);
    setPhase('PLAYING');
  };

  const applyMove = useCallback(
    (type, r, c) => {
      if (phase !== 'PLAYING') return;
      const result = applyLineMove(board, players, turnIdx, gridSize, type, r, c);
      if (!result) return;

      setBoard(result.board);
      setPlayers(result.players);

      if (result.isOver) {
        setPhase('OVER');
        const maxScore = Math.max(...result.players.map((p) => p.score));
        const winners = result.players.filter((p) => p.score === maxScore);
        if (winners.length === 1) {
          onMatchEnd?.(!winners[0].isBot);
        }
      } else {
        setTurnIdx(result.nextTurnIdx);
      }
    },
    [phase, board, players, turnIdx, gridSize, onMatchEnd]
  );

  useEffect(() => {
    if (phase !== 'PLAYING' || players.length === 0) return;
    if (!players[turnIdx].isBot) return;

    const timer = setTimeout(() => {
      const pick = chooseDotsBotMove(board, gridSize);
      if (pick) applyMove(pick.type, pick.r, pick.c);
    }, 350);

    return () => clearTimeout(timer);
  }, [phase, players, turnIdx, board, gridSize, applyMove]);

  if (phase === 'SETUP') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '18px', width: '100%', maxWidth: '500px' }}>
        <h2 style={{ fontFamily: 'var(--font-pixel)', fontSize: 'clamp(12px, 3vw, 14px)', color: '#ec4899', textAlign: 'center' }}>
          DOTS &amp; BOXES SETUP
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

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
          {BOARD_SIZES.map((opt, idx) => (
            <button
              key={opt.size}
              type="button"
              className={`pixel-tab ${sizeIdx === idx ? 'active' : ''}`}
              style={{ touchAction: 'manipulation' }}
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
                flexWrap: 'wrap',
                gap: '8px',
                background: '#0b1021',
                border: `3px solid ${cfg.color}`,
                padding: '10px',
              }}
            >
              <span style={{ width: '14px', height: '14px', background: cfg.color, flexShrink: 0 }} />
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
                    prev.map((c, i) => (i === idx ? { ...c, isBot: !c.isBot } : c))
                  )
                }
              >
                {cfg.isBot ? '\u{1F916} BOT' : '\u{1F464} HUMAN'}
              </button>
            </div>
          ))}
        </div>

        <button
          type="button"
          className="pixel-btn"
          style={{ '--card-color': '#ec4899', touchAction: 'manipulation' }}
          onClick={startGame}
        >
          START MATCH
        </button>
      </div>
    );
  }

  const currentPlayer = players[turnIdx];
  const { boxPx, dotPx } = selectedSize;
  const rankings = getDotsRankings(players);
  const isTie = rankings.length > 1 && rankings[0].detail === rankings[1].detail;

  const dotTrack = `clamp(8px, 3vw, ${dotPx}px)`;
  const gridTrack = Array.from({ length: gridSize * 2 + 1 }, (_, i) =>
    i % 2 === 0 ? dotTrack : 'minmax(0, 1fr)'
  ).join(' ');
  const maxBoardPx = gridSize * boxPx + (gridSize + 1) * dotPx + 28;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '16px', width: '100%' }}>
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
        {players.map((p, idx) => (
          <div
            key={idx}
            style={{
              padding: '8px 12px',
              background: '#0b1021',
              border: `3px solid ${p.color}`,
              boxShadow: idx === turnIdx && phase === 'PLAYING' ? `0 0 12px ${p.color}` : 'none',
              fontFamily: 'var(--font-pixel)',
              fontSize: 'clamp(8px, 2.3vw, 10px)',
              color: p.color,
            }}
          >
            {p.name}: {p.score}
          </div>
        ))}
      </div>

      {phase === 'PLAYING' && (
        <div style={{ fontFamily: 'var(--font-pixel)', fontSize: 'clamp(9px, 2.5vw, 11px)', color: currentPlayer.color, textAlign: 'center' }}>
          {currentPlayer.isBot ? `\u{1F916} ${currentPlayer.name} THINKING...` : `${currentPlayer.name}'S TURN`}
        </div>
      )}

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: gridTrack,
          gridTemplateRows: gridTrack,
          width: '100%',
          maxWidth: `${maxBoardPx}px`,
          aspectRatio: '1 / 1',
          background: '#0b1021',
          border: '4px solid #ec4899',
          padding: 'clamp(10px, 3vw, 14px)',
          touchAction: 'manipulation',
        }}
      >
        {Array.from({ length: gridSize * 2 + 1 }).map((_, rowIdx) =>
          Array.from({ length: gridSize * 2 + 1 }).map((__, colIdx) => {
            const isDotRow = rowIdx % 2 === 0;
            const isDotCol = colIdx % 2 === 0;
            const r = Math.floor(rowIdx / 2);
            const c = Math.floor(colIdx / 2);

            if (isDotRow && isDotCol) {
              return (
                <div
                  key={`${rowIdx}-${colIdx}`}
                  style={{
                    width: '100%',
                    height: '100%',
                    borderRadius: '50%',
                    background: '#f8fafc',
                    position: 'relative',
                    zIndex: 1,
                  }}
                />
              );
            }

            if (isDotRow && !isDotCol) {
              const owner = board.hLines[r][c];
              const canTap = owner === null && !currentPlayer.isBot && phase === 'PLAYING';
              return (
                <button
                  key={`${rowIdx}-${colIdx}`}
                  type="button"
                  aria-label={`Horizontal line ${r}-${c}`}
                  disabled={!canTap}
                  onClick={() => applyMove('h', r, c)}
                  style={{
                    position: 'relative',
                    width: '100%',
                    height: '100%',
                    background: 'transparent',
                    border: 'none',
                    padding: 0,
                    cursor: canTap ? 'pointer' : 'default',
                    touchAction: 'manipulation',
                    WebkitTapHighlightColor: 'transparent',
                    overflow: 'visible',
                  }}
                >
                  <span
                    style={{
                      position: 'absolute',
                      inset: 0,
                      background: owner !== null ? players[owner].color : '#1e2a54',
                      borderRadius: '2px',
                      pointerEvents: 'none',
                    }}
                  />
                  {canTap && (
                    <span
                      style={{
                        position: 'absolute',
                        top: '-10px',
                        bottom: '-10px',
                        left: '6px',
                        right: '6px',
                        zIndex: 3,
                      }}
                    />
                  )}
                </button>
              );
            }

            if (!isDotRow && isDotCol) {
              const owner = board.vLines[r][c];
              const canTap = owner === null && !currentPlayer.isBot && phase === 'PLAYING';
              return (
                <button
                  key={`${rowIdx}-${colIdx}`}
                  type="button"
                  aria-label={`Vertical line ${r}-${c}`}
                  disabled={!canTap}
                  onClick={() => applyMove('v', r, c)}
                  style={{
                    position: 'relative',
                    width: '100%',
                    height: '100%',
                    background: 'transparent',
                    border: 'none',
                    padding: 0,
                    cursor: canTap ? 'pointer' : 'default',
                    touchAction: 'manipulation',
                    WebkitTapHighlightColor: 'transparent',
                    overflow: 'visible',
                  }}
                >
                  <span
                    style={{
                      position: 'absolute',
                      inset: 0,
                      background: owner !== null ? players[owner].color : '#1e2a54',
                      borderRadius: '2px',
                      pointerEvents: 'none',
                    }}
                  />
                  {canTap && (
                    <span
                      style={{
                        position: 'absolute',
                        left: '-10px',
                        right: '-10px',
                        top: '6px',
                        bottom: '6px',
                        zIndex: 3,
                      }}
                    />
                  )}
                </button>
              );
            }

            const boxOwner = board.boxes[r][c];
            return (
              <div
                key={`${rowIdx}-${colIdx}`}
                style={{
                  width: '100%',
                  height: '100%',
                  background: boxOwner !== null ? `${players[boxOwner].color}44` : 'transparent',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  overflow: 'hidden',
                  fontFamily: 'var(--font-pixel)',
                  fontSize: 'clamp(7px, 2.2vw, 11px)',
                  color: boxOwner !== null ? players[boxOwner].color : 'transparent',
                }}
              >
                {boxOwner !== null ? players[boxOwner].name.slice(0, 2) : ''}
              </div>
            );
          })
        )}
      </div>

      <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', justifyContent: 'center' }}>
        <button
          type="button"
          className="pixel-tab"
          style={{ touchAction: 'manipulation' }}
          onClick={startGame}
        >
          PLAY AGAIN
        </button>
        <button
          type="button"
          className="pixel-tab"
          style={{ touchAction: 'manipulation' }}
          onClick={() => setPhase('SETUP')}
        >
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
