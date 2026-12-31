begin;
create extension if not exists pgtap with schema extensions;

select plan(25);

select has_table('public', 'room_messages', 'room_messages table exists');
select has_table('public', 'chat_warnings', 'chat_warnings table exists');
select has_table('public', 'ban_appeals', 'ban_appeals table exists');
select has_column('public', 'chat_warnings', 'strike_timestamps', 'chat_warnings.strike_timestamps exists');
select has_column('public', 'chat_warnings', 'muted_until', 'chat_warnings.muted_until exists');

select ok(exists (
  select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'room_messages' and c.relrowsecurity
), 'RLS enabled on room_messages');
select ok(exists (
  select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'chat_warnings' and c.relrowsecurity
), 'RLS enabled on chat_warnings');
select ok(exists (
  select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'ban_appeals' and c.relrowsecurity
), 'RLS enabled on ban_appeals');

select ok(not has_table_privilege('authenticated', 'public.room_messages', 'INSERT'), 'authenticated cannot insert room_messages directly');
select ok(not has_table_privilege('authenticated', 'public.chat_warnings', 'INSERT'), 'authenticated cannot insert chat_warnings directly');
select ok(not has_table_privilege('authenticated', 'public.ban_appeals', 'INSERT'), 'authenticated cannot insert ban_appeals directly');

select ok(not has_function_privilege('authenticated', 'public.online_send_chat_message(text, uuid, text, text)', 'EXECUTE'), 'authenticated cannot execute online_send_chat_message');
select ok(not has_function_privilege('authenticated', 'public.online_record_chat_strike(uuid, text, text)', 'EXECUTE'), 'authenticated cannot execute online_record_chat_strike');
select ok(not has_function_privilege('authenticated', 'public.online_submit_ban_appeal(uuid, text, text)', 'EXECUTE'), 'authenticated cannot execute online_submit_ban_appeal');
select ok(has_function_privilege('service_role', 'public.online_record_chat_strike(uuid, text, text)', 'EXECUTE'), 'service_role can execute online_record_chat_strike');

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000d001', 'pgtap_ch1@example.com'),
  ('00000000-0000-0000-0000-00000000d002', 'pgtap_ch2@example.com'),
  ('00000000-0000-0000-0000-00000000d003', 'pgtap_ch3@example.com'),
  ('00000000-0000-0000-0000-00000000d004', 'pgtap_ch4@example.com'),
  ('00000000-0000-0000-0000-00000000d099', 'pgtap_adm@example.com')
on conflict (id) do nothing;

insert into public.profiles (id, username, coins, last_refill_at) values
  ('00000000-0000-0000-0000-00000000d001', 'pgtap_ch1', 1000, now()),
  ('00000000-0000-0000-0000-00000000d002', 'pgtap_ch2', 1000, now()),
  ('00000000-0000-0000-0000-00000000d003', 'pgtap_ch3', 1000, now()),
  ('00000000-0000-0000-0000-00000000d004', 'pgtap_ch4', 1000, now()),
  ('00000000-0000-0000-0000-00000000d099', 'pgtap_adm', 1000, now())
on conflict (id) do nothing;

insert into public.admin_users (user_id) values
  ('00000000-0000-0000-0000-00000000d099')
on conflict do nothing;

insert into public.game_rooms (code, game_id, host_id, entry_cost, is_public, status, players, state, updated_at)
values
  (
    'CM2345', 'dots-and-boxes', '00000000-0000-0000-0000-00000000d001', 150, true, 'waiting',
    jsonb_build_array(
      jsonb_build_object('id', '00000000-0000-0000-0000-00000000d001', 'username', 'pgtap_ch1', 'color', '#ec4899', 'score', 0),
      jsonb_build_object('id', '00000000-0000-0000-0000-00000000d002', 'username', 'pgtap_ch2', 'color', '#22d3ee', 'score', 0)
    ),
    '{"gridSize":5}'::jsonb,
    now()
  ),
  (
    'CM6789', 'dots-and-boxes', '00000000-0000-0000-0000-00000000d002', 150, true, 'waiting',
    jsonb_build_array(
      jsonb_build_object('id', '00000000-0000-0000-0000-00000000d002', 'username', 'pgtap_ch2', 'color', '#ec4899', 'score', 0)
    ),
    '{"gridSize":5}'::jsonb,
    now()
  );

