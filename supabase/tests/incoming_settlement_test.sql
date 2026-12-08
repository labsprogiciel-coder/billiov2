-- Checks 20261217_incoming_payment_settlement.sql as the signed-in role, on a minimal schema: a writer settles an
-- online payment « À vérifier » on an open invoice they can see (the payment goes through record_invoice_payment,
-- the invoice is settled, the row is matched), and nobody else can; « Annuler » by the same person, within
-- 10 minutes, puts everything back; Paygate's own matches and payments matched with the statement stay.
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
  ('00000000-0000-0000-0000-0000000000a1'), ('00000000-0000-0000-0000-0000000000a2'), ('00000000-0000-0000-0000-0000000000e1'),
  ('00000000-0000-0000-0000-0000000000f1'), ('00000000-0000-0000-0000-0000000000b1');
create table public.organizations (id uuid primary key);
insert into public.organizations values ('00000000-0000-0000-0000-00000000000a'), ('00000000-0000-0000-0000-00000000000b');
create table public.org_members (org_id uuid, user_id uuid, role text);
insert into public.org_members values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', 'admin'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a2', 'admin'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000e1', 'member'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000f1', 'observer'),
  ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000b1', 'admin');
create function public.my_org_ids() returns setof uuid language sql stable security definer set search_path = public as
  $$ select org_id from org_members where user_id = auth.uid() $$;
create function public.my_writer_org_ids() returns setof uuid language sql stable security definer set search_path = public as
  $$ select org_id from org_members where user_id = auth.uid() and role in ('owner', 'admin', 'accountant', 'member') $$;
create function public.my_admin_org_ids() returns setof uuid language sql stable security definer set search_path = public as
  $$ select org_id from org_members where user_id = auth.uid() and role in ('owner', 'admin') $$;
create function public.my_posting_org_ids() returns setof uuid language sql stable security definer set search_path = public as
  $$ select org_id from org_members where user_id = auth.uid() and role in ('owner', 'admin', 'accountant') $$;
create function public.sees_all_records(p_org uuid) returns boolean language sql stable security definer set search_path = public as
  $$ select exists (select 1 from org_members where org_id = p_org and user_id = auth.uid() and role in ('owner', 'admin', 'accountant', 'observer')) $$;
create function public.member_display_name(p_user uuid) returns text language sql stable as $$ select 'Membre' $$;

-- The tables as far as the functions need them
create table public.invoices (
  org_id uuid not null, id text not null, client_code text not null default 'C1', owner_id uuid,
  due_at date not null default current_date + 30, amount numeric not null, status text not null default 'pending',
  primary key (org_id, id)
);
create table public.payments (
  id text not null, org_id uuid not null, created_by uuid, date date not null default current_date, client_code text not null default 'C1',
  inv_id text, method text not null default 'cash', ref text not null default '', amount numeric not null,
  status text not null default 'completed', source text not null default 'manual',
  primary key (org_id, id)
);
create table public.credit_notes (id text, org_id uuid, invoice_id text, amount numeric);
create table public.payment_sequences (org_id uuid primary key, last_number integer not null default 0);
create function public.owns_invoice(p_org uuid, p_invoice text) returns boolean language sql stable security definer set search_path = public as
  $$ select exists (select 1 from invoices where org_id = p_org and id = p_invoice and owner_id = auth.uid()) $$;
-- As 20261027_org_scoped_document_ids.sql
create function public.next_payment_number(p_org_id uuid) returns integer language plpgsql security definer set search_path = public as $$
declare v_next integer;
begin
  if not exists (select 1 from org_members where user_id = auth.uid() and org_id = p_org_id) then raise exception 'Unauthorized'; end if;
  insert into payment_sequences (org_id, last_number)
  values (p_org_id, coalesce((select max(substring(id from '^PAI-(\d+)$')::integer) from payments where org_id = p_org_id), 0) + 1)
  on conflict (org_id) do update set last_number = payment_sequences.last_number + 1
  returning last_number into v_next;
  return v_next;
