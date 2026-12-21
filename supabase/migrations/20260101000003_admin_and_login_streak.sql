-- ============================================================================
-- Gaming Arena — Daily Login Streaks, Settings & Admin Dashboard RPCs
-- Safe to re-run (idempotent)
-- ============================================================================

BEGIN;

-- 1. Login streak & activity tracking columns on profiles
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS login_streak integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS best_login_streak integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS last_login_date date,
  ADD COLUMN IF NOT EXISTS last_seen_at timestamptz;

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_login_streak_check;
ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_login_streak_check
  CHECK (login_streak >= 0 AND best_login_streak >= login_streak) NOT VALID;

-- 2. Private admin allowlist table (no direct browser access)
CREATE TABLE IF NOT EXISTS public.admin_users (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.admin_users ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admin_users FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.admin_users TO service_role;

-- 3. Private single-row settings table (managed from /admin)
CREATE TABLE IF NOT EXISTS public.app_settings (
  id integer PRIMARY KEY CHECK (id = 1),
  login_streak_enabled boolean NOT NULL DEFAULT true,
  daily_login_bonus integer NOT NULL DEFAULT 0 CHECK (daily_login_bonus >= 0 AND daily_login_bonus <= 500),
  streak_timezone text NOT NULL DEFAULT 'UTC',
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.app_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.app_settings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.app_settings FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.app_settings TO service_role;

-- 4. Internal helper: check whether a user is an admin
CREATE OR REPLACE FUNCTION public._is_admin(p_uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.admin_users WHERE user_id = p_uid
  );
$$;

-- 5. Update create_profile to initialize login streak & last_seen_at
CREATE OR REPLACE FUNCTION public.create_profile(p_username text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_username text := btrim(COALESCE(p_username, ''));
  v_now timestamptz := now();
  v_settings public.app_settings%ROWTYPE;
  v_tz text := 'UTC';
  v_today date;
  v_init_streak integer := 0;
  v_init_date date := NULL;
  v_profile public.profiles%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'id', v_profile.id,
      'username', v_profile.username,
      'coins', v_profile.coins,
      'streak', v_profile.streak,
      'best_streak', v_profile.best_streak,
      'login_streak', v_profile.login_streak,
      'best_login_streak', v_profile.best_login_streak,
      'last_login_date', v_profile.last_login_date,
      'last_seen_at', v_profile.last_seen_at,
      'is_admin', public._is_admin(v_uid),
      'last_refill_at', v_profile.last_refill_at,
      'server_now', v_now
    );
  END IF;

  IF char_length(v_username) < 3 OR char_length(v_username) > 20 THEN
    RAISE EXCEPTION 'Username must be 3 to 20 characters.' USING ERRCODE = '22023';
  END IF;

  IF v_username !~ '^[a-zA-Z0-9_.-]+$' THEN
    RAISE EXCEPTION 'Use only letters, numbers, dots, dashes, or underscores.' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_settings FROM public.app_settings WHERE id = 1;
  IF FOUND AND EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = v_settings.streak_timezone) THEN
    v_tz := v_settings.streak_timezone;
  END IF;
  v_today := (v_now AT TIME ZONE v_tz)::date;

  IF COALESCE(v_settings.login_streak_enabled, true) THEN
    v_init_streak := 1;
    v_init_date := v_today;
  END IF;

  INSERT INTO public.profiles (
    id, username, coins, streak, best_streak,
    login_streak, best_login_streak, last_login_date, last_seen_at, last_refill_at
  )
  VALUES (
    v_uid, v_username, 1000, 0, 0,
    v_init_streak, v_init_streak, v_init_date, v_now, v_now
  )
  RETURNING * INTO v_profile;

  RETURN jsonb_build_object(
    'id', v_profile.id,
    'username', v_profile.username,
    'coins', v_profile.coins,
    'streak', v_profile.streak,
    'best_streak', v_profile.best_streak,
    'login_streak', v_profile.login_streak,
    'best_login_streak', v_profile.best_login_streak,
    'last_login_date', v_profile.last_login_date,
    'last_seen_at', v_profile.last_seen_at,
    'is_admin', public._is_admin(v_uid),
    'last_refill_at', v_profile.last_refill_at,
    'server_now', v_now
  );
END;
$$;

-- 6. Update sync_wallet to maintain passive refill + daily login streak + last_seen_at
CREATE OR REPLACE FUNCTION public.sync_wallet()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_max_coins constant integer := 1000;
  v_hard_max constant integer := 50000;
  v_refill_amount constant integer := 50;
  v_refill_secs constant bigint := 600;
  v_profile public.profiles%ROWTYPE;
  v_settings public.app_settings%ROWTYPE;
  v_tz text := 'UTC';
  v_today date;
  v_coins integer;
  v_last_refill timestamptz;
  v_elapsed_secs bigint;
  v_ticks bigint;
  v_login_streak integer;
  v_best_login_streak integer;
  v_last_login_date date;
  v_login_bonus integer := 0;
  v_should_update_seen boolean;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;

  SELECT * INTO v_settings FROM public.app_settings WHERE id = 1;
  IF FOUND AND EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = v_settings.streak_timezone) THEN
    v_tz := v_settings.streak_timezone;
  END IF;
  v_today := (v_now AT TIME ZONE v_tz)::date;

  -- Passive coin refill
  v_coins := LEAST(v_hard_max, GREATEST(0, v_profile.coins));
  v_last_refill := COALESCE(v_profile.last_refill_at, v_now);

  IF v_coins >= v_max_coins THEN
    v_last_refill := v_now;
  ELSE
    v_elapsed_secs := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (v_now - v_last_refill)))::bigint);
    v_ticks := LEAST(v_elapsed_secs / v_refill_secs, 1000);
    IF v_ticks > 0 THEN
      v_coins := LEAST(v_max_coins, v_coins + (v_ticks * v_refill_amount)::integer);
      IF v_coins >= v_max_coins THEN
        v_last_refill := v_now;
      ELSE
        v_last_refill := v_last_refill + make_interval(secs => (v_ticks * v_refill_secs)::double precision);
      END IF;
    END IF;
  END IF;

  -- Daily login streak (counts calendar days in configured timezone)
  v_login_streak := COALESCE(v_profile.login_streak, 0);
  v_best_login_streak := COALESCE(v_profile.best_login_streak, 0);
  v_last_login_date := v_profile.last_login_date;

  IF COALESCE(v_settings.login_streak_enabled, true) THEN
    IF v_last_login_date IS NULL THEN
      v_login_streak := 1;
      v_last_login_date := v_today;
      v_login_bonus := GREATEST(0, COALESCE(v_settings.daily_login_bonus, 0));
    ELSIF v_today > v_last_login_date THEN
      IF v_today = v_last_login_date + 1 THEN
        v_login_streak := v_login_streak + 1;
      ELSE
        v_login_streak := 1;
      END IF;
      v_last_login_date := v_today;
      v_login_bonus := GREATEST(0, COALESCE(v_settings.daily_login_bonus, 0));
    END IF;
    v_best_login_streak := GREATEST(v_best_login_streak, v_login_streak);
  END IF;

  IF v_login_bonus > 0 THEN
    v_coins := LEAST(v_hard_max, v_coins + v_login_bonus);
    IF v_coins >= v_max_coins THEN
      v_last_refill := v_now;
    END IF;
  END IF;

  v_should_update_seen :=
    v_profile.last_seen_at IS NULL
    OR (v_now - v_profile.last_seen_at) >= interval '60 seconds';

  IF v_coins IS DISTINCT FROM v_profile.coins
     OR v_last_refill IS DISTINCT FROM v_profile.last_refill_at
     OR v_login_streak IS DISTINCT FROM v_profile.login_streak
     OR v_best_login_streak IS DISTINCT FROM v_profile.best_login_streak
     OR v_last_login_date IS DISTINCT FROM v_profile.last_login_date
     OR v_should_update_seen THEN
    UPDATE public.profiles
      SET coins = v_coins,
          last_refill_at = v_last_refill,
          login_streak = v_login_streak,
          best_login_streak = v_best_login_streak,
          last_login_date = v_last_login_date,
          last_seen_at = v_now
      WHERE id = v_uid
      RETURNING * INTO v_profile;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'id', v_profile.id,
    'username', v_profile.username,
    'coins', v_profile.coins,
    'streak', v_profile.streak,
    'best_streak', v_profile.best_streak,
    'login_streak', v_profile.login_streak,
    'best_login_streak', v_profile.best_login_streak,
    'last_login_date', v_profile.last_login_date,
    'last_seen_at', v_profile.last_seen_at,
    'daily_bonus_awarded', v_login_bonus,
    'is_admin', public._is_admin(v_uid),
    'last_refill_at', v_profile.last_refill_at,
    'server_now', v_now
  );
