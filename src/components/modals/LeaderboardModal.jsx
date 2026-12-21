import { useState, useEffect } from 'react';
import { supabase, isSupabaseConfigured } from '../../supabaseClient';
import { GAMES } from '../../data/games';

const PODIUM_STYLES = {
  1: {
    medal: '\u{1F947}',
    accent: '#facc15',
    bg: 'rgba(250, 204, 21, 0.16)',
    glow: 'inset 0 0 14px rgba(250, 204, 21, 0.22)',
  },
  2: {
    medal: '\u{1F948}',
    accent: '#cbd5e1',
    bg: 'rgba(203, 213, 225, 0.12)',
    glow: 'none',
  },
  3: {
    medal: '\u{1F949}',
    accent: '#fb923c',
    bg: 'rgba(251, 146, 60, 0.12)',
    glow: 'none',
  },
};

function getCellStyle(podium, isMe, colIdx, totalCols = 4) {
  const borderColor = isMe ? '#22c55e' : podium?.accent || null;
  const isFirst = colIdx === 0;
  const isLast = colIdx === totalCols - 1;

  return {
    background: isMe
      ? podium
        ? podium.bg
        : 'rgba(34, 197, 94, 0.16)'
      : podium?.bg || undefined,
    boxShadow: isMe
      ? 'inset 0 0 12px rgba(34, 197, 94, 0.22)'
      : podium?.glow || undefined,
    borderTop: borderColor ? `2px solid ${borderColor}` : undefined,
    borderBottom: borderColor ? `2px solid ${borderColor}` : undefined,
    borderLeft: isFirst && borderColor ? `4px solid ${borderColor}` : undefined,
    borderRight: isLast && borderColor ? `2px solid ${borderColor}` : undefined,
    fontWeight: podium?.medal ? 'bold' : undefined,
  };
}

