BEGIN;

-- Fix wrong column reference on public.room_invites (sender_id -> from_user_id)
-- Leaves tables, RLS policies, Realtime publication, and pg_cron jobs from 020 untouched.

CREATE OR REPLACE FUNCTION public.online_record_chat_strike(
  p_user_id uuid,
  p_room_code text,
  p_reason text DEFAULT 'profanity_chat'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_code text := upper(btrim(COALESCE(p_room_code, '')));
  v_next_strikes integer;
  v_is_adm boolean;
BEGIN
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned', 'banned', true, 'strikes', 3, 'max_strikes', 3);
  END IF;

  INSERT INTO public.chat_warnings (user_id, strike_count, last_violation_at, last_reason, updated_at)
  VALUES (p_user_id, 1, v_now, left(COALESCE(p_reason, 'profanity_chat') || ' (' || v_code || ')', 120), v_now)
  ON CONFLICT (user_id) DO UPDATE SET
    strike_count = LEAST(3, public.chat_warnings.strike_count + 1),
    last_violation_at = v_now,
    last_reason = left(COALESCE(p_reason, 'profanity_chat') || ' (' || v_code || ')', 120),
    updated_at = v_now
  RETURNING strike_count INTO v_next_strikes;

  v_is_adm := public._is_admin(p_user_id);

  IF v_next_strikes >= 3 AND NOT v_is_adm THEN
    INSERT INTO public.banned_users (user_id, reason, banned_at, banned_by)
    VALUES (
      p_user_id,
      'Auto-banned: 3 profanity warnings in online chat.',
      v_now,
      NULL
    )
    ON CONFLICT (user_id) DO UPDATE SET
      reason = EXCLUDED.reason,
      banned_at = v_now,
      banned_by = NULL;

    UPDATE public.game_rooms
      SET status = 'cancelled',
          state = COALESCE(state, '{}'::jsonb) || jsonb_build_object('cancelledBySystem', true, 'banCancelled', true),
          updated_at = v_now
      WHERE host_id = p_user_id AND status = 'waiting';

    UPDATE public.room_invites
      SET status = 'expired'
      WHERE status = 'pending'
        AND (from_user_id = p_user_id OR room_code IN (
          SELECT code FROM public.game_rooms WHERE host_id = p_user_id AND status = 'cancelled'
        ));

    UPDATE public.chess_matchmaking_queue
      SET status = 'cancelled', last_heartbeat_at = v_now
      WHERE user_id = p_user_id AND status = 'searching';

    RETURN jsonb_build_object(
      'ok', true,
      'strikes', v_next_strikes,
      'max_strikes', 3,
      'banned', true,
      'admin_exempt', false
    );
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'strikes', v_next_strikes,
    'max_strikes', 3,
    'banned', false,
    'admin_exempt', (v_next_strikes >= 3 AND v_is_adm)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.online_record_chat_strike(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.online_record_chat_strike(uuid, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_set_ban(
  p_target_user_id uuid,
  p_banned boolean,
  p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_cancelled integer := 0;
BEGIN
  IF v_uid IS NULL OR NOT public._is_admin(v_uid) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  IF p_target_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_user');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM auth.users WHERE id = p_target_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'user_not_found');
  END IF;

  IF COALESCE(p_banned, false) THEN
    IF p_target_user_id = v_uid THEN
      RETURN jsonb_build_object('ok', false, 'error', 'cannot_ban_self');
    END IF;
    IF public._is_admin(p_target_user_id) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'cannot_ban_admin');
    END IF;

    IF char_length(COALESCE(v_reason, '')) > 200 THEN
      v_reason := left(v_reason, 200);
    END IF;

    INSERT INTO public.banned_users (user_id, reason, banned_at, banned_by)
    VALUES (p_target_user_id, v_reason, v_now, v_uid)
    ON CONFLICT (user_id) DO UPDATE SET
      reason = EXCLUDED.reason,
      banned_at = v_now,
      banned_by = v_uid;

    UPDATE public.game_rooms
      SET status = 'cancelled',
          state = COALESCE(state, '{}'::jsonb) || jsonb_build_object('cancelledByAdmin', true, 'banCancelled', true),
          updated_at = v_now
      WHERE host_id = p_target_user_id AND status = 'waiting';
    GET DIAGNOSTICS v_cancelled = ROW_COUNT;

    UPDATE public.room_invites
      SET status = 'expired'
      WHERE status = 'pending' AND from_user_id = p_target_user_id;

    UPDATE public.chess_matchmaking_queue
      SET status = 'cancelled', last_heartbeat_at = v_now
      WHERE user_id = p_target_user_id AND status = 'searching';

    RETURN jsonb_build_object('ok', true, 'banned', true, 'cancelled_waiting_rooms', v_cancelled);
  ELSE
    DELETE FROM public.banned_users WHERE user_id = p_target_user_id;

    UPDATE public.chat_warnings
      SET strike_count = 0, last_reason = NULL, updated_at = v_now
      WHERE user_id = p_target_user_id;

    UPDATE public.ban_appeals
      SET status = 'accepted'
      WHERE user_id = p_target_user_id AND status = 'pending';

    RETURN jsonb_build_object('ok', true, 'banned', false);
  END IF;
END;
$$;

COMMIT;