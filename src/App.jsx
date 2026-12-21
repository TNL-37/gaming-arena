import { useState, useRef, useCallback, useEffect } from 'react';
import { BrowserRouter, Routes, Route, Link, useNavigate } from 'react-router-dom';
import { useCoinWallet } from './useCoinWallet';
import { useAuth } from './useAuth';
import { supabase, isSupabaseConfigured } from './supabaseClient';
import {
  MAX_COINS,
  HARD_MAX_COINS,
  REFILL_AMOUNT,
  REFILL_INTERVAL_MS,
  getStreakMultiplier,
  formatNextRefillText,
} from './walletEngine';
import AdminDashboard from './components/AdminDashboard';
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
    icon: '\u{1F40D}',
    color: '#facc15',
    instructions: [
      'Use Arrow Keys or W A S D (or swipe / on-screen D-Pad) to steer the snake.',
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
    icon: '\u{1F522}',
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
    icon: '\u{1F4A3}',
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
    icon: '\u{1F9E9}',
    color: '#a855f7',
    instructions: [
      'Fill every empty cell with a number from 1 to 9.',
      'Each row, column, and 3x3 box must contain 1\u20139 with no repeats.',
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
    icon: '\u{1F0CF}',
    color: '#22c55e',
    instructions: [
      'Build the 4 foundation piles up by suit from Ace to King.',
      'Stack tableau columns in descending order with alternating colors.',
      'Tap a card to select it, then tap a destination column or foundation.',
      'Tap the stock pile to draw new cards when stuck.',
    ],
  },
  {
    id: 'ludo',
    title: 'LUDO',
    mode: 'multi',
    players: 'MULTIPLAYER \u2022 2-4P',
    cost: 200,
    desc: 'Roll the dice and race your tokens home.',
    icon: '\u{1F3B2}',
    color: '#3b82f6',
    instructions: [
      'Choose 2\u20134 players, customize names, and toggle Human or Bot.',
      'Roll a 6 to move a token out of your home yard onto the board.',
      'Starred squares are SAFE \u2014 tokens cannot be cut there.',
      'Landing on an opponent on a non-safe tile cuts them back to their yard.',
      'Rolling a 6, cutting a token, or reaching home grants an extra turn.',
    ],
  },
  {
    id: 'dots-and-boxes',
    title: 'DOTS & BOXES',
    mode: 'multi',
    players: 'MULTIPLAYER \u2022 2-4P',
    cost: 150,
    desc: 'Draw lines, complete boxes, claim the board.',
    icon: '\u270F\uFE0F',
    color: '#ec4899',
    instructions: [
      'Choose 2\u20134 players, grid size, custom names, and Human or Bot.',
      'Take turns tapping between two adjacent dots to draw a line.',
      'Completing the 4th side of a box claims it and grants an extra turn.',
      'Player with the most boxes when the grid is full wins!',
    ],
  },
  {
    id: 'chess',
    title: 'CHESS',
    mode: 'multi',
    players: '1P VS BOT \u2022 2P',
    cost: 200,
    desc: 'Classic strategy. Challenge the AI or pass & play.',
    icon: '\u265F\uFE0F',
    color: '#10b981',
    instructions: [
      'Play against the AI bot (Easy, Medium, or Hard) or 2-Player Pass & Play.',
      'Tap a piece to see its legal moves, then tap a highlighted square.',
      'Pawns automatically promote to a Queen on the final rank.',
      'Use UNDO to take back a move or RESIGN to concede.',
    ],
  },
];

const TROPHY_ROWS = [
  { game: 'Snake', fee: 50, mode: 'Score <100 / 100\u2013249 / 250+', trophies: '5 / 10 / 15' },
  { game: '2048', fee: 50, mode: 'Reach 2048 (35,000+ pts)', trophies: '10 (15)' },
  { game: 'Minesweeper', fee: 100, mode: 'Easy / Medium / Hard', trophies: '8 / 14 / 22' },
  { game: 'Sudoku', fee: 100, mode: 'Easy / Med / Daily / Hard', trophies: '10 / 16 / 20 / 24' },
  { game: 'Solitaire', fee: 100, mode: 'Standard Win', trophies: '12' },
  { game: 'Dots & Boxes', fee: 150, mode: 'Bot 2P / 3P / 4P | Online', trophies: '15 / 18 / 22 | 28' },
  { game: 'Chess', fee: 200, mode: 'Bot E / M / H | Online', trophies: '20 / 28 / 40 | 45' },
  { game: 'Ludo', fee: 200, mode: 'Bot 2P / 3P / 4P | Online', trophies: '20 / 26 / 34 | 38 / 42 / 48' },
];

const UNIQUE_COSTS = Array.from(new Set(GAMES.map((g) => g.cost))).sort((a, b) => a - b);
const STREAK_ROWS = [1, 2, 3, 4, 5];

function extractUsername(row) {
  if (!row || !row.profiles) return 'player';
  if (Array.isArray(row.profiles)) return row.profiles[0]?.username || 'player';
  return row.profiles.username || 'player';
}

