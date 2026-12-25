begin;
create extension if not exists pgtap with schema extensions;

select plan(24);

-- 1..9: Column and privilege checks
select has_column('public', 'game_tickets', 'verification_data', 'game_tickets.verification_data exists');
select ok(not has_function_privilege('anon', 'public.start_game_session(text, text)', 'EXECUTE'), 'anon cannot execute start_game_session');
select ok(not has_function_privilege('authenticated', 'public.start_game_session(text, text)', 'EXECUTE'), 'authenticated cannot execute start_game_session');
select ok(not has_function_privilege('anon', 'public.finish_game_session(uuid, boolean, integer)', 'EXECUTE'), 'anon cannot execute finish_game_session');
select ok(not has_function_privilege('authenticated', 'public.finish_game_session(uuid, boolean, integer)', 'EXECUTE'), 'authenticated cannot execute finish_game_session');
select ok(not has_function_privilege('authenticated', 'public.solo_start_game_session(uuid, text, text, jsonb)', 'EXECUTE'), 'authenticated cannot execute solo_start_game_session');
select ok(not has_function_privilege('authenticated', 'public.solo_finish_game_session(uuid, uuid, boolean, integer, boolean)', 'EXECUTE'), 'authenticated cannot execute solo_finish_game_session');
select ok(has_function_privilege('service_role', 'public.solo_start_game_session(uuid, text, text, jsonb)', 'EXECUTE'), 'service_role can execute solo_start_game_session');
select ok(has_function_privilege('service_role', 'public.solo_finish_game_session(uuid, uuid, boolean, integer, boolean)', 'EXECUTE'), 'service_role can execute solo_finish_game_session');

-- Seed two regular users and one guest
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000a101', 'pgtap_solo_u1@example.com'),
  ('00000000-0000-0000-0000-00000000a102', 'pgtap_solo_u2@example.com')
on conflict (id) do nothing;

insert into auth.users (id, email, is_anonymous) values
  ('00000000-0000-0000-0000-00000000a103', null, true)
on conflict (id) do nothing;

insert into public.profiles (id, username, is_guest, coins, streak, best_streak, last_refill_at) values
  ('00000000-0000-0000-0000-00000000a101', 'pgtap_su1', false, 1000, 0, 0, now()),
  ('00000000-0000-0000-0000-00000000a102', 'pgtap_su2', false, 1000, 0, 0, now()),
  ('00000000-0000-0000-0000-00000000a103', 'guest_pgtapsolo1', true, 500, 0, 0, now())
on conflict (id) do nothing;

-- 10..12: Runtime 42501 checks for authenticated role
do $$
begin
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000a101', true);
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000a101","role":"authenticated"}', true);

  begin
    set local role authenticated;
    perform public.finish_game_session('00000000-0000-0000-0000-000000000001'::uuid, true, 999);
    reset role;
    perform set_config('test.fin_err', 'NO_ERROR', true);
  exception when insufficient_privilege then
    perform set_config('test.fin_err', sqlstate, true);
  end;

  begin
    set local role authenticated;
    perform public.start_game_session('snake', 'default');
    reset role;
    perform set_config('test.start_err', 'NO_ERROR', true);
  exception when insufficient_privilege then
    perform set_config('test.start_err', sqlstate, true);
  end;

  begin
    set local role authenticated;
    perform id from public.game_tickets limit 1;
    reset role;
    perform set_config('test.tbl_err', 'NO_ERROR', true);
  exception when insufficient_privilege then
    perform set_config('test.tbl_err', sqlstate, true);
  end;
end;
$$;
select is(current_setting('test.fin_err', true), '42501', 'authenticated direct finish_game_session raises 42501');
select is(current_setting('test.start_err', true), '42501', 'authenticated direct start_game_session raises 42501');
select is(current_setting('test.tbl_err', true), '42501', 'authenticated SELECT game_tickets raises 42501');

-- 13..24: Service-role solo session verification flows
do $$
declare
  v_start jsonb;
  v_t1 uuid;
  v_unver jsonb;
  v_cross jsonb;
  v_fast jsonb;
  v_win jsonb;
  v_dup jsonb;
  v_loss_start jsonb;
  v_t2 uuid;
  v_loss jsonb;
  v_g_start jsonb;
  v_tg uuid;
  v_g_win jsonb;
  v_pvp_start jsonb;
  v_tp uuid;
  v_pvp_unver jsonb;
