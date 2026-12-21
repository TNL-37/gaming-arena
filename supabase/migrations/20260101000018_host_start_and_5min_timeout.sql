BEGIN;

-- ============================================================================
-- 1. DOTS & BOXES: join into waiting room (no charge until host starts)
-- ============================================================================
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

  SELECT * INTO v_joiner FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;

  SELECT r.coins, r.last_refill_at
    INTO v_join_coins, v_join_refill
    FROM public._apply_coin_refill(v_joiner.coins, v_joiner.last_refill_at, v_now) AS r;

  IF v_join_coins IS DISTINCT FROM v_joiner.coins OR v_join_refill IS DISTINCT FROM v_joiner.last_refill_at THEN
    UPDATE public.profiles SET coins = v_join_coins, last_refill_at = v_join_refill WHERE id = v_joiner.id;
  END IF;

  IF v_join_coins < v_room.entry_cost THEN
    RETURN jsonb_build_object('ok', false, 'error', 'insufficient_coins', 'entry_cost', v_room.entry_cost, 'coins', v_join_coins);
  END IF;

  UPDATE public.game_rooms
    SET players = v_room.players || jsonb_build_array(
          jsonb_build_object('id', v_joiner.id::text, 'username', v_joiner.username, 'color', '#22d3ee', 'score', 0)
        ),
        updated_at = v_now
    WHERE code = v_code
    RETURNING * INTO v_room;

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

-- Host-only Start RPC for Dots & Boxes (public & private)
CREATE OR REPLACE FUNCTION public.online_start_dots_room(p_code text, p_user_id uuid)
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
  v_all_ids uuid[];
  v_p public.profiles%ROWTYPE;
  v_coins integer;
  v_refill timestamptz;
  v_host_short boolean := false;
  v_other_short boolean := false;
  v_short_username text := NULL;
  v_host_coins integer := 0;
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

  IF v_room.updated_at < v_now - interval '5 minutes' THEN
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

  IF jsonb_array_length(v_room.players) < 2 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'need_more_players');
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_room.players) elem
    WHERE public._is_banned((elem->>'id')::uuid)
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'player_unavailable');
  END IF;

  SELECT array_agg(DISTINCT (elem->>'id')::uuid ORDER BY (elem->>'id')::uuid)
    INTO v_all_ids
    FROM jsonb_array_elements(v_room.players) elem;

  PERFORM id FROM public.profiles WHERE id = ANY(v_all_ids) ORDER BY id FOR UPDATE;

  FOR v_p IN SELECT * FROM public.profiles WHERE id = ANY(v_all_ids) ORDER BY id LOOP
    SELECT r.coins, r.last_refill_at
      INTO v_coins, v_refill
      FROM public._apply_coin_refill(v_p.coins, v_p.last_refill_at, v_now) AS r;

    IF v_coins IS DISTINCT FROM v_p.coins OR v_refill IS DISTINCT FROM v_p.last_refill_at THEN
      UPDATE public.profiles SET coins = v_coins, last_refill_at = v_refill WHERE id = v_p.id;
    END IF;

    IF v_p.id = p_user_id THEN
      v_host_coins := v_coins;
      IF v_coins < v_room.entry_cost THEN v_host_short := true; END IF;
    ELSIF v_coins < v_room.entry_cost THEN
      v_other_short := true;
      v_short_username := v_p.username;
    END IF;
  END LOOP;

  IF v_host_short THEN
    RETURN jsonb_build_object('ok', false, 'error', 'insufficient_coins', 'entry_cost', v_room.entry_cost, 'coins', v_host_coins);
  END IF;
  IF v_other_short THEN
    RETURN jsonb_build_object('ok', false, 'error', 'player_insufficient_coins', 'username', v_short_username);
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

  UPDATE public.game_rooms
    SET status = 'playing',
        state = v_room.state || jsonb_build_object('turnIdx', 0, 'turnStartedAt', v_now),
        updated_at = v_now
    WHERE code = v_code
    RETURNING * INTO v_room;

  UPDATE public.room_invites
    SET status = 'expired'
    WHERE room_code = v_code AND status = 'pending';

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

-- Guest leave RPC for Dots & Boxes waiting room (does not reset AFK host timer)
CREATE OR REPLACE FUNCTION public.online_leave_dots_room(p_code text, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_code text := upper(btrim(COALESCE(p_code, '')));
  v_room public.game_rooms%ROWTYPE;
  v_next_players jsonb;
BEGIN
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND OR v_room.game_id <> 'dots-and-boxes' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;
  IF v_room.status <> 'waiting' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_waiting');
  END IF;
  IF v_room.host_id = p_user_id THEN
    RETURN jsonb_build_object('ok', false, 'error', 'host_must_cancel');
  END IF;

  SELECT COALESCE(jsonb_agg(elem ORDER BY ord), '[]'::jsonb)
    INTO v_next_players
    FROM jsonb_array_elements(v_room.players) WITH ORDINALITY AS t(elem, ord)
    WHERE elem->>'id' <> p_user_id::text;

  IF jsonb_array_length(v_next_players) = jsonb_array_length(v_room.players) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_in_room');
  END IF;

  UPDATE public.game_rooms
    SET players = v_next_players
    WHERE code = v_code
    RETURNING * INTO v_room;

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

-- ============================================================================
-- 2. LUDO: join into waiting room (no charge until host starts; unique slots)
-- ============================================================================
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

  -- Pick first unused slot in [2, 1, 3] so leave + rejoin never collides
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
            'id', v_joiner.id::text, 'username', v_joiner.username, 'slotId', v_slot_id,
            'color', v_slot_color, 'tokens', jsonb_build_array(-1, -1, -1, -1)
          )
        ),
        updated_at = v_now
    WHERE code = v_code
    RETURNING * INTO v_room;

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

