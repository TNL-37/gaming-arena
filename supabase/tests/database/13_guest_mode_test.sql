begin;
create extension if not exists pgtap with schema extensions;

select plan(34);

-- 1..6: Schema, helper existence, and privileges
select ok(to_regprocedure('public._is_guest_user(uuid)') is not null, '_is_guest_user exists');
select ok(not has_function_privilege('authenticated', 'public._is_guest_user(uuid)', 'EXECUTE'), 'authenticated cannot execute _is_guest_user');
select ok(has_function_privilege('service_role', 'public._is_guest_user(uuid)', 'EXECUTE'), 'service_role can execute _is_guest_user');
select has_column('public', 'profiles', 'is_guest', 'profiles.is_guest column exists');
select ok(to_regprocedure('public._cleanup_expired_guests()') is not null, '_cleanup_expired_guests exists');
select ok(not has_function_privilege('authenticated', 'public._cleanup_expired_guests()', 'EXECUTE'), 'authenticated cannot execute _cleanup_expired_guests');

-- Seed guest (g1, anonymous, no profile initially) and two regular users (u1, u2)
insert into auth.users (id, email, is_anonymous) values
  ('00000000-0000-0000-0000-000000009100', null, true)
on conflict (id) do nothing;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-000000009101', 'pgtap_g_u1@example.com'),
  ('00000000-0000-0000-0000-000000009102', 'pgtap_g_u2@example.com')
on conflict (id) do nothing;

insert into public.profiles (id, username, is_guest, coins, streak, best_streak, last_refill_at) values
  ('00000000-0000-0000-0000-000000009101', 'pgtap_reg1', false, 1000, 0, 0, now()),
  ('00000000-0000-0000-0000-000000009102', 'pgtap_reg2', false, 1000, 0, 0, now())
on conflict (id) do nothing;

-- Switch to guest JWT for sync_wallet auto-provision
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000009100', true);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000009100","role":"authenticated","is_anonymous":true}', true);

-- 7..8: Auto-provision guest profile with 500 coins, display name Guest, internal unique handle
select is(
  (select (res->>'ok') || ':' || (res->>'is_guest') || ':' || (res->>'username') || ':' || (res->>'coins') || ':' || (res->>'login_streak') || ':' || (res->>'daily_bonus_awarded')
   from (select public.sync_wallet() as res) s),
  'true:true:Guest:500:0:0',
  'sync_wallet auto-provisions guest with 500 coins and Guest display name'
);
select ok(
  exists (
    select 1 from public.profiles
    where id = '00000000-0000-0000-0000-000000009100'
      and is_guest = true
      and username like 'guest_%'
  ),
  'guest profile row uses internal guest_ handle and is_guest = true'
);

-- 9: No passive refill even when last_refill_at is 2 hours old
update public.profiles
  set coins = 200, last_refill_at = now() - interval '2 hours'
  where id = '00000000-0000-0000-0000-000000009100';
select is(
  (public.sync_wallet()->>'coins')::integer,
  200,
  'sync_wallet does not refill guest coins'
);

-- 10: Guests cannot set a custom username
select throws_ok(
  $$select public.create_profile('CustomGuest')$$,
  '42501',
  'Guests cannot set a username.',
  'create_profile rejects guest users'
);

-- 11..13: Solo session deducts entry, win refunds only entry cost, zero streak/trophies/leaderboard
do $$
declare
  v_start jsonb;
  v_ticket uuid;
  v_fin jsonb;
begin
  v_start := public.start_game_session('snake', 'default');
  v_ticket := (v_start->>'ticket_id')::uuid;
  perform set_config('test.g_start', (v_start->>'ok') || ':' || (v_start->>'is_guest') || ':' || (v_start->>'coins'), true);

  update public.game_tickets
    set created_at = now() - interval '30 seconds'
    where id = v_ticket;

  v_fin := public.finish_game_session(v_ticket, true, 999);
  perform set_config(
    'test.g_fin',
    (v_fin->>'ok') || ':' || (v_fin->>'coins') || ':' || (v_fin->>'payout') || ':' || (v_fin->>'trophies') || ':' || (v_fin->>'streak'),
    true
  );
