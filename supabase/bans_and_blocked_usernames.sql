-- ============================================================================
-- Gaming Arena — Player Bans & Blocked/Reserved Usernames
-- Run AFTER supabase/admin_and_login_streak.sql (idempotent, safe to re-run)
-- ============================================================================

BEGIN;

-- 1. Private banned users table (keeps reasons private, works even without username)
CREATE TABLE IF NOT EXISTS public.banned_users (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  reason text,
  banned_at timestamptz NOT NULL DEFAULT now(),
  banned_by uuid REFERENCES auth.users(id) ON DELETE SET NULL
);

ALTER TABLE public.banned_users ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.banned_users FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.banned_users TO service_role;

-- 2. Private blocked / reserved usernames table
CREATE TABLE IF NOT EXISTS public.blocked_usernames (
  username_lower text PRIMARY KEY CHECK (char_length(username_lower) BETWEEN 1 AND 30),
  match_type text NOT NULL DEFAULT 'exact' CHECK (match_type IN ('exact', 'contains')),
  reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.blocked_usernames ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.blocked_usernames FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.blocked_usernames TO service_role;

-- Starter reserved names (exact match only; editable/removable in /admin)
INSERT INTO public.blocked_usernames (username_lower, match_type, reason) VALUES
  ('admin', 'exact', 'Reserved'),
  ('administrator', 'exact', 'Reserved'),
  ('moderator', 'exact', 'Reserved'),
  ('mod', 'exact', 'Reserved'),
  ('system', 'exact', 'Reserved'),
  ('support', 'exact', 'Reserved'),
  ('official', 'exact', 'Reserved'),
  ('staff', 'exact', 'Reserved'),
  ('owner', 'exact', 'Reserved'),
  ('root', 'exact', 'Reserved'),
  ('gamingarena', 'exact', 'Reserved')
ON CONFLICT (username_lower) DO NOTHING;

-- 3. Internal helper: check whether a user is banned
CREATE OR REPLACE FUNCTION public._is_banned(p_uid uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.banned_users WHERE user_id = p_uid
  );
$$;

-- 4. Update create_profile: enforce bans & blocked/reserved usernames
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
  v_ban public.banned_users%ROWTYPE;
  v_is_banned boolean := false;
  v_tz text := 'UTC';
  v_today date;
  v_init_streak integer := 0;
  v_init_date date := NULL;
  v_profile public.profiles%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_ban FROM public.banned_users WHERE user_id = v_uid;
  v_is_banned := FOUND;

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
      'is_banned', v_is_banned,
      'banned_reason', CASE WHEN v_is_banned THEN v_ban.reason ELSE NULL END,
      'banned_at', CASE WHEN v_is_banned THEN v_ban.banned_at ELSE NULL END,
      'last_refill_at', v_profile.last_refill_at,
      'server_now', v_now
    );
  END IF;

  IF v_is_banned THEN
    RAISE EXCEPTION 'This account is suspended.' USING ERRCODE = '42501';
  END IF;

  IF char_length(v_username) < 3 OR char_length(v_username) > 20 THEN
    RAISE EXCEPTION 'Username must be 3 to 20 characters.' USING ERRCODE = '22023';
  END IF;

  IF v_username !~ '^[a-zA-Z0-9_.-]+$' THEN
    RAISE EXCEPTION 'Use only letters, numbers, dots, dashes, or underscores.' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.blocked_usernames b
    WHERE (b.match_type = 'exact' AND lower(v_username) = b.username_lower)
       OR (b.match_type = 'contains' AND strpos(lower(v_username), b.username_lower) > 0)
  ) THEN
    RAISE EXCEPTION 'That username is not allowed. Choose another one.' USING ERRCODE = '22023';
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
    'is_banned', false,
    'banned_reason', NULL,
    'banned_at', NULL,
    'last_refill_at', v_profile.last_refill_at,
    'server_now', v_now
  );
END;
$$;

-- 5. Update sync_wallet: return ban status and freeze refills/bonuses if banned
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
  v_ban public.banned_users%ROWTYPE;
  v_is_banned boolean := false;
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

  SELECT * INTO v_ban FROM public.banned_users WHERE user_id = v_uid;
  v_is_banned := FOUND;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid FOR UPDATE;
  IF NOT FOUND THEN
    IF v_is_banned THEN
      RETURN jsonb_build_object(
        'ok', false,
        'error', 'account_banned',
        'is_banned', true,
        'banned_reason', v_ban.reason,
        'banned_at', v_ban.banned_at,
        'server_now', v_now
      );
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;

  IF v_is_banned THEN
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
      'daily_bonus_awarded', 0,
      'is_admin', public._is_admin(v_uid),
      'is_banned', true,
      'banned_reason', v_ban.reason,
      'banned_at', v_ban.banned_at,
      'last_refill_at', v_profile.last_refill_at,
      'server_now', v_now
    );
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

  -- Daily login streak (resets to 1 after missing a full calendar day)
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
    'is_banned', false,
    'banned_reason', NULL,
    'banned_at', NULL,
    'last_refill_at', v_profile.last_refill_at,
    'server_now', v_now
  );
END;
$$;

