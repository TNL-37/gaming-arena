BEGIN;

-- ============================================================================
-- Migration 022:
--   1. Waiting-room guest eviction when a guest is banned (host room stays open)
--   2. Expire pending room_invites where banned user is sender OR recipient
--   3. Mid-game suspension acts as exit/forfeit (Chess, Dots & Boxes, Ludo)
--   4. 3P/4P Ludo voluntary mid-game leave + bot takeover (last available rank,
--      0 coins / 0 trophies for bot-controlled seats, auto-win when 1 human left)
-- ============================================================================

-- 1. Update Ludo settlement so bot-controlled seats never receive coins/trophies
--    and a bot winning all 4 tokens home yields winner_id = NULL / type = 'bot_win'.
CREATE OR REPLACE FUNCTION public._settle_ludo_room_internal(
  p_room public.game_rooms,
  p_next_state jsonb,
  p_winner_id uuid,
  p_is_tie boolean,
  p_result jsonb,
  p_now timestamptz
)
RETURNS public.game_rooms
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_max_coins constant integer := 1000;
  v_hard_max constant integer := 50000;
  v_entry_cost integer := COALESCE(p_room.entry_cost, 0);
  v_is_private boolean := NOT COALESCE(p_room.is_public, true);
  v_move_count integer := COALESCE(NULLIF(p_next_state->>'moveCount', '')::integer, 0);
  v_is_early_resign boolean := (NOT v_is_private)
    AND (NOT p_is_tie)
    AND COALESCE(p_result->>'reason', '') LIKE '%RESIGNED%'
    AND v_move_count < 8;
  v_unranked_reason text := CASE
    WHEN v_is_private THEN 'private_room'
    WHEN v_is_early_resign THEN 'early_resign'
    ELSE NULL
  END;
  v_is_unranked boolean := (v_unranked_reason IS NOT NULL);
  v_all_ids uuid[];
  v_human_ids uuid[];
  v_bot_ids uuid[];
  v_winner_is_bot boolean := false;
  v_effective_winner uuid;
  v_player_count integer := GREATEST(2, LEAST(4, jsonb_array_length(p_room.players)));
  v_mode text := CASE v_player_count
    WHEN 4 THEN 'online_4p'
    WHEN 3 THEN 'online_3p'
    ELSE 'online_2p'
  END;
  v_pid uuid;
  v_prof public.profiles%ROWTYPE;
  v_coins integer;
  v_last_refill timestamptz;
  v_next_streak integer;
  v_mult numeric;
  v_payout integer;
  v_trophies integer;
  v_penalty integer;
  v_applied_delta integer;
  v_new_total integer;
  v_trophy_changes jsonb := '{}'::jsonb;
  v_next_coins integer;
  v_next_refill timestamptz;
  v_settlement jsonb;
  v_updated public.game_rooms%ROWTYPE;
