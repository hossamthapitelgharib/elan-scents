-- Read-only on the OLD database: prints the statements that make the NEW database hold exactly the same privileges.
-- copy.sh runs them on the new database only (mode repair).
--
-- Why it is needed: pg_dump writes REVOKE/GRANT for what an object has, but never revokes what the target database
-- hands out by itself through default privileges. A new Supabase project gives every new table, sequence and function
-- to anon / authenticated / service_role, so a restored object can end up with MORE access than it had in the old
-- project. This file sets each object to the old effective list for PUBLIC, anon, authenticated and service_role
-- (revoke everything from those four, then grant what the old object had).
--
-- Only names and privilege words are printed. Nothing here reads a row of data.

-- with only pg_catalog in the path every object name comes out schema-qualified, whatever the session default is
set search_path = pg_catalog;

-- tables, views, materialized views, sequences, foreign tables
select format('revoke all on %s %s from public, anon, authenticated, service_role;',
  case when c.relkind = 'S' then 'sequence' else 'table' end, c.oid::regclass)
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname in ('public', 'private', 'supabase_migrations') and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f');

select format('grant %s on %s %s to %s%s;', a.privilege_type,
  case when c.relkind = 'S' then 'sequence' else 'table' end, c.oid::regclass,
  case when a.grantee = 0 then 'public' else quote_ident(pg_get_userbyid(a.grantee)) end,
  case when a.is_grantable then ' with grant option' else '' end)
from pg_class c join pg_namespace n on n.oid = c.relnamespace,
  lateral aclexplode(coalesce(c.relacl, acldefault((case when c.relkind = 'S' then 's' else 'r' end)::"char", c.relowner))) a
where n.nspname in ('public', 'private', 'supabase_migrations') and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')
  and a.grantee <> c.relowner
  and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon', 'authenticated', 'service_role'));

-- column privileges (the storefront reads brands, stores and store_products by column): REVOKE ALL ON TABLE above removes
-- the column privileges that pg_dump had restored, so they are set again from the old database after it
select format('grant %s (%s) on table %s to %s%s;', a.privilege_type, quote_ident(t.attname), t.oid::regclass,
  case when a.grantee = 0 then 'public' else quote_ident(pg_get_userbyid(a.grantee)) end,
  case when a.is_grantable then ' with grant option' else '' end)
from (select c.oid, c.relkind, n.nspname, at.attname, at.attacl
      from pg_attribute at join pg_class c on c.oid = at.attrelid join pg_namespace n on n.oid = c.relnamespace
      where at.attacl is not null and not at.attisdropped and at.attnum > 0) t,
  lateral aclexplode(t.attacl) a
where t.nspname in ('public', 'private', 'supabase_migrations') and t.relkind in ('r', 'p', 'v', 'm', 'f')
  and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon', 'authenticated', 'service_role'));

-- functions and procedures
select format('revoke all on %s %s from public, anon, authenticated, service_role;',
  case when p.prokind = 'p' then 'procedure' else 'function' end, p.oid::regprocedure)
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('public', 'private') and p.prokind in ('f', 'p');

select format('grant %s on %s %s to %s%s;', a.privilege_type,
  case when p.prokind = 'p' then 'procedure' else 'function' end, p.oid::regprocedure,
  case when a.grantee = 0 then 'public' else quote_ident(pg_get_userbyid(a.grantee)) end,
  case when a.is_grantable then ' with grant option' else '' end)
from pg_proc p join pg_namespace n on n.oid = p.pronamespace,
  lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
where n.nspname in ('public', 'private') and p.prokind in ('f', 'p')
  and a.grantee <> p.proowner
  and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('anon', 'authenticated', 'service_role'));

-- what the role postgres hands out by default to the NEXT table, sequence or function created in public
select format('alter default privileges for role postgres in schema public revoke all on %s from public, postgres, anon, authenticated, service_role;', t)
from (values ('tables'), ('sequences'), ('functions')) v(t);

select format('alter default privileges for role postgres in schema public grant %s on %s to %s%s;', a.privilege_type,
  case d.defaclobjtype when 'r' then 'tables' when 'S' then 'sequences' else 'functions' end,
  case when a.grantee = 0 then 'public' else quote_ident(pg_get_userbyid(a.grantee)) end,
  case when a.is_grantable then ' with grant option' else '' end)
from pg_default_acl d, lateral aclexplode(d.defaclacl) a
where d.defaclrole = 'postgres'::regrole and d.defaclnamespace = 'public'::regnamespace and d.defaclobjtype in ('r', 'S', 'f')
  and (a.grantee = 0 or pg_get_userbyid(a.grantee) in ('postgres', 'anon', 'authenticated', 'service_role'));
