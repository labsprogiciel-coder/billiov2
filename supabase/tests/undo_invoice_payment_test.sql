-- Checks 20261213_undo_invoice_payment.sql as the signed-in role, on a minimal schema: the person who
-- just recorded a payment by hand can undo it (and the invoice opens again), nobody else can, and not
-- an online, old, matched or already undone payment, nor one of another organisation.
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create or replace function auth.role() returns text language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.role', true), '') $$;
create table auth.users (id uuid primary key);
create role anon; create role authenticated;
grant usage on schema public, auth to authenticated;
grant execute on function auth.uid(), auth.role() to authenticated;
insert into auth.users values
  ('00000000-0000-0000-0000-0000000000a1'), ('00000000-0000-0000-0000-0000000000e1'), ('00000000-0000-0000-0000-0000000000b1');
create table public.org_members (org_id uuid, user_id uuid, role text);
insert into public.org_members values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', 'admin'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000e1', 'member'),
  ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000b1', 'admin');
create function public.my_org_ids() returns setof uuid language sql stable security definer set search_path = public as
  $$ select org_id from org_members where user_id = auth.uid() $$;
create function public.my_writer_org_ids() returns setof uuid language sql stable security definer set search_path = public as
  $$ select org_id from org_members where user_id = auth.uid() and role in ('owner', 'admin', 'accountant', 'member') $$;
create function public.my_admin_org_ids() returns setof uuid language sql stable security definer set search_path = public as
  $$ select org_id from org_members where user_id = auth.uid() and role in ('owner', 'admin') $$;
create function public.sees_all_records(p_org uuid) returns boolean language sql stable security definer set search_path = public as
  $$ select exists (select 1 from org_members where org_id = p_org and user_id = auth.uid() and role in ('owner', 'admin', 'accountant', 'observer')) $$;

-- The tables as far as the function needs them
create table public.invoices (
  org_id uuid not null, id text not null, client_code text not null default 'C1', owner_id uuid,
  due_at date not null default current_date + 30, amount numeric not null, status text not null default 'pending',
  primary key (org_id, id)
);
create table public.payments (
  id text not null, org_id uuid not null, created_by uuid, date date not null default current_date, client_code text not null default 'C1',
  inv_id text, method text not null default 'cash', ref text not null default '', amount numeric not null,
  status text not null default 'completed', source text not null default 'manual', reconciled_at timestamptz,
  primary key (org_id, id)
);
create table public.credit_notes (id text, org_id uuid, invoice_id text, amount numeric);
create function public.owns_invoice(p_org uuid, p_invoice text) returns boolean language sql stable security definer set search_path = public as
  $$ select exists (select 1 from invoices where org_id = p_org and id = p_invoice and owner_id = auth.uid()) $$;

