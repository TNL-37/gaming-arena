BEGIN;

-- 1. Separate per-category Chess Elo ratings table (Bullet / Blitz / Rapid)
CREATE TABLE IF NOT EXISTS public.chess_ratings (
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  category text NOT NULL CHECK (category IN ('bullet', 'blitz', 'rapid')),
  rating integer NOT NULL DEFAULT 1200 CHECK (rating >= 100),
  games_played integer NOT NULL DEFAULT 0 CHECK (games_played >= 0),
  wins integer NOT NULL DEFAULT 0 CHECK (wins >= 0),
  losses integer NOT NULL DEFAULT 0 CHECK (losses >= 0),
  draws integer NOT NULL DEFAULT 0 CHECK (draws >= 0),
  peak_rating integer NOT NULL DEFAULT 1200 CHECK (peak_rating >= 100),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, category)
);

CREATE INDEX IF NOT EXISTS chess_ratings_category_rating_idx
  ON public.chess_ratings (category, rating DESC, games_played DESC);

ALTER TABLE public.chess_ratings ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.chess_ratings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.chess_ratings TO anon, authenticated;
GRANT ALL ON TABLE public.chess_ratings TO service_role;

DROP POLICY IF EXISTS "Chess ratings are viewable by everyone" ON public.chess_ratings;
CREATE POLICY "Chess ratings are viewable by everyone"
  ON public.chess_ratings FOR SELECT USING (true);

