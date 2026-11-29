-- Serial numbers (PRO-247, second part): laptops, phones and the like are followed one by one.
--
--   - products.track_serials: each unit of this good has its own number; products.serial_label is
--     what the number is called (« N° de série » or « IMEI »). The option can only change while the
--     product has no movement yet.
--   - stock_movements.serial: for such a product every movement is one unit (+1 or −1) with its
--     number. A number is in stock (sum 1) or not (sum 0), never anything else: the same unit
--     can't be received twice, nor sold twice, even by two people at the same moment.
--   - line_items.serials: the units an invoice line sells. Issuing takes each of them out; the
--     invoice can't be issued unless every unit is named. A number never seen before is created
--     and sold at once.
--   - A credit note line names the units it credits (lines[].units: [{serial, restock}]); each
--     one returns under the same number unless restock is false.
--   - product_units: every known unit, whether it is in stock, and its last movement.
-- Needs 20261202_stock.sql. Safe to run more than once.

alter table public.products add column if not exists track_serials boolean not null default false;
alter table public.products add column if not exists serial_label text not null default 'N° de série';
alter table public.products drop constraint if exists products_serial_label_check;
alter table public.products add constraint products_serial_label_check check (serial_label in ('N° de série', 'IMEI'));

alter table public.stock_movements add column if not exists serial text;
alter table public.line_items add column if not exists serials text[];

create index if not exists stock_movements_serial on public.stock_movements (org_id, product_id, serial) where serial is not null;
create index if not exists stock_movements_serial_search on public.stock_movements (org_id, serial) where serial is not null;

-- How a number is stored and compared: trimmed, upper case.
create or replace function public.stock_serial(p text)
returns text language sql immutable
as $$ select nullif(upper(btrim(p)), '') $$;

-- The option can't change once the product has movements: quantities and units don't mix.
create or replace function public.lock_track_serials()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.track_serials is distinct from old.track_serials
     and exists (select 1 from stock_movements m where m.org_id = new.org_id and m.product_id = new.id) then
    raise exception 'serials_locked'
      using errcode = 'BL003', hint = 'serials_locked', detail = 'Serial tracking cannot change once the product has stock movements.';
  end if;
  return new;
end;
$$;

drop trigger if exists lock_track_serials on public.products;
create trigger lock_track_serials
  before update of track_serials on public.products
  for each row execute function public.lock_track_serials();

-- Replaces the rules of 20261202_stock.sql: same checks, plus the units.
create or replace function public.stock_movement_rules()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_serials boolean;
  v_sum numeric;
  v_seen int;
begin
  select p.track_serials into v_serials from products p
   where p.id = new.product_id and p.org_id = new.org_id and p.track_stock and p.type = 'product';
  if not found then
    raise exception 'stock_not_tracked'
      using errcode = 'BL003', hint = 'stock_not_tracked', detail = 'The stock of this product is not tracked.';
  end if;

  if v_serials then
    new.serial := public.stock_serial(new.serial);
    if new.serial is null or abs(new.qty) <> 1 or new.kind = 'opening' then
      raise exception 'serial_required'
        using errcode = 'BL003', hint = 'serial_required', detail = 'Each movement of this product is one unit with its serial number.';
    end if;
    -- One at a time per unit: two sales of the same number can't both see it in stock
    perform pg_advisory_xact_lock(hashtextextended(new.org_id::text || '/' || new.product_id || '/' || new.serial, 0));
    select coalesce(sum(m.qty), 0), count(*) into v_sum, v_seen from stock_movements m
     where m.org_id = new.org_id and m.product_id = new.product_id and m.serial = new.serial;
    if new.kind = 'sale' and v_seen = 0 then
      -- A number never seen before: created and sold at once
      insert into stock_movements (org_id, product_id, qty, kind, serial, note)
      values (new.org_id, new.product_id, 1, 'receipt', new.serial, 'Créé à la vente');
      v_sum := 1;
    end if;
    if v_sum + new.qty not in (0, 1) then
      raise exception '%', case when new.qty < 0 then 'serial_not_in_stock' else 'serial_in_stock' end
        using errcode = 'BL003', hint = case when new.qty < 0 then 'serial_not_in_stock' else 'serial_in_stock' end,
              detail = 'Serial number ' || new.serial;
    end if;
  elsif new.serial is not null then
    raise exception 'serial_not_tracked'
      using errcode = 'BL003', hint = 'serial_not_tracked', detail = 'This product is not tracked by serial number.';
  end if;

  if v_uid is not null then
    new.created_by := v_uid;
    new.created_at := clock_timestamp();
  end if;
  new.created_by_name := case when new.created_by is null then null else public.member_display_name(new.created_by) end;
  return new;
end;
$$;

