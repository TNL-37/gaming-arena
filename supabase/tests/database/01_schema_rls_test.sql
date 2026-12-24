begin;
create extension if not exists pgtap with schema extensions;

select plan(40);

-- 1..8: Core tables exist
select has_table('public', 'profiles', 'profiles table exists');
select has_table('public', 'leaderboard_scores', 'leaderboard_scores table exists');
select has_table('public', 'game_tickets', 'game_tickets table exists');
select has_table('public', 'game_rooms', 'game_rooms table exists');
select has_table('public', 'admin_users', 'admin_users table exists');
select has_table('public', 'app_settings', 'app_settings table exists');
select has_table('public', 'banned_users', 'banned_users table exists');
select has_table('public', 'blocked_usernames', 'blocked_usernames table exists');

-- 9..16: Row-Level Security is enabled on every public table
select ok(exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = 'profiles' and c.relrowsecurity), 'RLS enabled on profiles');
select ok(exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = 'leaderboard_scores' and c.relrowsecurity), 'RLS enabled on leaderboard_scores');
select ok(exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = 'game_tickets' and c.relrowsecurity), 'RLS enabled on game_tickets');
select ok(exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = 'game_rooms' and c.relrowsecurity), 'RLS enabled on game_rooms');
select ok(exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = 'admin_users' and c.relrowsecurity), 'RLS enabled on admin_users');
select ok(exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = 'app_settings' and c.relrowsecurity), 'RLS enabled on app_settings');
select ok(exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = 'banned_users' and c.relrowsecurity), 'RLS enabled on banned_users');
select ok(exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = 'blocked_usernames' and c.relrowsecurity), 'RLS enabled on blocked_usernames');

-- 17..19: Key read policies exist
select ok(exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'profiles' and policyname = 'Users can view their own profile' and cmd = 'SELECT' and roles = array['authenticated']::name[]), 'profiles SELECT policy is authenticated self-only');
select ok(exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'leaderboard_scores' and policyname = 'Leaderboards are viewable by everyone'), 'leaderboard_scores SELECT policy exists');
select ok(exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'game_rooms' and policyname = 'Rooms are viewable by authenticated users'), 'game_rooms SELECT policy exists');

-- 20: Room creation rate-limit trigger exists
select has_trigger('public', 'game_rooms', 'trg_enforce_room_creation_limits', 'trg_enforce_room_creation_limits trigger exists on game_rooms');

-- 21..32: Critical RPCs and helper functions exist (overload-safe)
select ok(exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'create_profile'), 'create_profile exists');
select ok(exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'sync_wallet'), 'sync_wallet exists');
select ok(exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'start_game_session'), 'start_game_session exists');
select ok(exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'finish_game_session'), 'finish_game_session exists');
select ok(exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = '_apply_coin_refill'), '_apply_coin_refill exists');
select ok(exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = '_cleanup_abandoned_rooms'), '_cleanup_abandoned_rooms exists');
select ok(exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'enforce_room_creation_limits'), 'enforce_room_creation_limits exists');
select ok(exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'online_create_chess_room'), 'online_create_chess_room exists');
select ok(exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'online_finish_dots_room'), 'online_finish_dots_room exists');
select ok(exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'online_finish_ludo_room'), 'online_finish_ludo_room exists');
select ok(exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'admin_get_dashboard'), 'admin_get_dashboard exists');
select ok(exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'admin_set_ban'), 'admin_set_ban exists');

-- 33..40: Entry costs match frontend catalog for all 8 games
select is(public.get_game_entry_cost('snake')::integer, 50, 'snake costs 50');
select is(public.get_game_entry_cost('2048')::integer, 50, '2048 costs 50');
select is(public.get_game_entry_cost('minesweeper')::integer, 100, 'minesweeper costs 100');
select is(public.get_game_entry_cost('sudoku')::integer, 100, 'sudoku costs 100');
select is(public.get_game_entry_cost('solitaire')::integer, 100, 'solitaire costs 100');
select is(public.get_game_entry_cost('dots-and-boxes')::integer, 150, 'dots-and-boxes costs 150');
select is(public.get_game_entry_cost('chess')::integer, 200, 'chess costs 200');
select is(public.get_game_entry_cost('ludo')::integer, 200, 'ludo costs 200');

select * from finish();
rollback;