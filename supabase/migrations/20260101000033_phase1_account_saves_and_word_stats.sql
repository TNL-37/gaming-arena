-- Phase 1.4: Account-synced mid-game saves across all 10 games & account-synced Wordle/Path-to-Doom stats.
-- Keeps client_state strictly separate from server-only verification_data.

ALTER TABLE public.game_tickets
  ADD COLUMN IF NOT EXISTS client_state jsonb,
  ADD COLUMN IF NOT EXISTS client_state_updated_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_game_tickets_user_game_active
  ON public.game_tickets (user_id, game_id, created_at DESC)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS idx_game_tickets_user_game_settled
  ON public.game_tickets (user_id, game_id, settled_at ASC)
  WHERE status IN ('won', 'lost');

-- 1. Save client-side mid-game snapshot on an active ticket (never mutates verification_data)
CREATE OR REPLACE FUNCTION public.solo_save_client_state(
  p_user_id uuid,
  p_ticket_id uuid,
  p_client_state jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_ticket public.game_tickets%ROWTYPE;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unauthorized');
  END IF;
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;
  IF p_ticket_id IS NULL OR p_client_state IS NULL OR jsonb_typeof(p_client_state) <> 'object' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_input');
  END IF;
  IF octet_length(p_client_state::text) > 65536 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'state_too_large');
  END IF;

  SELECT * INTO v_ticket
    FROM public.game_tickets
    WHERE id = p_ticket_id AND user_id = p_user_id
    FOR UPDATE;

  IF NOT FOUND OR v_ticket.status <> 'active' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_or_used_ticket');
  END IF;

  UPDATE public.game_tickets
    SET client_state = p_client_state,
        client_state_updated_at = v_now
    WHERE id = v_ticket.id;

  RETURN jsonb_build_object(
    'ok', true,
    'updated_at', v_now,
    'server_now', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public.solo_save_client_state(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.solo_save_client_state(uuid, uuid, jsonb) TO service_role;

-- 2. Abandon a non-daily active ticket when user chooses "Start New Game" (daily cannot be abandoned)
CREATE OR REPLACE FUNCTION public.solo_abandon_ticket(
  p_user_id uuid,
  p_ticket_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_ticket public.game_tickets%ROWTYPE;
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

  SELECT * INTO v_ticket
    FROM public.game_tickets
    WHERE id = p_ticket_id AND user_id = p_user_id
    FOR UPDATE;

  IF NOT FOUND OR v_ticket.status <> 'active' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_or_used_ticket');
  END IF;
  IF v_ticket.mode = 'daily' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'cannot_abandon_daily');
  END IF;

  UPDATE public.game_tickets
    SET status = 'abandoned',
        settled_at = v_now
    WHERE id = v_ticket.id;

  RETURN jsonb_build_object(
    'ok', true,
    'ticket_id', v_ticket.id,
    'server_now', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public.solo_abandon_ticket(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.solo_abandon_ticket(uuid, uuid) TO service_role;

-- 3. Unified active-session lookup for any of the 10 games (separates today's IST daily vs non-daily)
CREATE OR REPLACE FUNCTION public.solo_get_active_sessions(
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
  v_game text := lower(btrim(COALESCE(p_game_id, '')));
  v_daily_row public.game_tickets%ROWTYPE;
  v_non_daily_row public.game_tickets%ROWTYPE;
  v_vd jsonb;
  v_daily_payload jsonb := NULL;
  v_non_daily_payload jsonb := NULL;
  v_resume_state jsonb;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unauthorized');
  END IF;
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;
  IF v_game NOT IN (
    'snake', '2048', 'minesweeper', 'sudoku', 'solitaire',
    'wordle', 'path-to-doom', 'dots-and-boxes', 'chess', 'ludo'
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_game');
  END IF;

  -- Today's IST daily ticket (only for daily-enabled games)
  IF v_game IN ('wordle', 'sudoku', 'path-to-doom') THEN
    SELECT * INTO v_daily_row
      FROM public.game_tickets
      WHERE user_id = p_user_id
        AND game_id = v_game
        AND mode = 'daily'
        AND daily_date = v_daily_date
        AND status IN ('active', 'won', 'lost')
      ORDER BY created_at DESC
      LIMIT 1;

    IF FOUND THEN
      IF v_daily_row.status IN ('won', 'lost') THEN
        v_daily_payload := jsonb_build_object(
          'found', true,
          'completed', true,
          'status', v_daily_row.status,
          'date_key', v_daily_key
        );
      ELSE
        v_vd := COALESCE(v_daily_row.verification_data, '{}'::jsonb);
        v_resume_state := CASE v_game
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
        END;

        v_daily_payload := jsonb_build_object(
          'found', true,
          'completed', false,
          'ticket_id', v_daily_row.id,
          'mode', v_daily_row.mode,
          'date_key', v_daily_key,
          'updated_at', COALESCE(v_daily_row.client_state_updated_at, v_daily_row.created_at),
          'resume_state', v_resume_state,
          'client_state', v_daily_row.client_state
        );
      END IF;
    END IF;
  END IF;

  -- Latest active non-daily ticket (solo, vs-bot, or offline local_pvp)
  SELECT * INTO v_non_daily_row
    FROM public.game_tickets
    WHERE user_id = p_user_id
      AND game_id = v_game
      AND mode <> 'daily'
      AND status = 'active'
    ORDER BY created_at DESC
    LIMIT 1;

  IF FOUND THEN
    v_vd := COALESCE(v_non_daily_row.verification_data, '{}'::jsonb);
    v_resume_state := CASE
      WHEN v_game = 'wordle' THEN
        jsonb_build_object(
          'wordLength', 5,
          'maxAttempts', COALESCE((v_vd->>'maxAttempts')::integer, 6),
          'guesses', COALESCE(v_vd->'guesses', '[]'::jsonb),
          'won', COALESCE((v_vd->>'won')::boolean, false),
          'finished', COALESCE((v_vd->>'finished')::boolean, false)
        ) || CASE
          WHEN COALESCE((v_vd->>'finished')::boolean, false)
            AND NOT COALESCE((v_vd->>'won')::boolean, false)
            AND NULLIF(btrim(COALESCE(v_vd->>'target', '')), '') IS NOT NULL
            THEN jsonb_build_object('answer', lower(btrim(v_vd->>'target')))
          ELSE '{}'::jsonb
        END
      WHEN v_game = 'sudoku' THEN
        jsonb_build_object(
          'puzzle', COALESCE(v_vd->'puzzle', '[]'::jsonb),
          'mistakes', COALESCE((v_vd->>'mistakes')::integer, 0),
          'hintsUsed', COALESCE((v_vd->>'hintsUsed')::integer, 0),
          'maxHints', COALESCE((v_vd->>'maxHints')::integer, 3),
          'maxMistakes', COALESCE((v_vd->>'maxMistakes')::integer, 3),
          'filled', COALESCE(v_vd->'filled', '{}'::jsonb)
        )
      WHEN v_game = 'path-to-doom' THEN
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
          END
        )
      WHEN v_game = 'chess' AND v_non_daily_row.mode <> 'local_pvp' THEN
        jsonb_build_object(
          'playerColor', v_vd->>'playerColor',
          'difficulty', v_vd->>'difficulty',
          'fen', v_vd->>'fen',
          'history', COALESCE(v_vd->'history', '[]'::jsonb),
          'ply', COALESCE((v_vd->>'ply')::integer, 0),
          'lastMove', v_vd->'lastMove',
          'result', v_vd->'result'
        )
      WHEN v_game = 'chess' THEN
        '{}'::jsonb
      ELSE
        -- Client-seeded games (snake, 2048, minesweeper, solitaire, dots-and-boxes, ludo)
        jsonb_strip_nulls(jsonb_build_object(
          'seed', v_vd->>'seed',
          'safeR', v_vd->'safeR',
          'safeC', v_vd->'safeC',
          'gridSize', v_vd->'gridSize',
          'playerCount', v_vd->'playerCount',
          'botMask', v_vd->'botMask'
        ))
    END;

    v_non_daily_payload := jsonb_build_object(
      'found', true,
      'ticket_id', v_non_daily_row.id,
      'mode', v_non_daily_row.mode,
      'created_at', v_non_daily_row.created_at,
      'updated_at', COALESCE(v_non_daily_row.client_state_updated_at, v_non_daily_row.created_at),
      'resume_state', v_resume_state,
      'client_state', v_non_daily_row.client_state
    );
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'date_key', v_daily_key,
    'server_now', v_now,
    'daily', v_daily_payload,
    'non_daily', v_non_daily_payload
  );
END;
$$;

REVOKE ALL ON FUNCTION public.solo_get_active_sessions(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.solo_get_active_sessions(uuid, text) TO service_role;

-- 4. Account-synced Wordle & Path-to-Doom stats + IST daily streaks derived straight from game_tickets
CREATE OR REPLACE FUNCTION public.solo_get_word_stats(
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
  v_today date := (v_now AT TIME ZONE 'Asia/Kolkata')::date;
  v_game text := lower(btrim(COALESCE(p_game_id, '')));
  v_row record;
  v_d date;
  v_played integer := 0;
  v_won integer := 0;
  v_streak integer := 0;
  v_best_streak integer := 0;
  v_best_attempt integer := NULL;
  v_dist jsonb := '{}'::jsonb;
  v_daily_streak integer := 0;
  v_daily_last date := NULL;
  v_prev_date date := NULL;
BEGIN
  IF p_user_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unauthorized');
  END IF;
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;
  IF v_game NOT IN ('wordle', 'path-to-doom') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_game');
  END IF;

  FOR v_row IN
    SELECT
      status,
      COALESCE(
        NULLIF(score, 0),
        CASE
          WHEN v_game = 'wordle' AND jsonb_typeof(verification_data->'guesses') = 'array'
            THEN NULLIF(jsonb_array_length(verification_data->'guesses'), 0)
          WHEN v_game = 'path-to-doom' AND jsonb_typeof(verification_data->'ladder') = 'array'
            AND jsonb_array_length(verification_data->'ladder') > 1
            THEN jsonb_array_length(verification_data->'ladder') - 1
          ELSE NULL
        END
      ) AS attempts
    FROM public.game_tickets
    WHERE user_id = p_user_id
      AND game_id = v_game
      AND status IN ('won', 'lost')
    ORDER BY COALESCE(settled_at, created_at) ASC, id ASC
  LOOP
    v_played := v_played + 1;
    IF v_row.status = 'won' THEN
      v_won := v_won + 1;
      v_streak := v_streak + 1;
      IF v_streak > v_best_streak THEN
        v_best_streak := v_streak;
      END IF;
      IF v_row.attempts IS NOT NULL AND v_row.attempts >= 1 AND v_row.attempts <= 20 THEN
        IF v_best_attempt IS NULL OR v_row.attempts < v_best_attempt THEN
          v_best_attempt := v_row.attempts;
        END IF;
        v_dist := jsonb_set(
          v_dist,
          ARRAY[v_row.attempts::text],
          to_jsonb(COALESCE((v_dist->>v_row.attempts::text)::integer, 0) + 1)
        );
      END IF;
    ELSE
      v_streak := 0;
    END IF;
  END LOOP;

  FOR v_d IN
    SELECT DISTINCT daily_date
    FROM public.game_tickets
    WHERE user_id = p_user_id
      AND game_id = v_game
      AND mode = 'daily'
      AND status = 'won'
      AND daily_date IS NOT NULL
    ORDER BY daily_date DESC
  LOOP
    IF v_daily_last IS NULL THEN
      v_daily_last := v_d;
      v_daily_streak := 1;
      v_prev_date := v_d;
    ELSIF v_prev_date - v_d = 1 THEN
      v_daily_streak := v_daily_streak + 1;
      v_prev_date := v_d;
    ELSE
      EXIT;
    END IF;
  END LOOP;

  IF v_daily_last IS NOT NULL AND v_daily_last < v_today - 1 THEN
    v_daily_streak := 0;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'game_id', v_game,
    'stats', jsonb_build_object(
      'played', v_played,
      'won', v_won,
      'streak', v_streak,
      'bestStreak', v_best_streak,
      'bestAttempt', v_best_attempt,
      'distribution', v_dist
    ),
    'daily_meta', jsonb_build_object(
      'streak', v_daily_streak,
      'lastCompleted', CASE WHEN v_daily_last IS NOT NULL THEN to_char(v_daily_last, 'YYYY-MM-DD') ELSE NULL END
    ),
    'server_now', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public.solo_get_word_stats(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.solo_get_word_stats(uuid, text) TO service_role;
