-- Checks 20261203_stock_serials.sql, on the database stock_test.sql left: a unit is in stock or
-- not, never twice; an invoice names every unit it sells; an unknown number is created and sold;
-- a credit note brings back only what its invoice sold.
\i ../migrations/20261203_stock_serials.sql
-- Twice: safe to run again
\i ../migrations/20261203_stock_serials.sql

insert into products (id, org_id, name, type, track_stock, track_serials) values
  ('HP', '00000000-0000-0000-0000-00000000000a', 'Ordinateur HP', 'product', true, true),
  ('SAM', '00000000-0000-0000-0000-00000000000a', 'Samsung A15', 'product', true, true);

do $$
declare
  a    constant uuid := '00000000-0000-0000-0000-00000000000a';
  awa  constant uuid := '00000000-0000-0000-0000-0000000000aa';
  failures int := 0;
  n numeric;
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.sub', awa::text, true);

  -- Receipt: one row per unit, stored trimmed and upper case
  insert into stock_movements (org_id, product_id, qty, kind, serial) values (a, 'HP', 1, 'receipt', ' 5cd1 '), (a, 'HP', 1, 'receipt', '5CD2'), (a, 'HP', 1, 'receipt', '5CD3');
  if (select array_agg(serial order by serial) from stock_movements where product_id = 'HP') is distinct from array['5CD1', '5CD2', '5CD3'] then failures := failures + 1; raise warning 'serials not normalised'; end if;
  begin insert into stock_movements (org_id, product_id, qty, kind, serial) values (a, 'HP', 1, 'receipt', '5cd1'); failures := failures + 1; raise warning 'unit received twice';
  exception when sqlstate 'BL003' then null; end;
  begin insert into stock_movements (org_id, product_id, qty, kind) values (a, 'HP', 1, 'receipt'); failures := failures + 1; raise warning 'unit without a number';
  exception when sqlstate 'BL003' then null; end;
  begin insert into stock_movements (org_id, product_id, qty, kind, serial) values (a, 'HP', 2, 'receipt', 'X'); failures := failures + 1; raise warning 'two units under one number';
  exception when sqlstate 'BL003' then null; end;
  begin insert into stock_movements (org_id, product_id, qty, kind, serial) values (a, 'HP', 1, 'opening', 'X'); failures := failures + 1; raise warning 'opening for a serial product';
  exception when sqlstate 'BL003' then null; end;
  begin insert into stock_movements (org_id, product_id, qty, kind, serial) values (a, 'CIM', 1, 'receipt', 'X'); failures := failures + 1; raise warning 'serial on a quantity product';
  exception when sqlstate 'BL003' then null; end;
  -- The option is locked once there are movements, both ways
  begin update products set track_serials = false where id = 'HP'; failures := failures + 1; raise warning 'serials switched off with movements';
  exception when sqlstate 'BL003' then null; end;
  begin update products set track_serials = true where id = 'CIM'; failures := failures + 1; raise warning 'serials switched on with movements';
  exception when sqlstate 'BL003' then null; end;
  update products set track_serials = false where id = 'SAM'; update products set track_serials = true where id = 'SAM';
  -- A lost unit leaves by a correction; a unit not in stock can't
  insert into stock_movements (org_id, product_id, qty, kind, serial, reason) values (a, 'HP', -1, 'correction', '5CD3', 'Vol ou perte');
  begin insert into stock_movements (org_id, product_id, qty, kind, serial) values (a, 'HP', -1, 'correction', '5CD3'); failures := failures + 1; raise warning 'unit removed twice';
  exception when sqlstate 'BL003' then null; end;

  -- An invoice must name each unit
  insert into invoices values (a, 'S1', 'draft');
  insert into line_items (org_id, invoice_id, product_id, description, qty, price, serials) values (a, 'S1', 'HP', 'HP', 2, 385000, array['5cd1']);
  begin update invoices set status = 'pending' where id = 'S1'; failures := failures + 1; raise warning 'issued without every serial';
  exception when sqlstate 'BL003' then null; end;
  update line_items set serials = array['5cd1', '5CD1 '] where invoice_id = 'S1';
  begin update invoices set status = 'pending' where id = 'S1'; failures := failures + 1; raise warning 'issued with the same unit twice';
  exception when sqlstate 'BL003' then null; end;
  -- Named: both leave; an unknown IMEI is created and sold
  update line_items set serials = array['5cd1', '5CD2'] where invoice_id = 'S1';
  insert into line_items (org_id, invoice_id, product_id, description, qty, price, serials) values (a, 'S1', 'SAM', 'Samsung', 1, 95000, array['350123456789012']);
  update invoices set status = 'pending' where id = 'S1';
  if (select count(*) from stock_movements where invoice_id = 'S1' and kind = 'sale') <> 3 then failures := failures + 1; raise warning 'unit exits: %', (select count(*) from stock_movements where invoice_id = 'S1'); end if;
  select qty into n from product_stock where product_id = 'HP';
  if n is distinct from 0 then failures := failures + 1; raise warning 'hp stock: %', n; end if;
  select qty into n from product_stock where product_id = 'SAM';
  if n is distinct from 0 then failures := failures + 1; raise warning 'unknown unit not created then sold: %', n; end if;
  if (select (in_stock, last_kind, sold_invoice_id) from product_units where serial = '5CD1') is distinct from (false, 'sale'::text, 'S1'::text) then failures := failures + 1; raise warning 'unit state after sale'; end if;
  -- Issued again: nothing more
  reset role; update invoices set status = 'draft' where id = 'S1'; set local role authenticated;
  update invoices set status = 'pending' where id = 'S1';
  if (select count(*) from stock_movements where invoice_id = 'S1' and kind = 'sale') <> 3 then failures := failures + 1; raise warning 'issued twice, units left twice'; end if;
  -- A sold unit can't be sold again
  insert into invoices values (a, 'S2', 'draft');
  insert into line_items (org_id, invoice_id, product_id, description, qty, price, serials) values (a, 'S2', 'HP', 'HP', 1, 385000, array['5CD1']);
  begin update invoices set status = 'pending' where id = 'S2'; failures := failures + 1; raise warning 'unit sold twice';
  exception when sqlstate 'BL003' then null; end;

  -- Credit note: 5CD1 returns, 5CD2 does not, a unit of another invoice is ignored
  insert into credit_notes values (a, 'AVS', 'S1', 'issued',
    '[{"id":"l1","productId":"HP","qty":3,"units":[{"serial":"5cd1"},{"serial":"5CD2","restock":false},{"serial":"5CD3"}]}]');
  if (select array_agg(serial) from stock_movements where credit_note_id = 'AVS') is distinct from array['5CD1'] then failures := failures + 1; raise warning 'unit returns: %', (select array_agg(serial) from stock_movements where credit_note_id = 'AVS'); end if;
  if (select in_stock from product_units where serial = '5CD1') is not true then failures := failures + 1; raise warning 'returned unit not back in stock'; end if;
  -- Back in stock under the same number: it can be sold again
  update invoices set status = 'pending' where id = 'S2';
  if (select sold_invoice_id from product_units where serial = '5CD1') is distinct from 'S2' then failures := failures + 1; raise warning 'returned unit not sold again'; end if;
  if exists (select 1 from product_units u where in_stock <> ((select sum(qty) from stock_movements m where m.product_id = u.product_id and m.serial = u.serial) = 1)) then
    failures := failures + 1; raise warning 'a unit is neither in nor out';
  end if;

  reset role;
  if failures > 0 then raise exception '% check(s) failed', failures; end if;
end $$;
