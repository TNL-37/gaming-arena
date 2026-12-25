BEGIN;

-- ============================================================================
-- 1. Exclude guest / anonymous accounts from admin_get_dashboard
--    - Filters out users where auth.users.is_anonymous = true OR profiles.is_guest = true
--    - Keeps real pending sign-ups (username IS NULL, non-guest) in GOOGLE SIGNUPS
-- ============================================================================
CREATE OR REPLACE FUNCTION public.admin_get_dashboard(
  p_limit integer DEFAULT 50,
  p_offset integer DEFAULT 0,
  p_search text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_limit integer := GREATEST(1, LEAST(200, COALESCE(p_limit, 50)));
  v_offset integer := GREATEST(0, COALESCE(p_offset, 0));
  v_search text := NULLIF(lower(btrim(COALESCE(p_search, ''))), '');
  v_settings public.app_settings%ROWTYPE;
  v_tz text := 'UTC';
  v_today date;
  v_today_start timestamptz;
  v_summary jsonb;
  v_users jsonb;
  v_users_total integer;
  v_rooms jsonb;
  v_blocked jsonb;
BEGIN
  IF v_uid IS NULL OR NOT public._is_admin(v_uid) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_settings FROM public.app_settings WHERE id = 1;
  IF FOUND AND EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = v_settings.streak_timezone) THEN
    v_tz := v_settings.streak_timezone;
  END IF;
  v_today := (v_now AT TIME ZONE v_tz)::date;
  v_today_start := (v_today::timestamp AT TIME ZONE v_tz);

  WITH game_activity AS (
    SELECT
      u2.id AS user_id,
      GREATEST(
        (SELECT max(t.created_at) FROM public.game_tickets t WHERE t.user_id = u2.id),
        (SELECT max(r.updated_at) FROM public.game_rooms r WHERE r.players @> jsonb_build_array(jsonb_build_object('id', u2.id::text)))
      ) AS last_game_at
    FROM auth.users u2
    LEFT JOIN public.profiles p2 ON p2.id = u2.id
    WHERE NOT COALESCE(u2.is_anonymous, false)
      AND NOT COALESCE(p2.is_guest, false)
  ),
  lb_totals AS (
    SELECT
      user_id,
      COALESCE(sum(trophies), 0)::integer AS total_trophies,
      COALESCE(sum(wins), 0)::integer AS total_wins
    FROM public.leaderboard_scores
    GROUP BY user_id
  ),
  user_rows AS (
    SELECT
      u.id,
      p.username,
      u.email::text AS email,
      p.coins,
      p.streak AS win_streak,
      p.best_streak AS best_win_streak,
      p.login_streak,
      p.best_login_streak,
      p.last_login_date,
      CASE
        WHEN p.username IS NULL THEN NULL
        WHEN p.last_login_date = v_today THEN 'active'
        WHEN p.last_login_date = v_today - 1 THEN 'at_risk'
        ELSE 'missed'
      END AS login_streak_status,
      p.last_seen_at,
      u.last_sign_in_at,
      ga.last_game_at,
      GREATEST(p.last_seen_at, u.last_sign_in_at, ga.last_game_at) AS last_active_at,
      CASE
        WHEN GREATEST(p.last_seen_at, u.last_sign_in_at, ga.last_game_at) IS NULL THEN NULL
        ELSE ROUND(GREATEST(0, EXTRACT(EPOCH FROM (v_now - GREATEST(p.last_seen_at, u.last_sign_in_at, ga.last_game_at)))) / 86400.0, 1)
      END AS days_since_active,
      CASE
        WHEN u.last_sign_in_at IS NULL THEN NULL
        ELSE ROUND(GREATEST(0, EXTRACT(EPOCH FROM (v_now - u.last_sign_in_at))) / 86400.0, 1)
      END AS days_since_sign_in,
      u.created_at,
      COALESCE(lb.total_trophies, 0) AS total_trophies,
      COALESCE(lb.total_wins, 0) AS total_wins,
      (au.user_id IS NOT NULL) AS is_admin,
      (bu.user_id IS NOT NULL) AS is_banned,
      bu.reason AS banned_reason,
      bu.banned_at
    FROM auth.users u
    LEFT JOIN public.profiles p ON p.id = u.id
    LEFT JOIN game_activity ga ON ga.user_id = u.id
    LEFT JOIN lb_totals lb ON lb.user_id = u.id
    LEFT JOIN public.admin_users au ON au.user_id = u.id
    LEFT JOIN public.banned_users bu ON bu.user_id = u.id
    WHERE NOT COALESCE(u.is_anonymous, false)
      AND NOT COALESCE(p.is_guest, false)
  ),
  filtered_users AS (
    SELECT *
    FROM user_rows ur
    WHERE v_search IS NULL
       OR lower(COALESCE(ur.username, '')) LIKE '%' || v_search || '%'
       OR lower(COALESCE(ur.email, '')) LIKE '%' || v_search || '%'
  ),
  paged_users AS (
    SELECT *
    FROM filtered_users
    ORDER BY last_active_at DESC NULLS LAST, created_at DESC
    LIMIT v_limit
    OFFSET v_offset
  )
  SELECT
    jsonb_build_object(
      'total_signups', (SELECT count(*) FROM user_rows),
      'total_profiles', (SELECT count(*) FROM user_rows WHERE username IS NOT NULL),
      'active_today', (
        SELECT count(*) FROM user_rows
        WHERE last_login_date = v_today OR last_active_at >= v_today_start
      ),
      'active_7d', (
        SELECT count(*) FROM user_rows
        WHERE last_active_at >= v_now - interval '7 days'
      ),
      'active_30d', (
        SELECT count(*) FROM user_rows
        WHERE last_active_at >= v_now - interval '30 days'
      ),
      'open_rooms', (
        SELECT count(*) FROM public.game_rooms WHERE status IN ('waiting', 'playing')
      ),
      'banned_users', (
        SELECT count(*) FROM public.banned_users
      ),
      'blocked_usernames', (
        SELECT count(*) FROM public.blocked_usernames
      ),
      'total_coins', (
        SELECT COALESCE(sum(coins), 0)::bigint FROM user_rows WHERE username IS NOT NULL
      ),
      'avg_login_streak', (
        SELECT COALESCE(ROUND(avg(login_streak)::numeric, 1), 0) FROM user_rows WHERE username IS NOT NULL
      )
    ),
    (SELECT count(*)::integer FROM filtered_users),
    COALESCE(
      (SELECT jsonb_agg(to_jsonb(pu) ORDER BY pu.last_active_at DESC NULLS LAST, pu.created_at DESC) FROM paged_users pu),
      '[]'::jsonb
    )
  INTO v_summary, v_users_total, v_users;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'code', r.code, 'game_id', r.game_id, 'status', r.status,
        'entry_cost', r.entry_cost, 'is_public', r.is_public,
        'players', r.players, 'host_username', p.username,
        'created_at', r.created_at, 'updated_at', r.updated_at
      ) ORDER BY r.updated_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_rooms
  FROM public.game_rooms r
  LEFT JOIN public.profiles p ON p.id = r.host_id
  WHERE r.status IN ('waiting', 'playing');

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'username_lower', b.username_lower,
        'match_type', b.match_type,
        'reason', b.reason,
        'created_at', b.created_at
      ) ORDER BY b.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_blocked
  FROM public.blocked_usernames b;

  RETURN jsonb_build_object(
    'ok', true,
    'server_now', v_now,
    'settings', jsonb_build_object(
      'login_streak_enabled', COALESCE(v_settings.login_streak_enabled, true),
      'daily_login_bonus', COALESCE(v_settings.daily_login_bonus, 0),
      'streak_timezone', v_tz,
      'updated_at', v_settings.updated_at
    ),
    'summary', v_summary,
    'users', v_users,
    'users_pagination', jsonb_build_object(
      'total', v_users_total,
      'limit', v_limit,
      'offset', v_offset,
      'has_more', (v_offset + v_limit) < v_users_total
    ),
    'rooms', v_rooms,
    'blocked_usernames', v_blocked
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_dashboard(integer, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_get_dashboard(integer, integer, text) TO authenticated, service_role;

-- ============================================================================
-- 2. Exclude guest / anonymous accounts from user/retention/signup metrics in
--    admin_get_usage_metrics (match counts & coin economy remain intact)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.admin_get_usage_metrics(
  p_days integer DEFAULT 14
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_days integer := GREATEST(7, LEAST(90, COALESCE(p_days, 14)));
  v_settings public.app_settings%ROWTYPE;
  v_tz text := 'UTC';
  v_today date;
  v_start_date date;
  v_today_start timestamptz;
  v_window_start timestamptz;
  v_retention jsonb;
  v_economy jsonb;
  v_daily_series jsonb;
  v_by_game jsonb;
  v_online_breakdown jsonb;
  v_chess_elo jsonb;
BEGIN
  IF v_uid IS NULL OR NOT public._is_admin(v_uid) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_settings FROM public.app_settings WHERE id = 1;
  IF FOUND AND EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = v_settings.streak_timezone) THEN
    v_tz := v_settings.streak_timezone;
  END IF;

  v_today := (v_now AT TIME ZONE v_tz)::date;
  v_start_date := v_today - (v_days - 1);
  v_today_start := (v_today::timestamp AT TIME ZONE v_tz);
  v_window_start := (v_start_date::timestamp AT TIME ZONE v_tz);

  -- 1. Retention & Stickiness (aligned with admin_get_dashboard, excluding guests)
  WITH game_activity AS (
    SELECT
      u2.id AS user_id,
      GREATEST(
        (SELECT max(t.created_at) FROM public.game_tickets t WHERE t.user_id = u2.id),
        (
          SELECT max(r.updated_at)
          FROM public.game_rooms r
          WHERE r.players @> jsonb_build_array(jsonb_build_object('id', u2.id::text))
        )
      ) AS last_game_at
    FROM auth.users u2
    LEFT JOIN public.profiles p2 ON p2.id = u2.id
    WHERE NOT COALESCE(u2.is_anonymous, false)
      AND NOT COALESCE(p2.is_guest, false)
  ),
  user_activity AS (
    SELECT
      u.id,
      u.created_at,
      p.last_login_date,
      GREATEST(p.last_seen_at, u.last_sign_in_at, ga.last_game_at) AS last_active_at
    FROM auth.users u
    LEFT JOIN public.profiles p ON p.id = u.id
    LEFT JOIN game_activity ga ON ga.user_id = u.id
    WHERE NOT COALESCE(u.is_anonymous, false)
      AND NOT COALESCE(p.is_guest, false)
  ),
  counts AS (
    SELECT
      count(*) FILTER (WHERE last_login_date = v_today OR last_active_at >= v_today_start)::integer AS dau,
      count(*) FILTER (WHERE last_active_at >= v_now - interval '7 days')::integer AS wau,
      count(*) FILTER (WHERE last_active_at >= v_now - interval '30 days')::integer AS mau,
      count(*) FILTER (WHERE created_at >= v_window_start)::integer AS new_signups,
      count(*) FILTER (
        WHERE created_at < v_now - interval '7 days'
          AND last_active_at >= v_now - interval '7 days'
      )::integer AS returning_7d
    FROM user_activity
  )
  SELECT jsonb_build_object(
    'dau', c.dau,
    'wau', c.wau,
    'mau', c.mau,
    'new_signups', c.new_signups,
    'returning_7d', c.returning_7d,
    'dau_wau_ratio', CASE WHEN c.wau > 0 THEN ROUND((c.dau::numeric / c.wau::numeric) * 100.0, 1) ELSE 0 END,
    'dau_mau_ratio', CASE WHEN c.mau > 0 THEN ROUND((c.dau::numeric / c.mau::numeric) * 100.0, 1) ELSE 0 END,
    'wau_mau_ratio', CASE WHEN c.mau > 0 THEN ROUND((c.wau::numeric / c.mau::numeric) * 100.0, 1) ELSE 0 END
  )
  INTO v_retention
  FROM counts c;

  -- 2. Economy Flow over window
  WITH solo_stats AS (
    SELECT
      count(*)::integer AS solo_matches,
      count(*) FILTER (WHERE status = 'won')::integer AS solo_wins,
      count(*) FILTER (WHERE status = 'lost')::integer AS solo_losses,
      count(*) FILTER (WHERE status = 'active')::integer AS solo_active,
      COALESCE(sum(entry_cost), 0)::bigint AS solo_wagered,
      COALESCE(sum(COALESCE(payout, 0)), 0)::bigint AS solo_payout
    FROM public.game_tickets
    WHERE created_at >= v_window_start
  ),
  online_fin AS (
    SELECT
      count(*)::integer AS online_matches,
      COALESCE(sum(
        r.entry_cost::bigint * GREATEST(
          0,
          jsonb_array_length(CASE WHEN jsonb_typeof(r.players) = 'array' THEN r.players ELSE '[]'::jsonb END)
        )
      ), 0)::bigint AS online_wagered,
      COALESCE(sum(
        CASE
          WHEN r.state->'settlement'->>'type' = 'win' THEN
            CASE
              WHEN (r.state->'settlement'->>'payout') ~ '^[0-9]+(\.[0-9]+)?$'
                THEN ROUND((r.state->'settlement'->>'payout')::numeric)::bigint
              ELSE 0
            END
          WHEN r.state->'settlement'->>'type' IN ('draw', 'tie') THEN
            (
              CASE
                WHEN (r.state->'settlement'->>'refund') ~ '^[0-9]+(\.[0-9]+)?$'
                  THEN ROUND((r.state->'settlement'->>'refund')::numeric)::bigint
                ELSE r.entry_cost::bigint
              END
            ) * GREATEST(
              0,
              jsonb_array_length(CASE WHEN jsonb_typeof(r.players) = 'array' THEN r.players ELSE '[]'::jsonb END)
            )
          ELSE 0
        END
      ), 0)::bigint AS online_payout
    FROM public.game_rooms r
    WHERE r.status = 'finished'
      AND r.updated_at >= v_window_start
  )
  SELECT jsonb_build_object(
    'total_matches', s.solo_matches + o.online_matches,
    'solo_matches', s.solo_matches,
    'solo_wins', s.solo_wins,
    'solo_losses', s.solo_losses,
    'solo_active', s.solo_active,
    'online_matches', o.online_matches,
    'solo_wagered', s.solo_wagered,
    'solo_payout', s.solo_payout,
    'online_wagered', o.online_wagered,
    'online_payout', o.online_payout,
    'total_wagered', s.solo_wagered + o.online_wagered,
    'total_payout', s.solo_payout + o.online_payout,
    'net_coin_sink', (s.solo_wagered + o.online_wagered) - (s.solo_payout + o.online_payout)
  )
  INTO v_economy
  FROM solo_stats s
  CROSS JOIN online_fin o;

  -- 3. Daily Series (calendar dates in app_settings.streak_timezone)
  WITH days AS (
    SELECT gs::date AS day
    FROM generate_series(v_start_date::timestamp, v_today::timestamp, interval '1 day') AS gs
  ),
  ticket_daily AS (
    SELECT
      (created_at AT TIME ZONE v_tz)::date AS day,
      count(*)::integer AS solo_matches,
      COALESCE(sum(entry_cost), 0)::bigint AS wagered,
      COALESCE(sum(COALESCE(payout, 0)), 0)::bigint AS payout
    FROM public.game_tickets
    WHERE created_at >= v_window_start
    GROUP BY 1
  ),
  room_daily AS (
    SELECT
      (r.updated_at AT TIME ZONE v_tz)::date AS day,
      count(*)::integer AS online_matches,
      COALESCE(sum(
        r.entry_cost::bigint * GREATEST(
          0,
          jsonb_array_length(CASE WHEN jsonb_typeof(r.players) = 'array' THEN r.players ELSE '[]'::jsonb END)
        )
      ), 0)::bigint AS wagered,
      COALESCE(sum(
        CASE
          WHEN r.state->'settlement'->>'type' = 'win' THEN
            CASE
              WHEN (r.state->'settlement'->>'payout') ~ '^[0-9]+(\.[0-9]+)?$'
                THEN ROUND((r.state->'settlement'->>'payout')::numeric)::bigint
              ELSE 0
            END
          WHEN r.state->'settlement'->>'type' IN ('draw', 'tie') THEN
            (
              CASE
                WHEN (r.state->'settlement'->>'refund') ~ '^[0-9]+(\.[0-9]+)?$'
                  THEN ROUND((r.state->'settlement'->>'refund')::numeric)::bigint
                ELSE r.entry_cost::bigint
              END
            ) * GREATEST(
              0,
              jsonb_array_length(CASE WHEN jsonb_typeof(r.players) = 'array' THEN r.players ELSE '[]'::jsonb END)
            )
          ELSE 0
        END
      ), 0)::bigint AS payout
    FROM public.game_rooms r
    WHERE r.status = 'finished'
      AND r.updated_at >= v_window_start
    GROUP BY 1
  ),
  signup_daily AS (
    SELECT
      (u.created_at AT TIME ZONE v_tz)::date AS day,
      count(*)::integer AS signups
    FROM auth.users u
    LEFT JOIN public.profiles p ON p.id = u.id
    WHERE u.created_at >= v_window_start
      AND NOT COALESCE(u.is_anonymous, false)
      AND NOT COALESCE(p.is_guest, false)
    GROUP BY 1
  ),
  daily_active_union AS (
    SELECT (t.created_at AT TIME ZONE v_tz)::date AS day, t.user_id
    FROM public.game_tickets t
    WHERE t.created_at >= v_window_start
    UNION
    SELECT
      (r.updated_at AT TIME ZONE v_tz)::date AS day,
      (elem->>'id')::uuid AS user_id
    FROM public.game_rooms r
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(r.players) = 'array' THEN r.players ELSE '[]'::jsonb END
    ) elem
    WHERE r.updated_at >= v_window_start
      AND r.status IN ('playing', 'finished')
      AND (elem->>'id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    UNION
    SELECT (p.last_seen_at AT TIME ZONE v_tz)::date AS day, p.id AS user_id
    FROM public.profiles p
    WHERE p.last_seen_at >= v_window_start
    UNION
    SELECT (u.last_sign_in_at AT TIME ZONE v_tz)::date AS day, u.id AS user_id
    FROM auth.users u
    WHERE u.last_sign_in_at >= v_window_start
  ),
  dau_daily AS (
    SELECT d.day, count(DISTINCT d.user_id)::integer AS dau
    FROM daily_active_union d
    LEFT JOIN auth.users u ON u.id = d.user_id
    LEFT JOIN public.profiles p ON p.id = d.user_id
    WHERE NOT COALESCE(u.is_anonymous, false)
      AND NOT COALESCE(p.is_guest, false)
    GROUP BY 1
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'date', to_char(d.day, 'YYYY-MM-DD'),
        'dau', COALESCE(dd.dau, 0),
        'solo_matches', COALESCE(td.solo_matches, 0),
        'online_matches', COALESCE(rd.online_matches, 0),
        'total_matches', COALESCE(td.solo_matches, 0) + COALESCE(rd.online_matches, 0),
        'signups', COALESCE(sd.signups, 0),
        'wagered', COALESCE(td.wagered, 0) + COALESCE(rd.wagered, 0),
        'payout', COALESCE(td.payout, 0) + COALESCE(rd.payout, 0)
      )
      ORDER BY d.day ASC
    ),
    '[]'::jsonb
  )
  INTO v_daily_series
  FROM days d
  LEFT JOIN ticket_daily td ON td.day = d.day
  LEFT JOIN room_daily rd ON rd.day = d.day
  LEFT JOIN signup_daily sd ON sd.day = d.day
  LEFT JOIN dau_daily dd ON dd.day = d.day;

  -- 4. Per-game Breakdown (all 8 games always returned)
  WITH games(game_id) AS (
    VALUES
      ('snake'),
      ('2048'),
      ('minesweeper'),
      ('sudoku'),
      ('solitaire'),
      ('ludo'),
      ('dots-and-boxes'),
      ('chess')
  ),
  ticket_by_game AS (
    SELECT
      game_id,
      count(*)::integer AS solo_matches,
      count(*) FILTER (WHERE lower(COALESCE(mode, '')) = 'local_pvp')::integer AS local_pvp_matches,
      count(*) FILTER (WHERE status = 'won')::integer AS solo_wins,
      count(*) FILTER (WHERE status = 'lost')::integer AS solo_losses,
      count(*) FILTER (WHERE status = 'active')::integer AS solo_active,
      COALESCE(sum(entry_cost), 0)::bigint AS coins_wagered,
      COALESCE(sum(COALESCE(payout, 0)), 0)::bigint AS coins_paid
    FROM public.game_tickets
    WHERE created_at >= v_window_start
    GROUP BY game_id
  ),
  online_by_game AS (
    SELECT
      r.game_id,
      count(*)::integer AS online_matches,
      count(*) FILTER (WHERE r.state->'settlement'->>'type' = 'win')::integer AS online_wins,
      count(*) FILTER (WHERE r.state->'settlement'->>'type' IN ('draw', 'tie'))::integer AS online_draws,
      COALESCE(sum(
        r.entry_cost::bigint * GREATEST(
          0,
          jsonb_array_length(CASE WHEN jsonb_typeof(r.players) = 'array' THEN r.players ELSE '[]'::jsonb END)
        )
      ), 0)::bigint AS coins_wagered,
      COALESCE(sum(
        CASE
          WHEN r.state->'settlement'->>'type' = 'win' THEN
            CASE
              WHEN (r.state->'settlement'->>'payout') ~ '^[0-9]+(\.[0-9]+)?$'
                THEN ROUND((r.state->'settlement'->>'payout')::numeric)::bigint
              ELSE 0
            END
          WHEN r.state->'settlement'->>'type' IN ('draw', 'tie') THEN
            (
              CASE
                WHEN (r.state->'settlement'->>'refund') ~ '^[0-9]+(\.[0-9]+)?$'
                  THEN ROUND((r.state->'settlement'->>'refund')::numeric)::bigint
                ELSE r.entry_cost::bigint
              END
            ) * GREATEST(
              0,
              jsonb_array_length(CASE WHEN jsonb_typeof(r.players) = 'array' THEN r.players ELSE '[]'::jsonb END)
            )
          ELSE 0
        END
      ), 0)::bigint AS coins_paid
    FROM public.game_rooms r
    WHERE r.status = 'finished'
      AND r.updated_at >= v_window_start
    GROUP BY r.game_id
  ),
  game_players AS (
    SELECT game_id, user_id
    FROM public.game_tickets
    WHERE created_at >= v_window_start
    UNION
    SELECT r.game_id, (elem->>'id')::uuid AS user_id
    FROM public.game_rooms r
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(r.players) = 'array' THEN r.players ELSE '[]'::jsonb END
    ) elem
    WHERE r.updated_at >= v_window_start
      AND r.status IN ('playing', 'finished')
      AND (elem->>'id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ),
  unique_by_game AS (
    SELECT gp.game_id, count(DISTINCT gp.user_id)::integer AS unique_players
    FROM game_players gp
    LEFT JOIN auth.users u ON u.id = gp.user_id
    LEFT JOIN public.profiles p ON p.id = gp.user_id
    WHERE NOT COALESCE(u.is_anonymous, false)
      AND NOT COALESCE(p.is_guest, false)
    GROUP BY gp.game_id
  ),
  trophies_by_game AS (
    SELECT game_id, COALESCE(sum(GREATEST(0, trophies)), 0)::bigint AS all_time_trophies
    FROM public.leaderboard_scores
    GROUP BY game_id
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'game_id', g.game_id,
        'solo_matches', COALESCE(t.solo_matches, 0),
        'local_pvp_matches', COALESCE(t.local_pvp_matches, 0),
        'solo_wins', COALESCE(t.solo_wins, 0),
        'solo_losses', COALESCE(t.solo_losses, 0),
        'solo_active', COALESCE(t.solo_active, 0),
        'solo_win_rate', CASE
          WHEN COALESCE(t.solo_wins, 0) + COALESCE(t.solo_losses, 0) > 0
            THEN ROUND((COALESCE(t.solo_wins, 0)::numeric * 100.0) / (COALESCE(t.solo_wins, 0) + COALESCE(t.solo_losses, 0)), 1)
          ELSE NULL
        END,
        'online_matches', COALESCE(o.online_matches, 0),
        'online_wins', COALESCE(o.online_wins, 0),
        'online_draws', COALESCE(o.online_draws, 0),
        'total_matches', COALESCE(t.solo_matches, 0) + COALESCE(o.online_matches, 0),
        'unique_players', COALESCE(u.unique_players, 0),
        'coins_wagered', COALESCE(t.coins_wagered, 0) + COALESCE(o.coins_wagered, 0),
        'coins_paid', COALESCE(t.coins_paid, 0) + COALESCE(o.coins_paid, 0),
        'net_coins', (COALESCE(t.coins_wagered, 0) + COALESCE(o.coins_wagered, 0)) - (COALESCE(t.coins_paid, 0) + COALESCE(o.coins_paid, 0)),
        'all_time_trophies', COALESCE(tr.all_time_trophies, 0)
      )
      ORDER BY (COALESCE(t.solo_matches, 0) + COALESCE(o.online_matches, 0)) DESC, g.game_id ASC
    ),
    '[]'::jsonb
  )
  INTO v_by_game
  FROM games g
  LEFT JOIN ticket_by_game t ON t.game_id = g.game_id
  LEFT JOIN online_by_game o ON o.game_id = g.game_id
  LEFT JOIN unique_by_game u ON u.game_id = g.game_id
  LEFT JOIN trophies_by_game tr ON tr.game_id = g.game_id;

  -- 5. Online Multiplayer Breakdown & Settlement Outcomes
  WITH room_status AS (
    SELECT
      count(*) FILTER (WHERE status = 'finished')::integer AS finished,
      count(*) FILTER (WHERE status = 'playing')::integer AS playing,
      count(*) FILTER (WHERE status = 'waiting')::integer AS waiting,
      count(*) FILTER (WHERE status = 'cancelled')::integer AS cancelled,
      count(*)::integer AS total_rooms
    FROM public.game_rooms
    WHERE created_at >= v_window_start
  ),
  fin_outcomes AS (
    SELECT
      count(*) FILTER (WHERE state->'settlement'->>'type' IN ('draw', 'tie'))::integer AS draws_ties,
      count(*) FILTER (
        WHERE COALESCE(state->'settlement'->>'type', '') NOT IN ('draw', 'tie')
          AND upper(COALESCE(state->'result'->>'reason', '')) LIKE '%DISCONNECTED%'
      )::integer AS disconnected,
      count(*) FILTER (
        WHERE COALESCE(state->'settlement'->>'type', '') NOT IN ('draw', 'tie')
          AND (
            upper(COALESCE(state->'result'->>'reason', '')) LIKE '%TIMED OUT%'
            OR upper(COALESCE(state->'result'->>'reason', '')) LIKE '%FLAGGED%'
          )
      )::integer AS timed_out,
      count(*) FILTER (
        WHERE COALESCE(state->'settlement'->>'type', '') NOT IN ('draw', 'tie')
          AND upper(COALESCE(state->'result'->>'reason', '')) LIKE '%RESIGNED%'
      )::integer AS resigned,
      count(*) FILTER (
        WHERE COALESCE(state->'settlement'->>'type', '') NOT IN ('draw', 'tie')
          AND upper(COALESCE(state->'result'->>'reason', '')) NOT LIKE '%DISCONNECTED%'
          AND upper(COALESCE(state->'result'->>'reason', '')) NOT LIKE '%TIMED OUT%'
          AND upper(COALESCE(state->'result'->>'reason', '')) NOT LIKE '%FLAGGED%'
          AND upper(COALESCE(state->'result'->>'reason', '')) NOT LIKE '%RESIGNED%'
      )::integer AS normal_win
    FROM public.game_rooms
    WHERE status = 'finished'
      AND updated_at >= v_window_start
  ),
  chess_cats AS (
    SELECT
      count(*) FILTER (WHERE lower(COALESCE(state->>'category', 'rapid')) = 'bullet')::integer AS bullet,
      count(*) FILTER (WHERE lower(COALESCE(state->>'category', 'rapid')) = 'blitz')::integer AS blitz,
      count(*) FILTER (WHERE lower(COALESCE(state->>'category', 'rapid')) NOT IN ('bullet', 'blitz'))::integer AS rapid
    FROM public.game_rooms
    WHERE game_id = 'chess'
      AND status = 'finished'
      AND updated_at >= v_window_start
  )
  SELECT jsonb_build_object(
    'finished', rs.finished,
    'playing', rs.playing,
    'waiting', rs.waiting,
    'cancelled', rs.cancelled,
    'total_rooms', rs.total_rooms,
    'completion_rate', CASE
      WHEN rs.finished + rs.cancelled > 0
        THEN ROUND((rs.finished::numeric * 100.0) / (rs.finished + rs.cancelled), 1)
      ELSE NULL
    END,
    'outcomes', jsonb_build_object(
      'normal_win', fo.normal_win,
      'resigned', fo.resigned,
      'timed_out', fo.timed_out,
      'disconnected', fo.disconnected,
      'draws_ties', fo.draws_ties
    ),
    'chess_categories', jsonb_build_object(
      'bullet', cc.bullet,
      'blitz', cc.blitz,
      'rapid', cc.rapid
    )
  )
  INTO v_online_breakdown
  FROM room_status rs
  CROSS JOIN fin_outcomes fo
  CROSS JOIN chess_cats cc;

  -- 6. Chess Elo Summary (Bullet / Blitz / Rapid)
  WITH cats(category, ord) AS (
    VALUES ('bullet', 1), ('blitz', 2), ('rapid', 3)
  ),
  agg AS (
    SELECT
      category,
      count(*) FILTER (WHERE games_played > 0)::integer AS ranked_players,
      floor(COALESCE(sum(games_played), 0) / 2.0)::integer AS rated_matches,
      ROUND(avg(rating) FILTER (WHERE games_played > 0)::numeric, 0)::integer AS avg_rating,
      max(rating) FILTER (WHERE games_played > 0)::integer AS max_rating,
      min(rating) FILTER (WHERE games_played > 0)::integer AS min_rating
    FROM public.chess_ratings
    GROUP BY category
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'category', c.category,
        'ranked_players', COALESCE(a.ranked_players, 0),
        'rated_matches', COALESCE(a.rated_matches, 0),
        'avg_rating', a.avg_rating,
        'max_rating', a.max_rating,
        'min_rating', a.min_rating
      )
      ORDER BY c.ord
    ),
    '[]'::jsonb
  )
  INTO v_chess_elo
  FROM cats c
  LEFT JOIN agg a ON a.category = c.category;

  RETURN jsonb_build_object(
    'ok', true,
    'server_now', v_now,
    'timezone', v_tz,
    'days', v_days,
    'window_start', v_window_start,
    'retention', v_retention,
    'economy', v_economy,
    'daily_series', v_daily_series,
    'by_game', v_by_game,
    'online_breakdown', v_online_breakdown,
    'chess_elo', v_chess_elo
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_usage_metrics(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_get_usage_metrics(integer) TO authenticated, service_role;

COMMIT;
