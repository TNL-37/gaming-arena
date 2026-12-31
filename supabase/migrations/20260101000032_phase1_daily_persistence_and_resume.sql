-- Phase 1.3: Server-side Path to Doom ladder persistence & read-only active daily lookup
-- Ensures mid-game daily progress survives reloads, cleared storage, and device switches.

CREATE OR REPLACE FUNCTION public.solo_path_to_doom_step(
  p_user_id uuid,
  p_ticket_id uuid,
  p_ladder jsonb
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
  v_start_word text;
  v_max_attempts integer;
  v_len integer;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unauthorized');
  END IF;
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;
  IF p_ticket_id IS NULL OR p_ladder IS NULL OR jsonb_typeof(p_ladder) <> 'array' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_move');
  END IF;

  SELECT * INTO v_ticket
    FROM public.game_tickets
    WHERE id = p_ticket_id AND user_id = p_user_id
    FOR UPDATE;

  IF NOT FOUND OR v_ticket.status <> 'active' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_or_used_ticket');
  END IF;
  IF v_ticket.game_id <> 'path-to-doom' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_game');
  END IF;

  v_vd := COALESCE(v_ticket.verification_data, '{}'::jsonb);
  v_start_word := lower(btrim(COALESCE(v_vd->>'startWord', '')));
  v_max_attempts := GREATEST(1, COALESCE((v_vd->>'maxAttempts')::integer, 8));
  v_len := jsonb_array_length(p_ladder);

  IF v_len < 1 OR v_len > v_max_attempts + 1 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_move');
  END IF;
  IF v_start_word <> '' AND lower(btrim(COALESCE(p_ladder->>0, ''))) <> v_start_word THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_move');
  END IF;

  UPDATE public.game_tickets
    SET verification_data = v_vd || jsonb_build_object('ladder', p_ladder, 'updatedAt', v_now)
    WHERE id = v_ticket.id;

  RETURN jsonb_build_object(
    'ok', true,
    'ladder', p_ladder,
    'server_now', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public.solo_path_to_doom_step(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.solo_path_to_doom_step(uuid, uuid, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.solo_get_active_daily(
  p_user_id uuid,
  p_game_id text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_daily_date date := (v_now AT TIME ZONE 'Asia/Kolkata')::date;
  v_daily_key text := to_char(v_daily_date, 'YYYY-MM-DD');
  v_existing public.game_tickets%ROWTYPE;
  v_vd jsonb;
  v_resume_state jsonb;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unauthorized');
  END IF;
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;
  IF p_game_id NOT IN ('wordle', 'sudoku', 'path-to-doom') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_game');
  END IF;

  SELECT * INTO v_existing
    FROM public.game_tickets
    WHERE user_id = p_user_id
      AND game_id = p_game_id
      AND mode = 'daily'
      AND daily_date = v_daily_date
      AND status IN ('active', 'won', 'lost')
    LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'ok', true,
      'found', false,
      'date_key', v_daily_key,
      'server_now', v_now
    );
  END IF;

  IF v_existing.status IN ('won', 'lost') THEN
    RETURN jsonb_build_object(
      'ok', true,
      'found', true,
      'completed', true,
      'status', v_existing.status,
      'date_key', v_daily_key,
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
        'ladder', CASE
          WHEN jsonb_typeof(v_vd->'ladder') = 'array' AND jsonb_array_length(v_vd->'ladder') > 0
            THEN v_vd->'ladder'
          WHEN NULLIF(btrim(COALESCE(v_vd->>'startWord', '')), '') IS NOT NULL
            THEN jsonb_build_array(lower(btrim(v_vd->>'startWord')))
          ELSE '[]'::jsonb
        END,
        'dateKey', v_daily_key
      )
    ELSE
      jsonb_build_object('dateKey', v_daily_key)
  END;

  RETURN jsonb_build_object(
    'ok', true,
    'found', true,
    'completed', false,
    'resumed', true,
    'ticket_id', v_existing.id,
    'mode', v_existing.mode,
    'date_key', v_daily_key,
    'server_now', v_now,
    'resume_state', v_resume_state
  );
END;
$$;

REVOKE ALL ON FUNCTION public.solo_get_active_daily(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.solo_get_active_daily(uuid, text) TO service_role;

-- Also include ladder in solo_start_game_session resume_state for path-to-doom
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
            'ladder', CASE
              WHEN jsonb_typeof(v_vd->'ladder') = 'array' AND jsonb_array_length(v_vd->'ladder') > 0
                THEN v_vd->'ladder'
              WHEN NULLIF(btrim(COALESCE(v_vd->>'startWord', '')), '') IS NOT NULL
                THEN jsonb_build_array(lower(btrim(v_vd->>'startWord')))
              ELSE '[]'::jsonb
            END,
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
