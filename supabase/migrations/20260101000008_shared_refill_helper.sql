BEGIN;

CREATE OR REPLACE FUNCTION public._apply_coin_refill(
  p_coins integer,
  p_last_refill_at timestamptz,
  p_now timestamptz DEFAULT now()
)
RETURNS TABLE (coins integer, last_refill_at timestamptz)
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_max_coins constant integer := 1000;
  v_hard_max constant integer := 50000;
  v_refill_amount constant integer := 50;
  v_refill_secs constant bigint := 600;
  v_coins integer;
  v_last_refill timestamptz;
  v_elapsed_secs bigint;
  v_ticks bigint;
BEGIN
  v_coins := LEAST(v_hard_max, GREATEST(0, COALESCE(p_coins, 0)));
  v_last_refill := COALESCE(p_last_refill_at, p_now);

  IF v_coins >= v_max_coins THEN
    RETURN QUERY SELECT v_coins, p_now;
    RETURN;
  END IF;

  v_elapsed_secs := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (p_now - v_last_refill)))::bigint);
  v_ticks := LEAST(v_elapsed_secs / v_refill_secs, 1000);

  IF v_ticks > 0 THEN
    v_coins := LEAST(v_max_coins, v_coins + (v_ticks * v_refill_amount)::integer);
    IF v_coins >= v_max_coins THEN
      v_last_refill := p_now;
    ELSE
      v_last_refill := v_last_refill + make_interval(secs => (v_ticks * v_refill_secs)::double precision);
    END IF;
  END IF;

  RETURN QUERY SELECT v_coins, v_last_refill;
END;
$$;

REVOKE ALL ON FUNCTION public._apply_coin_refill(integer, timestamptz, timestamptz) FROM PUBLIC;

-- Batch 1: sync_wallet, start_game_session, finish_game_session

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

  -- Passive coin refill (shared helper)
  SELECT r.coins, r.last_refill_at
    INTO v_coins, v_last_refill
    FROM public._apply_coin_refill(v_profile.coins, v_profile.last_refill_at, v_now) AS r;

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
  v_daily_win_cap constant integer := 30;
  v_min_duration interval;
  v_ticket public.game_tickets%ROWTYPE;
  v_profile public.profiles%ROWTYPE;
  v_coins integer;
  v_last_refill timestamptz;
  v_recent_wins integer;
  v_daily_wins integer;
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

  -- Passive coin refill (shared helper)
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
    v_trophies := 0;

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

    IF v_safe_score IS NOT NULL AND v_safe_score > 0 THEN
      INSERT INTO public.leaderboard_scores (user_id, game_id, wins, trophies, best_score, updated_at)
      VALUES (v_uid, v_ticket.game_id, 0, 0, v_safe_score, v_now)
      ON CONFLICT (user_id, game_id) DO UPDATE SET
        best_score = GREATEST(public.leaderboard_scores.best_score, EXCLUDED.best_score),
        updated_at = v_now;
    END IF;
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

-- Batch 2: online_create_chess_room, online_join_chess_room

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
  v_cost constant integer := public.get_game_entry_cost('chess');
  v_chars constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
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
  v_first_id uuid;
  v_second_id uuid;
  v_host public.profiles%ROWTYPE;
  v_joiner public.profiles%ROWTYPE;
  v_host_coins integer;
  v_host_refill timestamptz;
  v_join_coins integer;
  v_join_refill timestamptz;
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

  SELECT r.coins, r.last_refill_at
    INTO v_host_coins, v_host_refill
    FROM public._apply_coin_refill(v_host.coins, v_host.last_refill_at, v_now) AS r;

  SELECT r.coins, r.last_refill_at
    INTO v_join_coins, v_join_refill
    FROM public._apply_coin_refill(v_joiner.coins, v_joiner.last_refill_at, v_now) AS r;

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

-- Batch 3: online_join_dots_room, online_join_ludo_room

