-- Phase 1: Daily challenge once-per-UTC-day constraint, resume support,
-- non-abandoning mode switches, and atomic row-locked Wordle/Sudoku RPCs.

-- 1. Add daily_date column and backfill existing daily rows safely
ALTER TABLE public.game_tickets
  ADD COLUMN IF NOT EXISTS daily_date date;

DO $$
DECLARE
  r record;
  v_dk text;
  v_parsed date;
BEGIN
  FOR r IN
    SELECT id, verification_data, created_at
    FROM public.game_tickets
    WHERE mode = 'daily' AND daily_date IS NULL
  LOOP
    v_dk := btrim(COALESCE(r.verification_data->>'dateKey', ''));
    BEGIN
      IF v_dk ~ '^\d{4}-\d{2}-\d{2}$' THEN
        v_parsed := v_dk::date;
      ELSE
        v_parsed := (r.created_at AT TIME ZONE 'UTC')::date;
      END IF;
    EXCEPTION WHEN others THEN
      v_parsed := (r.created_at AT TIME ZONE 'UTC')::date;
    END;

    UPDATE public.game_tickets
      SET daily_date = v_parsed
      WHERE id = r.id;
  END LOOP;
END;
$$;

-- Deduplicate pre-existing daily rows so unique index creation succeeds
WITH ranked AS (
  SELECT
    id,
    row_number() OVER (
      PARTITION BY user_id, game_id, daily_date
      ORDER BY
        CASE status
          WHEN 'won' THEN 1
          WHEN 'lost' THEN 2
          WHEN 'active' THEN 3
          ELSE 4
        END,
        COALESCE(settled_at, created_at) DESC,
        id DESC
    ) AS rn
  FROM public.game_tickets
  WHERE mode = 'daily'
    AND status IN ('active', 'won', 'lost')
    AND daily_date IS NOT NULL
)
UPDATE public.game_tickets gt
  SET status = 'abandoned',
      settled_at = COALESCE(gt.settled_at, now())
  FROM ranked r
  WHERE gt.id = r.id
    AND r.rn > 1;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'game_tickets_daily_date_required_chk'
      AND conrelid = 'public.game_tickets'::regclass
  ) THEN
    ALTER TABLE public.game_tickets
      ADD CONSTRAINT game_tickets_daily_date_required_chk
      CHECK (mode <> 'daily' OR daily_date IS NOT NULL) NOT VALID;
  END IF;
END;
$$;

ALTER TABLE public.game_tickets
  VALIDATE CONSTRAINT game_tickets_daily_date_required_chk;

CREATE UNIQUE INDEX IF NOT EXISTS game_tickets_unique_daily_idx
  ON public.game_tickets (user_id, game_id, daily_date)
  WHERE mode = 'daily' AND status IN ('active', 'won', 'lost');

-- 2. Update solo_start_game_session (preserve exact 4-arg signature)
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
    v_daily_date := (v_now AT TIME ZONE 'UTC')::date;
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

  -- Enforce once-per-UTC-day daily rule before charging coins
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
  -- Starting a new UTC day's daily only expires stale prior-day daily tickets.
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

