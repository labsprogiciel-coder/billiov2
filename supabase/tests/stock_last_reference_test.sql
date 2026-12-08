-- Checks 20261219_stock_last_reference.sql, on the database stock_test.sql and
-- stock_serials_test.sql left: product_stock keeps its columns, rights and caller's-rights reading,
-- and gives the reference of the last movement, never an older one, never another organisation's.
\i ../migrations/20261219_stock_last_reference.sql
-- Twice: safe to run again
\i ../migrations/20261219_stock_last_reference.sql
-- 20261203 does not touch product_stock: running it again keeps the new column
\i ../migrations/20261203_stock_serials.sql

insert into products (id, org_id, name, type, track_stock) values
  ('BRQ', '00000000-0000-0000-0000-00000000000a', 'Briques', 'product', true),
  ('SAB', '00000000-0000-0000-0000-00000000000a', 'Sable', 'product', true),
  ('TIE', '00000000-0000-0000-0000-00000000000a', 'Égalité', 'product', true),
  ('B2',  '00000000-0000-0000-0000-00000000000b', 'Produit 2 de B', 'product', true);

-- The shape of the view, as the superuser
do $$
declare
  failures int := 0;
  cols text[];
begin
  if not coalesce((select 'security_invoker=true' = any (reloptions) from pg_class
                    where oid = 'public.product_stock'::regclass), false) then
    failures := failures + 1; raise warning 'product_stock no longer reads with the caller''s rights';
  end if;
  select array_agg(column_name::text || ':' || data_type::text order by ordinal_position) into cols
    from information_schema.columns where table_schema = 'public' and table_name = 'product_stock';
  if cols is distinct from array['org_id:uuid', 'product_id:text', 'qty:numeric', 'last_at:timestamp with time zone',
                                 'last_kind:text', 'last_invoice_id:text', 'last_credit_note_id:text', 'last_reference:text'] then
    failures := failures + 1; raise warning 'columns: %', cols;
  end if;
  if has_table_privilege('anon', 'public.product_stock', 'select') then failures := failures + 1; raise warning 'anon reads the stock'; end if;
  if not has_table_privilege('authenticated', 'public.product_stock', 'select') then failures := failures + 1; raise warning 'members cannot read the stock'; end if;
  if has_table_privilege('authenticated', 'public.product_stock', 'insert') then failures := failures + 1; raise warning 'members write the view'; end if;
  if failures > 0 then raise exception '% check(s) failed', failures; end if;
end $$;

-- Two movements at the same instant: the reference follows last_kind (same order, same row)
insert into stock_movements (org_id, product_id, qty, kind, reference, created_at) values
  ('00000000-0000-0000-0000-00000000000a', 'TIE', 10, 'opening', 'DEP-1', '2026-01-01 10:00+00'),
  ('00000000-0000-0000-0000-00000000000a', 'TIE', 5, 'receipt', 'BL-TIE', '2026-01-01 10:00+00');

do $$
declare
  a    constant uuid := '00000000-0000-0000-0000-00000000000a';
  b    constant uuid := '00000000-0000-0000-0000-00000000000b';
  awa  constant uuid := '00000000-0000-0000-0000-0000000000aa';
  eve  constant uuid := '00000000-0000-0000-0000-0000000000cc';
  failures int := 0;
  r record;
