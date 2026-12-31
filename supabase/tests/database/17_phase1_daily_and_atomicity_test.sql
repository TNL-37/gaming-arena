begin;
create extension if not exists pgtap with schema extensions;

select plan(23);

select has_column('public', 'game_tickets', 'daily_date', 'game_tickets.daily_date exists');
select has_index('public', 'game_tickets', 'game_tickets_unique_daily_idx', 'daily unique index exists');

select ok(not has_function_privilege('authenticated', 'public.solo_wordle_guess(uuid, uuid, text)', 'EXECUTE'), 'authenticated cannot execute solo_wordle_guess');
select ok(not has_function_privilege('authenticated', 'public.solo_sudoku_hint(uuid, uuid, integer, integer)', 'EXECUTE'), 'authenticated cannot execute solo_sudoku_hint');
select ok(not has_function_privilege('authenticated', 'public.solo_sudoku_check(uuid, uuid, integer, integer, integer)', 'EXECUTE'), 'authenticated cannot execute solo_sudoku_check');
select ok(has_function_privilege('service_role', 'public.solo_wordle_guess(uuid, uuid, text)', 'EXECUTE'), 'service_role can execute solo_wordle_guess');
select ok(has_function_privilege('service_role', 'public.solo_sudoku_hint(uuid, uuid, integer, integer)', 'EXECUTE'), 'service_role can execute solo_sudoku_hint');
select ok(has_function_privilege('service_role', 'public.solo_sudoku_check(uuid, uuid, integer, integer, integer)', 'EXECUTE'), 'service_role can execute solo_sudoku_check');

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000b201', 'pgtap_p1_u1@example.com'),
  ('00000000-0000-0000-0000-00000000b202', 'pgtap_p1_u2@example.com')
on conflict (id) do nothing;

insert into public.profiles (id, username, is_guest, coins, streak, best_streak, last_refill_at) values
  ('00000000-0000-0000-0000-00000000b201', 'pgtap_p1u1', false, 1000, 0, 0, now()),
  ('00000000-0000-0000-0000-00000000b202', 'pgtap_p1u2', false, 1000, 0, 0, now())
on conflict (id) do nothing;

do $$
declare
  v_today text := to_char((now() at time zone 'Asia/Kolkata')::date, 'YYYY-MM-DD');
  v_w1 jsonb;
  v_w2 jsonb;
  v_ws jsonb;
  v_w_status text;
  v_wt uuid;
  v_wg jsonb;
  v_w_last jsonb;
  v_w_over jsonb;
  v_w_retry jsonb;
  v_p1 jsonb;
  v_p2 jsonb;
  v_pt uuid;
  v_p_retry jsonb;
  v_s1 jsonb;
  v_s2 jsonb;
  v_st uuid;
  v_sh jsonb;
  v_sh_over jsonb;
  v_sc jsonb;
  v_sc_over jsonb;
  v_hints_after integer;
  v_dup_state text := 'NO_ERROR';
  v_sud_puzzle jsonb := '[[0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0,0]]'::jsonb;
  v_sud_sol jsonb := '[[5,3,4,6,7,8,9,1,2],[6,7,2,1,9,5,3,4,8],[1,9,8,3,4,2,5,6,7],[8,5,9,7,6,1,4,2,3],[4,2,6,8,5,3,7,9,1],[7,1,3,9,2,4,8,5,6],[9,6,1,5,3,7,2,8,4],[2,8,7,4,1,9,6,3,5],[3,4,5,2,8,6,1,7,9]]'::jsonb;
