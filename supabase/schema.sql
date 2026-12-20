-- ============================================================================
-- Gaming Arena — Complete Supabase Database Schema
-- Tables, RLS Policies, Realtime, Solo Economy RPCs, and Multiplayer RPCs
-- ============================================================================

BEGIN;

-- ============================================================================
-- 1. TABLES, CONSTRAINTS & INDEXES
-- ============================================================================

-- User profiles with unique usernames and server-synced coin wallet
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  username text UNIQUE NOT NULL CHECK (char_length(username) BETWEEN 3 AND 20),
  coins integer NOT NULL DEFAULT 1000,
  streak integer NOT NULL DEFAULT 0,
  best_streak integer NOT NULL DEFAULT 0,
  last_refill_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS profiles_username_lower_idx
  ON public.profiles (lower(username));

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_username_format_check;
ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_username_format_check
  CHECK (username ~ '^[a-zA-Z0-9_.-]+$') NOT VALID;

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_coins_range_check;
ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_coins_range_check
  CHECK (coins >= 0 AND coins <= 50000) NOT VALID;

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_streak_check;
ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_streak_check
  CHECK (streak >= 0 AND best_streak >= streak) NOT VALID;

-- Per-game leaderboard scores & difficulty-scaled trophies
CREATE TABLE IF NOT EXISTS public.leaderboard_scores (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  game_id text NOT NULL,
  trophies integer NOT NULL DEFAULT 0,
  wins integer NOT NULL DEFAULT 0,
  best_score integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, game_id)
);

-- Private table for server-issued match tickets (no direct client access)
CREATE TABLE IF NOT EXISTS public.game_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  game_id text NOT NULL,
  mode text NOT NULL DEFAULT 'default',
  entry_cost integer NOT NULL CHECK (entry_cost > 0),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'won', 'lost', 'abandoned')),
  score integer,
  payout integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz
);

CREATE INDEX IF NOT EXISTS game_tickets_user_game_status_idx
  ON public.game_tickets (user_id, game_id, status);

-- Real-time online multiplayer rooms (Chess, Dots & Boxes, Ludo)
CREATE TABLE IF NOT EXISTS public.game_rooms (
  code text PRIMARY KEY,
  game_id text NOT NULL,
  host_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  entry_cost integer NOT NULL DEFAULT 200,
  winner_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  is_public boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'waiting', -- 'waiting' | 'playing' | 'finished' | 'cancelled'
  players jsonb NOT NULL DEFAULT '[]'::jsonb,
  state jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.game_rooms
  DROP CONSTRAINT IF EXISTS game_rooms_game_id_check;
ALTER TABLE public.game_rooms
  ADD CONSTRAINT game_rooms_game_id_check
  CHECK (game_id IN ('chess', 'dots-and-boxes', 'ludo')) NOT VALID;

ALTER TABLE public.game_rooms
  DROP CONSTRAINT IF EXISTS game_rooms_status_check;
ALTER TABLE public.game_rooms
  ADD CONSTRAINT game_rooms_status_check
  CHECK (status IN ('waiting', 'playing', 'finished', 'cancelled')) NOT VALID;

CREATE INDEX IF NOT EXISTS game_rooms_lobby_idx
  ON public.game_rooms (game_id, status, updated_at DESC);

-- ============================================================================
-- 2. ROW LEVEL SECURITY (RLS), POLICIES, GRANTS & REALTIME
-- ============================================================================

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leaderboard_scores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.game_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.game_rooms ENABLE ROW LEVEL SECURITY;

-- Profiles: public read, writes strictly via SECURITY DEFINER RPCs
DROP POLICY IF EXISTS "Profiles are viewable by everyone" ON public.profiles;
DROP POLICY IF EXISTS "Users can insert their own profile" ON public.profiles;
DROP POLICY IF EXISTS "Users can update their own profile" ON public.profiles;

CREATE POLICY "Profiles are viewable by everyone"
  ON public.profiles FOR SELECT USING (true);

-- Leaderboard: public read, writes strictly via SECURITY DEFINER RPCs
DROP POLICY IF EXISTS "Leaderboards are viewable by everyone" ON public.leaderboard_scores;
DROP POLICY IF EXISTS "Users can insert their own scores" ON public.leaderboard_scores;
DROP POLICY IF EXISTS "Users can update their own scores" ON public.leaderboard_scores;

CREATE POLICY "Leaderboards are viewable by everyone"
  ON public.leaderboard_scores FOR SELECT USING (true);

-- Game rooms: authenticated read (private rooms restricted to participants), writes strictly via Edge Functions
DROP POLICY IF EXISTS "Rooms are viewable by authenticated users" ON public.game_rooms;
DROP POLICY IF EXISTS "Authenticated users can create rooms" ON public.game_rooms;
DROP POLICY IF EXISTS "Authenticated users can update rooms" ON public.game_rooms;

CREATE POLICY "Rooms are viewable by authenticated users"
  ON public.game_rooms
  FOR SELECT
  TO authenticated
  USING (
    is_public = true
    OR host_id = auth.uid()
    OR players @> jsonb_build_array(jsonb_build_object('id', auth.uid()::text))
  );

-- Table privileges (read-only for clients)
GRANT USAGE ON SCHEMA public TO anon, authenticated;

REVOKE ALL ON TABLE public.profiles, public.leaderboard_scores, public.game_rooms, public.game_tickets
  FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.profiles, public.leaderboard_scores
  TO anon, authenticated;

GRANT SELECT ON TABLE public.game_rooms
  TO authenticated;

-- Enable Realtime for online multiplayer rooms
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'game_rooms'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.game_rooms;
  END IF;
END;
$$;

-- ============================================================================
-- 3. CORE ECONOMY, PROFILE & SOLO GAME RPCs
-- ============================================================================

-- Single source of truth for entry fees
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
    WHEN 'dots-and-boxes' THEN 150
    WHEN 'chess' THEN 200
    WHEN 'ludo' THEN 200
    ELSE NULL
  END;
$$;

-- Single source of truth for trophy rewards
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
        WHEN COALESCE(p_score, 0) >= 250 THEN 15
        WHEN COALESCE(p_score, 0) >= 100 THEN 10
        ELSE 5
      END
    WHEN '2048' THEN
      CASE
        WHEN COALESCE(p_score, 0) >= 35000 THEN 15
        ELSE 10
      END
    WHEN 'minesweeper' THEN
      CASE lower(COALESCE(p_mode, 'easy'))
        WHEN 'hard' THEN 22
        WHEN 'medium' THEN 14
        ELSE 8
      END
    WHEN 'sudoku' THEN
      CASE lower(COALESCE(p_mode, 'easy'))
        WHEN 'hard' THEN 24
        WHEN 'daily' THEN 20
        WHEN 'medium' THEN 16
        ELSE 10
      END
    WHEN 'solitaire' THEN 12
    WHEN 'dots-and-boxes' THEN
      CASE lower(COALESCE(p_mode, 'bot_2p'))
        WHEN 'local_pvp' THEN 0
        WHEN 'online_pvp' THEN 28
        WHEN 'bot_4p' THEN 22
        WHEN 'bot_3p' THEN 18
        ELSE 15
      END
    WHEN 'chess' THEN
      CASE lower(COALESCE(p_mode, 'bot_easy'))
        WHEN 'local_pvp' THEN 0
        WHEN 'online_pvp' THEN 45
        WHEN 'bot_hard' THEN 40
        WHEN 'hard' THEN 40
        WHEN 'bot_medium' THEN 28
        WHEN 'medium' THEN 28
        ELSE 20
      END
    WHEN 'ludo' THEN
      CASE lower(COALESCE(p_mode, 'bot_2p'))
        WHEN 'local_pvp' THEN 0
        WHEN 'online_4p' THEN 48
        WHEN 'online_3p' THEN 42
        WHEN 'online_2p' THEN 38
        WHEN 'bot_4p' THEN 34
        WHEN 'bot_3p' THEN 26
        ELSE 20
      END
    ELSE 5
  END;
$$;

-- Create user profile (always starts at 1000 coins)
CREATE OR REPLACE FUNCTION public.create_profile(p_username text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_username text := btrim(COALESCE(p_username, ''));
  v_now timestamptz := now();
  v_profile public.profiles%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid;
  IF FOUND THEN
    RETURN jsonb_build_object(
      'id', v_profile.id,
      'username', v_profile.username,
      'coins', v_profile.coins,
      'streak', v_profile.streak,
      'best_streak', v_profile.best_streak,
      'last_refill_at', v_profile.last_refill_at,
      'server_now', v_now
    );
  END IF;

  IF char_length(v_username) < 3 OR char_length(v_username) > 20 THEN
    RAISE EXCEPTION 'Username must be 3 to 20 characters.' USING ERRCODE = '22023';
  END IF;

  IF v_username !~ '^[a-zA-Z0-9_.-]+$' THEN
    RAISE EXCEPTION 'Use only letters, numbers, dots, dashes, or underscores.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.profiles (id, username, coins, streak, best_streak, last_refill_at)
  VALUES (v_uid, v_username, 1000, 0, 0, v_now)
  RETURNING * INTO v_profile;

  RETURN jsonb_build_object(
    'id', v_profile.id,
    'username', v_profile.username,
    'coins', v_profile.coins,
    'streak', v_profile.streak,
    'best_streak', v_profile.best_streak,
    'last_refill_at', v_profile.last_refill_at,
    'server_now', v_now
  );
END;
$$;

-- Sync passive coin refill (+50 coins every 10 minutes up to 1000 cap)
CREATE OR REPLACE FUNCTION public.sync_wallet()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_max_coins constant integer := 1000;
  v_hard_max constant integer := 50000;
  v_refill_amount constant integer := 50;
  v_refill_secs constant bigint := 600;
  v_profile public.profiles%ROWTYPE;
  v_coins integer;
  v_last_refill timestamptz;
  v_elapsed_secs bigint;
  v_ticks bigint;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;

  v_coins := LEAST(v_hard_max, GREATEST(0, v_profile.coins));
  v_last_refill := COALESCE(v_profile.last_refill_at, v_now);

  IF v_coins >= v_max_coins THEN
    v_last_refill := v_now;
  ELSE
    v_elapsed_secs := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (v_now - v_last_refill)))::bigint);
    v_ticks := LEAST(v_elapsed_secs / v_refill_secs, 1000);
    IF v_ticks > 0 THEN
      v_coins := LEAST(v_max_coins, v_coins + (v_ticks * v_refill_amount)::integer);
      IF v_coins >= v_max_coins THEN
        v_last_refill := v_now;
      ELSE
        v_last_refill := v_last_refill + make_interval(secs => (v_ticks * v_refill_secs)::double precision);
      END IF;
    END IF;
  END IF;

  IF v_coins IS DISTINCT FROM v_profile.coins
     OR v_last_refill IS DISTINCT FROM v_profile.last_refill_at THEN
    UPDATE public.profiles
      SET coins = v_coins,
          last_refill_at = v_last_refill
      WHERE id = v_uid
      RETURNING * INTO v_profile;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'id', v_profile.id,
    'username', v_profile.username,
    'coins', v_profile.coins,
    'streak', v_profile.streak,
    'best_streak', v_profile.best_streak,
    'last_refill_at', v_profile.last_refill_at,
    'server_now', v_now
  );