-- 6. Block banned players from solo/bot/local sessions
CREATE OR REPLACE FUNCTION public.start_game_session(
  p_game_id text,
  p_mode text DEFAULT 'default'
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
  v_mode text := lower(btrim(COALESCE(p_mode, 'default')));
  v_valid_mode boolean;
  v_entry_cost integer;
  v_profile public.profiles%ROWTYPE;
  v_coins integer;
  v_last_refill timestamptz;
  v_elapsed_secs bigint;
  v_ticks bigint;
  v_was_full boolean;
  v_next_coins integer;
  v_next_last_refill timestamptz;
  v_ticket_id uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  IF public._is_banned(v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  IF v_mode = '' THEN
    v_mode := 'default';
  END IF;

  v_entry_cost := public.get_game_entry_cost(p_game_id);
  IF v_entry_cost IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_game');
  END IF;

  v_valid_mode := CASE p_game_id
    WHEN 'snake' THEN v_mode = 'default'
    WHEN '2048' THEN v_mode = 'default'
    WHEN 'solitaire' THEN v_mode = 'default'
    WHEN 'minesweeper' THEN v_mode IN ('default', 'easy', 'medium', 'hard')
    WHEN 'sudoku' THEN v_mode IN ('default', 'easy', 'medium', 'hard', 'daily')
    WHEN 'dots-and-boxes' THEN v_mode IN ('default', 'bot_2p', 'bot_3p', 'bot_4p', 'local_pvp')
    WHEN 'chess' THEN v_mode IN ('default', 'bot_easy', 'bot_medium', 'bot_hard', 'local_pvp')
    WHEN 'ludo' THEN v_mode IN ('default', 'bot_2p', 'bot_3p', 'bot_4p', 'local_pvp')
    ELSE false
  END;

  IF NOT v_valid_mode THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_mode');
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;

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

  IF v_coins < v_entry_cost THEN
    IF v_coins IS DISTINCT FROM v_profile.coins
       OR v_last_refill IS DISTINCT FROM v_profile.last_refill_at THEN
      UPDATE public.profiles
        SET coins = v_coins, last_refill_at = v_last_refill
        WHERE id = v_uid;
    END IF;

    RETURN jsonb_build_object(
      'ok', false,
      'error', 'insufficient_coins',
      'entry_cost', v_entry_cost,
      'coins', v_coins,
      'streak', v_profile.streak,
      'best_streak', v_profile.best_streak,
      'last_refill_at', v_last_refill,
      'server_now', v_now
    );
  END IF;

  UPDATE public.game_tickets
    SET status = 'abandoned', settled_at = v_now
    WHERE user_id = v_uid AND game_id = p_game_id AND status = 'active';

  v_was_full := v_coins >= v_max_coins;
  v_next_coins := v_coins - v_entry_cost;
  v_next_last_refill := CASE
    WHEN v_was_full OR v_next_coins >= v_max_coins THEN v_now
    ELSE v_last_refill
  END;

  UPDATE public.profiles
    SET coins = v_next_coins,
        last_refill_at = v_next_last_refill
    WHERE id = v_uid
    RETURNING * INTO v_profile;

  INSERT INTO public.game_tickets (user_id, game_id, mode, entry_cost, status)
  VALUES (v_uid, p_game_id, v_mode, v_entry_cost, 'active')
  RETURNING id INTO v_ticket_id;

  RETURN jsonb_build_object(
    'ok', true,
    'ticket_id', v_ticket_id,
    'mode', v_mode,
    'entry_cost', v_entry_cost,
    'coins', v_profile.coins,
    'streak', v_profile.streak,
    'best_streak', v_profile.best_streak,
    'last_refill_at', v_profile.last_refill_at,
    'server_now', v_now
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.finish_game_session(
  p_ticket_id uuid,
  p_won boolean,
  p_score integer DEFAULT NULL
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
  v_ticket public.game_tickets%ROWTYPE;
  v_profile public.profiles%ROWTYPE;
  v_coins integer;
  v_last_refill timestamptz;
  v_elapsed_secs bigint;
  v_ticks bigint;
  v_recent_wins integer;
  v_next_streak integer;
  v_multiplier numeric;
  v_payout integer := 0;
  v_trophies integer := 0;
  v_safe_score integer := NULL;
  v_next_coins integer;
  v_next_last_refill timestamptz;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  IF public._is_banned(v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  IF p_ticket_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_ticket');
  END IF;

  SELECT * INTO v_ticket
    FROM public.game_tickets
    WHERE id = p_ticket_id AND user_id = v_uid
    FOR UPDATE;

  IF NOT FOUND OR v_ticket.status <> 'active' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_or_used_ticket');
  END IF;

  IF p_won AND v_ticket.mode <> 'local_pvp' THEN
    IF v_now - v_ticket.created_at < interval '2 seconds' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'too_fast');
    END IF;

    SELECT count(*) INTO v_recent_wins
      FROM public.game_tickets
      WHERE user_id = v_uid
        AND status = 'won'
        AND mode <> 'local_pvp'
        AND settled_at > v_now - interval '1 minute';

    IF v_recent_wins >= 6 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'rate_limited');
    END IF;
  END IF;

  IF p_score IS NOT NULL AND p_score >= 0 THEN
    v_safe_score := CASE v_ticket.game_id
      WHEN 'snake' THEN LEAST(p_score, 10000)
      WHEN '2048' THEN LEAST(p_score, 500000)
      ELSE LEAST(p_score, 100000)
    END;
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;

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

  IF v_ticket.mode = 'local_pvp' THEN
    IF p_won THEN
      v_multiplier := 1.0;
      v_payout := v_ticket.entry_cost;
      v_next_coins := LEAST(v_hard_max, v_coins + v_payout);
    ELSE
      v_multiplier := 0;
      v_payout := 0;
      v_next_coins := v_coins;
    END IF;

    v_trophies := 0;
    v_next_last_refill := CASE WHEN v_next_coins >= v_max_coins THEN v_now ELSE v_last_refill END;

    UPDATE public.profiles
      SET coins = v_next_coins,
          last_refill_at = v_next_last_refill
      WHERE id = v_uid
      RETURNING * INTO v_profile;

    UPDATE public.game_tickets
      SET status = CASE WHEN p_won THEN 'won' ELSE 'lost' END,
          score = v_safe_score,
          payout = v_payout,
          settled_at = v_now
      WHERE id = v_ticket.id;
  ELSIF p_won THEN
    v_next_streak := v_profile.streak + 1;
    v_multiplier := CASE
      WHEN v_next_streak <= 1 THEN 1.0
      ELSE LEAST(2.0, 1.0 + (v_next_streak - 1) * 0.25)
    END;
    v_payout := ROUND((v_ticket.entry_cost * v_multiplier)::numeric)::integer;
    v_next_coins := LEAST(v_hard_max, v_coins + v_payout);
    v_next_last_refill := CASE WHEN v_next_coins >= v_max_coins THEN v_now ELSE v_last_refill END;
    v_trophies := public.get_game_trophies(v_ticket.game_id, v_ticket.mode, v_safe_score);

    UPDATE public.profiles
      SET coins = v_next_coins,
          last_refill_at = v_next_last_refill,
          streak = v_next_streak,
          best_streak = GREATEST(best_streak, v_next_streak)
      WHERE id = v_uid
      RETURNING * INTO v_profile;

    UPDATE public.game_tickets
      SET status = 'won',
          score = v_safe_score,
          payout = v_payout,
          settled_at = v_now
      WHERE id = v_ticket.id;

    INSERT INTO public.leaderboard_scores (user_id, game_id, wins, trophies, best_score, updated_at)
    VALUES (v_uid, v_ticket.game_id, 1, v_trophies, COALESCE(v_safe_score, 0), v_now)
    ON CONFLICT (user_id, game_id) DO UPDATE SET
      wins = public.leaderboard_scores.wins + 1,
      trophies = public.leaderboard_scores.trophies + v_trophies,
      best_score = GREATEST(public.leaderboard_scores.best_score, EXCLUDED.best_score),
      updated_at = v_now;
  ELSE
    v_multiplier := 0;

    UPDATE public.profiles
      SET coins = v_coins,
          last_refill_at = v_last_refill,
          streak = 0
      WHERE id = v_uid
      RETURNING * INTO v_profile;

    UPDATE public.game_tickets
      SET status = 'lost',
          score = v_safe_score,
          payout = 0,
          settled_at = v_now
      WHERE id = v_ticket.id;

    IF v_safe_score IS NOT NULL AND v_safe_score > 0 THEN
      INSERT INTO public.leaderboard_scores (user_id, game_id, wins, trophies, best_score, updated_at)
      VALUES (v_uid, v_ticket.game_id, 0, 0, v_safe_score, v_now)
      ON CONFLICT (user_id, game_id) DO UPDATE SET
        best_score = GREATEST(public.leaderboard_scores.best_score, EXCLUDED.best_score),
        updated_at = v_now;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'mode', v_ticket.mode,
    'payout', v_payout,
    'multiplier', v_multiplier,
    'trophies', v_trophies,
    'coins', v_profile.coins,
    'streak', v_profile.streak,
    'best_streak', v_profile.best_streak,
    'last_refill_at', v_profile.last_refill_at,
    'server_now', v_now
  );
END;
$$;

-- 7. Enforce bans across ALL online multiplayer RPCs (create, cancel, join/rejoin, move/roll, finish)
-- Preserves rejoin, passive refill sync, and deterministic row-lock ordering.

CREATE OR REPLACE FUNCTION public.online_create_chess_room(
  p_user_id uuid,
  p_is_public boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_max_coins constant integer := 1000;
  v_hard_max constant integer := 50000;
  v_refill_amount constant integer := 50;
  v_refill_secs constant bigint := 600;
  v_cost constant integer := public.get_game_entry_cost('chess');
  v_chars constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_prof public.profiles%ROWTYPE;
  v_coins integer;
  v_last_refill timestamptz;
  v_elapsed_secs bigint;
  v_ticks bigint;
  v_code text;
  v_i integer;
  v_try integer;
  v_room public.game_rooms%ROWTYPE;
BEGIN
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  SELECT * INTO v_prof FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;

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
      UPDATE public.profiles SET coins = v_coins, last_refill_at = v_last_refill WHERE id = p_user_id;
    END IF;
  END IF;

  IF v_coins < v_cost THEN
    RETURN jsonb_build_object('ok', false, 'error', 'insufficient_coins', 'entry_cost', v_cost, 'coins', v_coins);
  END IF;

  UPDATE public.game_rooms
    SET status = 'cancelled', updated_at = v_now
    WHERE host_id = p_user_id AND game_id = 'chess' AND status = 'waiting';

  FOR v_try IN 1..12 LOOP
    v_code := '';
    FOR v_i IN 1..6 LOOP
      v_code := v_code || substr(v_chars, floor(random() * length(v_chars) + 1)::integer, 1);
    END LOOP;

    BEGIN
      INSERT INTO public.game_rooms (
        code, game_id, host_id, entry_cost, is_public, status, players, state, updated_at
      )
      VALUES (
        v_code, 'chess', p_user_id, v_cost, COALESCE(p_is_public, true), 'waiting',
        jsonb_build_array(jsonb_build_object('id', v_prof.id::text, 'username', v_prof.username, 'color', null)),
        jsonb_build_object(
          'fen', 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
          'turn', 'w', 'ply', 0, 'history', '[]'::jsonb, 'lastMove', null,
          'turnStartedAt', null, 'result', null, 'settlement', null
        ),
        v_now
      )
      RETURNING * INTO v_room;

      RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
    EXCEPTION WHEN unique_violation THEN
      -- retry
    END;
  END LOOP;

  RETURN jsonb_build_object('ok', false, 'error', 'code_generation_failed');
END;
$$;

CREATE OR REPLACE FUNCTION public.online_cancel_chess_room(p_code text, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_code text := upper(btrim(COALESCE(p_code, '')));
  v_room public.game_rooms%ROWTYPE;
BEGIN
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND OR v_room.game_id <> 'chess' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;
  IF v_room.host_id <> p_user_id THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_host');
  END IF;
  IF v_room.status <> 'waiting' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_waiting');
  END IF;

  UPDATE public.game_rooms
    SET status = 'cancelled', updated_at = now()
    WHERE code = v_code
    RETURNING * INTO v_room;

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

CREATE OR REPLACE FUNCTION public.online_join_chess_room(p_code text, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_max_coins constant integer := 1000;
  v_hard_max constant integer := 50000;
  v_refill_amount constant integer := 50;
  v_refill_secs constant bigint := 600;
  v_code text := upper(btrim(COALESCE(p_code, '')));
  v_room public.game_rooms%ROWTYPE;
  v_first_id uuid;
  v_second_id uuid;
  v_host public.profiles%ROWTYPE;
  v_joiner public.profiles%ROWTYPE;
  v_host_coins integer;
  v_host_refill timestamptz;
  v_join_coins integer;
  v_join_refill timestamptz;
  v_elapsed_secs bigint;
  v_ticks bigint;
  v_host_is_white boolean;
  v_players jsonb;
  v_state jsonb;
BEGIN
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND OR v_room.game_id <> 'chess' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;

  IF v_room.status IN ('waiting', 'playing') AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_room.players) elem
    WHERE elem->>'id' = p_user_id::text
  ) THEN
    RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room), 'rejoined', true);
  END IF;

  IF v_room.status <> 'waiting' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_unavailable');
  END IF;
  IF public._is_banned(v_room.host_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_unavailable');
  END IF;
  IF v_room.host_id = p_user_id THEN
    RETURN jsonb_build_object('ok', false, 'error', 'cannot_join_own_room');
  END IF;
  IF jsonb_array_length(v_room.players) <> 1 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_full');
  END IF;

  v_first_id := LEAST(v_room.host_id, p_user_id);
  v_second_id := GREATEST(v_room.host_id, p_user_id);
  PERFORM id FROM public.profiles WHERE id = v_first_id FOR UPDATE;
  PERFORM id FROM public.profiles WHERE id = v_second_id FOR UPDATE;

  SELECT * INTO v_host FROM public.profiles WHERE id = v_room.host_id;
  SELECT * INTO v_joiner FROM public.profiles WHERE id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;

  v_host_coins := LEAST(v_hard_max, GREATEST(0, v_host.coins));
  v_host_refill := COALESCE(v_host.last_refill_at, v_now);
  IF v_host_coins < v_max_coins THEN
    v_elapsed_secs := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (v_now - v_host_refill)))::bigint);
    v_ticks := LEAST(v_elapsed_secs / v_refill_secs, 1000);
    IF v_ticks > 0 THEN
      v_host_coins := LEAST(v_max_coins, v_host_coins + (v_ticks * v_refill_amount)::integer);
      v_host_refill := CASE
        WHEN v_host_coins >= v_max_coins THEN v_now
        ELSE v_host_refill + make_interval(secs => (v_ticks * v_refill_secs)::double precision)
      END;
    END IF;
  ELSE
    v_host_refill := v_now;
  END IF;

  v_join_coins := LEAST(v_hard_max, GREATEST(0, v_joiner.coins));
  v_join_refill := COALESCE(v_joiner.last_refill_at, v_now);
  IF v_join_coins < v_max_coins THEN
    v_elapsed_secs := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (v_now - v_join_refill)))::bigint);
    v_ticks := LEAST(v_elapsed_secs / v_refill_secs, 1000);
    IF v_ticks > 0 THEN
      v_join_coins := LEAST(v_max_coins, v_join_coins + (v_ticks * v_refill_amount)::integer);
      v_join_refill := CASE
        WHEN v_join_coins >= v_max_coins THEN v_now
        ELSE v_join_refill + make_interval(secs => (v_ticks * v_refill_secs)::double precision)
      END;
    END IF;
  ELSE
    v_join_refill := v_now;
  END IF;

  IF v_host_coins < v_room.entry_cost THEN
    UPDATE public.profiles SET coins = v_host_coins, last_refill_at = v_host_refill WHERE id = v_host.id;
    UPDATE public.profiles SET coins = v_join_coins, last_refill_at = v_join_refill WHERE id = v_joiner.id;
    RETURN jsonb_build_object('ok', false, 'error', 'host_insufficient_coins');
  END IF;

  IF v_join_coins < v_room.entry_cost THEN
    UPDATE public.profiles SET coins = v_host_coins, last_refill_at = v_host_refill WHERE id = v_host.id;
    UPDATE public.profiles SET coins = v_join_coins, last_refill_at = v_join_refill WHERE id = v_joiner.id;
    RETURN jsonb_build_object('ok', false, 'error', 'insufficient_coins', 'entry_cost', v_room.entry_cost, 'coins', v_join_coins);
  END IF;

  UPDATE public.profiles
    SET coins = v_host_coins - v_room.entry_cost,
        last_refill_at = CASE WHEN v_host_coins >= v_max_coins OR (v_host_coins - v_room.entry_cost) >= v_max_coins THEN v_now ELSE v_host_refill END
    WHERE id = v_host.id;

  UPDATE public.profiles
    SET coins = v_join_coins - v_room.entry_cost,
        last_refill_at = CASE WHEN v_join_coins >= v_max_coins OR (v_join_coins - v_room.entry_cost) >= v_max_coins THEN v_now ELSE v_join_refill END
    WHERE id = v_joiner.id;

  v_host_is_white := random() < 0.5;
  v_players := jsonb_build_array(
    jsonb_build_object('id', v_host.id::text, 'username', v_host.username, 'color', CASE WHEN v_host_is_white THEN 'w' ELSE 'b' END),
    jsonb_build_object('id', v_joiner.id::text, 'username', v_joiner.username, 'color', CASE WHEN v_host_is_white THEN 'b' ELSE 'w' END)
  );

  v_state := jsonb_build_object(
    'fen', 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    'turn', 'w', 'ply', 0, 'history', '[]'::jsonb, 'lastMove', null,
    'turnStartedAt', v_now, 'result', null, 'settlement', null
  );

  UPDATE public.game_rooms
    SET status = 'playing', players = v_players, state = v_state, updated_at = v_now
    WHERE code = v_code
    RETURNING * INTO v_room;

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

