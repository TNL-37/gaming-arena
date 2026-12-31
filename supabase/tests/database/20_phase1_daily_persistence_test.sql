begin;
create extension if not exists pgtap with schema extensions;

select plan(8);

select ok(
  not has_function_privilege('authenticated', 'public.solo_path_to_doom_step(uuid, uuid, jsonb)', 'EXECUTE'),
  'authenticated cannot execute solo_path_to_doom_step'
);
select ok(
  not has_function_privilege('authenticated', 'public.solo_get_active_daily(uuid, text)', 'EXECUTE'),
  'authenticated cannot execute solo_get_active_daily'
);
select ok(
  has_function_privilege('service_role', 'public.solo_path_to_doom_step(uuid, uuid, jsonb)', 'EXECUTE'),
  'service_role can execute solo_path_to_doom_step'
);
select ok(
  has_function_privilege('service_role', 'public.solo_get_active_daily(uuid, text)', 'EXECUTE'),
  'service_role can execute solo_get_active_daily'
);

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-00000000f101', 'pgtap_dp_u1@example.com')
on conflict (id) do nothing;

insert into public.profiles (id, username, is_guest, coins, streak, best_streak, last_refill_at) values
  ('00000000-0000-0000-0000-00000000f101', 'pgtap_dp1', false, 1000, 0, 0, now())
on conflict (id) do nothing;

create temp table _dp_res (k text primary key, v jsonb);

do $$
declare
  v_uid uuid := '00000000-0000-0000-0000-00000000f101';
  v_today text := to_char((now() at time zone 'Asia/Kolkata')::date, 'YYYY-MM-DD');
  v_start jsonb;
  v_tid uuid;
begin
  insert into _dp_res values ('none', public.solo_get_active_daily(v_uid, 'path-to-doom'));

  v_start := public.solo_start_game_session(
    v_uid,
    'path-to-doom',
    'daily',
    jsonb_build_object(
      'dateKey', v_today,
      'startWord', 'cold',
      'goalWord', 'doom',
      'minSteps', 4,
      'maxAttempts', 8
    )
  );
  v_tid := (v_start->>'ticket_id')::uuid;

  insert into _dp_res values (
    'step',
    public.solo_path_to_doom_step(v_uid, v_tid, '["cold","cord"]'::jsonb)
  );

  insert into _dp_res values (
    'active',
    public.solo_get_active_daily(v_uid, 'path-to-doom')
  );

  insert into _dp_res values (
    'bad_start',
    public.solo_path_to_doom_step(v_uid, v_tid, '["warm","ward"]'::jsonb)
  );
end;
$$;

select is((select (v->>'found')::boolean from _dp_res where k = 'none'), false, 'get_active returns found=false before start');
select is((select (v->>'ok')::boolean from _dp_res where k = 'step'), true, 'solo_path_to_doom_step saves valid ladder');
select is((select v->'resume_state'->'ladder' from _dp_res where k = 'active'), '["cold","cord"]'::jsonb, 'get_active restores saved ladder');
select is((select v->>'error' from _dp_res where k = 'bad_start'), 'invalid_move', 'solo_path_to_doom_step rejects mismatched startWord');

select * from finish();
rollback;
