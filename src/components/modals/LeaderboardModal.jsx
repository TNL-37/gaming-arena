import { useState, useEffect } from 'react';
import { supabase, isSupabaseConfigured } from '../../supabaseClient';
import { GAMES } from '../../data/games';

function extractUsername(row) {
  if (!row || !row.profiles) return 'player';
  if (Array.isArray(row.profiles)) return row.profiles[0]?.username || 'player';
  return row.profiles.username || 'player';
}

export default function LeaderboardModal({ currentUserId, onClose }) {
  const [tab, setTab] = useState('overall');
  const [refreshTick, setRefreshTick] = useState(0);
  const [result, setResult] = useState({ key: null, rows: [], error: '' });

  const isConfigured = Boolean(isSupabaseConfigured && supabase);
  const requestKey = `${tab}:${refreshTick}`;
  const loading = isConfigured && result.key !== requestKey;
  const rows = isConfigured && result.key === requestKey ? result.rows : [];
  const error = isConfigured && result.key === requestKey ? result.error : '';

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  useEffect(() => {
    if (!isConfigured) return undefined;

    let cancelled = false;

    async function load() {
      try {
        if (tab === 'overall') {
          const { data, error: qErr } = await supabase
            .from('leaderboard_scores')
            .select('user_id, wins, trophies, profiles(username)')
            .order('trophies', { ascending: false })
            .limit(500);

          if (cancelled) return;
          if (qErr) {
            setResult({
              key: requestKey,
              rows: [],
              error: 'Could not load leaderboard. Please retry.',
            });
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

          setResult({ key: requestKey, rows: ranked, error: '' });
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
            setResult({
              key: requestKey,
              rows: [],
              error: 'Could not load leaderboard. Please retry.',
            });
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

          setResult({ key: requestKey, rows: ranked, error: '' });
        }
      } catch {
        if (!cancelled) {
          setResult({
            key: requestKey,
            rows: [],
            error: 'Network error loading leaderboard.',
          });
        }
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [isConfigured, tab, refreshTick, requestKey]);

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

        {!isConfigured ? (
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