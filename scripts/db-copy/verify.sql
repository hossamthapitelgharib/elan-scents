-- Compares two databases for scripts/db-copy/copy.sh without reading any customer data: counts, names and hashes of
-- definitions only. Every row is category|key|value. Run it on both databases and diff the output.
-- One line per object (a table, a function, a policy group...) so that a difference NAMES what differs.
-- Privileges are compared as the EFFECTIVE list (a null ACL is expanded to its default and the entries are sorted),
-- so the order in which grants were made never shows up as a difference.

set search_path = pg_catalog;

select 'relations', n.nspname || '.' || c.relkind::text, count(*)::text
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname in ('public', 'private', 'supabase_migrations') and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')
group by n.nspname, c.relkind order by 2;

select 'columns', c.table_schema || '.' || c.table_name,
  md5(string_agg(c.column_name || ':' || c.data_type || ':' || c.is_nullable || ':' || coalesce(c.column_default, ''), ',' order by c.ordinal_position))
from information_schema.columns c where c.table_schema in ('public', 'private', 'supabase_migrations') group by c.table_schema, c.table_name order by 2;

select 'function', p.oid::regprocedure::text, md5(pg_get_functiondef(p.oid))
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('public', 'private') and p.prokind in ('f', 'p') order by 2;

select 'function_acl', p.oid::regprocedure::text,
  (select string_agg(x, ',' order by x) from (
     select (case when a.grantee = 0 then 'public' else pg_get_userbyid(a.grantee) end) || ':' || a.privilege_type || (case when a.is_grantable then '*' else '' end) as x
     from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a) s)
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('public', 'private') and p.prokind in ('f', 'p') order by 2;

select 'relation_acl', c.oid::regclass::text || ':' || c.relkind::text,
  (select string_agg(x, ',' order by x) from (
     select (case when a.grantee = 0 then 'public' else pg_get_userbyid(a.grantee) end) || ':' || a.privilege_type || (case when a.is_grantable then '*' else '' end) as x
     from aclexplode(coalesce(c.relacl, acldefault((case when c.relkind = 'S' then 's' else 'r' end)::"char", c.relowner))) a) s)
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname in ('public', 'private', 'supabase_migrations') and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f') order by 2;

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

select 'column_grants', n.nspname, md5(string_agg(c.relname || '.' || a.attname || ':' || a.attacl::text, ',' order by c.relname, a.attname))
from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
where a.attacl is not null and n.nspname in ('public', 'private') group by n.nspname order by 2;

select 'schema_acl', nspname, coalesce(nspacl::text, '') from pg_namespace where nspname in ('public', 'private', 'supabase_migrations') order by 2;

select 'default_acl', coalesce(n.nspname, '*') || ':' || pg_get_userbyid(d.defaclrole) || ':' || d.defaclobjtype::text,
  (select string_agg(x, ',' order by x) from (
     select (case when a.grantee = 0 then 'public' else pg_get_userbyid(a.grantee) end) || ':' || a.privilege_type || (case when a.is_grantable then '*' else '' end) as x
     from aclexplode(d.defaclacl) a) s)
from pg_default_acl d left join pg_namespace n on n.oid = d.defaclnamespace order by 2;

select 'event_trigger', evtname, evtevent || ':' || evtfoid::regprocedure::text || ':' || evtenabled::text from pg_event_trigger order by 2;

select 'row_security', n.nspname || '.' || c.relname, c.relrowsecurity::text || '/' || c.relforcerowsecurity::text
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind in ('r', 'p') and n.nspname in ('public', 'private') order by 2;

select 'sequence', schemaname || '.' || sequencename, coalesce(last_value::text, '')
from pg_sequences where schemaname in ('public', 'private', 'supabase_migrations') order by 2;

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
