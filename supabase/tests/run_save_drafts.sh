#!/usr/bin/env bash
# Checks supabase/migrations/20261204_save_drafts.sql and 20261205_invoice_editor_lines.sql on a throwaway
# Postgres cluster. Usage: supabase/tests/run_save_drafts.sh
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
psql_ -f save_drafts_test.sql

A="00000000-0000-0000-0000-00000000000a"
F='{"subject":"Course","client_code":"TK","issued_at":"2026-11-01","due_at":"2026-11-15","amount":AMOUNT,"discount_pct":0,"notes":null}'
as_awa="set request.jwt.claim.role = 'authenticated'; set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000000aa'; set role authenticated;"
save() { echo "select save_invoice_draft('$A', '$1', false, '${F/AMOUNT/$2}', '$3');"; }
lines_of() { psql_ -At -c "select coalesce(string_agg(description, ',' order by description), '') || '|' || (select amount || '|' || status from invoices where id = '$1') from line_items where invoice_id = '$1'"; }
X='[{"description":"X1","qty":1,"price":100},{"description":"X2","qty":1,"price":100}]'
Y='[{"description":"Y1","qty":1,"price":300}]'

# 1. Two people save the same draft at once: the result is one save, whole (the second one).
psql_ -c "$as_awa select save_invoice_draft('$A', 'R1', true, '${F/AMOUNT/1}', '[]');" >/dev/null
psql_ -c "$as_awa begin; $(save R1 200 "$X") select pg_sleep(1.5); commit;" >/dev/null &
first=$!
sleep 0.4
psql_ -c "$as_awa $(save R1 300 "$Y")" >/dev/null
wait "$first"
got=$(lines_of R1)
[ "$got" = "Y1|300|draft" ] || { echo "FAIL: two saves at once left: $got" >&2; exit 1; }

# 2. A save is under way when the invoice is issued: the issue waits, and gets the whole save.
psql_ -c "$as_awa begin; $(save R1 200 "$X") select pg_sleep(1.5); commit;" >/dev/null &
first=$!
sleep 0.4
started=$(date +%s.%N)
psql_ -c "$as_awa update invoices set status = 'pending' where id = 'R1';"
wait "$first"
waited=$(awk -v a="$started" -v b="$(date +%s.%N)" 'BEGIN { printf "%.1f", b - a }')
awk -v w="$waited" 'BEGIN { exit !(w >= 0.8) }' || { echo "FAIL: the issue did not wait for the save (${waited}s)" >&2; exit 1; }
got=$(lines_of R1)
[ "$got" = "X1,X2|200|pending" ] || { echo "FAIL: issue during a save left: $got" >&2; exit 1; }

# 3. The invoice is being issued when a save starts: the save waits, then is refused whole.
psql_ -c "$as_awa select save_invoice_draft('$A', 'R2', true, '${F/AMOUNT/200}', '$X');" >/dev/null
psql_ -c "$as_awa begin; update invoices set status = 'pending' where id = 'R2'; select pg_sleep(1.5); commit;" >/dev/null &
first=$!
sleep 0.4
if out=$(psql_ -c "$as_awa $(save R2 300 "$Y")" 2>&1); then
  echo "FAIL: a draft was saved while it was being issued" >&2; wait "$first"; exit 1
fi
wait "$first"
case "$out" in *not_a_draft*) ;; *) echo "FAIL: unexpected error: $out" >&2; exit 1 ;; esac
got=$(lines_of R2)
[ "$got" = "X1,X2|200|pending" ] || { echo "FAIL: save during an issue left: $got" >&2; exit 1; }

# 4. A quote is being invoiced when a save starts: refused whole.
QF='{"subject":"Devis","client_code":"TK","issued_at":"2026-11-01","valid_until":"2026-11-15","amount":200,"discount_pct":0,"notes":null}'
psql_ -c "$as_awa select save_quote_draft('$A', 'QR', true, '$QF', '$X');" >/dev/null
psql_ -c "$as_awa begin; update quotes set status = 'invoiced' where id = 'QR'; select pg_sleep(1.5); commit;" >/dev/null &
first=$!
sleep 0.4
if out=$(psql_ -c "$as_awa select save_quote_draft('$A', 'QR', false, '$QF', '$Y');" 2>&1); then
  echo "FAIL: a quote was saved while it was being invoiced" >&2; wait "$first"; exit 1
fi
wait "$first"
case "$out" in *quote_locked*) ;; *) echo "FAIL: unexpected error: $out" >&2; exit 1 ;; esac
got=$(psql_ -At -c "select string_agg(description, ',' order by description) from line_items where quote_id = 'QR'")
[ "$got" = "X1,X2" ] || { echo "FAIL: save during invoicing left: $got" >&2; exit 1; }
echo "== Draft saves: all checks pass"
