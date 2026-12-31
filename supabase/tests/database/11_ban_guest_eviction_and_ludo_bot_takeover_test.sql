begin;
create extension if not exists pgtap with schema extensions;

select plan(19);

-- Function existence and execute privileges
select ok(to_regprocedure('public._handle_user_ban_rooms(uuid, timestamptz, boolean)') is not null, '_handle_user_ban_rooms exists');
select ok(to_regprocedure('public._ludo_player_exit_internal(public.game_rooms, uuid, text, timestamptz)') is not null, '_ludo_player_exit_internal exists');
select ok(not has_function_privilege('authenticated', 'public._handle_user_ban_rooms(uuid, timestamptz, boolean)', 'EXECUTE'), 'authenticated cannot execute _handle_user_ban_rooms');
select ok(not has_function_privilege('authenticated', 'public._ludo_player_exit_internal(public.game_rooms, uuid, text, timestamptz)', 'EXECUTE'), 'authenticated cannot execute _ludo_player_exit_internal');
select ok(has_function_privilege('service_role', 'public._handle_user_ban_rooms(uuid, timestamptz, boolean)', 'EXECUTE'), 'service_role can execute _handle_user_ban_rooms');
select ok(has_function_privilege('service_role', 'public._ludo_player_exit_internal(public.game_rooms, uuid, text, timestamptz)', 'EXECUTE'), 'service_role can execute _ludo_player_exit_internal');

-- Seed test users, profiles, and admin
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000e001', 'pgtap_e1@example.com'),
  ('00000000-0000-0000-0000-00000000e002', 'pgtap_e2@example.com'),
  ('00000000-0000-0000-0000-00000000e003', 'pgtap_e3@example.com'),
  ('00000000-0000-0000-0000-00000000e004', 'pgtap_e4@example.com'),
  ('00000000-0000-0000-0000-00000000e005', 'pgtap_e5@example.com'),
  ('00000000-0000-0000-0000-00000000e006', 'pgtap_e6@example.com'),
  ('00000000-0000-0000-0000-00000000e007', 'pgtap_e7@example.com'),
  ('00000000-0000-0000-0000-00000000e008', 'pgtap_e8@example.com'),
  ('00000000-0000-0000-0000-00000000e099', 'pgtap_ea@example.com')
on conflict (id) do nothing;

insert into public.profiles (id, username, coins, streak, best_streak, last_refill_at) values
  ('00000000-0000-0000-0000-00000000e001', 'pgtap_e1', 750, 0, 0, now()),
  ('00000000-0000-0000-0000-00000000e002', 'pgtap_e2', 1000, 0, 0, now()),
  ('00000000-0000-0000-0000-00000000e003', 'pgtap_e3', 750, 0, 0, now()),
  ('00000000-0000-0000-0000-00000000e004', 'pgtap_e4', 800, 3, 3, now()),
  ('00000000-0000-0000-0000-00000000e005', 'pgtap_e5', 800, 3, 3, now()),
  ('00000000-0000-0000-0000-00000000e006', 'pgtap_e6', 800, 0, 0, now()),
  ('00000000-0000-0000-0000-00000000e007', 'pgtap_e7', 850, 0, 0, now()),
  ('00000000-0000-0000-0000-00000000e008', 'pgtap_e8', 850, 0, 0, now()),
  ('00000000-0000-0000-0000-00000000e099', 'pgtap_ea', 1000, 0, 0, now())
on conflict (id) do nothing;

insert into public.admin_users (user_id) values
  ('00000000-0000-0000-0000-00000000e099')
on conflict do nothing;

-- Pre-stage e002 at 4 chat strikes so the next strike (strike 5) triggers auto-ban
insert into public.chat_warnings (user_id, strike_count, strike_timestamps, muted_until, last_violation_at, last_reason, updated_at) values
  ('00000000-0000-0000-0000-00000000e002', 4, array[now(), now(), now(), now()], null, now(), 'profanity_chat (EVW234)', now())