BEGIN
  SELECT COALESCE(array_agg(DISTINCT (elem->>'id')::uuid ORDER BY (elem->>'id')::uuid), '{}'::uuid[])
    INTO v_all_ids
    FROM jsonb_array_elements(p_room.players) AS elem;

  SELECT COALESCE(array_agg(DISTINCT (elem->>'id')::uuid ORDER BY (elem->>'id')::uuid), '{}'::uuid[])
    INTO v_human_ids
    FROM jsonb_array_elements(p_room.players) AS elem
    WHERE NOT COALESCE((elem->>'isBot')::boolean, false);

  SELECT COALESCE(array_agg(DISTINCT (elem->>'id')::uuid ORDER BY (elem->>'id')::uuid), '{}'::uuid[])
    INTO v_bot_ids
    FROM jsonb_array_elements(p_room.players) AS elem
    WHERE COALESCE((elem->>'isBot')::boolean, false);

  IF array_length(v_all_ids, 1) IS NOT NULL THEN
    PERFORM id FROM public.profiles WHERE id = ANY(v_all_ids) ORDER BY id FOR UPDATE;
  END IF;

  IF p_winner_id IS NULL THEN
    v_winner_is_bot := true;
  ELSE
    SELECT COALESCE((elem->>'isBot')::boolean, false)
      INTO v_winner_is_bot
      FROM jsonb_array_elements(p_room.players) AS elem
      WHERE elem->>'id' = p_winner_id::text
      LIMIT 1;
    v_winner_is_bot := COALESCE(v_winner_is_bot, false);
  END IF;

  v_effective_winner := CASE WHEN v_winner_is_bot THEN NULL ELSE p_winner_id END;

  IF p_is_tie THEN
    FOREACH v_pid IN ARRAY v_human_ids LOOP
      SELECT * INTO v_prof FROM public.profiles WHERE id = v_pid;
      SELECT r.coins, r.last_refill_at
        INTO v_coins, v_last_refill
        FROM public._apply_coin_refill(v_prof.coins, v_prof.last_refill_at, p_now) AS r;

      v_next_coins := LEAST(v_hard_max, v_coins + v_entry_cost);
      v_next_refill := CASE WHEN v_next_coins >= v_max_coins THEN p_now ELSE v_last_refill END;

      UPDATE public.profiles
        SET coins = v_next_coins, last_refill_at = v_next_refill
        WHERE id = v_pid;
    END LOOP;

    FOREACH v_pid IN ARRAY v_bot_ids LOOP
      UPDATE public.profiles SET streak = 0 WHERE id = v_pid;
      v_trophy_changes := v_trophy_changes || jsonb_build_object(
        v_pid::text,
        jsonb_build_object('delta', 0, 'forfeited', true)
      );
    END LOOP;

    v_settlement := jsonb_build_object(
      'type', 'tie',
      'ranked', (NOT v_is_unranked),
      'refund', v_entry_cost,
      'trophies', 0,
      'trophy_changes', v_trophy_changes
    );
    IF v_is_unranked THEN
      v_settlement := v_settlement || jsonb_build_object('unranked_reason', v_unranked_reason);
    END IF;
  ELSIF v_effective_winner IS NULL THEN
    -- Replacement bot reached home first: no coin payout, no positive trophies.
    FOREACH v_pid IN ARRAY v_bot_ids LOOP
      UPDATE public.profiles SET streak = 0 WHERE id = v_pid;
      v_trophy_changes := v_trophy_changes || jsonb_build_object(
        v_pid::text,
        jsonb_build_object('delta', 0, 'forfeited', true)
      );
    END LOOP;

    IF NOT v_is_unranked THEN
      v_penalty := public.get_game_trophy_penalty('ludo', v_mode);
      FOREACH v_pid IN ARRAY v_human_ids LOOP
        UPDATE public.profiles SET streak = 0 WHERE id = v_pid;

        SELECT a.applied_delta, a.new_total
          INTO v_applied_delta, v_new_total
          FROM public._apply_game_trophy_change(v_pid, 'ludo', -v_penalty, false, 0, p_now) AS a;

        v_trophy_changes := v_trophy_changes || jsonb_build_object(
          v_pid::text,
          jsonb_build_object('delta', v_applied_delta, 'total', v_new_total)
        );
      END LOOP;
    END IF;

    v_settlement := jsonb_build_object(
      'type', 'bot_win',
      'ranked', (NOT v_is_unranked),
      'winnerId', NULL,
      'payout', 0,
      'multiplier', 1.0,
      'trophies', 0,
      'trophy_changes', v_trophy_changes
    );
    IF v_is_unranked THEN
      v_settlement := v_settlement || jsonb_build_object('unranked_reason', v_unranked_reason);
    END IF;
  ELSIF v_is_unranked THEN
    SELECT * INTO v_prof FROM public.profiles WHERE id = v_effective_winner;
    SELECT r.coins, r.last_refill_at
      INTO v_coins, v_last_refill
      FROM public._apply_coin_refill(v_prof.coins, v_prof.last_refill_at, p_now) AS r;

    v_payout := v_entry_cost;
    v_mult := 1.0;
    v_next_coins := LEAST(v_hard_max, v_coins + v_payout);
    v_next_refill := CASE WHEN v_next_coins >= v_max_coins THEN p_now ELSE v_last_refill END;

    UPDATE public.profiles
      SET coins = v_next_coins,
          last_refill_at = v_next_refill
      WHERE id = v_effective_winner;

    FOREACH v_pid IN ARRAY v_bot_ids LOOP
      UPDATE public.profiles SET streak = 0 WHERE id = v_pid;
      v_trophy_changes := v_trophy_changes || jsonb_build_object(
        v_pid::text,
        jsonb_build_object('delta', 0, 'forfeited', true)
      );
    END LOOP;

    v_settlement := jsonb_build_object(
      'type', 'win',
      'ranked', false,
      'unranked_reason', v_unranked_reason,
      'winnerId', v_effective_winner,
      'payout', v_payout,
      'multiplier', v_mult,
      'trophies', 0,
      'trophy_changes', v_trophy_changes
    );
  ELSE
    SELECT * INTO v_prof FROM public.profiles WHERE id = v_effective_winner;
    SELECT r.coins, r.last_refill_at
      INTO v_coins, v_last_refill
      FROM public._apply_coin_refill(v_prof.coins, v_prof.last_refill_at, p_now) AS r;

    v_next_streak := v_prof.streak + 1;
    v_mult := CASE
      WHEN v_next_streak <= 1 THEN 1.0
      ELSE LEAST(2.0, 1.0 + (v_next_streak - 1) * 0.25)
    END;
    v_payout := ROUND((v_entry_cost * v_mult)::numeric)::integer;
    v_next_coins := LEAST(v_hard_max, v_coins + v_payout);
    v_next_refill := CASE WHEN v_next_coins >= v_max_coins THEN p_now ELSE v_last_refill END;
    v_trophies := public.get_game_trophies('ludo', v_mode, NULL);
    v_penalty := public.get_game_trophy_penalty('ludo', v_mode);

    UPDATE public.profiles
      SET coins = v_next_coins,
          last_refill_at = v_next_refill,
          streak = v_next_streak,
          best_streak = GREATEST(best_streak, v_next_streak)
      WHERE id = v_effective_winner;

    FOREACH v_pid IN ARRAY v_human_ids LOOP
      IF v_pid <> v_effective_winner THEN
        UPDATE public.profiles SET streak = 0 WHERE id = v_pid;
      END IF;

      SELECT a.applied_delta, a.new_total
        INTO v_applied_delta, v_new_total
        FROM public._apply_game_trophy_change(
          v_pid,
          'ludo',
          CASE WHEN v_pid = v_effective_winner THEN v_trophies ELSE -v_penalty END,
          (v_pid = v_effective_winner),
          0,
          p_now
        ) AS a;

      v_trophy_changes := v_trophy_changes || jsonb_build_object(
        v_pid::text,
        jsonb_build_object('delta', v_applied_delta, 'total', v_new_total)
      );
    END LOOP;

    FOREACH v_pid IN ARRAY v_bot_ids LOOP
      UPDATE public.profiles SET streak = 0 WHERE id = v_pid;
      v_trophy_changes := v_trophy_changes || jsonb_build_object(
        v_pid::text,
        jsonb_build_object('delta', 0, 'forfeited', true)
      );
    END LOOP;

    v_settlement := jsonb_build_object(
      'type', 'win',
      'ranked', true,
      'winnerId', v_effective_winner,
      'payout', v_payout,
      'multiplier', v_mult,
      'streak', v_next_streak,
      'trophies', v_trophies,
      'trophy_changes', v_trophy_changes
    );
  END IF;

  UPDATE public.game_rooms
    SET status = 'finished',
        winner_id = v_effective_winner,
        state = p_next_state || jsonb_build_object('result', p_result, 'settlement', v_settlement),
        updated_at = p_now
    WHERE code = p_room.code
    RETURNING * INTO v_updated;

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public._settle_ludo_room_internal(public.game_rooms, jsonb, uuid, boolean, jsonb, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._settle_ludo_room_internal(public.game_rooms, jsonb, uuid, boolean, jsonb, timestamptz) TO service_role;

-- 2. Shared helper for mid-game Ludo exit (voluntary leave or account suspension)
CREATE OR REPLACE FUNCTION public._ludo_player_exit_internal(
  p_room public.game_rooms,
  p_user_id uuid,
  p_reason_kind text,
  p_now timestamptz
)
RETURNS public.game_rooms
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_elem jsonb;
  v_opp jsonb;
  v_total integer;
  v_active_count integer;
  v_next_players jsonb;
  v_next_state jsonb;
  v_winner_id uuid;
  v_leaver_name text;
  v_opp_name text;
  v_rank_label text;
  v_reason text;
  v_result jsonb;
  v_next_moves integer;
  v_updated public.game_rooms%ROWTYPE;
BEGIN
  IF p_room.status <> 'playing' OR p_room.game_id <> 'ludo' THEN
    RETURN p_room;
  END IF;

  SELECT elem INTO v_elem
    FROM jsonb_array_elements(p_room.players) elem
    WHERE elem->>'id' = p_user_id::text
    LIMIT 1;

  IF v_elem IS NULL THEN
    RETURN p_room;
  END IF;

  IF COALESCE((v_elem->>'isBot')::boolean, false) THEN
    RETURN p_room;
  END IF;

  v_total := jsonb_array_length(p_room.players);
  SELECT COUNT(*)::integer INTO v_active_count
    FROM jsonb_array_elements(p_room.players) elem
    WHERE NOT COALESCE((elem->>'isBot')::boolean, false);

  v_leaver_name := COALESCE(NULLIF(v_elem->>'username', ''), 'player');
  v_next_moves := COALESCE(NULLIF(p_room.state->>'moveCount', '')::integer, 0) + 1;

  -- Case A: 2-player Ludo ends immediately
  IF v_total <= 2 THEN
    SELECT elem INTO v_opp
      FROM jsonb_array_elements(p_room.players) elem
      WHERE elem->>'id' <> p_user_id::text
      LIMIT 1;
    IF v_opp IS NULL THEN
      RETURN p_room;
    END IF;

    v_winner_id := (v_opp->>'id')::uuid;
    v_opp_name := COALESCE(NULLIF(v_opp->>'username', ''), 'player');

    SELECT COALESCE(
      jsonb_agg(
        CASE
          WHEN elem->>'id' = p_user_id::text THEN
            elem || jsonb_build_object('leftReason', p_reason_kind, 'leftAt', p_now, 'finalRank', 2)
          ELSE
            elem || jsonb_build_object('finalRank', 1)
        END
        ORDER BY ord
      ),
      '[]'::jsonb
    )
    INTO v_next_players
    FROM jsonb_array_elements(p_room.players) WITH ORDINALITY AS t(elem, ord);

    v_reason := '@' || v_leaver_name ||
      CASE WHEN p_reason_kind = 'suspended' THEN ' WAS SUSPENDED ' ELSE ' RESIGNED ' END ||
      chr(8212) || ' @' || v_opp_name || ' WINS!';

    v_next_state := COALESCE(p_room.state, '{}'::jsonb) || jsonb_build_object(
      'dice', NULL::jsonb,
      'moveCount', v_next_moves,
      'eventBanner', v_reason,
      'turnStartedAt', p_now
    );
    v_result := jsonb_build_object('isOver', true, 'winnerId', v_winner_id, 'reason', v_reason);

    UPDATE public.game_rooms SET players = v_next_players WHERE code = p_room.code;
    p_room.players := v_next_players;
    RETURN public._settle_ludo_room_internal(p_room, v_next_state, v_winner_id, false, v_result, p_now);
  END IF;

  -- Case B: 3P/4P Ludo where only 1 human remains -> immediate auto-win
  IF v_active_count <= 2 THEN
    SELECT elem INTO v_opp
      FROM jsonb_array_elements(p_room.players) elem
      WHERE elem->>'id' <> p_user_id::text
        AND NOT COALESCE((elem->>'isBot')::boolean, false)
      LIMIT 1;
    IF v_opp IS NULL THEN
      RETURN p_room;
    END IF;

    v_winner_id := (v_opp->>'id')::uuid;
    v_opp_name := COALESCE(NULLIF(v_opp->>'username', ''), 'player');

    SELECT COALESCE(
      jsonb_agg(
        CASE
          WHEN elem->>'id' = p_user_id::text THEN
            elem || jsonb_build_object(
              'isBot', true,
              'leftReason', p_reason_kind,
              'leftAt', p_now,
              'finalRank', 2
            )
          WHEN elem->>'id' = v_winner_id::text THEN
            elem || jsonb_build_object('finalRank', 1)
          ELSE
            elem
        END
        ORDER BY ord
      ),
      '[]'::jsonb
    )
    INTO v_next_players
    FROM jsonb_array_elements(p_room.players) WITH ORDINALITY AS t(elem, ord);

    v_reason := '@' || v_leaver_name ||
      CASE WHEN p_reason_kind = 'suspended' THEN ' WAS SUSPENDED ' ELSE ' LEFT ' END ||
      chr(8212) || ' @' || v_opp_name || ' WINS!';

    v_next_state := COALESCE(p_room.state, '{}'::jsonb) || jsonb_build_object(
      'dice', NULL::jsonb,
      'moveCount', v_next_moves,
      'eventBanner', v_reason,
      'turnStartedAt', p_now
    );
    v_result := jsonb_build_object('isOver', true, 'winnerId', v_winner_id, 'reason', v_reason);

    UPDATE public.game_rooms SET players = v_next_players WHERE code = p_room.code;
    p_room.players := v_next_players;
    RETURN public._settle_ludo_room_internal(p_room, v_next_state, v_winner_id, false, v_result, p_now);
  END IF;

  -- Case C: 3P/4P Ludo with 2+ humans remaining -> bot takes over leaving seat at last available rank
  v_rank_label := CASE v_active_count
    WHEN 4 THEN '4TH'
    WHEN 3 THEN '3RD'
    WHEN 2 THEN '2ND'
    ELSE v_active_count::text || 'TH'
  END;

  SELECT COALESCE(
    jsonb_agg(
      CASE
        WHEN elem->>'id' = p_user_id::text THEN
          elem || jsonb_build_object(
            'isBot', true,
            'leftReason', p_reason_kind,
            'leftAt', p_now,
            'finalRank', v_active_count
          )
        ELSE
          elem
      END
      ORDER BY ord
    ),
    '[]'::jsonb
  )
  INTO v_next_players
  FROM jsonb_array_elements(p_room.players) WITH ORDINALITY AS t(elem, ord);

  v_reason := 'BOT TOOK OVER @' || v_leaver_name || ' (' || v_rank_label || ' PLACE)';
  v_next_state := COALESCE(p_room.state, '{}'::jsonb) || jsonb_build_object(
    'moveCount', v_next_moves,
    'eventBanner', v_reason,
    'turnStartedAt', p_now
  );

  UPDATE public.game_rooms
    SET players = v_next_players,
        state = v_next_state,
        updated_at = p_now
    WHERE code = p_room.code
    RETURNING * INTO v_updated;

  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION public._ludo_player_exit_internal(public.game_rooms, uuid, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._ludo_player_exit_internal(public.game_rooms, uuid, text, timestamptz) TO service_role;

-- 3. Shared ban room-cleanup helper (waiting host cancel, waiting guest evict, mid-game exit)
CREATE OR REPLACE FUNCTION public._handle_user_ban_rooms(
  p_user_id uuid,
  p_now timestamptz,
  p_by_admin boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_room public.game_rooms%ROWTYPE;
  v_next_players jsonb;
  v_banned_elem jsonb;
  v_opp_elem jsonb;
  v_opp_id uuid;
  v_reason text;
  v_result jsonb;
  v_cancelled integer := 0;
  v_evicted integer := 0;
  v_forfeited integer := 0;
BEGIN
  FOR v_room IN
    SELECT *
    FROM public.game_rooms
    WHERE status IN ('waiting', 'playing')
      AND (
        host_id = p_user_id
        OR players @> jsonb_build_array(jsonb_build_object('id', p_user_id::text))
      )
    ORDER BY code
    FOR UPDATE
  LOOP
    IF v_room.status = 'waiting' THEN
      IF v_room.host_id = p_user_id THEN
        UPDATE public.game_rooms
          SET status = 'cancelled',
              state = COALESCE(state, '{}'::jsonb) ||
                CASE
                  WHEN p_by_admin THEN jsonb_build_object('cancelledByAdmin', true, 'banCancelled', true)
                  ELSE jsonb_build_object('cancelledBySystem', true, 'banCancelled', true)
                END,
              updated_at = p_now
          WHERE code = v_room.code;

        UPDATE public.room_invites
          SET status = 'expired'
          WHERE room_code = v_room.code AND status = 'pending';

        v_cancelled := v_cancelled + 1;
      ELSE
        -- Option A: evict banned guest without resetting the host's 5-min waiting timer
        SELECT COALESCE(jsonb_agg(elem ORDER BY ord), '[]'::jsonb)
          INTO v_next_players
          FROM jsonb_array_elements(v_room.players) WITH ORDINALITY AS t(elem, ord)
          WHERE elem->>'id' <> p_user_id::text;

        UPDATE public.game_rooms
          SET players = v_next_players
          WHERE code = v_room.code;

        v_evicted := v_evicted + 1;
      END IF;
    ELSIF v_room.status = 'playing' THEN
      IF v_room.game_id = 'chess' THEN
        SELECT elem INTO v_banned_elem
          FROM jsonb_array_elements(v_room.players) elem
          WHERE elem->>'id' = p_user_id::text
          LIMIT 1;
        SELECT elem INTO v_opp_elem
          FROM jsonb_array_elements(v_room.players) elem
          WHERE elem->>'id' <> p_user_id::text
          LIMIT 1;
        IF v_opp_elem IS NOT NULL THEN
          v_opp_id := (v_opp_elem->>'id')::uuid;
          v_reason := '@' || COALESCE(NULLIF(v_banned_elem->>'username', ''), 'player') ||
            ' WAS SUSPENDED ' || chr(8212) || ' @' ||
            COALESCE(NULLIF(v_opp_elem->>'username', ''), 'player') || ' WINS!';
          v_result := jsonb_build_object(
            'isOver', true,
            'winner', v_opp_elem->>'color',
            'reason', v_reason
          );
          PERFORM public._settle_chess_room_internal(v_room, v_room.state, v_opp_id, false, v_result, p_now);
          v_forfeited := v_forfeited + 1;
        END IF;
      ELSIF v_room.game_id = 'dots-and-boxes' THEN
        SELECT elem INTO v_banned_elem
          FROM jsonb_array_elements(v_room.players) elem
          WHERE elem->>'id' = p_user_id::text
          LIMIT 1;
        SELECT elem INTO v_opp_elem
          FROM jsonb_array_elements(v_room.players) elem
          WHERE elem->>'id' <> p_user_id::text
          LIMIT 1;
        IF v_opp_elem IS NOT NULL THEN
          v_opp_id := (v_opp_elem->>'id')::uuid;
          v_reason := '@' || COALESCE(NULLIF(v_banned_elem->>'username', ''), 'player') ||
            ' WAS SUSPENDED ' || chr(8212) || ' @' ||
            COALESCE(NULLIF(v_opp_elem->>'username', ''), 'player') || ' WINS!';
          v_result := jsonb_build_object(
            'isOver', true,
            'isTie', false,
            'winnerId', v_opp_id,
            'reason', v_reason
          );
          PERFORM public._settle_dots_room_internal(v_room, v_room.state, v_opp_id, false, v_result, p_now);
          v_forfeited := v_forfeited + 1;
        END IF;
      ELSIF v_room.game_id = 'ludo' THEN
        SELECT elem INTO v_banned_elem
          FROM jsonb_array_elements(v_room.players) elem
          WHERE elem->>'id' = p_user_id::text
          LIMIT 1;
        IF v_banned_elem IS NOT NULL AND NOT COALESCE((v_banned_elem->>'isBot')::boolean, false) THEN
          PERFORM public._ludo_player_exit_internal(v_room, p_user_id, 'suspended', p_now);
          v_forfeited := v_forfeited + 1;
        END IF;
      END IF;
    END IF;
  END LOOP;

  UPDATE public.room_invites
    SET status = 'expired'
    WHERE status = 'pending'
      AND (from_user_id = p_user_id OR to_user_id = p_user_id);

  UPDATE public.chess_matchmaking_queue
    SET status = 'cancelled', last_heartbeat_at = p_now
    WHERE user_id = p_user_id AND status = 'searching';

  RETURN jsonb_build_object(
    'cancelled_waiting_rooms', v_cancelled,
    'evicted_waiting_rooms', v_evicted,
    'forfeited_active_rooms', v_forfeited
  );
END;
$$;

REVOKE ALL ON FUNCTION public._handle_user_ban_rooms(uuid, timestamptz, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public._handle_user_ban_rooms(uuid, timestamptz, boolean) TO service_role;

-- 4. Update online_record_chat_strike to call _handle_user_ban_rooms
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

    PERFORM public._handle_user_ban_rooms(p_user_id, v_now, false);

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

-- 5. Update admin_set_ban to call _handle_user_ban_rooms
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
      SET strike_count = 0, last_reason = NULL, updated_at = v_now
      WHERE user_id = p_target_user_id;

    UPDATE public.ban_appeals
      SET status = 'accepted'
      WHERE user_id = p_target_user_id AND status = 'pending';

    RETURN jsonb_build_object('ok', true, 'banned', false);
  END IF;
END;
$$;

-- 6. Allow online_commit_ludo_state to commit moves for bot-controlled seats
CREATE OR REPLACE FUNCTION public.online_commit_ludo_state(
  p_code text,
  p_expected_moves integer,
  p_next_players jsonb,
  p_next_state jsonb,
  p_winner_id uuid DEFAULT NULL,
  p_is_tie boolean DEFAULT false,
  p_result jsonb DEFAULT NULL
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
  v_turn_elem jsonb;
  v_mover_id uuid;
  v_current_moves integer;
  v_state_with_time jsonb;
BEGIN
  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND OR v_room.game_id <> 'ludo' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;
  IF v_room.status <> 'playing' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'match_not_active');
  END IF;

  v_turn_idx := COALESCE((v_room.state->>'turnIdx')::integer, 0);
  IF jsonb_typeof(v_room.players) = 'array'
     AND v_turn_idx >= 0
     AND v_turn_idx < jsonb_array_length(v_room.players) THEN
    v_turn_elem := v_room.players->v_turn_idx;
    IF NOT COALESCE((v_turn_elem->>'isBot')::boolean, false) THEN
      v_mover_id := (v_turn_elem->>'id')::uuid;
      IF v_mover_id IS NOT NULL AND public._is_banned(v_mover_id) THEN
        RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
      END IF;
    END IF;
  END IF;

  v_current_moves := COALESCE((v_room.state->>'moveCount')::integer, 0);
  IF v_current_moves <> p_expected_moves THEN
    RETURN jsonb_build_object('ok', false, 'error', 'stale_state');
  END IF;

  v_state_with_time := p_next_state || jsonb_build_object('turnStartedAt', v_now);

  IF p_result IS NOT NULL THEN
    UPDATE public.game_rooms SET players = p_next_players WHERE code = v_code;
    v_room.players := p_next_players;
    v_room := public._settle_ludo_room_internal(v_room, v_state_with_time, p_winner_id, p_is_tie, p_result, v_now);
    RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
  END IF;

  UPDATE public.game_rooms
    SET players = p_next_players, state = v_state_with_time, updated_at = v_now
    WHERE code = v_code
    RETURNING * INTO v_room;

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

REVOKE ALL ON FUNCTION public.online_commit_ludo_state(text, integer, jsonb, jsonb, uuid, boolean, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.online_commit_ludo_state(text, integer, jsonb, jsonb, uuid, boolean, jsonb) TO service_role;

-- 7. Update online_finish_ludo_room: 3P/4P resign -> bot takeover / auto-win, ignore bots on disconnect/timeout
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
  v_opp_elem jsonb;
  v_opp_last_seen timestamptz;
  v_elapsed_ms integer;
  v_max_remaining_ms integer := 0;
  v_opp_count integer := 0;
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
    WHERE elem->>'id' = p_user_id::text
    LIMIT 1;
  IF v_caller IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_a_player');
  END IF;
  IF COALESCE((v_caller->>'isBot')::boolean, false) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_left');
  END IF;

  IF p_action = 'resign' THEN
    v_room := public._ludo_player_exit_internal(v_room, p_user_id, 'left', v_now);
    RETURN jsonb_build_object(
      'ok', true,
      'room', to_jsonb(v_room),
      'left', true,
      'settled', (v_room.status = 'finished')
    );
  ELSIF p_action = 'claim_timeout' THEN
    v_turn_idx := COALESCE((v_room.state->>'turnIdx')::integer, 0);
    v_turn_player := v_room.players->v_turn_idx;
    IF COALESCE((v_turn_player->>'isBot')::boolean, false) THEN
      RETURN jsonb_build_object('ok', false, 'error', 'bot_turn');
    END IF;
    IF (v_turn_player->>'id')::uuid = p_user_id THEN
      RETURN jsonb_build_object('ok', false, 'error', 'not_opponent_turn');
    END IF;
    v_turn_started := COALESCE((v_room.state->>'turnStartedAt')::timestamptz, v_room.updated_at);
    IF v_now - v_turn_started < interval '180 seconds' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'timeout_not_reached');
    END IF;
    v_winner_id := p_user_id;
    v_reason := '@' || (v_turn_player->>'username') || ' TIMED OUT ' || chr(8212) || ' @' || (v_caller->>'username') || ' WINS!';
  ELSIF p_action = 'claim_disconnect' THEN
    INSERT INTO public.room_presence (room_code, user_id, last_seen_at)
    VALUES (v_code, p_user_id, v_now)
    ON CONFLICT (room_code, user_id) DO UPDATE SET last_seen_at = v_now;

    FOR v_opp_elem IN
      SELECT elem
      FROM jsonb_array_elements(v_room.players) elem
      WHERE elem->>'id' <> p_user_id::text
        AND NOT COALESCE((elem->>'isBot')::boolean, false)
    LOOP
      v_opp_count := v_opp_count + 1;
      v_opp := v_opp_elem;

      SELECT rp.last_seen_at INTO v_opp_last_seen
        FROM public.room_presence rp
        WHERE rp.room_code = v_code AND rp.user_id = (v_opp_elem->>'id')::uuid;

      v_opp_last_seen := COALESCE(
        v_opp_last_seen,
        (v_room.state->>'turnStartedAt')::timestamptz,
        v_room.updated_at
      );
      v_elapsed_ms := GREATEST(0, floor(EXTRACT(EPOCH FROM (v_now - v_opp_last_seen)) * 1000)::integer);
      IF v_elapsed_ms < 60000 THEN
        v_max_remaining_ms := GREATEST(v_max_remaining_ms, 60000 - v_elapsed_ms);
      END IF;
    END LOOP;

    IF v_opp_count = 0 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'no_human_opponents');
    END IF;

    IF v_max_remaining_ms > 0 THEN
      RETURN jsonb_build_object(
        'ok', false,
        'error', 'disconnect_grace_active',
        'remaining_ms', v_max_remaining_ms
      );
    END IF;

    v_winner_id := p_user_id;
    IF v_opp_count = 1 THEN
      v_reason := '@' || (v_opp->>'username') || ' DISCONNECTED ' || chr(8212) || ' @' || (v_caller->>'username') || ' WINS!';
    ELSE
      v_reason := 'ALL OPPONENTS DISCONNECTED ' || chr(8212) || ' @' || (v_caller->>'username') || ' WINS!';
    END IF;
  ELSE
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_action');
  END IF;

  v_result := jsonb_build_object('isOver', true, 'winnerId', v_winner_id, 'reason', v_reason);
  v_room := public._settle_ludo_room_internal(v_room, v_room.state, v_winner_id, false, v_result, v_now);
  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

REVOKE ALL ON FUNCTION public.online_finish_ludo_room(text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.online_finish_ludo_room(text, uuid, text) TO service_role;

COMMIT;