CREATE OR REPLACE FUNCTION public.online_record_chess_move(
  p_code text,
  p_expected_ply integer,
  p_next_state jsonb,
  p_winner_id uuid DEFAULT NULL,
  p_is_draw boolean DEFAULT false,
  p_result jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_code text := upper(btrim(COALESCE(p_code, '')));
  v_room public.game_rooms%ROWTYPE;
  v_turn_color text;
  v_mover_id uuid;
  v_current_ply integer;
  v_state_with_time jsonb;
BEGIN
  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND OR v_room.game_id <> 'chess' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;
  IF v_room.status <> 'playing' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'match_not_active');
  END IF;

  v_turn_color := COALESCE(NULLIF(v_room.state->>'turn', ''), split_part(COALESCE(v_room.state->>'fen', ''), ' ', 2));
  SELECT (elem->>'id')::uuid INTO v_mover_id
    FROM jsonb_array_elements(v_room.players) elem
    WHERE elem->>'color' = v_turn_color
    LIMIT 1;
  IF v_mover_id IS NOT NULL AND public._is_banned(v_mover_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  v_current_ply := COALESCE((v_room.state->>'ply')::integer, 0);
  IF v_current_ply <> p_expected_ply THEN
    RETURN jsonb_build_object('ok', false, 'error', 'stale_state');
  END IF;

  v_state_with_time := p_next_state || jsonb_build_object('turnStartedAt', v_now);

  IF p_result IS NOT NULL THEN
    v_room := public._settle_chess_room_internal(v_room, v_state_with_time, p_winner_id, p_is_draw, p_result, v_now);
    RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
  END IF;

  UPDATE public.game_rooms
    SET state = v_state_with_time, updated_at = v_now
    WHERE code = v_code
    RETURNING * INTO v_room;

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

CREATE OR REPLACE FUNCTION public.online_finish_chess_room(p_code text, p_user_id uuid, p_action text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_code text := upper(btrim(COALESCE(p_code, '')));
  v_room public.game_rooms%ROWTYPE;
  v_p1 jsonb;
  v_p2 jsonb;
  v_caller jsonb;
  v_opp jsonb;
  v_turn_started timestamptz;
  v_reason text;
  v_winner_id uuid;
  v_result jsonb;
BEGIN
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND OR v_room.game_id <> 'chess' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;
  IF v_room.status <> 'playing' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'match_not_active');
  END IF;

  v_p1 := v_room.players->0;
  v_p2 := v_room.players->1;
  IF (v_p1->>'id')::uuid = p_user_id THEN
    v_caller := v_p1;
    v_opp := v_p2;
  ELSIF (v_p2->>'id')::uuid = p_user_id THEN
    v_caller := v_p2;
    v_opp := v_p1;
  ELSE
    RETURN jsonb_build_object('ok', false, 'error', 'not_a_player');
  END IF;

  IF p_action = 'resign' THEN
    v_winner_id := (v_opp->>'id')::uuid;
    v_reason := '@' || (v_caller->>'username') || ' RESIGNED ' || chr(8212) || ' @' || (v_opp->>'username') || ' WINS!';
  ELSIF p_action = 'claim_timeout' THEN
    IF (v_room.state->>'turn') = (v_caller->>'color') THEN
      RETURN jsonb_build_object('ok', false, 'error', 'not_opponent_turn');
    END IF;
    v_turn_started := COALESCE((v_room.state->>'turnStartedAt')::timestamptz, v_room.updated_at);
    IF v_now - v_turn_started < interval '180 seconds' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'timeout_not_reached');
    END IF;
    v_winner_id := (v_caller->>'id')::uuid;
    v_reason := '@' || (v_opp->>'username') || ' TIMED OUT ' || chr(8212) || ' @' || (v_caller->>'username') || ' WINS!';
  ELSE
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_action');
  END IF;

  v_result := jsonb_build_object(
    'isOver', true,
    'winner', CASE WHEN v_winner_id = (v_p1->>'id')::uuid THEN v_p1->>'color' ELSE v_p2->>'color' END,
    'reason', v_reason
  );

  v_room := public._settle_chess_room_internal(v_room, v_room.state, v_winner_id, false, v_result, v_now);
  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