end $$;
-- As 20261124_pispi_online_payments.sql
create table public.incoming_payments (
  id            uuid        primary key default gen_random_uuid(),
  org_id        uuid        not null references public.organizations on delete cascade,
  source        text        not null check (source in ('paygate', 'statement')),
  external_ref  text        not null,
  invoice_id    text,
  amount        numeric     not null,
  commission    numeric     not null default 0,
  net           numeric     not null,
  status        text        not null check (status in ('matched', 'to_check')),
  detail        text,
  payment_id    text,
  payout_status text        not null default 'pending' check (payout_status in ('pending', 'paid', 'none')),
  received_at   timestamptz not null,
  created_at    timestamptz not null default now(),
  unique (org_id, source, external_ref)
);
alter table public.incoming_payments enable row level security;
create policy "incoming_payments: members read" on public.incoming_payments
  for select using (org_id in (select public.my_org_ids()));
grant select, insert, update, delete on public.incoming_payments to authenticated;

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
\i ../migrations/20261125_payment_reconciliation.sql
\i ../migrations/20261213_undo_invoice_payment.sql
\i ../migrations/20261217_incoming_payment_settlement.sql
-- safe to run twice
\i ../migrations/20261217_incoming_payment_settlement.sql

\set a '''00000000-0000-0000-0000-00000000000a'''
\set b '''00000000-0000-0000-0000-00000000000b'''
\set awa '''00000000-0000-0000-0000-0000000000e1'''
\set adm '''00000000-0000-0000-0000-0000000000a1'''
\set bob '''00000000-0000-0000-0000-0000000000b1'''
insert into public.invoices (org_id, id, owner_id, amount, status) values
  (:a, 'I-1', :awa, 450000, 'pending'),  -- settled in full by an online payment
  (:a, 'I-2', :awa, 1000,   'pending'),  -- partly
  (:a, 'I-3', :awa, 1000,   'paid'),     -- already settled
  (:a, 'I-4', :awa, 1000,   'draft'),    -- never issued
  (:a, 'I-5', :adm, 5000,   'pending'),  -- the admin's: Awa can't see it
  (:a, 'I-6', :awa, 100,    'pending'),  -- too little left to pay
  (:a, 'I-7', :awa, 2000,   'overdue'),
  (:b, 'I-B', :bob, 5000,   'pending');
insert into public.incoming_payments (id, org_id, source, external_ref, invoice_id, amount, commission, net, status, detail, payout_status, received_at) values
  ('00000000-0000-0000-0000-000000000001', :a, 'paygate', 'pg_1', 'I-3', 450000, 4500, 445500, 'to_check', 'Facture déjà réglée ou fermée', 'pending', '2026-12-06 10:00:00+00'),
  ('00000000-0000-0000-0000-000000000002', :a, 'paygate', 'pg_2', null,  400,    4,    396,    'to_check', 'Facture introuvable', 'pending', '2026-12-05 09:00:00+00'),
  ('00000000-0000-0000-0000-000000000003', :a, 'paygate', 'pg_3', 'I-6', 500,    5,    495,    'to_check', 'Montant supérieur au solde de la facture', 'pending', '2026-12-05 09:00:00+00'),
  ('00000000-0000-0000-0000-000000000004', :a, 'paygate', 'pg_4:mismatch', 'I-7', 2000, 0, 0, 'to_check', 'Paiement reçu pour un autre montant ou par un autre canal : à vérifier', 'none', '2026-12-05 09:00:00+00'),
  ('00000000-0000-0000-0000-000000000005', :a, 'paygate', 'pg_5', 'I-7', 2000,   20,   1980,   'to_check', null, 'pending', '2026-12-04 09:00:00+00'),
  ('00000000-0000-0000-0000-000000000006', :a, 'paygate', 'pg_6', null,  500,    5,    495,    'to_check', null, 'pending', '2026-12-04 09:00:00+00'),
  ('00000000-0000-0000-0000-000000000007', :b, 'paygate', 'pg_7', null,  500,    5,    495,    'to_check', null, 'pending', '2026-12-04 09:00:00+00'),
  -- paid for the admin's invoice I-5, above what it had left then: Awa can't move it onto her own invoices
  ('00000000-0000-0000-0000-000000000009', :a, 'paygate', 'pg_9', 'I-5', 600,    6,    594,    'to_check', 'Montant supérieur au solde de la facture', 'pending', '2026-12-04 09:00:00+00');
