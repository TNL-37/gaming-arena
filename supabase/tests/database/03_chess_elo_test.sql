begin;
create extension if not exists pgtap with schema extensions;

select plan(24);

-- 1..3: chess_ratings table, RLS & read policy
select has_table('public', 'chess_ratings', 'chess_ratings table exists');
select ok(exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = 'chess_ratings' and c.relrowsecurity), 'RLS enabled on chess_ratings');
select ok(exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'chess_ratings' and policyname = 'Chess ratings are viewable by everyone'), 'chess_ratings SELECT policy exists');

-- 4..5: unambiguous 3-arg online_create_chess_room signature
select ok(not exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'online_create_chess_room' and p.pronargs = 2
), 'old 2-arg online_create_chess_room overload removed');
select ok(exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'online_create_chess_room' and p.pronargs = 3
), 'new 3-arg online_create_chess_room exists');

-- 6..12: time control validation & config
select is(public._chess_is_valid_tc('1|0'), true, '1|0 valid');
select is(public._chess_is_valid_tc('3|2'), true, '3|2 valid');
select is(public._chess_is_valid_tc('15|10'), true, '15|10 valid');
select is(public._chess_is_valid_tc('99|0'), false, '99|0 invalid');
select is((select category from public._chess_tc_config('2|1')), 'bullet', '2|1 is bullet');
select is((select initial_ms from public._chess_tc_config('5|0')), 300000, '5|0 is 300000ms');
select is((select increment_ms from public._chess_tc_config('15|10')), 10000, '15|10 increment is 10000ms');

-- 13..15: K-factor tiers
select is(public._chess_k_factor(1200, 0), 40, 'provisional K is 40');
select is(public._chess_k_factor(1600, 30), 24, 'standard K is 24');
select is(public._chess_k_factor(2450, 50), 16, 'master K is 16');

-- 16..20: Elo math & floor at 100
select is((select rating_a from public._chess_compute_elo(1200, 1200, 1, 0, 0)), 1220, 'even win A -> 1220');
select is((select rating_b from public._chess_compute_elo(1200, 1200, 1, 0, 0)), 1180, 'even win B -> 1180');
select is((select delta_a from public._chess_compute_elo(1200, 1200, 0.5, 40, 40)), 0, 'even draw delta is 0');
select is((select rating_a from public._chess_compute_elo(105, 105, 0, 0, 0)), 100, 'loss floor clamps at 100');
select is((select delta_a from public._chess_compute_elo(105, 105, 0, 0, 0)), -5, 'loss floor delta is -5');

-- 21..24: RPC contracts
select ok(exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'get_my_chess_ratings'), 'get_my_chess_ratings exists');
select is((public.get_chess_elo_leaderboard('blitz')->>'ok')::boolean, true, 'blitz elo leaderboard ok');
select is((public.get_chess_elo_leaderboard('invalid')->>'ok')::boolean, false, 'invalid category returns ok=false');
select is((public.get_chess_elo_leaderboard('invalid')->>'error'), 'invalid_category', 'invalid category returns error code');

select * from finish();
rollback;