CREATE OR REPLACE FUNCTION public.online_create_dots_room(
  p_user_id uuid,
  p_is_public boolean DEFAULT true,
  p_grid_size integer DEFAULT 5
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_cost constant integer := public.get_game_entry_cost('dots-and-boxes');
  v_size integer := CASE WHEN p_grid_size IN (5, 7, 9) THEN p_grid_size ELSE 5 END;
  v_chars constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_prof public.profiles%ROWTYPE;
  v_code text;
  v_i integer;
  v_try integer;
  v_h jsonb;
  v_v jsonb;
  v_b jsonb;
  v_room public.game_rooms%ROWTYPE;
BEGIN
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  SELECT * INTO v_prof FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;
  IF v_prof.coins < v_cost THEN
    RETURN jsonb_build_object('ok', false, 'error', 'insufficient_coins', 'entry_cost', v_cost, 'coins', v_prof.coins);
  END IF;

  UPDATE public.game_rooms
    SET status = 'cancelled', updated_at = v_now
    WHERE host_id = p_user_id AND game_id = 'dots-and-boxes' AND status = 'waiting';

  SELECT jsonb_agg(arr) INTO v_h
    FROM (SELECT (SELECT jsonb_agg(NULL::int) FROM generate_series(1, v_size)) AS arr FROM generate_series(1, v_size + 1)) s;
  SELECT jsonb_agg(arr) INTO v_v
    FROM (SELECT (SELECT jsonb_agg(NULL::int) FROM generate_series(1, v_size + 1)) AS arr FROM generate_series(1, v_size)) s;
  SELECT jsonb_agg(arr) INTO v_b
    FROM (SELECT (SELECT jsonb_agg(NULL::int) FROM generate_series(1, v_size)) AS arr FROM generate_series(1, v_size)) s;

  FOR v_try IN 1..12 LOOP
    v_code := '';
    FOR v_i IN 1..6 LOOP
      v_code := v_code || substr(v_chars, floor(random() * length(v_chars) + 1)::integer, 1);
    END LOOP;

    BEGIN
      INSERT INTO public.game_rooms (
        code, game_id, host_id, entry_cost, is_public, status, players, state, updated_at
      )
      VALUES (
        v_code, 'dots-and-boxes', p_user_id, v_cost, COALESCE(p_is_public, true), 'waiting',
        jsonb_build_array(jsonb_build_object('id', v_prof.id::text, 'username', v_prof.username, 'color', '#ec4899', 'score', 0)),
        jsonb_build_object(
          'gridSize', v_size,
          'board', jsonb_build_object('hLines', v_h, 'vLines', v_v, 'boxes', v_b),
          'turnIdx', 0, 'moveCount', 0, 'turnStartedAt', null, 'result', null, 'settlement', null
        ),
        v_now
      )
      RETURNING * INTO v_room;

      RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
    EXCEPTION WHEN unique_violation THEN
      -- retry
    END;
  END LOOP;

  RETURN jsonb_build_object('ok', false, 'error', 'code_generation_failed');
END;
$$;

CREATE OR REPLACE FUNCTION public.online_cancel_dots_room(p_code text, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_code text := upper(btrim(COALESCE(p_code, '')));
  v_room public.game_rooms%ROWTYPE;
BEGIN
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND OR v_room.game_id <> 'dots-and-boxes' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;
  IF v_room.host_id <> p_user_id THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_host');
  END IF;
  IF v_room.status <> 'waiting' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_waiting');
  END IF;

  UPDATE public.game_rooms
    SET status = 'cancelled', updated_at = now()
    WHERE code = v_code
    RETURNING * INTO v_room;

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

CREATE OR REPLACE FUNCTION public.online_join_dots_room(p_code text, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_max_coins constant integer := 1000;
  v_hard_max constant integer := 50000;
  v_refill_amount constant integer := 50;
  v_refill_secs constant bigint := 600;
  v_code text := upper(btrim(COALESCE(p_code, '')));
  v_room public.game_rooms%ROWTYPE;
  v_first_id uuid;
  v_second_id uuid;
  v_host public.profiles%ROWTYPE;
  v_joiner public.profiles%ROWTYPE;
  v_host_coins integer;
  v_host_refill timestamptz;
  v_join_coins integer;
  v_join_refill timestamptz;
  v_elapsed_secs bigint;
  v_ticks bigint;
  v_players jsonb;
BEGIN
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND OR v_room.game_id <> 'dots-and-boxes' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;

  IF v_room.status IN ('waiting', 'playing') AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_room.players) elem
    WHERE elem->>'id' = p_user_id::text
  ) THEN
    RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room), 'rejoined', true);
  END IF;

  IF v_room.status <> 'waiting' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_unavailable');
  END IF;
  IF public._is_banned(v_room.host_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_unavailable');
  END IF;
  IF v_room.host_id = p_user_id THEN
    RETURN jsonb_build_object('ok', false, 'error', 'cannot_join_own_room');
  END IF;

  v_first_id := LEAST(v_room.host_id, p_user_id);
  v_second_id := GREATEST(v_room.host_id, p_user_id);
  PERFORM id FROM public.profiles WHERE id = v_first_id FOR UPDATE;
  PERFORM id FROM public.profiles WHERE id = v_second_id FOR UPDATE;

  SELECT * INTO v_host FROM public.profiles WHERE id = v_room.host_id;
  SELECT * INTO v_joiner FROM public.profiles WHERE id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;

  v_host_coins := LEAST(v_hard_max, GREATEST(0, v_host.coins));
  v_host_refill := COALESCE(v_host.last_refill_at, v_now);
  IF v_host_coins < v_max_coins THEN
    v_elapsed_secs := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (v_now - v_host_refill)))::bigint);
    v_ticks := LEAST(v_elapsed_secs / v_refill_secs, 1000);
    IF v_ticks > 0 THEN
      v_host_coins := LEAST(v_max_coins, v_host_coins + (v_ticks * v_refill_amount)::integer);
      v_host_refill := CASE
        WHEN v_host_coins >= v_max_coins THEN v_now
        ELSE v_host_refill + make_interval(secs => (v_ticks * v_refill_secs)::double precision)
      END;
    END IF;
  ELSE
    v_host_refill := v_now;
  END IF;

  v_join_coins := LEAST(v_hard_max, GREATEST(0, v_joiner.coins));
  v_join_refill := COALESCE(v_joiner.last_refill_at, v_now);
  IF v_join_coins < v_max_coins THEN
    v_elapsed_secs := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (v_now - v_join_refill)))::bigint);
    v_ticks := LEAST(v_elapsed_secs / v_refill_secs, 1000);
    IF v_ticks > 0 THEN
      v_join_coins := LEAST(v_max_coins, v_join_coins + (v_ticks * v_refill_amount)::integer);
      v_join_refill := CASE
        WHEN v_join_coins >= v_max_coins THEN v_now
        ELSE v_join_refill + make_interval(secs => (v_ticks * v_refill_secs)::double precision)
      END;
    END IF;
  ELSE
    v_join_refill := v_now;
  END IF;

  IF v_host_coins < v_room.entry_cost THEN
    UPDATE public.profiles SET coins = v_host_coins, last_refill_at = v_host_refill WHERE id = v_host.id;
    UPDATE public.profiles SET coins = v_join_coins, last_refill_at = v_join_refill WHERE id = v_joiner.id;
    RETURN jsonb_build_object('ok', false, 'error', 'host_insufficient_coins');
  END IF;

  IF v_join_coins < v_room.entry_cost THEN
    UPDATE public.profiles SET coins = v_host_coins, last_refill_at = v_host_refill WHERE id = v_host.id;
    UPDATE public.profiles SET coins = v_join_coins, last_refill_at = v_join_refill WHERE id = v_joiner.id;
    RETURN jsonb_build_object('ok', false, 'error', 'insufficient_coins', 'entry_cost', v_room.entry_cost, 'coins', v_join_coins);
  END IF;

  UPDATE public.profiles
    SET coins = v_host_coins - v_room.entry_cost,
        last_refill_at = CASE WHEN v_host_coins >= v_max_coins OR (v_host_coins - v_room.entry_cost) >= v_max_coins THEN v_now ELSE v_host_refill END
    WHERE id = v_host.id;

  UPDATE public.profiles
    SET coins = v_join_coins - v_room.entry_cost,
        last_refill_at = CASE WHEN v_join_coins >= v_max_coins OR (v_join_coins - v_room.entry_cost) >= v_max_coins THEN v_now ELSE v_join_refill END
    WHERE id = v_joiner.id;

  v_players := jsonb_build_array(
    jsonb_build_object('id', v_host.id::text, 'username', v_host.username, 'color', '#ec4899', 'score', 0),
    jsonb_build_object('id', v_joiner.id::text, 'username', v_joiner.username, 'color', '#22d3ee', 'score', 0)
  );

  UPDATE public.game_rooms
    SET status = 'playing', players = v_players,
        state = v_room.state || jsonb_build_object('turnIdx', 0, 'turnStartedAt', v_now),
        updated_at = v_now
    WHERE code = v_code
    RETURNING * INTO v_room;

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

