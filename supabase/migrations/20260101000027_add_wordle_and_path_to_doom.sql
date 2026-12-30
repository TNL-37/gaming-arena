-- ============================================================================
-- Add Wordle and Path to Doom (Simple + Daily modes, 10 total games)
-- ============================================================================

BEGIN;

-- 1. Entry costs (100 coins each, matching Sudoku / Minesweeper / Solitaire)
CREATE OR REPLACE FUNCTION public.get_game_entry_cost(p_game_id text)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE p_game_id
    WHEN 'snake' THEN 50
    WHEN '2048' THEN 50
    WHEN 'minesweeper' THEN 100
    WHEN 'sudoku' THEN 100
    WHEN 'solitaire' THEN 100
    WHEN 'wordle' THEN 100
    WHEN 'path-to-doom' THEN 100
    WHEN 'dots-and-boxes' THEN 150
    WHEN 'chess' THEN 200
    WHEN 'ludo' THEN 200
    ELSE NULL
  END;
$$;

-- 2. Trophy rewards (+10 Simple / +16 Daily for Wordle and Path to Doom)
CREATE OR REPLACE FUNCTION public.get_game_trophies(
  p_game_id text,
  p_mode text DEFAULT 'default',
  p_score integer DEFAULT NULL
)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE p_game_id
    WHEN 'snake' THEN
      CASE
        WHEN COALESCE(p_score, 0) >= 500 THEN 10
        WHEN COALESCE(p_score, 0) >= 250 THEN 5
        WHEN COALESCE(p_score, 0) >= 100 THEN 2
        ELSE 0
      END
    WHEN '2048' THEN
      CASE
        WHEN COALESCE(p_score, 0) >= 35000 THEN 12
        ELSE 8
      END
    WHEN 'minesweeper' THEN
      CASE lower(COALESCE(p_mode, 'easy'))
        WHEN 'hard' THEN 20
        WHEN 'medium' THEN 12
        ELSE 6
      END
    WHEN 'sudoku' THEN
      CASE lower(COALESCE(p_mode, 'easy'))
        WHEN 'hard' THEN 22
        WHEN 'daily' THEN 18
        WHEN 'medium' THEN 14
        ELSE 8
      END
    WHEN 'solitaire' THEN 10
    WHEN 'wordle' THEN
      CASE lower(COALESCE(p_mode, 'simple'))
        WHEN 'daily' THEN 16
        ELSE 10
      END
    WHEN 'path-to-doom' THEN
      CASE lower(COALESCE(p_mode, 'simple'))
        WHEN 'daily' THEN 16
        ELSE 10
      END
    WHEN 'dots-and-boxes' THEN
      CASE lower(COALESCE(p_mode, 'bot_2p'))
        WHEN 'local_pvp' THEN 0
        WHEN 'online_pvp' THEN 28
        WHEN 'bot_4p' THEN 18
        WHEN 'bot_3p' THEN 14
        ELSE 10
      END
    WHEN 'chess' THEN
      CASE lower(COALESCE(p_mode, 'bot_easy'))
        WHEN 'local_pvp' THEN 0
        WHEN 'online_pvp' THEN 45
        WHEN 'bot_hard' THEN 25
        WHEN 'hard' THEN 25
        WHEN 'bot_medium' THEN 18
        WHEN 'medium' THEN 18
        ELSE 10
      END
    WHEN 'ludo' THEN
      CASE lower(COALESCE(p_mode, 'bot_2p'))
        WHEN 'local_pvp' THEN 0
        WHEN 'online_4p' THEN 45
        WHEN 'online_3p' THEN 40
        WHEN 'online_2p' THEN 35
        WHEN 'bot_4p' THEN 22
        WHEN 'bot_3p' THEN 16
        ELSE 12
      END
    ELSE 2
  END;
$$;

-- 3. Loss trophy penalties (-3 Simple / -4 Daily for Wordle and Path to Doom)
CREATE OR REPLACE FUNCTION public.get_game_trophy_penalty(
  p_game_id text,
  p_mode text DEFAULT 'default'
)
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
  SELECT CASE
    WHEN lower(COALESCE(p_mode, 'default')) = 'local_pvp' THEN 0
    ELSE CASE p_game_id
      WHEN 'snake' THEN 2
      WHEN '2048' THEN 3
      WHEN 'minesweeper' THEN
        CASE lower(COALESCE(p_mode, 'easy'))
          WHEN 'hard' THEN 5
          WHEN 'medium' THEN 3
          ELSE 2
        END
      WHEN 'sudoku' THEN
        CASE lower(COALESCE(p_mode, 'easy'))
          WHEN 'hard' THEN 5
          WHEN 'daily' THEN 4
          WHEN 'medium' THEN 3
          ELSE 2
        END
      WHEN 'solitaire' THEN 3
      WHEN 'wordle' THEN
        CASE lower(COALESCE(p_mode, 'simple'))
          WHEN 'daily' THEN 4
          ELSE 3
        END
      WHEN 'path-to-doom' THEN
        CASE lower(COALESCE(p_mode, 'simple'))
          WHEN 'daily' THEN 4
          ELSE 3
        END
      WHEN 'dots-and-boxes' THEN
        CASE lower(COALESCE(p_mode, 'bot_2p'))
          WHEN 'online_pvp' THEN 10
          ELSE 3
        END
      WHEN 'chess' THEN
        CASE lower(COALESCE(p_mode, 'bot_easy'))
          WHEN 'online_pvp' THEN 15
          ELSE 5
        END
      WHEN 'ludo' THEN
        CASE lower(COALESCE(p_mode, 'bot_2p'))
          WHEN 'online_4p' THEN 10
          WHEN 'online_3p' THEN 10
          WHEN 'online_2p' THEN 10
          ELSE 4
        END
      ELSE 2
    END
  END;
