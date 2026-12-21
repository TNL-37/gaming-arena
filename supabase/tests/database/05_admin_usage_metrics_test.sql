begin;
create extension if not exists pgtap with schema extensions;

select plan(6);

select ok(exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'admin_get_usage_metrics'
), 'admin_get_usage_metrics exists');

select ok(not has_function_privilege('anon', 'public.admin_get_usage_metrics(integer)', 'EXECUTE'), 'anon cannot execute admin_get_usage_metrics');
select ok(has_function_privilege('authenticated', 'public.admin_get_usage_metrics(integer)', 'EXECUTE'), 'authenticated can execute admin_get_usage_metrics (guarded by _is_admin)');
select ok(has_function_privilege('service_role', 'public.admin_get_usage_metrics(integer)', 'EXECUTE'), 'service_role can execute admin_get_usage_metrics');

select throws_ok(
  $$select public.admin_get_usage_metrics(14)$$,
  '42501',
  'Forbidden',
  'unauthenticated admin_get_usage_metrics raises 42501 Forbidden'
);

select ok(exists (
  select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname = 'admin_get_dashboard' and p.pronargs = 3
), 'admin_get_dashboard 3-arg signature preserved');

select * from finish();
rollback;