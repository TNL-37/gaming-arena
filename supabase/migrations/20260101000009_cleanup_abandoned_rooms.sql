BEGIN;

CREATE EXTENSION IF NOT EXISTS pg_cron;

CREATE OR REPLACE FUNCTION public._cleanup_abandoned_rooms()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_max_coins constant integer := 1000;
  v_hard_max constant integer := 50000;
  v_waiting_cancelled integer := 0;
  v_playing_cancelled integer := 0;
  v_room public.game_rooms%ROWTYPE;
  v_pids uuid[];
  v_prof public.profiles%ROWTYPE;
  v_coins integer;
  v_last_refill timestamptz;
  v_next_coins integer;
  v_next_refill timestamptz;
BEGIN
  -- 1. Cancel stale waiting rooms (> 30 min old)
  UPDATE public.game_rooms
    SET status = 'cancelled',
        state = COALESCE(state, '{}'::jsonb) || jsonb_build_object('cancelledByCleanup', true, 'reason', 'waiting_timeout'),
        updated_at = v_now
    WHERE status = 'waiting'
      AND updated_at < v_now - interval '30 minutes';
  GET DIAGNOSTICS v_waiting_cancelled = ROW_COUNT;

  -- 2. Cancel stuck playing rooms (> 2 hours inactive) and refund entry costs
  FOR v_room IN
    SELECT *
    FROM public.game_rooms
    WHERE status = 'playing'
      AND updated_at < v_now - interval '2 hours'
    FOR UPDATE SKIP LOCKED
  LOOP
    SELECT array_agg(DISTINCT (elem->>'id')::uuid ORDER BY (elem->>'id')::uuid)
      INTO v_pids
      FROM jsonb_array_elements(v_room.players) elem
      WHERE elem->>'id' IS NOT NULL;

    IF v_pids IS NOT NULL AND array_length(v_pids, 1) > 0 AND COALESCE(v_room.entry_cost, 0) > 0 THEN
      PERFORM id FROM public.profiles WHERE id = ANY(v_pids) ORDER BY id FOR UPDATE;

      FOR v_prof IN SELECT * FROM public.profiles WHERE id = ANY(v_pids) ORDER BY id LOOP
        SELECT r.coins, r.last_refill_at
          INTO v_coins, v_last_refill
          FROM public._apply_coin_refill(v_prof.coins, v_prof.last_refill_at, v_now) AS r;

        v_next_coins := LEAST(v_hard_max, v_coins + v_room.entry_cost);
        v_next_refill := CASE WHEN v_next_coins >= v_max_coins THEN v_now ELSE v_last_refill END;

        UPDATE public.profiles
          SET coins = v_next_coins,
              last_refill_at = v_next_refill
          WHERE id = v_prof.id;
      END LOOP;
    END IF;

    UPDATE public.game_rooms
      SET status = 'cancelled',
          state = COALESCE(v_room.state, '{}'::jsonb) || jsonb_build_object(
            'cancelledByCleanup', true,
            'reason', 'inactivity_timeout',
            'refunded', (COALESCE(v_room.entry_cost, 0) > 0)
          ),
          updated_at = v_now
      WHERE code = v_room.code;

    v_playing_cancelled := v_playing_cancelled + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'ok', true,
    'waiting_cancelled', v_waiting_cancelled,
    'playing_cancelled', v_playing_cancelled,
    'ran_at', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION public._cleanup_abandoned_rooms() FROM PUBLIC;

-- Remove old schedule if re-running, then schedule every 15 minutes
SELECT cron.unschedule('cleanup-abandoned-rooms')
WHERE EXISTS (
  SELECT 1 FROM cron.job WHERE jobname = 'cleanup-abandoned-rooms'
);

SELECT cron.schedule(
  'cleanup-abandoned-rooms',
  '*/15 * * * *',
  $$SELECT public._cleanup_abandoned_rooms();$$
);

COMMIT;