$$;

-- 4. solo_start_game_session: allow wordle & path-to-doom modes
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

  UPDATE public.game_tickets
    SET status = 'abandoned', settled_at = v_now
    WHERE user_id = p_user_id AND game_id = p_game_id AND status = 'active';

  v_was_full := v_coins >= v_max_coins;
  v_next_coins := v_coins - v_entry_cost;
  v_next_last_refill := CASE
    WHEN v_is_guest THEN v_profile.last_refill_at
    WHEN v_was_full OR v_next_coins >= v_max_coins THEN v_now
    ELSE v_last_refill
  END;

  UPDATE public.profiles
    SET coins = v_next_coins,
        last_refill_at = v_next_last_refill
    WHERE id = p_user_id
    RETURNING * INTO v_profile;

  INSERT INTO public.game_tickets (user_id, game_id, mode, entry_cost, status, verification_data)
  VALUES (p_user_id, p_game_id, v_mode, v_entry_cost, 'active', p_verification_data)
  RETURNING id INTO v_ticket_id;

  RETURN jsonb_build_object(
    'ok', true,
    'ticket_id', v_ticket_id,
    'mode', v_mode,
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

-- 5. solo_finish_game_session: add 15s minimum duration & score cap for wordle & path-to-doom
CREATE OR REPLACE FUNCTION public.solo_finish_game_session(
  p_user_id uuid,
  p_ticket_id uuid,
  p_won boolean,
  p_score integer DEFAULT NULL,
  p_verified boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_max_coins constant integer := 1000;
  v_hard_max constant integer := 50000;
  v_daily_win_cap constant integer := 30;
  v_min_duration interval;
  v_ticket public.game_tickets%ROWTYPE;
  v_profile public.profiles%ROWTYPE;
  v_is_guest boolean := false;
  v_coins integer;
  v_last_refill timestamptz;
  v_recent_wins integer;
  v_daily_wins integer;
  v_next_streak integer;
  v_multiplier numeric;
  v_payout integer := 0;
  v_trophies integer := 0;
  v_penalty integer := 0;
  v_trophy_delta integer := 0;
  v_total_trophies integer := NULL;
  v_safe_score integer := NULL;
  v_next_coins integer;
  v_next_last_refill timestamptz;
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

  IF p_won AND NOT COALESCE(p_verified, false) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'unverified_win');
  END IF;

  SELECT * INTO v_ticket
    FROM public.game_tickets
    WHERE id = p_ticket_id AND user_id = p_user_id
    FOR UPDATE;

  IF NOT FOUND OR v_ticket.status <> 'active' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_or_used_ticket');
  END IF;

  IF p_won AND v_ticket.mode <> 'local_pvp' THEN
    v_min_duration := CASE v_ticket.game_id
      WHEN 'snake' THEN interval '15 seconds'
      WHEN '2048' THEN interval '15 seconds'
      WHEN 'wordle' THEN interval '15 seconds'
      WHEN 'path-to-doom' THEN interval '15 seconds'
      WHEN 'minesweeper' THEN interval '25 seconds'
      WHEN 'solitaire' THEN interval '25 seconds'
      WHEN 'dots-and-boxes' THEN interval '35 seconds'
      WHEN 'sudoku' THEN interval '45 seconds'
      WHEN 'chess' THEN interval '45 seconds'
      WHEN 'ludo' THEN interval '45 seconds'
      ELSE interval '15 seconds'
    END;

    IF v_now - v_ticket.created_at < v_min_duration THEN
      RETURN jsonb_build_object('ok', false, 'error', 'too_fast');
    END IF;

    SELECT count(*) INTO v_recent_wins
      FROM public.game_tickets
      WHERE user_id = p_user_id
        AND status = 'won'
        AND mode <> 'local_pvp'
        AND settled_at > v_now - interval '1 minute';

    IF v_recent_wins >= 6 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'rate_limited');
    END IF;

    SELECT count(*) INTO v_daily_wins
      FROM public.game_tickets
      WHERE user_id = p_user_id
        AND status = 'won'
        AND mode <> 'local_pvp'
        AND settled_at > v_now - interval '24 hours';

    IF v_daily_wins >= v_daily_win_cap THEN
      RETURN jsonb_build_object('ok', false, 'error', 'daily_limit_reached');
    END IF;
  END IF;

  IF COALESCE(p_verified, false) AND p_score IS NOT NULL AND p_score >= 0 THEN
    v_safe_score := CASE v_ticket.game_id
      WHEN 'snake' THEN LEAST(p_score, 10000)
      WHEN '2048' THEN LEAST(p_score, 500000)
      WHEN 'wordle' THEN LEAST(p_score, 100)
      WHEN 'path-to-doom' THEN LEAST(p_score, 100)
      ELSE LEAST(p_score, 100000)
    END;
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;

  v_is_guest := COALESCE(v_profile.is_guest, false) OR public._is_guest_user(p_user_id);

  IF v_is_guest THEN
    v_coins := v_profile.coins;
    v_last_refill := v_profile.last_refill_at;
    IF p_won THEN
      v_multiplier := 1.0;
      v_payout := v_ticket.entry_cost;
      v_next_coins := LEAST(v_hard_max, v_coins + v_payout);
    ELSE
      v_multiplier := 0;
      v_payout := 0;
      v_next_coins := v_coins;
    END IF;

    UPDATE public.profiles
      SET coins = v_next_coins,
          streak = 0,
          best_streak = 0
      WHERE id = p_user_id
      RETURNING * INTO v_profile;

    UPDATE public.game_tickets
      SET status = CASE WHEN p_won THEN 'won' ELSE 'lost' END,
          score = v_safe_score,
          payout = v_payout,
          settled_at = v_now
      WHERE id = v_ticket.id;

    RETURN jsonb_build_object(
      'ok', true,
      'mode', v_ticket.mode,
      'is_guest', true,
      'payout', v_payout,
      'multiplier', v_multiplier,
      'trophies', 0,
      'trophy_delta', 0,
      'total_game_trophies', NULL,
      'coins', v_profile.coins,
      'streak', 0,
      'best_streak', 0,
      'last_refill_at', v_profile.last_refill_at,
      'server_now', v_now
    );
  END IF;

  SELECT r.coins, r.last_refill_at
    INTO v_coins, v_last_refill
    FROM public._apply_coin_refill(v_profile.coins, v_profile.last_refill_at, v_now) AS r;

  IF v_ticket.mode = 'local_pvp' THEN
    IF p_won THEN
      v_multiplier := 1.0;
      v_payout := v_ticket.entry_cost;
      v_next_coins := LEAST(v_hard_max, v_coins + v_payout);
    ELSE
      v_multiplier := 0;
      v_payout := 0;
      v_next_coins := v_coins;
    END IF;

    v_trophies := 0;
    v_trophy_delta := 0;
    v_total_trophies := NULL;
    v_next_last_refill := CASE WHEN v_next_coins >= v_max_coins THEN v_now ELSE v_last_refill END;

    UPDATE public.profiles
      SET coins = v_next_coins,
          last_refill_at = v_next_last_refill
      WHERE id = p_user_id
      RETURNING * INTO v_profile;

    UPDATE public.game_tickets
      SET status = CASE WHEN p_won THEN 'won' ELSE 'lost' END,
          score = v_safe_score,
          payout = v_payout,
          settled_at = v_now
      WHERE id = v_ticket.id;
  ELSIF p_won THEN
    v_next_streak := v_profile.streak + 1;
    v_multiplier := CASE
      WHEN v_next_streak <= 1 THEN 1.0
      ELSE LEAST(2.0, 1.0 + (v_next_streak - 1) * 0.25)
    END;
    v_payout := ROUND((v_ticket.entry_cost * v_multiplier)::numeric)::integer;
    v_next_coins := LEAST(v_hard_max, v_coins + v_payout);
    v_next_last_refill := CASE WHEN v_next_coins >= v_max_coins THEN v_now ELSE v_last_refill END;
    v_trophies := public.get_game_trophies(v_ticket.game_id, v_ticket.mode, v_safe_score);

    UPDATE public.profiles
      SET coins = v_next_coins,
          last_refill_at = v_next_last_refill,
          streak = v_next_streak,
          best_streak = GREATEST(best_streak, v_next_streak)
      WHERE id = p_user_id
      RETURNING * INTO v_profile;

    UPDATE public.game_tickets
      SET status = 'won',
          score = v_safe_score,
          payout = v_payout,
          settled_at = v_now
      WHERE id = v_ticket.id;

    SELECT a.applied_delta, a.new_total
      INTO v_trophy_delta, v_total_trophies
      FROM public._apply_game_trophy_change(
        p_user_id,
        v_ticket.game_id,
        v_trophies,
        (v_trophies > 0),
        v_safe_score,
        v_now
      ) AS a;
  ELSE
    v_multiplier := 0;
    v_penalty := public.get_game_trophy_penalty(v_ticket.game_id, v_ticket.mode);
    v_trophies := 0;

    UPDATE public.profiles
      SET coins = v_coins,
          last_refill_at = v_last_refill,
          streak = 0
      WHERE id = p_user_id
      RETURNING * INTO v_profile;

    UPDATE public.game_tickets
      SET status = 'lost',
          score = v_safe_score,
          payout = 0,
          settled_at = v_now
      WHERE id = v_ticket.id;

    SELECT a.applied_delta, a.new_total
      INTO v_trophy_delta, v_total_trophies
      FROM public._apply_game_trophy_change(
        p_user_id,
        v_ticket.game_id,
        -v_penalty,
        false,
        v_safe_score,
        v_now
      ) AS a;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'mode', v_ticket.mode,
    'is_guest', false,
    'payout', v_payout,
    'multiplier', v_multiplier,
    'trophies', v_trophies,
    'trophy_delta', v_trophy_delta,
    'total_game_trophies', v_total_trophies,
    'coins', v_profile.coins,
    'streak', v_profile.streak,
    'best_streak', v_profile.best_streak,
    'last_refill_at', v_profile.last_refill_at,
    'server_now', v_now
  );