END;
$$;

-- 7. Admin RPC: load full dashboard (metrics, users, settings, open rooms)
CREATE OR REPLACE FUNCTION public.admin_get_dashboard()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_settings public.app_settings%ROWTYPE;
  v_tz text := 'UTC';
  v_today date;
  v_today_start timestamptz;
  v_summary jsonb;
  v_users jsonb;
  v_rooms jsonb;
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
      (au.user_id IS NOT NULL) AS is_admin
    FROM auth.users u
    LEFT JOIN public.profiles p ON p.id = u.id
    LEFT JOIN game_activity ga ON ga.user_id = u.id
    LEFT JOIN lb_totals lb ON lb.user_id = u.id
    LEFT JOIN public.admin_users au ON au.user_id = u.id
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
      'total_coins', (
        SELECT COALESCE(sum(coins), 0)::bigint FROM user_rows WHERE username IS NOT NULL
      ),
      'avg_login_streak', (
        SELECT COALESCE(ROUND(avg(login_streak)::numeric, 1), 0) FROM user_rows WHERE username IS NOT NULL
      )
    ),
    COALESCE(
      (SELECT jsonb_agg(to_jsonb(ur) ORDER BY ur.last_active_at DESC NULLS LAST, ur.created_at DESC) FROM user_rows ur),
      '[]'::jsonb
    )
  INTO v_summary, v_users;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'code', r.code,
        'game_id', r.game_id,
        'status', r.status,
        'entry_cost', r.entry_cost,
        'is_public', r.is_public,
        'players', r.players,
        'host_username', p.username,
        'created_at', r.created_at,
        'updated_at', r.updated_at
      )
      ORDER BY r.updated_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_rooms
  FROM public.game_rooms r
  LEFT JOIN public.profiles p ON p.id = r.host_id
  WHERE r.status IN ('waiting', 'playing');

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
    'rooms', v_rooms
  );