-- Replaces the exits of 20261202_stock.sql: quantities as before, and one exit per unit.
create or replace function public.stock_exits_on_issue()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status <> 'draft' and old.status = 'draft' then
    -- Every unit sold must be named, once
    if exists (
      select 1 from line_items l
        join products p on p.id = l.product_id and p.org_id = new.org_id
       where l.org_id = new.org_id and l.invoice_id = new.id and l.qty > 0
         and p.track_stock and p.track_serials and p.type = 'product'
         and l.qty is distinct from (select count(distinct public.stock_serial(s)) from unnest(coalesce(l.serials, '{}')) s where public.stock_serial(s) is not null)::numeric
    ) then
      raise exception 'serials_required'
        using errcode = 'BL003', hint = 'serials_required', detail = 'Each unit sold of a serial-tracked product needs its serial number.';
    end if;

    insert into stock_movements (org_id, product_id, qty, kind, invoice_id, line_id)
    select new.org_id, l.product_id, -l.qty, 'sale', new.id, l.id::text
      from line_items l
      join products p on p.id = l.product_id and p.org_id = new.org_id
     where l.org_id = new.org_id and l.invoice_id = new.id
       and l.qty > 0 and p.track_stock and p.type = 'product' and not p.track_serials
    on conflict (org_id, invoice_id, line_id) where kind = 'sale' do nothing;

    insert into stock_movements (org_id, product_id, qty, kind, invoice_id, line_id, serial)
    select new.org_id, l.product_id, -1, 'sale', new.id, l.id::text || ':' || u.serial, u.serial
      from line_items l
      join products p on p.id = l.product_id and p.org_id = new.org_id
      cross join lateral (select distinct public.stock_serial(s) as serial from unnest(coalesce(l.serials, '{}')) s) u
     where l.org_id = new.org_id and l.invoice_id = new.id
       and l.qty > 0 and p.track_stock and p.type = 'product' and p.track_serials and u.serial is not null
       -- Issued again (a retry): the unit already left with this invoice
       and not exists (select 1 from stock_movements m where m.org_id = new.org_id and m.invoice_id = new.id
                          and m.kind = 'sale' and m.line_id = l.id::text || ':' || u.serial);
  end if;
  return new;
end;
$$;

-- Replaces the returns of 20261202_stock.sql: quantities as before, and one return per unit that
-- this invoice sold.
create or replace function public.stock_returns_on_credit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status = 'issued' and (tg_op = 'INSERT' or old.status is distinct from 'issued') then
    insert into stock_movements (org_id, product_id, qty, kind, invoice_id, credit_note_id, line_id)
    select new.org_id, p.id, (l ->> 'qty')::numeric, 'return', null, new.id, coalesce(l ->> 'id', ord::text)
      from jsonb_array_elements(coalesce(new.lines, '[]'::jsonb)) with ordinality as t(l, ord)
      join products p on p.id = l ->> 'productId' and p.org_id = new.org_id
     where p.track_stock and p.type = 'product' and not p.track_serials
       and jsonb_typeof(l -> 'qty') = 'number' and (l ->> 'qty')::numeric > 0
       and coalesce(l -> 'restock', 'true'::jsonb) <> 'false'::jsonb
    on conflict (org_id, credit_note_id, line_id) where kind = 'return' do nothing;

    insert into stock_movements (org_id, product_id, qty, kind, credit_note_id, line_id, serial)
    select new.org_id, p.id, 1, 'return', new.id, coalesce(l ->> 'id', ord::text) || ':' || public.stock_serial(u ->> 'serial'), public.stock_serial(u ->> 'serial')
      from jsonb_array_elements(coalesce(new.lines, '[]'::jsonb)) with ordinality as t(l, ord)
      join products p on p.id = l ->> 'productId' and p.org_id = new.org_id
      cross join lateral jsonb_array_elements(case when jsonb_typeof(l -> 'units') = 'array' then l -> 'units' else '[]'::jsonb end) u
     where p.track_stock and p.type = 'product' and p.track_serials
       and public.stock_serial(u ->> 'serial') is not null
       and coalesce(u -> 'restock', 'true'::jsonb) <> 'false'::jsonb
       -- Only a unit this invoice sold comes back through its credit note
       and exists (select 1 from stock_movements m where m.org_id = new.org_id and m.invoice_id = new.invoice_id
                      and m.kind = 'sale' and m.product_id = p.id and m.serial = public.stock_serial(u ->> 'serial'))
       and not exists (select 1 from stock_movements m where m.org_id = new.org_id and m.credit_note_id = new.id
                          and m.kind = 'return' and m.serial = public.stock_serial(u ->> 'serial') and m.product_id = p.id);
  end if;
  return new;
end;
$$;

revoke all on function public.lock_track_serials() from public, anon, authenticated;
revoke all on function public.stock_movement_rules() from public, anon, authenticated;
revoke all on function public.stock_exits_on_issue() from public, anon, authenticated;
revoke all on function public.stock_returns_on_credit() from public, anon, authenticated;

-- Every known unit: in stock or not, and its last movement. Read with the caller's rights.
create or replace view public.product_units
with (security_invoker = true) as
select m.org_id,
       m.product_id,
       m.serial,
       sum(m.qty) > 0                                                     as in_stock,
       max(m.created_at)                                                  as last_at,
       (array_agg(m.kind order by m.created_at desc, m.id))[1]            as last_kind,
       (array_agg(m.invoice_id order by m.created_at desc, m.id) filter (where m.kind = 'sale'))[1] as sold_invoice_id
  from public.stock_movements m
 where m.serial is not null
 group by m.org_id, m.product_id, m.serial;

revoke all on public.product_units from anon;
grant select on public.product_units to authenticated;
