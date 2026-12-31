-- Phase 1.2: 5-strike chat moderation
-- Strikes 1 & 2: warn
-- Strike 3: warn + 24-hour chat mute (blocks text & quick-chat; admin exempt)
-- Strike 4: final warning
-- Strike 5: auto-ban (admin exempt)
-- Individual strikes expire after 30 days (rolling window).

ALTER TABLE public.chat_warnings
  ADD COLUMN IF NOT EXISTS strike_timestamps timestamptz[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS muted_until timestamptz;

-- Backfill unexpired legacy rows cleanly before tightening check constraint
UPDATE public.chat_warnings
SET strike_timestamps = CASE
      WHEN strike_count > 0 AND last_violation_at IS NOT NULL AND last_violation_at >= now() - interval '30 days'
        THEN array_fill(last_violation_at, ARRAY[LEAST(strike_count, 5)])
      ELSE '{}'
    END,
    strike_count = CASE
      WHEN strike_count > 0 AND last_violation_at IS NOT NULL AND last_violation_at >= now() - interval '30 days'
        THEN LEAST(strike_count, 5)
      ELSE 0
    END
WHERE cardinality(strike_timestamps) = 0 AND strike_count > 0;

DO $$
DECLARE
  v_con record;
BEGIN
  FOR v_con IN
    SELECT conname
      FROM pg_constraint
      WHERE conrelid = 'public.chat_warnings'::regclass
        AND contype = 'c'
        AND pg_get_constraintdef(oid) ILIKE '%strike_count%'
  LOOP
    EXECUTE format('ALTER TABLE public.chat_warnings DROP CONSTRAINT IF EXISTS %I', v_con.conname);
  END LOOP;
END;
$$;

ALTER TABLE public.chat_warnings
  ADD CONSTRAINT chat_warnings_strike_count_check CHECK (strike_count >= 0 AND strike_count <= 5);

-- Update online_send_chat_message to enforce active 24h chat mute (text & quick-chat)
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
  v_muted_until timestamptz;
  v_last_msg timestamptz;
  v_recent_count integer := 0;
  v_msg public.room_messages%ROWTYPE;
BEGIN
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;
  IF public._is_guest_user(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'guest_not_allowed');
  END IF;

  SELECT muted_until INTO v_muted_until
    FROM public.chat_warnings
    WHERE user_id = p_user_id;

  IF v_muted_until IS NOT NULL AND v_muted_until > v_now AND NOT public._is_admin(p_user_id) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'chat_muted',
      'muted', true,
      'muted_until', v_muted_until
    );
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