-- A payment Paygate settled on its own (apply_paygate_event: no author, no matched_by)
insert into public.invoices (org_id, id, owner_id, amount, status) values (:a, 'I-8', :awa, 300, 'paid');
insert into public.payments (org_id, id, inv_id, amount, created_by, source, method) values (:a, 'PAI-0090', 'I-8', 300, null, 'online', 'pispi');
insert into public.incoming_payments (id, org_id, source, external_ref, invoice_id, amount, commission, net, status, payment_id, received_at) values
  ('00000000-0000-0000-0000-000000000008', :a, 'paygate', 'pg_8', 'I-8', 300, 3, 297, 'matched', 'PAI-0090', now());

-- The hint a call raises, or 'ok'
create function public.settle_hint(p_org uuid, p_in uuid, p_inv text) returns text language plpgsql as $$
declare h text;
begin
  perform public.settle_incoming_payment(p_org, p_in, p_inv);
  return 'ok';
exception when others then
  get stacked diagnostics h = pg_exception_hint;
  return coalesce(nullif(h, ''), sqlerrm);
end $$;
create function public.undo_hint(p_org uuid, p_in uuid) returns text language plpgsql as $$
declare h text;
begin
  perform public.undo_incoming_settlement(p_org, p_in);
  return 'ok';
exception when others then
  get stacked diagnostics h = pg_exception_hint;
  return coalesce(nullif(h, ''), sqlerrm);
end $$;
grant execute on function public.settle_hint(uuid, uuid, text), public.undo_hint(uuid, uuid) to authenticated;

do $$ begin
  if has_function_privilege('anon', 'public.settle_incoming_payment(uuid, uuid, text)', 'execute')
     or has_function_privilege('anon', 'public.undo_incoming_settlement(uuid, uuid)', 'execute') then
    raise exception 'anon may call the settlement functions';
  end if;
  if not has_function_privilege('authenticated', 'public.settle_incoming_payment(uuid, uuid, text)', 'execute')
     or not has_function_privilege('authenticated', 'public.undo_incoming_settlement(uuid, uuid)', 'execute') then
    raise exception 'authenticated may not call the settlement functions';
  end if;
  if (select prosecdef from pg_proc where proname = 'settle_incoming_payment') is not true
     or not exists (select 1 from pg_proc where proname = 'settle_incoming_payment' and 'search_path=public' = any (proconfig)) then
    raise exception 'settle_incoming_payment must be security definer with its search_path set';
  end if;
end $$;

set role authenticated;
do $$
declare
  a constant uuid := '00000000-0000-0000-0000-00000000000a';
  b constant uuid := '00000000-0000-0000-0000-00000000000b';
  awa constant uuid := '00000000-0000-0000-0000-0000000000e1';
  p1 constant uuid := '00000000-0000-0000-0000-000000000001';
  p2 constant uuid := '00000000-0000-0000-0000-000000000002';
  p3 constant uuid := '00000000-0000-0000-0000-000000000003';
  p4 constant uuid := '00000000-0000-0000-0000-000000000004';
  p5 constant uuid := '00000000-0000-0000-0000-000000000005';
  p6 constant uuid := '00000000-0000-0000-0000-000000000006';
  p7 constant uuid := '00000000-0000-0000-0000-000000000007';
  p8 constant uuid := '00000000-0000-0000-0000-000000000008';
  p9 constant uuid := '00000000-0000-0000-0000-000000000009';
  failures int := 0;
  r jsonb;
  got text;
  n int;
  pay record;
  inc record;