CREATE OR REPLACE FUNCTION public.online_record_dots_move(
  p_code text,
  p_expected_moves integer,
  p_next_players jsonb,
  p_next_state jsonb,
  p_winner_id uuid DEFAULT NULL,
  p_is_tie boolean DEFAULT false,
  p_result jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_code text := upper(btrim(COALESCE(p_code, '')));
  v_room public.game_rooms%ROWTYPE;
  v_turn_idx integer;
  v_mover_id uuid;
  v_current_moves integer;
  v_state_with_time jsonb;
BEGIN
  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND OR v_room.game_id <> 'dots-and-boxes' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;
  IF v_room.status <> 'playing' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'match_not_active');
  END IF;

  v_turn_idx := COALESCE((v_room.state->>'turnIdx')::integer, 0);
  IF jsonb_typeof(v_room.players) = 'array'
     AND v_turn_idx >= 0
     AND v_turn_idx < jsonb_array_length(v_room.players) THEN
    v_mover_id := (v_room.players->v_turn_idx->>'id')::uuid;
    IF v_mover_id IS NOT NULL AND public._is_banned(v_mover_id) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
    END IF;
  END IF;

  v_current_moves := COALESCE((v_room.state->>'moveCount')::integer, 0);
  IF v_current_moves <> p_expected_moves THEN
    RETURN jsonb_build_object('ok', false, 'error', 'stale_state');
  END IF;

  v_state_with_time := p_next_state || jsonb_build_object('turnStartedAt', v_now);
  v_room.players := p_next_players;

  IF p_result IS NOT NULL THEN
    UPDATE public.game_rooms SET players = p_next_players WHERE code = v_code;
    v_room := public._settle_dots_room_internal(v_room, v_state_with_time, p_winner_id, p_is_tie, p_result, v_now);
    RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
  END IF;

  UPDATE public.game_rooms
    SET players = p_next_players, state = v_state_with_time, updated_at = v_now
    WHERE code = v_code
    RETURNING * INTO v_room;

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