-- The policies of 20261103_role_permissions.sql and 20261120_members_own_records.sql
do $$ declare t text; begin
  foreach t in array array['invoices', 'payments', 'credit_notes'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('create policy %I on public.%I for delete using (org_id in (select public.my_admin_org_ids()))', t || ': admin delete', t);
  end loop;
end $$;
create policy "invoices: members read" on public.invoices for select
  using (org_id in (select public.my_org_ids()) and (public.sees_all_records(org_id) or owner_id = auth.uid()));
create policy "invoices: writers update" on public.invoices for update
  using (org_id in (select public.my_writer_org_ids()) and (public.sees_all_records(org_id) or owner_id = auth.uid()))
  with check (org_id in (select public.my_writer_org_ids()));
create policy "payments: members read" on public.payments for select
  using (org_id in (select public.my_org_ids()) and (public.sees_all_records(org_id) or public.owns_invoice(org_id, inv_id)));
create policy "payments: writers insert" on public.payments for insert
  with check (org_id in (select public.my_writer_org_ids()) and (public.sees_all_records(org_id) or public.owns_invoice(org_id, inv_id)));
create policy "payments: writers update" on public.payments for update
  using (org_id in (select public.my_writer_org_ids()) and (public.sees_all_records(org_id) or public.owns_invoice(org_id, inv_id)))
  with check (org_id in (select public.my_writer_org_ids()));
create policy "credit_notes: members read" on public.credit_notes for select using (org_id in (select public.my_org_ids()));

\i ../migrations/20261028_invoice_settlement.sql
\i ../migrations/20261213_undo_invoice_payment.sql
-- safe to run twice
\i ../migrations/20261213_undo_invoice_payment.sql

\set a '''00000000-0000-0000-0000-00000000000a'''
\set b '''00000000-0000-0000-0000-00000000000b'''
\set awa '''00000000-0000-0000-0000-0000000000e1'''
\set adm '''00000000-0000-0000-0000-0000000000a1'''
\set bob '''00000000-0000-0000-0000-0000000000b1'''
insert into public.invoices (org_id, id, owner_id, amount, status, due_at) values
  (:a, 'I-1', :awa, 1000, 'paid',    current_date + 30),  -- fully paid, not yet due
  (:a, 'I-2', :awa, 1000, 'pending', current_date + 30),  -- partly paid
  (:a, 'I-3', :awa, 1000, 'paid',    current_date + 30),  -- paid by the admin
  (:a, 'I-4', :awa, 1000, 'paid',    current_date + 30),  -- paid online
  (:a, 'I-5', :awa, 1000, 'paid',    current_date + 30),  -- paid an hour ago
  (:a, 'I-6', :awa, 1000, 'paid',    current_date + 30),  -- matched with the statement
  (:a, 'I-7', :awa, 1000, 'paid',    current_date - 5),   -- past its due date
  (:a, 'I-8', :adm, 1000, 'paid',    current_date + 30),  -- the admin's, Awa can't see it
  (:b, 'I-B', :bob, 1000, 'paid',    current_date + 30);
insert into public.payments (org_id, id, inv_id, amount, created_by, source, reconciled_at, method, date) values
  (:a, 'P1', 'I-1', 1000, :awa, 'manual', null, 'momo', '2026-12-01'),
  (:a, 'P2', 'I-2',  400, :awa, 'manual', null, 'cash', current_date),
  (:a, 'P3', 'I-3', 1000, :adm, 'manual', null, 'cash', current_date),
  (:a, 'P4', 'I-4', 1000, :awa, 'paygate', null, 'momo', current_date),
  (:a, 'P5', 'I-5', 1000, :awa, 'manual', null, 'cash', current_date),
  (:a, 'P6', 'I-6', 1000, :awa, 'manual', now(), 'cash', current_date),
  (:a, 'P7', 'I-7', 1000, :awa, 'manual', null, 'cash', current_date),
  (:a, 'P8', 'I-8', 1000, :awa, 'manual', null, 'cash', current_date),
  (:b, 'PB', 'I-B', 1000, :bob, 'manual', null, 'cash', current_date);
update public.payments set created_at = now() - interval '1 hour' where id = 'P5';
-- A payment recorded before the migration has no date: it can never be undone
insert into public.invoices (org_id, id, owner_id, amount, status) values (:a, 'I-9', :awa, 1000, 'paid');
insert into public.payments (org_id, id, inv_id, amount, created_by) values (:a, 'P9', 'I-9', 1000, :awa);
update public.payments set created_at = null where id = 'P9';
-- Awa records this one herself, below
insert into public.invoices (org_id, id, owner_id, amount, status) values (:a, 'I-10', :awa, 1000, 'pending');

-- The hint an undo raises, or 'ok'
create function public.undo_hint(p_org uuid, p_id text) returns text language plpgsql as $$
declare h text;
begin
  perform public.undo_invoice_payment(p_org, p_id);
  return 'ok';
exception when others then
  get stacked diagnostics h = pg_exception_hint;
  return coalesce(nullif(h, ''), sqlerrm);
end $$;
grant execute on function public.undo_hint(uuid, text) to authenticated;

do $$ begin
  if has_function_privilege('anon', 'public.undo_invoice_payment(uuid, text)', 'execute') then
    raise exception 'anon may call undo_invoice_payment';
  end if;
  if not has_function_privilege('authenticated', 'public.undo_invoice_payment(uuid, text)', 'execute') then
    raise exception 'authenticated may not call undo_invoice_payment';
  end if;
end $$;

set role authenticated;
do $$
declare
  a constant uuid := '00000000-0000-0000-0000-00000000000a';
  b constant uuid := '00000000-0000-0000-0000-00000000000b';
  failures int := 0;
  r jsonb;
  got text;
  n int;
begin
  -- Awa, a member, undoes what she just recorded: the invoice opens again
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000e1', true);
  r := undo_invoice_payment(a, 'P1');
  if r->>'invoice_id' <> 'I-1' or r->>'invoice_status' <> 'pending' or (r->>'balance')::numeric <> 1000
     or r->>'client_code' <> 'C1' or (r->>'amount')::numeric <> 1000 or r->>'date' <> '2026-12-01' or r->>'method' <> 'momo' then
    failures := failures + 1; raise warning 'happy path: %', r;
  end if;
  if exists (select 1 from payments where id = 'P1') then failures := failures + 1; raise warning 'P1 still there'; end if;
  if (select status from invoices where id = 'I-1') <> 'pending' then failures := failures + 1; raise warning 'I-1 not reopened'; end if;
  -- twice: already gone
  got := undo_hint(a, 'P1');
  if got <> 'payment_not_found' then failures := failures + 1; raise warning 'second undo: %', got; end if;

  -- past its due date: stored 'pending' like every open invoice (the app shows it overdue)
  r := undo_invoice_payment(a, 'P7');
  if r->>'invoice_status' <> 'pending' then failures := failures + 1; raise warning 'overdue invoice: %', r; end if;

  -- a partial payment: the invoice stays as it was
  r := undo_invoice_payment(a, 'P2');
  if r->>'invoice_status' <> 'pending' or (r->>'balance')::numeric <> 1000 then failures := failures + 1; raise warning 'partial: %', r; end if;

  -- refused
  got := undo_hint(a, 'P3');
  if got <> 'not_author' then failures := failures + 1; raise warning 'another user''s payment: %', got; end if;
  got := undo_hint(a, 'P4');
  if got <> 'not_undoable' then failures := failures + 1; raise warning 'online payment: %', got; end if;
  -- when a payment was recorded is set by the database: she can't move it to the future, nor freshen an old one
  insert into payments (org_id, id, inv_id, amount, created_by, created_at) values (a, 'P10', 'I-10', 1000, '00000000-0000-0000-0000-0000000000e1', '2099-01-01');
  if (select created_at from payments where id = 'P10') <> now() then failures := failures + 1; raise warning 'insert kept the date sent'; end if;
  update payments set created_at = '2099-01-01' where id = 'P10';
  if (select created_at from payments where id = 'P10') <> now() then failures := failures + 1; raise warning 'update changed the date'; end if;
  update payments set created_at = now() where id in ('P5', 'P9');
  if exists (select 1 from payments where id in ('P5', 'P9') and created_at is not distinct from now()) then
    failures := failures + 1; raise warning 'old payment freshened';
  end if;
  -- nor delete her own fresh payment directly: only undo_invoice_payment does, and opens the invoice again
  delete from payments where id = 'P10';
  get diagnostics n = row_count;
  if n <> 0 then failures := failures + 1; raise warning 'member deleted her own payment directly'; end if;
  r := undo_invoice_payment(a, 'P10');
  if r->>'invoice_id' <> 'I-10' then failures := failures + 1; raise warning 'own fresh payment: %', r; end if;

  got := undo_hint(a, 'P5');
  if got <> 'undo_expired' then failures := failures + 1; raise warning 'old payment: %', got; end if;
  got := undo_hint(a, 'P9');
  if got <> 'undo_expired' then failures := failures + 1; raise warning 'payment from before the migration: %', got; end if;
  got := undo_hint(a, 'P6');
  if got <> 'payment_reconciled' then failures := failures + 1; raise warning 'matched payment: %', got; end if;
  got := undo_hint(a, 'P8');  -- on an invoice she can't see
  if got <> 'payment_not_found' then failures := failures + 1; raise warning 'invisible payment: %', got; end if;
  got := undo_hint(b, 'PB');  -- another organisation
  if got <> 'payment_not_found' then failures := failures + 1; raise warning 'other org: %', got; end if;
  got := undo_hint(a, 'PB');  -- another organisation's id under hers
  if got <> 'payment_not_found' then failures := failures + 1; raise warning 'other org id: %', got; end if;
  -- she can't delete the others directly either
  delete from payments where id in ('P3', 'P4', 'P5', 'P6', 'P9');
  get diagnostics n = row_count;
  if n <> 0 then failures := failures + 1; raise warning 'member deleted % payment(s) directly', n; end if;

  -- the admin can't undo Awa's payment either (it isn't theirs to undo), nor Bob one of org A's
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true);
  got := undo_hint(a, 'P8');
  if got <> 'not_author' then failures := failures + 1; raise warning 'admin undoes Awa''s: %', got; end if;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b1', true);
  got := undo_hint(a, 'P3');
  if got <> 'payment_not_found' then failures := failures + 1; raise warning 'Bob in org A: %', got; end if;
  -- Bob undoes his own
  r := undo_invoice_payment(b, 'PB');
  if r->>'invoice_status' <> 'pending' then failures := failures + 1; raise warning 'Bob: %', r; end if;

  if failures > 0 then raise exception '% check(s) failed', failures; end if;
end;
$$;

reset role;
do $$ begin
  -- P3 to P6, P8 and P9 are left; P1, P2, P7 and PB are gone
  if (select string_agg(id, ',' order by id) from payments) <> 'P3,P4,P5,P6,P8,P9' then
    raise exception 'payments left: %', (select string_agg(id, ',' order by id) from payments);
  end if;
end $$;