-- Host-only Start RPC for Ludo (public & private; allows starting with 2+ players)
CREATE OR REPLACE FUNCTION public.online_start_ludo_room(p_code text, p_user_id uuid)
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
  v_seat_count integer;
  v_all_ids uuid[];
  v_p public.profiles%ROWTYPE;
  v_coins integer;
  v_refill timestamptz;
  v_host_short boolean := false;
  v_other_short boolean := false;
  v_short_username text := NULL;
  v_host_coins integer := 0;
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

  IF v_room.updated_at < v_now - interval '5 minutes' THEN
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

  v_seat_count := jsonb_array_length(v_room.players);
  IF v_seat_count < 2 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'need_more_players');
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_room.players) elem
    WHERE public._is_banned((elem->>'id')::uuid)
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'player_unavailable');
  END IF;

  SELECT array_agg(DISTINCT (elem->>'id')::uuid ORDER BY (elem->>'id')::uuid)
    INTO v_all_ids
    FROM jsonb_array_elements(v_room.players) elem;

  PERFORM id FROM public.profiles WHERE id = ANY(v_all_ids) ORDER BY id FOR UPDATE;

  FOR v_p IN SELECT * FROM public.profiles WHERE id = ANY(v_all_ids) ORDER BY id LOOP
    SELECT r.coins, r.last_refill_at
      INTO v_coins, v_refill
      FROM public._apply_coin_refill(v_p.coins, v_p.last_refill_at, v_now) AS r;

    IF v_coins IS DISTINCT FROM v_p.coins OR v_refill IS DISTINCT FROM v_p.last_refill_at THEN
      UPDATE public.profiles SET coins = v_coins, last_refill_at = v_refill WHERE id = v_p.id;
    END IF;

    IF v_p.id = p_user_id THEN
      v_host_coins := v_coins;
      IF v_coins < v_room.entry_cost THEN v_host_short := true; END IF;
    ELSIF v_coins < v_room.entry_cost THEN
      v_other_short := true;
      v_short_username := v_p.username;
    END IF;
  END LOOP;

  IF v_host_short THEN
    RETURN jsonb_build_object('ok', false, 'error', 'insufficient_coins', 'entry_cost', v_room.entry_cost, 'coins', v_host_coins);
  END IF;
  IF v_other_short THEN
    RETURN jsonb_build_object('ok', false, 'error', 'player_insufficient_coins', 'username', v_short_username);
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

  UPDATE public.game_rooms
    SET status = 'playing',
        state = v_room.state || jsonb_build_object(
          'turnIdx', 0,
          'dice', null,
          'turnStartedAt', v_now,
          'maxPlayers', v_seat_count
        ),
        updated_at = v_now
    WHERE code = v_code
    RETURNING * INTO v_room;

  UPDATE public.room_invites
    SET status = 'expired'
    WHERE room_code = v_code AND status = 'pending';

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