CREATE OR REPLACE FUNCTION public.online_create_ludo_room(
  p_user_id uuid,
  p_is_public boolean DEFAULT true,
  p_max_players integer DEFAULT 2
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_cost constant integer := public.get_game_entry_cost('ludo');
  v_max_players integer := CASE WHEN p_max_players IN (2, 3, 4) THEN p_max_players ELSE 2 END;
  v_chars constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_prof public.profiles%ROWTYPE;
  v_code text;
  v_i integer;
  v_try integer;
  v_room public.game_rooms%ROWTYPE;
BEGIN
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  SELECT * INTO v_prof FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;
  IF v_prof.coins < v_cost THEN
    RETURN jsonb_build_object('ok', false, 'error', 'insufficient_coins', 'entry_cost', v_cost, 'coins', v_prof.coins);
  END IF;

  UPDATE public.game_rooms
    SET status = 'cancelled', updated_at = v_now
    WHERE host_id = p_user_id AND game_id = 'ludo' AND status = 'waiting';

  FOR v_try IN 1..12 LOOP
    v_code := '';
    FOR v_i IN 1..6 LOOP
      v_code := v_code || substr(v_chars, floor(random() * length(v_chars) + 1)::integer, 1);
    END LOOP;

    BEGIN
      INSERT INTO public.game_rooms (
        code, game_id, host_id, entry_cost, is_public, status, players, state, updated_at
      )
      VALUES (
        v_code, 'ludo', p_user_id, v_cost, COALESCE(p_is_public, true), 'waiting',
        jsonb_build_array(
          jsonb_build_object(
            'id', v_prof.id::text, 'username', v_prof.username, 'slotId', 0,
            'color', '#f43f5e', 'tokens', jsonb_build_array(-1, -1, -1, -1)
          )
        ),
        jsonb_build_object(
          'maxPlayers', v_max_players, 'turnIdx', 0, 'dice', null, 'moveCount', 0,
          'eventBanner', '', 'turnStartedAt', null, 'result', null, 'settlement', null
        ),
        v_now
      )
      RETURNING * INTO v_room;

      RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
    EXCEPTION WHEN unique_violation THEN
      -- retry
    END;
  END LOOP;

  RETURN jsonb_build_object('ok', false, 'error', 'code_generation_failed');
END;
$$;

CREATE OR REPLACE FUNCTION public.online_cancel_ludo_room(p_code text, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_code text := upper(btrim(COALESCE(p_code, '')));
  v_room public.game_rooms%ROWTYPE;
BEGIN
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND OR v_room.game_id <> 'ludo' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;
  IF v_room.host_id <> p_user_id THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_host');
  END IF;
  IF v_room.status <> 'waiting' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_waiting');
  END IF;

  UPDATE public.game_rooms
    SET status = 'cancelled', updated_at = now()
    WHERE code = v_code
    RETURNING * INTO v_room;

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

CREATE OR REPLACE FUNCTION public.online_join_ludo_room(p_code text, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_max_coins constant integer := 1000;
  v_hard_max constant integer := 50000;
  v_refill_amount constant integer := 50;
  v_refill_secs constant bigint := 600;
  v_code text := upper(btrim(COALESCE(p_code, '')));
  v_room public.game_rooms%ROWTYPE;
  v_max_players integer;
  v_seat_count integer;
  v_slot_id integer;
  v_slot_color text;
  v_joiner public.profiles%ROWTYPE;
  v_players jsonb;
  v_all_ids uuid[];
  v_p public.profiles%ROWTYPE;
  v_coins integer;
  v_refill timestamptz;
  v_elapsed_secs bigint;
  v_ticks bigint;
  v_joiner_short boolean := false;
  v_other_short boolean := false;
  v_join_coins integer := 0;
  v_status text;
BEGIN
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND OR v_room.game_id <> 'ludo' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;

  IF v_room.status IN ('waiting', 'playing') AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_room.players) elem
    WHERE elem->>'id' = p_user_id::text
  ) THEN
    RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room), 'rejoined', true);
  END IF;

  IF v_room.status <> 'waiting' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_unavailable');
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_room.players) elem
    WHERE public._is_banned((elem->>'id')::uuid)
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_unavailable');
  END IF;

  v_max_players := COALESCE((v_room.state->>'maxPlayers')::integer, 2);
  v_seat_count := jsonb_array_length(v_room.players);

  IF v_seat_count >= v_max_players THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_full');
  END IF;

  v_status := CASE WHEN v_seat_count + 1 >= v_max_players THEN 'playing' ELSE 'waiting' END;

  IF v_status = 'playing' THEN
    SELECT array_agg(DISTINCT id ORDER BY id)
      INTO v_all_ids
      FROM (
        SELECT (elem->>'id')::uuid AS id FROM jsonb_array_elements(v_room.players) elem
        UNION ALL
        SELECT p_user_id
      ) s;

    PERFORM id FROM public.profiles WHERE id = ANY(v_all_ids) ORDER BY id FOR UPDATE;

    SELECT * INTO v_joiner FROM public.profiles WHERE id = p_user_id;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
    END IF;

    FOR v_p IN SELECT * FROM public.profiles WHERE id = ANY(v_all_ids) ORDER BY id LOOP
      v_coins := LEAST(v_hard_max, GREATEST(0, v_p.coins));
      v_refill := COALESCE(v_p.last_refill_at, v_now);
      IF v_coins < v_max_coins THEN
        v_elapsed_secs := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (v_now - v_refill)))::bigint);
        v_ticks := LEAST(v_elapsed_secs / v_refill_secs, 1000);
        IF v_ticks > 0 THEN
          v_coins := LEAST(v_max_coins, v_coins + (v_ticks * v_refill_amount)::integer);
          v_refill := CASE
            WHEN v_coins >= v_max_coins THEN v_now
            ELSE v_refill + make_interval(secs => (v_ticks * v_refill_secs)::double precision)
          END;
        END IF;
      ELSE
        v_refill := v_now;
      END IF;

      IF v_coins IS DISTINCT FROM v_p.coins OR v_refill IS DISTINCT FROM v_p.last_refill_at THEN
        UPDATE public.profiles SET coins = v_coins, last_refill_at = v_refill WHERE id = v_p.id;
      END IF;

      IF v_p.id = p_user_id THEN
        v_join_coins := v_coins;
        IF v_coins < v_room.entry_cost THEN v_joiner_short := true; END IF;
      ELSIF v_coins < v_room.entry_cost THEN
        v_other_short := true;
      END IF;
    END LOOP;

    IF v_other_short THEN
      RETURN jsonb_build_object('ok', false, 'error', 'host_insufficient_coins');
    END IF;
    IF v_joiner_short THEN
      RETURN jsonb_build_object('ok', false, 'error', 'insufficient_coins', 'entry_cost', v_room.entry_cost, 'coins', v_join_coins);
    END IF;

    FOR v_p IN SELECT * FROM public.profiles WHERE id = ANY(v_all_ids) ORDER BY id LOOP
      UPDATE public.profiles
        SET coins = v_p.coins - v_room.entry_cost,
            last_refill_at = CASE
              WHEN v_p.coins >= v_max_coins OR (v_p.coins - v_room.entry_cost) >= v_max_coins THEN v_now
              ELSE COALESCE(v_p.last_refill_at, v_now)
            END
        WHERE id = v_p.id;
    END LOOP;
  ELSE
    SELECT * INTO v_joiner FROM public.profiles WHERE id = p_user_id FOR UPDATE;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
    END IF;

    v_coins := LEAST(v_hard_max, GREATEST(0, v_joiner.coins));
    v_refill := COALESCE(v_joiner.last_refill_at, v_now);
    IF v_coins < v_max_coins THEN
      v_elapsed_secs := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (v_now - v_refill)))::bigint);
      v_ticks := LEAST(v_elapsed_secs / v_refill_secs, 1000);
      IF v_ticks > 0 THEN
        v_coins := LEAST(v_max_coins, v_coins + (v_ticks * v_refill_amount)::integer);
        v_refill := CASE
          WHEN v_coins >= v_max_coins THEN v_now
          ELSE v_refill + make_interval(secs => (v_ticks * v_refill_secs)::double precision)
        END;
      END IF;
    ELSE
      v_refill := v_now;
    END IF;

    IF v_coins IS DISTINCT FROM v_joiner.coins OR v_refill IS DISTINCT FROM v_joiner.last_refill_at THEN
      UPDATE public.profiles SET coins = v_coins, last_refill_at = v_refill WHERE id = v_joiner.id;
    END IF;

    IF v_coins < v_room.entry_cost THEN
      RETURN jsonb_build_object('ok', false, 'error', 'insufficient_coins', 'entry_cost', v_room.entry_cost, 'coins', v_coins);
    END IF;
  END IF;

  v_slot_id := CASE v_seat_count
    WHEN 1 THEN 2
    WHEN 2 THEN 1
    ELSE 3
  END;
  v_slot_color := CASE v_slot_id
    WHEN 0 THEN '#f43f5e'
    WHEN 1 THEN '#22c55e'
    WHEN 2 THEN '#facc15'
    ELSE '#3b82f6'
  END;

  v_players := v_room.players || jsonb_build_array(
    jsonb_build_object(
      'id', v_joiner.id::text, 'username', v_joiner.username, 'slotId', v_slot_id,
      'color', v_slot_color, 'tokens', jsonb_build_array(-1, -1, -1, -1)
    )
  );

  UPDATE public.game_rooms
    SET status = v_status, players = v_players,
        state = v_room.state || jsonb_build_object('turnIdx', 0, 'dice', null, 'turnStartedAt', v_now),
        updated_at = v_now
    WHERE code = v_code
    RETURNING * INTO v_room;

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