begin
  -- Daily Wordle flow
  v_w1 := public.solo_start_game_session(
    '00000000-0000-0000-0000-00000000b201',
    'wordle',
    'daily',
    jsonb_build_object('target', 'apple', 'guesses', '[]'::jsonb, 'maxAttempts', 6, 'dateKey', v_today, 'won', false, 'finished', false)
  );
  v_wt := (v_w1->>'ticket_id')::uuid;
  perform set_config('t.w1_ok', coalesce(v_w1->>'ok', ''), true);
  perform set_config('t.w1_coins', coalesce(v_w1->>'coins', ''), true);

  v_w2 := public.solo_start_game_session(
    '00000000-0000-0000-0000-00000000b201',
    'wordle',
    'daily',
    jsonb_build_object('target', 'crane', 'guesses', '[]'::jsonb, 'maxAttempts', 6, 'dateKey', v_today, 'won', false, 'finished', false)
  );
  perform set_config('t.w2_resumed', ((v_w2->>'resumed') = 'true' and (v_w2->>'ticket_id')::uuid = v_wt)::text, true);
  perform set_config('t.w2_coins', coalesce(v_w2->>'coins', ''), true);

  v_ws := public.solo_start_game_session(
    '00000000-0000-0000-0000-00000000b201',
    'wordle',
    'simple',
    jsonb_build_object('target', 'stone', 'guesses', '[]'::jsonb, 'maxAttempts', 6, 'won', false, 'finished', false)
  );
  select status into v_w_status from public.game_tickets where id = v_wt;
  perform set_config('t.w_not_abandoned', coalesce(v_w_status, ''), true);

  for i in 1..6 loop
    v_wg := public.solo_wordle_guess('00000000-0000-0000-0000-00000000b201', v_wt, 'crane');
    v_w_last := v_wg;
  end loop;
  v_w_over := public.solo_wordle_guess('00000000-0000-0000-0000-00000000b201', v_wt, 'apple');
  perform set_config('t.wg_cap', ((v_w_last->>'lost') = 'true' and (v_w_over->>'error') = 'game_over')::text, true);
  perform set_config('t.wg_ans', coalesce(v_w_last->>'answer', ''), true);

  perform public.solo_finish_game_session('00000000-0000-0000-0000-00000000b201', v_wt, false, 6, true);
  v_w_retry := public.solo_start_game_session(
    '00000000-0000-0000-0000-00000000b201',
    'wordle',
    'daily',
    jsonb_build_object('target', 'apple', 'guesses', '[]'::jsonb, 'maxAttempts', 6, 'dateKey', v_today, 'won', false, 'finished', false)
  );
  perform set_config('t.w_retry_err', coalesce(v_w_retry->>'error', ''), true);

  -- Daily Path to Doom flow
  v_p1 := public.solo_start_game_session(
    '00000000-0000-0000-0000-00000000b201',
    'path-to-doom',
    'daily',
    jsonb_build_object('startWord', 'warm', 'goalWord', 'doom', 'minSteps', 3, 'maxAttempts', 7, 'dateKey', v_today)
  );
  v_pt := (v_p1->>'ticket_id')::uuid;
  v_p2 := public.solo_start_game_session(
    '00000000-0000-0000-0000-00000000b201',
    'path-to-doom',
    'daily',
    jsonb_build_object('startWord', 'cold', 'goalWord', 'doom', 'minSteps', 3, 'maxAttempts', 7, 'dateKey', v_today)
  );
  perform set_config('t.p_resumed', ((v_p2->>'resumed') = 'true' and (v_p2->>'ticket_id')::uuid = v_pt and (v_p2->>'coins') = (v_p1->>'coins'))::text, true);

  update public.game_tickets set created_at = now() - interval '60 seconds' where id = v_pt;
  perform public.solo_finish_game_session('00000000-0000-0000-0000-00000000b201', v_pt, true, 3, true);
  v_p_retry := public.solo_start_game_session(
    '00000000-0000-0000-0000-00000000b201',
    'path-to-doom',
    'daily',
    jsonb_build_object('startWord', 'warm', 'goalWord', 'doom', 'minSteps', 3, 'maxAttempts', 7, 'dateKey', v_today)
  );
  perform set_config('t.p_retry_err', coalesce(v_p_retry->>'error', ''), true);

  -- Daily Sudoku resume at 0 coins + atomic hints/checks
  v_s1 := public.solo_start_game_session(
    '00000000-0000-0000-0000-00000000b202',
    'sudoku',
    'daily',
    jsonb_build_object('puzzle', v_sud_puzzle, 'solution', v_sud_sol, 'mistakes', 0, 'hintsUsed', 0, 'maxHints', 3, 'maxMistakes', 3, 'dateKey', v_today)
  );
  v_st := (v_s1->>'ticket_id')::uuid;
  update public.profiles set coins = 0 where id = '00000000-0000-0000-0000-00000000b202';
  v_s2 := public.solo_start_game_session(
    '00000000-0000-0000-0000-00000000b202',
    'sudoku',
    'daily',
    jsonb_build_object('puzzle', v_sud_puzzle, 'solution', v_sud_sol, 'mistakes', 0, 'hintsUsed', 0, 'maxHints', 3, 'maxMistakes', 3, 'dateKey', v_today)
  );
  perform set_config('t.s_resumed_zero', ((v_s2->>'resumed') = 'true' and (v_s2->>'ticket_id')::uuid = v_st)::text, true);

  for i in 1..3 loop
    v_sh := public.solo_sudoku_hint('00000000-0000-0000-0000-00000000b202', v_st, 0, i - 1);
  end loop;
  v_sh_over := public.solo_sudoku_hint('00000000-0000-0000-0000-00000000b202', v_st, 0, 3);
  perform set_config('t.sh_cap', ((v_sh->>'ok') = 'true' and (v_sh_over->>'error') = 'no_hints_left')::text, true);

  for i in 1..3 loop
    v_sc := public.solo_sudoku_check('00000000-0000-0000-0000-00000000b202', v_st, 1, 0, 9);
  end loop;
  v_sc_over := public.solo_sudoku_check('00000000-0000-0000-0000-00000000b202', v_st, 1, 0, 9);
  perform set_config('t.sc_cap', ((v_sc->>'lost') = 'true' and (v_sc_over->>'error') = 'game_over')::text, true);

  select (verification_data->>'hintsUsed')::integer into v_hints_after from public.game_tickets where id = v_st;
  perform set_config('t.hints_kept', coalesce(v_hints_after::text, ''), true);

  -- Duplicate active daily row blocked by DB unique index
  begin
    insert into public.game_tickets (user_id, game_id, mode, entry_cost, status, daily_date)
    values ('00000000-0000-0000-0000-00000000b202', 'sudoku', 'daily', 100, 'active', (now() at time zone 'Asia/Kolkata')::date);
  exception when unique_violation then
    v_dup_state := sqlstate;
  end;
  perform set_config('t.dup_state', v_dup_state, true);
