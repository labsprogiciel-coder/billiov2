-- Checks 20261202_stock.sql: stock is the sum of its movements; an issued invoice takes its tracked
-- lines out, once; a credit note brings back what returns; the app can't write sales or returns,
-- change or remove a movement, or touch another organisation's stock.
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
create role anon; create role authenticated;
grant usage on schema auth to authenticated;
insert into auth.users values
  ('00000000-0000-0000-0000-0000000000aa', 'awa@example.invalid',  '{"first_name": "Awa"}'),
  ('00000000-0000-0000-0000-0000000000bb', 'paul@example.invalid', '{"first_name": "Paul"}'),
  ('00000000-0000-0000-0000-0000000000cc', 'eve@example.invalid',  '{"first_name": "Eve"}');
create table public.organizations (id uuid primary key);
create table public.org_members (org_id uuid, user_id uuid, role text);
insert into organizations values ('00000000-0000-0000-0000-00000000000a'), ('00000000-0000-0000-0000-00000000000b');
insert into org_members values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000aa', 'owner'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000bb', 'observer'),
  ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000cc', 'owner');
create function public.my_org_ids() returns setof uuid language sql stable security definer
  as $$ select org_id from org_members where user_id = auth.uid() $$;
create function public.my_writer_org_ids() returns setof uuid language sql stable security definer
  as $$ select org_id from org_members where user_id = auth.uid() and role <> 'observer' $$;
create function public.member_display_name(p_user uuid) returns text language sql stable security definer
  as $$ select raw_user_meta_data ->> 'first_name' from auth.users where id = p_user $$;
create table public.products (id text primary key, org_id uuid references organizations on delete cascade, name text, type text);
create table public.invoices (org_id uuid, id text, status text, primary key (org_id, id));
create table public.line_items (id uuid primary key default gen_random_uuid(), org_id uuid, invoice_id text, quote_id text,
  product_id text, description text, qty numeric, price numeric);
create table public.credit_notes (org_id uuid, id text, invoice_id text, status text, lines jsonb, primary key (org_id, id));
grant select, insert, update on products, invoices, line_items, credit_notes to authenticated;

\i ../migrations/20261202_stock.sql
-- Twice: safe to run again
\i ../migrations/20261202_stock.sql

insert into products (id, org_id, name, type, track_stock) values
  ('CIM', '00000000-0000-0000-0000-00000000000a', 'Ciment', 'product', true),
  ('FER', '00000000-0000-0000-0000-00000000000a', 'Fer', 'product', true),
  ('TOL', '00000000-0000-0000-0000-00000000000a', 'Tôle, non suivie', 'product', false),
  ('LIV', '00000000-0000-0000-0000-00000000000a', 'Livraison', 'service', true),
  ('B1',  '00000000-0000-0000-0000-00000000000b', 'Produit de B', 'product', true);