CREATE OR REPLACE FUNCTION public.online_commit_ludo_state(
  p_code text,
  p_expected_moves integer,
  p_next_players jsonb,
  p_next_state jsonb,
  p_winner_id uuid DEFAULT NULL,
  p_is_tie boolean DEFAULT false,
  p_result jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_code text := upper(btrim(COALESCE(p_code, '')));
  v_room public.game_rooms%ROWTYPE;
  v_turn_idx integer;
  v_mover_id uuid;
  v_current_moves integer;
  v_state_with_time jsonb;
BEGIN
  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND OR v_room.game_id <> 'ludo' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;
  IF v_room.status <> 'playing' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'match_not_active');
  END IF;

  v_turn_idx := COALESCE((v_room.state->>'turnIdx')::integer, 0);
  IF jsonb_typeof(v_room.players) = 'array'
     AND v_turn_idx >= 0
     AND v_turn_idx < jsonb_array_length(v_room.players) THEN
    v_mover_id := (v_room.players->v_turn_idx->>'id')::uuid;
    IF v_mover_id IS NOT NULL AND public._is_banned(v_mover_id) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
    END IF;
  END IF;

  v_current_moves := COALESCE((v_room.state->>'moveCount')::integer, 0);
  IF v_current_moves <> p_expected_moves THEN
    RETURN jsonb_build_object('ok', false, 'error', 'stale_state');
  END IF;

  v_state_with_time := p_next_state || jsonb_build_object('turnStartedAt', v_now);

  IF p_result IS NOT NULL THEN
    UPDATE public.game_rooms SET players = p_next_players WHERE code = v_code;
    v_room.players := p_next_players;
    v_room := public._settle_ludo_room_internal(v_room, v_state_with_time, p_winner_id, p_is_tie, p_result, v_now);
    RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
  END IF;

  UPDATE public.game_rooms
    SET players = p_next_players, state = v_state_with_time, updated_at = v_now
    WHERE code = v_code
    RETURNING * INTO v_room;

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