end;
$$;

select is(current_setting('t.w1_ok', true), 'true', 'daily wordle start 1 succeeds');
select is(current_setting('t.w1_coins', true), '900', 'daily wordle start 1 charges 100');
select is(current_setting('t.w2_resumed', true), 'true', 'daily wordle start 2 resumes same ticket');
select is(current_setting('t.w2_coins', true), '900', 'daily wordle resume does not double-charge');
select is(current_setting('t.w_not_abandoned', true), 'active', 'starting simple wordle does not abandon active daily');
select is(current_setting('t.wg_cap', true), 'true', 'solo_wordle_guess caps at 6 attempts');
select is(current_setting('t.wg_ans', true), 'apple', 'solo_wordle_guess reveals answer on loss');
select is(current_setting('t.w_retry_err', true), 'daily_already_completed', 'finished daily wordle cannot be replayed');
select is(current_setting('t.p_resumed', true), 'true', 'daily path-to-doom resumes without double-charge');
select is(current_setting('t.p_retry_err', true), 'daily_already_completed', 'finished daily path-to-doom cannot be replayed');
select is(current_setting('t.s_resumed_zero', true), 'true', 'daily sudoku resumes even with 0 coins');
select is(current_setting('t.sh_cap', true), 'true', 'solo_sudoku_hint caps at 3 hints');
select is(current_setting('t.sc_cap', true), 'true', 'solo_sudoku_check caps at 3 mistakes');
select is(current_setting('t.hints_kept', true), '3', 'sudoku checks preserve hintsUsed counter');
select is(current_setting('t.dup_state', true), '23505', 'unique index blocks duplicate daily ticket row');

select * from finish();
rollback;
