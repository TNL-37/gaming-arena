begin;
create extension if not exists pgtap with schema extensions;

select plan(16);

select ok(not has_function_privilege('authenticated', 'public.online_start_dots_room(text, uuid)', 'EXECUTE'), 'authenticated cannot execute online_start_dots_room');
select ok(has_function_privilege('service_role', 'public.online_start_dots_room(text, uuid)', 'EXECUTE'), 'service_role can execute online_start_dots_room');
select ok(not has_function_privilege('authenticated', 'public.online_leave_dots_room(text, uuid)', 'EXECUTE'), 'authenticated cannot execute online_leave_dots_room');
select ok(not has_function_privilege('authenticated', 'public.online_start_ludo_room(text, uuid)', 'EXECUTE'), 'authenticated cannot execute online_start_ludo_room');
select ok(not has_function_privilege('authenticated', 'public.online_leave_ludo_room(text, uuid)', 'EXECUTE'), 'authenticated cannot execute online_leave_ludo_room');
select ok(not has_function_privilege('authenticated', 'public.online_check_waiting_room(text, uuid)', 'EXECUTE'), 'authenticated cannot execute online_check_waiting_room');
select ok(not has_function_privilege('authenticated', 'public._cleanup_abandoned_rooms()', 'EXECUTE'), 'authenticated cannot execute _cleanup_abandoned_rooms');

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000b001', 'pgtap_hs1@example.com'),
  ('00000000-0000-0000-0000-00000000b002', 'pgtap_hs2@example.com'),
  ('00000000-0000-0000-0000-00000000b003', 'pgtap_hs3@example.com')
on conflict (id) do nothing;

insert into public.profiles (id, username, coins, last_refill_at) values
  ('00000000-0000-0000-0000-00000000b001', 'pgtap_hs1', 1000, now()),
  ('00000000-0000-0000-0000-00000000b002', 'pgtap_hs2', 1000, now()),
  ('00000000-0000-0000-0000-00000000b003', 'pgtap_hs3', 1000, now())
on conflict (id) do nothing;

-- Dots & Boxes room
insert into public.game_rooms (code, game_id, host_id, entry_cost, is_public, status, players, state, updated_at)
values (
  'DB2345',
  'dots-and-boxes',
  '00000000-0000-0000-0000-00000000b001',
  150,
  true,
  'waiting',
  jsonb_build_array(jsonb_build_object('id', '00000000-0000-0000-0000-00000000b001', 'username', 'pgtap_hs1', 'color', '#ec4899', 'score', 0)),
  '{"gridSize":5,"turnIdx":0,"moveCount":0}'::jsonb,
  now()
);

select is(
  public.online_join_dots_room('DB2345', '00000000-0000-0000-0000-00000000b002')->'room'->>'status',
  'waiting',
  'joining Dots room keeps status waiting until host starts'
);

select ok(
  (select coins from public.profiles where id = '00000000-0000-0000-0000-00000000b001') = 1000
  and (select coins from public.profiles where id = '00000000-0000-0000-0000-00000000b002') = 1000,
  'coins are not deducted when guest joins Dots waiting room'
);

select is(
  public.online_start_dots_room('DB2345', '00000000-0000-0000-0000-00000000b002')->>'error',
  'not_host',
  'guest cannot start Dots room'
);

select is(
  public.online_leave_dots_room('DB2345', '00000000-0000-0000-0000-00000000b001')->>'error',
  'host_must_cancel',
  'host cannot leave Dots room via guest leave RPC'
);

update public.game_rooms set updated_at = now() - interval '2 minutes' where code = 'DB2345';

select set_config(
  'pgtap.res',
  public.online_leave_dots_room('DB2345', '00000000-0000-0000-0000-00000000b002')::text,
  true
);

select ok(
  (current_setting('pgtap.res')::jsonb->>'ok')::boolean
  and (select jsonb_array_length(players) from public.game_rooms where code = 'DB2345') = 1
  and (select updated_at < now() - interval '1 minute' from public.game_rooms where code = 'DB2345'),
  'guest leave removes player without resetting waiting room updated_at'
);