-- 8. Update admin_get_dashboard: include ban info, login_streak_status, and blocked_usernames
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
    COALESCE(
      (SELECT jsonb_agg(to_jsonb(ur) ORDER BY ur.last_active_at DESC NULLS LAST, ur.created_at DESC) FROM user_rows ur),
      '[]'::jsonb
    )
  INTO v_summary, v_users;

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
    'rooms', v_rooms,
    'blocked_usernames', v_blocked
  );
END;
$$;

-- 9. Admin RPC: ban / unban any user account
CREATE OR REPLACE FUNCTION public.admin_set_ban(
  p_target_user_id uuid,
  p_banned boolean,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_cancelled integer := 0;
BEGIN
  IF v_uid IS NULL OR NOT public._is_admin(v_uid) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  IF p_target_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_user');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_target_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'user_not_found');
  END IF;

  IF COALESCE(p_banned, false) THEN
    IF p_target_user_id = v_uid THEN
      RETURN jsonb_build_object('ok', false, 'error', 'cannot_ban_self');
    END IF;
    IF public._is_admin(p_target_user_id) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'cannot_ban_admin');
    END IF;

    IF char_length(COALESCE(v_reason, '')) > 200 THEN
      v_reason := left(v_reason, 200);
    END IF;

    INSERT INTO public.banned_users (user_id, reason, banned_at, banned_by)
    VALUES (p_target_user_id, v_reason, v_now, v_uid)
    ON CONFLICT (user_id) DO UPDATE SET
      reason = EXCLUDED.reason,
      banned_at = v_now,
      banned_by = v_uid;

    UPDATE public.game_rooms
      SET status = 'cancelled',
          state = state || jsonb_build_object('cancelledByAdmin', true, 'banCancelled', true),
          updated_at = v_now
      WHERE host_id = p_target_user_id AND status = 'waiting';
    GET DIAGNOSTICS v_cancelled = ROW_COUNT;

    RETURN jsonb_build_object('ok', true, 'banned', true, 'cancelled_waiting_rooms', v_cancelled);
  ELSE
    DELETE FROM public.banned_users WHERE user_id = p_target_user_id;
    RETURN jsonb_build_object('ok', true, 'banned', false);
  END IF;
END;
$$;

-- 10. Admin RPCs: add / remove blocked or reserved username rules
CREATE OR REPLACE FUNCTION public.admin_add_blocked_username(
  p_term text,
  p_match_type text DEFAULT 'exact',
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_term text := lower(btrim(COALESCE(p_term, '')));
  v_type text := lower(btrim(COALESCE(p_match_type, 'exact')));
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
BEGIN
  IF v_uid IS NULL OR NOT public._is_admin(v_uid) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  IF v_type NOT IN ('exact', 'contains') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_match_type');
  END IF;

  IF v_term !~ '^[a-z0-9_.-]+$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_term_chars');
  END IF;

  IF v_type = 'exact' AND (char_length(v_term) < 2 OR char_length(v_term) > 20) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'exact_term_length');
  END IF;

  IF v_type = 'contains' AND (char_length(v_term) < 3 OR char_length(v_term) > 20) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'contains_term_length');
  END IF;

  IF char_length(COALESCE(v_reason, '')) > 120 THEN
    v_reason := left(v_reason, 120);
  END IF;

  INSERT INTO public.blocked_usernames (username_lower, match_type, reason, created_at)
  VALUES (v_term, v_type, v_reason, now())
  ON CONFLICT (username_lower) DO UPDATE SET
    match_type = EXCLUDED.match_type,
    reason = EXCLUDED.reason;

  RETURN jsonb_build_object('ok', true, 'username_lower', v_term, 'match_type', v_type);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_remove_blocked_username(p_term text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_term text := lower(btrim(COALESCE(p_term, '')));
BEGIN
  IF v_uid IS NULL OR NOT public._is_admin(v_uid) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  DELETE FROM public.blocked_usernames WHERE username_lower = v_term;
  RETURN jsonb_build_object('ok', true, 'username_lower', v_term);
END;
$$;

-- 11. Lock permissions strictly
REVOKE ALL ON FUNCTION public._is_banned(uuid) FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.create_profile(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.sync_wallet() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.start_game_session(text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.finish_game_session(uuid, boolean, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_get_dashboard() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_set_ban(uuid, boolean, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_add_blocked_username(text, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.admin_remove_blocked_username(text) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.create_profile(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.sync_wallet() TO authenticated;
GRANT EXECUTE ON FUNCTION public.start_game_session(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.finish_game_session(uuid, boolean, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_dashboard() TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_ban(uuid, boolean, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_add_blocked_username(text, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.admin_remove_blocked_username(text) TO authenticated;

REVOKE ALL ON FUNCTION public.online_create_chess_room(uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_cancel_chess_room(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_join_chess_room(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_record_chess_move(text, integer, jsonb, uuid, boolean, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_finish_chess_room(text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.online_create_chess_room(uuid, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_cancel_chess_room(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_join_chess_room(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_record_chess_move(text, integer, jsonb, uuid, boolean, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_finish_chess_room(text, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.online_create_dots_room(uuid, boolean, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_cancel_dots_room(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_join_dots_room(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_record_dots_move(text, integer, jsonb, jsonb, uuid, boolean, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.online_create_dots_room(uuid, boolean, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_cancel_dots_room(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_join_dots_room(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_record_dots_move(text, integer, jsonb, jsonb, uuid, boolean, jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.online_create_ludo_room(uuid, boolean, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_cancel_ludo_room(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_join_ludo_room(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_commit_ludo_state(text, integer, jsonb, jsonb, uuid, boolean, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.online_create_ludo_room(uuid, boolean, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_cancel_ludo_room(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_join_ludo_room(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_commit_ludo_state(text, integer, jsonb, jsonb, uuid, boolean, jsonb) TO service_role;

COMMIT;