on conflict (user_id) do update set strike_count = 4, strike_timestamps = array[now(), now(), now(), now()], muted_until = null;

-- Seed rooms (each host has at most 1 waiting room)
insert into public.game_rooms (code, game_id, host_id, entry_cost, is_public, status, players, state, updated_at)
values
  -- Waiting room where guest e002 gets banned on strike 3
  (
    'EVW234', 'dots-and-boxes', '00000000-0000-0000-0000-00000000e001', 150, true, 'waiting',
    jsonb_build_array(
      jsonb_build_object('id', '00000000-0000-0000-0000-00000000e001', 'username', 'pgtap_e1', 'color', '#ec4899', 'score', 0),
      jsonb_build_object('id', '00000000-0000-0000-0000-00000000e002', 'username', 'pgtap_e2', 'color', '#22d3ee', 'score', 0)
    ),
    '{"gridSize":5}'::jsonb,
    now() - interval '2 minutes'
  ),
  -- Active Chess & Dots rooms (private) for mid-game ban-as-forfeit of e003
  (
    'EVCH01', 'chess', '00000000-0000-0000-0000-00000000e001', 100, false, 'playing',
    jsonb_build_array(
      jsonb_build_object('id', '00000000-0000-0000-0000-00000000e001', 'username', 'pgtap_e1', 'color', 'w'),
      jsonb_build_object('id', '00000000-0000-0000-0000-00000000e003', 'username', 'pgtap_e3', 'color', 'b')
    ),
    '{"fen":"rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1","turn":"w","ply":2}'::jsonb,
    now()
  ),
  (
    'EVDT01', 'dots-and-boxes', '00000000-0000-0000-0000-00000000e003', 150, false, 'playing',
    jsonb_build_array(
      jsonb_build_object('id', '00000000-0000-0000-0000-00000000e003', 'username', 'pgtap_e3', 'color', '#ec4899', 'score', 0),
      jsonb_build_object('id', '00000000-0000-0000-0000-00000000e001', 'username', 'pgtap_e1', 'color', '#22d3ee', 'score', 0)
    ),
    '{"gridSize":5,"turnIdx":0,"moveCount":2}'::jsonb,
    now()
  ),
  -- Active 3P ranked Ludo room for bot takeover, already_left, bot_turn, banned-bot commit, claim_disconnect, auto-win
  (
    'EVLU3P', 'ludo', '00000000-0000-0000-0000-00000000e004', 200, true, 'playing',
    jsonb_build_array(
      jsonb_build_object('id', '00000000-0000-0000-0000-00000000e001', 'username', 'pgtap_e1', 'slotId', 0, 'color', '#f43f5e', 'tokens', jsonb_build_array(0, -1, -1, -1)),
      jsonb_build_object('id', '00000000-0000-0000-0000-00000000e004', 'username', 'pgtap_e4', 'slotId', 1, 'color', '#22c55e', 'tokens', jsonb_build_array(0, -1, -1, -1)),
      jsonb_build_object('id', '00000000-0000-0000-0000-00000000e005', 'username', 'pgtap_e5', 'slotId', 2, 'color', '#facc15', 'tokens', jsonb_build_array(0, -1, -1, -1))
    ),
    jsonb_build_object('maxPlayers', 3, 'turnIdx', 1, 'dice', null, 'moveCount', 10, 'turnStartedAt', now() - interval '200 seconds'),
    now()
  ),
  -- Active Ludo room where a replacement bot wins all 4 tokens home
  (
    'EVLU4B', 'ludo', '00000000-0000-0000-0000-00000000e006', 200, false, 'playing',
    jsonb_build_array(
      jsonb_build_object('id', '00000000-0000-0000-0000-00000000e001', 'username', 'pgtap_e1', 'slotId', 0, 'color', '#f43f5e', 'isBot', true, 'leftReason', 'left', 'finalRank', 3, 'tokens', jsonb_build_array(56, 56, 56, 55)),
      jsonb_build_object('id', '00000000-0000-0000-0000-00000000e006', 'username', 'pgtap_e6', 'slotId', 1, 'color', '#22c55e', 'tokens', jsonb_build_array(-1, -1, -1, -1)),
      jsonb_build_object('id', '00000000-0000-0000-0000-00000000e007', 'username', 'pgtap_e7', 'slotId', 2, 'color', '#facc15', 'tokens', jsonb_build_array(-1, -1, -1, -1))
    ),
    '{"maxPlayers":4,"turnIdx":0,"dice":1,"moveCount":12}'::jsonb,
    now()
  ),
  -- Active 4P Ludo room where e006 is banned mid-game
  (
    'EVLU4P', 'ludo', '00000000-0000-0000-0000-00000000e007', 200, false, 'playing',
    jsonb_build_array(
      jsonb_build_object('id', '00000000-0000-0000-0000-00000000e001', 'username', 'pgtap_e1', 'slotId', 0, 'color', '#f43f5e', 'tokens', jsonb_build_array(0, -1, -1, -1)),
      jsonb_build_object('id', '00000000-0000-0000-0000-00000000e006', 'username', 'pgtap_e6', 'slotId', 1, 'color', '#22c55e', 'tokens', jsonb_build_array(0, -1, -1, -1)),
      jsonb_build_object('id', '00000000-0000-0000-0000-00000000e007', 'username', 'pgtap_e7', 'slotId', 2, 'color', '#facc15', 'tokens', jsonb_build_array(0, -1, -1, -1)),
      jsonb_build_object('id', '00000000-0000-0000-0000-00000000e008', 'username', 'pgtap_e8', 'slotId', 3, 'color', '#3b82f6', 'tokens', jsonb_build_array(0, -1, -1, -1))
    ),
    '{"maxPlayers":4,"turnIdx":0,"dice":null,"moveCount":10}'::jsonb,
    now()
  ),
  -- Active 2P Ludo room where resign ends immediately
  (
    'EVLU2P', 'ludo', '00000000-0000-0000-0000-00000000e008', 150, false, 'playing',
    jsonb_build_array(
      jsonb_build_object('id', '00000000-0000-0000-0000-00000000e007', 'username', 'pgtap_e7', 'slotId', 0, 'color', '#f43f5e', 'tokens', jsonb_build_array(0, -1, -1, -1)),
      jsonb_build_object('id', '00000000-0000-0000-0000-00000000e008', 'username', 'pgtap_e8', 'slotId', 2, 'color', '#facc15', 'tokens', jsonb_build_array(0, -1, -1, -1))
    ),
    '{"maxPlayers":2,"turnIdx":0,"dice":null,"moveCount":10}'::jsonb,
    now()
  );