END;
$$;
REVOKE ALL ON FUNCTION public.solo_finish_game_session(uuid, uuid, boolean, integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.solo_finish_game_session(uuid, uuid, boolean, integer, boolean) TO service_role;

-- 6. get_leaderboard: allow wordle & path-to-doom tabs
CREATE OR REPLACE FUNCTION public.get_leaderboard(
  p_game_id text DEFAULT 'overall'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_game_id text := lower(trim(COALESCE(NULLIF(p_game_id, ''), 'overall')));
  v_top_10 jsonb := '[]'::jsonb;
  v_total_players integer := 0;
  v_my_rank jsonb := NULL;
  v_my_username text;
  v_is_caller_banned boolean := false;
  v_is_caller_guest boolean := false;
BEGIN
  IF v_game_id NOT IN (
    'overall', 'snake', '2048', 'minesweeper', 'sudoku',
    'solitaire', 'wordle', 'path-to-doom', 'ludo', 'dots-and-boxes', 'chess'
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_game');
  END IF;

  IF v_uid IS NOT NULL THEN
    SELECT EXISTS (
      SELECT 1 FROM public.banned_users bu WHERE bu.user_id = v_uid
    ) INTO v_is_caller_banned;
    v_is_caller_guest := public._is_guest_user(v_uid);
  END IF;

  WITH aggregated AS (
    SELECT
      ls.user_id,
      p.username,
      SUM(GREATEST(0, ls.trophies))::integer AS trophies,
      SUM(GREATEST(0, ls.wins))::integer AS wins
    FROM public.leaderboard_scores ls
    JOIN public.profiles p ON p.id = ls.user_id
    WHERE (v_game_id = 'overall' OR ls.game_id = v_game_id)
      AND NOT COALESCE(p.is_guest, false)
      AND NOT EXISTS (
        SELECT 1 FROM public.banned_users bu WHERE bu.user_id = ls.user_id
      )
    GROUP BY ls.user_id, p.username
    HAVING SUM(GREATEST(0, ls.trophies)) > 0 OR SUM(GREATEST(0, ls.wins)) > 0
  ),
  ranked AS (
    SELECT
      a.user_id,
      a.username,
      a.trophies,
      a.wins,
      RANK() OVER (ORDER BY a.trophies DESC, a.wins DESC)::integer AS rank,
      ROW_NUMBER() OVER (ORDER BY a.trophies DESC, a.wins DESC, a.username ASC, a.user_id ASC)::integer AS rn
    FROM aggregated a
  )
  SELECT
    (SELECT count(*)::integer FROM ranked),
    COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'user_id', r.user_id,
            'username', r.username,
            'trophies', r.trophies,
            'wins', r.wins,
            'rank', r.rank,
            'is_me', (v_uid IS NOT NULL AND r.user_id = v_uid)
          )
          ORDER BY r.rn
        )
        FROM ranked r
        WHERE r.rn <= 10
      ),
      '[]'::jsonb
    ),
    CASE
      WHEN v_uid IS NOT NULL AND NOT v_is_caller_banned AND NOT v_is_caller_guest THEN
        (
          SELECT jsonb_build_object(
            'user_id', r.user_id,
            'username', r.username,
            'trophies', r.trophies,
            'wins', r.wins,
            'rank', r.rank,
            'in_top_10', (r.rn <= 10),
            'has_played', true
          )
          FROM ranked r
          WHERE r.user_id = v_uid
        )
      ELSE NULL
    END
  INTO v_total_players, v_top_10, v_my_rank;

  IF v_uid IS NOT NULL AND NOT v_is_caller_banned AND NOT v_is_caller_guest AND v_my_rank IS NULL THEN
    SELECT p.username INTO v_my_username
      FROM public.profiles p
      WHERE p.id = v_uid AND NOT COALESCE(p.is_guest, false);

    IF FOUND THEN
      v_my_rank := jsonb_build_object(
        'user_id', v_uid,
        'username', v_my_username,
        'trophies', 0,
        'wins', 0,
        'rank', NULL,
        'in_top_10', false,
        'has_played', false
      );
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'game_id', v_game_id,
    'total_players', v_total_players,
    'top_10', v_top_10,
    'my_rank', v_my_rank
  );
