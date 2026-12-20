import { useState } from 'react';
import { BrowserRouter, Routes, Route, Link, useNavigate } from 'react-router-dom';
import { useCoinWallet } from './useCoinWallet';
import SnakeGame from './games/snake/SnakeGame';
import Game2048 from './games/game2048/Game2048';
import MinesweeperGame from './games/minesweeper/MinesweeperGame';
import SudokuGame from './games/sudoku/SudokuGame';
import SolitaireGame from './games/solitaire/SolitaireGame';
import LudoGame from './games/ludo/LudoGame';
import DotsAndBoxesGame from './games/dots-and-boxes/DotsAndBoxesGame';
import ChessGame from './games/chess/ChessGame';

const GAMES = [
  {
    id: 'snake',
    title: 'SNAKE',
    mode: 'single',
    players: '1 PLAYER',
    cost: 50,
    desc: 'Eat apples, grow longer, and avoid walls.',
    icon: '🐍',
    color: '#facc15',
    instructions: [
      'Use Arrow Keys or W A S D (or the on-screen D-Pad) to steer the snake.',
      'Eat red apples to score +10 points and grow longer.',
      'Speed increases as your score climbs.',
      'Press Spacebar or PAUSE to pause anytime.',
      'Avoid hitting the walls or your own tail!',
    ],
  },
  {
    id: '2048',
    title: '2048',
    mode: 'single',
    players: '1 PLAYER',
    cost: 50,
    desc: 'Slide and merge numbered tiles to reach 2048.',
    icon: '🔢',
    color: '#f43f5e',
    instructions: [
      'Use Arrow Keys, W A S D, swipe, or the D-Pad to slide all tiles.',
      'When two tiles with the same number collide, they merge into one.',
      'Keep merging tiles to reach the 2048 tile.',
      'Game ends when the board is full and no moves remain.',
    ],
  },
  {
    id: 'minesweeper',
    title: 'MINESWEEPER',
    mode: 'single',
    players: '1 PLAYER',
    cost: 100,
    desc: 'Clear the grid using number clues. Dodge mines.',
    icon: '💣',
    color: '#22d3ee',
    instructions: [
      'Left-click a tile to reveal it. Your first click is always safe.',
      'Numbers show how many mines are in the 8 surrounding tiles.',
      'Right-click (or toggle FLAG MODE) to mark suspected mines.',
      'Reveal all safe tiles without detonating a mine to win.',
    ],
  },
  {
    id: 'sudoku',
    title: 'SUDOKU',
    mode: 'single',
    players: '1 PLAYER',
    cost: 100,
    desc: 'Fill the 9x9 grid with digits 1 through 9.',
    icon: '🧩',
    color: '#a855f7',
    instructions: [
      'Fill every empty cell with a number from 1 to 9.',
      'Each row, column, and 3x3 box must contain 1–9 with no repeats.',
      'Click a cell and type a number (or use the on-screen number pad).',
      'Use HINT if you get stuck on a cell.',
    ],
  },
  {
    id: 'solitaire',
    title: 'SOLITAIRE',
    mode: 'single',
    players: '1 PLAYER',
    cost: 100,
    desc: 'Classic Klondike card game. Stack all 4 suits.',
    icon: '🃏',
    color: '#22c55e',
    instructions: [
      'Build the 4 foundation piles up by suit from Ace to King.',
      'Stack tableau columns in descending order with alternating colors.',
      'Click a card to select it, then click a destination column or foundation.',
      'Click the stock pile to draw new cards when stuck.',
    ],
  },
  {
    id: 'ludo',
    title: 'LUDO',
    mode: 'multi',
    players: 'MULTIPLAYER • 2-4P',
    cost: 200,
    desc: 'Roll the dice and race your tokens home.',
    icon: '🎲',
    color: '#3b82f6',
    instructions: [
      'Choose 2–4 players, customize names, and toggle Human or Bot.',
      'Roll a 6 to move a token out of your home yard onto the board.',
      'Starred squares are SAFE — tokens cannot be cut there.',
      'Landing on an opponent on a non-safe tile cuts them back to their yard.',
      'Rolling a 6, cutting a token, or reaching home grants an extra turn.',
    ],
  },
  {
    id: 'dots-and-boxes',
    title: 'DOTS & BOXES',
    mode: 'multi',
    players: 'MULTIPLAYER • 2-4P',
    cost: 150,
    desc: 'Draw lines, complete boxes, claim the board.',
    icon: '✏️',
    color: '#ec4899',
    instructions: [
      'Choose 2–4 players, grid size, custom names, and Human or Bot.',
      'Take turns clicking between two adjacent dots to draw a line.',
      'Completing the 4th side of a box claims it and grants an extra turn.',
      'Player with the most boxes when the grid is full wins!',
    ],
  },
  {
    id: 'chess',
    title: 'CHESS',
    mode: 'multi',
    players: '1P VS BOT • 2P',
    cost: 150,
    desc: 'Classic strategy. Challenge the AI or pass & play.',
    icon: '♟️',
    color: '#10b981',
    instructions: [
      'Play against the AI bot (Easy, Medium, or Hard) or 2-Player Pass & Play.',
      'Click a piece to see its legal moves, then click a highlighted square.',
      'Pawns automatically promote to a Queen on the final rank.',
      'Use UNDO to take back a move or RESIGN to concede.',
    ],
  },
];