END;
$$;

-- Start a solo / bot / local pass-and-play game session (charges entry fee & issues ticket)
DROP FUNCTION IF EXISTS public.start_game_session(text);

CREATE OR REPLACE FUNCTION public.start_game_session(
  p_game_id text,
  p_mode text DEFAULT 'default'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_max_coins constant integer := 1000;
  v_hard_max constant integer := 50000;
  v_refill_amount constant integer := 50;
  v_refill_secs constant bigint := 600;
  v_mode text := lower(btrim(COALESCE(p_mode, 'default')));
  v_valid_mode boolean;
  v_entry_cost integer;
  v_profile public.profiles%ROWTYPE;
  v_coins integer;
  v_last_refill timestamptz;
  v_elapsed_secs bigint;
  v_ticks bigint;
  v_was_full boolean;
  v_next_coins integer;
  v_next_last_refill timestamptz;
  v_ticket_id uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  IF v_mode = '' THEN
    v_mode := 'default';
  END IF;

  v_entry_cost := public.get_game_entry_cost(p_game_id);
  IF v_entry_cost IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_game');
  END IF;

  -- Reject online_* modes from client RPCs (reserved for server-side multiplayer functions)
  v_valid_mode := CASE p_game_id
    WHEN 'snake' THEN v_mode = 'default'
    WHEN '2048' THEN v_mode = 'default'
    WHEN 'solitaire' THEN v_mode = 'default'
    WHEN 'minesweeper' THEN v_mode IN ('default', 'easy', 'medium', 'hard')
    WHEN 'sudoku' THEN v_mode IN ('default', 'easy', 'medium', 'hard', 'daily')
    WHEN 'dots-and-boxes' THEN v_mode IN ('default', 'bot_2p', 'bot_3p', 'bot_4p', 'local_pvp')
    WHEN 'chess' THEN v_mode IN ('default', 'bot_easy', 'bot_medium', 'bot_hard', 'local_pvp')
    WHEN 'ludo' THEN v_mode IN ('default', 'bot_2p', 'bot_3p', 'bot_4p', 'local_pvp')
    ELSE false
  END;

  IF NOT v_valid_mode THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_mode');
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;

  -- Sync passive refill first
  v_coins := LEAST(v_hard_max, GREATEST(0, v_profile.coins));
  v_last_refill := COALESCE(v_profile.last_refill_at, v_now);

  IF v_coins >= v_max_coins THEN
    v_last_refill := v_now;
  ELSE
    v_elapsed_secs := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (v_now - v_last_refill)))::bigint);
    v_ticks := LEAST(v_elapsed_secs / v_refill_secs, 1000);
    IF v_ticks > 0 THEN
      v_coins := LEAST(v_max_coins, v_coins + (v_ticks * v_refill_amount)::integer);
      IF v_coins >= v_max_coins THEN
        v_last_refill := v_now;
      ELSE
        v_last_refill := v_last_refill + make_interval(secs => (v_ticks * v_refill_secs)::double precision);
      END IF;
    END IF;
  END IF;

  IF v_coins < v_entry_cost THEN
    IF v_coins IS DISTINCT FROM v_profile.coins
       OR v_last_refill IS DISTINCT FROM v_profile.last_refill_at THEN
      UPDATE public.profiles
        SET coins = v_coins, last_refill_at = v_last_refill
        WHERE id = v_uid;
    END IF;

    RETURN jsonb_build_object(
      'ok', false,
      'error', 'insufficient_coins',
      'entry_cost', v_entry_cost,
      'coins', v_coins,
      'streak', v_profile.streak,
      'best_streak', v_profile.best_streak,
      'last_refill_at', v_last_refill,
      'server_now', v_now
    );
  END IF;

  -- Close any prior unfinished ticket for this same game
  UPDATE public.game_tickets
    SET status = 'abandoned', settled_at = v_now
    WHERE user_id = v_uid AND game_id = p_game_id AND status = 'active';

  v_was_full := v_coins >= v_max_coins;
  v_next_coins := v_coins - v_entry_cost;
  v_next_last_refill := CASE
    WHEN v_was_full OR v_next_coins >= v_max_coins THEN v_now
    ELSE v_last_refill
  END;

  UPDATE public.profiles
    SET coins = v_next_coins,
        last_refill_at = v_next_last_refill
    WHERE id = v_uid
    RETURNING * INTO v_profile;

  INSERT INTO public.game_tickets (user_id, game_id, mode, entry_cost, status)
  VALUES (v_uid, p_game_id, v_mode, v_entry_cost, 'active')
  RETURNING id INTO v_ticket_id;

  RETURN jsonb_build_object(
    'ok', true,
    'ticket_id', v_ticket_id,
    'mode', v_mode,
    'entry_cost', v_entry_cost,
    'coins', v_profile.coins,
    'streak', v_profile.streak,
    'best_streak', v_profile.best_streak,
    'last_refill_at', v_profile.last_refill_at,
    'server_now', v_now
  );
END;
$$;

