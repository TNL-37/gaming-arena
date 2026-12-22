BEGIN;

-- ============================================================================
-- 1. Participant helper (reads auth.uid() directly to prevent user enumeration)
-- ============================================================================
CREATE OR REPLACE FUNCTION public._is_room_participant(p_room_code text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT auth.uid() IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.game_rooms r
    WHERE r.code = upper(btrim(COALESCE(p_room_code, '')))
      AND (
        r.host_id = auth.uid()
        OR r.players @> jsonb_build_array(jsonb_build_object('id', auth.uid()::text))
      )
  );
$$;

REVOKE ALL ON FUNCTION public._is_room_participant(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public._is_room_participant(text) TO authenticated, service_role;

-- ============================================================================
-- 2. room_messages (read-only for room participants; inserts strictly via Edge Fn)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.room_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_code text NOT NULL REFERENCES public.game_rooms(code) ON DELETE CASCADE,
  sender_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  sender_username text NOT NULL,
  kind text NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'quick')),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 160),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS room_messages_room_created_idx
  ON public.room_messages (room_code, created_at DESC);

ALTER TABLE public.room_messages ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.room_messages FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.room_messages TO authenticated;
GRANT ALL ON TABLE public.room_messages TO service_role;

DROP POLICY IF EXISTS "Participants can view room messages" ON public.room_messages;
CREATE POLICY "Participants can view room messages"
  ON public.room_messages FOR SELECT
  USING (public._is_room_participant(room_code));

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'room_messages'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.room_messages;
  END IF;
END;
$$;

-- ============================================================================
-- 3. chat_warnings (3-strike tracker; users can read own strike count only)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.chat_warnings (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  strike_count integer NOT NULL DEFAULT 0 CHECK (strike_count >= 0 AND strike_count <= 3),
  last_violation_at timestamptz,
  last_reason text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.chat_warnings ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.chat_warnings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.chat_warnings TO authenticated;
GRANT ALL ON TABLE public.chat_warnings TO service_role;

DROP POLICY IF EXISTS "Users can view own chat warnings" ON public.chat_warnings;
CREATE POLICY "Users can view own chat warnings"
  ON public.chat_warnings FOR SELECT
  USING (auth.uid() = user_id);

-- ============================================================================
-- 4. ban_appeals (recovery requests; users can read own appeals only)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.ban_appeals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  username text,
  user_email text,
  banned_reason text,
  message text NOT NULL CHECK (char_length(message) BETWEEN 10 AND 1000),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'reviewed', 'accepted', 'rejected')),
  email_sent boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ban_appeals_user_created_idx
  ON public.ban_appeals (user_id, created_at DESC);

ALTER TABLE public.ban_appeals ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.ban_appeals FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.ban_appeals TO authenticated;
GRANT ALL ON TABLE public.ban_appeals TO service_role;

DROP POLICY IF EXISTS "Users can view own ban appeals" ON public.ban_appeals;
CREATE POLICY "Users can view own ban appeals"
  ON public.ban_appeals FOR SELECT
  USING (auth.uid() = user_id);

-- ============================================================================
-- 5. RPC: Send validated chat message (service_role only)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.online_send_chat_message(
  p_code text,
  p_user_id uuid,
  p_kind text,
  p_body text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_code text := upper(btrim(COALESCE(p_code, '')));
  v_kind text := CASE WHEN p_kind = 'quick' THEN 'quick' ELSE 'text' END;
  v_body text := btrim(COALESCE(p_body, ''));
  v_room public.game_rooms%ROWTYPE;
  v_prof public.profiles%ROWTYPE;
  v_last_msg timestamptz;
  v_recent_count integer := 0;
  v_msg public.room_messages%ROWTYPE;
BEGIN
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  IF char_length(v_body) < 1 OR char_length(v_body) > 160 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_message');
  END IF;

  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;
  IF v_room.status NOT IN ('waiting', 'playing', 'finished') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_unavailable');
  END IF;
  IF v_room.host_id <> p_user_id AND NOT (
    v_room.players @> jsonb_build_array(jsonb_build_object('id', p_user_id::text))
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_in_room');
  END IF;

  SELECT * INTO v_prof FROM public.profiles WHERE id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;

  -- Spam rate limit: min 1s gap, max 8 messages per 15s per user in this room
  SELECT max(created_at), count(*) FILTER (WHERE created_at >= v_now - interval '15 seconds')
    INTO v_last_msg, v_recent_count
    FROM public.room_messages
    WHERE room_code = v_code AND sender_id = p_user_id;

  IF v_last_msg IS NOT NULL AND v_last_msg > v_now - interval '1 second' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'rate_limited');
  END IF;
  IF v_recent_count >= 8 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'rate_limited');
  END IF;

  INSERT INTO public.room_messages (room_code, sender_id, sender_username, kind, body, created_at)
  VALUES (v_code, p_user_id, v_prof.username, v_kind, v_body, v_now)
  RETURNING * INTO v_msg;

  RETURN jsonb_build_object('ok', true, 'message', to_jsonb(v_msg));
END;
$$;

-- ============================================================================
-- 6. RPC: Record profanity strike & auto-ban on strike 3 (service_role only)
-- ============================================================================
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

-- ============================================================================
-- 7. RPC: Submit ban recovery appeal (service_role only; 1 per 24h rate limit)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.online_submit_ban_appeal(
  p_user_id uuid,
  p_user_email text,
  p_message text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_msg text := btrim(COALESCE(p_message, ''));
  v_email text := NULLIF(btrim(COALESCE(p_user_email, '')), '');
  v_ban public.banned_users%ROWTYPE;
  v_username text;
  v_appeal public.ban_appeals%ROWTYPE;
BEGIN
  SELECT * INTO v_ban FROM public.banned_users WHERE user_id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_banned');
  END IF;

  IF char_length(v_msg) < 10 OR char_length(v_msg) > 1000 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_appeal_length');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.ban_appeals
    WHERE user_id = p_user_id
      AND created_at > v_now - interval '24 hours'
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'appeal_rate_limited');
  END IF;

  SELECT username INTO v_username FROM public.profiles WHERE id = p_user_id;

  INSERT INTO public.ban_appeals (
    user_id, username, user_email, banned_reason, message, status, email_sent, created_at
  )
  VALUES (
    p_user_id, v_username, v_email, v_ban.reason, v_msg, 'pending', false, v_now
  )
  RETURNING * INTO v_appeal;

  RETURN jsonb_build_object('ok', true, 'appeal', to_jsonb(v_appeal));
END;
$$;

-- ============================================================================
-- 8. Update admin_set_ban: reset chat_warnings & mark appeals accepted on unban
-- ============================================================================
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

-- ============================================================================
-- 9. Permissions + daily 7-day room_messages cleanup cron
-- ============================================================================
CREATE OR REPLACE FUNCTION public._cleanup_room_messages()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  DELETE FROM public.room_messages
    WHERE created_at < now() - interval '7 days';
END;
$$;

REVOKE ALL ON FUNCTION public.online_send_chat_message(text, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_record_chat_strike(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_submit_ban_appeal(uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._cleanup_room_messages() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.online_send_chat_message(text, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_record_chat_strike(uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_submit_ban_appeal(uuid, text, text) TO service_role;

SELECT cron.unschedule('cleanup-room-messages')
WHERE EXISTS (
  SELECT 1 FROM cron.job WHERE jobname = 'cleanup-room-messages'
);

SELECT cron.schedule(
  'cleanup-room-messages',
  '0 4 * * *',
  $$SELECT public._cleanup_room_messages();$$
);

COMMIT;