function ChangeUsernameModal({ currentUsername, coins, onClose, onRenamed }) {
  const COST = 500;
  const [newName, setNewName] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const safeCoins = Math.max(0, Math.floor(Number(coins) || 0));
  const canAfford = safeCoins >= COST;
  const remaining = Math.max(0, COST - safeCoins);
  const afterCoins = Math.max(0, safeCoins - COST);

  const mapError = (code) => {
    switch (code) {
      case 'account_banned': return 'Your account has been suspended.';
      case 'invalid_length': return 'Username must be 3 to 16 characters.';
      case 'invalid_chars': return 'Use only letters, numbers, and underscores (_).';
      case 'username_blocked': return 'That username is not allowed.';
      case 'username_taken': return 'That username is already taken.';
      case 'same_username': return 'That is already your current username.';
      case 'insufficient_coins': return 'You need at least 500 coins to change your username.';
      case 'not_authenticated': return 'Please sign in again.';
      default: return 'Could not change username. Please try again.';
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!canAfford || submitting) return;
    const clean = newName.trim();
    if (clean.length < 3 || clean.length > 16) {
      setError('Username must be 3 to 16 characters.');
      return;
    }
    if (!/^[A-Za-z0-9_]+$/.test(clean)) {
      setError('Use only letters, numbers, and underscores (_).');
      return;
    }
    if (clean.toLowerCase() === String(currentUsername || '').toLowerCase()) {
      setError('That is already your current username.');
      return;
    }

    setError('');
    setSubmitting(true);
    try {
      const { data, error: rpcErr } = await supabase.rpc('change_username', {
        p_new_username: clean,
      });
      if (rpcErr) {
        setError(rpcErr.message || 'Could not change username.');
      } else if (!data?.ok) {
        setError(mapError(data?.error));
      } else {
        await onRenamed?.();
        onClose();
      }
    } catch {
      setError('Network error. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form
        className="modal-card"
        onClick={(e) => e.stopPropagation()}
        onSubmit={handleSubmit}
        style={{ maxWidth: '420px', width: '92%' }}
      >
        <h2 className="modal-title" style={{ paddingRight: 0 }}>
          CHANGE USERNAME
        </h2>
        <div
          style={{
            marginTop: '10px',
            marginBottom: '12px',
            padding: '10px 12px',
            border: '2px solid #facc15',
            background: 'rgba(250, 204, 21, 0.08)',
            fontSize: '0.78rem',
            lineHeight: 1.5,
          }}
        >
          <div style={{ color: '#facc15', fontWeight: 'bold' }}>COST: {COST} COINS</div>
          <div style={{ color: '#e2e8f0' }}>
            Current: @{currentUsername}
          </div>
          <div style={{ color: canAfford ? '#bbf7d0' : '#fda4af' }}>
            Balance: {safeCoins.toLocaleString()} {canAfford ? `-> ${afterCoins.toLocaleString()} coins` : `(need ${remaining.toLocaleString()} more)`}
          </div>
        </div>

        <input
          type="text"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder="new_username"
          maxLength={16}
          autoFocus
          style={{
            width: '100%',
            padding: '10px 12px',
            marginBottom: '10px',
            background: '#0f172a',
            border: '2px solid #334155',
            color: '#f8fafc',
            fontFamily: 'inherit',
            fontSize: '0.9rem',
          }}
        />

        {error && (
          <p style={{ color: '#fda4af', fontSize: '0.75rem', marginBottom: '10px' }}>
            {error}
          </p>
        )}

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="submit"
            disabled={!canAfford || submitting}
            className="pixel-tab"
            style={{
              flex: 1,
              minWidth: '190px',
              borderColor: canAfford ? '#22d3ee' : '#475569',
              color: canAfford ? '#22d3ee' : '#94a3b8',
              opacity: canAfford ? 1 : 0.7,
            }}
          >
            {submitting
              ? 'SAVING...'
              : canAfford
                ? `CHANGE USERNAME (${COST} COINS)`
                : `NEED ${COST} COINS (${remaining} MORE)`}
          </button>
          <button
            type="button"
            className="pixel-tab"
            onClick={onClose}
            disabled={submitting}
            style={{ borderColor: '#64748b', color: '#cbd5e1' }}
          >
            CANCEL
          </button>
        </div>
      </form>
    </div>
  );
}

function UsernameModal({ onCreateProfile, onSignOut }) {
  const [username, setUsername] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (submitting) return;
    setError('');
    setSubmitting(true);
    const result = await onCreateProfile(username);
    setSubmitting(false);
    if (!result.ok) {
      setError(result.error || 'Could not save username.');
    }
  };

  return (
    <div className="modal-backdrop">
      <form
        onSubmit={handleSubmit}
        className="modal-panel"
        style={{ '--modal-color': '#22d3ee', maxWidth: '460px' }}
      >
        <h2 className="modal-title" style={{ paddingRight: 0 }}>
          CHOOSE YOUR USERNAME
        </h2>
        <p
          style={{
            color: '#cbd5e1',
            fontSize: 'clamp(18px, 3.6vw, 20px)',
            lineHeight: 1.35,
            marginBottom: '18px',
          }}
        >
          Signed in with Google! Pick a unique gamer tag (3{'\u2013'}20 characters:
          letters, numbers, dots, dashes, or underscores). New accounts start with{' '}
          {MAX_COINS.toLocaleString()} coins.
        </p>

        <input
          type="text"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          placeholder="player_one"
          maxLength={20}
          autoFocus
          disabled={submitting}
          style={{
            width: '100%',
            padding: '12px 14px',
            background: '#0b1022',
            border: '3px solid #334155',
            color: '#f8fafc',
            fontFamily: 'var(--font-pixel)',
            fontSize: '12px',
            marginBottom: '12px',
          }}
        />

        {error && (
          <div
            style={{
              background: '#7f1d1d',
              border: '2px solid #f43f5e',
              color: '#fecdd3',
              fontFamily: 'var(--font-pixel)',
              fontSize: '9px',
              lineHeight: 1.5,
              padding: '10px',
              marginBottom: '14px',
            }}
          >
            {error}
          </div>
        )}

        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          <button
            type="submit"
            className="pixel-btn"
            disabled={submitting}
            style={{ flex: 1, minWidth: '170px', '--card-color': '#22d3ee' }}
          >
            {submitting ? 'SAVING...' : 'SAVE USERNAME'}
          </button>
          <button
            type="button"
            className="pixel-tab"
            disabled={submitting}
            onClick={onSignOut}
            style={{ borderColor: '#f43f5e', color: '#fecdd3' }}
          >
            SIGN OUT
          </button>
        </div>
      </form>
    </div>
  );
}

function HowCoinsModal({
  coins,
  maxCoins,
  streak,
  bestStreak,
  loginStreak = 0,
  bestLoginStreak = 0,
  nextRefillText,
  isCloudMode,
  onClose,
}) {
  const refillMinutes = Math.round(REFILL_INTERVAL_MS / 60000);
  const nextMultiplier = getStreakMultiplier(streak + 1);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-panel modal-panel-wide"
        style={{ '--modal-color': '#facc15' }}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="modal-close-btn"
          aria-label="Close coin guide"
          onClick={onClose}
        >
          {'\u2715'}
        </button>

        <h2 className="modal-title">
          {'\u{1FA99}'} HOW COINS &amp; TROPHIES WORK
        </h2>

        <div className="stats-grid">
          <div className="stat-box">
            <div className="stat-label">YOUR COINS</div>
            <div className="stat-value">
              {coins.toLocaleString()}
              <div style={{ fontSize: '8px', color: '#94a3b8', marginTop: '4px' }}>
                cap {maxCoins.toLocaleString()}
              </div>
            </div>
          </div>
          <div className="stat-box">
            <div className="stat-label">NEXT REFILL</div>
            <div className="stat-value" style={{ color: '#22d3ee' }}>
              {nextRefillText}
            </div>
          </div>
          <div className="stat-box">
            <div className="stat-label">WIN STREAK</div>
            <div className="stat-value" style={{ color: '#22c55e' }}>
              {streak} (BEST {bestStreak})
            </div>
          </div>
          <div className="stat-box">
            <div className="stat-label">LOGIN STREAK</div>
            <div className="stat-value" style={{ color: '#facc15' }}>
              {loginStreak}D (BEST {bestLoginStreak}D)
            </div>
          </div>
          <div className="stat-box">
            <div className="stat-label">NEXT WIN PAYS</div>
            <div className="stat-value" style={{ color: '#f43f5e' }}>
              {nextMultiplier.toFixed(2)}x
            </div>
          </div>
        </div>

        <h3 className="modal-section-title">WAYS TO EARN COINS</h3>
        <ul className="modal-list">
          <li>
            <strong>Free Auto-Refill:</strong> Anytime you fall below{' '}
            {MAX_COINS.toLocaleString()} coins, coins regenerate at a fixed rate of +
            {REFILL_AMOUNT} every {refillMinutes} minutes until you reach{' '}
            {MAX_COINS.toLocaleString()}.
          </li>
          <li>
            <strong>Win Refunds:</strong> Winning your first match returns 100% of
            your entry fee (1.00x).
          </li>
          <li>
            <strong>Streak Multipliers:</strong> Each win in a row boosts your
            coin payout by +0.25x, up to 2.00x (double your entry fee) at a
            5-win streak or higher. Streaks multiply coins only, not trophies.
          </li>
          <li>
            <strong>Max Balance Limit:</strong> The maximum balance you can hold is{' '}
            {HARD_MAX_COINS.toLocaleString()} coins. Auto-refill stops at{' '}
            {MAX_COINS.toLocaleString()}, while win payouts and bonuses can stack your
            balance up to {HARD_MAX_COINS.toLocaleString()}.
          </li>
        </ul>

        <h3 className="modal-section-title">WIN STREAK PAYOUT TABLE</h3>
        <div className="table-scroll">
          <table className="coin-table">
            <thead>
              <tr>
                <th>STREAK</th>
                <th>MULTIPLIER</th>
                {UNIQUE_COSTS.map((cost) => (
                  <th key={cost}>
                    {'\u{1FA99}'} {cost}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {STREAK_ROWS.map((s) => {
                const mult = getStreakMultiplier(s);
                const isNext = s === Math.min(5, streak + 1);
                return (
                  <tr key={s} className={isNext ? 'active-streak' : ''}>
                    <td>{s === 5 ? '5+' : s}</td>
                    <td>{mult.toFixed(2)}x</td>
                    {UNIQUE_COSTS.map((cost) => (
                      <td key={cost}>+{Math.round(cost * mult)}</td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p style={{ color: '#94a3b8', fontSize: '17px', marginTop: '6px' }}>
          Highlighted row shows your multiplier on your next win.
        </p>

        <h3 className="modal-section-title">TROPHY REWARDS BY GAME &amp; DIFFICULTY</h3>
        <div className="table-scroll">
          <table className="coin-table">
            <thead>
              <tr>
                <th>GAME</th>
                <th>FEE</th>
                <th>MODE / DIFFICULTY</th>
                <th>{'\u{1F3C6}'} TROPHIES</th>
              </tr>
            </thead>
            <tbody>
              {TROPHY_ROWS.map((row) => (
                <tr key={row.game}>
                  <td>{row.game}</td>
                  <td>{row.fee}</td>
                  <td>{row.mode}</td>
                  <td>{row.trophies}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p style={{ color: '#94a3b8', fontSize: '17px', marginTop: '6px' }}>
          Longer games like Chess and Ludo award the most trophies. Losses and draws give 0 (trophies never go down).
        </p>

        <h3 className="modal-section-title">GAME ENTRY FEES</h3>
        <div className="fee-grid">
          {GAMES.map((game) => (
            <div key={game.id} className="fee-pill">
              <span>
                {game.icon} {game.title}
              </span>
              <span style={{ color: game.color }}>
                {'\u{1FA99}'} {game.cost}
              </span>
            </div>
          ))}
        </div>

        <h3 className="modal-section-title">GOOD TO KNOW</h3>
        <ul className="modal-list">
          <li>
            Entry fees are charged when a match actually begins (after you pick
            your difficulty or player setup). Replaying charges the fee again.
          </li>
          <li>
            Local Pass &amp; Play (2+ humans on one screen) awards 0 trophies and
            does not affect your win streak; finishing refunds your entry fee at 1.00x.
          </li>
          <li>
            Losing a match against a bot or solo resets your win streak back to 0
            (no coin refund).
          </li>
          <li>
            {isCloudMode
              ? 'Your coins, streaks, trophies, and refill timer are verified on the server and synced across all your devices.'
              : 'Sign in with Google to save and verify your coins, streaks, and trophies in the cloud across devices.'}
          </li>
        </ul>
      </div>
    </div>
  );
}

function LeaderboardModal({ currentUserId, onClose }) {
  const [tab, setTab] = useState('overall');
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(Boolean(isSupabaseConfigured));
  const [error, setError] = useState('');
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  useEffect(() => {
    if (!isSupabaseConfigured || !supabase) {
      setLoading(false);
      setRows([]);
      return undefined;
    }

    let cancelled = false;

    async function load() {
      setLoading(true);
      setError('');
      try {
        if (tab === 'overall') {
          const { data, error: qErr } = await supabase
            .from('leaderboard_scores')
            .select('user_id, wins, trophies, profiles(username)')
            .order('trophies', { ascending: false })
            .limit(500);

          if (cancelled) return;
          if (qErr) {
            setError('Could not load leaderboard. Please retry.');
            return;
          }

          const totals = new Map();
          (data || []).forEach((row) => {
            const existing = totals.get(row.user_id) || {
              user_id: row.user_id,
              username: extractUsername(row),
              trophies: 0,
              wins: 0,
            };
            existing.trophies += Number(row.trophies) || 0;
            existing.wins += Number(row.wins) || 0;
            totals.set(row.user_id, existing);
          });

          const ranked = Array.from(totals.values())
            .filter((r) => r.trophies > 0 || r.wins > 0)
            .sort((a, b) => b.trophies - a.trophies || b.wins - a.wins)
            .slice(0, 25);

          setRows(ranked);
        } else {
          const { data, error: qErr } = await supabase
            .from('leaderboard_scores')
            .select('user_id, wins, trophies, profiles(username)')
            .eq('game_id', tab)
            .order('trophies', { ascending: false })
            .order('wins', { ascending: false })
            .limit(25);

          if (cancelled) return;
          if (qErr) {
            setError('Could not load leaderboard. Please retry.');
            return;
          }

          const ranked = (data || [])
            .map((row) => ({
              user_id: row.user_id,
              username: extractUsername(row),
              trophies: Number(row.trophies) || 0,
              wins: Number(row.wins) || 0,
            }))
            .filter((r) => r.trophies > 0 || r.wins > 0);

          setRows(ranked);
        }
      } catch {
        if (!cancelled) setError('Network error loading leaderboard.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [tab, refreshTick]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-panel modal-panel-wide"
        style={{ '--modal-color': '#22c55e' }}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="modal-close-btn"
          aria-label="Close leaderboard"
          onClick={onClose}
        >
          {'\u2715'}
        </button>

        <h2 className="modal-title">{'\u{1F3C6}'} GLOBAL LEADERBOARD</h2>

        <div
          style={{
            display: 'flex',
            gap: '6px',
            flexWrap: 'wrap',
            marginBottom: '14px',
          }}
        >
          <button
            type="button"
            className={`pixel-tab pixel-tab-sm ${tab === 'overall' ? 'active' : ''}`}
            onClick={() => setTab('overall')}
          >
            OVERALL
          </button>
          {GAMES.map((g) => (
            <button
              key={g.id}
              type="button"
              className={`pixel-tab pixel-tab-sm ${tab === g.id ? 'active' : ''}`}
              onClick={() => setTab(g.id)}
            >
              {g.icon} {g.title}
            </button>
          ))}
        </div>

        {!isSupabaseConfigured ? (
          <p style={{ color: '#cbd5e1', fontSize: '20px', textAlign: 'center', padding: '18px 0' }}>
            Online leaderboards are unavailable in offline mode.
          </p>
        ) : loading ? (
          <p style={{ color: '#94a3b8', fontFamily: 'var(--font-pixel)', fontSize: '10px', textAlign: 'center', padding: '24px 0' }}>
            LOADING RANKINGS...
          </p>
        ) : error ? (
          <div style={{ textAlign: 'center', padding: '18px 0' }}>
            <p style={{ color: '#fecdd3', fontSize: '20px', marginBottom: '12px' }}>{error}</p>
            <button
              type="button"
              className="pixel-tab pixel-tab-sm"
              onClick={() => setRefreshTick((t) => t + 1)}
              style={{ borderColor: '#facc15', color: '#facc15' }}
            >
              RETRY
            </button>
          </div>
        ) : rows.length === 0 ? (
          <p style={{ color: '#cbd5e1', fontSize: '20px', textAlign: 'center', padding: '20px 0' }}>
            No wins recorded yet. Play a match to claim #1!
          </p>
        ) : (
          <div className="table-scroll">
            <table className="coin-table">
              <thead>
                <tr>
                  <th>RANK</th>
                  <th>PLAYER</th>
                  <th>{'\u{1F3C6}'} TROPHIES</th>
                  <th>WINS</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, idx) => (
                  <tr
                    key={r.user_id}
                    className={r.user_id === currentUserId ? 'active-streak' : ''}
                  >
                    <td>#{idx + 1}</td>
                    <td>@{r.username}</td>
                    <td>{r.trophies.toLocaleString()}</td>
                    <td>{r.wins.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

function HomeHub({
  coins,
  lockState,
  bannedInfo,
  activeRooms,
  onRefreshActiveRooms,
  onSignIn,
  onSignOut,
  onRetryProfile,
  onOpenCoinsGuide,
  onOpenLeaderboard,
}) {
  const [filter, setFilter] = useState('all');
  const navigate = useNavigate();

  useEffect(() => {
    onRefreshActiveRooms?.();
  }, [onRefreshActiveRooms]);

  const visibleGames =
    filter === 'all' ? GAMES : GAMES.filter((g) => g.mode === filter);

  const activeRoomGames =
    lockState === 'ready' ? GAMES.filter((g) => Boolean(activeRooms?.[g.id])) : [];

  const handlePlay = (game) => {
    if (lockState === 'signed_out') {
      onSignIn();
      return;
    }
    if (lockState === 'profile_error') {
      onRetryProfile();
      return;
    }
    if (lockState !== 'ready') return;
    if (!activeRooms?.[game.id] && coins < game.cost) return;

    navigate(`/${game.id}`);
  };

  return (
    <main className="arena-container">
      <header className="hero-banner">
        <div className="hero-kicker">{'\u2605'} ARCADE {'\u2605'}</div>
        <h1 className="hero-title">GAMING ARENA</h1>
        <div className="hero-subtitle">
          8 CLASSIC GAMES {'\u2022'} WIN REFUNDS, STREAKS &amp; TROPHIES
        </div>
        {lockState === 'signed_out' && (
          <div style={{ marginTop: '16px' }}>
            <button
              type="button"
              className="pixel-tab"
              onClick={onSignIn}
              style={{ borderColor: '#facc15', color: '#facc15' }}
            >
              {'\u{1F512}'} SIGN IN WITH GOOGLE TO PLAY
            </button>
          </div>
        )}
        {lockState === 'banned' && (
          <div
            style={{
              marginTop: '16px',
              background: '#7f1d1d',
              border: '3px solid #f43f5e',
              padding: '12px 16px',
              maxWidth: '520px',
              marginLeft: 'auto',
              marginRight: 'auto',
            }}
          >
            <div style={{ fontFamily: 'var(--font-pixel)', fontSize: '10px', color: '#fecdd3', marginBottom: '6px' }}>
              ACCOUNT SUSPENDED
            </div>
            {bannedInfo?.reason && (
              <div style={{ color: '#ffe4e6', fontSize: '18px', marginBottom: '8px' }}>
                Reason: {bannedInfo.reason}
              </div>
            )}
            <button
              type="button"
              className="pixel-tab pixel-tab-sm"
              onClick={onSignOut}
              style={{ borderColor: '#fecdd3', color: '#fecdd3' }}
            >
              SIGN OUT
            </button>
          </div>
        )}
      </header>

      {activeRoomGames.length > 0 && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
            width: '100%',
            maxWidth: '640px',
            margin: '0 auto 18px',
          }}
        >
          {activeRoomGames.map((g) => {
            const room = activeRooms[g.id];
            const isLive = room.status === 'playing';
            return (
              <div
                key={room.code}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  flexWrap: 'wrap',
                  gap: '10px',
                  background: '#0b1021',
                  border: '3px solid #22d3ee',
                  padding: '12px 16px',
                }}
              >
                <div
                  style={{
                    fontFamily: 'var(--font-pixel)',
                    fontSize: '9px',
                    lineHeight: 1.5,
                    color: '#22d3ee',
                  }}
                >
                  {g.icon} {isLive ? `LIVE ${g.title} MATCH` : `WAITING ${g.title} ROOM`} ({room.code})
                </div>
                <button
                  type="button"
                  className="pixel-tab pixel-tab-sm"
                  style={{ borderColor: '#facc15', color: '#facc15' }}
                  onClick={() => navigate(`/${g.id}`)}
                >
                  {isLive ? 'REJOIN MATCH' : 'OPEN ROOM'}
                </button>
              </div>
            );
          })}
        </div>
      )}

      <div className="filter-bar">
        <button
          type="button"
          className={`pixel-tab ${filter === 'all' ? 'active' : ''}`}
          onClick={() => setFilter('all')}
        >
          ALL GAMES (8)
        </button>
        <button
          type="button"
          className={`pixel-tab ${filter === 'single' ? 'active' : ''}`}
          onClick={() => setFilter('single')}
        >
          SINGLE PLAYER (5)
        </button>
        <button
          type="button"
          className={`pixel-tab ${filter === 'multi' ? 'active' : ''}`}
          onClick={() => setFilter('multi')}
        >
          MULTIPLAYER (3)
        </button>
        <button
          type="button"
          className="pixel-tab"
          onClick={onOpenLeaderboard}
          style={{ borderColor: '#22c55e', color: '#22c55e' }}
        >
          {'\u{1F3C6}'} LEADERBOARD
        </button>
        <button
          type="button"
          className="pixel-tab"
          onClick={onOpenCoinsGuide}
          style={{ borderColor: '#facc15', color: '#facc15' }}
        >
          {'\u{1FA99}'} HOW COINS WORK
        </button>
      </div>

      <section className="games-grid">
        {visibleGames.map((game) => {
          const activeRoom = lockState === 'ready' ? activeRooms?.[game.id] : null;
          const canAfford = coins >= game.cost;
          let btnLabel = activeRoom
            ? activeRoom.status === 'playing'
              ? 'REJOIN MATCH'
              : 'OPEN ROOM'
            : canAfford
              ? `PLAY \u2022 \u{1FA99} ${game.cost}`
              : `NEED ${game.cost} COINS`;
          let btnDisabled = !activeRoom && !canAfford;

          if (lockState === 'signed_out') {
            btnLabel = '\u{1F512} SIGN IN TO PLAY';
            btnDisabled = false;
          } else if (lockState === 'loading') {
            btnLabel = 'CHECKING ACCOUNT...';
            btnDisabled = true;
          } else if (lockState === 'profile_error') {
            btnLabel = 'RETRY ACCOUNT LOAD';
            btnDisabled = false;
          } else if (lockState === 'banned') {
            btnLabel = 'ACCOUNT SUSPENDED';
            btnDisabled = true;
          } else if (lockState === 'needs_username') {
            btnLabel = 'PICK USERNAME FIRST';
            btnDisabled = true;
          }

          return (
            <div
              key={game.id}
              className="game-card"
              style={{ '--card-color': game.color }}
            >
              <div className="game-icon">{game.icon}</div>
              <h2 className="game-title">{game.title}</h2>
              <div className="game-meta">
                {game.players} {'\u2022'} {'\u{1FA99}'} {game.cost}
              </div>
              <p className="game-desc">{game.desc}</p>
              <button
                type="button"
                className="pixel-btn"
                disabled={btnDisabled}
                onClick={() => handlePlay(game)}
              >
                {btnLabel}
              </button>
            </div>
          );
        })}
      </section>
    </main>
  );
}

function GameShell({
  game,
  coins,
  isCloudMode,
  currentUserId,
  activeRoom,
  activeRoomsLoaded,
  onActiveRoomChange,
  onSyncWallet,
  onStartCloudGame,
  onFinishCloudGame,
  onSpendLocalCoins,
  onRecordLocalWin,
  onRecordLocalLoss,
  lockState,
  bannedInfo,
  onSignIn,
  onRetryProfile,
  onSignOut,
}) {
  const [showHelp, setShowHelp] = useState(false);
  const [rewardBanner, setRewardBanner] = useState('');
  const [entryError, setEntryError] = useState('');
  const [ticketErrorMsg, setTicketErrorMsg] = useState('');
  const [entered, setEntered] = useState(false);
  const [gameKey, setGameKey] = useState(0);

  const mountedRef = useRef(true);
  const pendingTicketRef = useRef(null);
  const hasSettledMatchRef = useRef(false);

  const handleRoomChange = useCallback(
    (room) => onActiveRoomChange?.(game.id, room),
    [onActiveRoomChange, game.id]
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!entered && lockState === 'ready' && (coins >= game.cost || Boolean(activeRoom))) {
      setEntered(true);
    }
  }, [entered, lockState, coins, game.cost, activeRoom]);

  useEffect(() => {
    if (!entryError) return;
    const id = setTimeout(() => setEntryError(''), 4000);
    return () => clearTimeout(id);
  }, [entryError]);

  useEffect(() => {
    if (!showHelp) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setShowHelp(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showHelp]);

  const handleConsumeTicket = useCallback(
    (rawMode = 'default') => {
      if (lockState !== 'ready') return false;
      const matchMode = String(rawMode || 'default').toLowerCase().trim() || 'default';

      if (isCloudMode) {
        if (coins < game.cost) {
          setEntryError(
            `NEED ${game.cost} COINS TO PLAY \u2014 WAIT FOR REFILL OR GO BACK TO ARENA`
          );
          return false;
        }

        hasSettledMatchRef.current = false;
        setRewardBanner('');
        setEntryError('');
        setTicketErrorMsg('');

        const ticketPromise = onStartCloudGame(game.id, matchMode);
        pendingTicketRef.current = ticketPromise;

        ticketPromise.then((res) => {
          if (!mountedRef.current) return;
          if (!res.ok) {
            pendingTicketRef.current = null;
            setTicketErrorMsg(res.message || 'Could not start match.');
          }
        });

        return true;
      }

      const ok = onSpendLocalCoins(game.cost);
      if (!ok) {
        setEntryError(
          `NEED ${game.cost} COINS TO PLAY \u2014 WAIT FOR REFILL OR GO BACK TO ARENA`
        );
        return false;
      }

      hasSettledMatchRef.current = false;
      setRewardBanner('');
      setEntryError('');
      return true;
    },
    [lockState, isCloudMode, coins, game.cost, game.id, onStartCloudGame, onSpendLocalCoins]
  );

  const handleMatchEnd = useCallback(
    async (won, score = null) => {
      if (lockState !== 'ready') return;
      if (hasSettledMatchRef.current) return;
      hasSettledMatchRef.current = true;

      if (isCloudMode) {
        const ticketPromise = pendingTicketRef.current;
        if (!ticketPromise) {
          setEntryError('Match ticket missing. Start a new round.');
          return;
        }
        const ticketRes = await ticketPromise;
        if (!mountedRef.current) return;
        if (!ticketRes?.ok || !ticketRes.ticketId) {
          setEntryError(ticketRes?.message || 'Could not verify entry ticket.');
          return;
        }

        const result = await onFinishCloudGame(ticketRes.ticketId, won, score);
        if (!mountedRef.current) return;
        if (!result.ok) {
          setEntryError(result.message || 'Could not save match result.');
          return;
        }

        if (won && result.mode === 'local_pvp') {
          setRewardBanner(
            `\u{1FA99} +${result.payout} COINS (LOCAL REFUND \u2022 0 TROPHIES)`
          );
        } else if (won) {
          const trophyText = result.trophies > 0 ? ` \u2022 \u{1F3C6} +${result.trophies}` : '';
          setRewardBanner(
            `\u{1FA99} +${result.payout} COINS (${result.multiplier.toFixed(2)}x \u2022 \u{1F525} ${result.streak} STREAK${trophyText})`
          );
        } else {
          setRewardBanner('');
        }
        return;
      }

      if (won) {
        const { payout, multiplier, streak } = onRecordLocalWin(game.cost);
        setRewardBanner(
          `\u{1FA99} +${payout} COINS (${multiplier.toFixed(2)}x \u2022 \u{1F525} ${streak} STREAK)`
        );
      } else {
        onRecordLocalLoss();
        setRewardBanner('');
      }
    },
    [
      lockState,
      isCloudMode,
      onFinishCloudGame,
      onRecordLocalWin,
      onRecordLocalLoss,
      game.cost,
    ]
  );

  const gameProps = {
    onMatchEnd: handleMatchEnd,
    onConsumeTicket: handleConsumeTicket,
    entryCost: game.cost,
    canAfford: coins >= game.cost,
  };

  const onlineProps = {
    ...gameProps,
    currentUserId,
    initialRoom: activeRoom,
    onActiveRoomChange: handleRoomChange,
    onSyncWallet,
  };

  const renderGame = () => {
    if (game.id === 'snake') return <SnakeGame key={gameKey} {...gameProps} />;
    if (game.id === '2048') return <Game2048 key={gameKey} {...gameProps} />;
    if (game.id === 'minesweeper') return <MinesweeperGame key={gameKey} {...gameProps} />;
    if (game.id === 'sudoku') return <SudokuGame key={gameKey} {...gameProps} />;
    if (game.id === 'solitaire') return <SolitaireGame key={gameKey} {...gameProps} />;
    if (game.id === 'ludo') return <LudoGame key={gameKey} {...onlineProps} />;
    if (game.id === 'dots-and-boxes') return <DotsAndBoxesGame key={gameKey} {...onlineProps} />;
    if (game.id === 'chess') return <ChessGame key={gameKey} {...onlineProps} />;
    return null;
  };

  const renderLockCard = () => (
    <div className="lock-card" style={lockState === 'banned' ? { borderColor: '#f43f5e' } : undefined}>
      <div style={{ fontSize: '42px', marginBottom: '12px' }}>{lockState === 'banned' ? '\u26D4' : '\u{1F512}'}</div>
      <h2
        style={{
          fontFamily: 'var(--font-pixel)',
          fontSize: 'clamp(12px, 2.8vw, 15px)',
          lineHeight: 1.4,
          color: lockState === 'banned' ? '#f43f5e' : '#facc15',
          marginBottom: '12px',
        }}
      >
        {lockState === 'banned' ? 'ACCOUNT SUSPENDED' : `SIGN IN TO PLAY ${game.title}`}
      </h2>
      <p
        style={{
          color: lockState === 'banned' ? '#fecdd3' : '#cbd5e1',
          fontSize: 'clamp(18px, 3.6vw, 20px)',
          lineHeight: 1.35,
          marginBottom: '18px',
        }}
      >
        {lockState === 'banned'
          ? (bannedInfo?.reason ? `Reason: ${bannedInfo.reason}` : 'Your account has been suspended by the admin.')
          : lockState === 'loading'
            ? 'Checking your Google account...'
            : lockState === 'profile_error'
              ? 'Could not load your player profile. Retry to unlock this game.'
              : lockState === 'needs_username'
                ? 'Finish picking your username in the popup to unlock this game.'
                : 'Please sign in with Google and pick a username before opening any game.'}
      </p>

      {lockState === 'banned' && (
        <button
          type="button"
          className="pixel-tab"
          onClick={onSignOut}
          style={{ borderColor: '#f43f5e', color: '#fecdd3' }}
        >
          SIGN OUT
        </button>
      )}

      {lockState === 'signed_out' && (
        <button
          type="button"
          className="pixel-btn"
          onClick={onSignIn}
          style={{ '--card-color': '#facc15' }}
        >
          SIGN IN WITH GOOGLE
        </button>
      )}

      {lockState === 'profile_error' && (
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', justifyContent: 'center' }}>
          <button
            type="button"
            className="pixel-tab"
            onClick={onRetryProfile}
            style={{ borderColor: '#facc15', color: '#facc15' }}
          >
            RETRY
          </button>
          <button
            type="button"
            className="pixel-tab"
            onClick={onSignOut}
            style={{ borderColor: '#f43f5e', color: '#fecdd3' }}
          >
            SIGN OUT
          </button>
        </div>
      )}
    </div>
  );

  const renderInsufficientCoinsCard = () => (
    <div className="lock-card" style={{ borderColor: game.color }}>
      <div style={{ fontSize: '42px', marginBottom: '12px' }}>{game.icon}</div>
      <h2
        style={{
          fontFamily: 'var(--font-pixel)',
          fontSize: 'clamp(12px, 2.8vw, 15px)',
          lineHeight: 1.4,
          color: game.color,
          marginBottom: '12px',
        }}
      >
        NEED {game.cost} COINS
      </h2>
      <p
        style={{
          color: '#cbd5e1',
          fontSize: 'clamp(18px, 3.6vw, 20px)',
          lineHeight: 1.35,
          marginBottom: '18px',
        }}
      >
        {game.title} costs {'\u{1FA99}'} {game.cost} coins per match. You currently have{' '}
        {'\u{1FA99}'} {coins.toLocaleString()} coins. Wait for your next free refill!
      </p>
      <Link to="/" className="pixel-tab" style={{ display: 'inline-block' }}>
        {'\u2190'} BACK TO ARENA
      </Link>
    </div>
  );

  const renderTicketErrorCard = () => (
    <div className="lock-card" style={{ borderColor: '#f43f5e' }}>
      <div style={{ fontSize: '42px', marginBottom: '12px' }}>{game.icon}</div>
      <h2
        style={{
          fontFamily: 'var(--font-pixel)',
          fontSize: 'clamp(12px, 2.8vw, 15px)',
          lineHeight: 1.4,
          color: '#f43f5e',
          marginBottom: '12px',
        }}
      >
        COULD NOT START MATCH
      </h2>
      <p
        style={{
          color: '#fecdd3',
          fontSize: 'clamp(18px, 3.6vw, 20px)',
          lineHeight: 1.35,
          marginBottom: '18px',
        }}
      >
        {ticketErrorMsg}
      </p>
      <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', justifyContent: 'center' }}>
        <button
          type="button"
          className="pixel-tab"
          onClick={() => {
            setTicketErrorMsg('');
            setGameKey((k) => k + 1);
          }}
          style={{ borderColor: '#facc15', color: '#facc15' }}
        >
          TRY AGAIN
        </button>
        <Link to="/" className="pixel-tab">
          {'\u2190'} BACK TO ARENA
        </Link>
      </div>
    </div>
  );

  const waitingForRoomCheck = isCloudMode && game.mode === 'multi' && !activeRoomsLoaded;
  const showGame = entered || Boolean(activeRoom) || (lockState === 'ready' && coins >= game.cost);

  return (
    <div className="game-page">
      <div className="game-page-header">
        <Link to="/" className="back-btn">
          {'\u2190'} BACK TO ARENA
        </Link>
        <h1 className="game-page-title" style={{ color: game.color }}>
          {game.icon} {game.title}
        </h1>
        <button
          type="button"
          className="pixel-tab pixel-tab-sm"
          style={{ borderColor: '#22d3ee', color: '#22d3ee' }}
          onClick={() => setShowHelp(true)}
        >
          ? HOW TO PLAY
        </button>
      </div>

      {rewardBanner && lockState === 'ready' && (
        <div
          className="toast-banner"
          onClick={() => setRewardBanner('')}
          title="Click to dismiss"
          style={{
            top: '72px',
            background: '#14532d',
            border: '3px solid #22c55e',
            color: '#bbf7d0',
            cursor: 'pointer',
          }}
        >
          {rewardBanner}
        </div>
      )}

      {entryError && lockState === 'ready' && (
        <div
          className="toast-banner"
          onClick={() => setEntryError('')}
          title="Click to dismiss"
          style={{
            top: rewardBanner ? '122px' : '72px',
            background: '#7f1d1d',
            border: '3px solid #f43f5e',
            color: '#fecdd3',
            cursor: 'pointer',
          }}
        >
          {entryError}
        </div>
      )}

      <div className="game-stage">
        {lockState !== 'ready'
          ? renderLockCard()
          : ticketErrorMsg
            ? renderTicketErrorCard()
            : waitingForRoomCheck
              ? (
                  <div className="lock-card" style={{ borderColor: '#22d3ee' }}>
                    <div style={{ fontSize: '42px', marginBottom: '12px' }}>{game.icon}</div>
                    <h2
                      style={{
                        fontFamily: 'var(--font-pixel)',
                        fontSize: 'clamp(12px, 2.8vw, 15px)',
                        lineHeight: 1.4,
                        color: '#22d3ee',
                      }}
                    >
                      CHECKING ACTIVE MATCH...
                    </h2>
                  </div>
                )
              : !showGame
                ? renderInsufficientCoinsCard()
                : renderGame()}
      </div>

      {showHelp && (
        <div className="modal-backdrop" onClick={() => setShowHelp(false)}>
          <div
            className="modal-panel"
            style={{ '--modal-color': game.color, maxWidth: '480px' }}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className="modal-close-btn"
              aria-label="Close instructions"
              onClick={() => setShowHelp(false)}
            >
              {'\u2715'}
            </button>

            <h2 className="modal-title">HOW TO PLAY {game.title}</h2>

            <ul className="modal-list">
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
  const [showCoinsGuide, setShowCoinsGuide] = useState(false);
  const [showLeaderboard, setShowLeaderboard] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [activeRooms, setActiveRooms] = useState({});
  const [activeRoomsLoaded, setActiveRoomsLoaded] = useState(false);
  const lastRefillSyncRef = useRef(0);

  const localWallet = useCoinWallet();

  const {
    isSupabaseConfigured: cloudConfigured,
    user,
    profile,
    isAdmin,
    isBanned,
    bannedInfo,
    clockOffsetMs,
    authLoading,
    profileLoading,
    profileLoadError,
    authError,
    clearAuthError,
    dailyBonusNotice,
    clearDailyBonusNotice,
    retryProfileLoad,
    signInWithGoogle,
    signOut,
    createProfile,
    syncCloudWallet,
    startGameSession,
    finishGameSession,
    needsUsername,
  } = useAuth();

  const [showRenameModal, setShowRenameModal] = useState(false);
  const [newUserBonusNotice, setNewUserBonusNotice] = useState(null);
  const isCloudMode = Boolean(cloudConfigured && user && profile);

  const refreshActiveRooms = useCallback(async () => {
    if (!supabase || !isCloudMode || !user?.id) {
      setActiveRooms({});
      setActiveRoomsLoaded(true);
      return;
    }

    try {
      const { data, error } = await supabase
        .from('game_rooms')
        .select('*')
        .in('status', ['waiting', 'playing'])
        .contains('players', [{ id: user.id }])
        .order('updated_at', { ascending: false })
        .limit(50);

      if (!error && Array.isArray(data)) {
        const byGame = {};
        for (const room of data) {
          const existing = byGame[room.game_id];
          if (!existing || (existing.status === 'waiting' && room.status === 'playing')) {
            byGame[room.game_id] = room;
          }
        }
        setActiveRooms(byGame);
      }
    } catch {
      // Keep existing state on transient network failure
    } finally {
      setActiveRoomsLoaded(true);
    }
  }, [isCloudMode, user?.id]);

  const handleActiveRoomChange = useCallback((gameId, room) => {
    setActiveRooms((prev) => {
      const next = { ...prev };
      if (room && (room.status === 'waiting' || room.status === 'playing')) {
        next[gameId] = room;
      } else {
        delete next[gameId];
      }
      return next;
    });
  }, []);

  useEffect(() => {
    if (!cloudConfigured) {
      setActiveRooms({});
      setActiveRoomsLoaded(true);
      return;
    }
    if (!isCloudMode || !user?.id) {
      setActiveRooms({});
      setActiveRoomsLoaded(false);
      return;
    }
    setActiveRoomsLoaded(false);
    refreshActiveRooms();
  }, [cloudConfigured, isCloudMode, user?.id, refreshActiveRooms]);

  useEffect(() => {
    if (!isCloudMode) return undefined;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isCloudMode]);

  useEffect(() => {
    if (!isCloudMode) return undefined;
    const onRefresh = () => {
      syncCloudWallet();
      refreshActiveRooms();
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        onRefresh();
      }
    };
    window.addEventListener('focus', onRefresh);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', onRefresh);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [isCloudMode, syncCloudWallet, refreshActiveRooms]);

  useEffect(() => {
    if (!dailyBonusNotice) return undefined;
    const id = setTimeout(() => clearDailyBonusNotice(), 6000);
    return () => clearTimeout(id);
  }, [dailyBonusNotice, clearDailyBonusNotice]);

  useEffect(() => {
    if (!newUserBonusNotice) return undefined;
    const id = setTimeout(() => setNewUserBonusNotice(null), 6000);
    return () => clearTimeout(id);
  }, [newUserBonusNotice]);

  const handleCreateProfile = useCallback(
    async (username) => {
      const result = await createProfile(username);
      if (result?.ok) {
        setNewUserBonusNotice(MAX_COINS);
      }
      return result;
    },
    [createProfile]
  );

  const estimatedServerNow = nowMs + clockOffsetMs;
  const parsedLastRefill = profile?.last_refill_at
    ? Date.parse(profile.last_refill_at)
    : estimatedServerNow;
  const cloudLastRefillMs = Number.isFinite(parsedLastRefill)
    ? parsedLastRefill
    : estimatedServerNow;

  useEffect(() => {
    if (!isCloudMode || !profile) return;
    if (profile.coins >= MAX_COINS) return;
    if (estimatedServerNow - cloudLastRefillMs >= REFILL_INTERVAL_MS) {
      if (Date.now() - lastRefillSyncRef.current > 5000) {
        lastRefillSyncRef.current = Date.now();
        syncCloudWallet();
      }
    }
  }, [isCloudMode, profile, estimatedServerNow, cloudLastRefillMs, syncCloudWallet]);

  const coins = isCloudMode ? profile.coins : localWallet.coins;
  const maxCoins = HARD_MAX_COINS;
  const streak = isCloudMode ? profile.streak : localWallet.streak;
  const bestStreak = isCloudMode ? profile.best_streak : localWallet.bestStreak;
  const loginStreak = isCloudMode ? (profile.login_streak ?? 0) : 0;
  const bestLoginStreak = isCloudMode ? (profile.best_login_streak ?? 0) : 0;
  const nextRefillText = isCloudMode
    ? formatNextRefillText(
        { coins: profile.coins, lastRefillAt: cloudLastRefillMs },
        estimatedServerNow
      )
    : localWallet.nextRefillText;

  let lockState = 'ready';
  if (cloudConfigured) {
    if (authLoading || profileLoading) lockState = 'loading';
    else if (!user) lockState = 'signed_out';
    else if (isBanned) lockState = 'banned';
    else if (profileLoadError) lockState = 'profile_error';
    else if (!profile) lockState = 'needs_username';
  }

  const renderTopbarRight = () => {
    if (!cloudConfigured) {
      return <span className="topbar-badge">OFFLINE MODE</span>;
    }

    if (authLoading || profileLoading) {
      return <span className="topbar-badge">SYNCING...</span>;
    }

    if (!user) {
      return (
        <button
          type="button"
          className="pixel-tab pixel-tab-sm"
          onClick={signInWithGoogle}
          style={{ borderColor: '#facc15', color: '#facc15' }}
        >
          SIGN IN WITH GOOGLE
        </button>
      );
    }

    if (profile) {
      return (
        <>
          {isAdmin && !isBanned && (
            <Link
              to="/admin"
              className="pixel-tab pixel-tab-sm"
              style={{ borderColor: '#facc15', color: '#facc15', textDecoration: 'none' }}
            >
              ADMIN
            </Link>
          )}
          <button
            type="button"
            className="topbar-badge"
            onClick={() => setShowRenameModal(true)}
            style={{
              borderColor: '#22c55e',
              color: '#bbf7d0',
              background: 'transparent',
              cursor: 'pointer',
              font: 'inherit',
            }}
          >
            @{profile.username}
          </button>
          <button
            type="button"
            className="pixel-tab pixel-tab-sm"
            onClick={signOut}
            style={{ borderColor: '#f43f5e', color: '#fecdd3' }}
          >
            SIGN OUT
          </button>
        </>
      );
    }

    if (profileLoadError) {
      return (
        <>
          <button
            type="button"
            className="pixel-tab pixel-tab-sm"
            onClick={retryProfileLoad}
            style={{ borderColor: '#facc15', color: '#facc15' }}
          >
            RETRY
          </button>
          <button
            type="button"
            className="pixel-tab pixel-tab-sm"
            onClick={signOut}
            style={{ borderColor: '#f43f5e', color: '#fecdd3' }}
          >
            SIGN OUT
          </button>
        </>
      );
    }

    if (isBanned) {
      return (
        <button
          type="button"
          className="pixel-tab pixel-tab-sm"
          onClick={signOut}
          style={{ borderColor: '#f43f5e', color: '#fecdd3' }}
        >
          SIGN OUT
        </button>
      );
    }

    return (
      <span className="topbar-badge" style={{ color: '#facc15' }}>
        SETUP PROFILE
      </span>
    );
  };

  return (
    <BrowserRouter>
      <nav className="arcade-topbar">
        <div className="topbar-left">
          <Link to="/" className="topbar-wallet">
            {'\u{1FA99}'} {coins} / {maxCoins} {'\u2022'} {nextRefillText}
            {streak > 0 ? ` \u2022 \u{1F525} ${streak} STREAK` : ''}
            {loginStreak > 0 ? ` \u2022 \u{1F4C5} ${loginStreak}D` : ''}
          </Link>
          <button
            type="button"
            className="pixel-tab pixel-tab-sm"
            onClick={() => setShowCoinsGuide(true)}
            style={{ borderColor: '#facc15', color: '#facc15' }}
          >
            ? COINS
          </button>
          <button
            type="button"
            className="pixel-tab pixel-tab-sm"
            onClick={() => setShowLeaderboard(true)}
            style={{ borderColor: '#22c55e', color: '#22c55e' }}
          >
            {'\u{1F3C6}'} TOP
          </button>
        </div>
        <div className="topbar-right">{renderTopbarRight()}</div>
      </nav>

      {newUserBonusNotice && (
        <div
          className="toast-banner"
          onClick={() => setNewUserBonusNotice(null)}
          title="Click to dismiss"
          style={{
            top: '72px',
            background: '#064e3b',
            border: '3px solid #22c55e',
            color: '#bbf7d0',
          }}
        >
          {'\u{1F389}'} NEW USER BONUS: +{newUserBonusNotice.toLocaleString()} COINS
        </div>
      )}

      {dailyBonusNotice && (
        <div
          className="toast-banner"
          onClick={clearDailyBonusNotice}
          title="Click to dismiss"
          style={{
            top: '72px',
            background: '#14532d',
            border: '3px solid #22c55e',
            color: '#bbf7d0',
            cursor: 'pointer',
          }}
        >
          {'\u{1F4C5}'} DAY {dailyBonusNotice.loginStreak} LOGIN STREAK! +{dailyBonusNotice.amount} COINS
        </div>
      )}

      {authError && (
        <div
          className="toast-banner"
          onClick={clearAuthError}
          title="Click to dismiss"
          style={{
            top: dailyBonusNotice ? '122px' : '72px',
            background: '#7f1d1d',
            border: '3px solid #f43f5e',
            color: '#fecdd3',
            cursor: 'pointer',
          }}
        >
          {authError}
        </div>
      )}

      {profileLoadError && (
        <div
          className="toast-banner"
          style={{
            top: authError || dailyBonusNotice ? '122px' : '72px',
            background: '#7f1d1d',
            border: '3px solid #f43f5e',
            color: '#fecdd3',
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
            flexWrap: 'wrap',
            justifyContent: 'center',
          }}
        >
          <span>{profileLoadError}</span>
          <button
            type="button"
            className="pixel-tab pixel-tab-sm"
            onClick={retryProfileLoad}
            style={{ borderColor: '#facc15', color: '#facc15' }}
          >
            RETRY
          </button>
        </div>
      )}

      {needsUsername && (
        <UsernameModal
          onCreateProfile={handleCreateProfile}
          onSignOut={signOut}
        />
      )}

      {showRenameModal && profile && (
        <ChangeUsernameModal
          currentUsername={profile.username}
          coins={profile.coins}
          onClose={() => setShowRenameModal(false)}
          onRenamed={() => syncCloudWallet?.()}
        />
      )}

      {showCoinsGuide && (
        <HowCoinsModal
          coins={coins}
          maxCoins={maxCoins}
          streak={streak}
          bestStreak={bestStreak}
          loginStreak={loginStreak}
          bestLoginStreak={bestLoginStreak}
          nextRefillText={nextRefillText}
          isCloudMode={isCloudMode}
          onClose={() => setShowCoinsGuide(false)}
        />
      )}

      {showLeaderboard && (
        <LeaderboardModal
          currentUserId={user?.id ?? null}
          onClose={() => setShowLeaderboard(false)}
        />
      )}

      <Routes>
        <Route
          path="/"
          element={
            <HomeHub
              coins={coins}
              lockState={lockState}
              bannedInfo={bannedInfo}
              activeRooms={activeRooms}
              onRefreshActiveRooms={refreshActiveRooms}
              onSignIn={signInWithGoogle}
              onSignOut={signOut}
              onRetryProfile={retryProfileLoad}
              onOpenCoinsGuide={() => setShowCoinsGuide(true)}
              onOpenLeaderboard={() => setShowLeaderboard(true)}
            />
          }
        />
        <Route
          path="/admin"
          element={
            <AdminDashboard
              isAdmin={isAdmin}
              lockState={lockState}
              onSignIn={signInWithGoogle}
              onWalletChanged={syncCloudWallet}
              onRoomsChanged={refreshActiveRooms}
            />
          }
        />
        {GAMES.map((game) => (
          <Route
            key={game.id}
            path={`/${game.id}`}
            element={
              <GameShell
                key={game.id}
                game={game}
                coins={coins}
                isCloudMode={isCloudMode}
                currentUserId={user?.id ?? null}
                activeRoom={activeRooms[game.id] || null}
                activeRoomsLoaded={activeRoomsLoaded}
                onActiveRoomChange={handleActiveRoomChange}
                onSyncWallet={syncCloudWallet}
                onStartCloudGame={startGameSession}
                onFinishCloudGame={finishGameSession}
                onSpendLocalCoins={localWallet.spendCoins}
                onRecordLocalWin={localWallet.recordWin}
                onRecordLocalLoss={localWallet.recordLoss}
                lockState={lockState}
                bannedInfo={bannedInfo}
                onSignIn={signInWithGoogle}
                onRetryProfile={retryProfileLoad}
                onSignOut={signOut}
              />
            }
          />
        ))}
      </Routes>
    </BrowserRouter>
  );
}