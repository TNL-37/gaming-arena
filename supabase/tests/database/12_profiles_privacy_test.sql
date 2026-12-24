begin;
create extension if not exists pgtap with schema extensions;

select plan(18);

-- 1..9: Table privileges on public.profiles
select ok(not has_table_privilege('anon', 'public.profiles', 'SELECT'), 'anon cannot SELECT public.profiles');
select ok(not has_table_privilege('anon', 'public.profiles', 'INSERT'), 'anon cannot INSERT public.profiles');
select ok(not has_table_privilege('anon', 'public.profiles', 'UPDATE'), 'anon cannot UPDATE public.profiles');
select ok(not has_table_privilege('anon', 'public.profiles', 'DELETE'), 'anon cannot DELETE public.profiles');
select ok(has_table_privilege('authenticated', 'public.profiles', 'SELECT'), 'authenticated can SELECT public.profiles');
select ok(not has_table_privilege('authenticated', 'public.profiles', 'INSERT'), 'authenticated cannot INSERT public.profiles');
select ok(not has_table_privilege('authenticated', 'public.profiles', 'UPDATE'), 'authenticated cannot UPDATE public.profiles');
select ok(not has_table_privilege('authenticated', 'public.profiles', 'DELETE'), 'authenticated cannot DELETE public.profiles');
select ok(has_table_privilege('service_role', 'public.profiles', 'SELECT'), 'service_role can SELECT public.profiles');

-- 10..11: RLS policy cleanup verified
select is(
  (select count(*)::integer from pg_policies where schemaname = 'public' and tablename = 'profiles'),
  1,
  'exactly one policy exists on public.profiles'
);
select ok(
  not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename = 'profiles'
      and policyname = 'Profiles are viewable by everyone'
  ),
  'public SELECT policy was removed'
);

-- Seed two test users
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000f001', 'pgtap_f1@example.com'),
  ('00000000-0000-0000-0000-00000000f002', 'pgtap_f2@example.com')
on conflict (id) do nothing;

insert into public.profiles (id, username, coins, streak, best_streak, last_refill_at, last_login_date, last_seen_at) values
  ('00000000-0000-0000-0000-00000000f001', 'pgtap_f1', 777, 0, 0, now(), current_date, now()),
  ('00000000-0000-0000-0000-00000000f002', 'pgtap_f2', 888, 0, 0, now(), current_date, now())
on conflict (id) do nothing;

-- Exercise real anon & authenticated role permissions and RLS
do $$
declare
  v_ids text;
  v_coins text;
  v_other text;
  v_lb_ok text;
  v_elo_ok text;
begin
  -- anon SELECT must fail with 42501
  begin
    set local role anon;
    perform id from public.profiles limit 1;
    reset role;
    perform set_config('test.anon_sqlstate', 'NO_ERROR', true);
  exception when insufficient_privilege then
    perform set_config('test.anon_sqlstate', sqlstate, true);
  end;

  -- authenticated sees only their own row
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000f001', true);
  perform set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-00000000f001","role":"authenticated"}', true);
  set local role authenticated;
  select coalesce(string_agg(id::text, ',' order by id), '') into v_ids from public.profiles;
  select coalesce(coins::text, '') into v_coins from public.profiles where id = '00000000-0000-0000-0000-00000000f001';
  select count(*)::text into v_other from public.profiles where id = '00000000-0000-0000-0000-00000000f002';
  reset role;
  perform set_config('test.visible_ids', v_ids, true);
  perform set_config('test.own_coins', v_coins, true);
  perform set_config('test.other_count', v_other, true);

  -- authenticated direct UPDATE must fail with 42501
  begin
    set local role authenticated;
    update public.profiles set coins = 9999 where id = '00000000-0000-0000-0000-00000000f001';
    reset role;
    perform set_config('test.auth_update_sqlstate', 'NO_ERROR', true);
  exception when insufficient_privilege then
    perform set_config('test.auth_update_sqlstate', sqlstate, true);
  end;

  -- SECURITY DEFINER leaderboard RPCs remain callable by anon
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  set local role anon;
  select coalesce(public.get_leaderboard('snake')->>'ok', 'false') into v_lb_ok;
  select coalesce(public.get_chess_elo_leaderboard('rapid')->>'ok', 'false') into v_elo_ok;
  reset role;
  perform set_config('test.lb_ok', v_lb_ok, true);
  perform set_config('test.elo_ok', v_elo_ok, true);
end;
$$;

-- 12..18: Runtime privilege & RLS assertions
select is(current_setting('test.anon_sqlstate', true), '42501', 'anon SELECT raises 42501 insufficient_privilege');
select is(current_setting('test.visible_ids', true), '00000000-0000-0000-0000-00000000f001', 'authenticated sees only their own profile row');
select is(current_setting('test.own_coins', true), '777', 'authenticated can read their own coins');
select is(current_setting('test.other_count', true), '0', 'authenticated cannot see another user profile row');
select is(current_setting('test.auth_update_sqlstate', true), '42501', 'authenticated direct UPDATE raises 42501 insufficient_privilege');
select is(current_setting('test.lb_ok', true), 'true', 'anon can still call get_leaderboard');
select is(current_setting('test.elo_ok', true), 'true', 'anon can still call get_chess_elo_leaderboard');

select * from finish();
rollback;
