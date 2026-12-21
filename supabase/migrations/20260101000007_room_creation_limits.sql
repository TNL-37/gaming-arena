BEGIN;

CREATE OR REPLACE FUNCTION public.enforce_room_creation_limits()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_open_rooms integer;
  v_recent_rooms integer;
BEGIN
  IF NEW.host_id IS NULL THEN
    RETURN NEW;
  END IF;

  -- Serialize concurrent room-creation attempts per host
  PERFORM pg_advisory_xact_lock(hashtext('room_limit:' || NEW.host_id::text));

  SELECT count(*) INTO v_open_rooms
  FROM public.game_rooms
  WHERE host_id = NEW.host_id
    AND status IN ('waiting', 'playing');

  IF v_open_rooms >= 3 THEN
    RAISE EXCEPTION 'too_many_open_rooms' USING ERRCODE = 'P0001';
  END IF;

  SELECT count(*) INTO v_recent_rooms
  FROM public.game_rooms
  WHERE host_id = NEW.host_id
    AND created_at > now() - interval '1 minute';

  IF v_recent_rooms >= 5 THEN
    RAISE EXCEPTION 'rate_limited' USING ERRCODE = 'P0001';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_room_creation_limits ON public.game_rooms;
CREATE TRIGGER trg_enforce_room_creation_limits
  BEFORE INSERT ON public.game_rooms
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_room_creation_limits();

COMMIT;