#!/usr/bin/env bash
# One-off copy of the live Supabase project into a NEW one (owner's decision, 22 Dec 2026; see docs/handoff.ar.md).
#
# Why a dump and not the migration files: the base schema predates supabase/migrations/ (supabase/README.md),
# so replaying the migrations cannot rebuild the database.
#
# The repository is public and so are the logs of every run. This script therefore prints COUNTS, NAMES and TERSE error
# lines only: never a row, never a connection string. Do not turn on shell tracing, do not print a dump file and do not
# upload artifacts; tests/db-copy-oneoff.test.js fails if any of these appear.
#
# usage: copy.sh check|copy|verify|repair|reset      env: OLD_DB_URL NEW_DB_URL NEW_REF
#   check   read only: connects to both databases and prints counts
#   copy    copies structure, accounts, data, cron jobs, buckets and policies into the (empty) new database, then compares
#   verify  read only: compares the two databases object by object and names every difference
#   repair  makes the privileges of the new database equal to the old one (pg_dump never revokes what a new project hands
#           out by default), then compares again; it writes to the NEW database only
#   reset   empties the new database so that copy can be tried again
set -uo pipefail

OLD_REF="sbgdtuqfrnfeggkwqtrw"
MODE="${1:-check}"
: "${OLD_DB_URL:?OLD_DB_URL is not set}"
: "${NEW_DB_URL:?NEW_DB_URL is not set}"
: "${NEW_REF:?NEW_REF is not set}"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

fail() { echo "STOP: $*"; exit 1; }

# The project reference of a connection string (pooler user "postgres.<ref>" or direct host "db.<ref>.supabase.co").
# Nothing else of the string is ever printed.
ref_of() {
  local user host
  user="$(printf '%s' "$1" | sed -E 's#^[a-z]+://([^:@/]+)[:@].*#\1#')"
  host="$(printf '%s' "$1" | sed -E 's#^[a-z]+://[^@]*@([^:/?]+).*#\1#')"
  case "$user" in
    postgres.*) printf '%s' "${user#postgres.}" ;;
    *) printf '%s' "$host" | sed -E 's#^db\.([a-z0-9]+)\.supabase\.co$#\1#' ;;
  esac
}

# Guards: this script may only ever WRITE to the database whose reference the owner typed, and never to the old one.
[ "$NEW_REF" != "$OLD_REF" ] || fail "new_ref is the OLD project"
[ "$(ref_of "$OLD_DB_URL")" = "$OLD_REF" ] || fail "OLD_DB_URL does not point at the old project"
[ "$(ref_of "$NEW_DB_URL")" = "$NEW_REF" ] || fail "NEW_DB_URL does not point at the project given as new_ref"

# Terse errors keep DETAIL / CONTEXT (which can quote a row) out of the public log.
PSQL_COMMON=(-X -q -v VERBOSITY=terse -v ON_ERROR_STOP=0)
old_sql() { psql "$OLD_DB_URL" "${PSQL_COMMON[@]}" -At -F '|' "$@"; }
new_sql() { psql "$NEW_DB_URL" "${PSQL_COMMON[@]}" -At -F '|' "$@"; }

show_errors() { # $1 label, $2 error file: how many error lines, then the distinct terse messages
  local n
  n="$(grep -ciE 'error|fatal' "$2" || true)"
  echo "$1: ${n:-0} error line(s)"
  grep -iE 'error|fatal' "$2" | sed -E 's#^psql:[^ ]*: ##' | cut -c1-200 | sort | uniq -c | sort -rn | head -40
}

size_of() { wc -c < "$1" | tr -d ' '; }

do_check() {
  echo "== old project =="
  old_sql -c "select 'server', current_setting('server_version')" || fail "cannot connect to the OLD database"
  old_sql -c "select 'public tables', count(*) from pg_tables where schemaname = 'public'"
  old_sql -c "select 'products', count(*) from public.products"
  old_sql -c "select 'accounts', count(*) from auth.users"
  echo "== new project =="
  new_sql -c "select 'server', current_setting('server_version')" || fail "cannot connect to the NEW database"
  new_sql -c "select 'public tables', count(*) from pg_tables where schemaname = 'public'"
  new_sql -c "select 'private tables', count(*) from pg_tables where schemaname = 'private'"
  new_sql -c "select 'accounts', count(*) from auth.users"
  new_sql -c "select 'extensions available', string_agg(name, ',' order by name) from pg_available_extensions where name in ('pg_cron','pgcrypto','uuid-ossp','pg_stat_statements','supabase_vault')"
  echo "== client =="
  pg_dump --version
}