-- Pending invite sent TO e002 (must expire when e002 gets banned)
insert into public.room_invites (room_code, game_id, from_user_id, to_user_id, is_public, entry_cost, status)
values
  ('EVW234', 'dots-and-boxes', '00000000-0000-0000-0000-00000000e001', '00000000-0000-0000-0000-00000000e002', true, 150, 'pending');

-- Keep e005 marked online in room_presence for EVLU3P
insert into public.room_presence (room_code, user_id, last_seen_at)
values
  ('EVLU3P', '00000000-0000-0000-0000-00000000e005', now());

-- Scenario 1: Strike 5 on waiting-room guest evicts guest, keeps room open & timer intact, expires to_user_id invite
select set_config(
  'pgtap.res',
  public.online_record_chat_strike('00000000-0000-0000-0000-00000000e002', 'EVW234', 'profanity_chat')::text,
  true
);

select ok(
  (current_setting('pgtap.res')::jsonb->>'banned')::boolean = true
  and (select status from public.game_rooms where code = 'EVW234') = 'waiting'
  and (select jsonb_array_length(players) from public.game_rooms where code = 'EVW234') = 1
  and (select players->0->>'id' from public.game_rooms where code = 'EVW234') = '00000000-0000-0000-0000-00000000e001'
  and (select updated_at < now() - interval '1 minute' from public.game_rooms where code = 'EVW234')
  and (select status from public.room_invites where room_code = 'EVW234' and to_user_id = '00000000-0000-0000-0000-00000000e002') = 'expired',
  'strike 5 on guest evicts guest from waiting room, preserves AFK timer, and expires pending to_user_id invite'
);

