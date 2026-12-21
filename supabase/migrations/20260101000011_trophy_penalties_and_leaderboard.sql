BEGIN;

-- 1. Enforce non-negative trophy floor on leaderboard_scores
UPDATE public.leaderboard_scores
  SET trophies = 0
  WHERE trophies < 0;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'leaderboard_scores_trophies_non_negative'
      AND conrelid = 'public.leaderboard_scores'::regclass
  ) THEN
    ALTER TABLE public.leaderboard_scores
      ADD CONSTRAINT leaderboard_scores_trophies_non_negative CHECK (trophies >= 0);
  END IF;
END $$;

-- 2. Rebalanced trophy rewards (wins)
CREATE OR REPLACE FUNCTION public.get_game_trophies(
  p_game_id text,
  p_mode text DEFAULT 'default',
  p_score integer DEFAULT NULL
)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE p_game_id
    WHEN 'snake' THEN
      CASE
        WHEN COALESCE(p_score, 0) >= 500 THEN 10
        WHEN COALESCE(p_score, 0) >= 250 THEN 5
        WHEN COALESCE(p_score, 0) >= 100 THEN 2
        ELSE 0
      END
    WHEN '2048' THEN
      CASE
        WHEN COALESCE(p_score, 0) >= 35000 THEN 12
        ELSE 8
      END
    WHEN 'minesweeper' THEN
      CASE lower(COALESCE(p_mode, 'easy'))
        WHEN 'hard' THEN 20
        WHEN 'medium' THEN 12
        ELSE 6
      END
    WHEN 'sudoku' THEN
      CASE lower(COALESCE(p_mode, 'easy'))
        WHEN 'hard' THEN 22
        WHEN 'daily' THEN 18
        WHEN 'medium' THEN 14
        ELSE 8
      END
    WHEN 'solitaire' THEN 10
    WHEN 'dots-and-boxes' THEN
      CASE lower(COALESCE(p_mode, 'bot_2p'))
        WHEN 'local_pvp' THEN 0
        WHEN 'online_pvp' THEN 28
        WHEN 'bot_4p' THEN 18
        WHEN 'bot_3p' THEN 14
        ELSE 10
      END
    WHEN 'chess' THEN
      CASE lower(COALESCE(p_mode, 'bot_easy'))
        WHEN 'local_pvp' THEN 0
        WHEN 'online_pvp' THEN 45
        WHEN 'bot_hard' THEN 25
        WHEN 'hard' THEN 25
        WHEN 'bot_medium' THEN 18
        WHEN 'medium' THEN 18
        ELSE 10
      END
    WHEN 'ludo' THEN
      CASE lower(COALESCE(p_mode, 'bot_2p'))
        WHEN 'local_pvp' THEN 0
        WHEN 'online_4p' THEN 45
        WHEN 'online_3p' THEN 40
        WHEN 'online_2p' THEN 35
        WHEN 'bot_4p' THEN 22
        WHEN 'bot_3p' THEN 16
        ELSE 12
      END
    ELSE 2
  END;
$$;

-- 3. Loss trophy penalty magnitudes (always >= 0; 0 for local_pvp)
CREATE OR REPLACE FUNCTION public.get_game_trophy_penalty(
  p_game_id text,
  p_mode text DEFAULT 'default'
)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN lower(COALESCE(p_mode, 'default')) = 'local_pvp' THEN 0
    ELSE CASE p_game_id
      WHEN 'snake' THEN 2
      WHEN '2048' THEN 3
      WHEN 'minesweeper' THEN
        CASE lower(COALESCE(p_mode, 'easy'))
          WHEN 'hard' THEN 5
          WHEN 'medium' THEN 3
          ELSE 2
        END
      WHEN 'sudoku' THEN
        CASE lower(COALESCE(p_mode, 'easy'))
          WHEN 'hard' THEN 5
          WHEN 'daily' THEN 4
          WHEN 'medium' THEN 3
          ELSE 2
        END
      WHEN 'solitaire' THEN 3
      WHEN 'dots-and-boxes' THEN
        CASE lower(COALESCE(p_mode, 'bot_2p'))
          WHEN 'online_pvp' THEN 10
          ELSE 3
        END
      WHEN 'chess' THEN
        CASE lower(COALESCE(p_mode, 'bot_easy'))
          WHEN 'online_pvp' THEN 15
          ELSE 5
        END
      WHEN 'ludo' THEN
        CASE lower(COALESCE(p_mode, 'bot_2p'))
          WHEN 'online_4p' THEN 10
          WHEN 'online_3p' THEN 10
          WHEN 'online_2p' THEN 10
          ELSE 4
        END
      ELSE 2
    END
  END;
$$;

-- 4. Internal atomic helper: apply trophy delta with zero-floor guardrail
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

-- 5. Fix finish_game_session: award win trophies, deduct loss penalties, return trophy_delta & total_game_trophies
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

-- 6. Update online settlement functions to apply loss penalties + floor & return trophy_changes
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
  v_penalty integer;
  v_pid uuid;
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
      'trophies', 0,
      'trophy_changes', '{}'::jsonb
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

    -- Apply leaderboard updates in deterministic UUID order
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
      'winnerId', p_winner_id,
      'loserId', v_loser_id,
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
    v_payout := ROUND((p_room.entry_cost * v_mult)::numeric)::integer;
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
    v_payout := ROUND((p_room.entry_cost * v_mult)::numeric)::integer;
    v_next_coins := LEAST(v_hard_max, v_coins + v_payout);
    v_next_refill := CASE WHEN v_next_coins >= v_max_coins THEN p_now ELSE v_last_refill END;
    v_trophies := public.get_game_trophies('ludo', v_mode, NULL);
    v_penalty := public.get_game_trophy_penalty('ludo', v_mode);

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
          'ludo',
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

-- 7. Server-side Top-10 Leaderboard RPC (excludes banned users, returns caller's rank)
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
      WHEN v_uid IS NOT NULL AND NOT v_is_caller_banned THEN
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

  IF v_uid IS NOT NULL AND NOT v_is_caller_banned AND v_my_rank IS NULL THEN
    SELECT p.username INTO v_my_username
      FROM public.profiles p
      WHERE p.id = v_uid;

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

COMMIT;