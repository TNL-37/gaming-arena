BEGIN;

-- ============================================================================
-- 1. Server-only verification payload on public.game_tickets
-- ============================================================================
ALTER TABLE public.game_tickets
  ADD COLUMN IF NOT EXISTS verification_data jsonb;

-- ============================================================================
-- 2. Revoke direct client EXECUTE on legacy session RPCs (block spoofed wins)
--    Functions remain defined for service_role and existing schema assertions.
-- ============================================================================
REVOKE ALL ON FUNCTION public.start_game_session(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_game_session(text, text) TO service_role;

REVOKE ALL ON FUNCTION public.finish_game_session(uuid, boolean, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finish_game_session(uuid, boolean, integer) TO service_role;

-- ============================================================================
-- 3. Service-role-only solo_start_game_session (called by solo-server Edge Fn)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.solo_start_game_session(
  p_user_id uuid,
  p_game_id text,
  p_mode text DEFAULT 'default',
  p_verification_data jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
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
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unauthorized');
  END IF;

  IF public._is_banned(p_user_id) THEN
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

  SELECT * INTO v_profile FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;

  v_is_guest := COALESCE(v_profile.is_guest, false) OR public._is_guest_user(p_user_id);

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
        WHERE id = p_user_id;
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
    WHERE user_id = p_user_id AND game_id = p_game_id AND status = 'active';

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
    WHERE id = p_user_id
    RETURNING * INTO v_profile;

  INSERT INTO public.game_tickets (user_id, game_id, mode, entry_cost, status, verification_data)
  VALUES (p_user_id, p_game_id, v_mode, v_entry_cost, 'active', p_verification_data)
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
REVOKE ALL ON FUNCTION public.solo_start_game_session(uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.solo_start_game_session(uuid, text, text, jsonb) TO service_role;

-- ============================================================================
-- 4. Service-role-only solo_finish_game_session (enforces p_verified = true for wins)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.solo_finish_game_session(
  p_user_id uuid,
  p_ticket_id uuid,
  p_won boolean,
  p_score integer DEFAULT NULL,
  p_verified boolean DEFAULT false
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
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unauthorized');
  END IF;

  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  IF p_ticket_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_ticket');
  END IF;

  IF p_won AND NOT COALESCE(p_verified, false) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unverified_win');
  END IF;

  SELECT * INTO v_ticket
    FROM public.game_tickets
    WHERE id = p_ticket_id AND user_id = p_user_id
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
      WHERE user_id = p_user_id
        AND status = 'won'
        AND mode <> 'local_pvp'
        AND settled_at > v_now - interval '1 minute';

    IF v_recent_wins >= 6 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'rate_limited');
    END IF;

    SELECT count(*) INTO v_daily_wins
      FROM public.game_tickets
      WHERE user_id = p_user_id
        AND status = 'won'
        AND mode <> 'local_pvp'
        AND settled_at > v_now - interval '24 hours';

    IF v_daily_wins >= v_daily_win_cap THEN
      RETURN jsonb_build_object('ok', false, 'error', 'daily_limit_reached');
    END IF;
  END IF;

  -- Only record score when verified by solo-server replay/solution check
  IF COALESCE(p_verified, false) AND p_score IS NOT NULL AND p_score >= 0 THEN
    v_safe_score := CASE v_ticket.game_id
      WHEN 'snake' THEN LEAST(p_score, 10000)
      WHEN '2048' THEN LEAST(p_score, 500000)
      ELSE LEAST(p_score, 100000)
    END;
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;

  v_is_guest := COALESCE(v_profile.is_guest, false) OR public._is_guest_user(p_user_id);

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

    UPDATE public.profiles
      SET coins = v_next_coins,
          streak = 0,
          best_streak = 0
      WHERE id = p_user_id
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
      WHERE id = p_user_id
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
      WHERE id = p_user_id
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
        p_user_id,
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
      WHERE id = p_user_id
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
        p_user_id,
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
REVOKE ALL ON FUNCTION public.solo_finish_game_session(uuid, uuid, boolean, integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.solo_finish_game_session(uuid, uuid, boolean, integer, boolean) TO service_role;

COMMIT;