function HomeHub({ coins, spendCoins }) {
  const [filter, setFilter] = useState('all');
  const navigate = useNavigate();

  const visibleGames =
    filter === 'all' ? GAMES : GAMES.filter((g) => g.mode === filter);

  const handlePlay = (game) => {
    if (coins < game.cost) return;
    const ok = spendCoins(game.cost);
    if (ok) {
      navigate(`/${game.id}`);
    }
  };

  return (
    <main className="arena-container">
      <header className="hero-banner">
        <div className="hero-kicker">★ ARCADE ★</div>
        <h1 className="hero-title">GAMING ARENA</h1>
        <div className="hero-subtitle">
          8 CLASSIC GAMES • WIN REFUNDS &amp; STREAK MULTIPLIERS
        </div>
      </header>

      <div className="filter-bar">
        <button
          className={`pixel-tab ${filter === 'all' ? 'active' : ''}`}
          onClick={() => setFilter('all')}
        >
          ALL GAMES (8)
        </button>
        <button
          className={`pixel-tab ${filter === 'single' ? 'active' : ''}`}
          onClick={() => setFilter('single')}
        >
          SINGLE PLAYER (5)
        </button>
        <button
          className={`pixel-tab ${filter === 'multi' ? 'active' : ''}`}
          onClick={() => setFilter('multi')}
        >
          MULTIPLAYER (3)
        </button>
      </div>

      <section className="games-grid">
        {visibleGames.map((game) => {
          const canAfford = coins >= game.cost;
          return (
            <div
              key={game.id}
              className="game-card"
              style={{ '--card-color': game.color }}
            >
              <div className="game-icon">{game.icon}</div>
              <h2 className="game-title">{game.title}</h2>
              <div className="game-meta">
                {game.players} • 🪙 {game.cost}
              </div>
              <p className="game-desc">{game.desc}</p>
              <button
                className="pixel-btn"
                disabled={!canAfford}
                onClick={() => handlePlay(game)}
                style={{
                  opacity: canAfford ? 1 : 0.45,
                  cursor: canAfford ? 'pointer' : 'not-allowed',
                }}
              >
                {canAfford
                  ? `INSERT ${game.cost} COINS / PLAY`
                  : `NEED ${game.cost} COINS`}
              </button>
            </div>
          );
        })}
      </section>
    </main>
  );
}