-- 2. Time control & Elo helper functions
CREATE OR REPLACE FUNCTION public._chess_is_valid_tc(p_tc text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(btrim(p_tc), '') IN ('1|0', '2|1', '3|0', '3|2', '5|0', '10|0', '15|10');
$$;

CREATE OR REPLACE FUNCTION public._chess_tc_config(p_tc text)
RETURNS TABLE(tc text, category text, initial_ms integer, increment_ms integer)
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE btrim(COALESCE(p_tc, '10|0'))
    WHEN '1|0'   THEN '1|0'
    WHEN '2|1'   THEN '2|1'
    WHEN '3|0'   THEN '3|0'
    WHEN '3|2'   THEN '3|2'
    WHEN '5|0'   THEN '5|0'
    WHEN '15|10' THEN '15|10'
    ELSE '10|0'
  END,
  CASE btrim(COALESCE(p_tc, '10|0'))
    WHEN '1|0'   THEN 'bullet'
    WHEN '2|1'   THEN 'bullet'
    WHEN '3|0'   THEN 'blitz'
    WHEN '3|2'   THEN 'blitz'
    WHEN '5|0'   THEN 'blitz'
    ELSE 'rapid'
  END,
  CASE btrim(COALESCE(p_tc, '10|0'))
    WHEN '1|0'   THEN 60000
    WHEN '2|1'   THEN 120000
    WHEN '3|0'   THEN 180000
    WHEN '3|2'   THEN 180000
    WHEN '5|0'   THEN 300000
    WHEN '15|10' THEN 900000
    ELSE 600000
  END,
  CASE btrim(COALESCE(p_tc, '10|0'))
    WHEN '2|1'   THEN 1000
    WHEN '3|2'   THEN 2000
    WHEN '15|10' THEN 10000
    ELSE 0
  END;
$$;

CREATE OR REPLACE FUNCTION public._chess_k_factor(p_rating integer, p_games_played integer)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN COALESCE(p_games_played, 0) < 30 THEN 40
    WHEN COALESCE(p_rating, 1200) >= 2400 THEN 16
    ELSE 24
  END;
$$;

CREATE OR REPLACE FUNCTION public._chess_compute_elo(
  p_rating_a integer,
  p_rating_b integer,
  p_score_a numeric,
  p_games_a integer DEFAULT 0,
  p_games_b integer DEFAULT 0
)
RETURNS TABLE(rating_a integer, rating_b integer, delta_a integer, delta_b integer)
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_safe_a integer := COALESCE(p_rating_a, 1200);
  v_safe_b integer := COALESCE(p_rating_b, 1200);
  v_exp_a double precision;
  v_exp_b double precision;
  v_k_a integer;
  v_k_b integer;
  v_next_a integer;
  v_next_b integer;
BEGIN
  v_exp_a := 1.0 / (1.0 + power(10.0, (v_safe_b - v_safe_a)::double precision / 400.0));
  v_exp_b := 1.0 - v_exp_a;
  v_k_a := public._chess_k_factor(v_safe_a, p_games_a);
  v_k_b := public._chess_k_factor(v_safe_b, p_games_b);

  v_next_a := GREATEST(100, ROUND((v_safe_a + v_k_a * (p_score_a::double precision - v_exp_a))::numeric)::integer);
  v_next_b := GREATEST(100, ROUND((v_safe_b + v_k_b * ((1.0 - p_score_a::double precision) - v_exp_b))::numeric)::integer);

  RETURN QUERY SELECT v_next_a, v_next_b, (v_next_a - v_safe_a), (v_next_b - v_safe_b);
END;
$$;

-- 3. Replace online_create_chess_room (drop 2-arg overload so calls stay unambiguous)
DROP FUNCTION IF EXISTS public.online_create_chess_room(uuid, boolean);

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

  IF v_raw_tc IS NOT NULL AND NOT public._chess_is_valid_tc(v_raw_tc) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_time_control');
  END IF;

  SELECT * INTO v_cfg FROM public._chess_tc_config(COALESCE(v_raw_tc, '10|0'));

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

  SELECT rating INTO v_host_rating
    FROM public.chess_ratings
    WHERE user_id = p_user_id AND category = v_cfg.category;
  v_host_rating := COALESCE(v_host_rating, 1200);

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
            'username', v_prof.username,
            'color', null,
            'rating', v_host_rating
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

-- 4. Update online_join_chess_room to preserve time control, seed clocks & attach Elo ratings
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

  SELECT rating INTO v_host_rating FROM public.chess_ratings WHERE user_id = v_host.id AND category = v_cfg.category;
  SELECT rating INTO v_join_rating FROM public.chess_ratings WHERE user_id = v_joiner.id AND category = v_cfg.category;
  v_host_rating := COALESCE(v_host_rating, 1200);
  v_join_rating := COALESCE(v_join_rating, 1200);

  v_host_is_white := random() < 0.5;
  v_players := jsonb_build_array(
    jsonb_build_object(
      'id', v_host.id::text,
      'username', v_host.username,
      'color', CASE WHEN v_host_is_white THEN 'w' ELSE 'b' END,
      'rating', v_host_rating
    ),
    jsonb_build_object(
      'id', v_joiner.id::text,
      'username', v_joiner.username,
      'color', CASE WHEN v_host_is_white THEN 'b' ELSE 'w' END,
      'rating', v_join_rating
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

-- 5. Update _settle_chess_room_internal: keep 011 trophy penalties + update Elo on win/loss/draw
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

  -- Lock & seed chess_ratings rows in deterministic UUID order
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
      'trophy_changes', '{}'::jsonb,
      'timeControl', v_cfg.tc,
      'category', v_cfg.category,
      'elo_changes', v_elo_changes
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

-- 6. Update online_record_chess_move with server-authoritative clocks, increment & flag-fall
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
  v_cfg record;
  v_turn_color text;
  v_mover jsonb;
  v_opp jsonb;
  v_mover_id uuid;
  v_current_ply integer;
  v_turn_started timestamptz;
  v_elapsed_ms integer;
  v_w_ms integer;
  v_b_ms integer;
  v_rem_ms integer;
  v_flag_state jsonb;
  v_flag_result jsonb;
  v_state_with_time jsonb;
BEGIN
  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND OR v_room.game_id <> 'chess' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;
  IF v_room.status <> 'playing' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'match_not_active');
  END IF;

  v_turn_color := COALESCE(
    NULLIF(v_room.state->>'turn', ''),
    split_part(COALESCE(v_room.state->>'fen', ''), ' ', 2)
  );
  IF v_turn_color NOT IN ('w', 'b') THEN
    v_turn_color := 'w';
  END IF;

  SELECT elem INTO v_mover
    FROM jsonb_array_elements(v_room.players) elem
    WHERE elem->>'color' = v_turn_color
    LIMIT 1;
  SELECT elem INTO v_opp
    FROM jsonb_array_elements(v_room.players) elem
    WHERE elem->>'color' <> v_turn_color
    LIMIT 1;

  v_mover_id := CASE WHEN v_mover IS NOT NULL THEN (v_mover->>'id')::uuid ELSE NULL END;
  IF v_mover_id IS NOT NULL AND public._is_banned(v_mover_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  v_current_ply := COALESCE((v_room.state->>'ply')::integer, 0);
  IF v_current_ply <> p_expected_ply THEN
    RETURN jsonb_build_object('ok', false, 'error', 'stale_state');
  END IF;

  SELECT * INTO v_cfg FROM public._chess_tc_config(v_room.state->>'timeControl');
  v_w_ms := COALESCE((v_room.state->'clocks'->>'w')::integer, v_cfg.initial_ms);
  v_b_ms := COALESCE((v_room.state->'clocks'->>'b')::integer, v_cfg.initial_ms);
  v_turn_started := COALESCE((v_room.state->>'turnStartedAt')::timestamptz, v_room.updated_at);
  v_elapsed_ms := GREATEST(0, floor(EXTRACT(EPOCH FROM (v_now - v_turn_started)) * 1000)::integer);

  IF v_room.state ? 'clocks' THEN
    IF v_turn_color = 'w' THEN
      v_rem_ms := v_w_ms - v_elapsed_ms;
    ELSE
      v_rem_ms := v_b_ms - v_elapsed_ms;
    END IF;

    IF v_rem_ms <= 0 AND v_opp IS NOT NULL AND v_mover IS NOT NULL THEN
      v_flag_state := jsonb_set(v_room.state, ARRAY['clocks', v_turn_color], '0'::jsonb, true);
      v_flag_result := jsonb_build_object(
        'isOver', true,
        'winner', v_opp->>'color',
        'reason', '@' || (v_mover->>'username') || ' FLAGGED (OUT OF TIME) ' || chr(8212) || ' @' || (v_opp->>'username') || ' WINS!'
      );
      v_room := public._settle_chess_room_internal(
        v_room,
        v_flag_state,
        (v_opp->>'id')::uuid,
        false,
        v_flag_result,
        v_now
      );
      RETURN jsonb_build_object('ok', true, 'flagged', true, 'room', to_jsonb(v_room));
    END IF;

    IF v_turn_color = 'w' THEN
      v_w_ms := GREATEST(0, v_rem_ms) + v_cfg.increment_ms;
    ELSE
      v_b_ms := GREATEST(0, v_rem_ms) + v_cfg.increment_ms;
    END IF;
  END IF;

  v_state_with_time := p_next_state || jsonb_build_object(
    'turnStartedAt', v_now,
    'timeControl', v_cfg.tc,
    'category', v_cfg.category,
    'initialMs', v_cfg.initial_ms,
    'incrementMs', v_cfg.increment_ms,
    'clocks', jsonb_build_object('w', v_w_ms, 'b', v_b_ms)
  );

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

REVOKE ALL ON FUNCTION public.online_record_chess_move(text, integer, jsonb, uuid, boolean, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.online_record_chess_move(text, integer, jsonb, uuid, boolean, jsonb) TO service_role;

-- 7. Update online_finish_chess_room to claim server-authoritative clock flag-fall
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
  v_opp_color text;
  v_opp_ms integer;
  v_elapsed_ms integer;
  v_turn_started timestamptz;
  v_next_state jsonb;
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

  v_next_state := v_room.state;

  IF p_action = 'resign' THEN
    v_winner_id := (v_opp->>'id')::uuid;
    v_reason := '@' || (v_caller->>'username') || ' RESIGNED ' || chr(8212) || ' @' || (v_opp->>'username') || ' WINS!';
  ELSIF p_action = 'claim_timeout' THEN
    IF (v_room.state->>'turn') = (v_caller->>'color') THEN
      RETURN jsonb_build_object('ok', false, 'error', 'not_opponent_turn');
    END IF;
    v_turn_started := COALESCE((v_room.state->>'turnStartedAt')::timestamptz, v_room.updated_at);
    v_elapsed_ms := GREATEST(0, floor(EXTRACT(EPOCH FROM (v_now - v_turn_started)) * 1000)::integer);
    IF v_room.state ? 'clocks' THEN
      v_opp_color := v_opp->>'color';
      v_opp_ms := COALESCE((v_room.state->'clocks'->>v_opp_color)::integer, 180000);
      IF v_opp_ms - v_elapsed_ms > 0 THEN
        RETURN jsonb_build_object(
          'ok', false,
          'error', 'timeout_not_reached',
          'remaining_ms', (v_opp_ms - v_elapsed_ms)
        );
      END IF;
      v_next_state := jsonb_set(v_room.state, ARRAY['clocks', v_opp_color], '0'::jsonb, true);
      v_reason := '@' || (v_opp->>'username') || ' FLAGGED (OUT OF TIME) ' || chr(8212) || ' @' || (v_caller->>'username') || ' WINS!';
    ELSE
      IF v_now - v_turn_started < interval '180 seconds' THEN
        RETURN jsonb_build_object('ok', false, 'error', 'timeout_not_reached');
      END IF;
      v_reason := '@' || (v_opp->>'username') || ' TIMED OUT ' || chr(8212) || ' @' || (v_caller->>'username') || ' WINS!';
    END IF;
    v_winner_id := (v_caller->>'id')::uuid;
  ELSE
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_action');
  END IF;

  v_result := jsonb_build_object(
    'isOver', true,
    'winner', CASE WHEN v_winner_id = (v_p1->>'id')::uuid THEN v_p1->>'color' ELSE v_p2->>'color' END,
    'reason', v_reason
  );

  v_room := public._settle_chess_room_internal(v_room, v_next_state, v_winner_id, false, v_result, v_now);
  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

REVOKE ALL ON FUNCTION public.online_finish_chess_room(text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.online_finish_chess_room(text, uuid, text) TO service_role;

-- 8. Client-facing Chess Elo RPCs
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
BEGIN
  IF v_cat NOT IN ('bullet', 'blitz', 'rapid') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_category');
  END IF;

  IF v_uid IS NOT NULL THEN
    SELECT EXISTS (SELECT 1 FROM public.banned_users bu WHERE bu.user_id = v_uid)
      INTO v_is_caller_banned;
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
      WHEN v_uid IS NOT NULL AND NOT v_is_caller_banned THEN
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

  IF v_uid IS NOT NULL AND NOT v_is_caller_banned AND v_my_rank IS NULL THEN
    SELECT p.username INTO v_my_username FROM public.profiles p WHERE p.id = v_uid;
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

COMMIT;