END;
$$;

-- 8. Admin RPC: edit a player's coins, login streak, win streak, or last login date
CREATE OR REPLACE FUNCTION public.admin_update_player(
  p_target_user_id uuid,
  p_coins integer DEFAULT NULL,
  p_login_streak integer DEFAULT NULL,
  p_win_streak integer DEFAULT NULL,
  p_reset_bests boolean DEFAULT false,
  p_last_login_date_mode text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_settings public.app_settings%ROWTYPE;
  v_tz text := 'UTC';
  v_today date;
  v_profile public.profiles%ROWTYPE;
  v_next_coins integer;
  v_next_refill timestamptz;
  v_next_win_streak integer;
  v_next_best_win integer;
  v_next_login_streak integer;
  v_next_best_login integer;
  v_next_login_date date;
BEGIN
  IF v_uid IS NULL OR NOT public._is_admin(v_uid) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = p_target_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;

  SELECT * INTO v_settings FROM public.app_settings WHERE id = 1;
  IF FOUND AND EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = v_settings.streak_timezone) THEN
    v_tz := v_settings.streak_timezone;
  END IF;
  v_today := (v_now AT TIME ZONE v_tz)::date;

  v_next_coins := v_profile.coins;
  v_next_refill := COALESCE(v_profile.last_refill_at, v_now);
  IF p_coins IS NOT NULL THEN
    IF p_coins < 0 OR p_coins > 50000 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'coins_out_of_range');
    END IF;
    v_next_coins := p_coins;
    IF v_next_coins >= 1000 OR v_profile.coins >= 1000 THEN
      v_next_refill := v_now;
    END IF;
  END IF;

  v_next_win_streak := v_profile.streak;
  v_next_best_win := v_profile.best_streak;
  IF p_win_streak IS NOT NULL THEN
    IF p_win_streak < 0 OR p_win_streak > 10000 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'win_streak_out_of_range');
    END IF;
    v_next_win_streak := p_win_streak;
    v_next_best_win := CASE
      WHEN COALESCE(p_reset_bests, false) THEN v_next_win_streak
      ELSE GREATEST(v_profile.best_streak, v_next_win_streak)
    END;
  END IF;

  v_next_login_streak := v_profile.login_streak;
  v_next_best_login := v_profile.best_login_streak;
  IF p_login_streak IS NOT NULL THEN
    IF p_login_streak < 0 OR p_login_streak > 10000 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'login_streak_out_of_range');
    END IF;
    v_next_login_streak := p_login_streak;
    v_next_best_login := CASE
      WHEN COALESCE(p_reset_bests, false) THEN v_next_login_streak
      ELSE GREATEST(v_profile.best_login_streak, v_next_login_streak)
    END;
  END IF;

  v_next_login_date := v_profile.last_login_date;
  IF p_last_login_date_mode = 'today' THEN
    v_next_login_date := v_today;
  ELSIF p_last_login_date_mode = 'yesterday' THEN
    v_next_login_date := v_today - 1;
  ELSIF p_last_login_date_mode = 'clear' THEN
    v_next_login_date := NULL;
  END IF;

  UPDATE public.profiles
    SET coins = v_next_coins,
        last_refill_at = v_next_refill,
        streak = v_next_win_streak,
        best_streak = v_next_best_win,
        login_streak = v_next_login_streak,
        best_login_streak = v_next_best_login,
        last_login_date = v_next_login_date
    WHERE id = p_target_user_id
    RETURNING * INTO v_profile;

  RETURN jsonb_build_object('ok', true, 'profile', to_jsonb(v_profile));
