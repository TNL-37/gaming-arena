begin;
create extension if not exists pgtap with schema extensions;

select plan(17);

select has_table('public', 'chess_matchmaking_queue', 'chess_matchmaking_queue table exists');
select ok(exists (
  select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'chess_matchmaking_queue' and c.relrowsecurity
), 'RLS enabled on chess_matchmaking_queue');
select ok(not has_table_privilege('authenticated', 'public.chess_matchmaking_queue', 'INSERT'), 'authenticated cannot insert into chess_matchmaking_queue');

select ok(has_function_privilege('anon', 'public.get_chess_queue_counts()', 'EXECUTE'), 'anon can execute get_chess_queue_counts');
select ok(not has_function_privilege('authenticated', 'public.online_enqueue_chess_match(uuid, text)', 'EXECUTE'), 'authenticated cannot execute online_enqueue_chess_match');
select ok(has_function_privilege('service_role', 'public.online_enqueue_chess_match(uuid, text)', 'EXECUTE'), 'service_role can execute online_enqueue_chess_match');
select ok(not has_function_privilege('authenticated', 'public.online_chess_queue_heartbeat(uuid)', 'EXECUTE'), 'authenticated cannot execute online_chess_queue_heartbeat');
select ok(not has_function_privilege('authenticated', 'public.online_cancel_chess_queue(uuid)', 'EXECUTE'), 'authenticated cannot execute online_cancel_chess_queue');
select ok(not has_function_privilege('authenticated', 'public._cleanup_chess_queue()', 'EXECUTE'), 'authenticated cannot execute _cleanup_chess_queue');

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000c001', 'pgtap_cm1@example.com'),
  ('00000000-0000-0000-0000-00000000c002', 'pgtap_cm2@example.com'),
  ('00000000-0000-0000-0000-00000000c003', 'pgtap_cm3@example.com')
on conflict (id) do nothing;

insert into public.profiles (id, username, coins, last_refill_at) values
  ('00000000-0000-0000-0000-00000000c001', 'pgtap_cm1', 1000, now()),
  ('00000000-0000-0000-0000-00000000c002', 'pgtap_cm2', 1000, now()),
  ('00000000-0000-0000-0000-00000000c003', 'pgtap_cm3', 1000, now())
on conflict (id) do nothing;

insert into public.chess_ratings (user_id, category, rating, updated_at) values
  ('00000000-0000-0000-0000-00000000c001', 'rapid', 1200, now()),
  ('00000000-0000-0000-0000-00000000c002', 'rapid', 1600, now()),
  ('00000000-0000-0000-0000-00000000c003', 'rapid', 1280, now())
on conflict (user_id, category) do update set rating = excluded.rating;

select is(
  public.online_enqueue_chess_match('00000000-0000-0000-0000-00000000c001', '99|99')->>'error',
  'invalid_time_control',
  'invalid time control is rejected'
);

select is(
  (public.online_enqueue_chess_match('00000000-0000-0000-0000-00000000c001', '10|0')->>'matched')::boolean,
  false,
  'first player stays queued without immediate match'
);

select is(
  public.get_chess_queue_counts()->>'10|0',
  '1',
  'get_chess_queue_counts reports 1 searcher in 10|0'
);

select is(
  (public.online_enqueue_chess_match('00000000-0000-0000-0000-00000000c002', '10|0')->>'matched')::boolean,
  false,
  'player outside initial +/-150 Elo band does not pair immediately'
);

select set_config(
  'pgtap.res',
  public.online_enqueue_chess_match('00000000-0000-0000-0000-00000000c003', '10|0')::text,
  true
);

select ok(
  (current_setting('pgtap.res')::jsonb->'room'->>'status') = 'playing'
  and (select coins from public.profiles where id = '00000000-0000-0000-0000-00000000c001') = 1000 - public.get_game_entry_cost('chess')
  and (select coins from public.profiles where id = '00000000-0000-0000-0000-00000000c003') = 1000 - public.get_game_entry_cost('chess')
  and (select state->>'matchmaking' from public.game_rooms where code = (select matched_room_code from public.chess_matchmaking_queue where user_id = '00000000-0000-0000-0000-00000000c001')) = 'true',
  'player within +/-150 Elo pairs into playing matchmaking room and charges both players'
);

update public.chess_matchmaking_queue
  set joined_at = now() - interval '95 seconds'
  where user_id = '00000000-0000-0000-0000-00000000c002';

select is(
  public.online_chess_queue_heartbeat('00000000-0000-0000-0000-00000000c002')->>'elo_band',
  '100000',
  'waiting >= 90s widens matchmaking Elo band to Any Elo (100000)'
);

update public.chess_matchmaking_queue
  set expires_at = now() - interval '1 second'
  where user_id = '00000000-0000-0000-0000-00000000c002';

select is(
  (public.online_chess_queue_heartbeat('00000000-0000-0000-0000-00000000c002')->>'expired')::boolean,
  true,
  'heartbeat marks queue row expired after 3 minutes'
);

select public.online_enqueue_chess_match('00000000-0000-0000-0000-00000000c002', '10|0');

select is(
  (public.online_cancel_chess_queue('00000000-0000-0000-0000-00000000c002')->>'cancelled')::boolean,
  true,
  'online_cancel_chess_queue cancels active searching row'
);

select * from finish();
rollback;