BEGIN;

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

  IF p_action = 'resign' THEN
    v_winner_id := (v_opp->>'id')::uuid;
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
  ELSE
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_action');
  END IF;

  v_result := jsonb_build_object('isOver', true, 'isTie', false, 'winnerId', v_winner_id, 'reason', v_reason);
  v_room := public._settle_dots_room_internal(v_room, v_room.state, v_winner_id, false, v_result, v_now);
  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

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
  ELSE
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_action');
  END IF;

  v_result := jsonb_build_object('isOver', true, 'winnerId', v_winner_id, 'reason', v_reason);
  v_room := public._settle_ludo_room_internal(v_room, v_room.state, v_winner_id, false, v_result, v_now);
  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

REVOKE ALL ON FUNCTION public.online_finish_dots_room(text, uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_finish_ludo_room(text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.online_finish_dots_room(text, uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_finish_ludo_room(text, uuid, text) TO service_role;

COMMIT;