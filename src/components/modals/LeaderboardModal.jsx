import { useState, useEffect } from 'react';
import { supabase, isSupabaseConfigured } from '../../supabaseClient';
import { GAMES } from '../../data/games';
import { GameIcon } from '../GameIcon';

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

const CHESS_MODES = [
  { id: 'trophies', label: '\u{1F3C6} TROPHIES', color: '#10b981' },
  { id: 'bullet', label: '\u26A1 BULLET ELO', color: '#f43f5e' },
  { id: 'blitz', label: '\u{1F525} BLITZ ELO', color: '#facc15' },
  { id: 'rapid', label: '\u23F1\uFE0F RAPID ELO', color: '#22d3ee' },
];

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

export default function LeaderboardModal({ currentUserId, isGuest = false, onOpenRules, onClose }) {
  const [tab, setTab] = useState('overall');
  const [chessMode, setChessMode] = useState('trophies');
  const [refreshTick, setRefreshTick] = useState(0);
  const [result, setResult] = useState({
    key: null,
    isElo: false,
    rows: [],
    myRank: null,
    totalPlayers: 0,
    error: '',
  });

  const isConfigured = Boolean(isSupabaseConfigured && supabase);
  const isEloView = tab === 'chess' && chessMode !== 'trophies';
  const requestKey = `${tab}:${tab === 'chess' ? chessMode : 'trophies'}:${refreshTick}`;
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
        const rpcName = isEloView ? 'get_chess_elo_leaderboard' : 'get_leaderboard';
        const rpcArgs = isEloView ? { p_category: chessMode } : { p_game_id: tab };
        const { data, error: qErr } = await supabase.rpc(rpcName, rpcArgs);

        if (cancelled) return;
        if (qErr || !data || data.ok === false) {
          setResult({
            key: requestKey,
            isElo: isEloView,
            rows: [],
            myRank: null,
            totalPlayers: 0,
            error: isEloView
              ? 'Could not load Chess Elo rankings. Please retry.'
              : 'Could not load leaderboard. Please retry.',
          });
          return;
        }

        const top10 = Array.isArray(data.top_10)
          ? data.top_10.slice(0, 10).map((row, idx) => ({
              user_id: row.user_id,
              username: row.username || 'player',
              trophies: Number(row.trophies) || 0,
              rating: Number(row.rating) || 1200,
              games_played: Number(row.games_played) || 0,
              wins: Number(row.wins) || 0,
              losses: Number(row.losses) || 0,
              draws: Number(row.draws) || 0,
              rank: Number.isFinite(Number(row.rank)) ? Number(row.rank) : idx + 1,
              is_me: Boolean(row.is_me),
            }))
          : [];

        const callerRank = data.my_rank
          ? {
              user_id: data.my_rank.user_id,
              username: data.my_rank.username || 'player',
              trophies: Number(data.my_rank.trophies) || 0,
              rating: Number(data.my_rank.rating) || 1200,
              games_played: Number(data.my_rank.games_played) || 0,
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
          isElo: isEloView,
          rows: top10,
          myRank: callerRank,
          totalPlayers: Number(data.total_players) || top10.length,
          error: '',
        });
      } catch {
        if (!cancelled) {
          setResult({
            key: requestKey,
            isElo: isEloView,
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
  }, [isConfigured, isEloView, tab, chessMode, refreshTick, requestKey]);

  const showPinnedRow = Boolean(myRank && !myRank.in_top_10);
  const shownCount = Math.min(rows.length, 10);
  const activeChessLabel = CHESS_MODES.find((m) => m.id === chessMode)?.id.toUpperCase() || '';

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
        {isGuest && (
          <div
            style={{
              marginBottom: '10px',
              padding: '6px 10px',
              border: '2px solid #facc15',
              background: '#0b1021',
              color: '#fef08a',
              fontSize: '15px',
              textAlign: 'center',
            }}
          >
            Guest mode: you do not appear on leaderboards or earn trophies or Chess Elo.
          </div>
        )}

        <div
          style={{
            display: 'flex',
            gap: '6px',
            flexWrap: 'wrap',
            marginBottom: tab === 'chess' ? '8px' : '12px',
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
              <GameIcon icon={g.icon} gameId={g.id} size="xs" /> {g.title}
            </button>
          ))}
          {onOpenRules && (
            <button
              type="button"
              className="pixel-tab pixel-tab-sm"
              onClick={onOpenRules}
              style={{
                marginLeft: 'auto',
                borderColor: '#facc15',
                color: '#facc15',
              }}
            >
              ? RULES
            </button>
          )}
        </div>

        {tab === 'chess' && (
          <div
            style={{
              display: 'flex',
              gap: '6px',
              flexWrap: 'wrap',
              marginBottom: '12px',
              paddingTop: '8px',
              borderTop: '2px solid #263566',
            }}
          >
            {CHESS_MODES.map((m) => {
              const isActive = chessMode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  className={`pixel-tab pixel-tab-sm ${isActive ? 'active' : ''}`}
                  style={{
                    borderColor: m.color,
                    color: isActive ? '#facc15' : m.color,
                  }}
                  onClick={() => setChessMode(m.id)}
                >
                  {m.label}
                </button>
              );
            })}
          </div>
        )}

        <div
          style={{
            background: '#0b1021',
            border: '2px solid #334a8a',
            color: '#cbd5e1',
            fontSize: '15px',
            lineHeight: 1.35,
            padding: '8px 12px',
            marginBottom: '12px',
          }}
        >
          <strong style={{ color: '#facc15', fontFamily: 'var(--font-pixel)', fontSize: '8px', marginRight: '6px' }}>
            RANKED ONLY:
          </strong>
          {isEloView
            ? 'Public online Chess only. Private rooms & early public resignations (<6 plies / 3 full moves) = 0 Elo. Floor: 100.'
            : 'Public online, solo & bot matches only. Private rooms, local PvP & early public resignations (Chess <6 plies, Dots <6 moves, Ludo <8 rolls/moves) = 0 trophies. Floor: 0.'}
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
            {isEloView
              ? `No rated ${activeChessLabel} chess matches played yet.`
              : 'No wins recorded yet. Play a match to claim #1!'}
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
              {isEloView ? `${activeChessLabel} ELO \u2022 ` : ''}
              WORLD TOP {shownCount}
              {totalPlayers > 0
                ? ` \u2022 ${totalPlayers.toLocaleString()} ${totalPlayers === 1 ? 'PLAYER' : 'PLAYERS'}`
                : ''}
            </p>

            <div className="table-scroll">
              <table className="coin-table">
                <thead>
                  <tr>
                    <th>RANK</th>
                    <th>PLAYER</th>
                    <th>{isEloView ? 'ELO' : '\u{1F3C6} TROPHIES'}</th>
                    <th>{isEloView ? 'W / L / D' : 'WINS'}</th>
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
                          {(isEloView ? r.rating : r.trophies).toLocaleString()}
                        </td>
                        <td style={getCellStyle(podium, isMe, 3)}>
                          {isEloView
                            ? `${r.wins}/${r.losses}/${r.draws}`
                            : r.wins.toLocaleString()}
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
                          {(isEloView ? myRank.rating : myRank.trophies).toLocaleString()}
                        </td>
                        <td style={getCellStyle(null, true, 3)}>
                          {isEloView
                            ? myRank.has_played
                              ? `${myRank.games_played}G (${myRank.wins}W)`
                              : '0G'
                            : myRank.wins.toLocaleString()}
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