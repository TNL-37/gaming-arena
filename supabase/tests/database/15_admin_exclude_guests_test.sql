begin;
create extension if not exists pgtap with schema extensions;

select plan(20);

-- 1..3: Execute privileges preserved
select ok(
  has_function_privilege('authenticated', 'public.admin_get_dashboard(integer, integer, text)', 'EXECUTE'),
  'authenticated can execute admin_get_dashboard (guarded by _is_admin)'
);
select ok(
  not has_function_privilege('anon', 'public.admin_get_dashboard(integer, integer, text)', 'EXECUTE'),
  'anon cannot execute admin_get_dashboard'
);
select ok(
  not has_function_privilege('anon', 'public.admin_get_usage_metrics(integer)', 'EXECUTE'),
  'anon cannot execute admin_get_usage_metrics'
);

-- 4: Unauthenticated caller rejected
select throws_ok(
  $$select public.admin_get_dashboard(50, 0, null)$$,
  '42501',
  'Forbidden',
  'unauthenticated admin_get_dashboard raises 42501 Forbidden'
);

-- Seed admin account and switch JWT
insert into auth.users (id, email, is_anonymous, created_at, last_sign_in_at) values
  ('00000000-0000-0000-0000-000000009500', 'pgtap_adm_9500@example.com', false, now(), now())
on conflict (id) do nothing;

insert into public.profiles (id, username, is_guest, coins, streak, best_streak, last_refill_at, last_seen_at) values
  ('00000000-0000-0000-0000-000000009500', 'pgtap_adm95', false, 1000, 0, 0, now(), now())
on conflict (id) do nothing;

insert into public.admin_users (user_id) values
  ('00000000-0000-0000-0000-000000009500')
on conflict (user_id) do nothing;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000009500', true);
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-000000009500","role":"authenticated"}', true);

-- Capture baseline metrics before adding test users
select set_config('test.base_dash', public.admin_get_dashboard(50, 0, null)::text, true);
select set_config('test.base_metrics', public.admin_get_usage_metrics(14)::text, true);

-- Seed 2 real users (1 with profile, 1 pending) and 2 guests (1 anonymous, 1 is_guest-flagged)
insert into auth.users (id, email, is_anonymous, created_at, last_sign_in_at) values
  ('00000000-0000-0000-0000-000000009501', 'pgtap_adm_u1@example.com', false, now(), now()),
  ('00000000-0000-0000-0000-000000009502', 'pgtap_adm_pend@example.com', false, now(), now()),
  ('00000000-0000-0000-0000-000000009503', null, true, now(), now()),
  ('00000000-0000-0000-0000-000000009504', 'pgtap_adm_flag@example.com', false, now(), now())
on conflict (id) do nothing;

insert into public.profiles (id, username, is_guest, coins, streak, best_streak, last_refill_at, last_seen_at) values
  ('00000000-0000-0000-0000-000000009501', 'pgtap_admu1', false, 1000, 0, 0, now(), now()),
  ('00000000-0000-0000-0000-000000009503', 'guest_pgtap9503', true, 500, 0, 0, now(), now()),
  ('00000000-0000-0000-0000-000000009504', 'guest_pgtap9504', true, 500, 0, 0, now(), now())
on conflict (id) do nothing;

-- Seed 1 snake ticket for regular user and 1 for anonymous guest
insert into public.game_tickets (user_id, game_id, mode, entry_cost, status) values
  ('00000000-0000-0000-0000-000000009501', 'snake', 'default', 50, 'active'),
  ('00000000-0000-0000-0000-000000009503', 'snake', 'default', 50, 'active');

-- Capture post-seed snapshots & searches
select set_config('test.after_dash', public.admin_get_dashboard(50, 0, null)::text, true);
select set_config('test.after_metrics', public.admin_get_usage_metrics(14)::text, true);
select set_config('test.search_adm', public.admin_get_dashboard(50, 0, 'pgtap_adm')::text, true);
select set_config('test.search_guest', public.admin_get_dashboard(50, 0, 'guest_pgtap95')::text, true);

