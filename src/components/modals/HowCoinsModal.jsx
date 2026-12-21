import { useEffect } from 'react';
import {
  MAX_COINS,
  HARD_MAX_COINS,
  REFILL_AMOUNT,
  REFILL_INTERVAL_MS,
  getStreakMultiplier,
} from '../../walletEngine';
import { GAMES, TROPHY_ROWS, UNIQUE_COSTS, STREAK_ROWS } from '../../data/games';

export default function HowCoinsModal({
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
          Longer games like Chess and Ludo award the most trophies. Losses apply a small trophy penalty (trophies never drop below 0). Draws and local Pass & Play give 0.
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