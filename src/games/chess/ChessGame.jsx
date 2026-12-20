import { useState, useEffect, useCallback, useMemo } from 'react';
import { Chess } from 'chess.js';
import ResultModal from '../../components/ResultModal';
import {
  DIFFICULTY_LEVELS,
  chooseBestChessMove,
  getChessStatus,
} from './chessEngine';

const PIECE_UNICODE = {
  wp: '\u2659',
  wn: '\u2658',
  wb: '\u2657',
  wr: '\u2656',
  wq: '\u2655',
  wk: '\u2654',
  bp: '\u265F',
  bn: '\u265E',
  bb: '\u265D',
  br: '\u265C',
  bq: '\u265B',
  bk: '\u265A',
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
    const matchMode = mode === 'pvp' ? 'local_pvp' : `bot_${difficulty}`;
    if (onConsumeTicket && !onConsumeTicket(matchMode)) return;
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
      reason: `${turn === 'w' ? 'WHITE' : 'BLACK'} RESIGNED \u2014 ${winner === 'w' ? 'WHITE' : 'BLACK'} WINS!`,
    });
    setPhase('OVER');
    if (mode === 'bot') {
      onMatchEnd?.(false);
    }
  };

  if (phase === 'SETUP') {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '18px', width: '100%', maxWidth: '460px' }}>
        <h2 style={{ fontFamily: 'var(--font-pixel)', fontSize: 'clamp(12px, 3vw, 14px)', color: '#10b981', textAlign: 'center' }}>
          CHESS MATCH SETUP
        </h2>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
          <button
            type="button"
            className={`pixel-tab ${mode === 'bot' ? 'active' : ''}`}
            style={{ touchAction: 'manipulation' }}
            onClick={() => setMode('bot')}
          >
            {'\u{1F916}'} VS BOT
          </button>
          <button
            type="button"
            className={`pixel-tab ${mode === 'pvp' ? 'active' : ''}`}
            style={{ touchAction: 'manipulation' }}
            onClick={() => setMode('pvp')}
          >
            {'\u{1F465}'} 2P PASS &amp; PLAY
          </button>
        </div>

        {mode === 'bot' && (
          <>
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
              {Object.entries(DIFFICULTY_LEVELS).map(([key, cfg]) => (
                <button
                  key={key}
                  type="button"
                  className={`pixel-tab ${difficulty === key ? 'active' : ''}`}
                  style={{ touchAction: 'manipulation' }}
                  onClick={() => setDifficulty(key)}
                >
                  {cfg.label}
                </button>
              ))}
            </div>

            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
              <button
                type="button"
                className={`pixel-tab ${playerColor === 'w' ? 'active' : ''}`}
                style={{ touchAction: 'manipulation' }}
                onClick={() => setPlayerColor('w')}
              >
                {'\u2654'} PLAY WHITE
              </button>
              <button
                type="button"
                className={`pixel-tab ${playerColor === 'b' ? 'active' : ''}`}
                style={{ touchAction: 'manipulation' }}
                onClick={() => setPlayerColor('b')}
              >
                {'\u265A'} PLAY BLACK
              </button>
            </div>
          </>
        )}

        <button
          type="button"
          className="pixel-btn"
          style={{ '--card-color': '#10b981', touchAction: 'manipulation' }}
          onClick={startGame}
        >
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

  const modalType =
    !result || result.winner === 'draw'
      ? 'draw'
      : mode === 'bot'
        ? result.winner === playerColor
          ? 'win'
          : 'lose'
        : 'win';

  const modalTitle =
    !result || result.winner === 'draw'
      ? 'DRAW GAME!'
      : result.reason.includes('RESIGNED')
        ? 'GAME OVER'
        : mode === 'bot'
          ? result.winner === playerColor
            ? 'CHECKMATE! YOU WIN!'
            : 'CHECKMATE! YOU LOSE'
          : 'CHECKMATE!';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '14px', width: '100%' }}>
      <div style={{ fontFamily: 'var(--font-pixel)', fontSize: 'clamp(9px, 2.5vw, 11px)', color: inCheck ? '#f43f5e' : '#10b981', textAlign: 'center', lineHeight: 1.4 }}>
        {botThinking
          ? '\u{1F916} BOT IS THINKING...'
          : inCheck
            ? `\u26A0\uFE0F CHECK! ${turn === 'w' ? 'WHITE' : 'BLACK'} TO MOVE`
            : `${turn === 'w' ? '\u2654 WHITE' : '\u265A BLACK'}'S TURN`}
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(8, minmax(0, 1fr))',
          gridTemplateRows: 'repeat(8, minmax(0, 1fr))',
          width: '100%',
          maxWidth: '460px',
          aspectRatio: '1 / 1',
          border: '4px solid #10b981',
          boxShadow: '0 8px 0 rgba(0,0,0,0.55)',
          touchAction: 'manipulation',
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
                type="button"
                onClick={() => handleSquareClick(sq)}
                aria-label={sq}
                style={{
                  width: '100%',
                  height: '100%',
                  minWidth: 0,
                  minHeight: 0,
                  background: bg,
                  border: 'none',
                  position: 'relative',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: phase === 'PLAYING' && !isBotTurn ? 'pointer' : 'default',
                  padding: 0,
                  userSelect: 'none',
                  WebkitUserSelect: 'none',
                  touchAction: 'manipulation',
                  WebkitTapHighlightColor: 'transparent',
                }}
              >
                {piece && (
                  <span
                    style={{
                      fontSize: 'clamp(22px, 8.2vw, 38px)',
                      lineHeight: 1,
                      pointerEvents: 'none',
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
                      width: '26%',
                      height: '26%',
                      borderRadius: '50%',
                      background: 'rgba(16, 185, 129, 0.75)',
                      position: 'absolute',
                      pointerEvents: 'none',
                    }}
                  />
                )}

                {isLegal && piece && (
                  <span
                    style={{
                      position: 'absolute',
                      inset: '6%',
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

      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center' }}>
        <button
          type="button"
          className="pixel-tab"
          style={{ touchAction: 'manipulation' }}
          onClick={handleUndo}
          disabled={history.length === 0 || botThinking}
        >
          {'\u21A9'} UNDO
        </button>
        <button
          type="button"
          className="pixel-tab"
          style={{ touchAction: 'manipulation' }}
          onClick={handleResign}
          disabled={phase !== 'PLAYING'}
        >
          {'\u{1F3F3}\uFE0F'} RESIGN
        </button>
        <button
          type="button"
          className="pixel-tab"
          style={{ touchAction: 'manipulation' }}
          onClick={() => setPhase('SETUP')}
        >
          CHANGE MODE
        </button>
      </div>

      {history.length > 0 && (
        <div
          style={{
            maxWidth: '460px',
            width: '100%',
            background: '#0b1021',
            border: '2px solid #334155',
            padding: '8px 10px',
            fontSize: 'clamp(14px, 3vw, 16px)',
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
          type={modalType}
          title={modalTitle}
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