insert into public.room_invites (room_code, game_id, from_user_id, to_user_id, is_public, entry_cost, status)
values
  ('CM2345', 'dots-and-boxes', '00000000-0000-0000-0000-00000000d001', '00000000-0000-0000-0000-00000000d003', true, 150, 'pending'),
  ('CM6789', 'dots-and-boxes', '00000000-0000-0000-0000-00000000d002', '00000000-0000-0000-0000-00000000d003', true, 150, 'pending');

select is(
  (public.online_send_chat_message('CM2345', '00000000-0000-0000-0000-00000000d001', 'text', 'GLHF!')->>'ok')::boolean,
  true,
  'room participant can send chat message'
);

select is(
  public.online_send_chat_message('CM2345', '00000000-0000-0000-0000-00000000d003', 'text', 'Hi!')->>'error',
  'not_in_room',
  'non-participant cannot send chat message'
);

select is(
  public.online_send_chat_message('CM2345', '00000000-0000-0000-0000-00000000d001', 'text', 'Spam')->>'error',
  'rate_limited',
  'back-to-back chat message within 1s is rate limited'
);

select ok(
  (public.online_record_chat_strike('00000000-0000-0000-0000-00000000d001', 'CM2345', 'profanity_chat')->>'strikes')::int = 1
  and (public.online_record_chat_strike('00000000-0000-0000-0000-00000000d001', 'CM2345', 'profanity_chat')->>'banned')::boolean = false,
  'strikes 1 and 2 warn user without muting or banning'
);

select set_config(
  'pgtap.res',
  public.online_record_chat_strike('00000000-0000-0000-0000-00000000d001', 'CM2345', 'profanity_chat')::text,
  true
);

select ok(
  (current_setting('pgtap.res')::jsonb->>'strikes')::int = 3
  and (current_setting('pgtap.res')::jsonb->>'muted')::boolean = true
  and (current_setting('pgtap.res')::jsonb->>'banned')::boolean = false
  and not exists (select 1 from public.banned_users where user_id = '00000000-0000-0000-0000-00000000d001')
  and public.online_send_chat_message('CM2345', '00000000-0000-0000-0000-00000000d001', 'quick', 'GG!')->>'error' = 'chat_muted'
  and public.online_send_chat_message('CM2345', '00000000-0000-0000-0000-00000000d001', 'text', 'Hello')->>'error' = 'chat_muted'
  and public.online_record_chat_strike('00000000-0000-0000-0000-00000000d001', 'CM2345', 'profanity_chat')->>'error' = 'chat_muted',
  'strike 3 mutes chat for 24h (blocking text, quick-chat, and extra strikes) without banning'
);

-- Simulate 24h mute expiring inside the 30-day window, then test strikes 4 and 5
update public.chat_warnings
  set muted_until = now() - interval '1 minute'
  where user_id = '00000000-0000-0000-0000-00000000d001';

select set_config(
  'pgtap.res4',
  public.online_record_chat_strike('00000000-0000-0000-0000-00000000d001', 'CM2345', 'profanity_chat')::text,
  true
);
select set_config(
  'pgtap.res5',
  public.online_record_chat_strike('00000000-0000-0000-0000-00000000d001', 'CM2345', 'profanity_chat')::text,
  true
);

select ok(
  (current_setting('pgtap.res4')::jsonb->>'strikes')::int = 4
  and (current_setting('pgtap.res4')::jsonb->>'banned')::boolean = false
  and (current_setting('pgtap.res5')::jsonb->>'strikes')::int = 5
  and (current_setting('pgtap.res5')::jsonb->>'banned')::boolean = true
  and exists (select 1 from public.banned_users where user_id = '00000000-0000-0000-0000-00000000d001')
  and (select status from public.game_rooms where code = 'CM2345') = 'cancelled'
  and (select status from public.room_invites where room_code = 'CM2345' limit 1) = 'expired',
  'strike 4 warns and strike 5 auto-bans user, cancels waiting rooms, and expires pending invites'
);

