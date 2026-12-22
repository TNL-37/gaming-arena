begin;
create extension if not exists pgtap with schema extensions;

select plan(7);

select has_table('public', 'feedback_reports', 'feedback_reports table exists');
select ok(exists (
  select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relname = 'feedback_reports' and c.relrowsecurity
), 'RLS enabled on feedback_reports');

select ok(not has_table_privilege('anon', 'public.feedback_reports', 'SELECT'), 'anon cannot select feedback_reports');
select ok(not has_table_privilege('authenticated', 'public.feedback_reports', 'SELECT'), 'authenticated cannot select feedback_reports');
select ok(not has_table_privilege('authenticated', 'public.feedback_reports', 'INSERT'), 'authenticated cannot insert feedback_reports');
select ok(has_table_privilege('service_role', 'public.feedback_reports', 'INSERT'), 'service_role can insert feedback_reports');
select ok(has_table_privilege('service_role', 'public.feedback_reports', 'SELECT'), 'service_role can select feedback_reports');

select * from finish();
rollback;