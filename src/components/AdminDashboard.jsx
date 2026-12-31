import { useState, useEffect, useCallback, useMemo } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../supabaseClient';
import { getIstDateKey } from '../dailyTime';

const PAGE_SIZE = 50;

const GAME_LABELS = {
  snake: 'Snake',
  '2048': '2048',
  minesweeper: 'Minesweeper',
  sudoku: 'Sudoku',
  solitaire: 'Solitaire',
  wordle: 'Wordle',
  'path-to-doom': 'Path to Doom',
  ludo: 'Ludo',
  'dots-and-boxes': 'Dots & Boxes',
  chess: 'Chess',
};

const METRICS_WINDOWS = [7, 14, 30];

const TIMEZONE_OPTIONS = [
  'Asia/Kolkata',
  'UTC',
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

function mapAdminError(code, fallback) {
  const map = {
    cannot_ban_admin: 'Admins cannot be banned.',
    cannot_ban_self: 'You cannot ban your own account.',
    invalid_term_chars: 'Use only letters, numbers, dots, dashes, or underscores.',
    exact_term_length: 'Exact match words must be 2 to 20 characters.',
    contains_term_length: 'Contains rules must be 3 to 20 characters.',
    invalid_match_type: 'Choose Exact or Contains.',
    bonus_out_of_range: 'Daily bonus must be 0 to 500 coins.',
    invalid_timezone: 'Invalid timezone selected.',
    coins_out_of_range: 'Coins must be 0 to 50000.',
    login_streak_out_of_range: 'Login streak must be 0 to 10000.',
    win_streak_out_of_range: 'Win streak must be 0 to 10000.',
  };
  return map[code] || fallback;
}

export default function AdminDashboard({
  isAdmin,
  lockState,
  onSignIn,
  onWalletChanged,
  onRoomsChanged,
}) {
  const [tab, setTab] = useState('users'); // 'users' | 'metrics' | 'blocked' | 'settings' | 'rooms'
  const [loadingManual, setLoadingManual] = useState(false);
  const [loadedKey, setLoadedKey] = useState(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [dashboard, setDashboard] = useState(null);

  // User list controls (server-side search + pagination)
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [pageOffset, setPageOffset] = useState(0);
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

  // Ban modal state
  const [banTarget, setBanTarget] = useState(null);
  const [banReason, setBanReason] = useState('');
  const [savingBan, setSavingBan] = useState(false);

  // Blocked usernames form state
  const [blockTerm, setBlockTerm] = useState('');
  const [blockType, setBlockType] = useState('exact');
  const [blockReason, setBlockReason] = useState('');
  const [savingBlock, setSavingBlock] = useState(false);

  // Global streak settings form state
  const [streakEnabled, setStreakEnabled] = useState(true);
  const [dailyBonus, setDailyBonus] = useState('0');
  const [streakTimezone, setStreakTimezone] = useState('Asia/Kolkata');
  const [savingSettings, setSavingSettings] = useState(false);

  // Room management state
  const [busyRoomCode, setBusyRoomCode] = useState('');
  const [confirmRefundCode, setConfirmRefundCode] = useState('');

  // Usage metrics state (lazy-loaded on Metrics tab)
  const [metricsDays, setMetricsDays] = useState(14);
  const [metricsChartKey, setMetricsChartKey] = useState('total_matches'); // 'dau' | 'total_matches' | 'signups'
  const [metrics, setMetrics] = useState(null);
  const [metricsLoadedKey, setMetricsLoadedKey] = useState(null);
  const [metricsLoadingManual, setMetricsLoadingManual] = useState(false);
  const [metricsError, setMetricsError] = useState('');

  const shouldLoad = Boolean(supabase && lockState === 'ready' && isAdmin);
  const trimmedSearch = debouncedSearch.trim();
  const requestKey = `${pageOffset}:${trimmedSearch}`;
  const loading = shouldLoad && (loadingManual || loadedKey !== requestKey);

  const shouldLoadMetrics = Boolean(shouldLoad && tab === 'metrics');
  const metricsRequestKey = `${metricsDays}`;
  const metricsLoading =
    shouldLoadMetrics && (metricsLoadingManual || metricsLoadedKey !== metricsRequestKey);

  useEffect(() => {
    const id = setTimeout(() => {
      setDebouncedSearch(search);
      setPageOffset(0);
    }, 300);
    return () => clearTimeout(id);
  }, [search]);

  const loadDashboard = useCallback(async (opts = {}) => {
    if (!supabase || !isAdmin) return;
    const targetOffset = opts.offset ?? pageOffset;
    const targetSearch = String(opts.query ?? trimmedSearch).trim();
    const targetKey = `${targetOffset}:${targetSearch}`;

    setLoadingManual(true);
    setError('');
    try {
      const { data, error: qErr } = await supabase.rpc('admin_get_dashboard', {
        p_limit: PAGE_SIZE,
        p_offset: targetOffset,
        p_search: targetSearch || null,
      });
      if (qErr || !data?.ok) {
        setError(qErr?.message || 'Could not load admin dashboard.');
        return;
      }
      setDashboard(data);
      if (data.settings) {
        setStreakEnabled(Boolean(data.settings.login_streak_enabled));
        setDailyBonus(String(data.settings.daily_login_bonus ?? 0));
        setStreakTimezone(data.settings.streak_timezone || 'Asia/Kolkata');
      }
    } catch {
      setError('Network error loading admin dashboard.');
    } finally {
      setLoadedKey(targetKey);
      setLoadingManual(false);
    }
  }, [isAdmin, pageOffset, trimmedSearch]);

  useEffect(() => {
    if (!shouldLoad) return undefined;
    let cancelled = false;

    async function runLoad() {
      try {
        const { data, error: qErr } = await supabase.rpc('admin_get_dashboard', {
          p_limit: PAGE_SIZE,
          p_offset: pageOffset,
          p_search: trimmedSearch || null,
        });
        if (cancelled) return;
        if (qErr || !data?.ok) {
          setError(qErr?.message || 'Could not load admin dashboard.');
          return;
        }
        setError('');
        setDashboard(data);
        if (data.settings) {
          setStreakEnabled(Boolean(data.settings.login_streak_enabled));
          setDailyBonus(String(data.settings.daily_login_bonus ?? 0));
          setStreakTimezone(data.settings.streak_timezone || 'Asia/Kolkata');
        }
      } catch {
        if (!cancelled) setError('Network error loading admin dashboard.');
      } finally {
        if (!cancelled) setLoadedKey(requestKey);
      }
    }

    runLoad();
    return () => {
      cancelled = true;
    };
  }, [shouldLoad, pageOffset, trimmedSearch, requestKey]);

  const loadMetrics = useCallback(async (opts = {}) => {
    if (!supabase || !isAdmin) return;
    const targetDays = opts.days ?? metricsDays;
    const targetKey = `${targetDays}`;
    setMetricsLoadingManual(true);
    setMetricsError('');
    try {
      const { data, error: qErr } = await supabase.rpc('admin_get_usage_metrics', {
        p_days: targetDays,
      });
      if (qErr || !data?.ok) {
        setMetricsError(qErr?.message || 'Could not load usage metrics.');
        return;
      }
      setMetrics(data);
    } catch {
      setMetricsError('Network error loading usage metrics.');
    } finally {
      setMetricsLoadedKey(targetKey);
      setMetricsLoadingManual(false);
    }
  }, [isAdmin, metricsDays]);

  useEffect(() => {
    if (!shouldLoadMetrics) return undefined;
    let cancelled = false;

    async function runLoadMetrics() {
      try {
        const { data, error: qErr } = await supabase.rpc('admin_get_usage_metrics', {
          p_days: metricsDays,
        });
        if (cancelled) return;
        if (qErr || !data?.ok) {
          setMetricsError(qErr?.message || 'Could not load usage metrics.');
          return;
        }
        setMetricsError('');
        setMetrics(data);
      } catch {
        if (!cancelled) setMetricsError('Network error loading usage metrics.');
      } finally {
        if (!cancelled) setMetricsLoadedKey(metricsRequestKey);
      }
    }

    runLoadMetrics();
    return () => {
      cancelled = true;
    };
  }, [shouldLoadMetrics, metricsDays, metricsRequestKey]);

  const handleExportMetricsCsv = () => {
    if (!metrics) return;
    const lines = [];
    lines.push([`Gaming Arena Usage Metrics (${metrics.days}d, TZ: ${metrics.timezone || 'Asia/Kolkata'})`].map(csvCell).join(','));
    lines.push('');
    lines.push(['PER-GAME BREAKDOWN'].map(csvCell).join(','));
    lines.push(
      ['game_id', 'total_matches', 'solo_bot_matches', 'local_pvp_matches', 'solo_wins', 'solo_losses', 'solo_win_rate_pct', 'online_matches', 'online_draws', 'unique_players', 'coins_wagered', 'coins_paid', 'net_coins', 'all_time_trophies']
        .map(csvCell)
        .join(',')
    );
    (metrics.by_game || []).forEach((g) => {
      lines.push(
        [
          g.game_id,
          g.total_matches ?? 0,
          g.solo_matches ?? 0,
          g.local_pvp_matches ?? 0,
          g.solo_wins ?? 0,
          g.solo_losses ?? 0,
          g.solo_win_rate ?? '',
          g.online_matches ?? 0,
          g.online_draws ?? 0,
          g.unique_players ?? 0,
          g.coins_wagered ?? 0,
          g.coins_paid ?? 0,
          g.net_coins ?? 0,
          g.all_time_trophies ?? 0,
        ]
          .map(csvCell)
          .join(',')
      );
    });
    lines.push('');
    lines.push(['DAILY ACTIVITY'].map(csvCell).join(','));
    lines.push(['date', 'dau', 'total_matches', 'solo_matches', 'online_matches', 'signups', 'wagered', 'payout'].map(csvCell).join(','));
    (metrics.daily_series || []).forEach((d) => {
      lines.push(
        [d.date, d.dau ?? 0, d.total_matches ?? 0, d.solo_matches ?? 0, d.online_matches ?? 0, d.signups ?? 0, d.wagered ?? 0, d.payout ?? 0]
          .map(csvCell)
          .join(',')
      );
    });
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gaming-arena-metrics-${metrics.days}d-${getIstDateKey()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  useEffect(() => {
    if (!editingUser && !banTarget) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        setEditingUser(null);
        setBanTarget(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [editingUser, banTarget]);

  useEffect(() => {
    if (!notice) return undefined;
    const id = setTimeout(() => setNotice(''), 4500);
    return () => clearTimeout(id);
  }, [notice]);

  const users = useMemo(
    () => (Array.isArray(dashboard?.users) ? dashboard.users : []),
    [dashboard]
  );

  const usersPagination = dashboard?.users_pagination || {
    total: users.length,
    limit: PAGE_SIZE,
    offset: pageOffset,
    has_more: false,
  };

  const rooms = useMemo(
    () => (Array.isArray(dashboard?.rooms) ? dashboard.rooms : []),
    [dashboard]
  );

  const blockedNames = useMemo(
    () => (Array.isArray(dashboard?.blocked_usernames) ? dashboard.blocked_usernames : []),
    [dashboard]
  );

  const filteredUsers = useMemo(() => {
    const list = users.filter((u) => {
      if (filterMode === 'active_24h') {
        return u.days_since_active !== null && Number(u.days_since_active) <= 1;
      }
      if (filterMode === 'active_7d') {
        return u.days_since_active !== null && Number(u.days_since_active) <= 7;
      }
      if (filterMode === 'inactive_7d') {
        return u.days_since_active === null || Number(u.days_since_active) > 7;
      }
      if (filterMode === 'banned') {
        return Boolean(u.is_banned);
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
  }, [users, filterMode, sortBy]);

  const matchingExistingUsers = useCallback(
    (rule) => {
      const term = String(rule.username_lower || '').toLowerCase();
      return users.filter((u) => {
        if (!u.username) return false;
        const name = u.username.toLowerCase();
        return rule.match_type === 'contains' ? name.includes(term) : name === term;
      });
    },
    [users]
  );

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
        setError(mapAdminError(data?.error, rpcErr?.message || 'Could not save player changes.'));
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

  const handleConfirmBan = async (e) => {
    e.preventDefault();
    if (!banTarget || savingBan) return;
    setSavingBan(true);
    setError('');
    try {
      const { data, error: rpcErr } = await supabase.rpc('admin_set_ban', {
        p_target_user_id: banTarget.id,
        p_banned: true,
        p_reason: banReason.trim() || null,
      });
      if (rpcErr || !data?.ok) {
        setError(mapAdminError(data?.error, rpcErr?.message || 'Could not ban user.'));
        return;
      }
      const label = banTarget.username ? `@${banTarget.username}` : banTarget.email;
      const extra = data.cancelled_waiting_rooms
        ? ` (cancelled ${data.cancelled_waiting_rooms} waiting room${data.cancelled_waiting_rooms === 1 ? '' : 's'})`
        : '';
      setNotice(`Banned ${label}${extra}.`);
      setBanTarget(null);
      setBanReason('');
      await loadDashboard();
      onRoomsChanged?.();
    } catch {
      setError('Network error banning user.');
    } finally {
      setSavingBan(false);
    }
  };

  const handleUnban = async (u) => {
    if (savingBan) return;
    setSavingBan(true);
    setError('');
    try {
      const { data, error: rpcErr } = await supabase.rpc('admin_set_ban', {
        p_target_user_id: u.id,
        p_banned: false,
        p_reason: null,
      });
      if (rpcErr || !data?.ok) {
        setError(mapAdminError(data?.error, rpcErr?.message || 'Could not unban user.'));
        return;
      }
      const label = u.username ? `@${u.username}` : u.email;
      setNotice(`Unbanned ${label}.`);
      await loadDashboard();
    } catch {
      setError('Network error unbanning user.');
    } finally {
      setSavingBan(false);
    }
  };

  const handleAddBlocked = async (e) => {
    e.preventDefault();
    if (savingBlock) return;
    const clean = blockTerm.trim().toLowerCase();
    if (!clean) {
      setError('Enter a username or word to block.');
      return;
    }
    setSavingBlock(true);
    setError('');
    try {
      const { data, error: rpcErr } = await supabase.rpc('admin_add_blocked_username', {
        p_term: clean,
        p_match_type: blockType,
        p_reason: blockReason.trim() || null,
      });
      if (rpcErr || !data?.ok) {
        setError(mapAdminError(data?.error, rpcErr?.message || 'Could not add rule.'));
        return;
      }
      setNotice(`Added blocked rule "${data.username_lower}" (${data.match_type}).`);
      setBlockTerm('');
      setBlockReason('');
      await loadDashboard();
    } catch {
      setError('Network error adding blocked rule.');
    } finally {
      setSavingBlock(false);
    }
  };

  const handleRemoveBlocked = async (term) => {
    if (savingBlock) return;
    setSavingBlock(true);
    setError('');
    try {
      const { data, error: rpcErr } = await supabase.rpc('admin_remove_blocked_username', {
        p_term: term,
      });
      if (rpcErr || !data?.ok) {
        setError(mapAdminError(data?.error, rpcErr?.message || 'Could not remove rule.'));
        return;
      }
      setNotice(`Removed blocked rule "${term}".`);
      await loadDashboard();
    } catch {
      setError('Network error removing rule.');
    } finally {
      setSavingBlock(false);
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
        setError(mapAdminError(data?.error, rpcErr?.message || 'Could not save streak settings.'));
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
      'is_banned',
      'banned_reason',
      'coins',
      'login_streak',
      'login_streak_status',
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
          u.is_banned ? 'true' : 'false',
          u.banned_reason || '',
          u.coins ?? '',
          u.login_streak ?? '',
          u.login_streak_status || '',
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
    a.download = `gaming-arena-users-page-${Math.floor(pageOffset / PAGE_SIZE) + 1}-${getIstDateKey()}.csv`;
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

  if (lockState === 'banned' || !isAdmin) {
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

  const totalMatching = Number(usersPagination.total ?? users.length);
  const currentStart = totalMatching === 0 ? 0 : pageOffset + 1;
  const currentEnd = Math.min(totalMatching, pageOffset + users.length);
  const hasPrev = pageOffset > 0;
  const hasNext = Boolean(usersPagination.has_more);

  const inputStyle = {
    padding: '10px 12px',
    background: '#0b1021',
    border: '2px solid #334a8a',
    color: '#f8fafc',
    fontFamily: 'var(--font-body)',
    fontSize: '19px',
  };

  const streakBadge = (status) => {
    if (status === 'active') return { color: '#22c55e', label: 'active today' };
    if (status === 'at_risk') return { color: '#facc15', label: 'due today' };
    if (status === 'missed') return { color: '#f43f5e', label: 'missed (resets to 1)' };
    return null;
  };

  return (
    <main className="arena-container" style={{ maxWidth: '1200px' }}>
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
          onClick={() => (tab === 'metrics' ? loadMetrics() : loadDashboard())}
          disabled={tab === 'metrics' ? metricsLoading : loading}
        >
          {(tab === 'metrics' ? metricsLoading : loading) ? 'LOADING...' : 'REFRESH'}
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
          <div className="stat-label">BANNED / BLOCKED</div>
          <div className="stat-value" style={{ color: '#f43f5e' }}>
            {s.banned_users ?? 0} / {s.blocked_usernames ?? 0}
          </div>
        </div>
        <div className="stat-box">
          <div className="stat-label">OPEN ROOMS</div>
          <div className="stat-value" style={{ color: '#fb923c' }}>{s.open_rooms ?? '\u2014'}</div>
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
          USERS ({totalMatching})
        </button>
        <button
          type="button"
          className={`pixel-tab ${tab === 'metrics' ? 'active' : ''}`}
          onClick={() => setTab('metrics')}
        >
          METRICS
        </button>
        <button
          type="button"
          className={`pixel-tab ${tab === 'blocked' ? 'active' : ''}`}
          onClick={() => setTab('blocked')}
        >
          BLOCKED NAMES ({blockedNames.length})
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
              placeholder="Search username or email (server)..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ ...inputStyle, flex: 1, minWidth: '200px' }}
            />
            <select
              value={filterMode}
              onChange={(e) => setFilterMode(e.target.value)}
              style={inputStyle}
            >
              <option value="all">Page Filter: All</option>
              <option value="active_24h">Active 24h</option>
              <option value="active_7d">Active 7d</option>
              <option value="inactive_7d">Inactive 7d+</option>
              <option value="banned">Banned</option>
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
            <>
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
                      <th>ACTIONS</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredUsers.map((u) => {
                      const sb = streakBadge(u.login_streak_status);
                      return (
                        <tr key={u.id}>
                          <td>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                              <span>
                                {u.username ? `@${u.username}` : '(pending)'}
                                {u.is_admin ? ' \u2605' : ''}
                              </span>
                              {u.is_banned && (
                                <span
                                  style={{
                                    background: '#7f1d1d',
                                    border: '1px solid #f43f5e',
                                    color: '#fecdd3',
                                    fontFamily: 'var(--font-pixel)',
                                    fontSize: '7px',
                                    padding: '2px 4px',
                                  }}
                                >
                                  BANNED
                                </span>
                              )}
                            </div>
                            {u.is_banned && u.banned_reason && (
                              <div style={{ fontSize: '13px', color: '#fda4af' }}>
                                {u.banned_reason}
                              </div>
                            )}
                          </td>
                          <td>{u.email || '\u2014'}</td>
                          <td>{u.coins ?? '\u2014'}</td>
                          <td>
                            {u.username ? (
                              <>
                                <div>
                                  {u.login_streak ?? 0}d (best {u.best_login_streak ?? 0}d)
                                </div>
                                {sb && (
                                  <div style={{ fontSize: '13px', color: sb.color }}>
                                    {sb.label}
                                  </div>
                                )}
                              </>
                            ) : (
                              '\u2014'
                            )}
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
                            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                              {u.username && (
                                <button
                                  type="button"
                                  className="pixel-tab pixel-tab-sm"
                                  style={{ borderColor: '#facc15', color: '#facc15' }}
                                  onClick={() => openEditModal(u)}
                                >
                                  MANAGE
                                </button>
                              )}
                              {!u.is_admin && (
                                u.is_banned ? (
                                  <button
                                    type="button"
                                    className="pixel-tab pixel-tab-sm"
                                    style={{ borderColor: '#22c55e', color: '#22c55e' }}
                                    disabled={savingBan}
                                    onClick={() => handleUnban(u)}
                                  >
                                    UNBAN
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    className="pixel-tab pixel-tab-sm"
                                    style={{ borderColor: '#f43f5e', color: '#fecdd3' }}
                                    disabled={savingBan}
                                    onClick={() => {
                                      setBanTarget(u);
                                      setBanReason('');
                                      setError('');
                                    }}
                                  >
                                    BAN
                                  </button>
                                )
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: '10px',
                  marginTop: '14px',
                }}
              >
                <span style={{ color: '#94a3b8', fontSize: '17px' }}>
                  Showing {currentStart}&ndash;{currentEnd} of {totalMatching} users
                </span>
                <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                  <button
                    type="button"
                    className="pixel-tab pixel-tab-sm"
                    disabled={!hasPrev || loading}
                    onClick={() => setPageOffset((prev) => Math.max(0, prev - PAGE_SIZE))}
                  >
                    {'\u2190'} PREV
                  </button>
                  <button
                    type="button"
                    className="pixel-tab pixel-tab-sm"
                    disabled={!hasNext || loading}
                    onClick={() => setPageOffset((prev) => prev + PAGE_SIZE)}
                  >
                    NEXT {'\u2192'}
                  </button>
                </div>
              </div>

              <p style={{ color: '#94a3b8', fontSize: '16px', marginTop: '10px' }}>
                Note: Missing 1 full calendar day resets a player&apos;s login streak to 1 (not 0) on their next visit; win streak only resets on a loss. Filter/sort/CSV apply to the current page.
              </p>
            </>
          )}
        </section>
      )}

      {tab === 'metrics' && (
        <section
          style={{
            background: '#131b36',
            border: '3px solid #22d3ee',
            padding: '16px',
            display: 'flex',
            flexDirection: 'column',
            gap: '18px',
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: '10px',
            }}
          >
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
              <span style={{ fontFamily: 'var(--font-pixel)', fontSize: '9px', color: '#22d3ee' }}>
                WINDOW:
              </span>
              {METRICS_WINDOWS.map((d) => (
                <button
                  key={d}
                  type="button"
                  className={`pixel-tab pixel-tab-sm ${metricsDays === d ? 'active' : ''}`}
                  onClick={() => setMetricsDays(d)}
                  disabled={metricsLoading}
                >
                  {d}D
                </button>
              ))}
              {metrics?.timezone && (
                <span style={{ color: '#94a3b8', fontSize: '15px' }}>
                  TZ: {metrics.timezone}
                </span>
              )}
            </div>
            <button
              type="button"
              className="pixel-tab pixel-tab-sm"
              style={{ borderColor: '#22c55e', color: '#22c55e' }}
              onClick={handleExportMetricsCsv}
              disabled={!metrics}
            >
              EXPORT CSV
            </button>
          </div>

          {metricsError && (
            <div
              style={{
                background: '#7f1d1d',
                border: '2px solid #f43f5e',
                color: '#fecdd3',
                padding: '10px 12px',
                fontFamily: 'var(--font-pixel)',
                fontSize: '9px',
                textAlign: 'center',
              }}
            >
              {metricsError}
            </div>
          )}

          {metricsLoading && !metrics ? (
            <p style={{ color: '#94a3b8', fontFamily: 'var(--font-pixel)', fontSize: '10px', textAlign: 'center', padding: '24px 0' }}>
              LOADING USAGE METRICS...
            </p>
          ) : metrics ? (
            <>
              {(() => {
                const ret = metrics.retention || {};
                const econ = metrics.economy || {};
                const ob = metrics.online_breakdown || {};
                const outcomes = ob.outcomes || {};
                const cats = ob.chess_categories || {};
                const series = Array.isArray(metrics.daily_series) ? metrics.daily_series : [];
                const chartMax = Math.max(
                  1,
                  ...series.map((row) => Number(row[metricsChartKey]) || 0)
                );
                const chartColor =
                  metricsChartKey === 'dau'
                    ? '#22d3ee'
                    : metricsChartKey === 'signups'
                      ? '#22c55e'
                      : '#facc15';
                const chartSum = series.reduce(
                  (acc, row) => acc + (Number(row[metricsChartKey]) || 0),
                  0
                );
                const netSink = Number(econ.net_coin_sink) || 0;

                return (
                  <>
                    <div className="stats-grid">
                      <div className="stat-box">
                        <div className="stat-label">DAU / WAU</div>
                        <div className="stat-value" style={{ color: '#22d3ee' }}>
                          {ret.dau_wau_ratio ?? 0}%
                        </div>
                        <div style={{ fontSize: '13px', color: '#94a3b8', marginTop: '2px' }}>
                          {ret.dau ?? 0} of {ret.wau ?? 0}
                        </div>
                      </div>
                      <div className="stat-box">
                        <div className="stat-label">DAU / MAU</div>
                        <div className="stat-value" style={{ color: '#a855f7' }}>
                          {ret.dau_mau_ratio ?? 0}%
                        </div>
                        <div style={{ fontSize: '13px', color: '#94a3b8', marginTop: '2px' }}>
                          {ret.dau ?? 0} of {ret.mau ?? 0}
                        </div>
                      </div>
                      <div className="stat-box">
                        <div className="stat-label">RETURNING 7D</div>
                        <div className="stat-value" style={{ color: '#22c55e' }}>
                          {ret.returning_7d ?? 0}
                        </div>
                        <div style={{ fontSize: '13px', color: '#94a3b8', marginTop: '2px' }}>
                          +{ret.new_signups ?? 0} signups ({metrics.days}d)
                        </div>
                      </div>
                      <div className="stat-box">
                        <div className="stat-label">MATCHES ({metrics.days}D)</div>
                        <div className="stat-value" style={{ color: '#facc15' }}>
                          {Number(econ.total_matches || 0).toLocaleString()}
                        </div>
                        <div style={{ fontSize: '13px', color: '#94a3b8', marginTop: '2px' }}>
                          {econ.solo_matches ?? 0} solo/bot {'\u2022'} {econ.online_matches ?? 0} online
                        </div>
                      </div>
                      <div className="stat-box">
                        <div className="stat-label">COINS WAGERED</div>
                        <div className="stat-value">
                          {Number(econ.total_wagered || 0).toLocaleString()}
                        </div>
                        <div style={{ fontSize: '13px', color: '#94a3b8', marginTop: '2px' }}>
                          paid: {Number(econ.total_payout || 0).toLocaleString()}
                        </div>
                      </div>
                      <div className="stat-box">
                        <div className="stat-label">NET COIN FLOW</div>
                        <div
                          className="stat-value"
                          style={{ color: netSink >= 0 ? '#22c55e' : '#f43f5e' }}
                        >
                          {netSink >= 0 ? `-${netSink.toLocaleString()}` : `+${Math.abs(netSink).toLocaleString()}`}
                        </div>
                        <div style={{ fontSize: '13px', color: '#94a3b8', marginTop: '2px' }}>
                          {netSink >= 0 ? 'net sink' : 'net faucet'}
                        </div>
                      </div>
                    </div>

                    <div
                      style={{
                        background: '#0b1021',
                        border: '2px solid #263566',
                        padding: '14px',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          flexWrap: 'wrap',
                          gap: '8px',
                          marginBottom: '12px',
                        }}
                      >
                        <div style={{ fontFamily: 'var(--font-pixel)', fontSize: '9px', color: chartColor }}>
                          DAILY TREND ({metrics.days}D) {'\u2022'} {metricsChartKey === 'dau' ? 'PEAK' : 'SUM'}{' '}
                          {metricsChartKey === 'dau' ? chartMax : chartSum}
                        </div>
                        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className={`pixel-tab pixel-tab-sm ${metricsChartKey === 'total_matches' ? 'active' : ''}`}
                            onClick={() => setMetricsChartKey('total_matches')}
                          >
                            MATCHES
                          </button>
                          <button
                            type="button"
                            className={`pixel-tab pixel-tab-sm ${metricsChartKey === 'dau' ? 'active' : ''}`}
                            onClick={() => setMetricsChartKey('dau')}
                          >
                            DAU
                          </button>
                          <button
                            type="button"
                            className={`pixel-tab pixel-tab-sm ${metricsChartKey === 'signups' ? 'active' : ''}`}
                            onClick={() => setMetricsChartKey('signups')}
                          >
                            SIGNUPS
                          </button>
                        </div>
                      </div>

                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'flex-end',
                          gap: '4px',
                          height: '150px',
                          overflowX: 'auto',
                          paddingBottom: '4px',
                          borderBottom: '2px solid #263566',
                        }}
                      >
                        {series.map((row) => {
                          const val = Number(row[metricsChartKey]) || 0;
                          const pct = val > 0 ? Math.max(6, Math.round((val / chartMax) * 100)) : 2;
                          const shortDate = String(row.date || '').slice(5);
                          return (
                            <div
                              key={row.date}
                              title={`${row.date}: ${val} ${metricsChartKey === 'dau' ? 'active users' : metricsChartKey === 'signups' ? 'signups' : 'matches'} (${row.solo_matches} solo, ${row.online_matches} online)`}
                              style={{
                                flex: '1 0 18px',
                                height: '100%',
                                display: 'flex',
                                flexDirection: 'column',
                                justifyContent: 'flex-end',
                                alignItems: 'center',
                                gap: '4px',
                              }}
                            >
                              {val > 0 && (
                                <span style={{ fontSize: '12px', color: '#cbd5e1', lineHeight: 1 }}>
                                  {val}
                                </span>
                              )}
                              <div
                                style={{
                                  width: '100%',
                                  maxWidth: '28px',
                                  height: `${pct}%`,
                                  background: val > 0 ? chartColor : '#1e293b',
                                  border: val > 0 ? '1px solid #0b1021' : 'none',
                                }}
                              />
                              <span style={{ fontSize: '11px', color: '#64748b', whiteSpace: 'nowrap' }}>
                                {shortDate}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    <div>
                      <h2 style={{ fontFamily: 'var(--font-pixel)', fontSize: '10px', color: '#facc15', marginBottom: '10px' }}>
                        PER-GAME BREAKDOWN ({metrics.days}D)
                      </h2>
                      <div className="table-scroll">
                        <table className="coin-table">
                          <thead>
                            <tr>
                              <th>GAME</th>
                              <th>TOTAL</th>
                              <th>SOLO / BOT</th>
                              <th>ONLINE</th>
                              <th>PLAYERS</th>
                              <th>SOLO WIN %</th>
                              <th>WAGERED</th>
                              <th>PAID OUT</th>
                              <th>ALL-TIME {'\u{1F3C6}'}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {(metrics.by_game || []).map((g) => (
                              <tr key={g.game_id}>
                                <td>{GAME_LABELS[g.game_id] || g.game_id}</td>
                                <td style={{ color: '#facc15' }}>{Number(g.total_matches || 0).toLocaleString()}</td>
                                <td>
                                  {Number(g.solo_matches || 0).toLocaleString()}
                                  {g.local_pvp_matches > 0 ? (
                                    <div style={{ fontSize: '12px', color: '#94a3b8' }}>
                                      {g.local_pvp_matches} local PvP
                                    </div>
                                  ) : null}
                                </td>
                                <td>
                                  {Number(g.online_matches || 0).toLocaleString()}
                                  {g.online_draws > 0 ? (
                                    <div style={{ fontSize: '12px', color: '#94a3b8' }}>
                                      {g.online_draws} draw/tie
                                    </div>
                                  ) : null}
                                </td>
                                <td>{Number(g.unique_players || 0).toLocaleString()}</td>
                                <td>
                                  {g.solo_win_rate !== null && g.solo_win_rate !== undefined
                                    ? `${g.solo_win_rate}%`
                                    : '\u2014'}
                                </td>
                                <td>{Number(g.coins_wagered || 0).toLocaleString()}</td>
                                <td>{Number(g.coins_paid || 0).toLocaleString()}</td>
                                <td>{Number(g.all_time_trophies || 0).toLocaleString()}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
                        gap: '14px',
                      }}
                    >
                      <div
                        style={{
                          background: '#0b1021',
                          border: '2px solid #263566',
                          padding: '14px',
                        }}
                      >
                        <h3 style={{ fontFamily: 'var(--font-pixel)', fontSize: '9px', color: '#22d3ee', marginBottom: '10px' }}>
                          ONLINE ROOMS &amp; OUTCOMES ({metrics.days}D)
                        </h3>
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: '6px 12px', fontSize: '17px' }}>
                          <span style={{ color: '#cbd5e1' }}>Completion rate</span>
                          <span style={{ color: '#22c55e' }}>
                            {ob.completion_rate !== null && ob.completion_rate !== undefined
                              ? `${ob.completion_rate}%`
                              : '\u2014'}
                          </span>
                          <span style={{ color: '#cbd5e1' }}>Finished / Cancelled</span>
                          <span>{ob.finished ?? 0} / {ob.cancelled ?? 0}</span>
                          <span style={{ color: '#cbd5e1' }}>Playing / Waiting</span>
                          <span>{ob.playing ?? 0} / {ob.waiting ?? 0}</span>
                          <span style={{ color: '#94a3b8' }}>Normal win</span>
                          <span>{outcomes.normal_win ?? 0}</span>
                          <span style={{ color: '#94a3b8' }}>Resigned</span>
                          <span>{outcomes.resigned ?? 0}</span>
                          <span style={{ color: '#94a3b8' }}>Timed out / Flagged</span>
                          <span>{outcomes.timed_out ?? 0}</span>
                          <span style={{ color: '#94a3b8' }}>Disconnected</span>
                          <span style={{ color: '#facc15' }}>{outcomes.disconnected ?? 0}</span>
                          <span style={{ color: '#94a3b8' }}>Draws / Ties</span>
                          <span>{outcomes.draws_ties ?? 0}</span>
                          <span style={{ color: '#94a3b8' }}>Chess (Bullet / Blitz / Rapid)</span>
                          <span>{cats.bullet ?? 0} / {cats.blitz ?? 0} / {cats.rapid ?? 0}</span>
                        </div>
                      </div>

                      <div
                        style={{
                          background: '#0b1021',
                          border: '2px solid #263566',
                          padding: '14px',
                        }}
                      >
                        <h3 style={{ fontFamily: 'var(--font-pixel)', fontSize: '9px', color: '#10b981', marginBottom: '10px' }}>
                          CHESS ELO BY CATEGORY (ALL-TIME)
                        </h3>
                        <table className="coin-table">
                          <thead>
                            <tr>
                              <th>CAT</th>
                              <th>PLAYERS</th>
                              <th>MATCHES</th>
                              <th>AVG</th>
                              <th>MAX</th>
                            </tr>
                          </thead>
                          <tbody>
                            {(metrics.chess_elo || []).map((row) => (
                              <tr key={row.category}>
                                <td>{String(row.category || '').toUpperCase()}</td>
                                <td>{row.ranked_players ?? 0}</td>
                                <td>{row.rated_matches ?? 0}</td>
                                <td style={{ color: '#facc15' }}>{row.avg_rating ?? '\u2014'}</td>
                                <td>{row.max_rating ?? '\u2014'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  </>
                );
              })()}
            </>
          ) : (
            <p style={{ color: '#94a3b8', fontSize: '19px', textAlign: 'center', padding: '18px 0' }}>
              No usage metrics available yet.
            </p>
          )}
        </section>
      )}

      {tab === 'blocked' && (
        <section
          style={{
            background: '#131b36',
            border: '3px solid #f43f5e',
            padding: '18px',
            display: 'flex',
            flexDirection: 'column',
            gap: '16px',
          }}
        >
          <div>
            <h2 style={{ fontFamily: 'var(--font-pixel)', fontSize: '12px', color: '#f43f5e', marginBottom: '6px' }}>
              BLOCKED &amp; RESERVED USERNAMES
            </h2>
            <p style={{ color: '#cbd5e1', fontSize: '18px' }}>
              Blocks new signups from claiming these names (case-insensitive). Existing accounts on the current users page are flagged below so you can ban them in Users if needed.
            </p>
          </div>

          <form
            onSubmit={handleAddBlocked}
            style={{
              display: 'flex',
              gap: '10px',
              flexWrap: 'wrap',
              alignItems: 'flex-end',
              background: '#0b1021',
              border: '2px solid #263566',
              padding: '14px',
            }}
          >
            <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: '1 1 180px' }}>
              <span style={{ color: '#94a3b8', fontSize: '15px' }}>Word or Username</span>
              <input
                type="text"
                placeholder="e.g. badword"
                maxLength={20}
                value={blockTerm}
                onChange={(e) => setBlockTerm(e.target.value)}
                style={inputStyle}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <span style={{ color: '#94a3b8', fontSize: '15px' }}>Match Type</span>
              <select
                value={blockType}
                onChange={(e) => setBlockType(e.target.value)}
                style={inputStyle}
              >
                <option value="exact">Exact match</option>
                <option value="contains">Contains (3+ chars)</option>
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: '1 1 180px' }}>
              <span style={{ color: '#94a3b8', fontSize: '15px' }}>Reason (optional)</span>
              <input
                type="text"
                placeholder="Reserved / Offensive"
                maxLength={120}
                value={blockReason}
                onChange={(e) => setBlockReason(e.target.value)}
                style={inputStyle}
              />
            </label>
            <button
              type="submit"
              className="pixel-tab"
              style={{ borderColor: '#f43f5e', color: '#fecdd3' }}
              disabled={savingBlock}
            >
              {savingBlock ? 'ADDING...' : 'ADD RULE'}
            </button>
          </form>

          {blockedNames.length === 0 ? (
            <p style={{ color: '#94a3b8', fontSize: '19px', textAlign: 'center', padding: '14px 0' }}>
              No blocked usernames yet.
            </p>
          ) : (
            <div className="table-scroll">
              <table className="coin-table">
                <thead>
                  <tr>
                    <th>TERM</th>
                    <th>MATCH</th>
                    <th>REASON</th>
                    <th>EXISTING MATCHES (PAGE)</th>
                    <th>ACTION</th>
                  </tr>
                </thead>
                <tbody>
                  {blockedNames.map((rule) => {
                    const hits = matchingExistingUsers(rule);
                    return (
                      <tr key={rule.username_lower}>
                        <td>{rule.username_lower}</td>
                        <td>{rule.match_type.toUpperCase()}</td>
                        <td>{rule.reason || '\u2014'}</td>
                        <td>
                          {hits.length === 0 ? (
                            <span style={{ color: '#64748b' }}>None</span>
                          ) : (
                            <span style={{ color: '#facc15' }}>
                              {hits.map((h) => `@${h.username}${h.is_banned ? ' (banned)' : ''}`).join(', ')}
                            </span>
                          )}
                        </td>
                        <td>
                          <button
                            type="button"
                            className="pixel-tab pixel-tab-sm"
                            style={{ borderColor: '#94a3b8', color: '#e2e8f0' }}
                            disabled={savingBlock}
                            onClick={() => handleRemoveBlocked(rule.username_lower)}
                          >
                            REMOVE
                          </button>
                        </td>
                      </tr>
                    );
                  })}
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

      {banTarget && (
        <div className="modal-backdrop" onClick={() => setBanTarget(null)}>
          <form
            className="modal-panel"
            style={{ '--modal-color': '#f43f5e', maxWidth: '460px', display: 'flex', flexDirection: 'column', gap: '12px' }}
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleConfirmBan}
          >
            <button
              type="button"
              className="modal-close-btn"
              aria-label="Close ban modal"
              onClick={() => setBanTarget(null)}
            >
              {'\u2715'}
            </button>
            <h2 className="modal-title">
              BAN {banTarget.username ? `@${banTarget.username}` : 'ACCOUNT'}
            </h2>
            <p style={{ color: '#fecdd3', fontSize: '17px', lineHeight: 1.35 }}>
              {banTarget.email} will be locked out of all games and online rooms immediately (even mid-match). Waiting rooms they host will be cancelled automatically.
            </p>
            <label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <span style={{ color: '#e2e8f0', fontSize: '18px' }}>Reason (shown to player, optional)</span>
              <input
                type="text"
                placeholder="e.g. Inappropriate username"
                maxLength={200}
                value={banReason}
                onChange={(e) => setBanReason(e.target.value)}
                style={inputStyle}
                autoFocus
              />
            </label>
            <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', marginTop: '6px' }}>
              <button
                type="submit"
                className="pixel-btn"
                style={{ flex: 1, '--card-color': '#f43f5e' }}
                disabled={savingBan}
              >
                {savingBan ? 'BANNING...' : 'CONFIRM BAN'}
              </button>
              <button
                type="button"
                className="pixel-tab"
                onClick={() => setBanTarget(null)}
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