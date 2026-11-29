#!/usr/bin/env bash
# Checks supabase/migrations/20261202_stock.sql and 20261203_stock_serials.sql on a throwaway
# Postgres cluster. Usage: supabase/tests/run_stock.sh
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
psql_ -f stock_test.sql

# Two sessions issue the same draft at once: its goods leave the stock once.
psql_ -c "insert into invoices values ('00000000-0000-0000-0000-00000000000a', 'F2', 'draft');
          insert into line_items (org_id, invoice_id, product_id, description, qty, price) values ('00000000-0000-0000-0000-00000000000a', 'F2', 'CIM', 'Ciment', 4, 6500);"
psql_ -c "begin; update invoices set status = 'pending' where id = 'F2' and status = 'draft'; select pg_sleep(1); commit;" >/dev/null &
first=$!
sleep 0.3
psql_ -c "update invoices set status = 'pending' where id = 'F2' and status = 'draft';"
wait "$first"
moved=$(psql_ -At -c "select count(*) || ':' || sum(qty) from stock_movements where invoice_id = 'F2'")
[ "$moved" = "1:-4" ] || { echo "FAIL: issued twice at once, moved $moved" >&2; exit 1; }

# Serial numbers, on the same database
psql_ -f stock_serials_test.sql
# Two sessions sell the same unit at once: one invoice is issued, the other is refused.
psql_ -c "insert into stock_movements (org_id, product_id, qty, kind, serial) values ('00000000-0000-0000-0000-00000000000a', 'HP', 1, 'receipt', 'RACE1');
          insert into invoices values ('00000000-0000-0000-0000-00000000000a', 'R1', 'draft'), ('00000000-0000-0000-0000-00000000000a', 'R2', 'draft');
          insert into line_items (org_id, invoice_id, product_id, description, qty, price, serials) values
            ('00000000-0000-0000-0000-00000000000a', 'R1', 'HP', 'HP', 1, 1, array['RACE1']), ('00000000-0000-0000-0000-00000000000a', 'R2', 'HP', 'HP', 1, 1, array['RACE1']);"
psql_ -c "begin; update invoices set status = 'pending' where id = 'R1'; select pg_sleep(1); commit;" >/dev/null &
first=$!
sleep 0.3
if out=$(psql_ -c "update invoices set status = 'pending' where id = 'R2';" 2>&1); then
  echo "FAIL: the same unit was sold by two invoices at once" >&2; wait "$first"; exit 1
fi
wait "$first"
case "$out" in *serial_not_in_stock*) ;; *) echo "FAIL: unexpected error: $out" >&2; exit 1 ;; esac
sold=$(psql_ -At -c "select string_agg(invoice_id, ',') from stock_movements where serial = 'RACE1' and kind = 'sale'")
[ "$sold" = "R1" ] || { echo "FAIL: RACE1 sold by: $sold" >&2; exit 1; }
echo "== Stock: all checks pass"