begin
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  -- Awa, a member, settles the payment whose invoice was already paid on her open invoice I-1
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000e1', true);
  r := settle_incoming_payment(a, p1, 'I-1');
  if r->>'payment_id' <> 'PAI-0091' or r->>'invoice_status' <> 'paid' or (r->>'balance')::numeric <> 0 or r->>'invoice_id' <> 'I-1'
     or (r->>'amount')::numeric <> 450000 or r->>'date' <> '2026-12-06' or r->>'method' <> 'pispi' or r->>'ref' <> 'Paygate pg_1'
     or r->>'client_code' <> 'C1' then
    failures := failures + 1; raise warning 'settle: %', r;
  end if;
  select * into pay from payments where id = 'PAI-0091';
  if pay.source <> 'online' or pay.method <> 'pispi' or pay.created_by is distinct from awa or pay.date <> '2026-12-06'
     or pay.amount <> 450000 or pay.inv_id <> 'I-1' or pay.ref <> 'Paygate pg_1' or pay.status <> 'completed'
     or pay.created_at is distinct from now() or pay.reconciled_at is not null then
    failures := failures + 1; raise warning 'payment written: %', row_to_json(pay);
  end if;
  if (select status from invoices where id = 'I-1') <> 'paid' then failures := failures + 1; raise warning 'I-1 not paid'; end if;
  select * into inc from incoming_payments where id = p1;
  if inc.status <> 'matched' or inc.payment_id <> 'PAI-0091' or inc.invoice_id <> 'I-1' or inc.detail is not null
     or inc.matched_by is distinct from awa or inc.matched_at is distinct from now()
     or inc.before_match <> jsonb_build_object('invoice_id', 'I-3', 'detail', 'Facture déjà réglée ou fermée') then
    failures := failures + 1; raise warning 'incoming row: %', row_to_json(inc);
  end if;
  -- twice: already matched, nothing more written
  got := settle_hint(a, p1, 'I-2');
  if got <> 'already_matched' then failures := failures + 1; raise warning 'second settle: %', got; end if;
  -- undo_invoice_payment still refuses an online payment
  begin
    perform undo_invoice_payment(a, 'PAI-0091');
    failures := failures + 1; raise warning 'undo_invoice_payment undid an online payment';
  exception when others then
    get stacked diagnostics got = pg_exception_hint;
    if got <> 'not_undoable' then failures := failures + 1; raise warning 'undo_invoice_payment: %', got; end if;
  end;

  -- a partial amount leaves the invoice open
  r := settle_incoming_payment(a, p2, 'I-2');
  if r->>'invoice_status' <> 'pending' or (r->>'balance')::numeric <> 600 then failures := failures + 1; raise warning 'partial: %', r; end if;

  -- refused, and nothing written
  got := settle_hint(a, p3, 'I-6');
  if got <> 'exceeds_balance' then failures := failures + 1; raise warning 'above the balance: %', got; end if;
  got := settle_hint(a, p6, 'I-3');
  if got <> 'invoice_not_open' then failures := failures + 1; raise warning 'paid invoice: %', got; end if;
  got := settle_hint(a, p6, 'I-4');
  if got <> 'invoice_not_open' then failures := failures + 1; raise warning 'draft: %', got; end if;
  got := settle_hint(a, p6, 'I-5');
  if got <> 'invoice_not_found' then failures := failures + 1; raise warning 'invoice she can''t see: %', got; end if;
  got := settle_hint(a, p6, 'NOPE');
  if got <> 'invoice_not_found' then failures := failures + 1; raise warning 'unknown invoice: %', got; end if;
  got := settle_hint(a, p6, 'I-B');
  if got <> 'invoice_not_found' then failures := failures + 1; raise warning 'invoice of another org: %', got; end if;
  got := settle_hint(a, p4, 'I-7');
  if got <> 'not_settleable' then failures := failures + 1; raise warning 'mismatch: %', got; end if;
  -- a payment tied to a colleague's invoice: not onto her own invoice, nor onto the colleague's
  got := settle_hint(a, p9, 'I-2');
  if got <> 'other_owner' then failures := failures + 1; raise warning 'colleague''s payment onto her invoice: %', got; end if;
  got := settle_hint(a, p9, 'I-5');
  if got <> 'invoice_not_found' then failures := failures + 1; raise warning 'colleague''s payment on its invoice: %', got; end if;
  got := settle_hint(a, p7, 'I-2');
  if got <> 'incoming_not_found' then failures := failures + 1; raise warning 'another org''s row under hers: %', got; end if;
  got := settle_hint(b, p7, 'I-B');
  if got <> 'incoming_not_found' then failures := failures + 1; raise warning 'another org: %', got; end if;
  if exists (select 1 from incoming_payments where id in (p3, p4, p6, p9) and (status <> 'to_check' or payment_id is not null or matched_by is not null)) then
    failures := failures + 1; raise warning 'a refused row changed';
  end if;
  if (select detail from incoming_payments where id = p3) <> 'Montant supérieur au solde de la facture' then
    failures := failures + 1; raise warning 'p3 detail changed';
  end if;
  if (select invoice_id from incoming_payments where id = p9) <> 'I-5' then failures := failures + 1; raise warning 'p9 invoice changed'; end if;
  -- no direct write to incoming_payments: the table is read-only for app users
  update incoming_payments set status = 'matched' where id = p6;
  get diagnostics n = row_count;
  if n <> 0 then failures := failures + 1; raise warning 'member updated incoming_payments directly'; end if;
  delete from incoming_payments where id = p6;
  get diagnostics n = row_count;
  if n <> 0 then failures := failures + 1; raise warning 'member deleted from incoming_payments directly'; end if;

  -- an observer reads but does not settle
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000f1', true);
  got := settle_hint(a, p6, 'I-7');
  if got <> 'not_allowed' then failures := failures + 1; raise warning 'observer: %', got; end if;
  got := undo_hint(a, p1);
  if got <> 'not_allowed' then failures := failures + 1; raise warning 'observer undo: %', got; end if;

  -- another admin may not undo Awa's settlement, nor Bob from another organisation
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', true);
  got := undo_hint(a, p1);
  if got <> 'not_author' then failures := failures + 1; raise warning 'another admin undoes: %', got; end if;
  -- Paygate's own match is never undone here
  got := undo_hint(a, p8);
  if got <> 'not_author' then failures := failures + 1; raise warning 'Paygate match: %', got; end if;
  -- a row still to check has nothing to undo
  got := undo_hint(a, p6);
  if got <> 'payment_not_found' then failures := failures + 1; raise warning 'nothing to undo: %', got; end if;
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000b1', true);
  got := undo_hint(a, p1);
  if got <> 'payment_not_found' then failures := failures + 1; raise warning 'Bob in org A: %', got; end if;

  -- the admin settles I-7 (overdue) for the last test cases below
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true);
  r := settle_incoming_payment(a, p5, 'I-7');
  if r->>'invoice_status' <> 'paid' then failures := failures + 1; raise warning 'overdue invoice: %', r; end if;
  r := settle_incoming_payment(a, p6, 'I-5');
  if r->>'invoice_status' <> 'pending' then failures := failures + 1; raise warning 'admin on own invoice: %', r; end if;

  -- Awa undoes hers: the payment goes, the invoice opens again, the row is back as it was
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000e1', true);
  r := undo_incoming_settlement(a, p1);
  if r->>'invoice_id' <> 'I-1' or r->>'invoice_status' <> 'pending' or (r->>'balance')::numeric <> 450000
     or (r->>'amount')::numeric <> 450000 or r->>'date' <> '2026-12-06' or r->>'payment_id' <> 'PAI-0091' then
    failures := failures + 1; raise warning 'undo: %', r;
  end if;
  if exists (select 1 from payments where id = 'PAI-0091') then failures := failures + 1; raise warning 'PAI-0091 still there'; end if;
  if (select status from invoices where id = 'I-1') <> 'pending' then failures := failures + 1; raise warning 'I-1 not reopened'; end if;
  select * into inc from incoming_payments where id = p1;
  if inc.status <> 'to_check' or inc.payment_id is not null or inc.invoice_id <> 'I-3' or inc.detail <> 'Facture déjà réglée ou fermée'
     or inc.matched_by is not null or inc.matched_at is not null or inc.before_match is not null then
    failures := failures + 1; raise warning 'incoming row after undo: %', row_to_json(inc);
  end if;
  got := undo_hint(a, p1);
  if got <> 'payment_not_found' then failures := failures + 1; raise warning 'second undo: %', got; end if;
  -- and it can be settled again
  r := settle_incoming_payment(a, p1, 'I-1');
  if r->>'invoice_status' <> 'paid' then failures := failures + 1; raise warning 'settle again: %', r; end if;

  -- a row with no invoice goes back to no invoice
  r := undo_incoming_settlement(a, p2);
  if r->>'invoice_status' <> 'pending' or (r->>'balance')::numeric <> 1000 then failures := failures + 1; raise warning 'undo partial: %', r; end if;
  if (select invoice_id from incoming_payments where id = p2) is not null
     or (select detail from incoming_payments where id = p2) <> 'Facture introuvable' then
    failures := failures + 1; raise warning 'p2 not restored';
  end if;

  -- someone who sees every record may move it onto another invoice (decision 1), and take it back
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true);
  r := settle_incoming_payment(a, p9, 'I-2');
  if r->>'invoice_id' <> 'I-2' or (r->>'amount')::numeric <> 600 then failures := failures + 1; raise warning 'admin moves it: %', r; end if;
  r := undo_incoming_settlement(a, p9);
  if r->>'invoice_id' <> 'I-2' then failures := failures + 1; raise warning 'admin undo: %', r; end if;
  select * into inc from incoming_payments where id = p9;
  if inc.status <> 'to_check' or inc.invoice_id <> 'I-5' or inc.detail <> 'Montant supérieur au solde de la facture' then
    failures := failures + 1; raise warning 'p9 after undo: %', row_to_json(inc);
  end if;

  if failures > 0 then raise exception '% check(s) failed', failures; end if;
