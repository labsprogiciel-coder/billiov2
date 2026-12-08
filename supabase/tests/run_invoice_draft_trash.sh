#!/usr/bin/env bash
# Checks supabase/migrations/20261218_invoice_draft_trash.sql (a draft invoice put in the trash, with « Annuler »),
# on a throwaway Postgres cluster. Usage: supabase/tests/run_invoice_draft_trash.sh
set -euo pipefail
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
psql_() { "$bin/psql" -h "$dir" -U postgres -d postgres -v ON_ERROR_STOP=1 -q "$@"; }
cd "$here"
psql_ -f invoice_draft_trash_test.sql

A=00000000-0000-0000-0000-00000000000a
ADM=00000000-0000-0000-0000-0000000000a1
as_adm="set role authenticated; set request.jwt.claim.sub = '$ADM'; set request.jwt.claim.role = 'authenticated';"
series() { psql_ -At -c "select coalesce(max(last_number), 0) from invoice_number_series where org_id = '$A'"; }
psql_ -c "insert into invoices (org_id, id, created_by, status) values ('$A', 'C1', '$ADM', 'draft'), ('$A', 'C2', '$ADM', 'draft');
          insert into line_items (org_id, invoice_id, description) values ('$A', 'C1', 'Conseil'), ('$A', 'C2', 'Conseil');"

# Two sessions: a draft is being issued (not yet committed) when it is put in the trash. The trash
# must wait for the issue, then be refused: the invoice now has its legal number.
psql_ -c "$as_adm begin; update invoices set status = 'pending' where id = 'C1'; select pg_sleep(2); commit;" >/dev/null &
issue=$!
sleep 0.5
started=$(date +%s.%N)
if out=$(psql_ -c "$as_adm select trash_invoice_draft('$A', 'C1');" 2>&1); then
  echo "FAIL: a draft went to the trash while it was being issued" >&2; wait "$issue"; exit 1
fi
wait "$issue"
case "$out" in *issued_invoice_locked*) ;; *) echo "FAIL: unexpected error: $out" >&2; exit 1 ;; esac
waited=$(awk -v a="$started" -v b="$(date +%s.%N)" 'BEGIN { printf "%.1f", b - a }')
awk -v w="$waited" 'BEGIN { exit !(w >= 1) }' || { echo "FAIL: the trash did not wait for the issue (${waited}s)" >&2; exit 1; }
got=$(psql_ -At -c "select status, number is not null, deleted_at is null from invoices where id = 'C1'")
[ "$got" = "pending|t|t" ] || { echo "FAIL: issued invoice after the race: $got" >&2; exit 1; }

# Two sessions: a draft is being put in the trash (not yet committed) when someone issues it. The
# issue must wait, then update nothing, and no number is used up.
before=$(series)
psql_ -c "$as_adm begin; select trash_invoice_draft('$A', 'C2'); select pg_sleep(2); commit;" >/dev/null &
trash=$!
sleep 0.5
started=$(date +%s.%N)
out=$(psql_ -At -c "$as_adm update invoices set status = 'pending' where id = 'C2' returning id;" 2>&1)
wait "$trash"
[ -z "$out" ] || { echo "FAIL: a draft in the trash was issued: $out" >&2; exit 1; }
waited=$(awk -v a="$started" -v b="$(date +%s.%N)" 'BEGIN { printf "%.1f", b - a }')
awk -v w="$waited" 'BEGIN { exit !(w >= 1) }' || { echo "FAIL: the issue did not wait for the trash (${waited}s)" >&2; exit 1; }
[ "$(series)" = "$before" ] || { echo "FAIL: a number was used up ($before -> $(series))" >&2; exit 1; }
got=$(psql_ -At -c "select status, number is null, deleted_at is not null, (select count(*) from line_items where invoice_id = 'C2') from invoices where id = 'C2'")
[ "$got" = "draft|t|t|1" ] || { echo "FAIL: trashed draft after the race: $got" >&2; exit 1; }
echo "== Invoice draft trash: all checks pass"