function GameShell({ game, recordWin, recordLoss }) {
  const [showHelp, setShowHelp] = useState(false);
  const [rewardBanner, setRewardBanner] = useState('');

  const handleMatchEnd = (won) => {
    if (won) {
      const { payout, multiplier, streak } = recordWin(game.cost);
      setRewardBanner(
        `🪙 +${payout} COINS REFUNDED (${multiplier.toFixed(2)}x • 🔥 ${streak} STREAK)`
      );
    } else {
      recordLoss();
      setRewardBanner('');
    }
  };

  const renderGame = () => {
    if (game.id === 'snake') return <SnakeGame onMatchEnd={handleMatchEnd} />;
    if (game.id === '2048') return <Game2048 onMatchEnd={handleMatchEnd} />;
    if (game.id === 'minesweeper') return <MinesweeperGame onMatchEnd={handleMatchEnd} />;
    if (game.id === 'sudoku') return <SudokuGame onMatchEnd={handleMatchEnd} />;
    if (game.id === 'solitaire') return <SolitaireGame onMatchEnd={handleMatchEnd} />;
    if (game.id === 'ludo') return <LudoGame onMatchEnd={handleMatchEnd} />;
    if (game.id === 'dots-and-boxes') return <DotsAndBoxesGame onMatchEnd={handleMatchEnd} />;
    if (game.id === 'chess') return <ChessGame onMatchEnd={handleMatchEnd} />;
    return null;
  };

  return (
    <div className="game-page">
      <div className="game-page-header">
        <Link to="/" className="back-btn">
          ← BACK TO ARENA
        </Link>
        <h1 className="game-page-title" style={{ color: game.color }}>
          {game.icon} {game.title}
        </h1>
        <button
          className="pixel-tab"
          style={{ borderColor: '#22d3ee', color: '#22d3ee' }}
          onClick={() => setShowHelp(true)}
        >
          ? HOW TO PLAY
        </button>
      </div>

      {rewardBanner && (
        <div
          style={{
            margin: '0 auto 12px',
            padding: '8px 14px',
            background: '#14532d',
            border: '2px solid #22c55e',
            color: '#bbf7d0',
            fontFamily: 'var(--font-pixel)',
            fontSize: '10px',
            textAlign: 'center',
          }}
        >
          {rewardBanner}
        </div>
      )}

      <div className="game-stage">{renderGame()}</div>

      {showHelp && (
        <div
          onClick={() => setShowHelp(false)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(6, 10, 24, 0.85)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '20px',
            zIndex: 1000,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'relative',
              background: '#131b36',
              border: `4px solid ${game.color}`,
              boxShadow: '0 10px 0 rgba(0,0,0,0.65)',
              maxWidth: '480px',
              width: '100%',
              padding: '28px 24px 24px',
            }}
          >
            <button
              aria-label="Close instructions"
              onClick={() => setShowHelp(false)}
              style={{
                position: 'absolute',
                top: '12px',
                right: '12px',
                background: '#f43f5e',
                color: '#fff',
                border: '3px solid #000',
                fontFamily: 'var(--font-pixel)',
                fontSize: '12px',
                width: '34px',
                height: '34px',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              ✕
            </button>

            <h2
              style={{
                fontFamily: 'var(--font-pixel)',
                fontSize: '14px',
                color: game.color,
                marginBottom: '18px',
                paddingRight: '36px',
              }}
            >
              HOW TO PLAY {game.title}
            </h2>

            <ul
              style={{
                listStyle: 'square',
                paddingLeft: '20px',
                display: 'flex',
                flexDirection: 'column',
                gap: '10px',
                color: '#e2e8f0',
                fontSize: '21px',
                lineHeight: 1.35,
              }}
            >
              {game.instructions.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}

export default function App() {
  const { coins, maxCoins, streak, nextRefillText, spendCoins, recordWin, recordLoss } =
    useCoinWallet();

  return (
    <BrowserRouter>
      <nav className="arcade-topbar">
        <Link to="/" className="topbar-left">
          🪙 {coins} / {maxCoins} • {nextRefillText}
          {streak > 0 ? ` • 🔥 ${streak} STREAK` : ''}
        </Link>
        <span className="topbar-badge">OFFLINE MODE</span>
      </nav>

      <Routes>
        <Route
          path="/"
          element={<HomeHub coins={coins} spendCoins={spendCoins} />}
        />
        {GAMES.map((game) => (
          <Route
            key={game.id}
            path={`/${game.id}`}
            element={
              <GameShell
                game={game}
                recordWin={recordWin}
                recordLoss={recordLoss}
              />
            }
          />
        ))}
      </Routes>
    </BrowserRouter>
  );
}