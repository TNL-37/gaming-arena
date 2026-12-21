BEGIN;

-- 1. Friendships table (canonical UUID ordering prevents duplicate pairs)
CREATE TABLE IF NOT EXISTS public.friendships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_low uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  user_high uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  requested_by uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT friendships_ordered_pair CHECK (user_low < user_high),
  CONSTRAINT friendships_unique_pair UNIQUE (user_low, user_high),
  CONSTRAINT friendships_requester_in_pair CHECK (requested_by = user_low OR requested_by = user_high)
);

CREATE INDEX IF NOT EXISTS friendships_user_low_status_idx
  ON public.friendships (user_low, status);
CREATE INDEX IF NOT EXISTS friendships_user_high_status_idx
  ON public.friendships (user_high, status);

ALTER TABLE public.friendships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.friendships REPLICA IDENTITY FULL;

REVOKE ALL ON TABLE public.friendships FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.friendships TO authenticated;
GRANT ALL ON TABLE public.friendships TO service_role;

DROP POLICY IF EXISTS "Users can view their own friendships" ON public.friendships;
CREATE POLICY "Users can view their own friendships"
  ON public.friendships FOR SELECT
  TO authenticated
  USING (auth.uid() = user_low OR auth.uid() = user_high);

-- 2. Room invites table (5-minute expiry, works for both public and private waiting rooms)
CREATE TABLE IF NOT EXISTS public.room_invites (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_code text NOT NULL REFERENCES public.game_rooms(code) ON DELETE CASCADE,
  game_id text NOT NULL CHECK (game_id IN ('chess', 'dots-and-boxes', 'ludo')),
  from_user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  to_user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  is_public boolean NOT NULL DEFAULT true,
  entry_cost integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined', 'expired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '5 minutes'),
  CONSTRAINT room_invites_no_self CHECK (from_user_id <> to_user_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS room_invites_pending_unique_idx
  ON public.room_invites (room_code, to_user_id)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS room_invites_to_pending_idx
  ON public.room_invites (to_user_id, status, expires_at DESC);

CREATE INDEX IF NOT EXISTS room_invites_from_room_idx
  ON public.room_invites (from_user_id, room_code, status);

ALTER TABLE public.room_invites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.room_invites REPLICA IDENTITY FULL;

REVOKE ALL ON TABLE public.room_invites FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.room_invites TO authenticated;
GRANT ALL ON TABLE public.room_invites TO service_role;

DROP POLICY IF EXISTS "Users can view their own room invites" ON public.room_invites;
CREATE POLICY "Users can view their own room invites"
  ON public.room_invites FOR SELECT
  TO authenticated
  USING (auth.uid() = to_user_id OR auth.uid() = from_user_id);

-- 3. Enable Realtime on both tables
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'friendships'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.friendships;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'room_invites'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.room_invites;
  END IF;
END;
$$;

-- 4. RPC: Get friends list + incoming/outgoing pending requests
CREATE OR REPLACE FUNCTION public.get_my_friends()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_friends jsonb := '[]'::jsonb;
  v_incoming jsonb := '[]'::jsonb;
  v_outgoing jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_authenticated');
  END IF;
  IF public._is_banned(v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', p.id,
        'username', p.username,
        'since', f.updated_at
      )
      ORDER BY lower(p.username) ASC, p.id ASC
    ),
    '[]'::jsonb
  )
  INTO v_friends
  FROM public.friendships f
  JOIN public.profiles p
    ON p.id = CASE WHEN f.user_low = v_uid THEN f.user_high ELSE f.user_low END
  WHERE (f.user_low = v_uid OR f.user_high = v_uid)
    AND f.status = 'accepted';

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', f.id,
        'user_id', p.id,
        'username', p.username,
        'created_at', f.created_at
      )
      ORDER BY f.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_incoming
  FROM public.friendships f
  JOIN public.profiles p ON p.id = f.requested_by
  WHERE (f.user_low = v_uid OR f.user_high = v_uid)
    AND f.status = 'pending'
    AND f.requested_by <> v_uid
    AND NOT public._is_banned(p.id);

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', f.id,
        'user_id', p.id,
        'username', p.username,
        'created_at', f.created_at
      )
      ORDER BY f.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_outgoing
  FROM public.friendships f
  JOIN public.profiles p
    ON p.id = CASE WHEN f.user_low = v_uid THEN f.user_high ELSE f.user_low END
  WHERE (f.user_low = v_uid OR f.user_high = v_uid)
    AND f.status = 'pending'
    AND f.requested_by = v_uid;

  RETURN jsonb_build_object(
    'ok', true,
    'friends', v_friends,
    'incoming', v_incoming,
    'outgoing', v_outgoing
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_friends() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_friends() TO authenticated, service_role;

-- 5. RPC: Search players by username (excludes self & banned accounts)
CREATE OR REPLACE FUNCTION public.search_players(p_query text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_q text := btrim(COALESCE(p_query, ''));
  v_escaped text;
  v_pattern text;
  v_prefix text;
  v_results jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_authenticated');
  END IF;
  IF public._is_banned(v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;
  IF char_length(v_q) < 2 THEN
    RETURN jsonb_build_object('ok', true, 'players', '[]'::jsonb);
  END IF;

  v_q := left(v_q, 20);
  v_escaped := replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_');
  v_pattern := '%' || v_escaped || '%';
  v_prefix := v_escaped || '%';

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', sub.id,
        'username', sub.username,
        'relation', sub.relation
      )
      ORDER BY sub.is_prefix DESC, lower(sub.username) ASC, sub.id ASC
    ),
    '[]'::jsonb
  )
  INTO v_results
  FROM (
    SELECT
      p.id,
      p.username,
      (lower(p.username) LIKE lower(v_prefix) ESCAPE '\') AS is_prefix,
      CASE
        WHEN f.status = 'accepted' THEN 'friends'
        WHEN f.status = 'pending' AND f.requested_by = v_uid THEN 'outgoing'
        WHEN f.status = 'pending' AND f.requested_by <> v_uid THEN 'incoming'
        ELSE 'none'
      END AS relation
    FROM public.profiles p
    LEFT JOIN public.friendships f
      ON f.user_low = LEAST(v_uid, p.id)
     AND f.user_high = GREATEST(v_uid, p.id)
    WHERE p.id <> v_uid
      AND lower(p.username) LIKE lower(v_pattern) ESCAPE '\'
      AND NOT public._is_banned(p.id)
    ORDER BY (lower(p.username) LIKE lower(v_prefix) ESCAPE '\') DESC, lower(p.username) ASC, p.id ASC
    LIMIT 20
  ) sub;

  RETURN jsonb_build_object('ok', true, 'players', v_results);
END;
$$;

REVOKE ALL ON FUNCTION public.search_players(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_players(text) TO authenticated, service_role;

-- 6. RPC: Send friend request (auto-accepts if target already requested caller)
CREATE OR REPLACE FUNCTION public.send_friend_request(p_target_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_low uuid;
  v_high uuid;
  v_existing public.friendships%ROWTYPE;
  v_outgoing_count integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_authenticated');
  END IF;
  IF public._is_banned(v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;
  IF p_target_user_id IS NULL OR p_target_user_id = v_uid THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_target');
  END IF;
  IF public._is_banned(p_target_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'player_unavailable');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_target_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'player_not_found');
  END IF;

  v_low := LEAST(v_uid, p_target_user_id);
  v_high := GREATEST(v_uid, p_target_user_id);

  SELECT * INTO v_existing
    FROM public.friendships
    WHERE user_low = v_low AND user_high = v_high
    FOR UPDATE;

  IF FOUND THEN
    IF v_existing.status = 'accepted' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'already_friends');
    END IF;
    IF v_existing.requested_by = p_target_user_id THEN
      UPDATE public.friendships
        SET status = 'accepted', updated_at = v_now
        WHERE id = v_existing.id;
      RETURN jsonb_build_object('ok', true, 'status', 'accepted', 'auto_accepted', true);
    END IF;
    RETURN jsonb_build_object('ok', false, 'error', 'request_already_sent');
  END IF;

  SELECT count(*) INTO v_outgoing_count
    FROM public.friendships
    WHERE requested_by = v_uid AND status = 'pending';
  IF v_outgoing_count >= 25 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'too_many_requests');
  END IF;

  INSERT INTO public.friendships (user_low, user_high, requested_by, status, created_at, updated_at)
  VALUES (v_low, v_high, v_uid, 'pending', v_now, v_now);

  RETURN jsonb_build_object('ok', true, 'status', 'pending');
END;
$$;

REVOKE ALL ON FUNCTION public.send_friend_request(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.send_friend_request(uuid) TO authenticated, service_role;

-- 7. RPC: Accept or decline an incoming friend request
CREATE OR REPLACE FUNCTION public.respond_friend_request(p_target_user_id uuid, p_action text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_action text := lower(btrim(COALESCE(p_action, '')));
  v_low uuid;
  v_high uuid;
  v_row public.friendships%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_authenticated');
  END IF;
  IF public._is_banned(v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;
  IF p_target_user_id IS NULL OR v_action NOT IN ('accept', 'decline') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_action');
  END IF;

  v_low := LEAST(v_uid, p_target_user_id);
  v_high := GREATEST(v_uid, p_target_user_id);

  SELECT * INTO v_row
    FROM public.friendships
    WHERE user_low = v_low AND user_high = v_high
    FOR UPDATE;

  IF NOT FOUND OR v_row.status <> 'pending' OR v_row.requested_by <> p_target_user_id THEN
    RETURN jsonb_build_object('ok', false, 'error', 'request_not_found');
  END IF;

  IF v_action = 'accept' THEN
    UPDATE public.friendships
      SET status = 'accepted', updated_at = v_now
      WHERE id = v_row.id;
    RETURN jsonb_build_object('ok', true, 'status', 'accepted');
  END IF;

  DELETE FROM public.friendships WHERE id = v_row.id;
  RETURN jsonb_build_object('ok', true, 'status', 'declined');
END;
$$;

REVOKE ALL ON FUNCTION public.respond_friend_request(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.respond_friend_request(uuid, text) TO authenticated, service_role;

-- 8. RPC: Remove a friend or cancel a pending request (+ expire invites between them)
CREATE OR REPLACE FUNCTION public.remove_friend(p_target_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_low uuid;
  v_high uuid;
  v_deleted integer := 0;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_authenticated');
  END IF;
  IF p_target_user_id IS NULL OR p_target_user_id = v_uid THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_target');
  END IF;

  v_low := LEAST(v_uid, p_target_user_id);
  v_high := GREATEST(v_uid, p_target_user_id);

  DELETE FROM public.friendships
    WHERE user_low = v_low AND user_high = v_high;
  GET DIAGNOSTICS v_deleted = ROW_COUNT;

  UPDATE public.room_invites
    SET status = 'expired'
    WHERE status = 'pending'
      AND ((from_user_id = v_uid AND to_user_id = p_target_user_id)
        OR (from_user_id = p_target_user_id AND to_user_id = v_uid));

  IF v_deleted = 0 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'friendship_not_found');
  END IF;

  RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.remove_friend(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.remove_friend(uuid) TO authenticated, service_role;

-- 9. RPC: Invite an accepted friend into a waiting public or private room
CREATE OR REPLACE FUNCTION public.send_room_invite(p_room_code text, p_to_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_code text := upper(btrim(COALESCE(p_room_code, '')));
  v_room public.game_rooms%ROWTYPE;
  v_recent_count integer := 0;
  v_invite public.room_invites%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_authenticated');
  END IF;
  IF public._is_banned(v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;
  IF p_to_user_id IS NULL OR p_to_user_id = v_uid THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_target');
  END IF;
  IF public._is_banned(p_to_user_id) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'player_unavailable');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.friendships f
    WHERE f.user_low = LEAST(v_uid, p_to_user_id)
      AND f.user_high = GREATEST(v_uid, p_to_user_id)
      AND f.status = 'accepted'
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_friends');
  END IF;

  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;
  IF v_room.status <> 'waiting' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_unavailable');
  END IF;

  IF v_room.host_id <> v_uid AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_room.players) elem
    WHERE (elem->>'id')::uuid = v_uid
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_in_room');
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_room.players) elem
    WHERE (elem->>'id')::uuid = p_to_user_id
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_in_room');
  END IF;

  -- Expire stale pending invites for this room + target before inserting
  UPDATE public.room_invites
    SET status = 'expired'
    WHERE room_code = v_code
      AND to_user_id = p_to_user_id
      AND status = 'pending'
      AND expires_at <= v_now;

  IF EXISTS (
    SELECT 1 FROM public.room_invites
    WHERE room_code = v_code
      AND to_user_id = p_to_user_id
      AND status = 'pending'
      AND expires_at > v_now
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'already_invited');
  END IF;

  SELECT count(*) INTO v_recent_count
    FROM public.room_invites
    WHERE from_user_id = v_uid
      AND created_at > v_now - interval '2 minutes';
  IF v_recent_count >= 15 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'rate_limited');
  END IF;

  INSERT INTO public.room_invites (
    room_code, game_id, from_user_id, to_user_id, is_public, entry_cost, status, created_at, expires_at
  )
  VALUES (
    v_code, v_room.game_id, v_uid, p_to_user_id, COALESCE(v_room.is_public, true),
    COALESCE(v_room.entry_cost, 0), 'pending', v_now, v_now + interval '5 minutes'
  )
  RETURNING * INTO v_invite;

  RETURN jsonb_build_object('ok', true, 'invite', to_jsonb(v_invite));
END;
$$;

REVOKE ALL ON FUNCTION public.send_room_invite(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.send_room_invite(text, uuid) TO authenticated, service_role;

-- 10. RPC: Fetch active pending room invites addressed to the signed-in user
CREATE OR REPLACE FUNCTION public.get_my_room_invites()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_invites jsonb := '[]'::jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_authenticated');
  END IF;
  IF public._is_banned(v_uid) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'account_banned');
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'id', ri.id,
        'room_code', ri.room_code,
        'game_id', ri.game_id,
        'from_user_id', ri.from_user_id,
        'from_username', p.username,
        'is_public', r.is_public,
        'entry_cost', r.entry_cost,
        'time_control', r.state->>'timeControl',
        'grid_size', r.state->'gridSize',
        'max_players', r.state->'maxPlayers',
        'created_at', ri.created_at,
        'expires_at', ri.expires_at
      )
      ORDER BY ri.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_invites
  FROM public.room_invites ri
  JOIN public.game_rooms r ON r.code = ri.room_code
  JOIN public.profiles p ON p.id = ri.from_user_id
  WHERE ri.to_user_id = v_uid
    AND ri.status = 'pending'
    AND ri.expires_at > v_now
    AND r.status = 'waiting'
    AND NOT public._is_banned(ri.from_user_id);

  RETURN jsonb_build_object('ok', true, 'invites', v_invites);
END;
$$;

REVOKE ALL ON FUNCTION public.get_my_room_invites() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_room_invites() TO authenticated, service_role;

-- 11. RPC: Accept or decline a room invite
CREATE OR REPLACE FUNCTION public.respond_room_invite(p_invite_id uuid, p_action text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_action text := lower(btrim(COALESCE(p_action, '')));
  v_inv public.room_invites%ROWTYPE;
  v_room public.game_rooms%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_authenticated');
  END IF;
  IF p_invite_id IS NULL OR v_action NOT IN ('accept', 'decline') THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_action');
  END IF;

  SELECT * INTO v_inv
    FROM public.room_invites
    WHERE id = p_invite_id AND to_user_id = v_uid
    FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invite_not_found');
  END IF;
  IF v_inv.status <> 'pending' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invite_closed');
  END IF;

  IF v_action = 'decline' THEN
    UPDATE public.room_invites SET status = 'declined' WHERE id = v_inv.id;
    RETURN jsonb_build_object('ok', true, 'status', 'declined');
  END IF;

  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_inv.room_code;
  IF NOT FOUND OR v_room.status <> 'waiting' OR v_inv.expires_at <= v_now THEN
    UPDATE public.room_invites SET status = 'expired' WHERE id = v_inv.id;
    RETURN jsonb_build_object('ok', false, 'error', 'invite_expired');
  END IF;

  UPDATE public.room_invites SET status = 'accepted' WHERE id = v_inv.id;
  RETURN jsonb_build_object(
    'ok', true,
    'status', 'accepted',
    'room_code', v_inv.room_code,
    'game_id', v_inv.game_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.respond_room_invite(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.respond_room_invite(uuid, text) TO authenticated, service_role;

COMMIT;