-- Authenticate as admin e099 for admin_set_ban tests
select set_config(
  'request.jwt.claims',
  json_build_object('sub', '00000000-0000-0000-0000-00000000e099', 'role', 'authenticated')::text,
  true
);
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000e099', true);

-- Scenario 2: Admin ban of e003 forfeits active Chess (EVCH01) and Dots (EVDT01) rooms
select set_config(
  'pgtap.res',
  public.admin_set_ban('00000000-0000-0000-0000-00000000e003', true, 'Mid-game test ban')::text,
  true
);

select ok(
  (current_setting('pgtap.res')::jsonb->>'forfeited_active_rooms')::integer = 2
  and (select status from public.game_rooms where code = 'EVCH01') = 'finished'
  and (select winner_id from public.game_rooms where code = 'EVCH01') = '00000000-0000-0000-0000-00000000e001'
  and (select state->'result'->>'reason' from public.game_rooms where code = 'EVCH01') like '%WAS SUSPENDED%',
  'admin ban mid-game forfeits active Chess room and awards win with WAS SUSPENDED reason'
);

select ok(
  (select status from public.game_rooms where code = 'EVDT01') = 'finished'
  and (select winner_id from public.game_rooms where code = 'EVDT01') = '00000000-0000-0000-0000-00000000e001'
  and (select state->'result'->>'reason' from public.game_rooms where code = 'EVDT01') like '%WAS SUSPENDED%'
  and (select coins from public.profiles where id = '00000000-0000-0000-0000-00000000e001') = 1000,
  'admin ban mid-game forfeits active Dots room and pays winner entry_cost refunds (750 + 100 + 150 = 1000)'
);

-- Scenario 3a: 3P ranked Ludo first voluntary leave -> bot takeover at 3rd place
select set_config(
  'pgtap.res',
  public.online_finish_ludo_room('EVLU3P', '00000000-0000-0000-0000-00000000e004', 'resign')::text,
  true
);

select ok(
  (current_setting('pgtap.res')::jsonb->>'ok')::boolean = true
  and (current_setting('pgtap.res')::jsonb->>'left')::boolean = true
  and (current_setting('pgtap.res')::jsonb->>'settled')::boolean = false
  and (select status from public.game_rooms where code = 'EVLU3P') = 'playing'
  and (select (players->1->>'isBot')::boolean from public.game_rooms where code = 'EVLU3P') = true
  and (select players->1->>'leftReason' from public.game_rooms where code = 'EVLU3P') = 'left'
  and (select (players->1->>'finalRank')::integer from public.game_rooms where code = 'EVLU3P') = 3
  and (select (state->>'moveCount')::integer from public.game_rooms where code = 'EVLU3P') = 11,
  '3P Ludo first leave converts seat to bot in 3rd place and increments moveCount'
);

-- Scenario 3b: Repeat resign on bot seat is rejected
select is(
  public.online_finish_ludo_room('EVLU3P', '00000000-0000-0000-0000-00000000e004', 'resign')->>'error',
  'already_left',
  'already-left Ludo player cannot resign again'
);

-- Scenario 3c: Timeout claim on bot turn is rejected even when turnStartedAt > 180s ago
select is(
  public.online_finish_ludo_room('EVLU3P', '00000000-0000-0000-0000-00000000e001', 'claim_timeout')->>'error',
  'bot_turn',
  'cannot claim timeout on a bot-controlled Ludo turn'
);

