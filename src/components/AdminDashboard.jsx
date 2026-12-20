import { useState, useEffect, useCallback, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../supabaseClient';

const TIMEZONE_OPTIONS = [
  'UTC',
  'Asia/Kolkata',
  'Asia/Dubai',
  'Asia/Singapore',
  'Europe/London',
  'Europe/Berlin',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'Australia/Sydney',
];

function formatDateTime(value) {
  if (!value) return 'Never';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return 'Never';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatDays(value) {
  if (value === null || value === undefined) return 'Never';
  const n = Number(value);
  if (!Number.isFinite(n)) return 'Never';
  if (n < 0.1) return 'Today';
  return `${n.toFixed(1)}d ago`;
}

function csvCell(raw) {
  const s = raw === null || raw === undefined ? '' : String(raw);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

export default function AdminDashboard({
  isAdmin,
  lockState,
  onSignIn,
  onWalletChanged,
  onRoomsChanged,
}) {
  const [tab, setTab] = useState('users'); // 'users' | 'settings' | 'rooms'
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [dashboard, setDashboard] = useState(null);

  // User list controls
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState('all');
  const [sortBy, setSortBy] = useState('last_active');

  // Edit player modal state
  const [editingUser, setEditingUser] = useState(null);
  const [editCoins, setEditCoins] = useState('');
  const [editLoginStreak, setEditLoginStreak] = useState('');
  const [editWinStreak, setEditWinStreak] = useState('');
  const [editResetBests, setEditResetBests] = useState(false);
  const [editDateMode, setEditDateMode] = useState('');
  const [savingPlayer, setSavingPlayer] = useState(false);

  // Global streak settings form state
  const [streakEnabled, setStreakEnabled] = useState(true);
  const [dailyBonus, setDailyBonus] = useState('0');
  const [streakTimezone, setStreakTimezone] = useState('UTC');
  const [savingSettings, setSavingSettings] = useState(false);

  // Room management state
  const [busyRoomCode, setBusyRoomCode] = useState('');
  const [confirmRefundCode, setConfirmRefundCode] = useState('');

  const loadDashboard = useCallback(async () => {
    if (!supabase || !isAdmin) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    try {
      const { data, error: qErr } = await supabase.rpc('admin_get_dashboard');
      if (qErr || !data?.ok) {
        setError(qErr?.message || 'Could not load admin dashboard.');
        return;
      }
      setDashboard(data);
      if (data.settings) {
        setStreakEnabled(Boolean(data.settings.login_streak_enabled));
        setDailyBonus(String(data.settings.daily_login_bonus ?? 0));
        setStreakTimezone(data.settings.streak_timezone || 'UTC');
      }
    } catch {
      setError('Network error loading admin dashboard.');
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    if (lockState === 'ready' && isAdmin) {
      loadDashboard();
    } else if (lockState !== 'loading') {
      setLoading(false);
    }
  }, [lockState, isAdmin, loadDashboard]);

  useEffect(() => {
    if (!editingUser) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setEditingUser(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editingUser]);

  useEffect(() => {
    if (!notice) return undefined;
    const id = setTimeout(() => setNotice(''), 4000);
    return () => clearTimeout(id);
  }, [notice]);

  const users = useMemo(
    () => (Array.isArray(dashboard?.users) ? dashboard.users : []),
    [dashboard]
  );

  const rooms = useMemo(
    () => (Array.isArray(dashboard?.rooms) ? dashboard.rooms : []),
    [dashboard]
  );

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = users.filter((u) => {
      if (q) {
        const hay = `${u.username || ''} ${u.email || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      if (filterMode === 'active_24h') {
        return u.days_since_active !== null && Number(u.days_since_active) <= 1;
      }
      if (filterMode === 'active_7d') {
        return u.days_since_active !== null && Number(u.days_since_active) <= 7;
      }
      if (filterMode === 'inactive_7d') {
        return u.days_since_active === null || Number(u.days_since_active) > 7;
      }
      if (filterMode === 'no_username') {
        return !u.username;
      }
      return true;
    });

    const sorted = [...list];
    sorted.sort((a, b) => {
      if (sortBy === 'joined') return Date.parse(b.created_at || 0) - Date.parse(a.created_at || 0);
      if (sortBy === 'coins') return (Number(b.coins) || 0) - (Number(a.coins) || 0);
      if (sortBy === 'login_streak') return (Number(b.login_streak) || 0) - (Number(a.login_streak) || 0);
      if (sortBy === 'win_streak') return (Number(b.win_streak) || 0) - (Number(a.win_streak) || 0);
      if (sortBy === 'trophies') return (Number(b.total_trophies) || 0) - (Number(a.total_trophies) || 0);
      return Date.parse(b.last_active_at || 0) - Date.parse(a.last_active_at || 0);
    });
    return sorted;
  }, [users, search, filterMode, sortBy]);

  const openEditModal = (u) => {
    setEditingUser(u);
    setEditCoins(String(u.coins ?? 0));
    setEditLoginStreak(String(u.login_streak ?? 0));
    setEditWinStreak(String(u.win_streak ?? 0));
    setEditResetBests(false);
    setEditDateMode('');
    setError('');
  };

  const handleSavePlayer = async (e) => {
    e.preventDefault();
    if (!editingUser || savingPlayer) return;

    const coinsVal = Number(editCoins);
    const loginStreakVal = Number(editLoginStreak);
    const winStreakVal = Number(editWinStreak);

    if (!Number.isInteger(coinsVal) || coinsVal < 0 || coinsVal > 50000) {
      setError('Coins must be a whole number from 0 to 50000.');
      return;
    }
    if (!Number.isInteger(loginStreakVal) || loginStreakVal < 0 || loginStreakVal > 10000) {
      setError('Login streak must be a whole number from 0 to 10000.');
      return;
    }
    if (!Number.isInteger(winStreakVal) || winStreakVal < 0 || winStreakVal > 10000) {
      setError('Win streak must be a whole number from 0 to 10000.');
      return;
    }

    setSavingPlayer(true);
    setError('');
    try {
      const { data, error: rpcErr } = await supabase.rpc('admin_update_player', {
        p_target_user_id: editingUser.id,
        p_coins: coinsVal,
        p_login_streak: loginStreakVal,
        p_win_streak: winStreakVal,
        p_reset_bests: editResetBests,
        p_last_login_date_mode: editDateMode || null,
      });
      if (rpcErr || !data?.ok) {
        setError(rpcErr?.message || data?.error || 'Could not save player changes.');
        return;
      }
      setNotice(`Updated @${editingUser.username}.`);
      setEditingUser(null);
      await loadDashboard();
      onWalletChanged?.();
    } catch {
      setError('Network error saving player.');
    } finally {
      setSavingPlayer(false);
    }
  };

  const handleSaveSettings = async (e) => {
    e.preventDefault();
    if (savingSettings) return;
    const bonusNum = Number(dailyBonus);
    if (!Number.isInteger(bonusNum) || bonusNum < 0 || bonusNum > 500) {
      setError('Daily login bonus must be a whole number from 0 to 500.');
      return;
    }

    setSavingSettings(true);
    setError('');
    try {
      const { data, error: rpcErr } = await supabase.rpc('admin_update_settings', {
        p_login_streak_enabled: streakEnabled,
        p_daily_login_bonus: bonusNum,
        p_streak_timezone: streakTimezone,
      });
      if (rpcErr || !data?.ok) {
        setError(rpcErr?.message || data?.error || 'Could not save streak settings.');
        return;
      }
      setNotice('Saved login streak settings.');
      await loadDashboard();
      onWalletChanged?.();
    } catch {
      setError('Network error saving settings.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleCancelRoom = async (code, refund) => {
    if (busyRoomCode) return;
    setBusyRoomCode(code);
    setError('');
    try {
      const { data, error: rpcErr } = await supabase.rpc('admin_cancel_room', {
        p_code: code,
        p_refund: refund,
      });
      if (rpcErr || !data?.ok) {
        setError(rpcErr?.message || data?.error || 'Could not cancel room.');
        return;
      }
      setConfirmRefundCode('');
      setNotice(
        data.refunded
          ? `Cancelled room ${code} and refunded entry fees.`
          : `Cancelled room ${code}.`
      );
      await loadDashboard();
      onWalletChanged?.();
      onRoomsChanged?.();
    } catch {
      setError('Network error cancelling room.');
    } finally {
      setBusyRoomCode('');
    }
  };

  const handleExportCsv = () => {
    const header = [
      'username',
      'email',
      'coins',
      'login_streak',
      'best_login_streak',
      'last_login_date',
      'win_streak',
      'best_win_streak',
      'trophies',
      'wins',
      'days_since_active',
      'days_since_sign_in',
      'last_active_at',
      'last_sign_in_at',
      'created_at',
    ];
    const lines = [
      header.map(csvCell).join(','),
      ...filteredUsers.map((u) =>
        [
          u.username || '',
          u.email || '',
          u.coins ?? '',
          u.login_streak ?? '',
          u.best_login_streak ?? '',
          u.last_login_date || '',
          u.win_streak ?? '',
          u.best_win_streak ?? '',
          u.total_trophies ?? 0,
          u.total_wins ?? 0,
          u.days_since_active ?? '',
          u.days_since_sign_in ?? '',
          u.last_active_at || '',
          u.last_sign_in_at || '',
          u.created_at || '',
        ]
          .map(csvCell)
          .join(',')
      ),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gaming-arena-users-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (lockState === 'loading') {
    return (
      <div className="game-page">
        <div className="lock-card" style={{ borderColor: '#22d3ee', margin: '40px auto' }}>
          <h2 style={{ fontFamily: 'var(--font-pixel)', fontSize: '13px', color: '#22d3ee' }}>
            CHECKING ACCESS...
          </h2>
        </div>
      </div>
    );
  }

  if (lockState === 'signed_out') {
    return (
      <div className="game-page">
        <div className="lock-card" style={{ margin: '40px auto' }}>
          <h2 style={{ fontFamily: 'var(--font-pixel)', fontSize: '13px', color: '#facc15', marginBottom: '12px' }}>
            ADMIN SIGN-IN REQUIRED
          </h2>
          <p style={{ color: '#cbd5e1', fontSize: '19px', marginBottom: '18px' }}>
            Sign in with your admin Google account to manage Gaming Arena.
          </p>
          <button
            type="button"
            className="pixel-btn"
            style={{ '--card-color': '#facc15' }}
            onClick={onSignIn}
          >
            SIGN IN WITH GOOGLE
          </button>
        </div>
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="game-page">
        <div className="lock-card" style={{ borderColor: '#f43f5e', margin: '40px auto' }}>
          <h2 style={{ fontFamily: 'var(--font-pixel)', fontSize: '13px', color: '#f43f5e', marginBottom: '12px' }}>
            ADMIN ACCESS ONLY
          </h2>
          <p style={{ color: '#fecdd3', fontSize: '19px', marginBottom: '18px' }}>
            This account does not have admin permission.
          </p>
          <Link to="/" className="pixel-tab" style={{ display: 'inline-block' }}>
            {'\u2190'} BACK TO ARENA
          </Link>
        </div>
      </div>
    );
  }

  const s = dashboard?.summary || {};
  const tzOptions = TIMEZONE_OPTIONS.includes(streakTimezone)
    ? TIMEZONE_OPTIONS
    : [streakTimezone, ...TIMEZONE_OPTIONS];

  const inputStyle = {
    padding: '10px 12px',
    background: '#0b1021',
    border: '2px solid #334a8a',
    color: '#f8fafc',
    fontFamily: 'var(--font-body)',
    fontSize: '19px',
  };

  return (
    <main className="arena-container" style={{ maxWidth: '1160px' }}>
      <div className="game-page-header" style={{ marginBottom: '16px' }}>
        <Link to="/" className="back-btn">
          {'\u2190'} BACK TO ARENA
        </Link>
        <h1 className="game-page-title" style={{ color: '#facc15' }}>
          ADMIN DASHBOARD
        </h1>
        <button
          type="button"
          className="pixel-tab pixel-tab-sm"
          style={{ borderColor: '#22d3ee', color: '#22d3ee' }}
          onClick={loadDashboard}
          disabled={loading}
        >
          {loading ? 'LOADING...' : 'REFRESH'}
        </button>
      </div>

      {notice && (
        <div
          style={{
            background: '#14532d',
            border: '3px solid #22c55e',
            color: '#bbf7d0',
            padding: '10px 14px',
            marginBottom: '14px',
            fontFamily: 'var(--font-pixel)',
            fontSize: '9px',
            textAlign: 'center',
          }}
        >
          {notice}
        </div>
      )}

      {error && (
        <div
          style={{
            background: '#7f1d1d',
            border: '3px solid #f43f5e',
            color: '#fecdd3',
            padding: '10px 14px',
            marginBottom: '14px',
            fontFamily: 'var(--font-pixel)',
            fontSize: '9px',
            textAlign: 'center',
            lineHeight: 1.5,
          }}
        >
          {error}
        </div>
      )}

      <div className="stats-grid" style={{ marginBottom: '20px' }}>
        <div className="stat-box">
          <div className="stat-label">GOOGLE SIGNUPS</div>
          <div className="stat-value">{s.total_signups ?? '\u2014'}</div>
        </div>
        <div className="stat-box">
          <div className="stat-label">PROFILES READY</div>
          <div className="stat-value" style={{ color: '#22c55e' }}>{s.total_profiles ?? '\u2014'}</div>
        </div>
        <div className="stat-box">
          <div className="stat-label">ACTIVE TODAY</div>
          <div className="stat-value" style={{ color: '#22d3ee' }}>{s.active_today ?? '\u2014'}</div>
        </div>
        <div className="stat-box">
          <div className="stat-label">ACTIVE 7D / 30D</div>
          <div className="stat-value" style={{ color: '#a855f7' }}>
            {s.active_7d ?? '\u2014'} / {s.active_30d ?? '\u2014'}
          </div>
        </div>
        <div className="stat-box">
          <div className="stat-label">OPEN ROOMS</div>
          <div className="stat-value" style={{ color: '#f43f5e' }}>{s.open_rooms ?? '\u2014'}</div>
        </div>
        <div className="stat-box">
          <div className="stat-label">AVG LOGIN STREAK</div>
          <div className="stat-value" style={{ color: '#facc15' }}>
            {s.avg_login_streak ?? '\u2014'}d
          </div>
        </div>
        <div className="stat-box">
          <div className="stat-label">TOTAL COINS</div>
          <div className="stat-value">{Number(s.total_coins || 0).toLocaleString()}</div>
        </div>
      </div>

      <div className="filter-bar" style={{ marginBottom: '16px' }}>
        <button
          type="button"
          className={`pixel-tab ${tab === 'users' ? 'active' : ''}`}
          onClick={() => setTab('users')}
        >
          USERS ({users.length})
        </button>
        <button
          type="button"
          className={`pixel-tab ${tab === 'settings' ? 'active' : ''}`}
          onClick={() => setTab('settings')}
        >
          STREAK SETTINGS
        </button>
        <button
          type="button"
          className={`pixel-tab ${tab === 'rooms' ? 'active' : ''}`}
          onClick={() => setTab('rooms')}
        >
          OPEN ROOMS ({rooms.length})
        </button>
      </div>

      {tab === 'users' && (
        <section
          style={{
            background: '#131b36',
            border: '3px solid #263566',
            padding: '16px',
          }}
        >
          <div
            style={{
              display: 'flex',
              gap: '10px',
              flexWrap: 'wrap',
              alignItems: 'center',
              marginBottom: '14px',
            }}
          >
            <input
              type="text"
              placeholder="Search username or email..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ ...inputStyle, flex: 1, minWidth: '200px' }}
            />
            <select
              value={filterMode}
              onChange={(e) => setFilterMode(e.target.value)}
              style={inputStyle}
            >
              <option value="all">All Users</option>
              <option value="active_24h">Active 24h</option>
              <option value="active_7d">Active 7d</option>
              <option value="inactive_7d">Inactive 7d+</option>
              <option value="no_username">No Username Yet</option>
            </select>
            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              style={inputStyle}
            >
              <option value="last_active">Sort: Last Active</option>
              <option value="joined">Sort: Joined Date</option>
              <option value="coins">Sort: Coins</option>
              <option value="login_streak">Sort: Login Streak</option>
              <option value="win_streak">Sort: Win Streak</option>
              <option value="trophies">Sort: Trophies</option>
            </select>
            <button
              type="button"
              className="pixel-tab pixel-tab-sm"
              style={{ borderColor: '#22c55e', color: '#22c55e' }}
              onClick={handleExportCsv}
              disabled={filteredUsers.length === 0}
            >
              EXPORT CSV
            </button>
          </div>

          {loading && !dashboard ? (
            <p style={{ color: '#94a3b8', fontFamily: 'var(--font-pixel)', fontSize: '10px', textAlign: 'center', padding: '24px 0' }}>
              LOADING USERS...
            </p>
          ) : filteredUsers.length === 0 ? (
            <p style={{ color: '#94a3b8', fontSize: '20px', textAlign: 'center', padding: '20px 0' }}>
              No matching users found.
            </p>
          ) : (
            <div className="table-scroll">
              <table className="coin-table">
                <thead>
                  <tr>
                    <th>USERNAME</th>
                    <th>EMAIL</th>
                    <th>COINS</th>
                    <th>LOGIN STREAK</th>
                    <th>WIN STREAK</th>
                    <th>TROPHIES</th>
                    <th>LAST ACTIVE</th>
                    <th>JOINED</th>
                    <th>ACTION</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredUsers.map((u) => (
                    <tr key={u.id}>
                      <td>
                        {u.username ? `@${u.username}` : '(pending)'}
                        {u.is_admin ? ' \u2605' : ''}
                      </td>
                      <td>{u.email || '\u2014'}</td>
                      <td>{u.coins ?? '\u2014'}</td>
                      <td>
                        {u.username
                          ? `${u.login_streak ?? 0}d (best ${u.best_login_streak ?? 0}d)`
                          : '\u2014'}
                      </td>
                      <td>
                        {u.username
                          ? `${u.win_streak ?? 0} (best ${u.best_win_streak ?? 0})`
                          : '\u2014'}
                      </td>
                      <td>{u.total_trophies ?? 0}</td>
                      <td>
                        <div>{formatDays(u.days_since_active)}</div>
                        <div style={{ fontSize: '13px', color: '#94a3b8' }}>
                          sign-in: {formatDays(u.days_since_sign_in)}
                        </div>
                      </td>
                      <td>{formatDateTime(u.created_at)}</td>
                      <td>
                        {u.username ? (
                          <button
                            type="button"
                            className="pixel-tab pixel-tab-sm"
                            style={{ borderColor: '#facc15', color: '#facc15' }}
                            onClick={() => openEditModal(u)}
                          >
                            MANAGE
                          </button>
                        ) : (
                          <span style={{ color: '#64748b', fontSize: '14px' }}>No profile</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {tab === 'settings' && (
        <form
          onSubmit={handleSaveSettings}
          style={{
            maxWidth: '560px',
            margin: '0 auto',
            background: '#131b36',
            border: '3px solid #facc15',
            padding: '20px',
            display: 'flex',
            flexDirection: 'column',
            gap: '16px',
          }}
        >
          <h2 style={{ fontFamily: 'var(--font-pixel)', fontSize: '12px', color: '#facc15' }}>
            DAILY LOGIN STREAK SETTINGS
          </h2>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
            <span style={{ color: '#e2e8f0', fontSize: '20px' }}>Login Streak Tracking</span>
            <button
              type="button"
              className={`pixel-tab pixel-tab-sm ${streakEnabled ? 'active' : ''}`}
              onClick={() => setStreakEnabled((v) => !v)}
            >
              {streakEnabled ? 'ON' : 'OFF'}
            </button>
          </div>

          <label style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <span style={{ color: '#e2e8f0', fontSize: '20px' }}>
              Daily Login Bonus (coins, 0–500)
            </span>
            <span style={{ color: '#94a3b8', fontSize: '16px' }}>
              0 = track streak only. Set e.g. 25 or 50 to reward players once each new day they visit.
            </span>
            <input
              type="number"
              min={0}
              max={500}
              step={1}
              value={dailyBonus}
              onChange={(e) => setDailyBonus(e.target.value)}
              style={inputStyle}
            />
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
            <span style={{ color: '#e2e8f0', fontSize: '20px' }}>
              Day Reset Timezone
            </span>
            <select
              value={streakTimezone}
              onChange={(e) => setStreakTimezone(e.target.value)}
              style={inputStyle}
            >
              {tzOptions.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
          </label>

          <button
            type="submit"
            className="pixel-btn"
            style={{ '--card-color': '#22c55e' }}
            disabled={savingSettings}
          >
            {savingSettings ? 'SAVING...' : 'SAVE SETTINGS'}
          </button>
        </form>
      )}

      {tab === 'rooms' && (
        <section
          style={{
            background: '#131b36',
            border: '3px solid #263566',
            padding: '16px',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}
        >
          {rooms.length === 0 ? (
            <p style={{ color: '#94a3b8', fontSize: '20px', textAlign: 'center', padding: '18px 0' }}>
              No waiting or live multiplayer rooms right now.
            </p>
          ) : (
            rooms.map((r) => {
              const names = (Array.isArray(r.players) ? r.players : [])
                .map((p) => `@${p.username || 'player'}`)
                .join(' vs ');
              const isBusy = busyRoomCode === r.code;
              const isPlaying = r.status === 'playing';
              return (
                <div
                  key={r.code}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: '10px',
                    background: '#0b1021',
                    border: `2px solid ${isPlaying ? '#22d3ee' : '#facc15'}`,
                    padding: '12px 14px',
                  }}
                >
                  <div>
                    <div style={{ fontFamily: 'var(--font-pixel)', fontSize: '10px', color: isPlaying ? '#22d3ee' : '#facc15' }}>
                      {r.game_id.toUpperCase()} {'\u2022'} {r.code} {'\u2022'} {r.status.toUpperCase()}
                    </div>
                    <div style={{ color: '#e2e8f0', fontSize: '18px', marginTop: '4px' }}>
                      {names || 'No players'} {'\u2022'} {r.entry_cost} coins {'\u2022'} {r.is_public ? 'Public' : 'Private'}
                    </div>
                    <div style={{ color: '#94a3b8', fontSize: '15px' }}>
                      Updated: {formatDateTime(r.updated_at)}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      className="pixel-tab pixel-tab-sm"
                      style={{ borderColor: '#f43f5e', color: '#fecdd3' }}
                      disabled={isBusy}
                      onClick={() => handleCancelRoom(r.code, false)}
                    >
                      {isBusy ? 'WORKING...' : 'CANCEL'}
                    </button>
                    {isPlaying && (
                      confirmRefundCode === r.code ? (
                        <button
                          type="button"
                          className="pixel-tab pixel-tab-sm"
                          style={{ borderColor: '#22c55e', color: '#bbf7d0', background: '#14532d' }}
                          disabled={isBusy}
                          onClick={() => handleCancelRoom(r.code, true)}
                        >
                          CONFIRM REFUND
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="pixel-tab pixel-tab-sm"
                          style={{ borderColor: '#facc15', color: '#facc15' }}
                          disabled={isBusy}
                          onClick={() => setConfirmRefundCode(r.code)}
                        >
                          CANCEL + REFUND
                        </button>
                      )
                    )}
                  </div>
                </div>
              );
            })
          )}
        </section>
      )}

      {editingUser && (
        <div className="modal-backdrop" onClick={() => setEditingUser(null)}>
          <form
            className="modal-panel"
            style={{ '--modal-color': '#facc15', maxWidth: '480px', display: 'flex', flexDirection: 'column', gap: '12px' }}
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSavePlayer}
          >
            <button
              type="button"
              className="modal-close-btn"
              aria-label="Close editor"
              onClick={() => setEditingUser(null)}
            >
              {'\u2715'}
            </button>
            <h2 className="modal-title">MANAGE @{editingUser.username}</h2>
            <p style={{ color: '#94a3b8', fontSize: '17px', marginTop: '-6px' }}>
              {editingUser.email}
            </p>

            <label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <span style={{ color: '#e2e8f0', fontSize: '19px' }}>Coins (0–50000)</span>
              <input
                type="number"
                min={0}
                max={50000}
                value={editCoins}
                onChange={(e) => setEditCoins(e.target.value)}
                style={inputStyle}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <span style={{ color: '#e2e8f0', fontSize: '19px' }}>
                Login Streak (current best: {editingUser.best_login_streak ?? 0}d)
              </span>
              <input
                type="number"
                min={0}
                max={10000}
                value={editLoginStreak}
                onChange={(e) => setEditLoginStreak(e.target.value)}
                style={inputStyle}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <span style={{ color: '#e2e8f0', fontSize: '19px' }}>
                Win Streak (current best: {editingUser.best_win_streak ?? 0})
              </span>
              <input
                type="number"
                min={0}
                max={10000}
                value={editWinStreak}
                onChange={(e) => setEditWinStreak(e.target.value)}
                style={inputStyle}
              />
            </label>

            <label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <span style={{ color: '#e2e8f0', fontSize: '19px' }}>
                Last Login Date ({editingUser.last_login_date || 'none'})
              </span>
              <select
                value={editDateMode}
                onChange={(e) => setEditDateMode(e.target.value)}
                style={inputStyle}
              >
                <option value="">Keep current date</option>
                <option value="today">Set to today</option>
                <option value="yesterday">Set to yesterday (next visit +1)</option>
                <option value="clear">Clear (next visit starts at 1)</option>
              </select>
            </label>

            <label style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#cbd5e1', fontSize: '18px' }}>
              <input
                type="checkbox"
                checked={editResetBests}
                onChange={(e) => setEditResetBests(e.target.checked)}
              />
              Also overwrite best streaks with the values above
            </label>

            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', marginTop: '6px' }}>
              <button
                type="submit"
                className="pixel-btn"
                style={{ flex: 1, '--card-color': '#22c55e' }}
                disabled={savingPlayer}
              >
                {savingPlayer ? 'SAVING...' : 'SAVE CHANGES'}
              </button>
              <button
                type="button"
                className="pixel-tab"
                onClick={() => setEditingUser(null)}
              >
                CANCEL
              </button>
            </div>
          </form>
        </div>
      )}
    </main>
  );
}