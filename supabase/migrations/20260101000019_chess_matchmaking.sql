BEGIN;

-- ============================================================================
-- 1. Matchmaking queue table (one active row per user)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.chess_matchmaking_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  time_control text NOT NULL,
  category text NOT NULL CHECK (category IN ('bullet', 'blitz', 'rapid')),
  rating integer NOT NULL DEFAULT 1200 CHECK (rating >= 100),
  status text NOT NULL DEFAULT 'searching' CHECK (status IN ('searching', 'matched', 'expired', 'cancelled')),
  matched_room_code text NULL REFERENCES public.game_rooms(code) ON DELETE SET NULL,
  joined_at timestamptz NOT NULL DEFAULT now(),
  last_heartbeat_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '3 minutes')
);

CREATE INDEX IF NOT EXISTS chess_queue_search_idx
  ON public.chess_matchmaking_queue (status, time_control, rating, joined_at)
  WHERE status = 'searching';

ALTER TABLE public.chess_matchmaking_queue ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.chess_matchmaking_queue FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.chess_matchmaking_queue TO authenticated;
GRANT ALL ON TABLE public.chess_matchmaking_queue TO service_role;

DROP POLICY IF EXISTS "Users can view own chess queue row" ON public.chess_matchmaking_queue;
CREATE POLICY "Users can view own chess queue row"
  ON public.chess_matchmaking_queue FOR SELECT
  USING (auth.uid() = user_id);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'chess_matchmaking_queue'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.chess_matchmaking_queue;
  END IF;
END;
$$;

-- ============================================================================
-- 2. Public queue counts RPC (active searchers with fresh heartbeat)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.get_chess_queue_counts()
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT COALESCE(jsonb_object_agg(time_control, cnt), '{}'::jsonb)
  FROM (
    SELECT time_control, count(*)::integer AS cnt
    FROM public.chess_matchmaking_queue
    WHERE status = 'searching'
      AND expires_at > now()
      AND last_heartbeat_at >= now() - interval '45 seconds'
    GROUP BY time_control
  ) s;
$$;

REVOKE ALL ON FUNCTION public.get_chess_queue_counts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_chess_queue_counts() TO anon, authenticated, service_role;