CREATE OR REPLACE FUNCTION public.online_join_dots_room(p_code text, p_user_id uuid)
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
  v_first_id uuid;
  v_second_id uuid;
  v_host public.profiles%ROWTYPE;
  v_joiner public.profiles%ROWTYPE;
  v_host_coins integer;
  v_host_refill timestamptz;
  v_join_coins integer;
  v_join_refill timestamptz;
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

  SELECT r.coins, r.last_refill_at
    INTO v_host_coins, v_host_refill
    FROM public._apply_coin_refill(v_host.coins, v_host.last_refill_at, v_now) AS r;

  SELECT r.coins, r.last_refill_at
    INTO v_join_coins, v_join_refill
    FROM public._apply_coin_refill(v_joiner.coins, v_joiner.last_refill_at, v_now) AS r;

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

CREATE OR REPLACE FUNCTION public.online_join_ludo_room(p_code text, p_user_id uuid)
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
      SELECT r.coins, r.last_refill_at
        INTO v_coins, v_refill
        FROM public._apply_coin_refill(v_p.coins, v_p.last_refill_at, v_now) AS r;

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

    SELECT r.coins, r.last_refill_at
      INTO v_coins, v_refill
      FROM public._apply_coin_refill(v_joiner.coins, v_joiner.last_refill_at, v_now) AS r;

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