end;
$$;
select is(current_setting('test.g_start', true), 'true:true:150', 'start_game_session deducts entry cost without refilling guest');
select is(current_setting('test.g_fin', true), 'true:200:50:0:0', 'finish_game_session refunds only entry cost with zero trophies and streak');
select is(
  (select count(*)::integer from public.leaderboard_scores where user_id = '00000000-0000-0000-0000-000000009100'),
  0,
  'guest has no leaderboard_scores row after solo win'
);

-- 14: _apply_game_trophy_change is a no-op for guests
select is(
  (select applied_delta || ':' || new_total
   from public._apply_game_trophy_change('00000000-0000-0000-0000-000000009100', 'snake', 10, true, 500, now())),
  '0:0',
  '_apply_game_trophy_change returns 0:0 for guest'
);

-- 15..17: Leaderboards omit guest my_rank; chess ratings blocked
select ok(
  (public.get_leaderboard('overall')->'my_rank') = 'null'::jsonb,
  'get_leaderboard returns null my_rank for guest'
);
select ok(
  (public.get_chess_elo_leaderboard('rapid')->'my_rank') = 'null'::jsonb,
  'get_chess_elo_leaderboard returns null my_rank for guest'
);
select is(
  public.get_my_chess_ratings()->>'error',
  'guest_not_allowed',
  'get_my_chess_ratings rejects guest'
);

-- 18..22: Search, friends, and invites blocked/excluded
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000009101', true);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000009101","role":"authenticated"}', true);
select is(
  jsonb_array_length(public.search_players('guest')->'players'),
  0,
  'search_players excludes guest profiles'
);
select is(
  public.send_friend_request('00000000-0000-0000-0000-000000009100')->>'error',
  'player_unavailable',
  'regular user cannot friend request a guest'
);

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000009100', true);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000009100","role":"authenticated","is_anonymous":true}', true);
select is(
  public.search_players('pgtap')->>'error',
  'guest_not_allowed',
  'guest cannot search players'
);
select is(
  public.send_friend_request('00000000-0000-0000-0000-000000009101')->>'error',
  'guest_not_allowed',
  'guest cannot send friend requests'
);
select is(
  public.send_room_invite('AAAAAA', '00000000-0000-0000-0000-000000009101')->>'error',
  'guest_not_allowed',
  'guest cannot send room invites'
);

-- 23..26: Ranked queue and public room creation blocked for guests
select is(
  public.online_enqueue_chess_match('00000000-0000-0000-0000-000000009100', '10|0')->>'error',
  'guest_not_allowed',
  'guest cannot join ranked Chess queue'
);
select is(
  public.online_create_chess_room('00000000-0000-0000-0000-000000009100', true, '10|0')->>'error',
  'guest_private_only',
  'guest cannot create public Chess room'
);
select is(
  public.online_create_dots_room('00000000-0000-0000-0000-000000009100', true, 5)->>'error',
  'guest_private_only',
  'guest cannot create public Dots room'
);
select is(
  public.online_create_ludo_room('00000000-0000-0000-0000-000000009100', true, 2)->>'error',
  'guest_private_only',
  'guest cannot create public Ludo room'
);

-- 27..33: Private Chess room flow, public join blocks, and chat block
do $$
declare
  v_priv jsonb;
  v_priv_code text;
  v_pub_chess text;
  v_pub_dots text;
  v_pub_ludo text;
  v_join_priv jsonb;
  v_chat_u1 jsonb;
  v_chat_g1 jsonb;
