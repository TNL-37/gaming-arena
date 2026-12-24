BEGIN;

-- ============================================================================
-- 1. Guest flag on public.profiles + helper
-- ============================================================================
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS is_guest boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS profiles_guest_created_idx
  ON public.profiles (created_at)
  WHERE is_guest = true;

CREATE OR REPLACE FUNCTION public._is_guest_user(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
  SELECT CASE
    WHEN p_user_id IS NULL THEN false
    ELSE (
      EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = p_user_id AND p.is_guest = true
      )
      OR EXISTS (
        SELECT 1 FROM auth.users u
        WHERE u.id = p_user_id AND COALESCE(u.is_anonymous, false) = true
      )
    )
  END;
$$;
REVOKE ALL ON FUNCTION public._is_guest_user(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._is_guest_user(uuid) TO service_role;

-- ============================================================================
-- 2. Expired guest cleanup job (daily 04:30 UTC when pg_cron is enabled)
-- ============================================================================
CREATE OR REPLACE FUNCTION public._cleanup_expired_guests()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  DELETE FROM auth.users u
  WHERE COALESCE(u.is_anonymous, false) = true
    AND u.created_at < now() - interval '24 hours'
    AND NOT EXISTS (
      SELECT 1 FROM public.game_rooms r
      WHERE r.status IN ('waiting', 'playing')
        AND (
          r.host_id = u.id
          OR r.players @> jsonb_build_array(jsonb_build_object('id', u.id::text))
        )
    );
END;
$$;
REVOKE ALL ON FUNCTION public._cleanup_expired_guests() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._cleanup_expired_guests() TO service_role;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    EXECUTE $q$
      SELECT cron.unschedule(jobid)
      FROM cron.job
      WHERE jobname = 'cleanup-expired-guests'
    $q$;
    EXECUTE $q$
      SELECT cron.schedule(
        'cleanup-expired-guests',
        '30 4 * * *',
        'SELECT public._cleanup_expired_guests();'
      )
    $q$;
  END IF;
END;
$$;

-- ============================================================================
-- 3. Block guests from picking custom usernames
-- ============================================================================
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

  IF public._is_guest_user(v_uid) THEN
    RAISE EXCEPTION 'Guests cannot set a username.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_ban FROM public.banned_users WHERE user_id = v_uid;
  v_is_banned := FOUND;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'id', v_profile.id,
      'username', CASE WHEN v_profile.is_guest THEN 'Guest' ELSE v_profile.username END,
      'is_guest', v_profile.is_guest,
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
    id, username, is_guest, coins, streak, best_streak,
    login_streak, best_login_streak, last_login_date, last_seen_at, last_refill_at
  )
  VALUES (
    v_uid, v_username, false, 1000, 0, 0,
    v_init_streak, v_init_streak, v_init_date, v_now, v_now
  )
  RETURNING * INTO v_profile;

  RETURN jsonb_build_object(
    'id', v_profile.id,
    'username', v_profile.username,
    'is_guest', false,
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
REVOKE ALL ON FUNCTION public.create_profile(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_profile(text) TO authenticated, service_role;

-- ============================================================================
-- 4. sync_wallet: auto-provision guest (500 coins, no refills, no login bonus)
-- ============================================================================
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
  v_guest_start_coins constant integer := 500;
  v_is_guest boolean := false;
  v_guest_handle text;
  v_ban public.banned_users%ROWTYPE;
  v_is_banned boolean := false;
  v_profile public.profiles%ROWTYPE;
  v_settings public.app_settings%ROWTYPE;
  v_tz text := 'UTC';
  v_today date;
  v_coins integer;
  v_last_refill timestamptz;
  v_login_streak integer;
  v_best_login_streak integer;
  v_last_login_date date;
  v_login_bonus integer := 0;
  v_should_update_seen boolean;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  v_is_guest := public._is_guest_user(v_uid);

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

    IF v_is_guest THEN
      v_guest_handle := 'guest_' || substr(replace(v_uid::text, '-', ''), 1, 12);
      INSERT INTO public.profiles (
        id, username, is_guest, coins, streak, best_streak,
        login_streak, best_login_streak, last_login_date, last_seen_at, last_refill_at
      )
      VALUES (
        v_uid, v_guest_handle, true, v_guest_start_coins, 0, 0,
        0, 0, NULL, v_now, v_now
      )
      ON CONFLICT (id) DO NOTHING;

      SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid FOR UPDATE;
    ELSE
      RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
    END IF;
  END IF;

  v_is_guest := v_is_guest OR COALESCE(v_profile.is_guest, false);

  IF v_is_banned THEN
    RETURN jsonb_build_object(
      'ok', true,
      'id', v_profile.id,
      'username', CASE WHEN v_is_guest THEN 'Guest' ELSE v_profile.username END,
      'is_guest', v_is_guest,
      'coins', v_profile.coins,
      'streak', CASE WHEN v_is_guest THEN 0 ELSE v_profile.streak END,
      'best_streak', CASE WHEN v_is_guest THEN 0 ELSE v_profile.best_streak END,
      'login_streak', CASE WHEN v_is_guest THEN 0 ELSE v_profile.login_streak END,
      'best_login_streak', CASE WHEN v_is_guest THEN 0 ELSE v_profile.best_login_streak END,
      'last_login_date', CASE WHEN v_is_guest THEN NULL ELSE v_profile.last_login_date END,
      'last_seen_at', v_profile.last_seen_at,
      'daily_bonus_awarded', 0,
      'refill_disabled', v_is_guest,
      'is_admin', CASE WHEN v_is_guest THEN false ELSE public._is_admin(v_uid) END,
      'is_banned', true,
      'banned_reason', v_ban.reason,
      'banned_at', v_ban.banned_at,
      'last_refill_at', v_profile.last_refill_at,
      'server_now', v_now
    );
  END IF;

  IF v_is_guest THEN
    RETURN jsonb_build_object(
      'ok', true,
      'id', v_profile.id,
      'username', 'Guest',
      'is_guest', true,
      'coins', v_profile.coins,
      'streak', 0,
      'best_streak', 0,
      'login_streak', 0,
      'best_login_streak', 0,
      'last_login_date', NULL,
      'last_seen_at', v_profile.last_seen_at,
      'daily_bonus_awarded', 0,
      'refill_disabled', true,
      'is_admin', false,
      'is_banned', false,
      'banned_reason', NULL,
      'banned_at', NULL,
      'last_refill_at', v_profile.last_refill_at,
      'server_now', v_now
    );
  END IF;

  SELECT * INTO v_settings FROM public.app_settings WHERE id = 1;
  IF FOUND AND EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = v_settings.streak_timezone) THEN
    v_tz := v_settings.streak_timezone;
  END IF;
  v_today := (v_now AT TIME ZONE v_tz)::date;

  -- Passive coin refill (shared helper)
  SELECT r.coins, r.last_refill_at
    INTO v_coins, v_last_refill
    FROM public._apply_coin_refill(v_profile.coins, v_profile.last_refill_at, v_now) AS r;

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
    'is_guest', false,
    'coins', v_profile.coins,
    'streak', v_profile.streak,
    'best_streak', v_profile.best_streak,
    'login_streak', v_profile.login_streak,
    'best_login_streak', v_profile.best_login_streak,
    'last_login_date', v_profile.last_login_date,
    'last_seen_at', v_profile.last_seen_at,
    'daily_bonus_awarded', v_login_bonus,
    'refill_disabled', false,
    'is_admin', public._is_admin(v_uid),
    'is_banned', false,
    'banned_reason', NULL,
    'banned_at', NULL,
    'last_refill_at', v_profile.last_refill_at,
    'server_now', v_now
  );
END;
$$;
REVOKE ALL ON FUNCTION public.sync_wallet() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_wallet() TO authenticated, service_role;

-- ============================================================================
-- 5. Solo/bot game sessions: no refills, no streaks, no trophies for guests
-- ============================================================================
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
  v_mode text := lower(btrim(COALESCE(p_mode, 'default')));
  v_valid_mode boolean;
  v_entry_cost integer;
  v_profile public.profiles%ROWTYPE;
  v_is_guest boolean := false;
  v_coins integer;
  v_last_refill timestamptz;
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

  v_is_guest := COALESCE(v_profile.is_guest, false) OR public._is_guest_user(v_uid);

  IF v_is_guest THEN
    v_coins := v_profile.coins;
    v_last_refill := v_profile.last_refill_at;
  ELSE
    SELECT r.coins, r.last_refill_at
      INTO v_coins, v_last_refill
      FROM public._apply_coin_refill(v_profile.coins, v_profile.last_refill_at, v_now) AS r;
  END IF;

  IF v_coins < v_entry_cost THEN
    IF NOT v_is_guest AND (
      v_coins IS DISTINCT FROM v_profile.coins
      OR v_last_refill IS DISTINCT FROM v_profile.last_refill_at
    ) THEN
      UPDATE public.profiles
        SET coins = v_coins, last_refill_at = v_last_refill
        WHERE id = v_uid;
    END IF;

    RETURN jsonb_build_object(
      'ok', false,
      'error', 'insufficient_coins',
      'is_guest', v_is_guest,
      'entry_cost', v_entry_cost,
      'coins', v_coins,
      'streak', CASE WHEN v_is_guest THEN 0 ELSE v_profile.streak END,
      'best_streak', CASE WHEN v_is_guest THEN 0 ELSE v_profile.best_streak END,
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
    WHEN v_is_guest THEN v_profile.last_refill_at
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
    'is_guest', v_is_guest,
    'entry_cost', v_entry_cost,
    'coins', v_profile.coins,
    'streak', CASE WHEN v_is_guest THEN 0 ELSE v_profile.streak END,
    'best_streak', CASE WHEN v_is_guest THEN 0 ELSE v_profile.best_streak END,
    'last_refill_at', v_profile.last_refill_at,
    'server_now', v_now
  );
