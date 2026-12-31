-- Phase 1.1: Server-authoritative solo chess bot move persistence
-- Locks the ticket row (FOR UPDATE) and enforces expected ply to prevent replay/race exploits.

CREATE OR REPLACE FUNCTION public.solo_chess_record_move(
  p_user_id uuid,
  p_ticket_id uuid,
  p_expected_ply integer,
  p_next_fen text,
  p_next_history jsonb,
  p_next_last_move jsonb,
  p_next_result jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_ticket public.game_tickets%ROWTYPE;
  v_vd jsonb;
  v_current_history jsonb;
  v_current_ply integer;
  v_next_ply integer;
  v_existing_result jsonb;
  v_next_vd jsonb;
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

  IF p_expected_ply IS NULL OR p_expected_ply < 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_move');
  END IF;

  IF p_next_history IS NULL OR jsonb_typeof(p_next_history) <> 'array' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_move');
  END IF;

  IF NULLIF(btrim(COALESCE(p_next_fen, '')), '') IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_move');
  END IF;

  SELECT * INTO v_ticket
    FROM public.game_tickets
    WHERE id = p_ticket_id AND user_id = p_user_id
    FOR UPDATE;

  IF NOT FOUND OR v_ticket.status <> 'active' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_or_used_ticket');
  END IF;

  IF v_ticket.game_id <> 'chess' OR v_ticket.mode = 'local_pvp' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_mode');
  END IF;

  v_vd := COALESCE(v_ticket.verification_data, '{}'::jsonb);
  v_current_history := CASE
    WHEN jsonb_typeof(v_vd->'history') = 'array' THEN v_vd->'history'
    ELSE '[]'::jsonb
  END;
  v_current_ply := COALESCE(
    CASE
      WHEN jsonb_typeof(v_vd->'ply') = 'number' THEN (v_vd->>'ply')::integer
      ELSE NULL
    END,
    jsonb_array_length(v_current_history)
  );
  v_existing_result := v_vd->'result';

  IF jsonb_typeof(v_existing_result) = 'object'
     AND COALESCE((v_existing_result->>'isOver')::boolean, false) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'game_already_over',
      'fen', v_vd->>'fen',
      'history', v_current_history,
      'ply', v_current_ply,
      'lastMove', v_vd->'lastMove',
      'result', v_existing_result,
      'playerColor', COALESCE(v_vd->>'playerColor', 'w')
    );
  END IF;

  IF v_current_ply <> p_expected_ply THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'stale_state',
      'fen', v_vd->>'fen',
      'history', v_current_history,
      'ply', v_current_ply,
      'lastMove', v_vd->'lastMove',
      'result', v_existing_result,
      'playerColor', COALESCE(v_vd->>'playerColor', 'w')
    );
  END IF;

  v_next_ply := jsonb_array_length(p_next_history);
  IF v_next_ply < v_current_ply + 1 OR v_next_ply > v_current_ply + 2 OR v_next_ply > 500 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_move');
  END IF;

  v_next_vd := v_vd || jsonb_build_object(
    'fen', btrim(p_next_fen),
    'history', p_next_history,
    'ply', v_next_ply,
    'lastMove', p_next_last_move,
    'result', p_next_result,
    'updatedAt', v_now
  );

  UPDATE public.game_tickets
    SET verification_data = v_next_vd
    WHERE id = v_ticket.id;

  RETURN jsonb_build_object(
    'ok', true,
    'fen', btrim(p_next_fen),
    'history', p_next_history,
    'ply', v_next_ply,
    'lastMove', p_next_last_move,
    'result', p_next_result,
    'playerColor', COALESCE(v_vd->>'playerColor', 'w'),
    'server_now', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public.solo_chess_record_move(uuid, uuid, integer, text, jsonb, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.solo_chess_record_move(uuid, uuid, integer, text, jsonb, jsonb, jsonb) TO service_role;