select public.online_join_dots_room('DB2345', '00000000-0000-0000-0000-00000000b002');

select set_config(
  'pgtap.res',
  public.online_start_dots_room('DB2345', '00000000-0000-0000-0000-00000000b001')::text,
  true
);

select ok(
  (current_setting('pgtap.res')::jsonb->'room'->>'status') = 'playing'
  and (select coins from public.profiles where id = '00000000-0000-0000-0000-00000000b001') = 850
  and (select coins from public.profiles where id = '00000000-0000-0000-0000-00000000b002') = 850,
  'host start moves Dots room to playing and deducts entry_cost from both players'
);

-- Ludo room: leave + rejoin assigns unique slots, start locks maxPlayers to seated count
insert into public.game_rooms (code, game_id, host_id, entry_cost, is_public, status, players, state, updated_at)
values (
  'LU2345',
  'ludo',
  '00000000-0000-0000-0000-00000000b001',
  200,
  true,
  'waiting',
  jsonb_build_array(jsonb_build_object('id', '00000000-0000-0000-0000-00000000b001', 'username', 'pgtap_hs1', 'slotId', 0, 'color', '#f43f5e', 'tokens', jsonb_build_array(-1,-1,-1,-1))),
  '{"maxPlayers":4,"turnIdx":0,"dice":null,"moveCount":0}'::jsonb,
  now()
);

select public.online_join_ludo_room('LU2345', '00000000-0000-0000-0000-00000000b002');
select public.online_join_ludo_room('LU2345', '00000000-0000-0000-0000-00000000b003');
select public.online_leave_ludo_room('LU2345', '00000000-0000-0000-0000-00000000b002');
select public.online_join_ludo_room('LU2345', '00000000-0000-0000-0000-00000000b002');

select ok(
  (
    select count(distinct (elem->>'slotId')::integer)
    from public.game_rooms r, jsonb_array_elements(r.players) elem
    where r.code = 'LU2345'
  ) = 3,
  'Ludo leave and rejoin keeps all seated slotIds unique'
);

select public.online_leave_ludo_room('LU2345', '00000000-0000-0000-0000-00000000b003');

select set_config(
  'pgtap.res',
  public.online_start_ludo_room('LU2345', '00000000-0000-0000-0000-00000000b001')::text,
  true
);

select ok(
  (current_setting('pgtap.res')::jsonb->'room'->>'status') = 'playing'
  and (select state->>'maxPlayers' from public.game_rooms where code = 'LU2345') = '2',
  'Ludo host start with 2 players sets status playing and maxPlayers to 2'
);

-- 5-minute waiting room expiry
insert into public.game_rooms (code, game_id, host_id, entry_cost, is_public, status, players, state, updated_at)
values (
  'EX2345',
  'dots-and-boxes',
  '00000000-0000-0000-0000-00000000b001',
  150,
  true,
  'waiting',
  jsonb_build_array(jsonb_build_object('id', '00000000-0000-0000-0000-00000000b001', 'username', 'pgtap_hs1', 'color', '#ec4899', 'score', 0)),
  '{"gridSize":5}'::jsonb,
  now() - interval '6 minutes'
);

insert into public.room_invites (room_code, game_id, from_user_id, to_user_id, is_public, entry_cost, status)
values ('EX2345', 'dots-and-boxes', '00000000-0000-0000-0000-00000000b001', '00000000-0000-0000-0000-00000000b002', true, 150, 'pending');

select set_config(
  'pgtap.res',
  public.online_check_waiting_room('EX2345', '00000000-0000-0000-0000-00000000b001')::text,
  true
);

select ok(
  (current_setting('pgtap.res')::jsonb->>'expired')::boolean = true
  and (select status from public.game_rooms where code = 'EX2345') = 'cancelled'
  and (select status from public.room_invites where room_code = 'EX2345' limit 1) = 'expired',
  'online_check_waiting_room cancels expired waiting room and expires pending invite'
);

select * from finish();
rollback;