END;
$$;
REVOKE ALL ON FUNCTION public.start_game_session(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_game_session(text, text) TO authenticated, service_role;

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
  v_daily_win_cap constant integer := 30;
  v_min_duration interval;
  v_ticket public.game_tickets%ROWTYPE;
  v_profile public.profiles%ROWTYPE;
  v_is_guest boolean := false;
  v_coins integer;
  v_last_refill timestamptz;
  v_recent_wins integer;
  v_daily_wins integer;
  v_next_streak integer;
  v_multiplier numeric;
  v_payout integer := 0;
  v_trophies integer := 0;
  v_penalty integer := 0;
  v_trophy_delta integer := 0;
  v_total_trophies integer := NULL;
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
    v_min_duration := CASE v_ticket.game_id
      WHEN 'snake' THEN interval '15 seconds'
      WHEN '2048' THEN interval '15 seconds'
      WHEN 'minesweeper' THEN interval '25 seconds'
      WHEN 'solitaire' THEN interval '25 seconds'
      WHEN 'dots-and-boxes' THEN interval '35 seconds'
      WHEN 'sudoku' THEN interval '45 seconds'
      WHEN 'chess' THEN interval '45 seconds'
      WHEN 'ludo' THEN interval '45 seconds'
      ELSE interval '15 seconds'
    END;

    IF v_now - v_ticket.created_at < v_min_duration THEN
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

    SELECT count(*) INTO v_daily_wins
      FROM public.game_tickets
      WHERE user_id = v_uid
        AND status = 'won'
        AND mode <> 'local_pvp'
        AND settled_at > v_now - interval '24 hours';

    IF v_daily_wins >= v_daily_win_cap THEN
      RETURN jsonb_build_object('ok', false, 'error', 'daily_limit_reached');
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

  v_is_guest := COALESCE(v_profile.is_guest, false) OR public._is_guest_user(v_uid);

  IF v_is_guest THEN
    v_coins := v_profile.coins;
    v_last_refill := v_profile.last_refill_at;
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
    v_trophy_delta := 0;
    v_total_trophies := NULL;

    UPDATE public.profiles
      SET coins = v_next_coins,
          streak = 0,
          best_streak = 0
      WHERE id = v_uid
      RETURNING * INTO v_profile;

    UPDATE public.game_tickets
      SET status = CASE WHEN p_won THEN 'won' ELSE 'lost' END,
          score = v_safe_score,
          payout = v_payout,
          settled_at = v_now
      WHERE id = v_ticket.id;

    RETURN jsonb_build_object(
      'ok', true,
      'mode', v_ticket.mode,
      'is_guest', true,
      'payout', v_payout,
      'multiplier', v_multiplier,
      'trophies', 0,
      'trophy_delta', 0,
      'total_game_trophies', NULL,
      'coins', v_profile.coins,
      'streak', 0,
      'best_streak', 0,
      'last_refill_at', v_profile.last_refill_at,
      'server_now', v_now
    );
  END IF;

  SELECT r.coins, r.last_refill_at
    INTO v_coins, v_last_refill
    FROM public._apply_coin_refill(v_profile.coins, v_profile.last_refill_at, v_now) AS r;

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
    v_trophy_delta := 0;
    v_total_trophies := NULL;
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

    SELECT a.applied_delta, a.new_total
      INTO v_trophy_delta, v_total_trophies
      FROM public._apply_game_trophy_change(
        v_uid,
        v_ticket.game_id,
        v_trophies,
        (v_trophies > 0),
        v_safe_score,
        v_now
      ) AS a;
  ELSE
    v_multiplier := 0;
    v_penalty := public.get_game_trophy_penalty(v_ticket.game_id, v_ticket.mode);
    v_trophies := 0;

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

    SELECT a.applied_delta, a.new_total
      INTO v_trophy_delta, v_total_trophies
      FROM public._apply_game_trophy_change(
        v_uid,
        v_ticket.game_id,
        -v_penalty,
        false,
        v_safe_score,
        v_now
      ) AS a;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'mode', v_ticket.mode,
    'is_guest', false,
    'payout', v_payout,
    'multiplier', v_multiplier,
    'trophies', v_trophies,
    'trophy_delta', v_trophy_delta,
    'total_game_trophies', v_total_trophies,
    'coins', v_profile.coins,
    'streak', v_profile.streak,
    'best_streak', v_profile.best_streak,
    'last_refill_at', v_profile.last_refill_at,
    'server_now', v_now
  );
END;
$$;
REVOKE ALL ON FUNCTION public.finish_game_session(uuid, boolean, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finish_game_session(uuid, boolean, integer) TO authenticated, service_role;

-- ============================================================================
-- 6. Trophies, Leaderboards, Elo & Social RPCs: exclude/block guests
-- ============================================================================
CREATE OR REPLACE FUNCTION public._apply_game_trophy_change(
  p_user_id uuid,
  p_game_id text,
  p_delta integer,
  p_is_win boolean,
  p_best_score integer,
  p_now timestamptz
)
RETURNS TABLE(applied_delta integer, new_total integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_prev_trophies integer := 0;
  v_next_trophies integer := 0;
  v_win_inc integer := CASE WHEN p_is_win THEN 1 ELSE 0 END;
  v_score integer := GREATEST(0, COALESCE(p_best_score, 0));
BEGIN
  IF public._is_guest_user(p_user_id) THEN
    RETURN QUERY SELECT 0, 0;
    RETURN;
  END IF;

  INSERT INTO public.leaderboard_scores (user_id, game_id, wins, trophies, best_score, updated_at)
  VALUES (p_user_id, p_game_id, 0, 0, 0, p_now)
  ON CONFLICT (user_id, game_id) DO NOTHING;

  SELECT GREATEST(0, trophies)
    INTO v_prev_trophies
    FROM public.leaderboard_scores
    WHERE user_id = p_user_id AND game_id = p_game_id
    FOR UPDATE;

  v_next_trophies := GREATEST(0, v_prev_trophies + COALESCE(p_delta, 0));

  UPDATE public.leaderboard_scores
    SET trophies = v_next_trophies,
        wins = wins + v_win_inc,
        best_score = GREATEST(best_score, v_score),
        updated_at = p_now
    WHERE user_id = p_user_id AND game_id = p_game_id;

  RETURN QUERY SELECT (v_next_trophies - v_prev_trophies), v_next_trophies;
END;
$$;
REVOKE ALL ON FUNCTION public._apply_game_trophy_change(uuid, text, integer, boolean, integer, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._apply_game_trophy_change(uuid, text, integer, boolean, integer, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.get_leaderboard(
  p_game_id text DEFAULT 'overall'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_game_id text := lower(trim(COALESCE(NULLIF(p_game_id, ''), 'overall')));
  v_top_10 jsonb := '[]'::jsonb;
  v_total_players integer := 0;
  v_my_rank jsonb := NULL;
  v_my_username text;
  v_is_caller_banned boolean := false;
  v_is_caller_guest boolean := false;
BEGIN
  IF v_game_id NOT IN (
    'overall', 'snake', '2048', 'minesweeper', 'sudoku',
    'solitaire', 'ludo', 'dots-and-boxes', 'chess'
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_game');
  END IF;

  IF v_uid IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM public.banned_users bu WHERE bu.user_id = v_uid
    ) INTO v_is_caller_banned;
    v_is_caller_guest := public._is_guest_user(v_uid);
  END IF;

  WITH aggregated AS (
    SELECT
      ls.user_id,
      p.username,
      SUM(GREATEST(0, ls.trophies))::integer AS trophies,
      SUM(GREATEST(0, ls.wins))::integer AS wins
    FROM public.leaderboard_scores ls
    JOIN public.profiles p ON p.id = ls.user_id
    WHERE (v_game_id = 'overall' OR ls.game_id = v_game_id)
      AND NOT COALESCE(p.is_guest, false)
      AND NOT EXISTS (
        SELECT 1 FROM public.banned_users bu WHERE bu.user_id = ls.user_id
      )
    GROUP BY ls.user_id, p.username
    HAVING SUM(GREATEST(0, ls.trophies)) > 0 OR SUM(GREATEST(0, ls.wins)) > 0
  ),
  ranked AS (
    SELECT
      a.user_id,
      a.username,
      a.trophies,
      a.wins,
      RANK() OVER (ORDER BY a.trophies DESC, a.wins DESC)::integer AS rank,
      ROW_NUMBER() OVER (ORDER BY a.trophies DESC, a.wins DESC, a.username ASC, a.user_id ASC)::integer AS rn
    FROM aggregated a
  )
  SELECT
    (SELECT count(*)::integer FROM ranked),
    COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'user_id', r.user_id,
            'username', r.username,
            'trophies', r.trophies,
            'wins', r.wins,
            'rank', r.rank,
            'is_me', (v_uid IS NOT NULL AND r.user_id = v_uid)
          )
          ORDER BY r.rn
        )
        FROM ranked r
        WHERE r.rn <= 10
      ),
      '[]'::jsonb
    ),
    CASE
      WHEN v_uid IS NOT NULL AND NOT v_is_caller_banned AND NOT v_is_caller_guest THEN
        (
          SELECT jsonb_build_object(
            'user_id', r.user_id,
            'username', r.username,
            'trophies', r.trophies,
            'wins', r.wins,
            'rank', r.rank,
            'in_top_10', (r.rn <= 10),
            'has_played', true
          )
          FROM ranked r
          WHERE r.user_id = v_uid
        )
      ELSE NULL
    END
  INTO v_total_players, v_top_10, v_my_rank;

  IF v_uid IS NOT NULL AND NOT v_is_caller_banned AND NOT v_is_caller_guest AND v_my_rank IS NULL THEN
    SELECT p.username INTO v_my_username
      FROM public.profiles p
      WHERE p.id = v_uid AND NOT COALESCE(p.is_guest, false);

    IF FOUND THEN
      v_my_rank := jsonb_build_object(
        'user_id', v_uid,
        'username', v_my_username,
        'trophies', 0,
        'wins', 0,
        'rank', NULL,
        'in_top_10', false,
        'has_played', false
      );
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'game_id', v_game_id,
    'total_players', v_total_players,
    'top_10', v_top_10,
    'my_rank', v_my_rank
  );
END;
$$;
REVOKE ALL ON FUNCTION public.get_leaderboard(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_leaderboard(text) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_chess_elo_leaderboard(p_category text DEFAULT 'rapid')
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_cat text := lower(btrim(COALESCE(NULLIF(p_category, ''), 'rapid')));
  v_top_10 jsonb := '[]'::jsonb;
  v_total_players integer := 0;
  v_my_rank jsonb := NULL;
  v_my_username text;
  v_is_caller_banned boolean := false;
  v_is_caller_guest boolean := false;
BEGIN
  IF v_cat NOT IN ('bullet', 'blitz', 'rapid') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_category');
  END IF;

  IF v_uid IS NOT NULL THEN
    SELECT EXISTS (SELECT 1 FROM public.banned_users bu WHERE bu.user_id = v_uid)
      INTO v_is_caller_banned;
    v_is_caller_guest := public._is_guest_user(v_uid);
  END IF;

  WITH ranked AS (
    SELECT
      cr.user_id,
      p.username,
      cr.rating,
      cr.games_played,
      cr.wins,
      cr.losses,
      cr.draws,
      RANK() OVER (ORDER BY cr.rating DESC, cr.wins DESC)::integer AS rank,
      ROW_NUMBER() OVER (ORDER BY cr.rating DESC, cr.wins DESC, p.username ASC, cr.user_id ASC)::integer AS rn
    FROM public.chess_ratings cr
    JOIN public.profiles p ON p.id = cr.user_id
    WHERE cr.category = v_cat
      AND cr.games_played > 0
      AND NOT COALESCE(p.is_guest, false)
      AND NOT EXISTS (
        SELECT 1 FROM public.banned_users bu WHERE bu.user_id = cr.user_id
      )
  )
  SELECT
    (SELECT count(*)::integer FROM ranked),
    COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'user_id', r.user_id,
            'username', r.username,
            'rating', r.rating,
            'games_played', r.games_played,
            'wins', r.wins,
            'losses', r.losses,
            'draws', r.draws,
            'rank', r.rank,
            'is_me', (v_uid IS NOT NULL AND r.user_id = v_uid)
          )
          ORDER BY r.rn
        )
        FROM ranked r
        WHERE r.rn <= 10
      ),
      '[]'::jsonb
    ),
    CASE
      WHEN v_uid IS NOT NULL AND NOT v_is_caller_banned AND NOT v_is_caller_guest THEN
        (
          SELECT jsonb_build_object(
            'user_id', r.user_id,
            'username', r.username,
            'rating', r.rating,
            'games_played', r.games_played,
            'wins', r.wins,
            'rank', r.rank,
            'in_top_10', (r.rn <= 10),
            'has_played', true
          )
          FROM ranked r
          WHERE r.user_id = v_uid
        )
      ELSE NULL
    END
  INTO v_total_players, v_top_10, v_my_rank;

  IF v_uid IS NOT NULL AND NOT v_is_caller_banned AND NOT v_is_caller_guest AND v_my_rank IS NULL THEN
    SELECT p.username INTO v_my_username
      FROM public.profiles p
      WHERE p.id = v_uid AND NOT COALESCE(p.is_guest, false);
    IF FOUND THEN
      v_my_rank := jsonb_build_object(
        'user_id', v_uid,
        'username', v_my_username,
        'rating', 1200,
        'games_played', 0,
        'wins', 0,
        'rank', NULL,
        'in_top_10', false,
        'has_played', false
      );
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'category', v_cat,
    'total_players', v_total_players,
    'top_10', v_top_10,
    'my_rank', v_my_rank
  );