begin
  v_start := public.solo_start_game_session(
    '00000000-0000-0000-0000-00000000a101',
    'snake',
    'default',
    '{"seed":"abc123"}'::jsonb
  );
  v_t1 := (v_start->>'ticket_id')::uuid;
  perform set_config('test.s_start', (v_start->>'ok') || ':' || (v_start->>'coins'), true);
  perform set_config(
    'test.s_vdata',
    (select verification_data->>'seed' from public.game_tickets where id = v_t1),
    true
  );

  -- Unverified win blocked
  v_unver := public.solo_finish_game_session('00000000-0000-0000-0000-00000000a101', v_t1, true, 500, false);
  perform set_config('test.s_unver', v_unver->>'error', true);

  -- Wrong user rejected
  v_cross := public.solo_finish_game_session('00000000-0000-0000-0000-00000000a102', v_t1, true, 500, true);
  perform set_config('test.s_cross', v_cross->>'error', true);

  -- Too fast rejected even when verified
  v_fast := public.solo_finish_game_session('00000000-0000-0000-0000-00000000a101', v_t1, true, 120, true);
  perform set_config('test.s_fast', v_fast->>'error', true);

  -- Age ticket and settle verified win
  update public.game_tickets set created_at = now() - interval '30 seconds' where id = v_t1;
  v_win := public.solo_finish_game_session('00000000-0000-0000-0000-00000000a101', v_t1, true, 120, true);
  perform set_config(
    'test.s_win',
    (v_win->>'ok') || ':' || (v_win->>'coins') || ':' || (v_win->>'streak') || ':' || ((v_win->>'trophies')::integer > 0)::text,
    true
  );

  -- Double settle blocked
  v_dup := public.solo_finish_game_session('00000000-0000-0000-0000-00000000a101', v_t1, true, 120, true);
  perform set_config('test.s_dup', v_dup->>'error', true);

  -- Unverified loss succeeds without overwriting best_score (120)
  v_loss_start := public.solo_start_game_session('00000000-0000-0000-0000-00000000a101', 'snake', 'default', '{"seed":"def456"}'::jsonb);
  v_t2 := (v_loss_start->>'ticket_id')::uuid;
  v_loss := public.solo_finish_game_session('00000000-0000-0000-0000-00000000a101', v_t2, false, 9999, false);
  perform set_config('test.s_loss_ok', (v_loss->>'ok') || ':' || coalesce((select score::text from public.game_tickets where id = v_t2), 'NULL'), true);
  perform set_config('test.s_best_score', (select best_score::text from public.leaderboard_scores where user_id = '00000000-0000-0000-0000-00000000a101' and game_id = 'snake'), true);

  -- Guest verified win: 1.0x refund, 0 streak, 0 trophies, no refill
  update public.profiles set last_refill_at = now() - interval '3 hours' where id = '00000000-0000-0000-0000-00000000a103';
  v_g_start := public.solo_start_game_session('00000000-0000-0000-0000-00000000a103', 'snake', 'default', '{"seed":"g1"}'::jsonb);
  v_tg := (v_g_start->>'ticket_id')::uuid;
  update public.game_tickets set created_at = now() - interval '30 seconds' where id = v_tg;
  v_g_win := public.solo_finish_game_session('00000000-0000-0000-0000-00000000a103', v_tg, true, 100, true);
  perform set_config(
    'test.s_gwin',
    (v_g_win->>'ok') || ':' || (v_g_win->>'coins') || ':' || (v_g_win->>'trophies') || ':' || (v_g_win->>'streak'),
    true
  );

  -- local_pvp unverified win also blocked
  v_pvp_start := public.solo_start_game_session('00000000-0000-0000-0000-00000000a101', 'chess', 'local_pvp', '{"seed":"c1"}'::jsonb);
  v_tp := (v_pvp_start->>'ticket_id')::uuid;
  v_pvp_unver := public.solo_finish_game_session('00000000-0000-0000-0000-00000000a101', v_tp, true, null, false);
  perform set_config('test.s_pvp_unver', v_pvp_unver->>'error', true);
  perform set_config('test.s_t1_status', (select status from public.game_tickets where id = v_t1), true);
end;
$$;

select is(current_setting('test.s_start', true), 'true:950', 'solo_start_game_session deducts entry cost');
select is(current_setting('test.s_vdata', true), 'abc123', 'solo_start_game_session stores verification_data');
select is(current_setting('test.s_unver', true), 'unverified_win', 'unverified win is rejected');
select is(current_setting('test.s_cross', true), 'invalid_or_used_ticket', 'cross-user ticket settlement is rejected');
select is(current_setting('test.s_fast', true), 'too_fast', 'too_fast win is rejected even when verified');
select is(current_setting('test.s_win', true), 'true:1000:1:true', 'verified win settles coins, streak, and trophies');
select is(current_setting('test.s_dup', true), 'invalid_or_used_ticket', 'duplicate settlement is rejected');
select is(current_setting('test.s_loss_ok', true), 'true:NULL', 'unverified loss does not store client score on ticket');
select is(current_setting('test.s_best_score', true), '120', 'unverified loss does not overwrite leaderboard best_score');
select is(current_setting('test.s_gwin', true), 'true:500:0:0', 'guest verified win refunds entry only with zero streak/trophies');
select is(current_setting('test.s_pvp_unver', true), 'unverified_win', 'local_pvp unverified win is also rejected');
select is(current_setting('test.s_t1_status', true), 'won', 'settled ticket status is won');

select * from finish();
rollback;