do_reset() {
  echo "== reset: emptying the NEW database =="
  cat > "$WORK/reset.sql" <<'SQL'
drop trigger if exists on_auth_user_created on auth.users;
drop trigger if exists z_assign_customer_number on auth.users;
select cron.unschedule(jobid) from cron.job;
delete from auth.users;
drop schema if exists private cascade;
drop schema if exists supabase_migrations cascade;
drop schema if exists public cascade;
create schema public;
grant usage on schema public to postgres, anon, authenticated, service_role;
delete from storage.buckets;
SQL
  new_sql -f "$WORK/reset.sql" > /dev/null 2> "$WORK/reset.err"
  show_errors reset "$WORK/reset.err"
}

# Runs verify.sql on both databases and prints either "match" or the differing lines (< old, > new).
# Returns 1 when they differ.
do_compare() {
  echo "== compare =="
  old_sql -f "$HERE/verify.sql" > "$WORK/old.txt" 2> "$WORK/old-verify.err"
  new_sql -f "$HERE/verify.sql" > "$WORK/new.txt" 2> "$WORK/new-verify.err"
  show_errors "verify old" "$WORK/old-verify.err"
  show_errors "verify new" "$WORK/new-verify.err"
  if diff -q "$WORK/old.txt" "$WORK/new.txt" > /dev/null; then
    echo "RESULT: the two databases match ($(wc -l < "$WORK/old.txt" | tr -d ' ') checks)"
    return 0
  fi
  echo "RESULT: differences ($(diff "$WORK/old.txt" "$WORK/new.txt" | grep -c '^[<>]') line(s); < is the old database, > the new one):"
  diff "$WORK/old.txt" "$WORK/new.txt" | grep '^[<>]' | cut -c1-400 | head -300
  return 1
}

do_verify() {
  do_check
  do_compare
}

do_repair() {
  echo "== before the repair =="
  do_compare
  echo "== repair: privileges of the NEW database set to what the old one has =="
  old_sql -f "$HERE/mirror-privileges.sql" > "$WORK/mirror.sql" 2> "$WORK/mirror-gen.err"
  show_errors "generate (old, read only)" "$WORK/mirror-gen.err"
  echo "statements generated: $(wc -l < "$WORK/mirror.sql" | tr -d ' ')"
  [ -s "$WORK/mirror.sql" ] || fail "nothing was generated: refusing to touch the new database"
  # nothing but privilege statements may ever reach the new database from this step
  if grep -qvE '^(revoke all on (table|sequence|function|procedure) |grant [A-Z]+ on (table|sequence|function|procedure) |alter default privileges for role postgres in schema public (revoke all|grant [A-Z]+) on (tables|sequences|functions) )' "$WORK/mirror.sql"; then
    fail "the generated file holds something other than privilege statements: refusing to apply it"
  fi
  new_sql -f "$WORK/mirror.sql" > /dev/null 2> "$WORK/mirror.err"
  show_errors "apply (new)" "$WORK/mirror.err"
  echo "== after the repair =="
  do_compare
}

