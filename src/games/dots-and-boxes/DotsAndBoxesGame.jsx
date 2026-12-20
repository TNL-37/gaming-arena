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
    if (onConsumeTicket && !onConsumeTicket()) return;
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
  const rankings = getDotsRankings(players);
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