-- 3. Atomic row-locked Wordle guess RPC
-- Note: dictionary membership is validated in solo-server before invoking this RPC.
CREATE OR REPLACE FUNCTION public.solo_wordle_guess(
  p_user_id uuid,
  p_ticket_id uuid,
  p_guess text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_guess text := lower(btrim(COALESCE(p_guess, '')));
  v_ticket public.game_tickets%ROWTYPE;
  v_vdata jsonb;
  v_target text;
  v_max_attempts integer;
  v_guesses jsonb;
  v_states text[] := ARRAY['absent', 'absent', 'absent', 'absent', 'absent'];
  v_counts jsonb := '{}'::jsonb;
  v_ch text;
  v_cnt integer;
  v_next_guesses jsonb;
  v_won boolean;
  v_lost boolean;
  v_finished boolean;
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

  IF v_guess !~ '^[a-z]{5}$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_word');
  END IF;

  SELECT * INTO v_ticket
    FROM public.game_tickets
    WHERE id = p_ticket_id AND user_id = p_user_id
    FOR UPDATE;

  IF NOT FOUND OR v_ticket.status <> 'active' OR v_ticket.game_id <> 'wordle' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_or_used_ticket');
  END IF;

  v_vdata := COALESCE(v_ticket.verification_data, '{}'::jsonb);
  v_target := lower(btrim(COALESCE(v_vdata->>'target', '')));
  v_max_attempts := GREATEST(1, COALESCE((v_vdata->>'maxAttempts')::integer, 6));
  v_guesses := CASE
    WHEN jsonb_typeof(v_vdata->'guesses') = 'array' THEN v_vdata->'guesses'
    ELSE '[]'::jsonb
  END;

  IF v_target !~ '^[a-z]{5}$' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_or_used_ticket');
  END IF;

  IF COALESCE((v_vdata->>'finished')::boolean, false)
     OR jsonb_array_length(v_guesses) >= v_max_attempts THEN
    RETURN jsonb_build_object(
      'ok', false,
      'error', 'game_over',
      'lost', NOT COALESCE((v_vdata->>'won')::boolean, false)
    );
  END IF;

  -- Pass 1: exact matches & remaining target letter counts
  FOR i IN 1..5 LOOP
    IF substr(v_guess, i, 1) = substr(v_target, i, 1) THEN
      v_states[i] := 'correct';
    ELSE
      v_ch := substr(v_target, i, 1);
      v_cnt := COALESCE((v_counts->>v_ch)::integer, 0);
      v_counts := jsonb_set(v_counts, ARRAY[v_ch], to_jsonb(v_cnt + 1), true);
    END IF;
  END LOOP;

  -- Pass 2: present (yellow) matches bounded by remaining counts
  FOR i IN 1..5 LOOP
    IF v_states[i] = 'correct' THEN
      CONTINUE;
    END IF;
    v_ch := substr(v_guess, i, 1);
    v_cnt := COALESCE((v_counts->>v_ch)::integer, 0);
    IF v_cnt > 0 THEN
      v_states[i] := 'present';
      v_counts := jsonb_set(v_counts, ARRAY[v_ch], to_jsonb(v_cnt - 1), true);
    END IF;
  END LOOP;

  v_won := (v_states = ARRAY['correct', 'correct', 'correct', 'correct', 'correct']);
  v_next_guesses := v_guesses || jsonb_build_array(
    jsonb_build_object('guess', v_guess, 'states', to_jsonb(v_states))
  );
  v_lost := (NOT v_won) AND jsonb_array_length(v_next_guesses) >= v_max_attempts;
  v_finished := v_won OR v_lost;

  UPDATE public.game_tickets
    SET verification_data = v_vdata || jsonb_build_object(
      'guesses', v_next_guesses,
      'won', v_won,
      'finished', v_finished
    )
    WHERE id = v_ticket.id;

  RETURN jsonb_build_object(
    'ok', true,
    'guess', v_guess,
    'states', to_jsonb(v_states),
    'guessesCount', jsonb_array_length(v_next_guesses),
    'won', v_won,
    'lost', v_lost
  ) || CASE
    WHEN v_lost THEN jsonb_build_object('answer', v_target)
    ELSE '{}'::jsonb
  END;
END;
$$;