-- ============================================================================
-- 3. Internal pairing helper (called only by SECURITY DEFINER queue RPCs)
-- ============================================================================
CREATE OR REPLACE FUNCTION public._try_pair_chess_queue(
  p_user_id uuid,
  p_now timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_max_coins constant integer := 1000;
  v_cost constant integer := public.get_game_entry_cost('chess');
  v_chars constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_me public.chess_matchmaking_queue%ROWTYPE;
  v_cand public.chess_matchmaking_queue%ROWTYPE;
  v_room public.game_rooms%ROWTYPE;
  v_cfg record;
  v_my_wait double precision;
  v_my_band integer;
  v_first_id uuid;
  v_second_id uuid;
  v_p_me public.profiles%ROWTYPE;
  v_p_cand public.profiles%ROWTYPE;
  v_me_coins integer;
  v_me_refill timestamptz;
  v_cand_coins integer;
  v_cand_refill timestamptz;
  v_me_rating integer := 1200;
  v_cand_rating integer := 1200;
  v_me_is_white boolean;
  v_code text;
  v_i integer;
  v_try integer;
  v_attempt integer;
  v_players jsonb;
  v_state jsonb;
  v_inserted boolean := false;
BEGIN
  SELECT * INTO v_me
    FROM public.chess_matchmaking_queue
    WHERE user_id = p_user_id
    FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_in_queue');
  END IF;

  IF v_me.status = 'matched' AND v_me.matched_room_code IS NOT NULL THEN
    SELECT * INTO v_room FROM public.game_rooms WHERE code = v_me.matched_room_code;
    IF FOUND THEN
      RETURN jsonb_build_object('ok', true, 'matched', true, 'room', to_jsonb(v_room));
    END IF;
    RETURN jsonb_build_object('ok', true, 'matched', false, 'expired', true, 'entry', to_jsonb(v_me));
  END IF;

  IF v_me.status <> 'searching' THEN
    RETURN jsonb_build_object('ok', true, 'matched', false, 'expired', (v_me.status = 'expired'), 'entry', to_jsonb(v_me));
  END IF;

  IF v_me.expires_at <= p_now THEN
    UPDATE public.chess_matchmaking_queue
      SET status = 'expired', last_heartbeat_at = p_now
      WHERE user_id = p_user_id
      RETURNING * INTO v_me;
    RETURN jsonb_build_object('ok', true, 'matched', false, 'expired', true, 'entry', to_jsonb(v_me));
  END IF;

  SELECT * INTO v_cfg FROM public._chess_tc_config(v_me.time_control);
  v_my_wait := GREATEST(0, EXTRACT(EPOCH FROM (p_now - v_me.joined_at)));
  v_my_band := CASE
    WHEN v_my_wait >= 90 THEN 100000
    WHEN v_my_wait >= 45 THEN 500
    WHEN v_my_wait >= 20 THEN 300
    ELSE 150
  END;

  FOR v_attempt IN 1..10 LOOP
    SELECT q.*
      INTO v_cand
      FROM public.chess_matchmaking_queue q
      WHERE q.status = 'searching'
        AND q.user_id <> p_user_id
        AND q.time_control = v_me.time_control
        AND q.expires_at > p_now
        AND q.last_heartbeat_at >= p_now - interval '45 seconds'
        AND ABS(q.rating - v_me.rating) <= GREATEST(
          v_my_band,
          CASE
            WHEN EXTRACT(EPOCH FROM (p_now - q.joined_at)) >= 90 THEN 100000
            WHEN EXTRACT(EPOCH FROM (p_now - q.joined_at)) >= 45 THEN 500
            WHEN EXTRACT(EPOCH FROM (p_now - q.joined_at)) >= 20 THEN 300
            ELSE 150
          END
        )
      ORDER BY ABS(q.rating - v_me.rating) ASC, q.joined_at ASC
      LIMIT 1
      FOR UPDATE OF q SKIP LOCKED;

    IF NOT FOUND THEN
      EXIT;
    END IF;

    IF public._is_banned(v_cand.user_id) THEN
      UPDATE public.chess_matchmaking_queue
        SET status = 'cancelled', last_heartbeat_at = p_now
        WHERE user_id = v_cand.user_id;
      CONTINUE;
    END IF;

    v_first_id := LEAST(p_user_id, v_cand.user_id);
    v_second_id := GREATEST(p_user_id, v_cand.user_id);
    PERFORM id FROM public.profiles WHERE id = v_first_id FOR UPDATE;
    PERFORM id FROM public.profiles WHERE id = v_second_id FOR UPDATE;

    SELECT * INTO v_p_me FROM public.profiles WHERE id = p_user_id;
    SELECT * INTO v_p_cand FROM public.profiles WHERE id = v_cand.user_id;

    IF v_p_me.id IS NULL THEN
      UPDATE public.chess_matchmaking_queue SET status = 'cancelled' WHERE user_id = p_user_id;
      RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
    END IF;
    IF v_p_cand.id IS NULL THEN
      UPDATE public.chess_matchmaking_queue SET status = 'cancelled' WHERE user_id = v_cand.user_id;
      CONTINUE;
    END IF;

    SELECT r.coins, r.last_refill_at INTO v_me_coins, v_me_refill
      FROM public._apply_coin_refill(v_p_me.coins, v_p_me.last_refill_at, p_now) AS r;
    SELECT r.coins, r.last_refill_at INTO v_cand_coins, v_cand_refill
      FROM public._apply_coin_refill(v_p_cand.coins, v_p_cand.last_refill_at, p_now) AS r;

    IF v_me_coins IS DISTINCT FROM v_p_me.coins OR v_me_refill IS DISTINCT FROM v_p_me.last_refill_at THEN
      UPDATE public.profiles SET coins = v_me_coins, last_refill_at = v_me_refill WHERE id = p_user_id;
    END IF;
    IF v_cand_coins IS DISTINCT FROM v_p_cand.coins OR v_cand_refill IS DISTINCT FROM v_p_cand.last_refill_at THEN
      UPDATE public.profiles SET coins = v_cand_coins, last_refill_at = v_cand_refill WHERE id = v_cand.user_id;
    END IF;

    IF v_me_coins < v_cost THEN
      UPDATE public.chess_matchmaking_queue
        SET status = 'cancelled', last_heartbeat_at = p_now
        WHERE user_id = p_user_id;
      RETURN jsonb_build_object('ok', false, 'error', 'insufficient_coins', 'entry_cost', v_cost, 'coins', v_me_coins);
    END IF;

    IF v_cand_coins < v_cost THEN
      UPDATE public.chess_matchmaking_queue
        SET status = 'cancelled', last_heartbeat_at = p_now
        WHERE user_id = v_cand.user_id;
      CONTINUE;
    END IF;

    -- Charge both players atomically
    UPDATE public.profiles
      SET coins = v_me_coins - v_cost,
          last_refill_at = CASE WHEN v_me_coins >= v_max_coins OR (v_me_coins - v_cost) >= v_max_coins THEN p_now ELSE v_me_refill END
      WHERE id = p_user_id;

    UPDATE public.profiles
      SET coins = v_cand_coins - v_cost,
          last_refill_at = CASE WHEN v_cand_coins >= v_max_coins OR (v_cand_coins - v_cost) >= v_max_coins THEN p_now ELSE v_cand_refill END
      WHERE id = v_cand.user_id;

    SELECT rating INTO v_me_rating FROM public.chess_ratings WHERE user_id = p_user_id AND category = v_cfg.category;
    SELECT rating INTO v_cand_rating FROM public.chess_ratings WHERE user_id = v_cand.user_id AND category = v_cfg.category;
    v_me_rating := COALESCE(v_me_rating, 1200);
    v_cand_rating := COALESCE(v_cand_rating, 1200);

    -- Cancel leftover public waiting Chess rooms hosted by either matched player
    UPDATE public.game_rooms
      SET status = 'cancelled', updated_at = p_now
      WHERE host_id IN (p_user_id, v_cand.user_id)
        AND game_id = 'chess'
        AND status = 'waiting'
        AND is_public = true;

    v_me_is_white := random() < 0.5;
    v_players := jsonb_build_array(
      jsonb_build_object(
        'id', v_p_me.id::text,
        'username', v_p_me.username,
        'color', CASE WHEN v_me_is_white THEN 'w' ELSE 'b' END,
        'rating', v_me_rating
      ),
      jsonb_build_object(
        'id', v_p_cand.id::text,
        'username', v_p_cand.username,
        'color', CASE WHEN v_me_is_white THEN 'b' ELSE 'w' END,
        'rating', v_cand_rating
      )
    );

    v_state := jsonb_build_object(
      'fen', 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      'turn', 'w',
      'ply', 0,
      'history', '[]'::jsonb,
      'lastMove', null,
      'turnStartedAt', p_now,
      'timeControl', v_cfg.tc,
      'category', v_cfg.category,
      'initialMs', v_cfg.initial_ms,
      'incrementMs', v_cfg.increment_ms,
      'clocks', jsonb_build_object('w', v_cfg.initial_ms, 'b', v_cfg.initial_ms),
      'matchmaking', true,
      'result', null,
      'settlement', null
    );

    v_inserted := false;
    FOR v_try IN 1..12 LOOP
      v_code := '';
      FOR v_i IN 1..6 LOOP
        v_code := v_code || substr(v_chars, floor(random() * length(v_chars) + 1)::integer, 1);
      END LOOP;

      BEGIN
        INSERT INTO public.game_rooms (
          code, game_id, host_id, entry_cost, is_public, status, players, state, updated_at
        )
        VALUES (
          v_code, 'chess', p_user_id, v_cost, true, 'playing', v_players, v_state, p_now
        )
        RETURNING * INTO v_room;
        v_inserted := true;
        EXIT;
      EXCEPTION WHEN unique_violation THEN
        -- retry
      END;
    END LOOP;

    IF NOT v_inserted THEN
      RAISE EXCEPTION 'code_generation_failed';
    END IF;

    UPDATE public.chess_matchmaking_queue
      SET status = 'matched', matched_room_code = v_code, last_heartbeat_at = p_now
      WHERE user_id IN (p_user_id, v_cand.user_id);

    RETURN jsonb_build_object('ok', true, 'matched', true, 'room', to_jsonb(v_room));
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'matched', false,
    'expired', false,
    'entry', to_jsonb(v_me),
    'server_now', p_now,
    'elo_band', v_my_band
  );