begin
  -- Tie: whichever row comes first, kind and reference are the same row's
  select last_kind, last_reference into r from product_stock where product_id = 'TIE';
  if (r.last_kind, r.last_reference) not in (('opening'::text, 'DEP-1'::text), ('receipt'::text, 'BL-TIE'::text)) then
    failures := failures + 1; raise warning 'tie: kind % with reference %', r.last_kind, r.last_reference;
  end if;
  if (r.last_kind, r.last_reference) is distinct from
     (select (kind, reference) from stock_movements where product_id = 'TIE' order by created_at desc, id limit 1) then
    failures := failures + 1; raise warning 'tie: not the same row as the movement order';
  end if;

  set local role authenticated;
  perform set_config('request.jwt.claim.sub', awa::text, true);

  -- A receipt with its delivery note
  insert into stock_movements (org_id, product_id, qty, kind) values (a, 'BRQ', 2000, 'opening');
  insert into stock_movements (org_id, product_id, qty, kind, supplier, reference) values (a, 'BRQ', 400, 'receipt', 'CIMAF', ' BL-0451 ');
  select * into r from product_stock where product_id = 'BRQ';
  if (r.qty, r.last_kind, r.last_reference, r.last_invoice_id, r.last_credit_note_id)
     is distinct from (2400::numeric, 'receipt'::text, 'BL-0451'::text, null::text, null::text) then
    failures := failures + 1; raise warning 'receipt: % % % % %', r.qty, r.last_kind, r.last_reference, r.last_invoice_id, r.last_credit_note_id;
  end if;

  -- A sale afterwards: its invoice, and no stale delivery note
  insert into invoices values (a, 'F7', 'draft');
  insert into line_items (org_id, invoice_id, product_id, description, qty, price) values (a, 'F7', 'BRQ', 'Briques', 100, 250);
  update invoices set status = 'pending' where id = 'F7';
  select * into r from product_stock where product_id = 'BRQ';
  if (r.qty, r.last_kind, r.last_invoice_id, r.last_reference) is distinct from (2300::numeric, 'sale'::text, 'F7'::text, null::text) then
    failures := failures + 1; raise warning 'sale after receipt: % % % %', r.qty, r.last_kind, r.last_invoice_id, r.last_reference;
  end if;

  -- A correction without a reference after a referenced receipt: none shown
  insert into stock_movements (org_id, product_id, qty, kind, reference) values (a, 'SAB', 30, 'receipt', 'BL-0452');
  insert into stock_movements (org_id, product_id, qty, kind, reason) values (a, 'SAB', -2, 'correction', 'Casse');
  select * into r from product_stock where product_id = 'SAB';
  if (r.qty, r.last_kind, r.last_reference) is distinct from (28::numeric, 'correction'::text, null::text) then
    failures := failures + 1; raise warning 'correction after receipt: % % %', r.qty, r.last_kind, r.last_reference;
  end if;
  -- A reference made of spaces reads as none
  insert into stock_movements (org_id, product_id, qty, kind, reference) values (a, 'SAB', 1, 'receipt', '   ');
  if (select last_reference from product_stock where product_id = 'SAB') is not null then
    failures := failures + 1; raise warning 'blank reference shown';
  end if;
  -- A correction with a reference shows it
  insert into stock_movements (org_id, product_id, qty, kind, reason, reference) values (a, 'SAB', 1, 'correction', 'Inventaire', 'INV-12');
  if (select (last_kind, last_reference) from product_stock where product_id = 'SAB') is distinct from ('correction'::text, 'INV-12'::text) then
    failures := failures + 1; raise warning 'correction reference';
  end if;

  -- Stock is still the sum of its movements
  if exists (select 1 from product_stock s
              where qty <> (select sum(qty) from stock_movements m where m.org_id = s.org_id and m.product_id = s.product_id)) then
    failures := failures + 1; raise warning 'stock is not the sum of its movements';
  end if;

  -- Another organisation: its own reference, nothing of A's
  perform set_config('request.jwt.claim.sub', eve::text, true);
  insert into stock_movements (org_id, product_id, qty, kind, reference) values (b, 'B2', 7, 'receipt', 'BL-B-9');
  if exists (select 1 from product_stock where org_id <> b) then failures := failures + 1; raise warning 'stock of A read by B'; end if;
  if (select last_reference from product_stock where product_id = 'B2') is distinct from 'BL-B-9' then
    failures := failures + 1; raise warning 'B reads its own reference';
  end if;
  perform set_config('request.jwt.claim.sub', awa::text, true);
  if exists (select 1 from product_stock where org_id <> a or last_reference = 'BL-B-9') then
    failures := failures + 1; raise warning 'reference of B read by A';
  end if;
  if (select count(*) from product_stock where product_id = 'BRQ') <> 1 then failures := failures + 1; raise warning 'A lost its stock'; end if;

  reset role;
  if failures > 0 then raise exception '% check(s) failed', failures; end if;
end $$;
