BEGIN;

GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL ON TABLE public.profiles, public.leaderboard_scores, public.game_rooms, public.game_tickets TO service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;

-- 1. Chess: rejoin allowed without re-charging; refills synced
CREATE OR REPLACE FUNCTION public.online_join_chess_room(
  p_code text,
  p_user_id uuid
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
    'turn', 'w',
    'ply', 0,
    'history', '[]'::jsonb,
    'lastMove', null,
    'turnStartedAt', v_now,
    'result', null,
    'settlement', null
  );

  UPDATE public.game_rooms
    SET status = 'playing',
        players = v_players,
        state = v_state,
        updated_at = v_now
    WHERE code = v_code
    RETURNING * INTO v_room;

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

-- 2. Dots & Boxes: rejoin allowed + sync refills and reset last_refill_at on charge
CREATE OR REPLACE FUNCTION public.online_join_dots_room(
  p_code text,
  p_user_id uuid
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
    SET status = 'playing',
        players = v_players,
        state = v_room.state || jsonb_build_object('turnIdx', 0, 'turnStartedAt', v_now),
        updated_at = v_now
    WHERE code = v_code
    RETURNING * INTO v_room;

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

-- 3. Ludo: rejoin allowed + sorted row locks + sync refills and reset last_refill_at on charge
CREATE OR REPLACE FUNCTION public.online_join_ludo_room(
  p_code text,
  p_user_id uuid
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
      'id', v_joiner.id::text,
      'username', v_joiner.username,
      'slotId', v_slot_id,
      'color', v_slot_color,
      'tokens', jsonb_build_array(-1, -1, -1, -1)
    )
  );

  UPDATE public.game_rooms
    SET status = v_status,
        players = v_players,
        state = v_room.state || jsonb_build_object('turnIdx', 0, 'dice', null, 'turnStartedAt', v_now),
        updated_at = v_now
    WHERE code = v_code
    RETURNING * INTO v_room;

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

REVOKE ALL ON FUNCTION public.online_join_chess_room(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_join_dots_room(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_join_ludo_room(text, uuid) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.online_join_chess_room(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_join_dots_room(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_join_ludo_room(text, uuid) TO service_role;

COMMIT;