export default function LeaderboardModal({ currentUserId, onClose }) {
  const [tab, setTab] = useState('overall');
  const [refreshTick, setRefreshTick] = useState(0);
  const [result, setResult] = useState({
    key: null,
    rows: [],
    myRank: null,
    totalPlayers: 0,
    error: '',
  });

  const isConfigured = Boolean(isSupabaseConfigured && supabase);
  const requestKey = `${tab}:${refreshTick}`;
  const loading = isConfigured && result.key !== requestKey;
  const rows = isConfigured && result.key === requestKey ? result.rows : [];
  const myRank = isConfigured && result.key === requestKey ? result.myRank : null;
  const totalPlayers = isConfigured && result.key === requestKey ? result.totalPlayers : 0;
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
        const { data, error: qErr } = await supabase.rpc('get_leaderboard', {
          p_game_id: tab,
        });

        if (cancelled) return;
        if (qErr || !data || data.ok === false) {
          setResult({
            key: requestKey,
            rows: [],
            myRank: null,
            totalPlayers: 0,
            error: 'Could not load leaderboard. Please retry.',
          });
          return;
        }

        const top10 = Array.isArray(data.top_10)
          ? data.top_10.slice(0, 10).map((row, idx) => ({
              user_id: row.user_id,
              username: row.username || 'player',
              trophies: Number(row.trophies) || 0,
              wins: Number(row.wins) || 0,
              rank: Number.isFinite(Number(row.rank)) ? Number(row.rank) : idx + 1,
              is_me: Boolean(row.is_me),
            }))
          : [];

        const callerRank = data.my_rank
          ? {
              user_id: data.my_rank.user_id,
              username: data.my_rank.username || 'player',
              trophies: Number(data.my_rank.trophies) || 0,
              wins: Number(data.my_rank.wins) || 0,
              rank:
                data.my_rank.rank !== null &&
                data.my_rank.rank !== undefined &&
                Number.isFinite(Number(data.my_rank.rank))
                  ? Number(data.my_rank.rank)
                  : null,
              in_top_10: Boolean(data.my_rank.in_top_10),
              has_played: Boolean(data.my_rank.has_played),
            }
          : null;

        setResult({
          key: requestKey,
          rows: top10,
          myRank: callerRank,
          totalPlayers: Number(data.total_players) || top10.length,
          error: '',
        });
      } catch {
        if (!cancelled) {
          setResult({
            key: requestKey,
            rows: [],
            myRank: null,
            totalPlayers: 0,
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

  const showPinnedRow = Boolean(myRank && !myRank.in_top_10);
  const shownCount = Math.min(rows.length, 10);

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
            marginBottom: '12px',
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
          <>
            <p
              style={{
                color: '#94a3b8',
                fontFamily: 'var(--font-pixel)',
                fontSize: '9px',
                marginBottom: '10px',
              }}
            >
              WORLD TOP {shownCount}
              {totalPlayers > 0 ? ` \u2022 ${totalPlayers.toLocaleString()} ${totalPlayers === 1 ? 'PLAYER' : 'PLAYERS'}` : ''}
            </p>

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
                  {rows.map((r) => {
                    const podium = PODIUM_STYLES[r.rank] || null;
                    const isMe = Boolean(r.is_me || (currentUserId && r.user_id === currentUserId));
                    const rankColor = podium?.accent || (isMe ? '#22c55e' : '#e2e8f0');

                    return (
                      <tr key={r.user_id}>
                        <td
                          style={{
                            ...getCellStyle(podium, isMe, 0),
                            color: rankColor,
                            fontSize: r.rank === 1 ? '1.1em' : undefined,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {podium ? `${podium.medal} #${r.rank}` : `#${r.rank}`}
                        </td>
                        <td
                          style={{
                            ...getCellStyle(podium, isMe, 1),
                            color: podium?.accent || (isMe ? '#bbf7d0' : undefined),
                          }}
                        >
                          @{r.username}
                          {isMe && (
                            <span
                              style={{
                                marginLeft: '8px',
                                padding: '2px 5px',
                                fontSize: '8px',
                                fontFamily: 'var(--font-pixel)',
                                background: '#14532d',
                                border: '1px solid #22c55e',
                                color: '#bbf7d0',
                                verticalAlign: 'middle',
                              }}
                            >
                              YOU
                            </span>
                          )}
                        </td>
                        <td
                          style={{
                            ...getCellStyle(podium, isMe, 2),
                            color: podium?.accent || undefined,
                          }}
                        >
                          {r.trophies.toLocaleString()}
                        </td>
                        <td style={getCellStyle(podium, isMe, 3)}>
                          {r.wins.toLocaleString()}
                        </td>
                      </tr>
                    );
                  })}

                  {showPinnedRow && (
                    <>
                      <tr>
                        <td
                          colSpan={4}
                          style={{
                            textAlign: 'center',
                            color: '#64748b',
                            fontFamily: 'var(--font-pixel)',
                            fontSize: '8px',
                            padding: '6px 8px',
                            borderTop: '2px dashed #334155',
                            borderBottom: 'none',
                            letterSpacing: '1px',
                          }}
                        >
                          {'\u2022 \u2022 \u2022'} YOUR POSITION {'\u2022 \u2022 \u2022'}
                        </td>
                      </tr>
                      <tr>
                        <td
                          style={{
                            ...getCellStyle(null, true, 0),
                            color: '#22c55e',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {myRank.has_played && myRank.rank !== null ? `#${myRank.rank}` : '\u2014'}
                        </td>
                        <td style={{ ...getCellStyle(null, true, 1), color: '#bbf7d0' }}>
                          @{myRank.username}
                          <span
                            style={{
                              marginLeft: '8px',
                              padding: '2px 5px',
                              fontSize: '8px',
                              fontFamily: 'var(--font-pixel)',
                              background: '#14532d',
                              border: '1px solid #22c55e',
                              color: '#bbf7d0',
                              verticalAlign: 'middle',
                            }}
                          >
                            YOU
                          </span>
                        </td>
                        <td style={getCellStyle(null, true, 2)}>
                          {myRank.trophies.toLocaleString()}
                        </td>
                        <td style={getCellStyle(null, true, 3)}>
                          {myRank.wins.toLocaleString()}
                        </td>
                      </tr>
                    </>
                  )}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </div>
  );
}