END;
$$;
REVOKE ALL ON FUNCTION public.get_chess_elo_leaderboard(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_chess_elo_leaderboard(text) TO anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_my_chess_ratings()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_out jsonb := '{}'::jsonb;
  v_cat text;
  v_row public.chess_ratings%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_authenticated');
  END IF;
  IF public._is_guest_user(v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'guest_not_allowed');
  END IF;

  FOREACH v_cat IN ARRAY ARRAY['bullet', 'blitz', 'rapid'] LOOP
    SELECT * INTO v_row
      FROM public.chess_ratings
      WHERE user_id = v_uid AND category = v_cat;

    IF FOUND THEN
      v_out := v_out || jsonb_build_object(
        v_cat,
        jsonb_build_object(
          'rating', v_row.rating,
          'games_played', v_row.games_played,
          'wins', v_row.wins,
          'losses', v_row.losses,
          'draws', v_row.draws,
          'peak_rating', v_row.peak_rating
        )
      );
    ELSE
      v_out := v_out || jsonb_build_object(
        v_cat,
        jsonb_build_object(
          'rating', 1200,
          'games_played', 0,
          'wins', 0,
          'losses', 0,
          'draws', 0,
          'peak_rating', 1200
        )
      );
    END IF;
  END LOOP;

  RETURN jsonb_build_object('ok', true, 'ratings', v_out);
END;
$$;
REVOKE ALL ON FUNCTION public.get_my_chess_ratings() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_chess_ratings() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.search_players(p_query text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_q text := btrim(COALESCE(p_query, ''));
  v_escaped text;
  v_pattern text;
  v_prefix text;
  v_results jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_authenticated');
  END IF;
  IF public._is_banned(v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;
  IF public._is_guest_user(v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'guest_not_allowed');
  END IF;
  IF char_length(v_q) < 2 THEN
    RETURN jsonb_build_object('ok', true, 'players', '[]'::jsonb);
  END IF;

  v_q := left(v_q, 20);
  v_escaped := replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_');
  v_pattern := '%' || v_escaped || '%';
  v_prefix := v_escaped || '%';

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', sub.id,
        'username', sub.username,
        'relation', sub.relation
      )
      ORDER BY sub.is_prefix DESC, lower(sub.username) ASC, sub.id ASC
    ),
    '[]'::jsonb
  )
  INTO v_results
  FROM (
    SELECT
      p.id,
      p.username,
      (lower(p.username) LIKE lower(v_prefix) ESCAPE '\') AS is_prefix,
      CASE
        WHEN f.status = 'accepted' THEN 'friends'
        WHEN f.status = 'pending' AND f.requested_by = v_uid THEN 'outgoing'
        WHEN f.status = 'pending' AND f.requested_by <> v_uid THEN 'incoming'
        ELSE 'none'
      END AS relation
    FROM public.profiles p
    LEFT JOIN public.friendships f
      ON f.user_low = LEAST(v_uid, p.id)
     AND f.user_high = GREATEST(v_uid, p.id)
    WHERE p.id <> v_uid
      AND NOT COALESCE(p.is_guest, false)
      AND lower(p.username) LIKE lower(v_pattern) ESCAPE '\'
      AND NOT public._is_banned(p.id)
    ORDER BY (lower(p.username) LIKE lower(v_prefix) ESCAPE '\') DESC, lower(p.username) ASC, p.id ASC
    LIMIT 20
  ) sub;

  RETURN jsonb_build_object('ok', true, 'players', v_results);
END;
$$;
REVOKE ALL ON FUNCTION public.search_players(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_players(text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.send_friend_request(p_target_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_low uuid;
  v_high uuid;
  v_existing public.friendships%ROWTYPE;
  v_outgoing_count integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_authenticated');
  END IF;
  IF public._is_banned(v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;
  IF public._is_guest_user(v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'guest_not_allowed');
  END IF;
  IF p_target_user_id IS NULL OR p_target_user_id = v_uid THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_target');
  END IF;
  IF public._is_banned(p_target_user_id) OR public._is_guest_user(p_target_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'player_unavailable');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_target_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'player_not_found');
  END IF;

  v_low := LEAST(v_uid, p_target_user_id);
  v_high := GREATEST(v_uid, p_target_user_id);

  SELECT * INTO v_existing
    FROM public.friendships
    WHERE user_low = v_low AND user_high = v_high
    FOR UPDATE;

  IF FOUND THEN
    IF v_existing.status = 'accepted' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'already_friends');
    END IF;
    IF v_existing.requested_by = p_target_user_id THEN
      UPDATE public.friendships
        SET status = 'accepted', updated_at = v_now
        WHERE id = v_existing.id;
      RETURN jsonb_build_object('ok', true, 'status', 'accepted', 'auto_accepted', true);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'request_already_sent');
  END IF;

  SELECT count(*) INTO v_outgoing_count
    FROM public.friendships
    WHERE requested_by = v_uid AND status = 'pending';
  IF v_outgoing_count >= 25 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_many_requests');
  END IF;

  INSERT INTO public.friendships (user_low, user_high, requested_by, status, created_at, updated_at)
  VALUES (v_low, v_high, v_uid, 'pending', v_now, v_now);

  RETURN jsonb_build_object('ok', true, 'status', 'pending');
END;
$$;
REVOKE ALL ON FUNCTION public.send_friend_request(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.send_friend_request(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.send_room_invite(p_room_code text, p_to_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_code text := upper(btrim(COALESCE(p_room_code, '')));
  v_room public.game_rooms%ROWTYPE;
  v_recent_count integer := 0;
  v_invite public.room_invites%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_authenticated');
  END IF;
  IF public._is_banned(v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;
  IF public._is_guest_user(v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'guest_not_allowed');
  END IF;
  IF p_to_user_id IS NULL OR p_to_user_id = v_uid THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_target');
  END IF;
  IF public._is_banned(p_to_user_id) OR public._is_guest_user(p_to_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'player_unavailable');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.friendships f
    WHERE f.user_low = LEAST(v_uid, p_to_user_id)
      AND f.user_high = GREATEST(v_uid, p_to_user_id)
      AND f.status = 'accepted'
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_friends');
  END IF;

  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;
  IF v_room.status <> 'waiting' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_unavailable');
  END IF;

  IF v_room.host_id <> v_uid AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_room.players) elem
    WHERE (elem->>'id')::uuid = v_uid
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_in_room');
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_room.players) elem
    WHERE (elem->>'id')::uuid = p_to_user_id
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_in_room');
  END IF;

  UPDATE public.room_invites
    SET status = 'expired'
    WHERE room_code = v_code
      AND to_user_id = p_to_user_id
      AND status = 'pending'
      AND expires_at <= v_now;

  IF EXISTS (
    SELECT 1 FROM public.room_invites
    WHERE room_code = v_code
      AND to_user_id = p_to_user_id
      AND status = 'pending'
      AND expires_at > v_now
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_invited');
  END IF;

  SELECT count(*) INTO v_recent_count
    FROM public.room_invites
    WHERE from_user_id = v_uid
      AND created_at > v_now - interval '2 minutes';
  IF v_recent_count >= 15 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'rate_limited');
  END IF;

  INSERT INTO public.room_invites (
    room_code, game_id, from_user_id, to_user_id, is_public, entry_cost, status, created_at, expires_at
  )
  VALUES (
    v_code, v_room.game_id, v_uid, p_to_user_id, COALESCE(v_room.is_public, true),
    COALESCE(v_room.entry_cost, 0), 'pending', v_now, v_now + interval '5 minutes'
  )
  RETURNING * INTO v_invite;

  RETURN jsonb_build_object('ok', true, 'invite', to_jsonb(v_invite));
END;
$$;
REVOKE ALL ON FUNCTION public.send_room_invite(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.send_room_invite(text, uuid) TO authenticated, service_role;

-- ============================================================================
-- 7. Room Chat: block guests from reading (RLS helper) and sending
-- ============================================================================
CREATE OR REPLACE FUNCTION public._is_room_participant(p_room_code text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL
    AND NOT public._is_guest_user(auth.uid())
    AND EXISTS (
      SELECT 1
      FROM public.game_rooms r
      WHERE r.code = upper(btrim(COALESCE(p_room_code, '')))
        AND (
          r.host_id = auth.uid()
          OR r.players @> jsonb_build_array(jsonb_build_object('id', auth.uid()::text))
        )
    );
$$;
REVOKE ALL ON FUNCTION public._is_room_participant(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public._is_room_participant(text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.online_send_chat_message(
  p_code text,
  p_user_id uuid,
  p_kind text,
  p_body text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_code text := upper(btrim(COALESCE(p_code, '')));
  v_kind text := CASE WHEN p_kind = 'quick' THEN 'quick' ELSE 'text' END;
  v_body text := btrim(COALESCE(p_body, ''));
  v_room public.game_rooms%ROWTYPE;
  v_prof public.profiles%ROWTYPE;
  v_last_msg timestamptz;
  v_recent_count integer := 0;
  v_msg public.room_messages%ROWTYPE;
BEGIN
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;
  IF public._is_guest_user(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'guest_not_allowed');
  END IF;

  IF char_length(v_body) < 1 OR char_length(v_body) > 160 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_message');
  END IF;

  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;
  IF v_room.status NOT IN ('waiting', 'playing', 'finished') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_unavailable');
  END IF;
  IF v_room.host_id <> p_user_id AND NOT (
    v_room.players @> jsonb_build_array(jsonb_build_object('id', p_user_id::text))
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_in_room');
  END IF;

  SELECT * INTO v_prof FROM public.profiles WHERE id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;

  SELECT max(created_at), count(*) FILTER (WHERE created_at >= v_now - interval '15 seconds')
    INTO v_last_msg, v_recent_count
    FROM public.room_messages
    WHERE room_code = v_code AND sender_id = p_user_id;

  IF v_last_msg IS NOT NULL AND v_last_msg > v_now - interval '1 second' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'rate_limited');
  END IF;
  IF v_recent_count >= 8 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'rate_limited');
  END IF;

  INSERT INTO public.room_messages (room_code, sender_id, sender_username, kind, body, created_at)
  VALUES (v_code, p_user_id, v_prof.username, v_kind, v_body, v_now)
  RETURNING * INTO v_msg;

  RETURN jsonb_build_object('ok', true, 'message', to_jsonb(v_msg));
END;
$$;
REVOKE ALL ON FUNCTION public.online_send_chat_message(text, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.online_send_chat_message(text, uuid, text, text) TO service_role;

-- ============================================================================
-- 8. Online rooms: private rooms only for guests, no refills, 'Guest' name
-- ============================================================================
CREATE OR REPLACE FUNCTION public.online_enqueue_chess_match(
  p_user_id uuid,
  p_time_control text DEFAULT '10|0'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_cost constant integer := public.get_game_entry_cost('chess');
  v_raw_tc text := NULLIF(btrim(COALESCE(p_time_control, '')), '');
  v_cfg record;
  v_prof public.profiles%ROWTYPE;
  v_coins integer;
  v_last_refill timestamptz;
  v_rating integer := 1200;
  v_active_room public.game_rooms%ROWTYPE;
  v_existing public.chess_matchmaking_queue%ROWTYPE;
BEGIN
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;
  IF public._is_guest_user(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'guest_not_allowed');
  END IF;

  IF v_raw_tc IS NOT NULL AND NOT public._chess_is_valid_tc(v_raw_tc) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_time_control');
  END IF;

  SELECT * INTO v_cfg FROM public._chess_tc_config(COALESCE(v_raw_tc, '10|0'));

  UPDATE public.chess_matchmaking_queue
    SET status = 'expired'
    WHERE status = 'searching' AND expires_at <= v_now;

  SELECT * INTO v_active_room
    FROM public.game_rooms
    WHERE game_id = 'chess'
      AND status = 'playing'
      AND players @> jsonb_build_array(jsonb_build_object('id', p_user_id::text))
    ORDER BY updated_at DESC
    LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('ok', true, 'matched', true, 'rejoined', true, 'room', to_jsonb(v_active_room));
  END IF;

  SELECT * INTO v_prof FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;

  SELECT r.coins, r.last_refill_at
    INTO v_coins, v_last_refill
    FROM public._apply_coin_refill(v_prof.coins, v_prof.last_refill_at, v_now) AS r;
  IF v_coins IS DISTINCT FROM v_prof.coins OR v_last_refill IS DISTINCT FROM v_prof.last_refill_at THEN
    UPDATE public.profiles SET coins = v_coins, last_refill_at = v_last_refill WHERE id = p_user_id;
  END IF;

  IF v_coins < v_cost THEN
    RETURN jsonb_build_object('ok', false, 'error', 'insufficient_coins', 'entry_cost', v_cost, 'coins', v_coins);
  END IF;

  SELECT rating INTO v_rating
    FROM public.chess_ratings
    WHERE user_id = p_user_id AND category = v_cfg.category;
  v_rating := COALESCE(v_rating, 1200);

  UPDATE public.game_rooms
    SET status = 'cancelled', updated_at = v_now
    WHERE host_id = p_user_id AND game_id = 'chess' AND status = 'waiting' AND is_public = true;

  SELECT * INTO v_existing FROM public.chess_matchmaking_queue WHERE user_id = p_user_id FOR UPDATE;
  IF FOUND AND v_existing.status = 'searching' AND v_existing.time_control = v_cfg.tc AND v_existing.expires_at > v_now THEN
    UPDATE public.chess_matchmaking_queue
      SET last_heartbeat_at = v_now, rating = v_rating
      WHERE user_id = p_user_id;
  ELSE
    INSERT INTO public.chess_matchmaking_queue (
      user_id, time_control, category, rating, status, matched_room_code,
      joined_at, last_heartbeat_at, expires_at
    )
    VALUES (
      p_user_id, v_cfg.tc, v_cfg.category, v_rating, 'searching', NULL,
      v_now, v_now, v_now + interval '3 minutes'
    )
    ON CONFLICT (user_id) DO UPDATE SET
      time_control = EXCLUDED.time_control,
      category = EXCLUDED.category,
      rating = EXCLUDED.rating,
      status = 'searching',
      matched_room_code = NULL,
      joined_at = v_now,
      last_heartbeat_at = v_now,
      expires_at = v_now + interval '3 minutes';
  END IF;

  RETURN public._try_pair_chess_queue(p_user_id, v_now);
END;
$$;
REVOKE ALL ON FUNCTION public.online_enqueue_chess_match(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.online_enqueue_chess_match(uuid, text) TO service_role;

CREATE OR REPLACE FUNCTION public.online_create_chess_room(
  p_user_id uuid,
  p_is_public boolean DEFAULT true,
  p_time_control text DEFAULT '10|0'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_cost constant integer := public.get_game_entry_cost('chess');
  v_chars constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_raw_tc text := NULLIF(btrim(COALESCE(p_time_control, '')), '');
  v_cfg record;
  v_is_guest boolean := false;
  v_host_rating integer := 1200;
  v_prof public.profiles%ROWTYPE;
  v_coins integer;
  v_last_refill timestamptz;
  v_code text;
  v_i integer;
  v_try integer;
  v_room public.game_rooms%ROWTYPE;
BEGIN
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  v_is_guest := public._is_guest_user(p_user_id);
  IF v_is_guest AND COALESCE(p_is_public, true) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'guest_private_only');
  END IF;

  IF v_raw_tc IS NOT NULL AND NOT public._chess_is_valid_tc(v_raw_tc) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_time_control');
  END IF;

  SELECT * INTO v_cfg FROM public._chess_tc_config(COALESCE(v_raw_tc, '10|0'));

  SELECT * INTO v_prof FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;

  v_is_guest := v_is_guest OR COALESCE(v_prof.is_guest, false);
  IF v_is_guest AND COALESCE(p_is_public, true) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'guest_private_only');
  END IF;

  IF v_is_guest THEN
    v_coins := v_prof.coins;
    v_last_refill := v_prof.last_refill_at;
  ELSE
    SELECT r.coins, r.last_refill_at
      INTO v_coins, v_last_refill
      FROM public._apply_coin_refill(v_prof.coins, v_prof.last_refill_at, v_now) AS r;

    IF v_coins IS DISTINCT FROM v_prof.coins OR v_last_refill IS DISTINCT FROM v_prof.last_refill_at THEN
      UPDATE public.profiles SET coins = v_coins, last_refill_at = v_last_refill WHERE id = p_user_id;
    END IF;
  END IF;

  IF v_coins < v_cost THEN
    RETURN jsonb_build_object('ok', false, 'error', 'insufficient_coins', 'entry_cost', v_cost, 'coins', v_coins);
  END IF;

  IF NOT v_is_guest THEN
    SELECT rating INTO v_host_rating
      FROM public.chess_ratings
      WHERE user_id = p_user_id AND category = v_cfg.category;
    v_host_rating := COALESCE(v_host_rating, 1200);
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
        jsonb_build_array(
          jsonb_build_object(
            'id', v_prof.id::text,
            'username', CASE WHEN v_is_guest THEN 'Guest' ELSE v_prof.username END,
            'isGuest', v_is_guest,
            'color', null,
            'rating', CASE WHEN v_is_guest THEN NULL ELSE v_host_rating END
          )
        ),
        jsonb_build_object(
          'fen', 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
          'turn', 'w',
          'ply', 0,
          'history', '[]'::jsonb,
          'lastMove', null,
          'turnStartedAt', null,
          'timeControl', v_cfg.tc,
          'category', v_cfg.category,
          'initialMs', v_cfg.initial_ms,
          'incrementMs', v_cfg.increment_ms,
          'clocks', jsonb_build_object('w', v_cfg.initial_ms, 'b', v_cfg.initial_ms),
          'result', null,
          'settlement', null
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
REVOKE ALL ON FUNCTION public.online_create_chess_room(uuid, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.online_create_chess_room(uuid, boolean, text) TO service_role;

CREATE OR REPLACE FUNCTION public.online_join_chess_room(p_code text, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_max_coins constant integer := 1000;
  v_code text := upper(btrim(COALESCE(p_code, '')));
  v_room public.game_rooms%ROWTYPE;
  v_cfg record;
  v_first_id uuid;
  v_second_id uuid;
  v_host public.profiles%ROWTYPE;
  v_joiner public.profiles%ROWTYPE;
  v_host_is_guest boolean := false;
  v_join_is_guest boolean := false;
  v_host_coins integer;
  v_host_refill timestamptz;
  v_join_coins integer;
  v_join_refill timestamptz;
  v_host_rating integer := 1200;
  v_join_rating integer := 1200;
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

  v_join_is_guest := public._is_guest_user(p_user_id);
  IF v_join_is_guest AND COALESCE(v_room.is_public, true) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'guest_private_only');
  END IF;

  SELECT * INTO v_cfg FROM public._chess_tc_config(v_room.state->>'timeControl');

  v_first_id := LEAST(v_room.host_id, p_user_id);
  v_second_id := GREATEST(v_room.host_id, p_user_id);
  PERFORM id FROM public.profiles WHERE id = v_first_id FOR UPDATE;
  PERFORM id FROM public.profiles WHERE id = v_second_id FOR UPDATE;

  SELECT * INTO v_host FROM public.profiles WHERE id = v_room.host_id;
  SELECT * INTO v_joiner FROM public.profiles WHERE id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;

  v_host_is_guest := COALESCE(v_host.is_guest, false) OR public._is_guest_user(v_host.id);
  v_join_is_guest := v_join_is_guest OR COALESCE(v_joiner.is_guest, false);

  IF v_join_is_guest AND COALESCE(v_room.is_public, true) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'guest_private_only');
  END IF;

  IF v_host_is_guest THEN
    v_host_coins := v_host.coins;
    v_host_refill := v_host.last_refill_at;
  ELSE
    SELECT r.coins, r.last_refill_at
      INTO v_host_coins, v_host_refill
      FROM public._apply_coin_refill(v_host.coins, v_host.last_refill_at, v_now) AS r;
  END IF;

  IF v_join_is_guest THEN
    v_join_coins := v_joiner.coins;
    v_join_refill := v_joiner.last_refill_at;
  ELSE
    SELECT r.coins, r.last_refill_at
      INTO v_join_coins, v_join_refill
      FROM public._apply_coin_refill(v_joiner.coins, v_joiner.last_refill_at, v_now) AS r;
  END IF;

  IF v_host_coins < v_room.entry_cost THEN
    IF NOT v_host_is_guest THEN
      UPDATE public.profiles SET coins = v_host_coins, last_refill_at = v_host_refill WHERE id = v_host.id;
    END IF;
    IF NOT v_join_is_guest THEN
      UPDATE public.profiles SET coins = v_join_coins, last_refill_at = v_join_refill WHERE id = v_joiner.id;
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'host_insufficient_coins');
  END IF;

  IF v_join_coins < v_room.entry_cost THEN
    IF NOT v_host_is_guest THEN
      UPDATE public.profiles SET coins = v_host_coins, last_refill_at = v_host_refill WHERE id = v_host.id;
    END IF;
    IF NOT v_join_is_guest THEN
      UPDATE public.profiles SET coins = v_join_coins, last_refill_at = v_join_refill WHERE id = v_joiner.id;
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'insufficient_coins', 'entry_cost', v_room.entry_cost, 'coins', v_join_coins);
  END IF;

  UPDATE public.profiles
    SET coins = v_host_coins - v_room.entry_cost,
        last_refill_at = CASE
          WHEN v_host_is_guest THEN v_host.last_refill_at
          WHEN v_host_coins >= v_max_coins OR (v_host_coins - v_room.entry_cost) >= v_max_coins THEN v_now
          ELSE v_host_refill
        END
    WHERE id = v_host.id;

  UPDATE public.profiles
    SET coins = v_join_coins - v_room.entry_cost,
        last_refill_at = CASE
          WHEN v_join_is_guest THEN v_joiner.last_refill_at
          WHEN v_join_coins >= v_max_coins OR (v_join_coins - v_room.entry_cost) >= v_max_coins THEN v_now
          ELSE v_join_refill
        END
    WHERE id = v_joiner.id;

  IF NOT v_host_is_guest THEN
    SELECT rating INTO v_host_rating FROM public.chess_ratings WHERE user_id = v_host.id AND category = v_cfg.category;
    v_host_rating := COALESCE(v_host_rating, 1200);
  END IF;
  IF NOT v_join_is_guest THEN
    SELECT rating INTO v_join_rating FROM public.chess_ratings WHERE user_id = v_joiner.id AND category = v_cfg.category;
    v_join_rating := COALESCE(v_join_rating, 1200);
  END IF;

  v_host_is_white := random() < 0.5;
  v_players := jsonb_build_array(
    jsonb_build_object(
      'id', v_host.id::text,
      'username', CASE WHEN v_host_is_guest THEN 'Guest' ELSE v_host.username END,
      'isGuest', v_host_is_guest,
      'color', CASE WHEN v_host_is_white THEN 'w' ELSE 'b' END,
      'rating', CASE WHEN v_host_is_guest THEN NULL ELSE v_host_rating END
    ),
    jsonb_build_object(
      'id', v_joiner.id::text,
      'username', CASE WHEN v_join_is_guest THEN 'Guest' ELSE v_joiner.username END,
      'isGuest', v_join_is_guest,
      'color', CASE WHEN v_host_is_white THEN 'b' ELSE 'w' END,
      'rating', CASE WHEN v_join_is_guest THEN NULL ELSE v_join_rating END
    )
  );

  v_state := jsonb_build_object(
    'fen', 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    'turn', 'w',
    'ply', 0,
    'history', '[]'::jsonb,
    'lastMove', null,
    'turnStartedAt', v_now,
    'timeControl', v_cfg.tc,
    'category', v_cfg.category,
    'initialMs', v_cfg.initial_ms,
    'incrementMs', v_cfg.increment_ms,
    'clocks', jsonb_build_object('w', v_cfg.initial_ms, 'b', v_cfg.initial_ms),
    'result', null,
    'settlement', null
  );

  UPDATE public.game_rooms
    SET status = 'playing', players = v_players, state = v_state, updated_at = v_now
    WHERE code = v_code
    RETURNING * INTO v_room;

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;
REVOKE ALL ON FUNCTION public.online_join_chess_room(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.online_join_chess_room(text, uuid) TO service_role;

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
  v_is_guest boolean := false;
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

  v_is_guest := public._is_guest_user(p_user_id);
  IF v_is_guest AND COALESCE(p_is_public, true) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'guest_private_only');
  END IF;

  SELECT * INTO v_prof FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;

  v_is_guest := v_is_guest OR COALESCE(v_prof.is_guest, false);
  IF v_is_guest AND COALESCE(p_is_public, true) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'guest_private_only');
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
        jsonb_build_array(jsonb_build_object(
          'id', v_prof.id::text,
          'username', CASE WHEN v_is_guest THEN 'Guest' ELSE v_prof.username END,
          'isGuest', v_is_guest,
          'color', '#ec4899',
          'score', 0
        )),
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
REVOKE ALL ON FUNCTION public.online_create_dots_room(uuid, boolean, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.online_create_dots_room(uuid, boolean, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.online_join_dots_room(p_code text, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_code text := upper(btrim(COALESCE(p_code, '')));
  v_room public.game_rooms%ROWTYPE;
  v_joiner public.profiles%ROWTYPE;
  v_join_is_guest boolean := false;
  v_join_coins integer;
  v_join_refill timestamptz;
BEGIN
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND OR v_room.game_id <> 'dots-and-boxes' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;

  IF v_room.status = 'waiting' AND v_room.updated_at < v_now - interval '5 minutes' THEN
    UPDATE public.game_rooms
      SET status = 'cancelled',
          state = COALESCE(v_room.state, '{}'::jsonb) || jsonb_build_object('cancelledByCleanup', true, 'reason', 'waiting_timeout'),
          updated_at = v_now
      WHERE code = v_code;
    UPDATE public.room_invites
      SET status = 'expired'
      WHERE room_code = v_code AND status = 'pending';
    RETURN jsonb_build_object('ok', false, 'error', 'room_expired');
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
  IF jsonb_array_length(v_room.players) >= 2 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_full');
  END IF;

  v_join_is_guest := public._is_guest_user(p_user_id);
  IF v_join_is_guest AND COALESCE(v_room.is_public, true) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'guest_private_only');
  END IF;

  SELECT * INTO v_joiner FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;

  v_join_is_guest := v_join_is_guest OR COALESCE(v_joiner.is_guest, false);
  IF v_join_is_guest AND COALESCE(v_room.is_public, true) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'guest_private_only');
  END IF;

  IF v_join_is_guest THEN
    v_join_coins := v_joiner.coins;
    v_join_refill := v_joiner.last_refill_at;
  ELSE
    SELECT r.coins, r.last_refill_at
      INTO v_join_coins, v_join_refill
      FROM public._apply_coin_refill(v_joiner.coins, v_joiner.last_refill_at, v_now) AS r;

    IF v_join_coins IS DISTINCT FROM v_joiner.coins OR v_join_refill IS DISTINCT FROM v_joiner.last_refill_at THEN
      UPDATE public.profiles SET coins = v_join_coins, last_refill_at = v_join_refill WHERE id = v_joiner.id;
    END IF;
  END IF;

  IF v_join_coins < v_room.entry_cost THEN
    RETURN jsonb_build_object('ok', false, 'error', 'insufficient_coins', 'entry_cost', v_room.entry_cost, 'coins', v_join_coins);
  END IF;

  UPDATE public.game_rooms
    SET players = v_room.players || jsonb_build_array(
          jsonb_build_object(
            'id', v_joiner.id::text,
            'username', CASE WHEN v_join_is_guest THEN 'Guest' ELSE v_joiner.username END,
            'isGuest', v_join_is_guest,
            'color', '#22d3ee',
            'score', 0
          )
        ),
        updated_at = v_now
    WHERE code = v_code
    RETURNING * INTO v_room;

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;
REVOKE ALL ON FUNCTION public.online_join_dots_room(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.online_join_dots_room(text, uuid) TO service_role;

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
  v_is_guest boolean := false;
  v_prof public.profiles%ROWTYPE;
  v_code text;
  v_i integer;
  v_try integer;
  v_room public.game_rooms%ROWTYPE;
BEGIN
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  v_is_guest := public._is_guest_user(p_user_id);
  IF v_is_guest AND COALESCE(p_is_public, true) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'guest_private_only');
  END IF;

  SELECT * INTO v_prof FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;

  v_is_guest := v_is_guest OR COALESCE(v_prof.is_guest, false);
  IF v_is_guest AND COALESCE(p_is_public, true) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'guest_private_only');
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
            'id', v_prof.id::text,
            'username', CASE WHEN v_is_guest THEN 'Guest' ELSE v_prof.username END,
            'isGuest', v_is_guest,
            'slotId', 0,
            'color', '#f43f5e',
            'tokens', jsonb_build_array(-1, -1, -1, -1)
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
REVOKE ALL ON FUNCTION public.online_create_ludo_room(uuid, boolean, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.online_create_ludo_room(uuid, boolean, integer) TO service_role;

CREATE OR REPLACE FUNCTION public.online_join_ludo_room(p_code text, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_code text := upper(btrim(COALESCE(p_code, '')));
  v_room public.game_rooms%ROWTYPE;
  v_max_players integer;
  v_seat_count integer;
  v_slot_id integer;
  v_slot_color text;
  v_joiner public.profiles%ROWTYPE;
  v_join_is_guest boolean := false;
  v_coins integer;
  v_refill timestamptz;
BEGIN
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND OR v_room.game_id <> 'ludo' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;

  IF v_room.status = 'waiting' AND v_room.updated_at < v_now - interval '5 minutes' THEN
    UPDATE public.game_rooms
      SET status = 'cancelled',
          state = COALESCE(v_room.state, '{}'::jsonb) || jsonb_build_object('cancelledByCleanup', true, 'reason', 'waiting_timeout'),
          updated_at = v_now
      WHERE code = v_code;
    UPDATE public.room_invites
      SET status = 'expired'
      WHERE room_code = v_code AND status = 'pending';
    RETURN jsonb_build_object('ok', false, 'error', 'room_expired');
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

  v_join_is_guest := public._is_guest_user(p_user_id);
  IF v_join_is_guest AND COALESCE(v_room.is_public, true) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'guest_private_only');
  END IF;

  SELECT * INTO v_joiner FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;

  v_join_is_guest := v_join_is_guest OR COALESCE(v_joiner.is_guest, false);
  IF v_join_is_guest AND COALESCE(v_room.is_public, true) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'guest_private_only');
  END IF;

  IF v_join_is_guest THEN
    v_coins := v_joiner.coins;
    v_refill := v_joiner.last_refill_at;
  ELSE
    SELECT r.coins, r.last_refill_at
      INTO v_coins, v_refill
      FROM public._apply_coin_refill(v_joiner.coins, v_joiner.last_refill_at, v_now) AS r;

    IF v_coins IS DISTINCT FROM v_joiner.coins OR v_refill IS DISTINCT FROM v_joiner.last_refill_at THEN
      UPDATE public.profiles SET coins = v_coins, last_refill_at = v_refill WHERE id = v_joiner.id;
    END IF;
  END IF;

  IF v_coins < v_room.entry_cost THEN
    RETURN jsonb_build_object('ok', false, 'error', 'insufficient_coins', 'entry_cost', v_room.entry_cost, 'coins', v_coins);
  END IF;

  SELECT cand.slot
    INTO v_slot_id
    FROM unnest(ARRAY[2, 1, 3]) WITH ORDINALITY AS cand(slot, ord)
    WHERE NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(v_room.players) elem
      WHERE (elem->>'slotId')::integer = cand.slot
    )
    ORDER BY cand.ord
    LIMIT 1;
  v_slot_id := COALESCE(v_slot_id, 3);

  v_slot_color := CASE v_slot_id
    WHEN 0 THEN '#f43f5e'
    WHEN 1 THEN '#22c55e'
    WHEN 2 THEN '#facc15'
    ELSE '#3b82f6'
  END;

  UPDATE public.game_rooms
    SET players = v_room.players || jsonb_build_array(
          jsonb_build_object(
            'id', v_joiner.id::text,
            'username', CASE WHEN v_join_is_guest THEN 'Guest' ELSE v_joiner.username END,
            'isGuest', v_join_is_guest,
            'slotId', v_slot_id,
            'color', v_slot_color,
            'tokens', jsonb_build_array(-1, -1, -1, -1)
          )
        ),
        updated_at = v_now
    WHERE code = v_code
    RETURNING * INTO v_room;

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;
REVOKE ALL ON FUNCTION public.online_join_ludo_room(text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.online_join_ludo_room(text, uuid) TO service_role;

-- ============================================================================
-- 9. Settlement helpers: never refill guests, never award guest Elo/trophies
-- ============================================================================
CREATE OR REPLACE FUNCTION public._settle_chess_room_internal(
  p_room public.game_rooms,
  p_next_state jsonb,
  p_winner_id uuid,
  p_is_draw boolean,
  p_result jsonb,
  p_now timestamptz
)
RETURNS public.game_rooms
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_max_coins constant integer := 1000;
  v_hard_max constant integer := 50000;
  v_entry_cost integer := COALESCE(p_room.entry_cost, 0);
  v_is_private boolean := NOT COALESCE(p_room.is_public, true);
  v_ply integer := COALESCE(NULLIF(p_next_state->>'ply', '')::integer, 0);
  v_is_early_resign boolean := (NOT v_is_private)
    AND (NOT p_is_draw)
    AND COALESCE(p_result->>'reason', '') LIKE '%RESIGNED%'
    AND v_ply < 6;
  v_p1_id uuid := (p_room.players->0->>'id')::uuid;
  v_p2_id uuid := (p_room.players->1->>'id')::uuid;
  v_first_id uuid := LEAST(v_p1_id, v_p2_id);
  v_second_id uuid := GREATEST(v_p1_id, v_p2_id);
  v_has_guest boolean := public._is_guest_user(v_p1_id) OR public._is_guest_user(v_p2_id);
  v_unranked_reason text := CASE
    WHEN v_is_private THEN 'private_room'
    WHEN v_has_guest THEN 'guest_match'
    WHEN v_is_early_resign THEN 'early_resign'
    ELSE NULL
  END;
  v_is_unranked boolean := (v_unranked_reason IS NOT NULL);
  v_cfg record;
  v_prof public.profiles%ROWTYPE;
  v_w_prof public.profiles%ROWTYPE;
  v_l_prof public.profiles%ROWTYPE;
  v_r_first public.chess_ratings%ROWTYPE;
  v_r_second public.chess_ratings%ROWTYPE;
  v_score_first numeric;
  v_elo record;
  v_elo_changes jsonb := '{}'::jsonb;
  v_coins integer;
  v_last_refill timestamptz;
  v_loser_id uuid;
  v_next_streak integer;
  v_mult numeric;
  v_payout integer;
  v_trophies integer;
  v_penalty integer;
  v_pid uuid;
  v_prof_is_guest boolean;
  v_applied_delta integer;
  v_new_total integer;
  v_trophy_changes jsonb := '{}'::jsonb;
  v_next_coins integer;
  v_next_refill timestamptz;
  v_settlement jsonb;
  v_updated public.game_rooms%ROWTYPE;
BEGIN
  IF p_is_draw THEN
    IF p_winner_id IS NOT NULL THEN
      RAISE EXCEPTION 'Draw cannot have a winner';
    END IF;
  ELSE
    IF p_winner_id IS NULL OR (p_winner_id <> v_p1_id AND p_winner_id <> v_p2_id) THEN
      RAISE EXCEPTION 'Invalid winner id';
    END IF;
    v_loser_id := CASE WHEN p_winner_id = v_p1_id THEN v_p2_id ELSE v_p1_id END;
  END IF;

  SELECT * INTO v_cfg FROM public._chess_tc_config(p_room.state->>'timeControl');

  PERFORM id FROM public.profiles WHERE id = v_first_id FOR UPDATE;
  IF v_second_id <> v_first_id THEN
    PERFORM id FROM public.profiles WHERE id = v_second_id FOR UPDATE;
  END IF;

  IF NOT v_is_unranked THEN
    INSERT INTO public.chess_ratings (user_id, category, updated_at)
    VALUES (v_first_id, v_cfg.category, p_now)
    ON CONFLICT (user_id, category) DO NOTHING;
    SELECT * INTO v_r_first
      FROM public.chess_ratings
      WHERE user_id = v_first_id AND category = v_cfg.category
      FOR UPDATE;

    IF v_second_id <> v_first_id THEN
      INSERT INTO public.chess_ratings (user_id, category, updated_at)
      VALUES (v_second_id, v_cfg.category, p_now)
      ON CONFLICT (user_id, category) DO NOTHING;
      SELECT * INTO v_r_second
        FROM public.chess_ratings
        WHERE user_id = v_second_id AND category = v_cfg.category
        FOR UPDATE;
    ELSE
      v_r_second := v_r_first;
    END IF;

    v_score_first := CASE
      WHEN p_is_draw THEN 0.5
      WHEN v_first_id = p_winner_id THEN 1.0
      ELSE 0.0
    END;

    SELECT * INTO v_elo FROM public._chess_compute_elo(
      v_r_first.rating,
      v_r_second.rating,
      v_score_first,
      v_r_first.games_played,
      v_r_second.games_played
    );

    UPDATE public.chess_ratings
      SET rating = v_elo.rating_a,
          games_played = games_played + 1,
          wins = wins + CASE WHEN NOT p_is_draw AND v_first_id = p_winner_id THEN 1 ELSE 0 END,
          losses = losses + CASE WHEN NOT p_is_draw AND v_first_id <> p_winner_id THEN 1 ELSE 0 END,
          draws = draws + CASE WHEN p_is_draw THEN 1 ELSE 0 END,
          peak_rating = GREATEST(peak_rating, v_elo.rating_a),
          updated_at = p_now
      WHERE user_id = v_first_id AND category = v_cfg.category;

    v_elo_changes := v_elo_changes || jsonb_build_object(
      v_first_id::text,
      jsonb_build_object(
        'before', v_r_first.rating,
        'after', v_elo.rating_a,
        'delta', v_elo.delta_a,
        'category', v_cfg.category
      )
    );

    IF v_second_id <> v_first_id THEN
      UPDATE public.chess_ratings
        SET rating = v_elo.rating_b,
            games_played = games_played + 1,
            wins = wins + CASE WHEN NOT p_is_draw AND v_second_id = p_winner_id THEN 1 ELSE 0 END,
            losses = losses + CASE WHEN NOT p_is_draw AND v_second_id <> p_winner_id THEN 1 ELSE 0 END,
            draws = draws + CASE WHEN p_is_draw THEN 1 ELSE 0 END,
            peak_rating = GREATEST(peak_rating, v_elo.rating_b),
            updated_at = p_now
        WHERE user_id = v_second_id AND category = v_cfg.category;

      v_elo_changes := v_elo_changes || jsonb_build_object(
        v_second_id::text,
        jsonb_build_object(
          'before', v_r_second.rating,
          'after', v_elo.rating_b,
          'delta', v_elo.delta_b,
          'category', v_cfg.category
        )
      );
    END IF;
  END IF;

  IF p_is_draw THEN
    FOR v_prof IN
      SELECT * FROM public.profiles WHERE id IN (v_first_id, v_second_id) ORDER BY id
    LOOP
      v_prof_is_guest := COALESCE(v_prof.is_guest, false) OR public._is_guest_user(v_prof.id);
      IF v_prof_is_guest THEN
        v_coins := v_prof.coins;
        v_last_refill := v_prof.last_refill_at;
      ELSE
        SELECT r.coins, r.last_refill_at
          INTO v_coins, v_last_refill
          FROM public._apply_coin_refill(v_prof.coins, v_prof.last_refill_at, p_now) AS r;
      END IF;

      v_next_coins := LEAST(v_hard_max, v_coins + v_entry_cost);
      v_next_refill := CASE
        WHEN v_prof_is_guest THEN v_prof.last_refill_at
        WHEN v_next_coins >= v_max_coins THEN p_now
        ELSE v_last_refill
      END;

      UPDATE public.profiles
        SET coins = v_next_coins, last_refill_at = v_next_refill
        WHERE id = v_prof.id;
    END LOOP;

    v_settlement := jsonb_build_object(
      'type', 'draw',
      'ranked', (NOT v_is_unranked),
      'refund', v_entry_cost,
      'trophies', 0,
      'trophy_changes', '{}'::jsonb,
      'timeControl', v_cfg.tc,
      'category', v_cfg.category,
      'elo_changes', v_elo_changes
    );
    IF v_is_unranked THEN
      v_settlement := v_settlement || jsonb_build_object('unranked_reason', v_unranked_reason);
    END IF;
  ELSIF v_is_unranked THEN
    SELECT * INTO v_w_prof FROM public.profiles WHERE id = p_winner_id;
    v_prof_is_guest := COALESCE(v_w_prof.is_guest, false) OR public._is_guest_user(v_w_prof.id);
    IF v_prof_is_guest THEN
      v_coins := v_w_prof.coins;
      v_last_refill := v_w_prof.last_refill_at;
    ELSE
      SELECT r.coins, r.last_refill_at
        INTO v_coins, v_last_refill
        FROM public._apply_coin_refill(v_w_prof.coins, v_w_prof.last_refill_at, p_now) AS r;
    END IF;

    v_payout := v_entry_cost;
    v_mult := 1.0;
    v_next_coins := LEAST(v_hard_max, v_coins + v_payout);
    v_next_refill := CASE
      WHEN v_prof_is_guest THEN v_w_prof.last_refill_at
      WHEN v_next_coins >= v_max_coins THEN p_now
      ELSE v_last_refill
    END;

    UPDATE public.profiles
      SET coins = v_next_coins,
          last_refill_at = v_next_refill
      WHERE id = p_winner_id;

    v_settlement := jsonb_build_object(
      'type', 'win',
      'ranked', false,
      'unranked_reason', v_unranked_reason,
      'winnerId', p_winner_id,
      'loserId', v_loser_id,
      'payout', v_payout,
      'multiplier', v_mult,
      'trophies', 0,
      'trophy_changes', '{}'::jsonb,
      'timeControl', v_cfg.tc,
      'category', v_cfg.category,
      'elo_changes', '{}'::jsonb
    );
  ELSE
    SELECT * INTO v_w_prof FROM public.profiles WHERE id = p_winner_id;
    SELECT r.coins, r.last_refill_at
      INTO v_coins, v_last_refill
      FROM public._apply_coin_refill(v_w_prof.coins, v_w_prof.last_refill_at, p_now) AS r;

    v_next_streak := v_w_prof.streak + 1;
    v_mult := CASE
      WHEN v_next_streak <= 1 THEN 1.0
      ELSE LEAST(2.0, 1.0 + (v_next_streak - 1) * 0.25)
    END;
    v_payout := ROUND((v_entry_cost * v_mult)::numeric)::integer;
    v_next_coins := LEAST(v_hard_max, v_coins + v_payout);
    v_next_refill := CASE WHEN v_next_coins >= v_max_coins THEN p_now ELSE v_last_refill END;
    v_trophies := public.get_game_trophies('chess', 'online_pvp', NULL);
    v_penalty := public.get_game_trophy_penalty('chess', 'online_pvp');

    UPDATE public.profiles
      SET coins = v_next_coins,
          last_refill_at = v_next_refill,
          streak = v_next_streak,
          best_streak = GREATEST(best_streak, v_next_streak)
      WHERE id = p_winner_id;

    SELECT * INTO v_l_prof FROM public.profiles WHERE id = v_loser_id;
    SELECT r.coins, r.last_refill_at
      INTO v_coins, v_last_refill
      FROM public._apply_coin_refill(v_l_prof.coins, v_l_prof.last_refill_at, p_now) AS r;

    UPDATE public.profiles
      SET coins = v_coins,
          last_refill_at = v_last_refill,
          streak = 0
      WHERE id = v_loser_id;

    FOREACH v_pid IN ARRAY (
      SELECT ARRAY_AGG(DISTINCT u ORDER BY u) FROM unnest(ARRAY[v_first_id, v_second_id]) AS u
    ) LOOP
      SELECT a.applied_delta, a.new_total
        INTO v_applied_delta, v_new_total
        FROM public._apply_game_trophy_change(
          v_pid,
          'chess',
          CASE WHEN v_pid = p_winner_id THEN v_trophies ELSE -v_penalty END,
          (v_pid = p_winner_id),
          0,
          p_now
        ) AS a;

      v_trophy_changes := v_trophy_changes || jsonb_build_object(
        v_pid::text,
        jsonb_build_object('delta', v_applied_delta, 'total', v_new_total)
      );
    END LOOP;

    v_settlement := jsonb_build_object(
      'type', 'win',
      'ranked', true,
      'winnerId', p_winner_id,
      'loserId', v_loser_id,
      'payout', v_payout,
      'multiplier', v_mult,
      'streak', v_next_streak,
      'trophies', v_trophies,
      'trophy_changes', v_trophy_changes,
      'timeControl', v_cfg.tc,
      'category', v_cfg.category,
      'elo_changes', v_elo_changes
    );
  END IF;

  UPDATE public.game_rooms
    SET status = 'finished',
        winner_id = p_winner_id,
        state = p_next_state || jsonb_build_object('result', p_result, 'settlement', v_settlement),
        updated_at = p_now
    WHERE code = p_room.code
    RETURNING * INTO v_updated;

  RETURN v_updated;
END;
$$;
REVOKE ALL ON FUNCTION public._settle_chess_room_internal(public.game_rooms, jsonb, uuid, boolean, jsonb, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._settle_chess_room_internal(public.game_rooms, jsonb, uuid, boolean, jsonb, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public._settle_dots_room_internal(
  p_room public.game_rooms,
  p_next_state jsonb,
  p_winner_id uuid,
  p_is_tie boolean,
  p_result jsonb,
  p_now timestamptz
)
RETURNS public.game_rooms
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_max_coins constant integer := 1000;
  v_hard_max constant integer := 50000;
  v_entry_cost integer := COALESCE(p_room.entry_cost, 0);
  v_is_private boolean := NOT COALESCE(p_room.is_public, true);
  v_move_count integer := COALESCE(NULLIF(p_next_state->>'moveCount', '')::integer, 0);
  v_is_early_resign boolean := (NOT v_is_private)
    AND (NOT p_is_tie)
    AND COALESCE(p_result->>'reason', '') LIKE '%RESIGNED%'
    AND v_move_count < 6;
  v_player_ids uuid[];
  v_has_guest boolean := false;
  v_unranked_reason text;
  v_is_unranked boolean;
  v_pid uuid;
  v_prof public.profiles%ROWTYPE;
  v_prof_is_guest boolean;
  v_coins integer;
  v_last_refill timestamptz;
  v_next_streak integer;
  v_mult numeric;
  v_payout integer;
  v_trophies integer;
  v_penalty integer;
  v_applied_delta integer;
  v_new_total integer;
  v_trophy_changes jsonb := '{}'::jsonb;
  v_next_coins integer;
  v_next_refill timestamptz;
  v_settlement jsonb;
  v_updated public.game_rooms%ROWTYPE;
BEGIN
  SELECT array_agg(DISTINCT (elem->>'id')::uuid ORDER BY (elem->>'id')::uuid)
    INTO v_player_ids
    FROM jsonb_array_elements(p_room.players) AS elem;

  SELECT COALESCE(bool_or(public._is_guest_user(u)), false)
    INTO v_has_guest
    FROM unnest(v_player_ids) AS u;

  v_unranked_reason := CASE
    WHEN v_is_private THEN 'private_room'
    WHEN v_has_guest THEN 'guest_match'
    WHEN v_is_early_resign THEN 'early_resign'
    ELSE NULL
  END;
  v_is_unranked := (v_unranked_reason IS NOT NULL);

  PERFORM id FROM public.profiles WHERE id = ANY(v_player_ids) ORDER BY id FOR UPDATE;

  IF p_is_tie THEN
    FOREACH v_pid IN ARRAY v_player_ids LOOP
      SELECT * INTO v_prof FROM public.profiles WHERE id = v_pid;
      v_prof_is_guest := COALESCE(v_prof.is_guest, false) OR public._is_guest_user(v_prof.id);
      IF v_prof_is_guest THEN
        v_coins := v_prof.coins;
        v_last_refill := v_prof.last_refill_at;
      ELSE
        SELECT r.coins, r.last_refill_at
          INTO v_coins, v_last_refill
          FROM public._apply_coin_refill(v_prof.coins, v_prof.last_refill_at, p_now) AS r;
      END IF;

      v_next_coins := LEAST(v_hard_max, v_coins + v_entry_cost);
      v_next_refill := CASE
        WHEN v_prof_is_guest THEN v_prof.last_refill_at
        WHEN v_next_coins >= v_max_coins THEN p_now
        ELSE v_last_refill
      END;

      UPDATE public.profiles
        SET coins = v_next_coins, last_refill_at = v_next_refill
        WHERE id = v_pid;
    END LOOP;

    v_settlement := jsonb_build_object(
      'type', 'tie',
      'ranked', (NOT v_is_unranked),
      'refund', v_entry_cost,
      'trophies', 0,
      'trophy_changes', '{}'::jsonb
    );
    IF v_is_unranked THEN
      v_settlement := v_settlement || jsonb_build_object('unranked_reason', v_unranked_reason);
    END IF;
  ELSIF v_is_unranked THEN
    SELECT * INTO v_prof FROM public.profiles WHERE id = p_winner_id;
    v_prof_is_guest := COALESCE(v_prof.is_guest, false) OR public._is_guest_user(v_prof.id);
    IF v_prof_is_guest THEN
      v_coins := v_prof.coins;
      v_last_refill := v_prof.last_refill_at;
    ELSE
      SELECT r.coins, r.last_refill_at
        INTO v_coins, v_last_refill
        FROM public._apply_coin_refill(v_prof.coins, v_prof.last_refill_at, p_now) AS r;
    END IF;

    v_payout := v_entry_cost;
    v_mult := 1.0;
    v_next_coins := LEAST(v_hard_max, v_coins + v_payout);
    v_next_refill := CASE
      WHEN v_prof_is_guest THEN v_prof.last_refill_at
      WHEN v_next_coins >= v_max_coins THEN p_now
      ELSE v_last_refill
    END;

    UPDATE public.profiles
      SET coins = v_next_coins,
          last_refill_at = v_next_refill
      WHERE id = p_winner_id;

    v_settlement := jsonb_build_object(
      'type', 'win',
      'ranked', false,
      'unranked_reason', v_unranked_reason,
      'winnerId', p_winner_id,
      'payout', v_payout,
      'multiplier', v_mult,
      'trophies', 0,
      'trophy_changes', '{}'::jsonb
    );
  ELSE
    SELECT * INTO v_prof FROM public.profiles WHERE id = p_winner_id;
    SELECT r.coins, r.last_refill_at
      INTO v_coins, v_last_refill
      FROM public._apply_coin_refill(v_prof.coins, v_prof.last_refill_at, p_now) AS r;

    v_next_streak := v_prof.streak + 1;
    v_mult := CASE
      WHEN v_next_streak <= 1 THEN 1.0
      ELSE LEAST(2.0, 1.0 + (v_next_streak - 1) * 0.25)
    END;
    v_payout := ROUND((v_entry_cost * v_mult)::numeric)::integer;
    v_next_coins := LEAST(v_hard_max, v_coins + v_payout);
    v_next_refill := CASE WHEN v_next_coins >= v_max_coins THEN p_now ELSE v_last_refill END;
    v_trophies := public.get_game_trophies('dots-and-boxes', 'online_pvp', NULL);
    v_penalty := public.get_game_trophy_penalty('dots-and-boxes', 'online_pvp');

    UPDATE public.profiles
      SET coins = v_next_coins,
          last_refill_at = v_next_refill,
          streak = v_next_streak,
          best_streak = GREATEST(best_streak, v_next_streak)
      WHERE id = p_winner_id;

    FOREACH v_pid IN ARRAY v_player_ids LOOP
      IF v_pid <> p_winner_id THEN
        UPDATE public.profiles SET streak = 0 WHERE id = v_pid;
      END IF;

      SELECT a.applied_delta, a.new_total
        INTO v_applied_delta, v_new_total
        FROM public._apply_game_trophy_change(
          v_pid,
          'dots-and-boxes',
          CASE WHEN v_pid = p_winner_id THEN v_trophies ELSE -v_penalty END,
          (v_pid = p_winner_id),
          0,
          p_now
        ) AS a;

      v_trophy_changes := v_trophy_changes || jsonb_build_object(
        v_pid::text,
        jsonb_build_object('delta', v_applied_delta, 'total', v_new_total)
      );
    END LOOP;

    v_settlement := jsonb_build_object(
      'type', 'win',
      'ranked', true,
      'winnerId', p_winner_id,
      'payout', v_payout,
      'multiplier', v_mult,
      'streak', v_next_streak,
      'trophies', v_trophies,
      'trophy_changes', v_trophy_changes
    );
  END IF;

  UPDATE public.game_rooms
    SET status = 'finished',
        winner_id = p_winner_id,
        state = p_next_state || jsonb_build_object('result', p_result, 'settlement', v_settlement),
        updated_at = p_now
    WHERE code = p_room.code
    RETURNING * INTO v_updated;

  RETURN v_updated;
END;
$$;
REVOKE ALL ON FUNCTION public._settle_dots_room_internal(public.game_rooms, jsonb, uuid, boolean, jsonb, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._settle_dots_room_internal(public.game_rooms, jsonb, uuid, boolean, jsonb, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public._settle_ludo_room_internal(
  p_room public.game_rooms,
  p_next_state jsonb,
  p_winner_id uuid,
  p_is_tie boolean,
  p_result jsonb,
  p_now timestamptz
)
RETURNS public.game_rooms
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_max_coins constant integer := 1000;
  v_hard_max constant integer := 50000;
  v_entry_cost integer := COALESCE(p_room.entry_cost, 0);
  v_is_private boolean := NOT COALESCE(p_room.is_public, true);
  v_move_count integer := COALESCE(NULLIF(p_next_state->>'moveCount', '')::integer, 0);
  v_is_early_resign boolean := (NOT v_is_private)
    AND (NOT p_is_tie)
    AND COALESCE(p_result->>'reason', '') LIKE '%RESIGNED%'
    AND v_move_count < 8;
  v_all_ids uuid[];
  v_human_ids uuid[];
  v_bot_ids uuid[];
  v_has_guest boolean := false;
  v_unranked_reason text;
  v_is_unranked boolean;
  v_winner_is_bot boolean := false;
  v_effective_winner uuid;
  v_player_count integer := GREATEST(2, LEAST(4, jsonb_array_length(p_room.players)));
  v_mode text := CASE v_player_count
    WHEN 4 THEN 'online_4p'
    WHEN 3 THEN 'online_3p'
    ELSE 'online_2p'
  END;
  v_pid uuid;
  v_prof public.profiles%ROWTYPE;
  v_prof_is_guest boolean;
  v_coins integer;
  v_last_refill timestamptz;
  v_next_streak integer;
  v_mult numeric;
  v_payout integer;
  v_trophies integer;
  v_penalty integer;
  v_applied_delta integer;
  v_new_total integer;
  v_trophy_changes jsonb := '{}'::jsonb;
  v_next_coins integer;
  v_next_refill timestamptz;
  v_settlement jsonb;
  v_updated public.game_rooms%ROWTYPE;
BEGIN
  SELECT COALESCE(array_agg(DISTINCT (elem->>'id')::uuid ORDER BY (elem->>'id')::uuid), '{}'::uuid[])
    INTO v_all_ids
    FROM jsonb_array_elements(p_room.players) AS elem;

  SELECT COALESCE(array_agg(DISTINCT (elem->>'id')::uuid ORDER BY (elem->>'id')::uuid), '{}'::uuid[])
    INTO v_human_ids
    FROM jsonb_array_elements(p_room.players) AS elem
    WHERE NOT COALESCE((elem->>'isBot')::boolean, false);

  SELECT COALESCE(array_agg(DISTINCT (elem->>'id')::uuid ORDER BY (elem->>'id')::uuid), '{}'::uuid[])
    INTO v_bot_ids
    FROM jsonb_array_elements(p_room.players) AS elem
    WHERE COALESCE((elem->>'isBot')::boolean, false);

  SELECT COALESCE(bool_or(public._is_guest_user(u)), false)
    INTO v_has_guest
    FROM unnest(v_all_ids) AS u;

  v_unranked_reason := CASE
    WHEN v_is_private THEN 'private_room'
    WHEN v_has_guest THEN 'guest_match'
    WHEN v_is_early_resign THEN 'early_resign'
    ELSE NULL
  END;
  v_is_unranked := (v_unranked_reason IS NOT NULL);

  IF array_length(v_all_ids, 1) IS NOT NULL THEN
    PERFORM id FROM public.profiles WHERE id = ANY(v_all_ids) ORDER BY id FOR UPDATE;
  END IF;

  IF p_winner_id IS NULL THEN
    v_winner_is_bot := true;
  ELSE
    SELECT COALESCE((elem->>'isBot')::boolean, false)
      INTO v_winner_is_bot
      FROM jsonb_array_elements(p_room.players) AS elem
      WHERE elem->>'id' = p_winner_id::text
      LIMIT 1;
    v_winner_is_bot := COALESCE(v_winner_is_bot, false);
  END IF;

  v_effective_winner := CASE WHEN v_winner_is_bot THEN NULL ELSE p_winner_id END;

  IF p_is_tie THEN
    FOREACH v_pid IN ARRAY v_human_ids LOOP
      SELECT * INTO v_prof FROM public.profiles WHERE id = v_pid;
      v_prof_is_guest := COALESCE(v_prof.is_guest, false) OR public._is_guest_user(v_prof.id);
      IF v_prof_is_guest THEN
        v_coins := v_prof.coins;
        v_last_refill := v_prof.last_refill_at;
      ELSE
        SELECT r.coins, r.last_refill_at
          INTO v_coins, v_last_refill
          FROM public._apply_coin_refill(v_prof.coins, v_prof.last_refill_at, p_now) AS r;
      END IF;

      v_next_coins := LEAST(v_hard_max, v_coins + v_entry_cost);
      v_next_refill := CASE
        WHEN v_prof_is_guest THEN v_prof.last_refill_at
        WHEN v_next_coins >= v_max_coins THEN p_now
        ELSE v_last_refill
      END;

      UPDATE public.profiles
        SET coins = v_next_coins, last_refill_at = v_next_refill
        WHERE id = v_pid;
    END LOOP;

    FOREACH v_pid IN ARRAY v_bot_ids LOOP
      UPDATE public.profiles SET streak = 0 WHERE id = v_pid;
      v_trophy_changes := v_trophy_changes || jsonb_build_object(
        v_pid::text,
        jsonb_build_object('delta', 0, 'forfeited', true)
      );
    END LOOP;

    v_settlement := jsonb_build_object(
      'type', 'tie',
      'ranked', (NOT v_is_unranked),
      'refund', v_entry_cost,
      'trophies', 0,
      'trophy_changes', v_trophy_changes
    );
    IF v_is_unranked THEN
      v_settlement := v_settlement || jsonb_build_object('unranked_reason', v_unranked_reason);
    END IF;
  ELSIF v_effective_winner IS NULL THEN
    FOREACH v_pid IN ARRAY v_bot_ids LOOP
      UPDATE public.profiles SET streak = 0 WHERE id = v_pid;
      v_trophy_changes := v_trophy_changes || jsonb_build_object(
        v_pid::text,
        jsonb_build_object('delta', 0, 'forfeited', true)
      );
    END LOOP;

    IF NOT v_is_unranked THEN
      v_penalty := public.get_game_trophy_penalty('ludo', v_mode);
      FOREACH v_pid IN ARRAY v_human_ids LOOP
        UPDATE public.profiles SET streak = 0 WHERE id = v_pid;

        SELECT a.applied_delta, a.new_total
          INTO v_applied_delta, v_new_total
          FROM public._apply_game_trophy_change(v_pid, 'ludo', -v_penalty, false, 0, p_now) AS a;

        v_trophy_changes := v_trophy_changes || jsonb_build_object(
          v_pid::text,
          jsonb_build_object('delta', v_applied_delta, 'total', v_new_total)
        );
      END LOOP;
    END IF;

    v_settlement := jsonb_build_object(
      'type', 'bot_win',
      'ranked', (NOT v_is_unranked),
      'winnerId', NULL,
      'payout', 0,
      'multiplier', 1.0,
      'trophies', 0,
      'trophy_changes', v_trophy_changes
    );
    IF v_is_unranked THEN
      v_settlement := v_settlement || jsonb_build_object('unranked_reason', v_unranked_reason);
    END IF;
  ELSIF v_is_unranked THEN
    SELECT * INTO v_prof FROM public.profiles WHERE id = v_effective_winner;
    v_prof_is_guest := COALESCE(v_prof.is_guest, false) OR public._is_guest_user(v_prof.id);
    IF v_prof_is_guest THEN
      v_coins := v_prof.coins;
      v_last_refill := v_prof.last_refill_at;
    ELSE
      SELECT r.coins, r.last_refill_at
        INTO v_coins, v_last_refill
        FROM public._apply_coin_refill(v_prof.coins, v_prof.last_refill_at, p_now) AS r;
    END IF;

    v_payout := v_entry_cost;
    v_mult := 1.0;
    v_next_coins := LEAST(v_hard_max, v_coins + v_payout);
    v_next_refill := CASE
      WHEN v_prof_is_guest THEN v_prof.last_refill_at
      WHEN v_next_coins >= v_max_coins THEN p_now
      ELSE v_last_refill
    END;

    UPDATE public.profiles
      SET coins = v_next_coins,
          last_refill_at = v_next_refill
      WHERE id = v_effective_winner;

    FOREACH v_pid IN ARRAY v_bot_ids LOOP
      UPDATE public.profiles SET streak = 0 WHERE id = v_pid;
      v_trophy_changes := v_trophy_changes || jsonb_build_object(
        v_pid::text,
        jsonb_build_object('delta', 0, 'forfeited', true)
      );
    END LOOP;

    v_settlement := jsonb_build_object(
      'type', 'win',
      'ranked', false,
      'unranked_reason', v_unranked_reason,
      'winnerId', v_effective_winner,
      'payout', v_payout,
      'multiplier', v_mult,
      'trophies', 0,
      'trophy_changes', v_trophy_changes
    );
  ELSE
    SELECT * INTO v_prof FROM public.profiles WHERE id = v_effective_winner;
    SELECT r.coins, r.last_refill_at
      INTO v_coins, v_last_refill
      FROM public._apply_coin_refill(v_prof.coins, v_prof.last_refill_at, p_now) AS r;

    v_next_streak := v_prof.streak + 1;
    v_mult := CASE
      WHEN v_next_streak <= 1 THEN 1.0
      ELSE LEAST(2.0, 1.0 + (v_next_streak - 1) * 0.25)
    END;
    v_payout := ROUND((v_entry_cost * v_mult)::numeric)::integer;
    v_next_coins := LEAST(v_hard_max, v_coins + v_payout);
    v_next_refill := CASE WHEN v_next_coins >= v_max_coins THEN p_now ELSE v_last_refill END;
    v_trophies := public.get_game_trophies('ludo', v_mode, NULL);
    v_penalty := public.get_game_trophy_penalty('ludo', v_mode);

    UPDATE public.profiles
      SET coins = v_next_coins,
          last_refill_at = v_next_refill,
          streak = v_next_streak,
          best_streak = GREATEST(best_streak, v_next_streak)
      WHERE id = v_effective_winner;

    FOREACH v_pid IN ARRAY v_human_ids LOOP
      IF v_pid <> v_effective_winner THEN
        UPDATE public.profiles SET streak = 0 WHERE id = v_pid;
      END IF;

      SELECT a.applied_delta, a.new_total
        INTO v_applied_delta, v_new_total
        FROM public._apply_game_trophy_change(
          v_pid,
          'ludo',
          CASE WHEN v_pid = v_effective_winner THEN v_trophies ELSE -v_penalty END,
          (v_pid = v_effective_winner),
          0,
          p_now
        ) AS a;

      v_trophy_changes := v_trophy_changes || jsonb_build_object(
        v_pid::text,
        jsonb_build_object('delta', v_applied_delta, 'total', v_new_total)
      );
    END LOOP;

    FOREACH v_pid IN ARRAY v_bot_ids LOOP
      UPDATE public.profiles SET streak = 0 WHERE id = v_pid;
      v_trophy_changes := v_trophy_changes || jsonb_build_object(
        v_pid::text,
        jsonb_build_object('delta', 0, 'forfeited', true)
      );
    END LOOP;

    v_settlement := jsonb_build_object(
      'type', 'win',
      'ranked', true,
      'winnerId', v_effective_winner,
      'payout', v_payout,
      'multiplier', v_mult,
      'streak', v_next_streak,
      'trophies', v_trophies,
      'trophy_changes', v_trophy_changes
    );
  END IF;

  UPDATE public.game_rooms
    SET status = 'finished',
        winner_id = v_effective_winner,
        state = p_next_state || jsonb_build_object('result', p_result, 'settlement', v_settlement),
        updated_at = p_now
    WHERE code = p_room.code
    RETURNING * INTO v_updated;

  RETURN v_updated;
END;
$$;
REVOKE ALL ON FUNCTION public._settle_ludo_room_internal(public.game_rooms, jsonb, uuid, boolean, jsonb, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._settle_ludo_room_internal(public.game_rooms, jsonb, uuid, boolean, jsonb, timestamptz) TO service_role;

COMMIT;