-- Finish a game session (single-use ticket payout, streak multiplier, trophy & leaderboard write)
CREATE OR REPLACE FUNCTION public.finish_game_session(
  p_ticket_id uuid,
  p_won boolean,
  p_score integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := now();
  v_max_coins constant integer := 1000;
  v_hard_max constant integer := 50000;
  v_refill_amount constant integer := 50;
  v_refill_secs constant bigint := 600;
  v_ticket public.game_tickets%ROWTYPE;
  v_profile public.profiles%ROWTYPE;
  v_coins integer;
  v_last_refill timestamptz;
  v_elapsed_secs bigint;
  v_ticks bigint;
  v_recent_wins integer;
  v_next_streak integer;
  v_multiplier numeric;
  v_payout integer := 0;
  v_trophies integer := 0;
  v_safe_score integer := NULL;
  v_next_coins integer;
  v_next_last_refill timestamptz;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not authenticated' USING ERRCODE = '42501';
  END IF;

  IF p_ticket_id IS NULL THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_ticket');
  END IF;

  SELECT * INTO v_ticket
    FROM public.game_tickets
    WHERE id = p_ticket_id AND user_id = v_uid
    FOR UPDATE;

  IF NOT FOUND OR v_ticket.status <> 'active' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_or_used_ticket');
  END IF;

  IF p_won AND v_ticket.mode <> 'local_pvp' THEN
    IF v_now - v_ticket.created_at < interval '2 seconds' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'too_fast');
    END IF;

    SELECT count(*) INTO v_recent_wins
      FROM public.game_tickets
      WHERE user_id = v_uid
        AND status = 'won'
        AND mode <> 'local_pvp'
        AND settled_at > v_now - interval '1 minute';

    IF v_recent_wins >= 6 THEN
      RETURN jsonb_build_object('ok', false, 'error', 'rate_limited');
    END IF;
  END IF;

  IF p_score IS NOT NULL AND p_score >= 0 THEN
    v_safe_score := CASE v_ticket.game_id
      WHEN 'snake' THEN LEAST(p_score, 10000)
      WHEN '2048' THEN LEAST(p_score, 500000)
      ELSE LEAST(p_score, 100000)
    END;
  END IF;

  SELECT * INTO v_profile FROM public.profiles WHERE id = v_uid FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;

  -- Sync passive refill before settling
  v_coins := LEAST(v_hard_max, GREATEST(0, v_profile.coins));
  v_last_refill := COALESCE(v_profile.last_refill_at, v_now);

  IF v_coins >= v_max_coins THEN
    v_last_refill := v_now;
  ELSE
    v_elapsed_secs := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (v_now - v_last_refill)))::bigint);
    v_ticks := LEAST(v_elapsed_secs / v_refill_secs, 1000);
    IF v_ticks > 0 THEN
      v_coins := LEAST(v_max_coins, v_coins + (v_ticks * v_refill_amount)::integer);
      IF v_coins >= v_max_coins THEN
        v_last_refill := v_now;
      ELSE
        v_last_refill := v_last_refill + make_interval(secs => (v_ticks * v_refill_secs)::double precision);
      END IF;
    END IF;
  END IF;

  IF v_ticket.mode = 'local_pvp' THEN
    -- Local Pass & Play: no trophies, no leaderboard win, no streak change; 1.00x refund on finish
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
    v_next_last_refill := CASE WHEN v_next_coins >= v_max_coins THEN v_now ELSE v_last_refill END;

    UPDATE public.profiles
      SET coins = v_next_coins,
          last_refill_at = v_next_last_refill
      WHERE id = v_uid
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
      WHERE id = v_uid
      RETURNING * INTO v_profile;

    UPDATE public.game_tickets
      SET status = 'won',
          score = v_safe_score,
          payout = v_payout,
          settled_at = v_now
      WHERE id = v_ticket.id;

    INSERT INTO public.leaderboard_scores (user_id, game_id, wins, trophies, best_score, updated_at)
    VALUES (v_uid, v_ticket.game_id, 1, v_trophies, COALESCE(v_safe_score, 0), v_now)
    ON CONFLICT (user_id, game_id) DO UPDATE SET
      wins = public.leaderboard_scores.wins + 1,
      trophies = public.leaderboard_scores.trophies + v_trophies,
      best_score = GREATEST(public.leaderboard_scores.best_score, EXCLUDED.best_score),
      updated_at = v_now;
  ELSE
    v_multiplier := 0;

    UPDATE public.profiles
      SET coins = v_coins,
          last_refill_at = v_last_refill,
          streak = 0
      WHERE id = v_uid
      RETURNING * INTO v_profile;

    UPDATE public.game_tickets
      SET status = 'lost',
          score = v_safe_score,
          payout = 0,
          settled_at = v_now
      WHERE id = v_ticket.id;

    IF v_safe_score IS NOT NULL AND v_safe_score > 0 THEN
      INSERT INTO public.leaderboard_scores (user_id, game_id, wins, trophies, best_score, updated_at)
      VALUES (v_uid, v_ticket.game_id, 0, 0, v_safe_score, v_now)
      ON CONFLICT (user_id, game_id) DO UPDATE SET
        best_score = GREATEST(public.leaderboard_scores.best_score, EXCLUDED.best_score),
        updated_at = v_now;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'mode', v_ticket.mode,
    'payout', v_payout,
    'multiplier', v_multiplier,
    'trophies', v_trophies,
    'coins', v_profile.coins,
    'streak', v_profile.streak,
    'best_streak', v_profile.best_streak,
    'last_refill_at', v_profile.last_refill_at,
    'server_now', v_now
  );
END;
$$;

-- ============================================================================
-- 4. ONLINE MULTIPLAYER RPCs — CHESS (service_role only)
-- ============================================================================

