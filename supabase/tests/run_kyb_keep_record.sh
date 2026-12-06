#!/usr/bin/env bash
# Checks supabase/migrations/20261212_kyb_keep_record.sql on a throwaway
# Postgres cluster. Usage: supabase/tests/run_kyb_keep_record.sh
set -euo pipefail
# Only the throwaway cluster: no inherited connection settings, no psqlrc (this script drops schemas and roles)
unset PGHOSTADDR PGPORT PGSERVICE PGSERVICEFILE
here="$(cd "$(dirname "$0")" && pwd)"
bin="$(dirname "$(command -v pg_ctl 2>/dev/null || ls /usr/lib/postgresql/*/bin/pg_ctl | tail -1)")"
dir="$(mktemp -d)"
case "$dir" in *[!A-Za-z0-9/._-]*) echo "unsupported temporary path: $dir" >&2; rm -rf "$dir"; exit 1 ;; esac
as_server() { if [ "$(id -u)" = 0 ]; then su postgres -s /bin/sh -c "$*"; else sh -c "$*"; fi; }
cleanup() { as_server "'$bin/pg_ctl' -D '$dir/data' stop -m fast" >/dev/null 2>&1 || true; rm -rf "$dir"; }
trap cleanup EXIT
[ "$(id -u)" = 0 ] && chown postgres "$dir"
as_server "'$bin/initdb' -D '$dir/data' -A trust -U postgres" >/dev/null
as_server "'$bin/pg_ctl' -D '$dir/data' -o \"-k '$dir' -c listen_addresses=''\" -l '$dir/log' start" >/dev/null
export PGOPTIONS="-c client_min_messages=warning"
psql_() { "$bin/psql" -X -h "$dir" -U postgres -d postgres -v ON_ERROR_STOP=1 -q "$@"; }
cd "$here"
# 20261211's checks again, with 20261212's trigger: every guarantee still holds
psql_ -v with_keep_record=1 -f kyb_reading_test.sql
echo "== KYB reading with 20261212: all checks pass"

# Restart from an empty database for the « kept » checks
psql_ -c "drop schema public cascade; create schema public; drop schema if exists auth cascade; drop schema if exists storage cascade; drop role if exists anon; drop role if exists authenticated; drop role if exists service_role;"
psql_ -f kyb_keep_record_test.sql
echo "== KYB keep record: all checks pass"