-- Scenario 3d: Banning an already-bot seat does not double-forfeit the match
select set_config(
  'pgtap.res',
  public.admin_set_ban('00000000-0000-0000-0000-00000000e004', true, 'Post-leave ban')::text,
  true
);

select ok(
  (current_setting('pgtap.res')::jsonb->>'banned')::boolean = true
  and (current_setting('pgtap.res')::jsonb->>'forfeited_active_rooms')::integer = 0
  and (select status from public.game_rooms where code = 'EVLU3P') = 'playing',
  'banning an already-bot Ludo seat does not re-forfeit the room'
);

-- Scenario 3e: online_commit_ludo_state permits bot turn commit even though original user e004 is banned
select set_config(
  'pgtap.res',
  public.online_commit_ludo_state(
    'EVLU3P',
    11,
    (select players from public.game_rooms where code = 'EVLU3P'),
    jsonb_build_object('maxPlayers', 3, 'turnIdx', 2, 'dice', null, 'moveCount', 12),
    null,
    false,
    null
  )::text,
  true
);

select ok(
  (current_setting('pgtap.res')::jsonb->>'ok')::boolean = true
  and (select (state->>'moveCount')::integer from public.game_rooms where code = 'EVLU3P') = 12
  and (select (state->>'turnIdx')::integer from public.game_rooms where code = 'EVLU3P') = 2,
  'online_commit_ludo_state allows bot seat moves even after original owner is banned'
);

-- Scenario 3f: claim_disconnect ignores bot seat e004 and checks remaining online human e005
select is(
  public.online_finish_ludo_room('EVLU3P', '00000000-0000-0000-0000-00000000e001', 'claim_disconnect')->>'error',
  'disconnect_grace_active',
  'claim_disconnect ignores bot seat and respects active human presence'
);

-- Scenario 3g: 2nd leave in 3P Ludo triggers immediate auto-win for last remaining human e001
select set_config(
  'pgtap.res',
  public.online_finish_ludo_room('EVLU3P', '00000000-0000-0000-0000-00000000e005', 'resign')::text,
  true
);

select ok(
  (current_setting('pgtap.res')::jsonb->>'settled')::boolean = true
  and (select status from public.game_rooms where code = 'EVLU3P') = 'finished'
  and (select winner_id from public.game_rooms where code = 'EVLU3P') = '00000000-0000-0000-0000-00000000e001'
  and (select (players->0->>'finalRank')::integer from public.game_rooms where code = 'EVLU3P') = 1
  and (select (players->2->>'finalRank')::integer from public.game_rooms where code = 'EVLU3P') = 2
  and (select coins from public.profiles where id = '00000000-0000-0000-0000-00000000e001') = 1200
  and (select coins from public.profiles where id = '00000000-0000-0000-0000-00000000e004') = 800
  and (select coins from public.profiles where id = '00000000-0000-0000-0000-00000000e005') = 800
  and (select streak from public.profiles where id = '00000000-0000-0000-0000-00000000e004') = 0
  and (select streak from public.profiles where id = '00000000-0000-0000-0000-00000000e005') = 0
  and (select (state->'settlement'->'trophy_changes'->'00000000-0000-0000-0000-00000000e004'->>'forfeited')::boolean from public.game_rooms where code = 'EVLU3P') = true
  and (select (state->'settlement'->'trophy_changes'->'00000000-0000-0000-0000-00000000e005'->>'delta')::integer from public.game_rooms where code = 'EVLU3P') = 0
  and (select (state->'settlement'->'trophy_changes'->'00000000-0000-0000-0000-00000000e001'->>'delta')::integer from public.game_rooms where code = 'EVLU3P') > 0,
  '3P Ludo 2nd leave triggers auto-win with no refund/trophies and reset streaks for bot seats'
);