end;
$$;

-- Time and the statement, set as the database owner
reset role;
update public.incoming_payments set matched_at = now() - interval '11 minutes' where id = '00000000-0000-0000-0000-000000000005';
update public.payments p set reconciled_at = now()
  from public.incoming_payments i where i.id = '00000000-0000-0000-0000-000000000006' and p.org_id = i.org_id and p.id = i.payment_id;

set role authenticated;
do $$
declare
  a constant uuid := '00000000-0000-0000-0000-00000000000a';
  failures int := 0;
  got text;
begin
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true);
  got := undo_hint(a, '00000000-0000-0000-0000-000000000005');
  if got <> 'undo_expired' then failures := failures + 1; raise warning 'old settlement: %', got; end if;
  got := undo_hint(a, '00000000-0000-0000-0000-000000000006');
  if got <> 'payment_reconciled' then failures := failures + 1; raise warning 'matched with the statement: %', got; end if;
  if failures > 0 then raise exception '% check(s) failed', failures; end if;
end;
$$;

reset role;
do $$ begin
  -- left: Paygate's, Awa's second settlement of p1, the admin's two; p2's payment is gone
  if (select string_agg(id || ':' || inv_id || ':' || source, ',' order by id) from payments)
     <> 'PAI-0090:I-8:online,PAI-0093:I-7:online,PAI-0094:I-5:online,PAI-0095:I-1:online' then
    raise exception 'payments left: %', (select string_agg(id || ':' || inv_id || ':' || source, ',' order by id) from payments);
  end if;
  if (select string_agg(right(id::text, 1) || ':' || status, ',' order by id) from incoming_payments)
     <> '1:matched,2:to_check,3:to_check,4:to_check,5:matched,6:matched,7:to_check,8:matched,9:to_check' then
    raise exception 'incoming rows: %', (select string_agg(right(id::text, 1) || ':' || status, ',' order by id) from incoming_payments);
  end if;
end $$;
