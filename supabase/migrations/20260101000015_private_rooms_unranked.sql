BEGIN;

-- Make private online rooms (is_public = false) and early public resignations unranked
-- so players cannot farm trophies, Chess Elo, win streaks, or streak multipliers.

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
  v_unranked_reason text := CASE
    WHEN v_is_private THEN 'private_room'
    WHEN v_is_early_resign THEN 'early_resign'
    ELSE NULL
  END;
  v_is_unranked boolean := (v_unranked_reason IS NOT NULL);
  v_p1_id uuid := (p_room.players->0->>'id')::uuid;
  v_p2_id uuid := (p_room.players->1->>'id')::uuid;
  v_first_id uuid := LEAST(v_p1_id, v_p2_id);
  v_second_id uuid := GREATEST(v_p1_id, v_p2_id);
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

  -- Update Chess Elo only for ranked matches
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
      SELECT r.coins, r.last_refill_at
        INTO v_coins, v_last_refill
        FROM public._apply_coin_refill(v_prof.coins, v_prof.last_refill_at, p_now) AS r;

      v_next_coins := LEAST(v_hard_max, v_coins + v_entry_cost);
      v_next_refill := CASE WHEN v_next_coins >= v_max_coins THEN p_now ELSE v_last_refill END;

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
    SELECT r.coins, r.last_refill_at
      INTO v_coins, v_last_refill
      FROM public._apply_coin_refill(v_w_prof.coins, v_w_prof.last_refill_at, p_now) AS r;

    v_payout := v_entry_cost;
    v_mult := 1.0;
    v_next_coins := LEAST(v_hard_max, v_coins + v_payout);
    v_next_refill := CASE WHEN v_next_coins >= v_max_coins THEN p_now ELSE v_last_refill END;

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
  v_unranked_reason text := CASE
    WHEN v_is_private THEN 'private_room'
    WHEN v_is_early_resign THEN 'early_resign'
    ELSE NULL
  END;
  v_is_unranked boolean := (v_unranked_reason IS NOT NULL);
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

      v_next_coins := LEAST(v_hard_max, v_coins + v_entry_cost);
      v_next_refill := CASE WHEN v_next_coins >= v_max_coins THEN p_now ELSE v_last_refill END;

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
    SELECT r.coins, r.last_refill_at
      INTO v_coins, v_last_refill
      FROM public._apply_coin_refill(v_prof.coins, v_prof.last_refill_at, p_now) AS r;

    v_payout := v_entry_cost;
    v_mult := 1.0;
    v_next_coins := LEAST(v_hard_max, v_coins + v_payout);
    v_next_refill := CASE WHEN v_next_coins >= v_max_coins THEN p_now ELSE v_last_refill END;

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
  v_unranked_reason text := CASE
    WHEN v_is_private THEN 'private_room'
    WHEN v_is_early_resign THEN 'early_resign'
    ELSE NULL
  END;
  v_is_unranked boolean := (v_unranked_reason IS NOT NULL);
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

      v_next_coins := LEAST(v_hard_max, v_coins + v_entry_cost);
      v_next_refill := CASE WHEN v_next_coins >= v_max_coins THEN p_now ELSE v_last_refill END;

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
    SELECT r.coins, r.last_refill_at
      INTO v_coins, v_last_refill
      FROM public._apply_coin_refill(v_prof.coins, v_prof.last_refill_at, p_now) AS r;

    v_payout := v_entry_cost;
    v_mult := 1.0;
    v_next_coins := LEAST(v_hard_max, v_coins + v_payout);
    v_next_refill := CASE WHEN v_next_coins >= v_max_coins THEN p_now ELSE v_last_refill END;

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

REVOKE ALL ON FUNCTION public._settle_ludo_room_internal(public.game_rooms, jsonb, uuid, boolean, jsonb, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._settle_ludo_room_internal(public.game_rooms, jsonb, uuid, boolean, jsonb, timestamptz) TO service_role;

COMMIT;