-- 4. Atomic row-locked Sudoku hint RPC
CREATE OR REPLACE FUNCTION public.solo_sudoku_hint(
  p_user_id uuid,
  p_ticket_id uuid,
  p_r integer,
  p_c integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ticket public.game_tickets%ROWTYPE;
  v_vdata jsonb;
  v_puzzle jsonb;
  v_solution jsonb;
  v_mistakes integer;
  v_max_mistakes integer;
  v_hints_used integer;
  v_max_hints integer;
  v_next_hints integer;
  v_val integer;
  v_filled jsonb;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unauthorized');
  END IF;

  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  IF p_ticket_id IS NULL OR p_r IS NULL OR p_c IS NULL
     OR p_r < 0 OR p_r > 8 OR p_c < 0 OR p_c > 8 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_cell');
  END IF;

  SELECT * INTO v_ticket
    FROM public.game_tickets
    WHERE id = p_ticket_id AND user_id = p_user_id
    FOR UPDATE;

  IF NOT FOUND OR v_ticket.status <> 'active' OR v_ticket.game_id <> 'sudoku' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_or_used_ticket');
  END IF;

  v_vdata := COALESCE(v_ticket.verification_data, '{}'::jsonb);
  v_puzzle := v_vdata->'puzzle';
  v_solution := v_vdata->'solution';
  v_mistakes := COALESCE((v_vdata->>'mistakes')::integer, 0);
  v_max_mistakes := GREATEST(1, COALESCE((v_vdata->>'maxMistakes')::integer, 3));
  v_hints_used := COALESCE((v_vdata->>'hintsUsed')::integer, 0);
  v_max_hints := GREATEST(0, COALESCE((v_vdata->>'maxHints')::integer, 3));

  IF jsonb_typeof(v_puzzle) IS DISTINCT FROM 'array'
     OR jsonb_typeof(v_solution) IS DISTINCT FROM 'array'
     OR jsonb_typeof(v_puzzle->p_r) IS DISTINCT FROM 'array'
     OR jsonb_typeof(v_solution->p_r) IS DISTINCT FROM 'array'
     OR jsonb_typeof(v_puzzle->p_r->p_c) IS DISTINCT FROM 'number'
     OR jsonb_typeof(v_solution->p_r->p_c) IS DISTINCT FROM 'number'
     OR (v_puzzle->p_r->>p_c)::integer <> 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_cell');
  END IF;

  IF v_mistakes >= v_max_mistakes THEN
    RETURN jsonb_build_object('ok', false, 'error', 'game_over', 'mistakes', v_mistakes, 'lost', true);
  END IF;

  IF v_hints_used >= v_max_hints THEN
    RETURN jsonb_build_object('ok', false, 'error', 'no_hints_left', 'hintsLeft', 0);
  END IF;

  v_val := (v_solution->p_r->>p_c)::integer;
  v_next_hints := v_hints_used + 1;
  v_filled := CASE
    WHEN jsonb_typeof(v_vdata->'filled') = 'object' THEN v_vdata->'filled'
    ELSE '{}'::jsonb
  END;
  v_filled := v_filled || jsonb_build_object(p_r::text || '-' || p_c::text, v_val);

  UPDATE public.game_tickets
    SET verification_data = v_vdata || jsonb_build_object(
      'hintsUsed', v_next_hints,
      'filled', v_filled
    )
    WHERE id = v_ticket.id;

  RETURN jsonb_build_object(
    'ok', true,
    'value', v_val,
    'hintsLeft', GREATEST(0, v_max_hints - v_next_hints)
  );
END;
$$;

-- 5. Atomic row-locked Sudoku check RPC
CREATE OR REPLACE FUNCTION public.solo_sudoku_check(
  p_user_id uuid,
  p_ticket_id uuid,
  p_r integer,
  p_c integer,
  p_num integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_ticket public.game_tickets%ROWTYPE;
  v_vdata jsonb;
  v_puzzle jsonb;
  v_solution jsonb;
  v_mistakes integer;
  v_max_mistakes integer;
  v_next_mistakes integer;
  v_sol integer;
  v_filled jsonb;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unauthorized');
  END IF;

  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  IF p_ticket_id IS NULL OR p_r IS NULL OR p_c IS NULL OR p_num IS NULL
     OR p_r < 0 OR p_r > 8 OR p_c < 0 OR p_c > 8 OR p_num < 1 OR p_num > 9 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_cell');
  END IF;

  SELECT * INTO v_ticket
    FROM public.game_tickets
    WHERE id = p_ticket_id AND user_id = p_user_id
    FOR UPDATE;

  IF NOT FOUND OR v_ticket.status <> 'active' OR v_ticket.game_id <> 'sudoku' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_or_used_ticket');
  END IF;

  v_vdata := COALESCE(v_ticket.verification_data, '{}'::jsonb);
  v_puzzle := v_vdata->'puzzle';
  v_solution := v_vdata->'solution';
  v_mistakes := COALESCE((v_vdata->>'mistakes')::integer, 0);
  v_max_mistakes := GREATEST(1, COALESCE((v_vdata->>'maxMistakes')::integer, 3));

  IF jsonb_typeof(v_puzzle) IS DISTINCT FROM 'array'
     OR jsonb_typeof(v_solution) IS DISTINCT FROM 'array'
     OR jsonb_typeof(v_puzzle->p_r) IS DISTINCT FROM 'array'
     OR jsonb_typeof(v_solution->p_r) IS DISTINCT FROM 'array'
     OR jsonb_typeof(v_puzzle->p_r->p_c) IS DISTINCT FROM 'number'
     OR jsonb_typeof(v_solution->p_r->p_c) IS DISTINCT FROM 'number'
     OR (v_puzzle->p_r->>p_c)::integer <> 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_cell');
  END IF;

  IF v_mistakes >= v_max_mistakes THEN
    RETURN jsonb_build_object('ok', false, 'error', 'game_over', 'mistakes', v_mistakes, 'lost', true);
  END IF;

  v_sol := (v_solution->p_r->>p_c)::integer;
  IF p_num = v_sol THEN
    v_filled := CASE
      WHEN jsonb_typeof(v_vdata->'filled') = 'object' THEN v_vdata->'filled'
      ELSE '{}'::jsonb
    END;
    v_filled := v_filled || jsonb_build_object(p_r::text || '-' || p_c::text, p_num);

    UPDATE public.game_tickets
      SET verification_data = v_vdata || jsonb_build_object('filled', v_filled)
      WHERE id = v_ticket.id;

    RETURN jsonb_build_object(
      'ok', true,
      'correct', true,
      'mistakes', v_mistakes,
      'lost', false
    );
  END IF;

  v_next_mistakes := v_mistakes + 1;

  UPDATE public.game_tickets
    SET verification_data = v_vdata || jsonb_build_object('mistakes', v_next_mistakes)
    WHERE id = v_ticket.id;

  RETURN jsonb_build_object(
    'ok', true,
    'correct', false,
    'mistakes', v_next_mistakes,
    'lost', (v_next_mistakes >= v_max_mistakes)
  );
END;
$$;

-- 6. Strict service_role-only EXECUTE permissions
REVOKE ALL ON FUNCTION public.solo_start_game_session(uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.solo_start_game_session(uuid, text, text, jsonb) TO service_role;

REVOKE ALL ON FUNCTION public.solo_wordle_guess(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.solo_wordle_guess(uuid, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.solo_sudoku_hint(uuid, uuid, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.solo_sudoku_hint(uuid, uuid, integer, integer) TO service_role;

REVOKE ALL ON FUNCTION public.solo_sudoku_check(uuid, uuid, integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.solo_sudoku_check(uuid, uuid, integer, integer, integer) TO service_role;