-- Guest leave RPC for Ludo waiting room (does not reset AFK host timer)
CREATE OR REPLACE FUNCTION public.online_leave_ludo_room(p_code text, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_code text := upper(btrim(COALESCE(p_code, '')));
  v_room public.game_rooms%ROWTYPE;
  v_next_players jsonb;
BEGIN
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND OR v_room.game_id <> 'ludo' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;
  IF v_room.status <> 'waiting' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_waiting');
  END IF;
  IF v_room.host_id = p_user_id THEN
    RETURN jsonb_build_object('ok', false, 'error', 'host_must_cancel');
  END IF;

  SELECT COALESCE(jsonb_agg(elem ORDER BY ord), '[]'::jsonb)
    INTO v_next_players
    FROM jsonb_array_elements(v_room.players) WITH ORDINALITY AS t(elem, ord)
    WHERE elem->>'id' <> p_user_id::text;

  IF jsonb_array_length(v_next_players) = jsonb_array_length(v_room.players) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_in_room');
  END IF;

  UPDATE public.game_rooms
    SET players = v_next_players
    WHERE code = v_code
    RETURNING * INTO v_room;

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

-- ============================================================================
-- 3. Clock-skew-safe waiting-room expiry check (Dots & Ludo)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.online_check_waiting_room(p_code text, p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_code text := upper(btrim(COALESCE(p_code, '')));
  v_room public.game_rooms%ROWTYPE;
BEGIN
  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;

  IF v_room.host_id <> p_user_id AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_room.players) elem
    WHERE elem->>'id' = p_user_id::text
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_in_room');
  END IF;

  IF v_room.status = 'waiting'
     AND v_room.game_id IN ('dots-and-boxes', 'ludo')
     AND v_room.updated_at < v_now - interval '5 minutes' THEN
    UPDATE public.game_rooms
      SET status = 'cancelled',
          state = COALESCE(v_room.state, '{}'::jsonb) || jsonb_build_object('cancelledByCleanup', true, 'reason', 'waiting_timeout'),
          updated_at = v_now
      WHERE code = v_code
      RETURNING * INTO v_room;

    UPDATE public.room_invites
      SET status = 'expired'
      WHERE room_code = v_code AND status = 'pending';

    RETURN jsonb_build_object('ok', true, 'expired', true, 'room', to_jsonb(v_room));
  END IF;

  RETURN jsonb_build_object('ok', true, 'expired', (v_room.status = 'cancelled'), 'room', to_jsonb(v_room));
END;
$$;

-- ============================================================================
-- 4. Tighten _cleanup_abandoned_rooms: 5 min waiting timeout for Dots & Ludo
-- ============================================================================
CREATE OR REPLACE FUNCTION public._cleanup_abandoned_rooms()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_max_coins constant integer := 1000;
  v_hard_max constant integer := 50000;
  v_waiting_cancelled integer := 0;
  v_playing_cancelled integer := 0;
  v_room public.game_rooms%ROWTYPE;
  v_pids uuid[];
  v_prof public.profiles%ROWTYPE;
  v_coins integer;
  v_last_refill timestamptz;
  v_next_coins integer;
  v_next_refill timestamptz;
BEGIN
  -- 1. Cancel stale waiting rooms (5 min for Dots/Ludo, 30 min for Chess) + expire invites
  WITH expired_rooms AS (
    UPDATE public.game_rooms
      SET status = 'cancelled',
          state = COALESCE(state, '{}'::jsonb) || jsonb_build_object('cancelledByCleanup', true, 'reason', 'waiting_timeout'),
          updated_at = v_now
      WHERE status = 'waiting'
        AND (
          (game_id IN ('dots-and-boxes', 'ludo') AND updated_at < v_now - interval '5 minutes')
          OR (game_id NOT IN ('dots-and-boxes', 'ludo') AND updated_at < v_now - interval '30 minutes')
        )
      RETURNING code
  ),
  expired_invites AS (
    UPDATE public.room_invites
      SET status = 'expired'
      WHERE status = 'pending'
        AND room_code IN (SELECT code FROM expired_rooms)
  )
  SELECT count(*) INTO v_waiting_cancelled FROM expired_rooms;

  -- 2. Cancel stuck playing rooms (> 2 hours inactive) and refund entry costs
  FOR v_room IN
    SELECT *
    FROM public.game_rooms
    WHERE status = 'playing'
      AND updated_at < v_now - interval '2 hours'
    FOR UPDATE SKIP LOCKED
  LOOP
    SELECT array_agg(DISTINCT (elem->>'id')::uuid ORDER BY (elem->>'id')::uuid)
      INTO v_pids
      FROM jsonb_array_elements(v_room.players) elem
      WHERE elem->>'id' IS NOT NULL;

    IF v_pids IS NOT NULL AND array_length(v_pids, 1) > 0 AND COALESCE(v_room.entry_cost, 0) > 0 THEN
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
    END IF;

    UPDATE public.game_rooms
      SET status = 'cancelled',
          state = COALESCE(v_room.state, '{}'::jsonb) || jsonb_build_object(
            'cancelledByCleanup', true,
            'reason', 'inactivity_timeout',
            'refunded', (COALESCE(v_room.entry_cost, 0) > 0)
          ),
          updated_at = v_now
      WHERE code = v_room.code;

    v_playing_cancelled := v_playing_cancelled + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'waiting_cancelled', v_waiting_cancelled,
    'playing_cancelled', v_playing_cancelled,
    'ran_at', v_now
  );
END;
$$;

-- Strict permissions (service_role only)
REVOKE ALL ON FUNCTION public.online_join_dots_room(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_start_dots_room(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_leave_dots_room(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_join_ludo_room(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_start_ludo_room(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_leave_ludo_room(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_check_waiting_room(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._cleanup_abandoned_rooms() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.online_join_dots_room(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_start_dots_room(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_leave_dots_room(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_join_ludo_room(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_start_ludo_room(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_leave_ludo_room(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_check_waiting_room(text, uuid) TO service_role;

-- Reschedule pg_cron to run every minute for responsive 5-minute auto-close
SELECT cron.unschedule('cleanup-abandoned-rooms')
WHERE EXISTS (
  SELECT 1 FROM cron.job WHERE jobname = 'cleanup-abandoned-rooms'
);

SELECT cron.schedule(
  'cleanup-abandoned-rooms',
  '* * * * *',
  $$SELECT public._cleanup_abandoned_rooms();$$
);

COMMIT;