do_copy() {
  do_check

  local existing accounts source
  existing="$(new_sql -c "select count(*) from pg_tables where schemaname in ('public','private')")"
  [ "$existing" = "0" ] || fail "the NEW database already has $existing tables in public/private; run mode reset first"
  accounts="$(new_sql -c "select count(*) from auth.users")"
  [ "$accounts" = "0" ] || fail "the NEW database already has accounts; run mode reset first"
  source="$(old_sql -c "select count(*) from public.products")"
  [ "${source:-0}" -gt 0 ] 2>/dev/null || fail "the OLD database has no products: refusing to copy an empty source"

  echo "== extensions =="
  old_sql -c "select format('create extension if not exists %I with schema %I;', extname, extnamespace::regnamespace::text) from pg_extension where extname <> 'plpgsql' order by extname" > "$WORK/ext.sql"
  new_sql -f "$WORK/ext.sql" > /dev/null 2> "$WORK/ext.err"
  show_errors extensions "$WORK/ext.err"

  echo "== dump (old) =="
  pg_dump "$OLD_DB_URL" -Fc --no-owner --no-publications --no-subscriptions \
    -n public -n private -n supabase_migrations -f "$WORK/main.dump" 2> "$WORK/dump.err" \
    || { show_errors dump "$WORK/dump.err"; fail "pg_dump of the schemas failed"; }
  pg_dump "$OLD_DB_URL" --data-only --no-owner -t auth.users -t auth.identities \
    -f "$WORK/auth.sql" 2> "$WORK/dump-auth.err" \
    || { show_errors dump-auth "$WORK/dump-auth.err"; fail "pg_dump of the accounts failed"; }
  for section in pre-data data post-data; do
    pg_restore --section="$section" --no-owner -f "$WORK/$section.sql" "$WORK/main.dump" 2> "$WORK/split.err" \
      || { show_errors split "$WORK/split.err"; fail "could not split the dump ($section)"; }
  done
  echo "dump sizes (bytes): structure $(size_of "$WORK/pre-data.sql"), data $(size_of "$WORK/data.sql"), rules $(size_of "$WORK/post-data.sql"), accounts $(size_of "$WORK/auth.sql")"

  echo "== restore (new): structure =="
  new_sql -f "$WORK/pre-data.sql" > /dev/null 2> "$WORK/pre.err"
  show_errors structure "$WORK/pre.err"

  echo "== restore (new): accounts =="
  new_sql -f "$WORK/auth.sql" > /dev/null 2> "$WORK/auth.err"
  show_errors accounts "$WORK/auth.err"

  echo "== restore (new): data =="
  new_sql -f "$WORK/data.sql" > /dev/null 2> "$WORK/data.err"
  show_errors data "$WORK/data.err"

  echo "== restore (new): indexes, constraints, triggers, policies =="
  new_sql -f "$WORK/post-data.sql" > /dev/null 2> "$WORK/post.err"
  show_errors rules "$WORK/post.err"

  echo "== outside the dumped schemas =="
  old_sql -c "select pg_get_triggerdef(t.oid) || ';' from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'auth' and not t.tgisinternal order by t.tgname" > "$WORK/auth-triggers.sql"
  new_sql -f "$WORK/auth-triggers.sql" > /dev/null 2> "$WORK/auth-triggers.err"
  show_errors "triggers on accounts" "$WORK/auth-triggers.err"

  old_sql -c "select format('insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values (%L, %L, %L, %L, %L) on conflict (id) do update set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;', id, name, public, file_size_limit, allowed_mime_types) from storage.buckets" > "$WORK/buckets.sql"
  new_sql -f "$WORK/buckets.sql" > /dev/null 2> "$WORK/buckets.err"
  show_errors buckets "$WORK/buckets.err"

  old_sql -c "select format('create policy %I on %I.%I as %s for %s to %s %s %s;', policyname, schemaname, tablename, permissive, cmd, array_to_string(roles, ', '), coalesce('using (' || qual || ')', ''), coalesce('with check (' || with_check || ')', '')) from pg_policies where schemaname = 'storage' order by policyname" > "$WORK/storage-policies.sql"
  new_sql -f "$WORK/storage-policies.sql" > /dev/null 2> "$WORK/storage-policies.err"
  show_errors "storage policies" "$WORK/storage-policies.err"

  old_sql -c "select format('select cron.schedule(%L, %L, %L);', jobname, schedule, command) from cron.job order by jobid" > "$WORK/cron.sql"
  new_sql -f "$WORK/cron.sql" > /dev/null 2> "$WORK/cron.err"
  show_errors "cron jobs" "$WORK/cron.err"

  old_sql -c "select format('alter publication supabase_realtime add table %I.%I;', schemaname, tablename) from pg_publication_tables where pubname = 'supabase_realtime' order by 1" > "$WORK/realtime.sql"
  new_sql -f "$WORK/realtime.sql" > /dev/null 2> "$WORK/realtime.err"
  show_errors realtime "$WORK/realtime.err"

  do_compare
}

case "$MODE" in
  check) do_check ;;
  copy) do_copy ;;
  verify) do_verify ;;
  repair) do_repair ;;
  reset) do_reset ;;
  *) fail "mode must be check, copy, verify, repair or reset" ;;
esac
