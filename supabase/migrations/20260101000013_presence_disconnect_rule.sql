BEGIN;

-- 1. Dedicated per-player presence table (avoids rewriting game_rooms JSONB on heartbeats)
CREATE TABLE IF NOT EXISTS public.room_presence (
  room_code text NOT NULL REFERENCES public.game_rooms(code) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (room_code, user_id)
);

CREATE INDEX IF NOT EXISTS room_presence_room_idx
  ON public.room_presence (room_code, last_seen_at DESC);

ALTER TABLE public.room_presence ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.room_presence FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.room_presence TO authenticated;
GRANT ALL ON TABLE public.room_presence TO service_role;

DROP POLICY IF EXISTS "Room presence viewable by participants" ON public.room_presence;
CREATE POLICY "Room presence viewable by participants"
  ON public.room_presence FOR SELECT
  TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM public.game_rooms r
      WHERE r.code = room_presence.room_code
        AND r.players @> jsonb_build_array(jsonb_build_object('id', auth.uid()::text))
    )
  );

-- 2. Authenticated heartbeat RPC returning server_now + all seat timestamps
CREATE OR REPLACE FUNCTION public.room_heartbeat(p_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_code text := upper(btrim(COALESCE(p_code, '')));
  v_room public.game_rooms%ROWTYPE;
  v_peers jsonb := '{}'::jsonb;
  v_fallback timestamptz;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  IF public._is_banned(v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;

  IF v_room.status <> 'playing' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'match_not_active', 'status', v_room.status);
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM jsonb_array_elements(v_room.players) elem
    WHERE (elem->>'id')::uuid = v_uid
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_a_player');
  END IF;

  INSERT INTO public.room_presence (room_code, user_id, last_seen_at)
  VALUES (v_code, v_uid, v_now)
  ON CONFLICT (room_code, user_id) DO UPDATE
    SET last_seen_at = v_now;

  v_fallback := COALESCE((v_room.state->>'turnStartedAt')::timestamptz, v_room.updated_at, v_now);

  SELECT COALESCE(
    jsonb_object_agg(
      elem->>'id',
      COALESCE(rp.last_seen_at, v_fallback)
    ),
    '{}'::jsonb
  )
  INTO v_peers
  FROM jsonb_array_elements(v_room.players) elem
  LEFT JOIN public.room_presence rp
    ON rp.room_code = v_code
   AND rp.user_id = (elem->>'id')::uuid;

  RETURN jsonb_build_object(
    'ok', true,
    'server_now', v_now,
    'peers', v_peers
  );
END;
$$;

REVOKE ALL ON FUNCTION public.room_heartbeat(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.room_heartbeat(text) TO authenticated, service_role;

-- 3. Chess: preserve 012 clock flag-fall + add 60s claim_disconnect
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
  v_opp_id uuid;
  v_opp_color text;
  v_opp_ms integer;
  v_opp_last_seen timestamptz;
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

  v_opp_id := (v_opp->>'id')::uuid;
  v_next_state := v_room.state;

  IF p_action = 'resign' THEN
    v_winner_id := v_opp_id;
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
  ELSIF p_action = 'claim_disconnect' THEN
    INSERT INTO public.room_presence (room_code, user_id, last_seen_at)
    VALUES (v_code, p_user_id, v_now)
    ON CONFLICT (room_code, user_id) DO UPDATE SET last_seen_at = v_now;

    SELECT rp.last_seen_at INTO v_opp_last_seen
      FROM public.room_presence rp
      WHERE rp.room_code = v_code AND rp.user_id = v_opp_id;

    v_opp_last_seen := COALESCE(
      v_opp_last_seen,
      (v_room.state->>'turnStartedAt')::timestamptz,
      v_room.updated_at
    );
    v_elapsed_ms := GREATEST(0, floor(EXTRACT(EPOCH FROM (v_now - v_opp_last_seen)) * 1000)::integer);
    IF v_elapsed_ms < 60000 THEN
      RETURN jsonb_build_object(
        'ok', false,
        'error', 'disconnect_grace_active',
        'remaining_ms', (60000 - v_elapsed_ms)
      );
    END IF;
    v_winner_id := (v_caller->>'id')::uuid;
    v_reason := '@' || (v_opp->>'username') || ' DISCONNECTED ' || chr(8212) || ' @' || (v_caller->>'username') || ' WINS!';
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

-- 4. Dots & Boxes: add 60s claim_disconnect
CREATE OR REPLACE FUNCTION public.online_finish_dots_room(
  p_code text,
  p_user_id uuid,
  p_action text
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
  v_p1 jsonb;
  v_p2 jsonb;
  v_caller jsonb;
  v_opp jsonb;
  v_opp_id uuid;
  v_opp_last_seen timestamptz;
  v_elapsed_ms integer;
  v_turn_idx integer;
  v_turn_started timestamptz;
  v_winner_id uuid;
  v_reason text;
  v_result jsonb;
BEGIN
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND OR v_room.game_id <> 'dots-and-boxes' THEN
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

  v_opp_id := (v_opp->>'id')::uuid;

  IF p_action = 'resign' THEN
    v_winner_id := v_opp_id;
    v_reason := '@' || (v_caller->>'username') || ' RESIGNED ' || chr(8212) || ' @' || (v_opp->>'username') || ' WINS!';
  ELSIF p_action = 'claim_timeout' THEN
    v_turn_idx := COALESCE((v_room.state->>'turnIdx')::integer, 0);
    IF (v_room.players->v_turn_idx->>'id')::uuid = p_user_id THEN
      RETURN jsonb_build_object('ok', false, 'error', 'not_opponent_turn');
    END IF;
    v_turn_started := COALESCE((v_room.state->>'turnStartedAt')::timestamptz, v_room.updated_at);
    IF v_now - v_turn_started < interval '180 seconds' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'timeout_not_reached');
    END IF;
    v_winner_id := p_user_id;
    v_reason := '@' || (v_opp->>'username') || ' TIMED OUT ' || chr(8212) || ' @' || (v_caller->>'username') || ' WINS!';
  ELSIF p_action = 'claim_disconnect' THEN
    INSERT INTO public.room_presence (room_code, user_id, last_seen_at)
    VALUES (v_code, p_user_id, v_now)
    ON CONFLICT (room_code, user_id) DO UPDATE SET last_seen_at = v_now;

    SELECT rp.last_seen_at INTO v_opp_last_seen
      FROM public.room_presence rp
      WHERE rp.room_code = v_code AND rp.user_id = v_opp_id;

    v_opp_last_seen := COALESCE(
      v_opp_last_seen,
      (v_room.state->>'turnStartedAt')::timestamptz,
      v_room.updated_at
    );
    v_elapsed_ms := GREATEST(0, floor(EXTRACT(EPOCH FROM (v_now - v_opp_last_seen)) * 1000)::integer);
    IF v_elapsed_ms < 60000 THEN
      RETURN jsonb_build_object(
        'ok', false,
        'error', 'disconnect_grace_active',
        'remaining_ms', (60000 - v_elapsed_ms)
      );
    END IF;
    v_winner_id := p_user_id;
    v_reason := '@' || (v_opp->>'username') || ' DISCONNECTED ' || chr(8212) || ' @' || (v_caller->>'username') || ' WINS!';
  ELSE
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_action');
  END IF;

  v_result := jsonb_build_object('isOver', true, 'isTie', false, 'winnerId', v_winner_id, 'reason', v_reason);
  v_room := public._settle_dots_room_internal(v_room, v_room.state, v_winner_id, false, v_result, v_now);
  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

REVOKE ALL ON FUNCTION public.online_finish_dots_room(text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.online_finish_dots_room(text, uuid, text) TO service_role;

-- 5. Ludo: add 60s claim_disconnect (2P immediate opponent; 3P/4P requires all opponents offline >= 60s)
CREATE OR REPLACE FUNCTION public.online_finish_ludo_room(
  p_code text,
  p_user_id uuid,
  p_action text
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
  v_turn_player jsonb;
  v_caller jsonb;
  v_opp jsonb;
  v_opp_elem jsonb;
  v_opp_last_seen timestamptz;
  v_elapsed_ms integer;
  v_max_remaining_ms integer := 0;
  v_opp_count integer := 0;
  v_turn_started timestamptz;
  v_winner_id uuid;
  v_reason text;
  v_result jsonb;
BEGIN
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND OR v_room.game_id <> 'ludo' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;
  IF v_room.status <> 'playing' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'match_not_active');
  END IF;

  SELECT elem INTO v_caller
    FROM jsonb_array_elements(v_room.players) elem
    WHERE (elem->>'id')::uuid = p_user_id
    LIMIT 1;
  IF v_caller IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_a_player');
  END IF;

  IF p_action = 'resign' THEN
    IF jsonb_array_length(v_room.players) <> 2 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'resign_2p_only');
    END IF;
    SELECT elem INTO v_opp
      FROM jsonb_array_elements(v_room.players) elem
      WHERE (elem->>'id')::uuid <> p_user_id
      LIMIT 1;
    v_winner_id := (v_opp->>'id')::uuid;
    v_reason := '@' || (v_caller->>'username') || ' RESIGNED ' || chr(8212) || ' @' || (v_opp->>'username') || ' WINS!';
  ELSIF p_action = 'claim_timeout' THEN
    v_turn_idx := COALESCE((v_room.state->>'turnIdx')::integer, 0);
    v_turn_player := v_room.players->v_turn_idx;
    IF (v_turn_player->>'id')::uuid = p_user_id THEN
      RETURN jsonb_build_object('ok', false, 'error', 'not_opponent_turn');
    END IF;
    v_turn_started := COALESCE((v_room.state->>'turnStartedAt')::timestamptz, v_room.updated_at);
    IF v_now - v_turn_started < interval '180 seconds' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'timeout_not_reached');
    END IF;
    v_winner_id := p_user_id;
    v_reason := '@' || (v_turn_player->>'username') || ' TIMED OUT ' || chr(8212) || ' @' || (v_caller->>'username') || ' WINS!';
  ELSIF p_action = 'claim_disconnect' THEN
    INSERT INTO public.room_presence (room_code, user_id, last_seen_at)
    VALUES (v_code, p_user_id, v_now)
    ON CONFLICT (room_code, user_id) DO UPDATE SET last_seen_at = v_now;

    FOR v_opp_elem IN
      SELECT elem
      FROM jsonb_array_elements(v_room.players) elem
      WHERE (elem->>'id')::uuid <> p_user_id
    LOOP
      v_opp_count := v_opp_count + 1;
      v_opp := v_opp_elem;

      SELECT rp.last_seen_at INTO v_opp_last_seen
        FROM public.room_presence rp
        WHERE rp.room_code = v_code AND rp.user_id = (v_opp_elem->>'id')::uuid;

      v_opp_last_seen := COALESCE(
        v_opp_last_seen,
        (v_room.state->>'turnStartedAt')::timestamptz,
        v_room.updated_at
      );
      v_elapsed_ms := GREATEST(0, floor(EXTRACT(EPOCH FROM (v_now - v_opp_last_seen)) * 1000)::integer);
      IF v_elapsed_ms < 60000 THEN
        v_max_remaining_ms := GREATEST(v_max_remaining_ms, 60000 - v_elapsed_ms);
      END IF;
    END LOOP;

    IF v_opp_count = 0 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'invalid_room');
    END IF;

    IF v_max_remaining_ms > 0 THEN
      RETURN jsonb_build_object(
        'ok', false,
        'error', 'disconnect_grace_active',
        'remaining_ms', v_max_remaining_ms
      );
    END IF;

    v_winner_id := p_user_id;
    IF v_opp_count = 1 THEN
      v_reason := '@' || (v_opp->>'username') || ' DISCONNECTED ' || chr(8212) || ' @' || (v_caller->>'username') || ' WINS!';
    ELSE
      v_reason := 'ALL OPPONENTS DISCONNECTED ' || chr(8212) || ' @' || (v_caller->>'username') || ' WINS!';
    END IF;
  ELSE
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_action');
  END IF;

  v_result := jsonb_build_object('isOver', true, 'winnerId', v_winner_id, 'reason', v_reason);
  v_room := public._settle_ludo_room_internal(v_room, v_room.state, v_winner_id, false, v_result, v_now);
  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

REVOKE ALL ON FUNCTION public.online_finish_ludo_room(text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.online_finish_ludo_room(text, uuid, text) TO service_role;

COMMIT;