CREATE OR REPLACE FUNCTION public._settle_chess_room_internal(
  p_room public.game_rooms,
  p_next_state jsonb,
  p_winner_id uuid,
  p_is_draw boolean,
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
  v_refill_amount constant integer := 50;
  v_refill_secs constant bigint := 600;
  v_p1_id uuid := (p_room.players->0->>'id')::uuid;
  v_p2_id uuid := (p_room.players->1->>'id')::uuid;
  v_first_id uuid := LEAST(v_p1_id, v_p2_id);
  v_second_id uuid := GREATEST(v_p1_id, v_p2_id);
  v_prof public.profiles%ROWTYPE;
  v_w_prof public.profiles%ROWTYPE;
  v_l_prof public.profiles%ROWTYPE;
  v_coins integer;
  v_last_refill timestamptz;
  v_elapsed_secs bigint;
  v_ticks bigint;
  v_loser_id uuid;
  v_next_streak integer;
  v_mult numeric;
  v_payout integer;
  v_trophies integer;
  v_next_coins integer;
  v_next_refill timestamptz;
  v_settlement jsonb;
  v_updated public.game_rooms%ROWTYPE;
BEGIN
  IF p_is_draw THEN
    IF p_winner_id IS NOT NULL THEN
      RAISE EXCEPTION 'Draw cannot have a winner';
    END IF;
  ELSE
    IF p_winner_id IS NULL OR (p_winner_id <> v_p1_id AND p_winner_id <> v_p2_id) THEN
      RAISE EXCEPTION 'Invalid winner id';
    END IF;
    v_loser_id := CASE WHEN p_winner_id = v_p1_id THEN v_p2_id ELSE v_p1_id END;
  END IF;

  -- Lock both profiles in deterministic UUID order to prevent deadlocks
  PERFORM id FROM public.profiles WHERE id = v_first_id FOR UPDATE;
  IF v_second_id <> v_first_id THEN
    PERFORM id FROM public.profiles WHERE id = v_second_id FOR UPDATE;
  END IF;

  IF p_is_draw THEN
    FOR v_prof IN
      SELECT * FROM public.profiles WHERE id IN (v_first_id, v_second_id) ORDER BY id
    LOOP
      v_coins := LEAST(v_hard_max, GREATEST(0, v_prof.coins));
      v_last_refill := COALESCE(v_prof.last_refill_at, p_now);

      IF v_coins < v_max_coins THEN
        v_elapsed_secs := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (p_now - v_last_refill)))::bigint);
        v_ticks := LEAST(v_elapsed_secs / v_refill_secs, 1000);
        IF v_ticks > 0 THEN
          v_coins := LEAST(v_max_coins, v_coins + (v_ticks * v_refill_amount)::integer);
          v_last_refill := CASE
            WHEN v_coins >= v_max_coins THEN p_now
            ELSE v_last_refill + make_interval(secs => (v_ticks * v_refill_secs)::double precision)
          END;
        END IF;
      ELSE
        v_last_refill := p_now;
      END IF;

      v_next_coins := LEAST(v_hard_max, v_coins + p_room.entry_cost);
      v_next_refill := CASE WHEN v_next_coins >= v_max_coins THEN p_now ELSE v_last_refill END;

      UPDATE public.profiles
        SET coins = v_next_coins, last_refill_at = v_next_refill
        WHERE id = v_prof.id;
    END LOOP;

    v_settlement := jsonb_build_object(
      'type', 'draw',
      'refund', p_room.entry_cost,
      'trophies', 0
    );
  ELSE
    SELECT * INTO v_w_prof FROM public.profiles WHERE id = p_winner_id;
    v_coins := LEAST(v_hard_max, GREATEST(0, v_w_prof.coins));
    v_last_refill := COALESCE(v_w_prof.last_refill_at, p_now);

    IF v_coins < v_max_coins THEN
      v_elapsed_secs := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (p_now - v_last_refill)))::bigint);
      v_ticks := LEAST(v_elapsed_secs / v_refill_secs, 1000);
      IF v_ticks > 0 THEN
        v_coins := LEAST(v_max_coins, v_coins + (v_ticks * v_refill_amount)::integer);
        v_last_refill := CASE
          WHEN v_coins >= v_max_coins THEN p_now
          ELSE v_last_refill + make_interval(secs => (v_ticks * v_refill_secs)::double precision)
        END;
      END IF;
    ELSE
      v_last_refill := p_now;
    END IF;

    v_next_streak := v_w_prof.streak + 1;
    v_mult := CASE
      WHEN v_next_streak <= 1 THEN 1.0
      ELSE LEAST(2.0, 1.0 + (v_next_streak - 1) * 0.25)
    END;
    v_payout := ROUND((p_room.entry_cost * v_mult)::numeric)::integer;
    v_next_coins := LEAST(v_hard_max, v_coins + v_payout);
    v_next_refill := CASE WHEN v_next_coins >= v_max_coins THEN p_now ELSE v_last_refill END;
    v_trophies := public.get_game_trophies('chess', 'online_pvp', NULL);

    UPDATE public.profiles
      SET coins = v_next_coins,
          last_refill_at = v_next_refill,
          streak = v_next_streak,
          best_streak = GREATEST(best_streak, v_next_streak)
      WHERE id = p_winner_id;

    INSERT INTO public.leaderboard_scores (user_id, game_id, wins, trophies, best_score, updated_at)
    VALUES (p_winner_id, 'chess', 1, v_trophies, 0, p_now)
    ON CONFLICT (user_id, game_id) DO UPDATE SET
      wins = public.leaderboard_scores.wins + 1,
      trophies = public.leaderboard_scores.trophies + v_trophies,
      updated_at = p_now;

    SELECT * INTO v_l_prof FROM public.profiles WHERE id = v_loser_id;
    v_coins := LEAST(v_hard_max, GREATEST(0, v_l_prof.coins));
    v_last_refill := COALESCE(v_l_prof.last_refill_at, p_now);

    IF v_coins < v_max_coins THEN
      v_elapsed_secs := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (p_now - v_last_refill)))::bigint);
      v_ticks := LEAST(v_elapsed_secs / v_refill_secs, 1000);
      IF v_ticks > 0 THEN
        v_coins := LEAST(v_max_coins, v_coins + (v_ticks * v_refill_amount)::integer);
        v_last_refill := CASE
          WHEN v_coins >= v_max_coins THEN p_now
          ELSE v_last_refill + make_interval(secs => (v_ticks * v_refill_secs)::double precision)
        END;
      END IF;
    ELSE
      v_last_refill := p_now;
    END IF;

    UPDATE public.profiles
      SET coins = v_coins,
          last_refill_at = v_last_refill,
          streak = 0
      WHERE id = v_loser_id;

    v_settlement := jsonb_build_object(
      'type', 'win',
      'winnerId', p_winner_id,
      'loserId', v_loser_id,
      'payout', v_payout,
      'multiplier', v_mult,
      'streak', v_next_streak,
      'trophies', v_trophies
    );
  END IF;

  UPDATE public.game_rooms
    SET status = 'finished',
        winner_id = p_winner_id,
        state = p_next_state || jsonb_build_object('result', p_result, 'settlement', v_settlement),
        updated_at = p_now
    WHERE code = p_room.code
    RETURNING * INTO v_updated;

  RETURN v_updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.online_create_chess_room(
  p_user_id uuid,
  p_is_public boolean DEFAULT true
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
  v_refill_amount constant integer := 50;
  v_refill_secs constant bigint := 600;
  v_cost constant integer := public.get_game_entry_cost('chess');
  v_chars constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_prof public.profiles%ROWTYPE;
  v_coins integer;
  v_last_refill timestamptz;
  v_elapsed_secs bigint;
  v_ticks bigint;
  v_code text;
  v_i integer;
  v_try integer;
  v_room public.game_rooms%ROWTYPE;
BEGIN
  SELECT * INTO v_prof FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;

  v_coins := LEAST(v_hard_max, GREATEST(0, v_prof.coins));
  v_last_refill := COALESCE(v_prof.last_refill_at, v_now);
  IF v_coins < v_max_coins THEN
    v_elapsed_secs := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (v_now - v_last_refill)))::bigint);
    v_ticks := LEAST(v_elapsed_secs / v_refill_secs, 1000);
    IF v_ticks > 0 THEN
      v_coins := LEAST(v_max_coins, v_coins + (v_ticks * v_refill_amount)::integer);
      v_last_refill := CASE
        WHEN v_coins >= v_max_coins THEN v_now
        ELSE v_last_refill + make_interval(secs => (v_ticks * v_refill_secs)::double precision)
      END;
      UPDATE public.profiles SET coins = v_coins, last_refill_at = v_last_refill WHERE id = p_user_id;
    END IF;
  END IF;

  IF v_coins < v_cost THEN
    RETURN jsonb_build_object('ok', false, 'error', 'insufficient_coins', 'entry_cost', v_cost, 'coins', v_coins);
  END IF;

  UPDATE public.game_rooms
    SET status = 'cancelled', updated_at = v_now
    WHERE host_id = p_user_id AND game_id = 'chess' AND status = 'waiting';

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
        v_code,
        'chess',
        p_user_id,
        v_cost,
        COALESCE(p_is_public, true),
        'waiting',
        jsonb_build_array(jsonb_build_object('id', v_prof.id::text, 'username', v_prof.username, 'color', null)),
        jsonb_build_object(
          'fen', 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
          'turn', 'w',
          'ply', 0,
          'history', '[]'::jsonb,
          'lastMove', null,
          'turnStartedAt', null,
          'result', null,
          'settlement', null
        ),
        v_now
      )
      RETURNING * INTO v_room;

      RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
    EXCEPTION WHEN unique_violation THEN
      -- retry
    END;
  END LOOP;

  RETURN jsonb_build_object('ok', false, 'error', 'code_generation_failed');
END;
$$;

