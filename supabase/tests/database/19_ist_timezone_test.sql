begin;
create extension if not exists pgtap with schema extensions;

select plan(6);

select is(
  (select streak_timezone from public.app_settings where id = 1),
  'Asia/Kolkata',
  'app_settings.streak_timezone defaults to Asia/Kolkata'
);

select ok(
  not has_function_privilege('anon', 'public.solo_start_game_session(uuid, text, text, jsonb)', 'EXECUTE'),
  'anon cannot execute solo_start_game_session'
);
select ok(
  not has_function_privilege('authenticated', 'public.solo_start_game_session(uuid, text, text, jsonb)', 'EXECUTE'),
  'authenticated cannot execute solo_start_game_session'
);
select ok(
  has_function_privilege('service_role', 'public.solo_start_game_session(uuid, text, text, jsonb)', 'EXECUTE'),
  'service_role can execute solo_start_game_session'
);

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000d101', 'pgtap_ist_u1@example.com')
on conflict (id) do nothing;

insert into public.profiles (id, username, is_guest, coins, streak, best_streak, last_refill_at) values
  ('00000000-0000-0000-0000-00000000d101', 'pgtap_ist1', false, 1000, 0, 0, now())
on conflict (id) do nothing;

create temp table _ist_res (k text primary key, v jsonb);

do $$
declare
  v_uid uuid := '00000000-0000-0000-0000-00000000d101';
  v_ist_today text := to_char((now() at time zone 'Asia/Kolkata')::date, 'YYYY-MM-DD');
  v_ist_prev text := to_char(((now() at time zone 'Asia/Kolkata')::date - 1), 'YYYY-MM-DD');
begin
  insert into _ist_res values (
    'mismatch',
    public.solo_start_game_session(
      v_uid,
      'wordle',
      'daily',
      jsonb_build_object('dateKey', v_ist_prev, 'target', 'apple')
    )
  );
  insert into _ist_res values (
    'ok_today',
    public.solo_start_game_session(
      v_uid,
      'wordle',
      'daily',
      jsonb_build_object('dateKey', v_ist_today, 'target', 'apple')
    )
  );
end;
$$;

select is(
  (select v->>'error' from _ist_res where k = 'mismatch'),
  'daily_date_mismatch',
  'prior IST dateKey is rejected with daily_date_mismatch'
);
select is(
  (select v->>'date_key' from _ist_res where k = 'ok_today'),
  to_char((now() at time zone 'Asia/Kolkata')::date, 'YYYY-MM-DD'),
  'daily wordle returns current IST date_key'
);

select * from finish();
rollback;