do $$
declare
  a    constant uuid := '00000000-0000-0000-0000-00000000000a';
  b    constant uuid := '00000000-0000-0000-0000-00000000000b';
  awa  constant uuid := '00000000-0000-0000-0000-0000000000aa';
  paul constant uuid := '00000000-0000-0000-0000-0000000000bb';
  eve  constant uuid := '00000000-0000-0000-0000-0000000000cc';
  failures int := 0;
  n numeric;
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', awa::text, true);

  -- Opening and receipt; the author is stamped whatever is sent
  insert into stock_movements (org_id, product_id, qty, kind) values (a, 'CIM', 28, 'opening');
  insert into stock_movements (org_id, product_id, qty, kind, supplier, created_by, created_by_name) values (a, 'CIM', 100, 'receipt', 'CIMAF', paul, 'Paul');
  if (select (created_by, created_by_name) from stock_movements where kind = 'receipt') is distinct from (awa, 'Awa'::text) then
    failures := failures + 1; raise warning 'author not stamped';
  end if;
  begin insert into stock_movements (org_id, product_id, qty, kind) values (a, 'CIM', 5, 'opening'); failures := failures + 1; raise warning 'second opening';
  exception when unique_violation then null; end;
  begin insert into stock_movements (org_id, product_id, qty, kind) values (a, 'CIM', -5, 'receipt'); failures := failures + 1; raise warning 'negative receipt';
  exception when check_violation then null; end;
  begin insert into stock_movements (org_id, product_id, qty, kind) values (a, 'CIM', 0, 'correction'); failures := failures + 1; raise warning 'empty correction';
  exception when check_violation then null; end;
  -- Not tracked, a service, another organisation's product
  begin insert into stock_movements (org_id, product_id, qty, kind) values (a, 'TOL', 5, 'receipt'); failures := failures + 1; raise warning 'untracked product moved';
  exception when sqlstate 'BL003' then null; end;
  begin insert into stock_movements (org_id, product_id, qty, kind) values (a, 'LIV', 5, 'receipt'); failures := failures + 1; raise warning 'service moved';
  exception when sqlstate 'BL003' then null; end;
  begin insert into stock_movements (org_id, product_id, qty, kind) values (a, 'B1', 5, 'receipt'); failures := failures + 1; raise warning 'foreign product moved';
  exception when sqlstate 'BL003' then null; end;
  -- The app can't write a sale or a return, nor change or remove a movement
  begin insert into stock_movements (org_id, product_id, qty, kind, invoice_id, line_id) values (a, 'CIM', -5, 'sale', 'F9', 'x'); failures := failures + 1; raise warning 'sale written by the app';
  exception when insufficient_privilege then null; end;
  begin insert into stock_movements (org_id, product_id, qty, kind, credit_note_id, line_id) values (a, 'CIM', 5, 'return', 'AV9', 'x'); failures := failures + 1; raise warning 'return written by the app';
  exception when insufficient_privilege then null; end;
  begin update stock_movements set qty = 1; failures := failures + 1; raise warning 'movement changed';
  exception when insufficient_privilege then null; end;
  begin delete from stock_movements; failures := failures + 1; raise warning 'movement removed';
  exception when insufficient_privilege then null; end;

  -- A draft moves nothing; issuing takes the tracked goods out, once
  insert into invoices values (a, 'F1', 'draft');
  insert into line_items (org_id, invoice_id, product_id, description, qty, price) values
    (a, 'F1', 'CIM', 'Ciment', 20, 6500), (a, 'F1', 'FER', 'Fer', 20, 4200), (a, 'F1', 'TOL', 'Tôle', 10, 5800),
    (a, 'F1', 'LIV', 'Livraison', 1, 15000), (a, 'F1', null, 'Divers', 3, 100);
  if (select count(*) from stock_movements where invoice_id = 'F1') <> 0 then failures := failures + 1; raise warning 'draft moved stock'; end if;
  update invoices set status = 'pending' where id = 'F1';
  if (select count(*) from stock_movements where invoice_id = 'F1' and kind = 'sale') <> 2 then failures := failures + 1; raise warning 'exits: %', (select count(*) from stock_movements where invoice_id = 'F1'); end if;
  update invoices set status = 'paid' where id = 'F1';
  reset role; update invoices set status = 'draft' where id = 'F1'; set local role authenticated;
  update invoices set status = 'pending' where id = 'F1';
  if (select count(*) from stock_movements where invoice_id = 'F1') <> 2 then failures := failures + 1; raise warning 'issued twice, moved twice'; end if;
  select qty into n from product_stock where product_id = 'CIM';
  if n is distinct from 108 then failures := failures + 1; raise warning 'ciment: %', n; end if;
  -- Stock may go negative
  select qty into n from product_stock where product_id = 'FER';
  if n is distinct from -20 then failures := failures + 1; raise warning 'fer: %', n; end if;
  if (select (last_kind, last_invoice_id) from product_stock where product_id = 'FER') is distinct from ('sale'::text, 'F1'::text) then failures := failures + 1; raise warning 'last movement'; end if;

  -- Credit note: a draft moves nothing; issued, 5 bags return, the 2 bars do not
  insert into credit_notes values (a, 'AV1', 'F1', 'draft',
    '[{"id":"l1","productId":"CIM","qty":5},{"id":"l2","productId":"FER","qty":2,"restock":false},{"id":"l3","productId":"TOL","qty":1},{"id":"l4","qty":1}]');
  if exists (select 1 from stock_movements where credit_note_id = 'AV1') then failures := failures + 1; raise warning 'draft credit note moved stock'; end if;
  update credit_notes set status = 'issued' where id = 'AV1';
  if (select array_agg(product_id || ':' || qty) from stock_movements where credit_note_id = 'AV1') is distinct from array['CIM:5'] then
    failures := failures + 1; raise warning 'returns: %', (select array_agg(product_id || ':' || qty) from stock_movements where credit_note_id = 'AV1');
  end if;
  -- Issued at once
  insert into credit_notes values (a, 'AV2', 'F1', 'issued', '[{"id":"l1","productId":"FER","qty":3}]');
  select qty into n from product_stock where product_id = 'FER';
  if n is distinct from -17 then failures := failures + 1; raise warning 'fer after return: %', n; end if;
  -- Stock = sum of the movements
  if exists (select 1 from product_stock s where qty <> (select sum(qty) from stock_movements m where m.product_id = s.product_id)) then
    failures := failures + 1; raise warning 'stock is not the sum of its movements';
  end if;

  -- An observer reads but writes nothing
  perform set_config('request.jwt.claim.sub', paul::text, true);
  if (select count(*) from stock_movements) = 0 then failures := failures + 1; raise warning 'observer reads nothing'; end if;
  begin insert into stock_movements (org_id, product_id, qty, kind) values (a, 'CIM', 5, 'receipt'); failures := failures + 1; raise warning 'observer wrote';
  exception when insufficient_privilege then null; end;
  -- Another organisation sees nothing and writes nothing here
  perform set_config('request.jwt.claim.sub', eve::text, true);
  if (select count(*) from stock_movements) <> 0 or (select count(*) from product_stock) <> 0 then failures := failures + 1; raise warning 'stock read across organisations'; end if;
  begin insert into stock_movements (org_id, product_id, qty, kind) values (a, 'CIM', 5, 'receipt'); failures := failures + 1; raise warning 'written across organisations';
  exception when insufficient_privilege then null; end;
  insert into stock_movements (org_id, product_id, qty, kind) values (b, 'B1', 5, 'receipt');
  if (select qty from product_stock) is distinct from 5 then failures := failures + 1; raise warning 'own stock'; end if;

  reset role;
  if failures > 0 then raise exception '% check(s) failed', failures; end if;
end $$;