CREATE OR REPLACE FUNCTION public.online_cancel_chess_room(
  p_code text,
  p_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_code text := upper(btrim(COALESCE(p_code, '')));
  v_room public.game_rooms%ROWTYPE;
BEGIN
  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND OR v_room.game_id <> 'chess' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;
  IF v_room.host_id <> p_user_id THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_host');
  END IF;
  IF v_room.status <> 'waiting' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_waiting');
  END IF;

  UPDATE public.game_rooms
    SET status = 'cancelled', updated_at = now()
    WHERE code = v_code
    RETURNING * INTO v_room;

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

CREATE OR REPLACE FUNCTION public.online_join_chess_room(
  p_code text,
  p_user_id uuid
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
  v_refill_amount constant integer := 50;
  v_refill_secs constant bigint := 600;
  v_code text := upper(btrim(COALESCE(p_code, '')));
  v_room public.game_rooms%ROWTYPE;
  v_first_id uuid;
  v_second_id uuid;
  v_host public.profiles%ROWTYPE;
  v_joiner public.profiles%ROWTYPE;
  v_host_coins integer;
  v_host_refill timestamptz;
  v_join_coins integer;
  v_join_refill timestamptz;
  v_elapsed_secs bigint;
  v_ticks bigint;
  v_host_is_white boolean;
  v_players jsonb;
  v_state jsonb;
BEGIN
  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND OR v_room.game_id <> 'chess' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;
  IF v_room.status <> 'waiting' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_unavailable');
  END IF;
  IF v_room.host_id = p_user_id THEN
    RETURN jsonb_build_object('ok', false, 'error', 'cannot_join_own_room');
  END IF;
  IF jsonb_array_length(v_room.players) <> 1 THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_full');
  END IF;

  v_first_id := LEAST(v_room.host_id, p_user_id);
  v_second_id := GREATEST(v_room.host_id, p_user_id);
  PERFORM id FROM public.profiles WHERE id = v_first_id FOR UPDATE;
  PERFORM id FROM public.profiles WHERE id = v_second_id FOR UPDATE;

  SELECT * INTO v_host FROM public.profiles WHERE id = v_room.host_id;
  SELECT * INTO v_joiner FROM public.profiles WHERE id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;

  v_host_coins := LEAST(v_hard_max, GREATEST(0, v_host.coins));
  v_host_refill := COALESCE(v_host.last_refill_at, v_now);
  IF v_host_coins < v_max_coins THEN
    v_elapsed_secs := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (v_now - v_host_refill)))::bigint);
    v_ticks := LEAST(v_elapsed_secs / v_refill_secs, 1000);
    IF v_ticks > 0 THEN
      v_host_coins := LEAST(v_max_coins, v_host_coins + (v_ticks * v_refill_amount)::integer);
      v_host_refill := CASE
        WHEN v_host_coins >= v_max_coins THEN v_now
        ELSE v_host_refill + make_interval(secs => (v_ticks * v_refill_secs)::double precision)
      END;
    END IF;
  ELSE
    v_host_refill := v_now;
  END IF;

  v_join_coins := LEAST(v_hard_max, GREATEST(0, v_joiner.coins));
  v_join_refill := COALESCE(v_joiner.last_refill_at, v_now);
  IF v_join_coins < v_max_coins THEN
    v_elapsed_secs := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (v_now - v_join_refill)))::bigint);
    v_ticks := LEAST(v_elapsed_secs / v_refill_secs, 1000);
    IF v_ticks > 0 THEN
      v_join_coins := LEAST(v_max_coins, v_join_coins + (v_ticks * v_refill_amount)::integer);
      v_join_refill := CASE
        WHEN v_join_coins >= v_max_coins THEN v_now
        ELSE v_join_refill + make_interval(secs => (v_ticks * v_refill_secs)::double precision)
      END;
    END IF;
  ELSE
    v_join_refill := v_now;
  END IF;

  IF v_host_coins < v_room.entry_cost THEN
    UPDATE public.profiles SET coins = v_host_coins, last_refill_at = v_host_refill WHERE id = v_host.id;
    UPDATE public.profiles SET coins = v_join_coins, last_refill_at = v_join_refill WHERE id = v_joiner.id;
    RETURN jsonb_build_object('ok', false, 'error', 'host_insufficient_coins');
  END IF;

  IF v_join_coins < v_room.entry_cost THEN
    UPDATE public.profiles SET coins = v_host_coins, last_refill_at = v_host_refill WHERE id = v_host.id;
    UPDATE public.profiles SET coins = v_join_coins, last_refill_at = v_join_refill WHERE id = v_joiner.id;
    RETURN jsonb_build_object('ok', false, 'error', 'insufficient_coins', 'entry_cost', v_room.entry_cost, 'coins', v_join_coins);
  END IF;

  UPDATE public.profiles
    SET coins = v_host_coins - v_room.entry_cost,
        last_refill_at = CASE WHEN v_host_coins >= v_max_coins OR (v_host_coins - v_room.entry_cost) >= v_max_coins THEN v_now ELSE v_host_refill END
    WHERE id = v_host.id;

  UPDATE public.profiles
    SET coins = v_join_coins - v_room.entry_cost,
        last_refill_at = CASE WHEN v_join_coins >= v_max_coins OR (v_join_coins - v_room.entry_cost) >= v_max_coins THEN v_now ELSE v_join_refill END
    WHERE id = v_joiner.id;

  v_host_is_white := random() < 0.5;
  v_players := jsonb_build_array(
    jsonb_build_object('id', v_host.id::text, 'username', v_host.username, 'color', CASE WHEN v_host_is_white THEN 'w' ELSE 'b' END),
    jsonb_build_object('id', v_joiner.id::text, 'username', v_joiner.username, 'color', CASE WHEN v_host_is_white THEN 'b' ELSE 'w' END)
  );

  v_state := jsonb_build_object(
    'fen', 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
    'turn', 'w',
    'ply', 0,
    'history', '[]'::jsonb,
    'lastMove', null,
    'turnStartedAt', v_now,
    'result', null,
    'settlement', null
  );

  UPDATE public.game_rooms
    SET status = 'playing',
        players = v_players,
        state = v_state,
        updated_at = v_now
    WHERE code = v_code
    RETURNING * INTO v_room;

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

CREATE OR REPLACE FUNCTION public.online_record_chess_move(
  p_code text,
  p_expected_ply integer,
  p_next_state jsonb,
  p_winner_id uuid DEFAULT NULL,
  p_is_draw boolean DEFAULT false,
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
  v_current_ply integer;
  v_state_with_time jsonb;
BEGIN
  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND OR v_room.game_id <> 'chess' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;
  IF v_room.status <> 'playing' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'match_not_active');
  END IF;

  v_current_ply := COALESCE((v_room.state->>'ply')::integer, 0);
  IF v_current_ply <> p_expected_ply THEN
    RETURN jsonb_build_object('ok', false, 'error', 'stale_state');
  END IF;

  v_state_with_time := p_next_state || jsonb_build_object('turnStartedAt', v_now);

  IF p_result IS NOT NULL THEN
    v_room := public._settle_chess_room_internal(v_room, v_state_with_time, p_winner_id, p_is_draw, p_result, v_now);
    RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
  END IF;

  UPDATE public.game_rooms
    SET state = v_state_with_time,
        updated_at = v_now
    WHERE code = v_code
    RETURNING * INTO v_room;

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

CREATE OR REPLACE FUNCTION public.online_finish_chess_room(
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
  v_p1 jsonb;
  v_p2 jsonb;
  v_caller jsonb;
  v_opp jsonb;
  v_turn_started timestamptz;
  v_reason text;
  v_winner_id uuid;
  v_result jsonb;
BEGIN
  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND OR v_room.game_id <> 'chess' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;
  IF v_room.status <> 'playing' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'match_not_active');
  END IF;

  v_p1 := v_room.players->0;
  v_p2 := v_room.players->1;
  IF (v_p1->>'id')::uuid = p_user_id THEN
    v_caller := v_p1;
    v_opp := v_p2;
  ELSIF (v_p2->>'id')::uuid = p_user_id THEN
    v_caller := v_p2;
    v_opp := v_p1;
  ELSE
    RETURN jsonb_build_object('ok', false, 'error', 'not_a_player');
  END IF;

  IF p_action = 'resign' THEN
    v_winner_id := (v_opp->>'id')::uuid;
    v_reason := '@' || (v_caller->>'username') || ' RESIGNED \u2014 @' || (v_opp->>'username') || ' WINS!';
    v_reason := replace(v_reason, '\u2014', chr(8212));
  ELSIF p_action = 'claim_timeout' THEN
    IF (v_room.state->>'turn') = (v_caller->>'color') THEN
      RETURN jsonb_build_object('ok', false, 'error', 'not_opponent_turn');
    END IF;
    v_turn_started := COALESCE((v_room.state->>'turnStartedAt')::timestamptz, v_room.updated_at);
    IF v_now - v_turn_started < interval '180 seconds' THEN
      RETURN jsonb_build_object('ok', false, 'error', 'timeout_not_reached');
    END IF;
    v_winner_id := (v_caller->>'id')::uuid;
    v_reason := '@' || (v_opp->>'username') || ' TIMED OUT ' || chr(8212) || ' @' || (v_caller->>'username') || ' WINS!';
  ELSE
    RETURN jsonb_build_object('ok', false, 'error', 'invalid_action');
  END IF;

  v_result := jsonb_build_object(
    'isOver', true,
    'winner', CASE WHEN v_winner_id = (v_p1->>'id')::uuid THEN v_p1->>'color' ELSE v_p2->>'color' END,
    'reason', v_reason
  );

  v_room := public._settle_chess_room_internal(v_room, v_room.state, v_winner_id, false, v_result, v_now);
  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

-- ============================================================================
-- 5. ONLINE MULTIPLAYER RPCs — DOTS & BOXES (service_role only)
-- ============================================================================

