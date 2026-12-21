begin;
create extension if not exists pgtap with schema extensions;

select plan(11);

select has_table('public', 'room_presence', 'room_presence table exists');
select ok(exists (
  select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'room_presence' and c.relrowsecurity
), 'RLS enabled on room_presence');
select ok(exists (
  select 1 from pg_policies
  where schemaname = 'public' and tablename = 'room_presence' and policyname = 'Room presence viewable by participants'
), 'room_presence participant SELECT policy exists');

select ok(exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'room_heartbeat'
), 'room_heartbeat exists');
select ok(not has_function_privilege('anon', 'public.room_heartbeat(text)', 'EXECUTE'), 'anon cannot execute room_heartbeat');
select ok(has_function_privilege('authenticated', 'public.room_heartbeat(text)', 'EXECUTE'), 'authenticated can execute room_heartbeat');

select ok(not has_function_privilege('authenticated', 'public.online_finish_chess_room(text, uuid, text)', 'EXECUTE'), 'authenticated cannot execute online_finish_chess_room directly');
select ok(not has_function_privilege('authenticated', 'public.online_finish_dots_room(text, uuid, text)', 'EXECUTE'), 'authenticated cannot execute online_finish_dots_room directly');
select ok(not has_function_privilege('authenticated', 'public.online_finish_ludo_room(text, uuid, text)', 'EXECUTE'), 'authenticated cannot execute online_finish_ludo_room directly');

select ok(has_function_privilege('service_role', 'public.online_finish_dots_room(text, uuid, text)', 'EXECUTE'), 'service_role can execute online_finish_dots_room');
select throws_ok(
  $$select public.room_heartbeat('AAAAAA')$$,
  '42501',
  'Not authenticated',
  'unauthenticated room_heartbeat raises 42501'
);

select * from finish();
rollback;