-- Test 30-day rolling strike expiration
insert into public.chat_warnings (user_id, strike_count, strike_timestamps, muted_until, last_violation_at, last_reason, updated_at)
values (
  '00000000-0000-0000-0000-00000000d004',
  4,
  array[now() - interval '35 days', now() - interval '34 days', now() - interval '32 days', now() - interval '31 days'],
  null,
  now() - interval '31 days',
  'profanity_chat (OLD)',
  now() - interval '31 days'
);

select is(
  (public.online_record_chat_strike('00000000-0000-0000-0000-00000000d004', 'CM2345', 'profanity_chat')->>'strikes')::int,
  1,
  'strikes older than 30 days expire and next violation starts at strike 1'
);

select ok(
  (public.online_record_chat_strike('00000000-0000-0000-0000-00000000d099', 'CM2345', 'profanity_chat')->>'strikes')::int = 1
  and (public.online_record_chat_strike('00000000-0000-0000-0000-00000000d099', 'CM2345', 'profanity_chat')->>'strikes')::int = 2
  and (public.online_record_chat_strike('00000000-0000-0000-0000-00000000d099', 'CM2345', 'profanity_chat')->>'muted')::boolean = false
  and (public.online_record_chat_strike('00000000-0000-0000-0000-00000000d099', 'CM2345', 'profanity_chat')->>'strikes')::int = 4
  and (public.online_record_chat_strike('00000000-0000-0000-0000-00000000d099', 'CM2345', 'profanity_chat')->>'admin_exempt')::boolean = true
  and not exists (select 1 from public.banned_users where user_id = '00000000-0000-0000-0000-00000000d099'),
  'admin account is exempt from automatic mute on strike 3 and ban on strike 5'
);

select ok(
  (public.online_submit_ban_appeal('00000000-0000-0000-0000-00000000d001', 'pgtap_ch1@example.com', 'Please restore my account, I will keep chat clean.')->>'ok')::boolean = true
  and (public.online_submit_ban_appeal('00000000-0000-0000-0000-00000000d001', 'pgtap_ch1@example.com', 'Second appeal attempt within 24 hours.')->>'error') = 'appeal_rate_limited',
  'online_submit_ban_appeal stores appeal and enforces 24h rate limit'
);

-- Act as admin
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000d099', true);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000d099","role":"authenticated"}', true);

select set_config(
  'pgtap.res',
  public.admin_set_ban('00000000-0000-0000-0000-00000000d001', false, null)::text,
  true
);

select ok(
  (current_setting('pgtap.res')::jsonb->>'ok')::boolean = true
  and not exists (select 1 from public.banned_users where user_id = '00000000-0000-0000-0000-00000000d001')
  and (select strike_count from public.chat_warnings where user_id = '00000000-0000-0000-0000-00000000d001') = 0
  and (select cardinality(strike_timestamps) from public.chat_warnings where user_id = '00000000-0000-0000-0000-00000000d001') = 0
  and (select muted_until from public.chat_warnings where user_id = '00000000-0000-0000-0000-00000000d001') is null
  and (select status from public.ban_appeals where user_id = '00000000-0000-0000-0000-00000000d001' limit 1) = 'accepted',
  'admin unban removes ban, resets chat_warnings/timestamps/mute, and marks pending appeals accepted'
);

select set_config(
  'pgtap.res',
  public.admin_set_ban('00000000-0000-0000-0000-00000000d002', true, 'Manual test ban')::text,
  true
);

select ok(
  (current_setting('pgtap.res')::jsonb->>'ok')::boolean = true
  and (select status from public.room_invites where room_code = 'CM6789' limit 1) = 'expired',
  'admin ban succeeds and expires pending room invites via from_user_id'
);

select * from finish();
rollback;