-- Scenario 4: Bot winning all 4 tokens yields winner_id = NULL, type = 'bot_win', payout = 0
select set_config(
  'pgtap.res',
  public.online_commit_ludo_state(
    'EVLU4B',
    12,
    jsonb_build_array(
      jsonb_build_object('id', '00000000-0000-0000-0000-00000000e001', 'username', 'pgtap_e1', 'slotId', 0, 'color', '#f43f5e', 'isBot', true, 'leftReason', 'left', 'finalRank', 3, 'tokens', jsonb_build_array(56, 56, 56, 56)),
      jsonb_build_object('id', '00000000-0000-0000-0000-00000000e006', 'username', 'pgtap_e6', 'slotId', 1, 'color', '#22c55e', 'tokens', jsonb_build_array(-1, -1, -1, -1)),
      jsonb_build_object('id', '00000000-0000-0000-0000-00000000e007', 'username', 'pgtap_e7', 'slotId', 2, 'color', '#facc15', 'tokens', jsonb_build_array(-1, -1, -1, -1))
    ),
    jsonb_build_object('maxPlayers', 4, 'turnIdx', 0, 'dice', null, 'moveCount', 13),
    null,
    false,
    jsonb_build_object('isOver', true, 'winnerId', null, 'isBotWin', true, 'reason', 'BOT (@pgtap_e1) TAKES 1ST PLACE!')
  )::text,
  true
);

select ok(
  (select status from public.game_rooms where code = 'EVLU4B') = 'finished'
  and (select winner_id is null from public.game_rooms where code = 'EVLU4B')
  and (select state->'settlement'->>'type' from public.game_rooms where code = 'EVLU4B') = 'bot_win'
  and (select (state->'settlement'->>'payout')::integer from public.game_rooms where code = 'EVLU4B') = 0
  and (select coins from public.profiles where id = '00000000-0000-0000-0000-00000000e001') = 1200
  and (select coins from public.profiles where id = '00000000-0000-0000-0000-00000000e006') = 800,
  'replacement bot finishing first settles as bot_win with NULL winner_id and zero payout'
);

-- Scenario 5: Mid-game admin ban in 4P Ludo converts banned seat to bot in 4th place
select set_config(
  'pgtap.res',
  public.admin_set_ban('00000000-0000-0000-0000-00000000e006', true, 'Mid-game 4P ban')::text,
  true
);

select ok(
  (current_setting('pgtap.res')::jsonb->>'forfeited_active_rooms')::integer = 1
  and (select status from public.game_rooms where code = 'EVLU4P') = 'playing'
  and (select (players->1->>'isBot')::boolean from public.game_rooms where code = 'EVLU4P') = true
  and (select players->1->>'leftReason' from public.game_rooms where code = 'EVLU4P') = 'suspended'
  and (select (players->1->>'finalRank')::integer from public.game_rooms where code = 'EVLU4P') = 4,
  'mid-game ban in 4P Ludo assigns bot to banned seat in 4th place and keeps room playing'
);

-- Scenario 6: 2P Ludo resign finishes immediately and awards opponent
select set_config(
  'pgtap.res',
  public.online_finish_ludo_room('EVLU2P', '00000000-0000-0000-0000-00000000e008', 'resign')::text,
  true
);

select ok(
  (current_setting('pgtap.res')::jsonb->>'settled')::boolean = true
  and (select status from public.game_rooms where code = 'EVLU2P') = 'finished'
  and (select winner_id from public.game_rooms where code = 'EVLU2P') = '00000000-0000-0000-0000-00000000e007'
  and (select players->1->>'leftReason' from public.game_rooms where code = 'EVLU2P') = 'left'
  and (select (players->1->>'finalRank')::integer from public.game_rooms where code = 'EVLU2P') = 2
  and (select coins from public.profiles where id = '00000000-0000-0000-0000-00000000e007') = 1000
  and (select coins from public.profiles where id = '00000000-0000-0000-0000-00000000e008') = 850,
  '2P Ludo resign finishes immediately and awards win to remaining player'
);

select * from finish();
rollback;