END;
$$;
REVOKE ALL ON FUNCTION public.get_leaderboard(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_leaderboard(text) TO anon, authenticated, service_role;

-- 7. admin_get_usage_metrics: return all 10 games (copied verbatim from migration 26)
CREATE OR REPLACE FUNCTION public.admin_get_usage_metrics(
  p_days integer DEFAULT 14
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_days integer := GREATEST(7, LEAST(90, COALESCE(p_days, 14)));
  v_settings public.app_settings%ROWTYPE;
  v_tz text := 'UTC';
  v_today date;
  v_start_date date;
  v_today_start timestamptz;
  v_window_start timestamptz;
  v_retention jsonb;
  v_economy jsonb;
  v_daily_series jsonb;
  v_by_game jsonb;
  v_online_breakdown jsonb;
  v_chess_elo jsonb;
BEGIN
  IF v_uid IS NULL OR NOT public._is_admin(v_uid) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_settings FROM public.app_settings WHERE id = 1;
  IF FOUND AND EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = v_settings.streak_timezone) THEN
    v_tz := v_settings.streak_timezone;
  END IF;

  v_today := (v_now AT TIME ZONE v_tz)::date;
  v_start_date := v_today - (v_days - 1);
  v_today_start := (v_today::timestamp AT TIME ZONE v_tz);
  v_window_start := (v_start_date::timestamp AT TIME ZONE v_tz);

  -- 1. Retention & Stickiness (aligned with admin_get_dashboard, excluding guests)
  WITH game_activity AS (
    SELECT
      u2.id AS user_id,
      GREATEST(
        (SELECT max(t.created_at) FROM public.game_tickets t WHERE t.user_id = u2.id),
        (
          SELECT max(r.updated_at)
          FROM public.game_rooms r
          WHERE r.players @> jsonb_build_array(jsonb_build_object('id', u2.id::text))
        )
      ) AS last_game_at
    FROM auth.users u2
    LEFT JOIN public.profiles p2 ON p2.id = u2.id
    WHERE NOT COALESCE(u2.is_anonymous, false)
      AND NOT COALESCE(p2.is_guest, false)
  ),
  user_activity AS (
    SELECT
      u.id,
      u.created_at,
      p.last_login_date,
      GREATEST(p.last_seen_at, u.last_sign_in_at, ga.last_game_at) AS last_active_at
    FROM auth.users u
    LEFT JOIN public.profiles p ON p.id = u.id
    LEFT JOIN game_activity ga ON ga.user_id = u.id
    WHERE NOT COALESCE(u.is_anonymous, false)
      AND NOT COALESCE(p.is_guest, false)
  ),
  counts AS (
    SELECT
      count(*) FILTER (WHERE last_login_date = v_today OR last_active_at >= v_today_start)::integer AS dau,
      count(*) FILTER (WHERE last_active_at >= v_now - interval '7 days')::integer AS wau,
      count(*) FILTER (WHERE last_active_at >= v_now - interval '30 days')::integer AS mau,
      count(*) FILTER (WHERE created_at >= v_window_start)::integer AS new_signups,
      count(*) FILTER (
        WHERE created_at < v_now - interval '7 days'
          AND last_active_at >= v_now - interval '7 days'
      )::integer AS returning_7d
    FROM user_activity
  )
  SELECT jsonb_build_object(
    'dau', c.dau,
    'wau', c.wau,
    'mau', c.mau,
    'new_signups', c.new_signups,
    'returning_7d', c.returning_7d,
    'dau_wau_ratio', CASE WHEN c.wau > 0 THEN ROUND((c.dau::numeric / c.wau::numeric) * 100.0, 1) ELSE 0 END,
    'dau_mau_ratio', CASE WHEN c.mau > 0 THEN ROUND((c.dau::numeric / c.mau::numeric) * 100.0, 1) ELSE 0 END,
    'wau_mau_ratio', CASE WHEN c.mau > 0 THEN ROUND((c.wau::numeric / c.mau::numeric) * 100.0, 1) ELSE 0 END
  )
  INTO v_retention
  FROM counts c;

  -- 2. Economy Flow over window
  WITH solo_stats AS (
    SELECT
      count(*)::integer AS solo_matches,
      count(*) FILTER (WHERE status = 'won')::integer AS solo_wins,
      count(*) FILTER (WHERE status = 'lost')::integer AS solo_losses,
      count(*) FILTER (WHERE status = 'active')::integer AS solo_active,
      COALESCE(sum(entry_cost), 0)::bigint AS solo_wagered,
      COALESCE(sum(COALESCE(payout, 0)), 0)::bigint AS solo_payout
    FROM public.game_tickets
    WHERE created_at >= v_window_start
  ),
  online_fin AS (
    SELECT
      count(*)::integer AS online_matches,
      COALESCE(sum(
        r.entry_cost::bigint * GREATEST(
          0,
          jsonb_array_length(CASE WHEN jsonb_typeof(r.players) = 'array' THEN r.players ELSE '[]'::jsonb END)
        )
      ), 0)::bigint AS online_wagered,
      COALESCE(sum(
        CASE
          WHEN r.state->'settlement'->>'type' = 'win' THEN
            CASE
              WHEN (r.state->'settlement'->>'payout') ~ '^[0-9]+(\.[0-9]+)?$'
                THEN ROUND((r.state->'settlement'->>'payout')::numeric)::bigint
              ELSE 0
            END
          WHEN r.state->'settlement'->>'type' IN ('draw', 'tie') THEN
            (
              CASE
                WHEN (r.state->'settlement'->>'refund') ~ '^[0-9]+(\.[0-9]+)?$'
                  THEN ROUND((r.state->'settlement'->>'refund')::numeric)::bigint
                ELSE r.entry_cost::bigint
              END
            ) * GREATEST(
              0,
              jsonb_array_length(CASE WHEN jsonb_typeof(r.players) = 'array' THEN r.players ELSE '[]'::jsonb END)
            )
          ELSE 0
        END
      ), 0)::bigint AS online_payout
    FROM public.game_rooms r
    WHERE r.status = 'finished'
      AND r.updated_at >= v_window_start
  )
  SELECT jsonb_build_object(
    'total_matches', s.solo_matches + o.online_matches,
    'solo_matches', s.solo_matches,
    'solo_wins', s.solo_wins,
    'solo_losses', s.solo_losses,
    'solo_active', s.solo_active,
    'online_matches', o.online_matches,
    'solo_wagered', s.solo_wagered,
    'solo_payout', s.solo_payout,
    'online_wagered', o.online_wagered,
    'online_payout', o.online_payout,
    'total_wagered', s.solo_wagered + o.online_wagered,
    'total_payout', s.solo_payout + o.online_payout,
    'net_coin_sink', (s.solo_wagered + o.online_wagered) - (s.solo_payout + o.online_payout)
  )
  INTO v_economy
  FROM solo_stats s
  CROSS JOIN online_fin o;

  -- 3. Daily Series (calendar dates in app_settings.streak_timezone)
  WITH days AS (
    SELECT gs::date AS day
    FROM generate_series(v_start_date::timestamp, v_today::timestamp, interval '1 day') AS gs
  ),
  ticket_daily AS (
    SELECT
      (created_at AT TIME ZONE v_tz)::date AS day,
      count(*)::integer AS solo_matches,
      COALESCE(sum(entry_cost), 0)::bigint AS wagered,
      COALESCE(sum(COALESCE(payout, 0)), 0)::bigint AS payout
    FROM public.game_tickets
    WHERE created_at >= v_window_start
    GROUP BY 1
  ),
  room_daily AS (
    SELECT
      (r.updated_at AT TIME ZONE v_tz)::date AS day,
      count(*)::integer AS online_matches,
      COALESCE(sum(
        r.entry_cost::bigint * GREATEST(
          0,
          jsonb_array_length(CASE WHEN jsonb_typeof(r.players) = 'array' THEN r.players ELSE '[]'::jsonb END)
        )
      ), 0)::bigint AS wagered,
      COALESCE(sum(
        CASE
          WHEN r.state->'settlement'->>'type' = 'win' THEN
            CASE
              WHEN (r.state->'settlement'->>'payout') ~ '^[0-9]+(\.[0-9]+)?$'
                THEN ROUND((r.state->'settlement'->>'payout')::numeric)::bigint
              ELSE 0
            END
          WHEN r.state->'settlement'->>'type' IN ('draw', 'tie') THEN
            (
              CASE
                WHEN (r.state->'settlement'->>'refund') ~ '^[0-9]+(\.[0-9]+)?$'
                  THEN ROUND((r.state->'settlement'->>'refund')::numeric)::bigint
                ELSE r.entry_cost::bigint
              END
            ) * GREATEST(
              0,
              jsonb_array_length(CASE WHEN jsonb_typeof(r.players) = 'array' THEN r.players ELSE '[]'::jsonb END)
            )
          ELSE 0
        END
      ), 0)::bigint AS payout
    FROM public.game_rooms r
    WHERE r.status = 'finished'
      AND r.updated_at >= v_window_start
    GROUP BY 1
  ),
  signup_daily AS (
    SELECT
      (u.created_at AT TIME ZONE v_tz)::date AS day,
      count(*)::integer AS signups
    FROM auth.users u
    LEFT JOIN public.profiles p ON p.id = u.id
    WHERE u.created_at >= v_window_start
      AND NOT COALESCE(u.is_anonymous, false)
      AND NOT COALESCE(p.is_guest, false)
    GROUP BY 1
  ),
  daily_active_union AS (
    SELECT (t.created_at AT TIME ZONE v_tz)::date AS day, t.user_id
    FROM public.game_tickets t
    WHERE t.created_at >= v_window_start
    UNION
    SELECT
      (r.updated_at AT TIME ZONE v_tz)::date AS day,
      (elem->>'id')::uuid AS user_id
    FROM public.game_rooms r
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(r.players) = 'array' THEN r.players ELSE '[]'::jsonb END
    ) elem
    WHERE r.updated_at >= v_window_start
      AND r.status IN ('playing', 'finished')
      AND (elem->>'id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    UNION
    SELECT (p.last_seen_at AT TIME ZONE v_tz)::date AS day, p.id AS user_id
    FROM public.profiles p
    WHERE p.last_seen_at >= v_window_start
    UNION
    SELECT (u.last_sign_in_at AT TIME ZONE v_tz)::date AS day, u.id AS user_id
    FROM auth.users u
    WHERE u.last_sign_in_at >= v_window_start
  ),
  dau_daily AS (
    SELECT d.day, count(DISTINCT d.user_id)::integer AS dau
    FROM daily_active_union d
    LEFT JOIN auth.users u ON u.id = d.user_id
    LEFT JOIN public.profiles p ON p.id = d.user_id
    WHERE NOT COALESCE(u.is_anonymous, false)
      AND NOT COALESCE(p.is_guest, false)
    GROUP BY 1
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'date', to_char(d.day, 'YYYY-MM-DD'),
        'dau', COALESCE(dd.dau, 0),
        'solo_matches', COALESCE(td.solo_matches, 0),
        'online_matches', COALESCE(rd.online_matches, 0),
        'total_matches', COALESCE(td.solo_matches, 0) + COALESCE(rd.online_matches, 0),
        'signups', COALESCE(sd.signups, 0),
        'wagered', COALESCE(td.wagered, 0) + COALESCE(rd.wagered, 0),
        'payout', COALESCE(td.payout, 0) + COALESCE(rd.payout, 0)
      )
      ORDER BY d.day ASC
    ),
    '[]'::jsonb
  )
  INTO v_daily_series
  FROM days d
  LEFT JOIN ticket_daily td ON td.day = d.day
  LEFT JOIN room_daily rd ON rd.day = d.day
  LEFT JOIN signup_daily sd ON sd.day = d.day
  LEFT JOIN dau_daily dd ON dd.day = d.day;

  -- 4. Per-game Breakdown (all 10 games always returned)
  WITH games(game_id) AS (
    VALUES
      ('snake'),
      ('2048'),
      ('minesweeper'),
      ('sudoku'),
      ('solitaire'),
      ('wordle'),
      ('path-to-doom'),
      ('ludo'),
      ('dots-and-boxes'),
      ('chess')
  ),
  ticket_by_game AS (
    SELECT
      game_id,
      count(*)::integer AS solo_matches,
      count(*) FILTER (WHERE lower(COALESCE(mode, '')) = 'local_pvp')::integer AS local_pvp_matches,
      count(*) FILTER (WHERE status = 'won')::integer AS solo_wins,
      count(*) FILTER (WHERE status = 'lost')::integer AS solo_losses,
      count(*) FILTER (WHERE status = 'active')::integer AS solo_active,
      COALESCE(sum(entry_cost), 0)::bigint AS coins_wagered,
      COALESCE(sum(COALESCE(payout, 0)), 0)::bigint AS coins_paid
    FROM public.game_tickets
    WHERE created_at >= v_window_start
    GROUP BY game_id
  ),
  online_by_game AS (
    SELECT
      r.game_id,
      count(*)::integer AS online_matches,
      count(*) FILTER (WHERE r.state->'settlement'->>'type' = 'win')::integer AS online_wins,
      count(*) FILTER (WHERE r.state->'settlement'->>'type' IN ('draw', 'tie'))::integer AS online_draws,
      COALESCE(sum(
        r.entry_cost::bigint * GREATEST(
          0,
          jsonb_array_length(CASE WHEN jsonb_typeof(r.players) = 'array' THEN r.players ELSE '[]'::jsonb END)
        )
      ), 0)::bigint AS coins_wagered,
      COALESCE(sum(
        CASE
          WHEN r.state->'settlement'->>'type' = 'win' THEN
            CASE
              WHEN (r.state->'settlement'->>'payout') ~ '^[0-9]+(\.[0-9]+)?$'
                THEN ROUND((r.state->'settlement'->>'payout')::numeric)::bigint
              ELSE 0
            END
          WHEN r.state->'settlement'->>'type' IN ('draw', 'tie') THEN
            (
              CASE
                WHEN (r.state->'settlement'->>'refund') ~ '^[0-9]+(\.[0-9]+)?$'
                  THEN ROUND((r.state->'settlement'->>'refund')::numeric)::bigint
                ELSE r.entry_cost::bigint
              END
            ) * GREATEST(
              0,
              jsonb_array_length(CASE WHEN jsonb_typeof(r.players) = 'array' THEN r.players ELSE '[]'::jsonb END)
            )
          ELSE 0
        END
      ), 0)::bigint AS coins_paid
    FROM public.game_rooms r
    WHERE r.status = 'finished'
      AND r.updated_at >= v_window_start
    GROUP BY r.game_id
  ),
  game_players AS (
    SELECT game_id, user_id
    FROM public.game_tickets
    WHERE created_at >= v_window_start
    UNION
    SELECT r.game_id, (elem->>'id')::uuid AS user_id
    FROM public.game_rooms r
    CROSS JOIN LATERAL jsonb_array_elements(
      CASE WHEN jsonb_typeof(r.players) = 'array' THEN r.players ELSE '[]'::jsonb END
    ) elem
    WHERE r.updated_at >= v_window_start
      AND r.status IN ('playing', 'finished')
      AND (elem->>'id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  ),
  unique_by_game AS (
    SELECT gp.game_id, count(DISTINCT gp.user_id)::integer AS unique_players
    FROM game_players gp
    LEFT JOIN auth.users u ON u.id = gp.user_id
    LEFT JOIN public.profiles p ON p.id = gp.user_id
    WHERE NOT COALESCE(u.is_anonymous, false)
      AND NOT COALESCE(p.is_guest, false)
    GROUP BY gp.game_id
  ),
  trophies_by_game AS (
    SELECT game_id, COALESCE(sum(GREATEST(0, trophies)), 0)::bigint AS all_time_trophies
    FROM public.leaderboard_scores
    GROUP BY game_id
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'game_id', g.game_id,
        'solo_matches', COALESCE(t.solo_matches, 0),
        'local_pvp_matches', COALESCE(t.local_pvp_matches, 0),
        'solo_wins', COALESCE(t.solo_wins, 0),
        'solo_losses', COALESCE(t.solo_losses, 0),
        'solo_active', COALESCE(t.solo_active, 0),
        'solo_win_rate', CASE
          WHEN COALESCE(t.solo_wins, 0) + COALESCE(t.solo_losses, 0) > 0
            THEN ROUND((COALESCE(t.solo_wins, 0)::numeric * 100.0) / (COALESCE(t.solo_wins, 0) + COALESCE(t.solo_losses, 0)), 1)
          ELSE NULL
        END,
        'online_matches', COALESCE(o.online_matches, 0),
        'online_wins', COALESCE(o.online_wins, 0),
        'online_draws', COALESCE(o.online_draws, 0),
        'total_matches', COALESCE(t.solo_matches, 0) + COALESCE(o.online_matches, 0),
        'unique_players', COALESCE(u.unique_players, 0),
        'coins_wagered', COALESCE(t.coins_wagered, 0) + COALESCE(o.coins_wagered, 0),
        'coins_paid', COALESCE(t.coins_paid, 0) + COALESCE(o.coins_paid, 0),
        'net_coins', (COALESCE(t.coins_wagered, 0) + COALESCE(o.coins_wagered, 0)) - (COALESCE(t.coins_paid, 0) + COALESCE(o.coins_paid, 0)),
        'all_time_trophies', COALESCE(tr.all_time_trophies, 0)
      )
      ORDER BY (COALESCE(t.solo_matches, 0) + COALESCE(o.online_matches, 0)) DESC, g.game_id ASC
    ),
    '[]'::jsonb
  )
  INTO v_by_game
  FROM games g
  LEFT JOIN ticket_by_game t ON t.game_id = g.game_id
  LEFT JOIN online_by_game o ON o.game_id = g.game_id
  LEFT JOIN unique_by_game u ON u.game_id = g.game_id
  LEFT JOIN trophies_by_game tr ON tr.game_id = g.game_id;

  -- 5. Online Multiplayer Breakdown & Settlement Outcomes
  WITH room_status AS (
    SELECT
      count(*) FILTER (WHERE status = 'finished')::integer AS finished,
      count(*) FILTER (WHERE status = 'playing')::integer AS playing,
      count(*) FILTER (WHERE status = 'waiting')::integer AS waiting,
      count(*) FILTER (WHERE status = 'cancelled')::integer AS cancelled,
      count(*)::integer AS total_rooms
    FROM public.game_rooms
    WHERE created_at >= v_window_start
  ),
  fin_outcomes AS (
    SELECT
      count(*) FILTER (WHERE state->'settlement'->>'type' IN ('draw', 'tie'))::integer AS draws_ties,
      count(*) FILTER (
        WHERE COALESCE(state->'settlement'->>'type', '') NOT IN ('draw', 'tie')
          AND upper(COALESCE(state->'result'->>'reason', '')) LIKE '%DISCONNECTED%'
      )::integer AS disconnected,
      count(*) FILTER (
        WHERE COALESCE(state->'settlement'->>'type', '') NOT IN ('draw', 'tie')
          AND (
            upper(COALESCE(state->'result'->>'reason', '')) LIKE '%TIMED OUT%'
            OR upper(COALESCE(state->'result'->>'reason', '')) LIKE '%FLAGGED%'
          )
      )::integer AS timed_out,
      count(*) FILTER (
        WHERE COALESCE(state->'settlement'->>'type', '') NOT IN ('draw', 'tie')
          AND upper(COALESCE(state->'result'->>'reason', '')) LIKE '%RESIGNED%'
      )::integer AS resigned,
      count(*) FILTER (
        WHERE COALESCE(state->'settlement'->>'type', '') NOT IN ('draw', 'tie')
          AND upper(COALESCE(state->'result'->>'reason', '')) NOT LIKE '%DISCONNECTED%'
          AND upper(COALESCE(state->'result'->>'reason', '')) NOT LIKE '%TIMED OUT%'
          AND upper(COALESCE(state->'result'->>'reason', '')) NOT LIKE '%FLAGGED%'
          AND upper(COALESCE(state->'result'->>'reason', '')) NOT LIKE '%RESIGNED%'
      )::integer AS normal_win
    FROM public.game_rooms
    WHERE status = 'finished'
      AND updated_at >= v_window_start
  ),
  chess_cats AS (
    SELECT
      count(*) FILTER (WHERE lower(COALESCE(state->>'category', 'rapid')) = 'bullet')::integer AS bullet,
      count(*) FILTER (WHERE lower(COALESCE(state->>'category', 'rapid')) = 'blitz')::integer AS blitz,
      count(*) FILTER (WHERE lower(COALESCE(state->>'category', 'rapid')) NOT IN ('bullet', 'blitz'))::integer AS rapid
    FROM public.game_rooms
    WHERE game_id = 'chess'
      AND status = 'finished'
      AND updated_at >= v_window_start
  )
  SELECT jsonb_build_object(
    'finished', rs.finished,
    'playing', rs.playing,
    'waiting', rs.waiting,
    'cancelled', rs.cancelled,
    'total_rooms', rs.total_rooms,
    'completion_rate', CASE
      WHEN rs.finished + rs.cancelled > 0
        THEN ROUND((rs.finished::numeric * 100.0) / (rs.finished + rs.cancelled), 1)
      ELSE NULL
    END,
    'outcomes', jsonb_build_object(
      'normal_win', fo.normal_win,
      'resigned', fo.resigned,
      'timed_out', fo.timed_out,
      'disconnected', fo.disconnected,
      'draws_ties', fo.draws_ties
    ),
    'chess_categories', jsonb_build_object(
      'bullet', cc.bullet,
      'blitz', cc.blitz,
      'rapid', cc.rapid
    )
  )
  INTO v_online_breakdown
  FROM room_status rs
  CROSS JOIN fin_outcomes fo
  CROSS JOIN chess_cats cc;

  -- 6. Chess Elo Summary (Bullet / Blitz / Rapid)
  WITH cats(category, ord) AS (
    VALUES ('bullet', 1), ('blitz', 2), ('rapid', 3)
  ),
  agg AS (
    SELECT
      category,
      count(*) FILTER (WHERE games_played > 0)::integer AS ranked_players,
      floor(COALESCE(sum(games_played), 0) / 2.0)::integer AS rated_matches,
      ROUND(avg(rating) FILTER (WHERE games_played > 0)::numeric, 0)::integer AS avg_rating,
      max(rating) FILTER (WHERE games_played > 0)::integer AS max_rating,
      min(rating) FILTER (WHERE games_played > 0)::integer AS min_rating
    FROM public.chess_ratings
    GROUP BY category
  )
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'category', c.category,
        'ranked_players', COALESCE(a.ranked_players, 0),
        'rated_matches', COALESCE(a.rated_matches, 0),
        'avg_rating', a.avg_rating,
        'max_rating', a.max_rating,
        'min_rating', a.min_rating
      )
      ORDER BY c.ord
    ),
    '[]'::jsonb
  )
  INTO v_chess_elo
  FROM cats c
  LEFT JOIN agg a ON a.category = c.category;

  RETURN jsonb_build_object(
    'ok', true,
    'server_now', v_now,
    'timezone', v_tz,
    'days', v_days,
    'window_start', v_window_start,
    'retention', v_retention,
    'economy', v_economy,
    'daily_series', v_daily_series,
    'by_game', v_by_game,
    'online_breakdown', v_online_breakdown,
    'chess_elo', v_chess_elo
  );
END;
$$;

REVOKE ALL ON FUNCTION public.admin_get_usage_metrics(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_get_usage_metrics(integer) TO authenticated, service_role;

COMMIT;
