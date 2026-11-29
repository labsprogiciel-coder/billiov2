-- Stock (PRO-247): what is left of each product, as a journal of movements.
--
--   - products.track_stock: the product's stock is followed (goods only, never services);
--     products.stock_alert: under this quantity the product is « Stock bas ».
--   - stock_movements: one row per entry or exit. The quantity left is the sum of the rows; nobody
--     types it. Rows are never changed or removed from the app.
--       opening     the stock when tracking starts (once per product)
--       receipt     goods received from a supplier (+)
--       sale        an issued invoice (−), written by the database when the invoice is issued,
--                   in the same transaction
--       return      goods back in the shop after a credit note (+), written by the database when
--                   the credit note is issued
--       correction  the difference found by a count, with its reason (+ or −)
--   - product_stock: the quantity left and the last movement of each product.
-- Drafts and quotes move nothing. Stock may go negative: selling more than the stock is allowed.
-- One depot for now (« principal »); the column is there for later.
-- Safe to run more than once.

alter table public.products add column if not exists track_stock boolean not null default false;
alter table public.products add column if not exists stock_alert numeric;
alter table public.products drop constraint if exists products_stock_alert_check;
alter table public.products add constraint products_stock_alert_check check (stock_alert is null or stock_alert >= 0);

create table if not exists public.stock_movements (
  id              uuid        primary key default gen_random_uuid(),
  org_id          uuid        not null references public.organizations(id) on delete cascade,
  product_id      text        not null references public.products(id),
  depot           text        not null default 'principal',
  qty             numeric     not null,
  kind            text        not null,
  moved_at        date        not null default current_date,
  invoice_id      text,
  credit_note_id  text,
  line_id         text,
  supplier        text,
  reference       text,
  reason          text,
  note            text,
  created_by      uuid        references auth.users(id) on delete set null,
  created_by_name text,
  created_at      timestamptz not null default clock_timestamp(),
  constraint stock_movements_kind_check check (kind in ('opening', 'receipt', 'sale', 'return', 'correction')),
  constraint stock_movements_qty_check check (
    case kind
      when 'opening' then qty >= 0
      when 'receipt' then qty > 0
      when 'sale'    then qty < 0
      when 'return'  then qty > 0
      else qty <> 0
    end),
  constraint stock_movements_source_check check (
    (kind = 'sale')   = (invoice_id is not null)
    and (kind = 'return') = (credit_note_id is not null)
    and (kind in ('sale', 'return')) = (line_id is not null))
);

create index if not exists stock_movements_product on public.stock_movements (org_id, product_id, created_at desc);
create index if not exists stock_movements_invoice on public.stock_movements (org_id, invoice_id) where invoice_id is not null;
-- One exit per invoice line, one return per credit note line, one opening per product: issuing
-- twice (a retry) writes nothing twice.
create unique index if not exists stock_movements_one_sale    on public.stock_movements (org_id, invoice_id, line_id) where kind = 'sale';
create unique index if not exists stock_movements_one_return  on public.stock_movements (org_id, credit_note_id, line_id) where kind = 'return';
create unique index if not exists stock_movements_one_opening on public.stock_movements (org_id, product_id, depot) where kind = 'opening';

-- Every movement: the product is one of the organisation's tracked goods, and the author is the
-- signed-in user, whatever the app sent.
create or replace function public.stock_movement_rules()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
begin
  if not exists (select 1 from products p
                  where p.id = new.product_id and p.org_id = new.org_id and p.track_stock and p.type = 'product') then
    raise exception 'stock_not_tracked'
      using errcode = 'BL003', hint = 'stock_not_tracked', detail = 'The stock of this product is not tracked.';
  end if;
  if v_uid is not null then
    new.created_by := v_uid;
    new.created_at := clock_timestamp();
  end if;
  new.created_by_name := case when new.created_by is null then null else public.member_display_name(new.created_by) end;
  return new;
end;
$$;

drop trigger if exists stock_movement_rules on public.stock_movements;
create trigger stock_movement_rules
  before insert on public.stock_movements
  for each row execute function public.stock_movement_rules();

-- Members read their organisation's stock. Writers add openings, receipts and corrections; sales
-- and returns only come from the triggers below. No update, no delete.
alter table public.stock_movements enable row level security;
drop policy if exists "stock_movements: members read" on public.stock_movements;
drop policy if exists "stock_movements: writers insert" on public.stock_movements;
create policy "stock_movements: members read" on public.stock_movements for select
  using (org_id in (select public.my_org_ids()));
create policy "stock_movements: writers insert" on public.stock_movements for insert
  with check (org_id in (select public.my_writer_org_ids()) and kind in ('opening', 'receipt', 'correction'));
revoke all on public.stock_movements from anon;
revoke update, delete, truncate on public.stock_movements from authenticated;
grant select, insert on public.stock_movements to authenticated;

-- An invoice leaves the draft state: each line of a tracked product goes out of stock, in the
-- transaction that issues it. Its lines can't change afterwards (20261201_lock_issued_invoices).
create or replace function public.stock_exits_on_issue()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status <> 'draft' and old.status = 'draft' then
    insert into stock_movements (org_id, product_id, qty, kind, invoice_id, line_id)
    select new.org_id, l.product_id, -l.qty, 'sale', new.id, l.id::text
      from line_items l
      join products p on p.id = l.product_id and p.org_id = new.org_id
     where l.org_id = new.org_id and l.invoice_id = new.id
       and l.qty > 0 and p.track_stock and p.type = 'product'
    on conflict (org_id, invoice_id, line_id) where kind = 'sale' do nothing;
  end if;
  return new;
end;
$$;

drop trigger if exists stock_exits_on_issue on public.invoices;
create trigger stock_exits_on_issue
  after update of status on public.invoices
  for each row execute function public.stock_exits_on_issue();

-- A credit note is issued: each credited line of a tracked product comes back, unless the line
-- says the goods did not return (restock: false; broken or lost, the customer is still credited).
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
     where p.track_stock and p.type = 'product'
       and jsonb_typeof(l -> 'qty') = 'number' and (l ->> 'qty')::numeric > 0
       and coalesce(l -> 'restock', 'true'::jsonb) <> 'false'::jsonb
    on conflict (org_id, credit_note_id, line_id) where kind = 'return' do nothing;
  end if;
  return new;
end;
$$;

drop trigger if exists stock_returns_on_credit on public.credit_notes;
create trigger stock_returns_on_credit
  after insert or update of status on public.credit_notes
  for each row execute function public.stock_returns_on_credit();

revoke all on function public.stock_movement_rules() from public, anon, authenticated;
revoke all on function public.stock_exits_on_issue() from public, anon, authenticated;
revoke all on function public.stock_returns_on_credit() from public, anon, authenticated;

-- What is left of each product, and its last movement. Read with the caller's rights.
create or replace view public.product_stock
with (security_invoker = true) as
select m.org_id,
       m.product_id,
       sum(m.qty)                                             as qty,
       max(m.created_at)                                      as last_at,
       (array_agg(m.kind order by m.created_at desc, m.id))[1]           as last_kind,
       (array_agg(m.invoice_id order by m.created_at desc, m.id))[1]     as last_invoice_id,
       (array_agg(m.credit_note_id order by m.created_at desc, m.id))[1] as last_credit_note_id
  from public.stock_movements m
 group by m.org_id, m.product_id;

revoke all on public.product_stock from anon;
grant select on public.product_stock to authenticated;