-- Batch 4: _settle_chess_room_internal, admin_cancel_room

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
  v_p1_id uuid := (p_room.players->0->>'id')::uuid;
  v_p2_id uuid := (p_room.players->1->>'id')::uuid;
  v_first_id uuid := LEAST(v_p1_id, v_p2_id);
  v_second_id uuid := GREATEST(v_p1_id, v_p2_id);
  v_prof public.profiles%ROWTYPE;
  v_w_prof public.profiles%ROWTYPE;
  v_l_prof public.profiles%ROWTYPE;
  v_coins integer;
  v_last_refill timestamptz;
  v_loser_id uuid;
  v_next_streak integer;
  v_mult numeric;
  v_payout integer;
  v_trophies integer;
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

  -- Lock both profiles in deterministic UUID order to prevent deadlocks
  PERFORM id FROM public.profiles WHERE id = v_first_id FOR UPDATE;
  IF v_second_id <> v_first_id THEN
    PERFORM id FROM public.profiles WHERE id = v_second_id FOR UPDATE;
  END IF;

  IF p_is_draw THEN
    FOR v_prof IN
      SELECT * FROM public.profiles WHERE id IN (v_first_id, v_second_id) ORDER BY id
    LOOP
      SELECT r.coins, r.last_refill_at
        INTO v_coins, v_last_refill
        FROM public._apply_coin_refill(v_prof.coins, v_prof.last_refill_at, p_now) AS r;

      v_next_coins := LEAST(v_hard_max, v_coins + p_room.entry_cost);
      v_next_refill := CASE WHEN v_next_coins >= v_max_coins THEN p_now ELSE v_last_refill END;

      UPDATE public.profiles
        SET coins = v_next_coins, last_refill_at = v_next_refill
        WHERE id = v_prof.id;
    END LOOP;

    v_settlement := jsonb_build_object(
      'type', 'draw',
      'refund', p_room.entry_cost,
      'trophies', 0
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
    v_payout := ROUND((p_room.entry_cost * v_mult)::numeric)::integer;
    v_next_coins := LEAST(v_hard_max, v_coins + v_payout);
    v_next_refill := CASE WHEN v_next_coins >= v_max_coins THEN p_now ELSE v_last_refill END;
    v_trophies := public.get_game_trophies('chess', 'online_pvp', NULL);

    UPDATE public.profiles
      SET coins = v_next_coins,
          last_refill_at = v_next_refill,
          streak = v_next_streak,
          best_streak = GREATEST(best_streak, v_next_streak)
      WHERE id = p_winner_id;

    INSERT INTO public.leaderboard_scores (user_id, game_id, wins, trophies, best_score, updated_at)
    VALUES (p_winner_id, 'chess', 1, v_trophies, 0, p_now)
    ON CONFLICT (user_id, game_id) DO UPDATE SET
      wins = public.leaderboard_scores.wins + 1,
      trophies = public.leaderboard_scores.trophies + v_trophies,
      updated_at = p_now;

    SELECT * INTO v_l_prof FROM public.profiles WHERE id = v_loser_id;
    SELECT r.coins, r.last_refill_at
      INTO v_coins, v_last_refill
      FROM public._apply_coin_refill(v_l_prof.coins, v_l_prof.last_refill_at, p_now) AS r;

    UPDATE public.profiles
      SET coins = v_coins,
          last_refill_at = v_last_refill,
          streak = 0
      WHERE id = v_loser_id;

    v_settlement := jsonb_build_object(
      'type', 'win',
      'winnerId', p_winner_id,
      'loserId', v_loser_id,
      'payout', v_payout,
      'multiplier', v_mult,
      'streak', v_next_streak,
      'trophies', v_trophies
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
  v_code text := upper(btrim(COALESCE(p_code, '')));
  v_room public.game_rooms%ROWTYPE;
  v_pids uuid[];
  v_prof public.profiles%ROWTYPE;
  v_coins integer;
  v_last_refill timestamptz;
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
        SELECT r.coins, r.last_refill_at
          INTO v_coins, v_last_refill
          FROM public._apply_coin_refill(v_prof.coins, v_prof.last_refill_at, v_now) AS r;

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

-- Batch 5: _settle_dots_room_internal, _settle_ludo_room_internal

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
  v_player_ids uuid[];
  v_pid uuid;
  v_prof public.profiles%ROWTYPE;
  v_coins integer;
  v_last_refill timestamptz;
  v_next_streak integer;
  v_mult numeric;
  v_payout integer;
  v_trophies integer;
  v_next_coins integer;
  v_next_refill timestamptz;
  v_settlement jsonb;
  v_updated public.game_rooms%ROWTYPE;
BEGIN
  SELECT array_agg((elem->>'id')::uuid ORDER BY (elem->>'id')::uuid)
    INTO v_player_ids
    FROM jsonb_array_elements(p_room.players) AS elem;

  PERFORM id FROM public.profiles WHERE id = ANY(v_player_ids) ORDER BY id FOR UPDATE;

  IF p_is_tie THEN
    FOREACH v_pid IN ARRAY v_player_ids LOOP
      SELECT * INTO v_prof FROM public.profiles WHERE id = v_pid;
      SELECT r.coins, r.last_refill_at
        INTO v_coins, v_last_refill
        FROM public._apply_coin_refill(v_prof.coins, v_prof.last_refill_at, p_now) AS r;

      v_next_coins := LEAST(v_hard_max, v_coins + p_room.entry_cost);
      v_next_refill := CASE WHEN v_next_coins >= v_max_coins THEN p_now ELSE v_last_refill END;

      UPDATE public.profiles
        SET coins = v_next_coins, last_refill_at = v_next_refill
        WHERE id = v_pid;
    END LOOP;

    v_settlement := jsonb_build_object(
      'type', 'tie',
      'refund', p_room.entry_cost,
      'trophies', 0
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
    v_payout := ROUND((p_room.entry_cost * v_mult)::numeric)::integer;
    v_next_coins := LEAST(v_hard_max, v_coins + v_payout);
    v_next_refill := CASE WHEN v_next_coins >= v_max_coins THEN p_now ELSE v_last_refill END;
    v_trophies := public.get_game_trophies('dots-and-boxes', 'online_pvp', NULL);

    UPDATE public.profiles
      SET coins = v_next_coins,
          last_refill_at = v_next_refill,
          streak = v_next_streak,
          best_streak = GREATEST(best_streak, v_next_streak)
      WHERE id = p_winner_id;

    INSERT INTO public.leaderboard_scores (user_id, game_id, wins, trophies, best_score, updated_at)
    VALUES (p_winner_id, 'dots-and-boxes', 1, v_trophies, 0, p_now)
    ON CONFLICT (user_id, game_id) DO UPDATE SET
      wins = public.leaderboard_scores.wins + 1,
      trophies = public.leaderboard_scores.trophies + v_trophies,
      updated_at = p_now;

    FOREACH v_pid IN ARRAY v_player_ids LOOP
      IF v_pid <> p_winner_id THEN
        UPDATE public.profiles SET streak = 0 WHERE id = v_pid;
      END IF;
    END LOOP;

    v_settlement := jsonb_build_object(
      'type', 'win',
      'winnerId', p_winner_id,
      'payout', v_payout,
      'multiplier', v_mult,
      'streak', v_next_streak,
      'trophies', v_trophies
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
  v_player_ids uuid[];
  v_player_count integer := GREATEST(2, LEAST(4, jsonb_array_length(p_room.players)));
  v_mode text := CASE v_player_count
    WHEN 4 THEN 'online_4p'
    WHEN 3 THEN 'online_3p'
    ELSE 'online_2p'
  END;
  v_pid uuid;
  v_prof public.profiles%ROWTYPE;
  v_coins integer;
  v_last_refill timestamptz;
  v_next_streak integer;
  v_mult numeric;
  v_payout integer;
  v_trophies integer;
  v_next_coins integer;
  v_next_refill timestamptz;
  v_settlement jsonb;
  v_updated public.game_rooms%ROWTYPE;
BEGIN
  SELECT array_agg((elem->>'id')::uuid ORDER BY (elem->>'id')::uuid)
    INTO v_player_ids
    FROM jsonb_array_elements(p_room.players) AS elem;

  PERFORM id FROM public.profiles WHERE id = ANY(v_player_ids) ORDER BY id FOR UPDATE;

  IF p_is_tie THEN
    FOREACH v_pid IN ARRAY v_player_ids LOOP
      SELECT * INTO v_prof FROM public.profiles WHERE id = v_pid;
      SELECT r.coins, r.last_refill_at
        INTO v_coins, v_last_refill
        FROM public._apply_coin_refill(v_prof.coins, v_prof.last_refill_at, p_now) AS r;

      v_next_coins := LEAST(v_hard_max, v_coins + p_room.entry_cost);
      v_next_refill := CASE WHEN v_next_coins >= v_max_coins THEN p_now ELSE v_last_refill END;

      UPDATE public.profiles
        SET coins = v_next_coins, last_refill_at = v_next_refill
        WHERE id = v_pid;
    END LOOP;

    v_settlement := jsonb_build_object(
      'type', 'tie',
      'refund', p_room.entry_cost,
      'trophies', 0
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
    v_payout := ROUND((p_room.entry_cost * v_mult)::numeric)::integer;
    v_next_coins := LEAST(v_hard_max, v_coins + v_payout);
    v_next_refill := CASE WHEN v_next_coins >= v_max_coins THEN p_now ELSE v_last_refill END;
    v_trophies := public.get_game_trophies('ludo', v_mode, NULL);

    UPDATE public.profiles
      SET coins = v_next_coins,
          last_refill_at = v_next_refill,
          streak = v_next_streak,
          best_streak = GREATEST(best_streak, v_next_streak)
      WHERE id = p_winner_id;

    INSERT INTO public.leaderboard_scores (user_id, game_id, wins, trophies, best_score, updated_at)
    VALUES (p_winner_id, 'ludo', 1, v_trophies, 0, p_now)
    ON CONFLICT (user_id, game_id) DO UPDATE SET
      wins = public.leaderboard_scores.wins + 1,
      trophies = public.leaderboard_scores.trophies + v_trophies,
      updated_at = p_now;

    FOREACH v_pid IN ARRAY v_player_ids LOOP
      IF v_pid <> p_winner_id THEN
        UPDATE public.profiles SET streak = 0 WHERE id = v_pid;
      END IF;
    END LOOP;

    v_settlement := jsonb_build_object(
      'type', 'win',
      'winnerId', p_winner_id,
      'payout', v_payout,
      'multiplier', v_mult,
      'streak', v_next_streak,
      'trophies', v_trophies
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

COMMIT;