-- Compares two databases for scripts/db-copy/copy.sh without reading any customer data: counts, names and hashes of
-- definitions only. Every row is category|key|value. Run it on both databases and diff the output.
select 'relations', n.nspname || '.' || c.relkind, count(*)::text
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname in ('public', 'private', 'supabase_migrations') and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')
group by n.nspname, c.relkind order by 2;

select 'columns', table_schema,
  md5(string_agg(table_name || '.' || column_name || ':' || data_type || ':' || is_nullable || ':' || coalesce(column_default, ''), ',' order by table_name, ordinal_position))
from information_schema.columns where table_schema in ('public', 'private', 'supabase_migrations') group by table_schema order by 2;

select 'functions', n.nspname || ':' || count(*)::text,
  md5(string_agg(p.oid::regprocedure::text || md5(pg_get_functiondef(p.oid)), ',' order by p.oid::regprocedure::text))
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('public', 'private') and p.prokind in ('f', 'p') group by n.nspname order by 2;

select 'function_privileges', n.nspname,
  md5(string_agg(p.oid::regprocedure::text || ':' || coalesce(p.proacl::text, 'default'), ',' order by p.oid::regprocedure::text))
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('public', 'private') and p.prokind in ('f', 'p') group by n.nspname order by 2;

select 'policies', schemaname || ':' || count(*)::text,
  md5(string_agg(tablename || '.' || policyname || ':' || permissive || ':' || array_to_string(roles, ',') || ':' || cmd || ':' || coalesce(qual, '') || ':' || coalesce(with_check, ''), '|' order by tablename, policyname))
from pg_policies where schemaname in ('public', 'private', 'storage') group by schemaname order by 2;

select 'triggers', n.nspname || ':' || count(*)::text,
  md5(string_agg(pg_get_triggerdef(t.oid), '|' order by pg_get_triggerdef(t.oid)))
from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
where n.nspname in ('public', 'private', 'auth') and not t.tgisinternal group by n.nspname order by 2;

select 'indexes', schemaname || ':' || count(*)::text, md5(string_agg(indexdef, '|' order by indexdef))
from pg_indexes where schemaname in ('public', 'private', 'supabase_migrations') group by schemaname order by 2;

select 'views', schemaname || ':' || count(*)::text, md5(string_agg(viewname || ':' || definition, '|' order by viewname))
from pg_views where schemaname in ('public', 'private') group by schemaname order by 2;

select 'table_grants', table_schema,
  md5(string_agg(table_name || ':' || grantee || ':' || privilege_type, ',' order by table_name, grantee, privilege_type))
from information_schema.role_table_grants
where table_schema in ('public', 'private') and grantee in ('anon', 'authenticated', 'service_role') group by table_schema order by 2;

select 'column_grants', n.nspname, md5(string_agg(c.relname || '.' || a.attname || ':' || a.attacl::text, ',' order by c.relname, a.attname))
from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
where a.attacl is not null and n.nspname in ('public', 'private') group by n.nspname order by 2;

select 'schema_acl', nspname, coalesce(nspacl::text, '') from pg_namespace where nspname in ('public', 'private', 'supabase_migrations') order by 2;

select 'default_acl', coalesce(n.nspname, '*') || ':' || pg_get_userbyid(d.defaclrole) || ':' || d.defaclobjtype, d.defaclacl::text
from pg_default_acl d left join pg_namespace n on n.oid = d.defaclnamespace order by 2;

select 'row_security', n.nspname,
  (count(*) filter (where c.relrowsecurity))::text || '/' || (count(*) filter (where c.relforcerowsecurity))::text || '/' || count(*)::text
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind in ('r', 'p') and n.nspname in ('public', 'private') group by n.nspname order by 2;

select 'rows', table_schema || '.' || table_name,
  (xpath('/row/c/text()', query_to_xml(format('select count(*) as c from %I.%I', table_schema, table_name), false, true, '')))[1]::text
from information_schema.tables
where table_schema in ('public', 'private', 'supabase_migrations') and table_type = 'BASE TABLE' order by 2;

select 'accounts', 'users', count(*)::text from auth.users;
select 'accounts', 'identities', count(*)::text from auth.identities;
select 'ledger', 'count:latest', count(*)::text || ':' || coalesce(max(version), '') from supabase_migrations.schema_migrations;
select 'cron', jobname, md5(schedule || command) from cron.job order by 2;
select 'bucket', id, public::text || ':' || coalesce(file_size_limit::text, '') || ':' || coalesce(allowed_mime_types::text, '') from storage.buckets order by 2;
select 'realtime', schemaname || '.' || tablename, '' from pg_publication_tables where pubname = 'supabase_realtime' order by 2;
select 'extension', extname, extnamespace::regnamespace::text from pg_extension order by 2;