CREATE OR REPLACE FUNCTION public._settle_dots_room_internal(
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
  v_refill_amount constant integer := 50;
  v_refill_secs constant bigint := 600;
  v_player_ids uuid[];
  v_pid uuid;
  v_prof public.profiles%ROWTYPE;
  v_coins integer;
  v_last_refill timestamptz;
  v_elapsed_secs bigint;
  v_ticks bigint;
  v_next_streak integer;
  v_mult numeric;
  v_payout integer;
  v_trophies integer;
  v_next_coins integer;
  v_next_refill timestamptz;
  v_settlement jsonb;
  v_updated public.game_rooms%ROWTYPE;
BEGIN
  SELECT array_agg((elem->>'id')::uuid ORDER BY (elem->>'id')::uuid)
    INTO v_player_ids
    FROM jsonb_array_elements(p_room.players) AS elem;

  PERFORM id FROM public.profiles WHERE id = ANY(v_player_ids) ORDER BY id FOR UPDATE;

  IF p_is_tie THEN
    FOREACH v_pid IN ARRAY v_player_ids LOOP
      SELECT * INTO v_prof FROM public.profiles WHERE id = v_pid;
      v_coins := LEAST(v_hard_max, GREATEST(0, v_prof.coins));
      v_last_refill := COALESCE(v_prof.last_refill_at, p_now);

      IF v_coins < v_max_coins THEN
        v_elapsed_secs := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (p_now - v_last_refill)))::bigint);
        v_ticks := LEAST(v_elapsed_secs / v_refill_secs, 1000);
        IF v_ticks > 0 THEN
          v_coins := LEAST(v_max_coins, v_coins + (v_ticks * v_refill_amount)::integer);
          v_last_refill := CASE
            WHEN v_coins >= v_max_coins THEN p_now
            ELSE v_last_refill + make_interval(secs => (v_ticks * v_refill_secs)::double precision)
          END;
        END IF;
      ELSE
        v_last_refill := p_now;
      END IF;

      v_next_coins := LEAST(v_hard_max, v_coins + p_room.entry_cost);
      v_next_refill := CASE WHEN v_next_coins >= v_max_coins THEN p_now ELSE v_last_refill END;

      UPDATE public.profiles
        SET coins = v_next_coins, last_refill_at = v_next_refill
        WHERE id = v_pid;
    END LOOP;

    v_settlement := jsonb_build_object(
      'type', 'tie',
      'refund', p_room.entry_cost,
      'trophies', 0
    );
  ELSE
    SELECT * INTO v_prof FROM public.profiles WHERE id = p_winner_id;
    v_coins := LEAST(v_hard_max, GREATEST(0, v_prof.coins));
    v_last_refill := COALESCE(v_prof.last_refill_at, p_now);

    IF v_coins < v_max_coins THEN
      v_elapsed_secs := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (p_now - v_last_refill)))::bigint);
      v_ticks := LEAST(v_elapsed_secs / v_refill_secs, 1000);
      IF v_ticks > 0 THEN
        v_coins := LEAST(v_max_coins, v_coins + (v_ticks * v_refill_amount)::integer);
        v_last_refill := CASE
          WHEN v_coins >= v_max_coins THEN p_now
          ELSE v_last_refill + make_interval(secs => (v_ticks * v_refill_secs)::double precision)
        END;
      END IF;
    ELSE
      v_last_refill := p_now;
    END IF;

    v_next_streak := v_prof.streak + 1;
    v_mult := CASE
      WHEN v_next_streak <= 1 THEN 1.0
      ELSE LEAST(2.0, 1.0 + (v_next_streak - 1) * 0.25)
    END;
    v_payout := ROUND((p_room.entry_cost * v_mult)::numeric)::integer;
    v_next_coins := LEAST(v_hard_max, v_coins + v_payout);
    v_next_refill := CASE WHEN v_next_coins >= v_max_coins THEN p_now ELSE v_last_refill END;
    v_trophies := public.get_game_trophies('dots-and-boxes', 'online_pvp', NULL);

    UPDATE public.profiles
      SET coins = v_next_coins,
          last_refill_at = v_next_refill,
          streak = v_next_streak,
          best_streak = GREATEST(best_streak, v_next_streak)
      WHERE id = p_winner_id;

    INSERT INTO public.leaderboard_scores (user_id, game_id, wins, trophies, best_score, updated_at)
    VALUES (p_winner_id, 'dots-and-boxes', 1, v_trophies, 0, p_now)
    ON CONFLICT (user_id, game_id) DO UPDATE SET
      wins = public.leaderboard_scores.wins + 1,
      trophies = public.leaderboard_scores.trophies + v_trophies,
      updated_at = p_now;

    FOREACH v_pid IN ARRAY v_player_ids LOOP
      IF v_pid <> p_winner_id THEN
        UPDATE public.profiles SET streak = 0 WHERE id = v_pid;
      END IF;
    END LOOP;

    v_settlement := jsonb_build_object(
      'type', 'win',
      'winnerId', p_winner_id,
      'payout', v_payout,
      'multiplier', v_mult,
      'streak', v_next_streak,
      'trophies', v_trophies
    );
  END IF;

  UPDATE public.game_rooms
    SET status = 'finished',
        winner_id = p_winner_id,
        state = p_next_state || jsonb_build_object('result', p_result, 'settlement', v_settlement),
        updated_at = p_now
    WHERE code = p_room.code
    RETURNING * INTO v_updated;

  RETURN v_updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.online_create_dots_room(
  p_user_id uuid,
  p_is_public boolean DEFAULT true,
  p_grid_size integer DEFAULT 5
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_cost constant integer := public.get_game_entry_cost('dots-and-boxes');
  v_size integer := CASE WHEN p_grid_size IN (5, 7, 9) THEN p_grid_size ELSE 5 END;
  v_chars constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_prof public.profiles%ROWTYPE;
  v_code text;
  v_i integer;
  v_try integer;
  v_h jsonb;
  v_v jsonb;
  v_b jsonb;
  v_room public.game_rooms%ROWTYPE;
BEGIN
  SELECT * INTO v_prof FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;
  IF v_prof.coins < v_cost THEN
    RETURN jsonb_build_object('ok', false, 'error', 'insufficient_coins', 'entry_cost', v_cost, 'coins', v_prof.coins);
  END IF;

  UPDATE public.game_rooms
    SET status = 'cancelled', updated_at = v_now
    WHERE host_id = p_user_id AND game_id = 'dots-and-boxes' AND status = 'waiting';

  SELECT jsonb_agg(arr) INTO v_h
    FROM (SELECT (SELECT jsonb_agg(NULL::int) FROM generate_series(1, v_size)) AS arr FROM generate_series(1, v_size + 1)) s;
  SELECT jsonb_agg(arr) INTO v_v
    FROM (SELECT (SELECT jsonb_agg(NULL::int) FROM generate_series(1, v_size + 1)) AS arr FROM generate_series(1, v_size)) s;
  SELECT jsonb_agg(arr) INTO v_b
    FROM (SELECT (SELECT jsonb_agg(NULL::int) FROM generate_series(1, v_size)) AS arr FROM generate_series(1, v_size)) s;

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
        v_code,
        'dots-and-boxes',
        p_user_id,
        v_cost,
        COALESCE(p_is_public, true),
        'waiting',
        jsonb_build_array(jsonb_build_object('id', v_prof.id::text, 'username', v_prof.username, 'color', '#ec4899', 'score', 0)),
        jsonb_build_object(
          'gridSize', v_size,
          'board', jsonb_build_object('hLines', v_h, 'vLines', v_v, 'boxes', v_b),
          'turnIdx', 0,
          'moveCount', 0,
          'turnStartedAt', null,
          'result', null,
          'settlement', null
        ),
        v_now
      )
      RETURNING * INTO v_room;

      RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
    EXCEPTION WHEN unique_violation THEN
      -- retry
    END;
  END LOOP;

  RETURN jsonb_build_object('ok', false, 'error', 'code_generation_failed');
END;
$$;

