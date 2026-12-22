begin;
create extension if not exists pgtap with schema extensions;

select plan(20);

select has_table('public', 'friendships', 'friendships table exists');
select has_table('public', 'room_invites', 'room_invites table exists');
select ok(exists (
  select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'friendships' and c.relrowsecurity
), 'RLS enabled on friendships');
select ok(exists (
  select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'room_invites' and c.relrowsecurity
), 'RLS enabled on room_invites');

select ok(not has_function_privilege('anon', 'public.get_my_friends()', 'EXECUTE'), 'anon cannot execute get_my_friends');
select ok(has_function_privilege('authenticated', 'public.get_my_friends()', 'EXECUTE'), 'authenticated can execute get_my_friends');
select ok(not has_function_privilege('anon', 'public.send_friend_request(uuid)', 'EXECUTE'), 'anon cannot execute send_friend_request');
select ok(not has_function_privilege('anon', 'public.send_room_invite(text, uuid)', 'EXECUTE'), 'anon cannot execute send_room_invite');
select ok(has_function_privilege('authenticated', 'public.send_room_invite(text, uuid)', 'EXECUTE'), 'authenticated can execute send_room_invite');

select is(
  public.get_my_friends()->>'error',
  'not_authenticated',
  'unauthenticated get_my_friends returns not_authenticated'
);

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000a001', 'pgtap_fr1@example.com'),
  ('00000000-0000-0000-0000-00000000a002', 'pgtap_fr2@example.com'),
  ('00000000-0000-0000-0000-00000000a003', 'pgtap_fr3@example.com')
on conflict (id) do nothing;

insert into public.profiles (id, username, coins, last_refill_at) values
  ('00000000-0000-0000-0000-00000000a001', 'pgtap_fr1', 1000, now()),
  ('00000000-0000-0000-0000-00000000a002', 'pgtap_fr2', 1000, now()),
  ('00000000-0000-0000-0000-00000000a003', 'pgtap_fr3', 1000, now())
on conflict (id) do nothing;

insert into public.game_rooms (code, game_id, host_id, entry_cost, is_public, status, players, state, updated_at)
values (
  'FR2345',
  'dots-and-boxes',
  '00000000-0000-0000-0000-00000000a001',
  150,
  true,
  'waiting',
  jsonb_build_array(jsonb_build_object('id', '00000000-0000-0000-0000-00000000a001', 'username', 'pgtap_fr1', 'color', '#ec4899', 'score', 0)),
  '{"gridSize":5}'::jsonb,
  now()
);

-- Act as fr1
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000a001', true);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000a001","role":"authenticated"}', true);

select ok(
  exists (
    select 1 from jsonb_array_elements(public.search_players('pgtap_fr')->'players') p
    where p->>'username' = 'pgtap_fr2'
  ) and not exists (
    select 1 from jsonb_array_elements(public.search_players('pgtap_fr')->'players') p
    where p->>'username' = 'pgtap_fr1'
  ),
  'search_players finds other matching players and excludes self'
);

select is(
  public.send_friend_request('00000000-0000-0000-0000-00000000a002')->>'status',
  'pending',
  'send_friend_request creates pending request'
);

select is(
  public.send_friend_request('00000000-0000-0000-0000-00000000a002')->>'error',
  'request_already_sent',
  'duplicate friend request returns request_already_sent'
);

select is(
  public.send_room_invite('FR2345', '00000000-0000-0000-0000-00000000a002')->>'error',
  'not_friends',
  'cannot send room invite before friendship is accepted'
);

-- Act as fr2
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000a002', true);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000a002","role":"authenticated"}', true);

select is(
  public.respond_friend_request('00000000-0000-0000-0000-00000000a001', 'accept')->>'status',
  'accepted',
  'target can accept incoming friend request'
);

-- Back to fr1
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000a001', true);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000a001","role":"authenticated"}', true);

select ok(
  exists (
    select 1 from jsonb_array_elements(public.get_my_friends()->'friends') f
    where f->>'username' = 'pgtap_fr2'
  ),
  'get_my_friends lists accepted friend'
);

select is(
  (public.send_room_invite('FR2345', '00000000-0000-0000-0000-00000000a002')->>'ok')::boolean,
  true,
  'accepted friend can be invited to waiting room'
);

-- Act as fr2
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000a002', true);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000a002","role":"authenticated"}', true);

select ok(
  exists (
    select 1 from jsonb_array_elements(public.get_my_room_invites()->'invites') i
    where i->>'room_code' = 'FR2345'
  ),
  'get_my_room_invites returns active pending invite'
);

select is(
  public.respond_room_invite(
    (select id from public.room_invites where room_code = 'FR2345' and to_user_id = '00000000-0000-0000-0000-00000000a002' limit 1),
    'accept'
  )->>'status',
  'accepted',
  'recipient can accept room invite'
);

-- Remove friend as fr1
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000a001', true);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000a001","role":"authenticated"}', true);

select is(
  (public.remove_friend('00000000-0000-0000-0000-00000000a002')->>'ok')::boolean,
  true,
  'remove_friend succeeds and clears friendship'
);

select * from finish();
rollback;