REVOKE ALL ON FUNCTION public.online_send_chat_message(text, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.online_send_chat_message(text, uuid, text, text) TO service_role;

-- Update online_record_chat_strike: rolling 30-day window, 24h mute at 3, auto-ban at 5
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
  v_cutoff timestamptz := v_now - interval '30 days';
  v_code text := upper(btrim(COALESCE(p_room_code, '')));
  v_reason_text text := left(COALESCE(p_reason, 'profanity_chat') || ' (' || v_code || ')', 120);
  v_is_adm boolean;
  v_row public.chat_warnings%ROWTYPE;
  v_active_ts timestamptz[] := '{}';
  v_next_ts timestamptz[] := '{}';
  v_next_strikes integer := 0;
  v_next_muted_until timestamptz := NULL;
BEGIN
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'account_banned',
      'banned', true,
      'strikes', 5,
      'max_strikes', 5
    );
  END IF;

  v_is_adm := public._is_admin(p_user_id);

  INSERT INTO public.chat_warnings (user_id, strike_count, strike_timestamps, muted_until, last_violation_at, last_reason, updated_at)
  VALUES (p_user_id, 0, '{}', NULL, NULL, NULL, v_now)
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO v_row
    FROM public.chat_warnings
    WHERE user_id = p_user_id
    FOR UPDATE;

  -- Keep only strikes within the rolling 30-day window
  SELECT COALESCE(array_agg(ts ORDER BY ts), '{}')
    INTO v_active_ts
    FROM (
      SELECT ts
        FROM unnest(COALESCE(v_row.strike_timestamps, '{}')) AS ts
        WHERE ts >= v_cutoff
      UNION ALL
      SELECT v_row.last_violation_at AS ts
        FROM generate_series(
          1,
          CASE
            WHEN cardinality(COALESCE(v_row.strike_timestamps, '{}')) = 0
              AND COALESCE(v_row.strike_count, 0) > 0
              AND v_row.last_violation_at IS NOT NULL
              AND v_row.last_violation_at >= v_cutoff
              THEN LEAST(v_row.strike_count, 5)
            ELSE 0
          END
        )
    ) AS active;

  -- Do not stack extra strikes while a non-admin user is already muted
  IF NOT v_is_adm AND v_row.muted_until IS NOT NULL AND v_row.muted_until > v_now THEN
    v_next_strikes := LEAST(5, cardinality(v_active_ts));
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'chat_muted',
      'strikes', v_next_strikes,
      'max_strikes', 5,
      'muted', true,
      'muted_until', v_row.muted_until,
      'banned', false,
      'admin_exempt', false
    );
  END IF;

  -- Append current violation, keeping at most the latest 5 timestamps
  v_next_ts := array_append(v_active_ts, v_now);
  IF cardinality(v_next_ts) > 5 THEN
    v_next_ts := v_next_ts[(cardinality(v_next_ts) - 4):cardinality(v_next_ts)];
  END IF;
  v_next_strikes := cardinality(v_next_ts);

  IF v_next_strikes = 3 AND NOT v_is_adm THEN
    v_next_muted_until := v_now + interval '24 hours';
  ELSIF v_next_strikes >= 5 AND NOT v_is_adm THEN
    v_next_muted_until := NULL;
  ELSE
    v_next_muted_until := CASE
      WHEN v_row.muted_until IS NOT NULL AND v_row.muted_until > v_now AND NOT v_is_adm
        THEN v_row.muted_until
      ELSE NULL
    END;
  END IF;

  UPDATE public.chat_warnings
    SET strike_count = v_next_strikes,
        strike_timestamps = v_next_ts,
        muted_until = v_next_muted_until,
        last_violation_at = v_now,
        last_reason = v_reason_text,
        updated_at = v_now
    WHERE user_id = p_user_id;

  IF v_next_strikes >= 5 AND NOT v_is_adm THEN
    INSERT INTO public.banned_users (user_id, reason, banned_at, banned_by)
    VALUES (
      p_user_id,
      'Auto-banned: 5 profanity warnings in online chat.',
      v_now,
      NULL
    )
    ON CONFLICT (user_id) DO UPDATE SET
      reason = EXCLUDED.reason,
      banned_at = v_now,
      banned_by = NULL;

    PERFORM public._handle_user_ban_rooms(p_user_id, v_now, false);

    RETURN jsonb_build_object(
      'ok', true,
      'strikes', v_next_strikes,
      'max_strikes', 5,
      'muted', false,
      'muted_until', NULL,
      'banned', true,
      'admin_exempt', false
    );
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'strikes', v_next_strikes,
    'max_strikes', 5,
    'muted', (v_next_muted_until IS NOT NULL AND v_next_muted_until > v_now),
    'muted_until', v_next_muted_until,
    'banned', false,
    'admin_exempt', (v_is_adm AND v_next_strikes >= 3)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.online_record_chat_strike(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.online_record_chat_strike(uuid, text, text) TO service_role;

-- Update admin_set_ban so unbanning also clears strike_timestamps and muted_until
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
  v_cleanup jsonb;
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

    v_cleanup := public._handle_user_ban_rooms(p_target_user_id, v_now, true);

    RETURN jsonb_build_object(
      'ok', true,
      'banned', true,
      'cancelled_waiting_rooms', COALESCE((v_cleanup->>'cancelled_waiting_rooms')::integer, 0),
      'evicted_waiting_rooms', COALESCE((v_cleanup->>'evicted_waiting_rooms')::integer, 0),
      'forfeited_active_rooms', COALESCE((v_cleanup->>'forfeited_active_rooms')::integer, 0)
    );
  ELSE
    DELETE FROM public.banned_users WHERE user_id = p_target_user_id;

    UPDATE public.chat_warnings
      SET strike_count = 0,
          strike_timestamps = '{}',
          muted_until = NULL,
          last_reason = NULL,
          updated_at = v_now
      WHERE user_id = p_target_user_id;

    UPDATE public.ban_appeals
      SET status = 'accepted'
      WHERE user_id = p_target_user_id AND status = 'pending';

    RETURN jsonb_build_object('ok', true, 'banned', false);
  END IF;
END;
$$;
