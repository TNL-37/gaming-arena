BEGIN;

-- Drop old 0-arg overload so PostgREST resolves the new signature unambiguously
DROP FUNCTION IF EXISTS public.admin_get_dashboard();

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

COMMIT;