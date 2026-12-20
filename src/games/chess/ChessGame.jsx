import { useState, useEffect, useCallback, useMemo } from 'react';
import { Chess } from 'chess.js';
import ResultModal from '../../components/ResultModal';
import {
  DIFFICULTY_LEVELS,
  chooseBestChessMove,
  getChessStatus,
} from './chessEngine';

const PIECE_UNICODE = {
  wp: '♙',
  wn: '♘',
  wb: '♗',
  wr: '♖',
  wq: '♕',
  wk: '♔',
  bp: '♟',
  bn: '♞',
  bb: '♝',
  br: '♜',
  bq: '♛',
  bk: '♚',
};

const FILES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];

export default function ChessGame({ onMatchEnd, onConsumeTicket }) {
  const [phase, setPhase] = useState('SETUP');
  const [mode, setMode] = useState('bot'); // 'bot' | 'pvp'
  const [difficulty, setDifficulty] = useState('medium');
  const [playerColor, setPlayerColor] = useState('w');

  const [fen, setFen] = useState(() => new Chess().fen());
  const [selectedSq, setSelectedSq] = useState(null);
  const [lastMove, setLastMove] = useState(null);
  const [history, setHistory] = useState([]);
  const [botThinking, setBotThinking] = useState(false);
  const [result, setResult] = useState(null);

  const chess = useMemo(() => new Chess(fen), [fen]);
  const turn = chess.turn();
  const isBotTurn = mode === 'bot' && turn !== playerColor;

  const legalTargets = useMemo(() => {
    if (!selectedSq || phase !== 'PLAYING' || isBotTurn) return [];
    return chess.moves({ square: selectedSq, verbose: true }).map((m) => m.to);
  }, [chess, selectedSq, phase, isBotTurn]);

  const startGame = () => {
    if (onConsumeTicket && !onConsumeTicket()) return;
    const fresh = new Chess();
    setFen(fresh.fen());
    setSelectedSq(null);
    setLastMove(null);
    setHistory([]);
    setBotThinking(false);
    setResult(null);
    setPhase('PLAYING');
  };

  const finishIfOver = useCallback(
    (nextChess) => {
      const status = getChessStatus(nextChess);
      if (!status.isOver) return false;
      setResult(status);
      setPhase('OVER');
      if (mode === 'bot' && status.winner !== 'draw') {
        onMatchEnd?.(status.winner === playerColor);
      } else if (mode === 'pvp' && status.winner !== 'draw') {
        onMatchEnd?.(true);
      }
      return true;
    },
    [mode, playerColor, onMatchEnd]
  );

  const executeMove = useCallback(
    (from, to) => {
      const next = new Chess(fen);
      const move = next.move({ from, to, promotion: 'q' });
      if (!move) return false;

      setFen(next.fen());
      setLastMove({ from: move.from, to: move.to });
      setHistory((prev) => [...prev, move.san]);
      setSelectedSq(null);
      finishIfOver(next);
      return true;
    },
    [fen, finishIfOver]
  );

  useEffect(() => {
    if (phase !== 'PLAYING' || !isBotTurn) return;
    setBotThinking(true);
    const timer = setTimeout(() => {
      const best = chooseBestChessMove(fen, difficulty);
      setBotThinking(false);
      if (best) {
        executeMove(best.from, best.to);
      }
    }, 320);

    return () => clearTimeout(timer);
  }, [phase, isBotTurn, fen, difficulty, executeMove]);

  const handleSquareClick = (sq) => {
    if (phase !== 'PLAYING' || isBotTurn || botThinking) return;

    if (selectedSq && legalTargets.includes(sq)) {
      executeMove(selectedSq, sq);
      return;
    }

    const piece = chess.get(sq);
    if (piece && piece.color === turn) {
      setSelectedSq(sq === selectedSq ? null : sq);
    } else {
      setSelectedSq(null);
    }
  };

  const handleUndo = () => {
    if (phase !== 'PLAYING' || botThinking || history.length === 0) return;
    const replay = new Chess();
    const stepsBack = mode === 'bot' && history.length >= 2 ? 2 : 1;
    const nextHistory = history.slice(0, history.length - stepsBack);
    nextHistory.forEach((san) => replay.move(san));
    setFen(replay.fen());
    setHistory(nextHistory);
    setSelectedSq(null);
    setLastMove(null);
  };

  const handleResign = () => {
    if (phase !== 'PLAYING') return;
    const winner = turn === 'w' ? 'b' : 'w';
    setResult({
      isOver: true,
      winner,
      reason: `${turn === 'w' ? 'WHITE' : 'BLACK'} RESIGNED — ${winner === 'w' ? 'WHITE' : 'BLACK'} WINS!`,
    });
    setPhase('OVER');
    if (mode === 'bot') {
      onMatchEnd?.(false);
    }
  };

  if (phase === 'SETUP') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '20px', width: '100%', maxWidth: '460px' }}>
        <h2 style={{ fontFamily: 'var(--font-pixel)', fontSize: '14px', color: '#10b981' }}>
          CHESS MATCH SETUP
        </h2>

        <div style={{ display: 'flex', gap: '10px' }}>
          <button
            className={`pixel-tab ${mode === 'bot' ? 'active' : ''}`}
            onClick={() => setMode('bot')}
          >
            🤖 VS BOT
          </button>
          <button
            className={`pixel-tab ${mode === 'pvp' ? 'active' : ''}`}
            onClick={() => setMode('pvp')}
          >
            👥 2P PASS &amp; PLAY
          </button>
        </div>

        {mode === 'bot' && (
          <>
            <div style={{ display: 'flex', gap: '10px' }}>
              {Object.entries(DIFFICULTY_LEVELS).map(([key, cfg]) => (
                <button
                  key={key}
                  className={`pixel-tab ${difficulty === key ? 'active' : ''}`}
                  onClick={() => setDifficulty(key)}
                >
                  {cfg.label}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', gap: '10px' }}>
              <button
                className={`pixel-tab ${playerColor === 'w' ? 'active' : ''}`}
                onClick={() => setPlayerColor('w')}
              >
                ♔ PLAY WHITE
              </button>
              <button
                className={`pixel-tab ${playerColor === 'b' ? 'active' : ''}`}
                onClick={() => setPlayerColor('b')}
              >
                ♚ PLAY BLACK
              </button>
            </div>
          </>
        )}

        <button className="pixel-btn" style={{ '--card-color': '#10b981' }} onClick={startGame}>
          START CHESS MATCH
        </button>
      </div>
    );
  }

  const flipped = mode === 'bot' && playerColor === 'b';
  const rows = flipped ? [7, 6, 5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5, 6, 7];
  const cols = flipped ? [7, 6, 5, 4, 3, 2, 1, 0] : [0, 1, 2, 3, 4, 5, 6, 7];
  const board = chess.board();
  const inCheck = chess.inCheck();

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '14px', width: '100%' }}>
      <div style={{ fontFamily: 'var(--font-pixel)', fontSize: '11px', color: inCheck ? '#f43f5e' : '#10b981', textAlign: 'center' }}>
        {botThinking
          ? '🤖 BOT IS THINKING...'
          : inCheck
          ? `⚠️ CHECK! ${turn === 'w' ? 'WHITE' : 'BLACK'} TO MOVE`
          : `${turn === 'w' ? '♔ WHITE' : '♚ BLACK'}'S TURN`}
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(8, 48px)',
          gridTemplateRows: 'repeat(8, 48px)',
          border: '4px solid #10b981',
          boxShadow: '0 8px 0 rgba(0,0,0,0.55)',
          maxWidth: '100%',
          overflowX: 'auto',
        }}
      >
        {rows.map((r) =>
          cols.map((c) => {
            const sq = `${FILES[c]}${8 - r}`;
            const piece = board[r][c];
            const isLight = (r + c) % 2 === 0;
            const isSelected = selectedSq === sq;
            const isLegal = legalTargets.includes(sq);
            const isLast = lastMove && (lastMove.from === sq || lastMove.to === sq);
            const isKingInCheck =
              inCheck && piece && piece.type === 'k' && piece.color === turn;

            let bg = isLight ? '#cbd5e1' : '#334155';
            if (isLast) bg = isLight ? '#fde68a' : '#a16207';
            if (isSelected) bg = '#38bdf8';
            if (isKingInCheck) bg = '#ef4444';

            return (
              <button
                key={sq}
                onClick={() => handleSquareClick(sq)}
                aria-label={sq}
                style={{
                  width: '48px',
                  height: '48px',
                  background: bg,
                  border: 'none',
                  position: 'relative',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: phase === 'PLAYING' && !isBotTurn ? 'pointer' : 'default',
                  padding: 0,
                }}
              >
                {piece && (
                  <span
                    style={{
                      fontSize: '32px',
                      lineHeight: 1,
                      color: piece.color === 'w' ? '#ffffff' : '#0f172a',
                      textShadow:
                        piece.color === 'w'
                          ? '0 1px 3px rgba(0,0,0,0.85)'
                          : '0 1px 2px rgba(255,255,255,0.45)',
                    }}
                  >
                    {PIECE_UNICODE[`${piece.color}${piece.type}`]}
                  </span>
                )}

                {isLegal && !piece && (
                  <span
                    style={{
                      width: '12px',
                      height: '12px',
                      borderRadius: '50%',
                      background: 'rgba(16, 185, 129, 0.75)',
                      position: 'absolute',
                    }}
                  />
                )}

                {isLegal && piece && (
                  <span
                    style={{
                      position: 'absolute',
                      inset: '3px',
                      border: '3px solid #10b981',
                      borderRadius: '50%',
                      pointerEvents: 'none',
                    }}
                  />
                )}
              </button>
            );
          })
        )}
      </div>

      <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', justifyContent: 'center' }}>
        <button className="pixel-tab" onClick={handleUndo} disabled={history.length === 0 || botThinking}>
          ↩ UNDO
        </button>
        <button className="pixel-tab" onClick={handleResign} disabled={phase !== 'PLAYING'}>
          🏳️ RESIGN
        </button>
        <button className="pixel-tab" onClick={() => setPhase('SETUP')}>
          CHANGE MODE
        </button>
      </div>

      {history.length > 0 && (
        <div
          style={{
            maxWidth: '384px',
            width: '100%',
            background: '#0b1021',
            border: '2px solid #334155',
            padding: '8px 10px',
            fontSize: '14px',
            color: '#cbd5e1',
            maxHeight: '72px',
            overflowY: 'auto',
          }}
        >
          {history.map((m, i) => (
            <span key={i} style={{ marginRight: '8px' }}>
              {i % 2 === 0 ? `${Math.floor(i / 2) + 1}. ` : ''}
              {m}
            </span>
          ))}
        </div>
      )}

      {phase === 'OVER' && result && (
        <ResultModal
          type="single"
          won={mode === 'bot' ? result.winner === playerColor : result.winner !== 'draw'}
          title={result.winner === 'draw' ? 'DRAW GAME!' : 'CHECKMATE!'}
          subtitle={result.reason}
          accentColor="#10b981"
          onPlayAgain={startGame}
          secondaryLabel="CHANGE MODE"
          onSecondary={() => setPhase('SETUP')}
        />
      )}
    </div>
  );
}