-- 5..12: admin_get_dashboard assertions
select is(
  ((current_setting('test.after_dash')::jsonb)->'summary'->>'total_signups')::integer
  - ((current_setting('test.base_dash')::jsonb)->'summary'->>'total_signups')::integer,
  2,
  'total_signups counts regular + pending users and excludes both guests'
);
select is(
  ((current_setting('test.after_dash')::jsonb)->'summary'->>'total_profiles')::integer
  - ((current_setting('test.base_dash')::jsonb)->'summary'->>'total_profiles')::integer,
  1,
  'total_profiles counts only completed non-guest profile'
);
select is(
  ((current_setting('test.after_dash')::jsonb)->'summary'->>'active_today')::integer
  - ((current_setting('test.base_dash')::jsonb)->'summary'->>'active_today')::integer,
  2,
  'active_today excludes guests'
);
select is(
  ((current_setting('test.after_dash')::jsonb)->'summary'->>'active_7d')::integer
  - ((current_setting('test.base_dash')::jsonb)->'summary'->>'active_7d')::integer,
  2,
  'active_7d excludes guests'
);
select is(
  ((current_setting('test.after_dash')::jsonb)->'summary'->>'active_30d')::integer
  - ((current_setting('test.base_dash')::jsonb)->'summary'->>'active_30d')::integer,
  2,
  'active_30d excludes guests'
);
select is(
  ((current_setting('test.after_dash')::jsonb)->'summary'->>'total_coins')::bigint
  - ((current_setting('test.base_dash')::jsonb)->'summary'->>'total_coins')::bigint,
  1000::bigint,
  'total_coins excludes guest balances'
);
select is(
  ((current_setting('test.search_adm')::jsonb)->'users_pagination'->>'total')::integer,
  3,
  'users search for pgtap_adm returns admin, regular, and pending user only'
);
select is(
  ((current_setting('test.search_guest')::jsonb)->'users_pagination'->>'total')::integer,
  0,
  'users search for guest handles returns zero rows'
);

-- 13..20: admin_get_usage_metrics assertions
select is(
  ((current_setting('test.after_metrics')::jsonb)->'retention'->>'dau')::integer
  - ((current_setting('test.base_metrics')::jsonb)->'retention'->>'dau')::integer,
  2,
  'usage metrics dau excludes guests'
);
select is(
  ((current_setting('test.after_metrics')::jsonb)->'retention'->>'wau')::integer
  - ((current_setting('test.base_metrics')::jsonb)->'retention'->>'wau')::integer,
  2,
  'usage metrics wau excludes guests'
);
select is(
  ((current_setting('test.after_metrics')::jsonb)->'retention'->>'mau')::integer
  - ((current_setting('test.base_metrics')::jsonb)->'retention'->>'mau')::integer,
  2,
  'usage metrics mau excludes guests'
);
select is(
  ((current_setting('test.after_metrics')::jsonb)->'retention'->>'new_signups')::integer
  - ((current_setting('test.base_metrics')::jsonb)->'retention'->>'new_signups')::integer,
  2,
  'usage metrics new_signups excludes guests'
);
select is(
  (select (elem->>'dau')::integer
   from jsonb_array_elements((current_setting('test.after_metrics')::jsonb)->'daily_series') elem
   where elem->>'date' = to_char((now() at time zone ((current_setting('test.after_metrics')::jsonb)->>'timezone'))::date, 'YYYY-MM-DD'))
  -
  (select (elem->>'dau')::integer
   from jsonb_array_elements((current_setting('test.base_metrics')::jsonb)->'daily_series') elem
   where elem->>'date' = to_char((now() at time zone ((current_setting('test.base_metrics')::jsonb)->>'timezone'))::date, 'YYYY-MM-DD')),
  2,
  'daily_series today dau excludes guests'
);
select is(
  (select (elem->>'signups')::integer
   from jsonb_array_elements((current_setting('test.after_metrics')::jsonb)->'daily_series') elem
   where elem->>'date' = to_char((now() at time zone ((current_setting('test.after_metrics')::jsonb)->>'timezone'))::date, 'YYYY-MM-DD'))
  -
  (select (elem->>'signups')::integer
   from jsonb_array_elements((current_setting('test.base_metrics')::jsonb)->'daily_series') elem
   where elem->>'date' = to_char((now() at time zone ((current_setting('test.base_metrics')::jsonb)->>'timezone'))::date, 'YYYY-MM-DD')),
  2,
  'daily_series today signups excludes guests'
);
select is(
  ((current_setting('test.after_metrics')::jsonb)->'economy'->>'solo_matches')::integer
  - ((current_setting('test.base_metrics')::jsonb)->'economy'->>'solo_matches')::integer,
  2,
  'economy solo_matches preserves both regular and guest tickets'
);
select is(
  (select (elem->>'unique_players')::integer
   from jsonb_array_elements((current_setting('test.after_metrics')::jsonb)->'by_game') elem
   where elem->>'game_id' = 'snake')
  -
  (select (elem->>'unique_players')::integer
   from jsonb_array_elements((current_setting('test.base_metrics')::jsonb)->'by_game') elem
   where elem->>'game_id' = 'snake'),
  1,
  'by_game snake unique_players excludes guest'
);

select * from finish();
rollback;