END;
$$;

REVOKE ALL ON FUNCTION public._try_pair_chess_queue(uuid, timestamptz) FROM PUBLIC, anon, authenticated;

-- ============================================================================
-- 4. Enqueue, heartbeat, and cancel RPCs (service_role only)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.online_enqueue_chess_match(
  p_user_id uuid,
  p_time_control text DEFAULT '10|0'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_cost constant integer := public.get_game_entry_cost('chess');
  v_raw_tc text := NULLIF(btrim(COALESCE(p_time_control, '')), '');
  v_cfg record;
  v_prof public.profiles%ROWTYPE;
  v_coins integer;
  v_last_refill timestamptz;
  v_rating integer := 1200;
  v_active_room public.game_rooms%ROWTYPE;
  v_existing public.chess_matchmaking_queue%ROWTYPE;
BEGIN
  IF public._is_banned(p_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  IF v_raw_tc IS NOT NULL AND NOT public._chess_is_valid_tc(v_raw_tc) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_time_control');
  END IF;

  SELECT * INTO v_cfg FROM public._chess_tc_config(COALESCE(v_raw_tc, '10|0'));

  -- Sweep expired rows inline
  UPDATE public.chess_matchmaking_queue
    SET status = 'expired'
    WHERE status = 'searching' AND expires_at <= v_now;

  -- If already in an active Chess match, hand it back to rejoin
  SELECT * INTO v_active_room
    FROM public.game_rooms
    WHERE game_id = 'chess'
      AND status = 'playing'
      AND players @> jsonb_build_array(jsonb_build_object('id', p_user_id::text))
    ORDER BY updated_at DESC
    LIMIT 1;
  IF FOUND THEN
    RETURN jsonb_build_object('ok', true, 'matched', true, 'rejoined', true, 'room', to_jsonb(v_active_room));
  END IF;

  SELECT * INTO v_prof FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;

  SELECT r.coins, r.last_refill_at
    INTO v_coins, v_last_refill
    FROM public._apply_coin_refill(v_prof.coins, v_prof.last_refill_at, v_now) AS r;
  IF v_coins IS DISTINCT FROM v_prof.coins OR v_last_refill IS DISTINCT FROM v_prof.last_refill_at THEN
    UPDATE public.profiles SET coins = v_coins, last_refill_at = v_last_refill WHERE id = p_user_id;
  END IF;

  IF v_coins < v_cost THEN
    RETURN jsonb_build_object('ok', false, 'error', 'insufficient_coins', 'entry_cost', v_cost, 'coins', v_coins);
  END IF;

  SELECT rating INTO v_rating
    FROM public.chess_ratings
    WHERE user_id = p_user_id AND category = v_cfg.category;
  v_rating := COALESCE(v_rating, 1200);

  -- Cancel any stale public waiting room hosted by caller before entering queue
  UPDATE public.game_rooms
    SET status = 'cancelled', updated_at = v_now
    WHERE host_id = p_user_id AND game_id = 'chess' AND status = 'waiting' AND is_public = true;

  SELECT * INTO v_existing FROM public.chess_matchmaking_queue WHERE user_id = p_user_id FOR UPDATE;
  IF FOUND AND v_existing.status = 'searching' AND v_existing.time_control = v_cfg.tc AND v_existing.expires_at > v_now THEN
    UPDATE public.chess_matchmaking_queue
      SET last_heartbeat_at = v_now, rating = v_rating
      WHERE user_id = p_user_id;
  ELSE
    INSERT INTO public.chess_matchmaking_queue (
      user_id, time_control, category, rating, status, matched_room_code,
      joined_at, last_heartbeat_at, expires_at
    )
    VALUES (
      p_user_id, v_cfg.tc, v_cfg.category, v_rating, 'searching', NULL,
      v_now, v_now, v_now + interval '3 minutes'
    )
    ON CONFLICT (user_id) DO UPDATE SET
      time_control = EXCLUDED.time_control,
      category = EXCLUDED.category,
      rating = EXCLUDED.rating,
      status = 'searching',
      matched_room_code = NULL,
      joined_at = v_now,
      last_heartbeat_at = v_now,
      expires_at = v_now + interval '3 minutes';
  END IF;

  RETURN public._try_pair_chess_queue(p_user_id, v_now);
END;
$$;

CREATE OR REPLACE FUNCTION public.online_chess_queue_heartbeat(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_me public.chess_matchmaking_queue%ROWTYPE;
  v_room public.game_rooms%ROWTYPE;
BEGIN
  IF public._is_banned(p_user_id) THEN
    UPDATE public.chess_matchmaking_queue SET status = 'cancelled' WHERE user_id = p_user_id AND status = 'searching';
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  UPDATE public.chess_matchmaking_queue
    SET status = 'expired'
    WHERE status = 'searching' AND expires_at <= v_now;

  SELECT * INTO v_me FROM public.chess_matchmaking_queue WHERE user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', true, 'matched', false, 'expired', true);
  END IF;

  IF v_me.status = 'matched' AND v_me.matched_room_code IS NOT NULL THEN
    SELECT * INTO v_room FROM public.game_rooms WHERE code = v_me.matched_room_code;
    IF FOUND THEN
      RETURN jsonb_build_object('ok', true, 'matched', true, 'room', to_jsonb(v_room));
    END IF;
    RETURN jsonb_build_object('ok', true, 'matched', false, 'expired', true, 'entry', to_jsonb(v_me));
  END IF;

  IF v_me.status <> 'searching' THEN
    RETURN jsonb_build_object('ok', true, 'matched', false, 'expired', (v_me.status = 'expired'), 'entry', to_jsonb(v_me));
  END IF;

  UPDATE public.chess_matchmaking_queue
    SET last_heartbeat_at = v_now
    WHERE user_id = p_user_id;

  RETURN public._try_pair_chess_queue(p_user_id, v_now);
END;
$$;

CREATE OR REPLACE FUNCTION public.online_cancel_chess_queue(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_me public.chess_matchmaking_queue%ROWTYPE;
  v_room public.game_rooms%ROWTYPE;
BEGIN
  SELECT * INTO v_me FROM public.chess_matchmaking_queue WHERE user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', true, 'cancelled', true);
  END IF;

  -- If paired a split-second before cancel clicked, return the active match
  IF v_me.status = 'matched' AND v_me.matched_room_code IS NOT NULL THEN
    SELECT * INTO v_room FROM public.game_rooms WHERE code = v_me.matched_room_code;
    IF FOUND AND v_room.status = 'playing' THEN
      RETURN jsonb_build_object('ok', true, 'matched', true, 'room', to_jsonb(v_room));
    END IF;
  END IF;

  IF v_me.status = 'searching' THEN
    UPDATE public.chess_matchmaking_queue
      SET status = 'cancelled', last_heartbeat_at = v_now
      WHERE user_id = p_user_id;
  END IF;

  RETURN jsonb_build_object('ok', true, 'cancelled', true);
END;
$$;

-- ============================================================================
-- 5. Dedicated 1-minute pg_cron cleanup (keeps _cleanup_abandoned_rooms intact)
-- ============================================================================
CREATE OR REPLACE FUNCTION public._cleanup_chess_queue()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.chess_matchmaking_queue
    SET status = 'expired'
    WHERE status = 'searching' AND expires_at <= now();

  DELETE FROM public.chess_matchmaking_queue
    WHERE status IN ('expired', 'cancelled')
      AND last_heartbeat_at < now() - interval '1 day';
END;
$$;

REVOKE ALL ON FUNCTION public.online_enqueue_chess_match(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_chess_queue_heartbeat(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_cancel_chess_queue(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public._cleanup_chess_queue() FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.online_enqueue_chess_match(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_chess_queue_heartbeat(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_cancel_chess_queue(uuid) TO service_role;

SELECT cron.unschedule('cleanup-chess-queue')
WHERE EXISTS (
  SELECT 1 FROM cron.job WHERE jobname = 'cleanup-chess-queue'
);

SELECT cron.schedule(
  'cleanup-chess-queue',
  '* * * * *',
  $$SELECT public._cleanup_chess_queue();$$
);

COMMIT;