END;
$$;

-- 9. Admin RPC: manage global login streak settings
CREATE OR REPLACE FUNCTION public.admin_update_settings(
  p_login_streak_enabled boolean,
  p_daily_login_bonus integer,
  p_streak_timezone text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_tz text := btrim(COALESCE(p_streak_timezone, 'UTC'));
  v_settings public.app_settings%ROWTYPE;
BEGIN
  IF v_uid IS NULL OR NOT public._is_admin(v_uid) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  IF p_daily_login_bonus IS NULL OR p_daily_login_bonus < 0 OR p_daily_login_bonus > 500 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'bonus_out_of_range');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = v_tz) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_timezone');
  END IF;

  UPDATE public.app_settings
    SET login_streak_enabled = COALESCE(p_login_streak_enabled, true),
        daily_login_bonus = p_daily_login_bonus,
        streak_timezone = v_tz,
        updated_at = now()
    WHERE id = 1
    RETURNING * INTO v_settings;

  RETURN jsonb_build_object('ok', true, 'settings', to_jsonb(v_settings));
END;
$$;

-- 10. Admin RPC: cancel stuck waiting/playing rooms (with optional entry fee refund)
CREATE OR REPLACE FUNCTION public.admin_cancel_room(
  p_code text,
  p_refund boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_max_coins constant integer := 1000;
  v_hard_max constant integer := 50000;
  v_refill_amount constant integer := 50;
  v_refill_secs constant bigint := 600;
  v_code text := upper(btrim(COALESCE(p_code, '')));
  v_room public.game_rooms%ROWTYPE;
  v_pids uuid[];
  v_prof public.profiles%ROWTYPE;
  v_coins integer;
  v_last_refill timestamptz;
  v_elapsed_secs bigint;
  v_ticks bigint;
  v_next_coins integer;
  v_next_refill timestamptz;
  v_refunded boolean := false;
BEGIN
  IF v_uid IS NULL OR NOT public._is_admin(v_uid) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;
  IF v_room.status NOT IN ('waiting', 'playing') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_active');
  END IF;

  IF v_room.status = 'playing' AND COALESCE(p_refund, false) THEN
    SELECT array_agg(DISTINCT (elem->>'id')::uuid ORDER BY (elem->>'id')::uuid)
      INTO v_pids
      FROM jsonb_array_elements(v_room.players) elem;

    IF v_pids IS NOT NULL AND array_length(v_pids, 1) > 0 THEN
      PERFORM id FROM public.profiles WHERE id = ANY(v_pids) ORDER BY id FOR UPDATE;
      FOR v_prof IN SELECT * FROM public.profiles WHERE id = ANY(v_pids) ORDER BY id LOOP
        v_coins := LEAST(v_hard_max, GREATEST(0, v_prof.coins));
        v_last_refill := COALESCE(v_prof.last_refill_at, v_now);

        IF v_coins < v_max_coins THEN
          v_elapsed_secs := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (v_now - v_last_refill)))::bigint);
          v_ticks := LEAST(v_elapsed_secs / v_refill_secs, 1000);
          IF v_ticks > 0 THEN
            v_coins := LEAST(v_max_coins, v_coins + (v_ticks * v_refill_amount)::integer);
            v_last_refill := CASE
              WHEN v_coins >= v_max_coins THEN v_now
              ELSE v_last_refill + make_interval(secs => (v_ticks * v_refill_secs)::double precision)
            END;
          END IF;
        ELSE
          v_last_refill := v_now;
        END IF;

        v_next_coins := LEAST(v_hard_max, v_coins + v_room.entry_cost);
        v_next_refill := CASE WHEN v_next_coins >= v_max_coins THEN v_now ELSE v_last_refill END;

        UPDATE public.profiles
          SET coins = v_next_coins,
              last_refill_at = v_next_refill
          WHERE id = v_prof.id;
      END LOOP;
      v_refunded := true;
    END IF;
  END IF;

  UPDATE public.game_rooms
    SET status = 'cancelled',
        state = v_room.state || jsonb_build_object('cancelledByAdmin', true, 'refunded', v_refunded),
        updated_at = v_now
    WHERE code = v_code;

  RETURN jsonb_build_object('ok', true, 'code', v_code, 'refunded', v_refunded);
END;
$$;

-- 11. Lock function execution strictly
REVOKE ALL ON FUNCTION public._is_admin(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_profile(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.sync_wallet() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_get_dashboard() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_update_player(uuid, integer, integer, integer, boolean, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_update_settings(boolean, integer, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_cancel_room(text, boolean) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.create_profile(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.sync_wallet() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_dashboard() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_player(uuid, integer, integer, integer, boolean, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_settings(boolean, integer, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_cancel_room(text, boolean) TO authenticated;

COMMIT;