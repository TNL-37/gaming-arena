begin;
create extension if not exists pgtap with schema extensions;

select plan(21);

select has_column('public', 'game_tickets', 'client_state', 'game_tickets.client_state exists');
select has_column('public', 'game_tickets', 'client_state_updated_at', 'game_tickets.client_state_updated_at exists');

select ok(not has_function_privilege('authenticated', 'public.solo_save_client_state(uuid, uuid, jsonb)', 'EXECUTE'), 'authenticated cannot execute solo_save_client_state');
select ok(not has_function_privilege('authenticated', 'public.solo_abandon_ticket(uuid, uuid)', 'EXECUTE'), 'authenticated cannot execute solo_abandon_ticket');
select ok(not has_function_privilege('authenticated', 'public.solo_get_active_sessions(uuid, text)', 'EXECUTE'), 'authenticated cannot execute solo_get_active_sessions');
select ok(not has_function_privilege('authenticated', 'public.solo_get_word_stats(uuid, text)', 'EXECUTE'), 'authenticated cannot execute solo_get_word_stats');

select ok(has_function_privilege('service_role', 'public.solo_save_client_state(uuid, uuid, jsonb)', 'EXECUTE'), 'service_role can execute solo_save_client_state');
select ok(has_function_privilege('service_role', 'public.solo_abandon_ticket(uuid, uuid)', 'EXECUTE'), 'service_role can execute solo_abandon_ticket');
select ok(has_function_privilege('service_role', 'public.solo_get_active_sessions(uuid, text)', 'EXECUTE'), 'service_role can execute solo_get_active_sessions');
select ok(has_function_privilege('service_role', 'public.solo_get_word_stats(uuid, text)', 'EXECUTE'), 'service_role can execute solo_get_word_stats');

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000g101', 'pgtap_p14_u1@example.com'),
  ('00000000-0000-0000-0000-00000000g102', 'pgtap_p14_u2@example.com')
on conflict (id) do nothing;

insert into public.profiles (id, username, is_guest, coins, streak, best_streak, last_refill_at) values
  ('00000000-0000-0000-0000-00000000g101', 'pgtap_p14_1', false, 1000, 0, 0, now()),
  ('00000000-0000-0000-0000-00000000g102', 'pgtap_p14_2', false, 1000, 0, 0, now())
on conflict (id) do nothing;

create temp table _p14_res (k text primary key, v jsonb);

do $$
declare
  v_u1 uuid := '00000000-0000-0000-0000-00000000g101';
  v_u2 uuid := '00000000-0000-0000-0000-00000000g102';
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_daily_id uuid;
  v_simple_id uuid;
  v_snake_id uuid;
  v_vd_after jsonb;
begin
  v_daily_id := (public.solo_start_game_session(
    v_u1, 'wordle', 'daily',
    jsonb_build_object('dateKey', to_char(v_today, 'YYYY-MM-DD'), 'target', 'crane')
  )->>'ticket_id')::uuid;

  v_simple_id := (public.solo_start_game_session(
    v_u1, 'wordle', 'simple',
    jsonb_build_object('target', 'apple')
  )->>'ticket_id')::uuid;

  v_snake_id := (public.solo_start_game_session(
    v_u1, 'snake', 'default',
    jsonb_build_object('seed', 'seed-xyz')
  )->>'ticket_id')::uuid;

  insert into _p14_res values (
    'save_snake',
    public.solo_save_client_state(v_u1, v_snake_id, '{"score":40,"mode":"MEDIUM","rngCount":7}'::jsonb)
  );
  insert into _p14_res values (
    'sessions_wordle',
    public.solo_get_active_sessions(v_u1, 'wordle')
  );
  insert into _p14_res values (
    'sessions_snake',
    public.solo_get_active_sessions(v_u1, 'snake')
  );

  select verification_data into v_vd_after from public.game_tickets where id = v_snake_id;
  insert into _p14_res values ('snake_vd', v_vd_after);

  insert into _p14_res values (
    'abandon_daily',
    public.solo_abandon_ticket(v_u1, v_daily_id)
  );
  insert into _p14_res values (
    'abandon_simple',
    public.solo_abandon_ticket(v_u1, v_simple_id)
  );
  insert into _p14_res values (
    'sessions_wordle_after',
    public.solo_get_active_sessions(v_u1, 'wordle')
  );

  -- Settled Wordle history for u2 (across daily + simple)
  insert into public.game_tickets (user_id, game_id, mode, entry_cost, status, score, daily_date, created_at, settled_at) values
    (v_u2, 'wordle', 'daily', 100, 'won', 5, v_today - 1, now() - interval '1 day 2 minutes', now() - interval '1 day'),
    (v_u2, 'wordle', 'simple', 100, 'lost', 6, null, now() - interval '2 hours 2 minutes', now() - interval '2 hours'),
    (v_u2, 'wordle', 'daily', 100, 'won', 3, v_today, now() - interval '1 hour 2 minutes', now() - interval '1 hour');

  insert into _p14_res values (
    'word_stats',
    public.solo_get_word_stats(v_u2, 'wordle')
  );
end;
$$;

select is((select (v->>'ok')::boolean from _p14_res where k = 'save_snake'), true, 'solo_save_client_state persists active snapshot');
select is((select v->'non_daily'->'client_state'->>'score' from _p14_res where k = 'sessions_snake'), '40', 'get_active_sessions restores non-daily client_state');
select is((select v->>'seed' from _p14_res where k = 'snake_vd'), 'seed-xyz', 'save_client_state does not overwrite verification_data');
select is((select v->>'error' from _p14_res where k = 'abandon_daily'), 'cannot_abandon_daily', 'cannot abandon daily ticket');
select is((select (v->>'ok')::boolean from _p14_res where k = 'abandon_simple'), true, 'can abandon non-daily ticket');
select is((select (v->'daily'->>'found')::boolean from _p14_res where k = 'sessions_wordle_after'), true, 'daily stays active after non-daily abandoned');
select is((select (v->'stats'->>'played')::int from _p14_res where k = 'word_stats'), 3, 'word stats counts played games');
select is((select (v->'stats'->>'won')::int from _p14_res where k = 'word_stats'), 2, 'word stats counts won games');
select is((select (v->'stats'->>'bestAttempt')::int from _p14_res where k = 'word_stats'), 3, 'word stats computes bestAttempt');
select is((select (v->'stats'->'distribution'->>'3')::int + (v->'stats'->'distribution'->>'5')::int from _p14_res where k = 'word_stats'), 2, 'word stats tracks attempt distribution');
select is((select (v->'daily_meta'->>'streak')::int from _p14_res where k = 'word_stats'), 2, 'word stats computes consecutive IST daily streak');

select * from finish();
rollback;