CREATE OR REPLACE FUNCTION public.online_cancel_dots_room(
  p_code text,
  p_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_code text := upper(btrim(COALESCE(p_code, '')));
  v_room public.game_rooms%ROWTYPE;
BEGIN
  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND OR v_room.game_id <> 'dots-and-boxes' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;
  IF v_room.host_id <> p_user_id THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_host');
  END IF;
  IF v_room.status <> 'waiting' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_waiting');
  END IF;

  UPDATE public.game_rooms
    SET status = 'cancelled', updated_at = now()
    WHERE code = v_code
    RETURNING * INTO v_room;

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

CREATE OR REPLACE FUNCTION public.online_join_dots_room(
  p_code text,
  p_user_id uuid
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
  v_first_id uuid;
  v_second_id uuid;
  v_host public.profiles%ROWTYPE;
  v_joiner public.profiles%ROWTYPE;
  v_players jsonb;
BEGIN
  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND OR v_room.game_id <> 'dots-and-boxes' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;
  IF v_room.status <> 'waiting' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_unavailable');
  END IF;
  IF v_room.host_id = p_user_id THEN
    RETURN jsonb_build_object('ok', false, 'error', 'cannot_join_own_room');
  END IF;

  v_first_id := LEAST(v_room.host_id, p_user_id);
  v_second_id := GREATEST(v_room.host_id, p_user_id);
  PERFORM id FROM public.profiles WHERE id = v_first_id FOR UPDATE;
  PERFORM id FROM public.profiles WHERE id = v_second_id FOR UPDATE;

  SELECT * INTO v_host FROM public.profiles WHERE id = v_room.host_id;
  SELECT * INTO v_joiner FROM public.profiles WHERE id = p_user_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;
  IF v_host.coins < v_room.entry_cost THEN
    RETURN jsonb_build_object('ok', false, 'error', 'host_insufficient_coins');
  END IF;
  IF v_joiner.coins < v_room.entry_cost THEN
    RETURN jsonb_build_object('ok', false, 'error', 'insufficient_coins', 'entry_cost', v_room.entry_cost, 'coins', v_joiner.coins);
  END IF;

  UPDATE public.profiles SET coins = v_host.coins - v_room.entry_cost WHERE id = v_host.id;
  UPDATE public.profiles SET coins = v_joiner.coins - v_room.entry_cost WHERE id = v_joiner.id;

  v_players := jsonb_build_array(
    jsonb_build_object('id', v_host.id::text, 'username', v_host.username, 'color', '#ec4899', 'score', 0),
    jsonb_build_object('id', v_joiner.id::text, 'username', v_joiner.username, 'color', '#22d3ee', 'score', 0)
  );

  UPDATE public.game_rooms
    SET status = 'playing',
        players = v_players,
        state = v_room.state || jsonb_build_object('turnIdx', 0, 'turnStartedAt', v_now),
        updated_at = v_now
    WHERE code = v_code
    RETURNING * INTO v_room;

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

CREATE OR REPLACE FUNCTION public.online_record_dots_move(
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
  v_current_moves integer;
  v_state_with_time jsonb;
BEGIN
  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND OR v_room.game_id <> 'dots-and-boxes' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;
  IF v_room.status <> 'playing' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'match_not_active');
  END IF;

  v_current_moves := COALESCE((v_room.state->>'moveCount')::integer, 0);
  IF v_current_moves <> p_expected_moves THEN
    RETURN jsonb_build_object('ok', false, 'error', 'stale_state');
  END IF;

  v_state_with_time := p_next_state || jsonb_build_object('turnStartedAt', v_now);
  v_room.players := p_next_players;

  IF p_result IS NOT NULL THEN
    UPDATE public.game_rooms SET players = p_next_players WHERE code = v_code;
    v_room := public._settle_dots_room_internal(v_room, v_state_with_time, p_winner_id, p_is_tie, p_result, v_now);
    RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
  END IF;

  UPDATE public.game_rooms
    SET players = p_next_players,
        state = v_state_with_time,
        updated_at = v_now
    WHERE code = v_code
    RETURNING * INTO v_room;

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

-- ============================================================================
-- 6. ONLINE MULTIPLAYER RPCs — LUDO (service_role only)
-- ============================================================================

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
  v_refill_amount constant integer := 50;
  v_refill_secs constant bigint := 600;
  v_player_ids uuid[];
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
  v_elapsed_secs bigint;
  v_ticks bigint;
  v_next_streak integer;
  v_mult numeric;
  v_payout integer;
  v_trophies integer;
  v_next_coins integer;
  v_next_refill timestamptz;
  v_settlement jsonb;
  v_updated public.game_rooms%ROWTYPE;
BEGIN
  SELECT array_agg((elem->>'id')::uuid ORDER BY (elem->>'id')::uuid)
    INTO v_player_ids
    FROM jsonb_array_elements(p_room.players) AS elem;

  PERFORM id FROM public.profiles WHERE id = ANY(v_player_ids) ORDER BY id FOR UPDATE;

  IF p_is_tie THEN
    FOREACH v_pid IN ARRAY v_player_ids LOOP
      SELECT * INTO v_prof FROM public.profiles WHERE id = v_pid;
      v_coins := LEAST(v_hard_max, GREATEST(0, v_prof.coins));
      v_last_refill := COALESCE(v_prof.last_refill_at, p_now);

      IF v_coins < v_max_coins THEN
        v_elapsed_secs := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (p_now - v_last_refill)))::bigint);
        v_ticks := LEAST(v_elapsed_secs / v_refill_secs, 1000);
        IF v_ticks > 0 THEN
          v_coins := LEAST(v_max_coins, v_coins + (v_ticks * v_refill_amount)::integer);
          v_last_refill := CASE
            WHEN v_coins >= v_max_coins THEN p_now
            ELSE v_last_refill + make_interval(secs => (v_ticks * v_refill_secs)::double precision)
          END;
        END IF;
      ELSE
        v_last_refill := p_now;
      END IF;

      v_next_coins := LEAST(v_hard_max, v_coins + p_room.entry_cost);
      v_next_refill := CASE WHEN v_next_coins >= v_max_coins THEN p_now ELSE v_last_refill END;

      UPDATE public.profiles
        SET coins = v_next_coins, last_refill_at = v_next_refill
        WHERE id = v_pid;
    END LOOP;

    v_settlement := jsonb_build_object(
      'type', 'tie',
      'refund', p_room.entry_cost,
      'trophies', 0
    );
  ELSE
    SELECT * INTO v_prof FROM public.profiles WHERE id = p_winner_id;
    v_coins := LEAST(v_hard_max, GREATEST(0, v_prof.coins));
    v_last_refill := COALESCE(v_prof.last_refill_at, p_now);

    IF v_coins < v_max_coins THEN
      v_elapsed_secs := GREATEST(0, FLOOR(EXTRACT(EPOCH FROM (p_now - v_last_refill)))::bigint);
      v_ticks := LEAST(v_elapsed_secs / v_refill_secs, 1000);
      IF v_ticks > 0 THEN
        v_coins := LEAST(v_max_coins, v_coins + (v_ticks * v_refill_amount)::integer);
        v_last_refill := CASE
          WHEN v_coins >= v_max_coins THEN p_now
          ELSE v_last_refill + make_interval(secs => (v_ticks * v_refill_secs)::double precision)
        END;
      END IF;
    ELSE
      v_last_refill := p_now;
    END IF;

    v_next_streak := v_prof.streak + 1;
    v_mult := CASE
      WHEN v_next_streak <= 1 THEN 1.0
      ELSE LEAST(2.0, 1.0 + (v_next_streak - 1) * 0.25)
    END;
    v_payout := ROUND((p_room.entry_cost * v_mult)::numeric)::integer;
    v_next_coins := LEAST(v_hard_max, v_coins + v_payout);
    v_next_refill := CASE WHEN v_next_coins >= v_max_coins THEN p_now ELSE v_last_refill END;
    v_trophies := public.get_game_trophies('ludo', v_mode, NULL);

    UPDATE public.profiles
      SET coins = v_next_coins,
          last_refill_at = v_next_refill,
          streak = v_next_streak,
          best_streak = GREATEST(best_streak, v_next_streak)
      WHERE id = p_winner_id;

    INSERT INTO public.leaderboard_scores (user_id, game_id, wins, trophies, best_score, updated_at)
    VALUES (p_winner_id, 'ludo', 1, v_trophies, 0, p_now)
    ON CONFLICT (user_id, game_id) DO UPDATE SET
      wins = public.leaderboard_scores.wins + 1,
      trophies = public.leaderboard_scores.trophies + v_trophies,
      updated_at = p_now;

    FOREACH v_pid IN ARRAY v_player_ids LOOP
      IF v_pid <> p_winner_id THEN
        UPDATE public.profiles SET streak = 0 WHERE id = v_pid;
      END IF;
    END LOOP;

    v_settlement := jsonb_build_object(
      'type', 'win',
      'winnerId', p_winner_id,
      'payout', v_payout,
      'multiplier', v_mult,
      'streak', v_next_streak,
      'trophies', v_trophies
    );
  END IF;

  UPDATE public.game_rooms
    SET status = 'finished',
        winner_id = p_winner_id,
        state = p_next_state || jsonb_build_object('result', p_result, 'settlement', v_settlement),
        updated_at = p_now
    WHERE code = p_room.code
    RETURNING * INTO v_updated;

  RETURN v_updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.online_create_ludo_room(
  p_user_id uuid,
  p_is_public boolean DEFAULT true,
  p_max_players integer DEFAULT 2
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_now timestamptz := now();
  v_cost constant integer := public.get_game_entry_cost('ludo');
  v_max_players integer := CASE WHEN p_max_players IN (2, 3, 4) THEN p_max_players ELSE 2 END;
  v_chars constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  v_prof public.profiles%ROWTYPE;
  v_code text;
  v_i integer;
  v_try integer;
  v_room public.game_rooms%ROWTYPE;
BEGIN
  SELECT * INTO v_prof FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;
  IF v_prof.coins < v_cost THEN
    RETURN jsonb_build_object('ok', false, 'error', 'insufficient_coins', 'entry_cost', v_cost, 'coins', v_prof.coins);
  END IF;

  UPDATE public.game_rooms
    SET status = 'cancelled', updated_at = v_now
    WHERE host_id = p_user_id AND game_id = 'ludo' AND status = 'waiting';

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
        v_code,
        'ludo',
        p_user_id,
        v_cost,
        COALESCE(p_is_public, true),
        'waiting',
        jsonb_build_array(
          jsonb_build_object(
            'id', v_prof.id::text,
            'username', v_prof.username,
            'slotId', 0,
            'color', '#f43f5e',
            'tokens', jsonb_build_array(-1, -1, -1, -1)
          )
        ),
        jsonb_build_object(
          'maxPlayers', v_max_players,
          'turnIdx', 0,
          'dice', null,
          'moveCount', 0,
          'eventBanner', '',
          'turnStartedAt', null,
          'result', null,
          'settlement', null
        ),
        v_now
      )
      RETURNING * INTO v_room;

      RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
    EXCEPTION WHEN unique_violation THEN
      -- retry
    END;
  END LOOP;

  RETURN jsonb_build_object('ok', false, 'error', 'code_generation_failed');
