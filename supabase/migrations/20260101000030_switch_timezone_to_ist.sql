-- Switch daily challenge boundaries, default streak/analytics timezone, and cleanup cron windows to IST (Asia/Kolkata).
-- PostgreSQL timestamptz columns remain exact instants; pg_cron expressions execute in UTC (IST = UTC+05:30).

-- 1. Default and set existing app_settings.streak_timezone to Asia/Kolkata
ALTER TABLE public.app_settings
  ALTER COLUMN streak_timezone SET DEFAULT 'Asia/Kolkata';

UPDATE public.app_settings
  SET streak_timezone = 'Asia/Kolkata',
      updated_at = now()
  WHERE id = 1;

-- 2. Redefine solo_start_game_session with IST daily_date boundaries
CREATE OR REPLACE FUNCTION public.solo_start_game_session(
  p_user_id uuid,
  p_game_id text,
  p_mode text DEFAULT 'default',
  p_verification_data jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_max_coins constant integer := 1000;
  v_mode text := lower(btrim(COALESCE(p_mode, 'default')));
  v_valid_mode boolean;
  v_entry_cost integer;
  v_profile public.profiles%ROWTYPE;
  v_is_guest boolean := false;
  v_coins integer;
  v_last_refill timestamptz;
  v_was_full boolean;
  v_next_coins integer;
  v_next_last_refill timestamptz;
  v_ticket_id uuid;
  v_daily_date date := NULL;
  v_daily_key text := NULL;
  v_req_date_key text;
  v_existing public.game_tickets%ROWTYPE;
  v_vd jsonb;
  v_resume_state jsonb;
  v_insert_vd jsonb;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unauthorized');
  END IF;

  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  IF v_mode = '' THEN
    v_mode := 'default';
  END IF;

  v_entry_cost := public.get_game_entry_cost(p_game_id);
  IF v_entry_cost IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_game');
  END IF;

  v_valid_mode := CASE p_game_id
    WHEN 'snake' THEN v_mode = 'default'
    WHEN '2048' THEN v_mode = 'default'
    WHEN 'solitaire' THEN v_mode = 'default'
    WHEN 'minesweeper' THEN v_mode IN ('default', 'easy', 'medium', 'hard')
    WHEN 'sudoku' THEN v_mode IN ('default', 'easy', 'medium', 'hard', 'daily')
    WHEN 'wordle' THEN v_mode IN ('default', 'simple', 'daily')
    WHEN 'path-to-doom' THEN v_mode IN ('default', 'simple', 'daily')
    WHEN 'dots-and-boxes' THEN v_mode IN ('default', 'bot_2p', 'bot_3p', 'bot_4p', 'local_pvp')
    WHEN 'chess' THEN v_mode IN ('default', 'bot_easy', 'bot_medium', 'bot_hard', 'local_pvp')
    WHEN 'ludo' THEN v_mode IN ('default', 'bot_2p', 'bot_3p', 'bot_4p', 'local_pvp')
    ELSE false
  END;

  IF NOT v_valid_mode THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_mode');
  END IF;

  IF v_mode = 'daily' THEN
    v_daily_date := (v_now AT TIME ZONE 'Asia/Kolkata')::date;
    v_daily_key := to_char(v_daily_date, 'YYYY-MM-DD');
    v_req_date_key := NULLIF(btrim(COALESCE(p_verification_data->>'dateKey', '')), '');
    IF v_req_date_key IS NOT NULL AND v_req_date_key <> v_daily_key THEN
      RETURN jsonb_build_object(
        'ok', false,
        'error', 'daily_date_mismatch',
        'server_date_key', v_daily_key,
        'server_now', v_now
      );
    END IF;
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;

  v_is_guest := COALESCE(v_profile.is_guest, false) OR public._is_guest_user(p_user_id);

  IF v_is_guest THEN
    v_coins := v_profile.coins;
    v_last_refill := v_profile.last_refill_at;
  ELSE
    SELECT r.coins, r.last_refill_at
      INTO v_coins, v_last_refill
      FROM public._apply_coin_refill(v_profile.coins, v_profile.last_refill_at, v_now) AS r;
  END IF;

  -- Enforce once-per-IST-day daily rule before charging coins
  IF v_mode = 'daily' THEN
    SELECT * INTO v_existing
      FROM public.game_tickets
      WHERE user_id = p_user_id
        AND game_id = p_game_id
        AND mode = 'daily'
        AND daily_date = v_daily_date
        AND status IN ('active', 'won', 'lost')
      FOR UPDATE;

    IF FOUND THEN
      IF NOT v_is_guest AND (
        v_coins IS DISTINCT FROM v_profile.coins
        OR v_last_refill IS DISTINCT FROM v_profile.last_refill_at
      ) THEN
        UPDATE public.profiles
          SET coins = v_coins, last_refill_at = v_last_refill
          WHERE id = p_user_id;
      END IF;

      IF v_existing.status IN ('won', 'lost') THEN
        RETURN jsonb_build_object(
          'ok', false,
          'error', 'daily_already_completed',
          'status', v_existing.status,
          'date_key', v_daily_key,
          'is_guest', v_is_guest,
          'coins', v_coins,
          'streak', CASE WHEN v_is_guest THEN 0 ELSE v_profile.streak END,
          'best_streak', CASE WHEN v_is_guest THEN 0 ELSE v_profile.best_streak END,
          'last_refill_at', v_last_refill,
          'server_now', v_now
        );
      END IF;

      v_vd := COALESCE(v_existing.verification_data, '{}'::jsonb);
      v_resume_state := CASE p_game_id
        WHEN 'wordle' THEN
          jsonb_build_object(
            'wordLength', 5,
            'maxAttempts', COALESCE((v_vd->>'maxAttempts')::integer, 6),
            'guesses', COALESCE(v_vd->'guesses', '[]'::jsonb),
            'won', COALESCE((v_vd->>'won')::boolean, false),
            'finished', COALESCE((v_vd->>'finished')::boolean, false),
            'dateKey', v_daily_key
          ) || CASE
            WHEN COALESCE((v_vd->>'finished')::boolean, false)
              AND NOT COALESCE((v_vd->>'won')::boolean, false)
              AND NULLIF(btrim(COALESCE(v_vd->>'target', '')), '') IS NOT NULL
              THEN jsonb_build_object('answer', lower(btrim(v_vd->>'target')))
            ELSE '{}'::jsonb
          END
        WHEN 'sudoku' THEN
          jsonb_build_object(
            'puzzle', COALESCE(v_vd->'puzzle', '[]'::jsonb),
            'mistakes', COALESCE((v_vd->>'mistakes')::integer, 0),
            'hintsUsed', COALESCE((v_vd->>'hintsUsed')::integer, 0),
            'maxHints', COALESCE((v_vd->>'maxHints')::integer, 3),
            'maxMistakes', COALESCE((v_vd->>'maxMistakes')::integer, 3),
            'filled', COALESCE(v_vd->'filled', '{}'::jsonb),
            'dateKey', v_daily_key
          )
        WHEN 'path-to-doom' THEN
          jsonb_build_object(
            'startWord', v_vd->>'startWord',
            'goalWord', COALESCE(v_vd->>'goalWord', 'doom'),
            'minSteps', COALESCE((v_vd->>'minSteps')::integer, 3),
            'maxAttempts', COALESCE((v_vd->>'maxAttempts')::integer, 7),
            'dateKey', v_daily_key
          )
        ELSE
          jsonb_build_object('dateKey', v_daily_key)
      END;

      RETURN jsonb_build_object(
        'ok', true,
        'resumed', true,
        'ticket_id', v_existing.id,
        'mode', v_existing.mode,
        'date_key', v_daily_key,
        'is_guest', v_is_guest,
        'entry_cost', v_existing.entry_cost,
        'coins', v_coins,
        'streak', CASE WHEN v_is_guest THEN 0 ELSE v_profile.streak END,
        'best_streak', CASE WHEN v_is_guest THEN 0 ELSE v_profile.best_streak END,
        'last_refill_at', v_last_refill,
        'server_now', v_now,
        'resume_state', v_resume_state
      );
    END IF;
  END IF;

  IF v_coins < v_entry_cost THEN
    IF NOT v_is_guest AND (
      v_coins IS DISTINCT FROM v_profile.coins
      OR v_last_refill IS DISTINCT FROM v_profile.last_refill_at
    ) THEN
      UPDATE public.profiles
        SET coins = v_coins, last_refill_at = v_last_refill
        WHERE id = p_user_id;
    END IF;

    RETURN jsonb_build_object(
      'ok', false,
      'error', 'insufficient_coins',
      'is_guest', v_is_guest,
      'entry_cost', v_entry_cost,
      'coins', v_coins,
      'streak', CASE WHEN v_is_guest THEN 0 ELSE v_profile.streak END,
      'best_streak', CASE WHEN v_is_guest THEN 0 ELSE v_profile.best_streak END,
      'last_refill_at', v_last_refill,
      'server_now', v_now
    );
  END IF;

  -- Starting non-daily never abandons an active daily ticket.
  -- Starting a new IST day's daily only expires stale prior-day daily tickets.
  IF v_mode = 'daily' THEN
    UPDATE public.game_tickets
      SET status = 'abandoned', settled_at = v_now
      WHERE user_id = p_user_id
        AND game_id = p_game_id
        AND mode = 'daily'
        AND daily_date < v_daily_date
        AND status = 'active';
  ELSE
    UPDATE public.game_tickets
      SET status = 'abandoned', settled_at = v_now
      WHERE user_id = p_user_id
        AND game_id = p_game_id
        AND status = 'active'
        AND mode <> 'daily';
  END IF;

  v_was_full := v_coins >= v_max_coins;
  v_next_coins := v_coins - v_entry_cost;
  v_next_last_refill := CASE
    WHEN v_is_guest THEN v_profile.last_refill_at
    WHEN v_was_full OR v_next_coins >= v_max_coins THEN v_now
    ELSE v_last_refill
  END;

  v_insert_vd := CASE
    WHEN v_mode = 'daily' THEN
      COALESCE(p_verification_data, '{}'::jsonb) || jsonb_build_object('dateKey', v_daily_key)
    ELSE
      p_verification_data
  END;

  BEGIN
    INSERT INTO public.game_tickets (user_id, game_id, mode, entry_cost, status, verification_data, daily_date)
    VALUES (p_user_id, p_game_id, v_mode, v_entry_cost, 'active', v_insert_vd, v_daily_date)
    RETURNING id INTO v_ticket_id;
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'daily_already_completed',
      'date_key', v_daily_key,
      'server_now', v_now
    );
  END;

  UPDATE public.profiles
    SET coins = v_next_coins,
        last_refill_at = v_next_last_refill
    WHERE id = p_user_id
    RETURNING * INTO v_profile;

  RETURN jsonb_build_object(
    'ok', true,
    'resumed', false,
    'ticket_id', v_ticket_id,
    'mode', v_mode,
    'date_key', v_daily_key,
    'is_guest', v_is_guest,
    'entry_cost', v_entry_cost,
    'coins', v_profile.coins,
    'streak', CASE WHEN v_is_guest THEN 0 ELSE v_profile.streak END,
    'best_streak', CASE WHEN v_is_guest THEN 0 ELSE v_profile.best_streak END,
    'last_refill_at', v_profile.last_refill_at,
    'server_now', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public.solo_start_game_session(uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.solo_start_game_session(uuid, text, text, jsonb) TO service_role;

-- 3. Align daily cleanup pg_cron jobs to IST morning windows (pg_cron runs in UTC)
--    cleanup-room-messages: 04:00 IST = 22:30 UTC
--    cleanup-expired-guests: 04:30 IST = 23:00 UTC
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.unschedule(jobid)
      FROM cron.job
      WHERE jobname IN ('cleanup-room-messages', 'cleanup-expired-guests');

    PERFORM cron.schedule(
      'cleanup-room-messages',
      '30 22 * * *',
      'SELECT public._cleanup_room_messages();'
    );
    PERFORM cron.schedule(
      'cleanup-expired-guests',
      '0 23 * * *',
      'SELECT public._cleanup_expired_guests();'
    );
  END IF;
END;
$$;