begin
  v_priv := public.online_create_chess_room('00000000-0000-0000-0000-000000009100', false, '10|0');
  v_priv_code := v_priv->'room'->>'code';
  perform set_config(
    'test.g_priv_chess',
    (v_priv->>'ok') || ':' || coalesce(v_priv->'room'->'players'->0->>'username', '') || ':' || coalesce(v_priv->'room'->'players'->0->>'isGuest', '') || ':' || coalesce(v_priv->'room'->'players'->0->>'rating', 'NULL'),
    true
  );

  v_pub_chess := (public.online_create_chess_room('00000000-0000-0000-0000-000000009101', true, '10|0')->'room'->>'code');
  v_pub_dots := (public.online_create_dots_room('00000000-0000-0000-0000-000000009101', true, 5)->'room'->>'code');
  v_pub_ludo := (public.online_create_ludo_room('00000000-0000-0000-0000-000000009101', true, 2)->'room'->>'code');

  perform set_config('test.g_join_pub_chess', public.online_join_chess_room(v_pub_chess, '00000000-0000-0000-0000-000000009100')->>'error', true);
  perform set_config('test.g_join_pub_dots', public.online_join_dots_room(v_pub_dots, '00000000-0000-0000-0000-000000009100')->>'error', true);
  perform set_config('test.g_join_pub_ludo', public.online_join_ludo_room(v_pub_ludo, '00000000-0000-0000-0000-000000009100')->>'error', true);

  v_join_priv := public.online_join_chess_room(v_priv_code, '00000000-0000-0000-0000-000000009101');
  perform set_config(
    'test.g_join_priv',
    (v_join_priv->>'ok') || ':' ||
    (select coins::text from public.profiles where id = '00000000-0000-0000-0000-000000009100') || ':' ||
    (select coins::text from public.profiles where id = '00000000-0000-0000-0000-000000009101'),
    true
  );

  v_chat_u1 := public.online_send_chat_message(v_priv_code, '00000000-0000-0000-0000-000000009101', 'text', 'Hello');
  v_chat_g1 := public.online_send_chat_message(v_priv_code, '00000000-0000-0000-0000-000000009100', 'text', 'Hi');
  perform set_config('test.g_chat_block', (v_chat_u1->>'ok') || ':' || coalesce(v_chat_g1->>'error', ''), true);
  perform set_config('test.g_priv_code', v_priv_code, true);
end;
$$;
select is(current_setting('test.g_priv_chess', true), 'true:Guest:true:NULL', 'guest creates private Chess room with Guest name and null rating');
select is(current_setting('test.g_join_pub_chess', true), 'guest_private_only', 'guest cannot join public Chess room');
select is(current_setting('test.g_join_pub_dots', true), 'guest_private_only', 'guest cannot join public Dots room');
select is(current_setting('test.g_join_pub_ludo', true), 'guest_private_only', 'guest cannot join public Ludo room');
select is(current_setting('test.g_join_priv', true), 'true:0:800', 'regular player joins guest private Chess room and coins deduct cleanly');
select is(current_setting('test.g_chat_block', true), 'true:guest_not_allowed', 'guest cannot send room chat messages');
select is(
  public._is_room_participant(current_setting('test.g_priv_code', true)),
  false,
  '_is_room_participant blocks guest from reading room_messages'
);

-- 34: Settlement helper never refills a guest even with stale last_refill_at
do $$
declare
  v_room_json jsonb;
  v_room public.game_rooms%ROWTYPE;
  v_code text;
begin
  update public.profiles
    set coins = 500, last_refill_at = now() - interval '2 hours'
    where id = '00000000-0000-0000-0000-000000009100';

  v_room_json := public.online_create_dots_room('00000000-0000-0000-0000-000000009100', false, 5);
  v_code := v_room_json->'room'->>'code';
  perform public.online_join_dots_room(v_code, '00000000-0000-0000-0000-000000009102');

  -- Simulate match start charge for guest (500 -> 350)
  update public.profiles set coins = 350 where id = '00000000-0000-0000-0000-000000009100';
  select * into v_room from public.game_rooms where code = v_code;
  perform public._settle_dots_room_internal(
    v_room,
    v_room.state || '{"moveCount":8}'::jsonb,
    '00000000-0000-0000-0000-000000009100'::uuid,
    false,
    '{"reason":"SCORE"}'::jsonb,
    now()
  );
  perform set_config(
    'test.g_settle_coins',
    (select coins::text from public.profiles where id = '00000000-0000-0000-0000-000000009100'),
    true
  );
end;
$$;
select is(current_setting('test.g_settle_coins', true), '500', '_settle_dots_room_internal does not refill guest coins');

select * from finish();
rollback;