END;
$$;

CREATE OR REPLACE FUNCTION public.online_cancel_ludo_room(
  p_code text,
  p_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_code text := upper(btrim(COALESCE(p_code, '')));
  v_room public.game_rooms%ROWTYPE;
BEGIN
  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND OR v_room.game_id <> 'ludo' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;
  IF v_room.host_id <> p_user_id THEN
    RETURN jsonb_build_object('ok', false, 'error', 'not_host');
  END IF;
  IF v_room.status <> 'waiting' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_waiting');
  END IF;

  UPDATE public.game_rooms
    SET status = 'cancelled', updated_at = now()
    WHERE code = v_code
    RETURNING * INTO v_room;

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

CREATE OR REPLACE FUNCTION public.online_join_ludo_room(
  p_code text,
  p_user_id uuid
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
  v_max_players integer;
  v_seat_count integer;
  v_slot_id integer;
  v_slot_color text;
  v_joiner public.profiles%ROWTYPE;
  v_players jsonb;
  v_pids uuid[];
  v_p public.profiles%ROWTYPE;
  v_status text;
BEGIN
  SELECT * INTO v_room FROM public.game_rooms WHERE code = v_code FOR UPDATE;
  IF NOT FOUND OR v_room.game_id <> 'ludo' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_not_found');
  END IF;
  IF v_room.status <> 'waiting' THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_unavailable');
  END IF;

  v_max_players := COALESCE((v_room.state->>'maxPlayers')::integer, 2);
  v_seat_count := jsonb_array_length(v_room.players);

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(v_room.players) elem WHERE elem->>'id' = p_user_id::text
  ) THEN
    RETURN jsonb_build_object('ok', false, 'error', 'cannot_join_own_room');
  END IF;

  IF v_seat_count >= v_max_players THEN
    RETURN jsonb_build_object('ok', false, 'error', 'room_full');
  END IF;

  SELECT * INTO v_joiner FROM public.profiles WHERE id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'error', 'profile_not_found');
  END IF;
  IF v_joiner.coins < v_room.entry_cost THEN
    RETURN jsonb_build_object('ok', false, 'error', 'insufficient_coins', 'entry_cost', v_room.entry_cost, 'coins', v_joiner.coins);
  END IF;

  v_slot_id := CASE v_seat_count
    WHEN 1 THEN 2
    WHEN 2 THEN 1
    ELSE 3
  END;
  v_slot_color := CASE v_slot_id
    WHEN 0 THEN '#f43f5e'
    WHEN 1 THEN '#22c55e'
    WHEN 2 THEN '#facc15'
    ELSE '#3b82f6'
  END;

  v_players := v_room.players || jsonb_build_array(
    jsonb_build_object(
      'id', v_joiner.id::text,
      'username', v_joiner.username,
      'slotId', v_slot_id,
      'color', v_slot_color,
      'tokens', jsonb_build_array(-1, -1, -1, -1)
    )
  );

  v_status := CASE WHEN jsonb_array_length(v_players) >= v_max_players THEN 'playing' ELSE 'waiting' END;

  IF v_status = 'playing' THEN
    SELECT array_agg((elem->>'id')::uuid ORDER BY (elem->>'id')::uuid)
      INTO v_pids
      FROM jsonb_array_elements(v_players) elem;

    PERFORM id FROM public.profiles WHERE id = ANY(v_pids) ORDER BY id FOR UPDATE;

    FOR v_p IN SELECT * FROM public.profiles WHERE id = ANY(v_pids) LOOP
      IF v_p.coins < v_room.entry_cost THEN
        RETURN jsonb_build_object('ok', false, 'error', 'host_insufficient_coins');
      END IF;
    END LOOP;

    UPDATE public.profiles
      SET coins = coins - v_room.entry_cost
      WHERE id = ANY(v_pids);
  END IF;

  UPDATE public.game_rooms
    SET status = v_status,
        players = v_players,
        state = v_room.state || jsonb_build_object('turnIdx', 0, 'dice', null, 'turnStartedAt', v_now),
        updated_at = v_now
    WHERE code = v_code
    RETURNING * INTO v_room;

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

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
    SET players = p_next_players,
        state = v_state_with_time,
        updated_at = v_now
    WHERE code = v_code
    RETURNING * INTO v_room;

  RETURN jsonb_build_object('ok', true, 'room', to_jsonb(v_room));
END;
$$;

-- ============================================================================
-- 7. FUNCTION EXECUTION PERMISSIONS
-- ============================================================================

-- Client-callable RPCs (logged-in users only)
REVOKE ALL ON FUNCTION public.get_game_entry_cost(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_game_trophies(text, text, integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.create_profile(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.sync_wallet() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.start_game_session(text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.finish_game_session(uuid, boolean, integer) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.get_game_entry_cost(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_game_trophies(text, text, integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_profile(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.sync_wallet() TO authenticated;
GRANT EXECUTE ON FUNCTION public.start_game_session(text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.finish_game_session(uuid, boolean, integer) TO authenticated;

-- Multiplayer RPCs (Edge Functions / service_role only; zero browser access)
REVOKE ALL ON FUNCTION public._settle_chess_room_internal(public.game_rooms, jsonb, uuid, boolean, jsonb, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_create_chess_room(uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_cancel_chess_room(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_join_chess_room(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_record_chess_move(text, integer, jsonb, uuid, boolean, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_finish_chess_room(text, uuid, text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.online_create_chess_room(uuid, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_cancel_chess_room(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_join_chess_room(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_record_chess_move(text, integer, jsonb, uuid, boolean, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_finish_chess_room(text, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public._settle_dots_room_internal(public.game_rooms, jsonb, uuid, boolean, jsonb, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_create_dots_room(uuid, boolean, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_cancel_dots_room(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_join_dots_room(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_record_dots_move(text, integer, jsonb, jsonb, uuid, boolean, jsonb) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.online_create_dots_room(uuid, boolean, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_cancel_dots_room(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_join_dots_room(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_record_dots_move(text, integer, jsonb, jsonb, uuid, boolean, jsonb) TO service_role;

REVOKE ALL ON FUNCTION public._settle_ludo_room_internal(public.game_rooms, jsonb, uuid, boolean, jsonb, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_create_ludo_room(uuid, boolean, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_cancel_ludo_room(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_join_ludo_room(text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.online_commit_ludo_state(text, integer, jsonb, jsonb, uuid, boolean, jsonb) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.online_create_ludo_room(uuid, boolean, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_cancel_ludo_room(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_join_ludo_room(text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.online_commit_ludo_state(text, integer, jsonb, jsonb, uuid, boolean, jsonb) TO service_role;

COMMIT;
GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL ON TABLE public.profiles, public.leaderboard_scores, public.game_rooms, public.game_tickets TO service_role;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;
