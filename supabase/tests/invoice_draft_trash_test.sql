-- Checks 20261218_invoice_draft_trash.sql as the signed-in role, on a minimal schema with the real
-- numbering, lock, draft-save and member migrations: a draft goes to the trash and comes back whole,
-- an issued invoice never does, a draft in the trash is out of sight and can be neither saved nor
-- issued, the books and the numbering are untouched, and the purge erases only expired drafts.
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
  ('00000000-0000-0000-0000-0000000000a1'), ('00000000-0000-0000-0000-0000000000c1'),
  ('00000000-0000-0000-0000-0000000000e1'), ('00000000-0000-0000-0000-0000000000e2'),
  ('00000000-0000-0000-0000-0000000000f1'), ('00000000-0000-0000-0000-0000000000b1');
create table public.organizations (id uuid primary key, plan text, suspended_at timestamptz);
insert into public.organizations values ('00000000-0000-0000-0000-00000000000a', 'business'), ('00000000-0000-0000-0000-00000000000b', 'business');
create table public.org_members (org_id uuid, user_id uuid, role text);
insert into public.org_members values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', 'admin'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000c1', 'accountant'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000e1', 'member'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000e2', 'member'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000f1', 'observer'),
  ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000b1', 'admin');
create function public.my_org_ids() returns setof uuid language sql stable security definer set search_path = public as
  $$ select org_id from org_members where user_id = auth.uid() $$;
-- As 20261206_platform_admin.sql: a suspended organisation changes nothing
create function public.my_writer_org_ids() returns setof uuid language sql stable security definer set search_path = public as
  $$ select m.org_id from org_members m where m.user_id = auth.uid() and m.role in ('owner', 'admin', 'accountant', 'member')
       and not exists (select 1 from organizations o where o.id = m.org_id and o.suspended_at is not null) $$;
create function public.my_admin_org_ids() returns setof uuid language sql stable security definer set search_path = public as
  $$ select org_id from org_members where user_id = auth.uid() and role in ('owner', 'admin') $$;

-- Supabase Realtime, as far as the migration needs it: realtime.send writes the broadcast into
-- realtime.messages, and a client may listen on a topic when a select policy lets it read there
create schema realtime;
create table realtime.messages (id serial primary key, topic text not null, extension text not null, event text,
  payload jsonb, private boolean);
alter table realtime.messages enable row level security;
grant usage on schema realtime to authenticated;
grant select on realtime.messages to authenticated;
create function realtime.topic() returns text language sql stable
  as $$ select nullif(current_setting('realtime.topic', true), '') $$;
grant execute on function realtime.topic() to authenticated;
create function realtime.send(payload jsonb, event text, topic text, private boolean default true) returns void
  language sql as $$ insert into realtime.messages (topic, extension, event, payload, private)
                     values (topic, 'broadcast', event, payload, private) $$;

-- The tables as far as these migrations need them
create table public.invoices (org_id uuid not null references public.organizations, id text not null, created_by uuid,
  subject text not null default '', client_code text not null default 'TK', issued_at date not null default current_date,
  due_at date not null default current_date + 14, amount numeric not null default 0, status text not null default 'draft',
  discount_pct numeric not null default 0, notes jsonb, owner_id uuid, primary key (org_id, id));
create table public.quotes (org_id uuid not null, id text not null, created_by uuid, subject text not null default '',
  client_code text not null default 'TK', issued_at date not null default current_date, valid_until date not null default current_date,
  amount numeric not null default 0, status text not null default 'draft', discount_pct numeric not null default 0, notes jsonb,
  owner_id uuid, invoice_id text, primary key (org_id, id));
create table public.line_items (id uuid primary key default gen_random_uuid(), org_id uuid not null, invoice_id text, quote_id text,
  product_id text, description text not null, unit text not null default 'unité', qty numeric not null default 1,
  price numeric not null default 0 check (price >= 0), tax_group text, serials text[],
  foreign key (org_id, invoice_id) references public.invoices (org_id, id) on delete cascade);
create table public.payments (id text not null, org_id uuid not null, inv_id text, amount numeric not null default 0, primary key (org_id, id),
  foreign key (org_id, inv_id) references public.invoices (org_id, id) on delete set null (inv_id));
create table public.credit_notes (id text not null, org_id uuid not null, invoice_id text not null, amount numeric not null default 0,
  primary key (org_id, id), foreign key (org_id, invoice_id) references public.invoices (org_id, id) on delete restrict);
create table public.clients (org_id uuid not null, code text not null, owner_id uuid, primary key (org_id, code));
create table public.activities (org_id uuid not null, id serial primary key);
create table public.journal_entries (id serial primary key, org_id uuid not null, piece text not null);

-- The policies of 20261103_role_permissions.sql that 20261120 leaves as they are
do $$ declare t text; begin
  foreach t in array array['invoices', 'quotes', 'line_items', 'payments', 'credit_notes', 'clients', 'activities', 'journal_entries'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
  end loop;
  foreach t in array array['invoices', 'quotes', 'payments', 'credit_notes', 'clients'] loop
    execute format('create policy %I on public.%I for insert with check (org_id in (select public.my_writer_org_ids()))', t || ': writers insert', t);
    execute format('create policy %I on public.%I for delete using (org_id in (select public.my_admin_org_ids()))', t || ': admin delete', t);
  end loop;
end $$;
create policy "quotes: all" on public.quotes for all using (true) with check (true);
create policy "journal: read" on public.journal_entries for select using (org_id in (select public.my_org_ids()));

\i ../migrations/20261120_members_own_records.sql
\i ../migrations/20261113_invoice_numbering.sql
\i ../migrations/20261201_lock_issued_invoices.sql
\i ../migrations/20261204_save_drafts.sql
\i ../migrations/20261205_invoice_editor_lines.sql
\i ../migrations/20261218_invoice_draft_trash.sql
-- Twice: safe to run again
\i ../migrations/20261218_invoice_draft_trash.sql

-- As the migration: an issued invoice, an old draft created before (no created_at), a member's
-- issued invoice with a journal entry, and another organisation's draft
insert into public.invoices (org_id, id, status, owner_id, created_by, amount) values
  ('00000000-0000-0000-0000-00000000000a', 'F1', 'pending', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000a1', 1000),
  ('00000000-0000-0000-0000-00000000000a', 'OLD', 'draft', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000e1', 500),
  ('00000000-0000-0000-0000-00000000000b', 'B1', 'draft', '00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000b1', 100);
update public.invoices set created_at = null where id = 'OLD';
insert into public.journal_entries (org_id, piece) values ('00000000-0000-0000-0000-00000000000a', 'VE-F1');

create function public.test_as(u uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub', u::text, true), set_config('request.jwt.claim.role', 'authenticated', true);
$$;
grant execute on function public.test_as(uuid) to authenticated;

do $$
declare
  a    constant uuid := '00000000-0000-0000-0000-00000000000a';
  b    constant uuid := '00000000-0000-0000-0000-00000000000b';
  adm  constant uuid := '00000000-0000-0000-0000-0000000000a1';
  acc  constant uuid := '00000000-0000-0000-0000-0000000000c1';
  awa  constant uuid := '00000000-0000-0000-0000-0000000000e1';
  ali  constant uuid := '00000000-0000-0000-0000-0000000000e2';
  obs  constant uuid := '00000000-0000-0000-0000-0000000000f1';
  bob  constant uuid := '00000000-0000-0000-0000-0000000000b1';
  f    constant jsonb := '{"subject":"Chantier","client_code":"TK","issued_at":"2026-11-01","due_at":"2026-11-15","amount":2000,"discount_pct":0,"notes":null}';
  two  constant jsonb := '[{"description":"Ciment","qty":2,"price":500},{"description":"Sable","qty":1,"price":1000}]';
  failures int := 0;
  r public.invoices;
  n int;
  series int;
  entries int := (select count(*) from journal_entries);
begin
  set local role authenticated;

  -- ── The admin's draft: in the trash, out of sight, and back whole ────────
  perform public.test_as(adm);
  perform save_invoice_draft(a, 'D1', true, f, two);
  r := trash_invoice_draft(a, 'D1');
  if r.deleted_at is null or r.deleted_by is distinct from adm then failures := failures + 1; raise warning 'not trashed: %', r; end if;
  if exists (select 1 from invoices where id = 'D1') then failures := failures + 1; raise warning 'trashed draft still read'; end if;
  if exists (select 1 from line_items where invoice_id = 'D1') then failures := failures + 1; raise warning 'trashed lines still read'; end if;
  -- Neither saved, nor issued, nor its lines changed
  begin perform save_invoice_draft(a, 'D1', false, f, '[]'); failures := failures + 1; raise warning 'trashed draft saved';
  exception when sqlstate 'BL005' then null; end;
  update invoices set status = 'pending' where id = 'D1';
  get diagnostics n = row_count;
  if n <> 0 then failures := failures + 1; raise warning 'trashed draft issued'; end if;
  begin insert into line_items (org_id, invoice_id, description) values (a, 'D1', 'Ajout'); failures := failures + 1; raise warning 'line added to trashed draft';
  exception when insufficient_privilege then null; end;
  -- Trashing again: nothing changes
  r := trash_invoice_draft(a, 'D1');
  if r.deleted_at is null then failures := failures + 1; raise warning 'second trash'; end if;
  -- Back, with its lines
  r := restore_invoice_draft(a, 'D1');
  if r.deleted_at is not null or r.deleted_by is not null then failures := failures + 1; raise warning 'not restored: %', r; end if;
  if (select count(*) from line_items where invoice_id = 'D1') <> 2 or not exists (select 1 from invoices where id = 'D1') then
    failures := failures + 1; raise warning 'restored draft incomplete';
  end if;
  -- Restoring again returns the row
  r := restore_invoice_draft(a, 'D1');
  if r.id <> 'D1' then failures := failures + 1; raise warning 'second restore'; end if;
  -- Not by a plain update, as the signed-in role: the trigger puts the columns back
  update invoices set deleted_at = now(), deleted_by = adm, created_by = awa, created_at = now() - interval '1 day' where id = 'D1';
  if (select deleted_at is not null or created_by <> adm or created_at < now() - interval '1 minute' from invoices where id = 'D1') then
    failures := failures + 1; raise warning 'trash columns written by update';
  end if;
  -- Nor on insert
  insert into invoices (org_id, id, deleted_at, created_by, created_at) values (a, 'D9', now(), awa, now() - interval '1 day');
  if (select deleted_at is not null or created_by <> adm or created_at < now() - interval '1 minute' from invoices where id = 'D9') then
    failures := failures + 1; raise warning 'trash columns written on insert';
  end if;

  -- ── An issued invoice is never deleted ───────────────────────────────────
  begin perform trash_invoice_draft(a, 'F1'); failures := failures + 1; raise warning 'issued invoice trashed';
  exception when sqlstate 'BL002' then null; end;
  if (select deleted_at from invoices where id = 'F1') is not null then failures := failures + 1; raise warning 'issued invoice in trash'; end if;
  -- A draft with a payment or an entry is not either, and the books stay as they are
  perform save_invoice_draft(a, 'D2', true, f, two);
  reset role;
  insert into payments (id, org_id, inv_id, amount) values ('PAI-1', a, 'D2', 10);
  set local role authenticated;
  begin perform trash_invoice_draft(a, 'D2'); failures := failures + 1; raise warning 'draft with a payment trashed';
  exception when sqlstate 'BL002' then null; end;
  perform save_invoice_draft(a, 'D3', true, f, two);
  reset role;
  insert into journal_entries (org_id, piece) values (a, 'VE-D3');
  entries := entries + 1;
  set local role authenticated;
  begin perform trash_invoice_draft(a, 'D3'); failures := failures + 1; raise warning 'draft with an entry trashed';
  exception when sqlstate 'BL002' then null; end;
  if (select count(*) from journal_entries) <> entries then failures := failures + 1; raise warning 'journal changed'; end if;

  -- ── Who may ──────────────────────────────────────────────────────────────
  -- A member: their own new draft, yes, for 10 minutes; restored by them
  perform public.test_as(awa);
  perform save_invoice_draft(a, 'M1', true, f || jsonb_build_object('owner_id', awa), two);
  r := trash_invoice_draft(a, 'M1');
  if r.deleted_by is distinct from awa then failures := failures + 1; raise warning 'member could not trash own new draft'; end if;
  r := restore_invoice_draft(a, 'M1');
  if r.deleted_at is not null then failures := failures + 1; raise warning 'member could not restore'; end if;
  -- Not their old draft (no creation time), not after 10 minutes
  begin perform trash_invoice_draft(a, 'OLD'); failures := failures + 1; raise warning 'member trashed an old draft';
  exception when sqlstate '42501' then null; end;
  reset role;
  update invoices set created_at = now() - interval '11 minutes' where id = 'M1';
  set local role authenticated;
  begin perform trash_invoice_draft(a, 'M1'); failures := failures + 1; raise warning 'member trashed after 10 minutes';
  exception when sqlstate '42501' then null; end;
  -- Not someone else's draft (they don't even see it)
  perform public.test_as(ali);
  begin perform trash_invoice_draft(a, 'D1'); failures := failures + 1; raise warning 'member trashed another one''s draft';
  exception when sqlstate 'P0002' then null; end;
  -- An accountant sees it, but did not create it
  perform public.test_as(acc);
  begin perform trash_invoice_draft(a, 'D1'); failures := failures + 1; raise warning 'accountant trashed another one''s draft';
  exception when sqlstate '42501' then null; end;
  -- An observer: never, and told it is read only (not « only admins »)
  perform public.test_as(obs);
  begin perform trash_invoice_draft(a, 'D1'); failures := failures + 1; raise warning 'observer trashed';
  exception when sqlstate '42501' then
    if sqlerrm <> 'invoice_trash_read_only' then failures := failures + 1; raise warning 'observer refusal: %', sqlerrm; end if;
  end;
  -- A suspended organisation: not even its admin, and told it is read only
  reset role;
  update organizations set suspended_at = now() where id = a;
  set local role authenticated;
  perform public.test_as(adm);
  begin perform trash_invoice_draft(a, 'D1'); failures := failures + 1; raise warning 'suspended org trashed';
  exception when sqlstate '42501' then
    if sqlerrm <> 'invoice_trash_read_only' then failures := failures + 1; raise warning 'suspended refusal: %', sqlerrm; end if;
  end;
  begin perform purge_trashed_invoice_drafts(a); failures := failures + 1; raise warning 'suspended org purged';
  exception when sqlstate '42501' then null; end;
  reset role;
  update organizations set suspended_at = null where id = a;
  set local role authenticated;
  -- Another organisation: not found
  perform public.test_as(bob);
  begin perform trash_invoice_draft(a, 'D1'); failures := failures + 1; raise warning 'other org trashed';
  exception when sqlstate 'P0002' then null; end;
  begin perform trash_invoice_draft(b, 'D1'); failures := failures + 1; raise warning 'unknown id trashed';
  exception when sqlstate 'P0002' then null; end;

  -- ── Taking back ──────────────────────────────────────────────────────────
  perform public.test_as(adm);
  r := trash_invoice_draft(a, 'D1');
  -- Whether it is in the trash: told to its organisation only
  if not invoice_in_trash(a, 'D1') then failures := failures + 1; raise warning 'invoice_in_trash false for the org'; end if;
  perform public.test_as(bob);
  if invoice_in_trash(a, 'D1') then failures := failures + 1; raise warning 'invoice_in_trash told another organisation'; end if;
  perform public.test_as(adm);
  -- Not by a member, an observer, the other organisation
  foreach n in array array[1, 2, 3] loop
    perform public.test_as((array[awa, obs, bob])[n]);
    begin perform restore_invoice_draft(a, 'D1'); failures := failures + 1; raise warning 'restored by %', n;
    exception when sqlstate 'P0002' then null; end;
  end loop;
  -- The admin, for 15 days
  reset role;
  update invoices set deleted_at = now() - interval '14 days' where id = 'D1';
  set local role authenticated;
  perform public.test_as(adm);
  r := restore_invoice_draft(a, 'D1');
  if r.deleted_at is not null then failures := failures + 1; raise warning 'admin could not restore within 15 days'; end if;
  r := trash_invoice_draft(a, 'D1');
  reset role;
  update invoices set deleted_at = now() - interval '15 days 1 minute' where id = 'D1';
  set local role authenticated;
  begin perform restore_invoice_draft(a, 'D1'); failures := failures + 1; raise warning 'restored after 15 days';
  exception when sqlstate 'P0002' then null; end;
  -- A member who trashed their own draft: 10 minutes only
  perform public.test_as(awa);
  perform save_invoice_draft(a, 'M2', true, f || jsonb_build_object('owner_id', awa), two);
  r := trash_invoice_draft(a, 'M2');
  reset role;
  update invoices set deleted_at = now() - interval '11 minutes' where id = 'M2';
  set local role authenticated;
  begin perform restore_invoice_draft(a, 'M2'); failures := failures + 1; raise warning 'member restored after 10 minutes';
  exception when sqlstate 'P0002' then null; end;

  -- ── Every open list hears of the trash (Realtime broadcast) ─────────────
  reset role;
  delete from realtime.messages;
  set local role authenticated;
  perform public.test_as(awa);
  perform save_invoice_draft(a, 'M3', true, f || jsonb_build_object('owner_id', awa), two);
  r := trash_invoice_draft(a, 'M3');
  r := restore_invoice_draft(a, 'M3');
  -- Neither a save nor a plain update of deleted_at (put back by the guard) sends anything
  perform save_invoice_draft(a, 'M3', false, f || jsonb_build_object('owner_id', awa), two);
  update invoices set deleted_at = now() where id = 'M3';
  reset role;
  if (select count(*) from realtime.messages) <> 4
     or (select count(*) from realtime.messages where topic = 'invoices:' || a and event = 'invoice_trash'
           and private and payload->>'id' = 'M3') <> 2
     or (select count(*) from realtime.messages where topic = 'invoices:' || a || ':' || awa
           and payload->>'id' = 'M3') <> 2
     or not exists (select 1 from realtime.messages where topic = 'invoices:' || a and payload->>'deleted_at' is not null)
     or not exists (select 1 from realtime.messages where topic = 'invoices:' || a and payload ? 'deleted_at' and payload->'deleted_at' = 'null'::jsonb)
     or exists (select 1 from realtime.messages where payload - 'id' - 'deleted_at' <> '{}'::jsonb) then
    failures := failures + 1; raise warning 'broadcasts: %', (select jsonb_agg(m) from realtime.messages m);
  end if;
  -- Who hears: the organisation's topic for those who see every record, a member's own topic for them
  set local role authenticated;
  foreach n in array array[1, 2, 3, 4, 5, 6] loop
    perform public.test_as((array[adm, acc, awa, ali, bob, awa])[n]);
    perform set_config('realtime.topic', (array['invoices:' || a, 'invoices:' || a, 'invoices:' || a, 'invoices:' || a || ':' || awa,
                                                'invoices:' || a, 'invoices:' || a || ':' || awa])[n], true);
    if exists (select 1 from realtime.messages) <> (n in (1, 2, 6)) then
      failures := failures + 1; raise warning 'listener % on % hears: %', n, realtime.topic(), not (n in (1, 2, 6));
    end if;
  end loop;
  perform set_config('realtime.topic', '', true);

  -- ── Server code: a trashed draft cannot be issued, and uses no number ────
  reset role;
  perform set_config('request.jwt.claim.role', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  select coalesce(max(last_number), 0) into series from invoice_number_series where org_id = a;
  begin update invoices set status = 'pending' where id = 'M2'; failures := failures + 1; raise warning 'service issued a trashed draft';
  exception when check_violation then null; end;
  if (select coalesce(max(last_number), 0) from invoice_number_series where org_id = a) <> series then failures := failures + 1; raise warning 'number used'; end if;

  -- ── Purge ────────────────────────────────────────────────────────────────
  -- D1: 15 days and more, with lines and a quote link → erased, link cleared. M2: 11 minutes → kept.
  insert into quotes (org_id, id, invoice_id, status) values (a, 'Q1', 'D1', 'accepted'), (a, 'Q2', 'M2', 'accepted');
  -- Only an admin of the organisation, or no signed-in user for all of them
  perform public.test_as(acc);
  set local role authenticated;
  begin perform purge_trashed_invoice_drafts(a); failures := failures + 1; raise warning 'accountant purged';
  exception when sqlstate '42501' then null; end;
  perform public.test_as(adm);
  begin perform purge_trashed_invoice_drafts(null); failures := failures + 1; raise warning 'signed-in purge of every org';
  exception when sqlstate '42501' then null; end;
  -- Run by a trash (the admin's), as signed in: lines go by cascade through the lock triggers
  perform save_invoice_draft(a, 'D4', true, f, two);
  r := trash_invoice_draft(a, 'D4');
  reset role;
  if exists (select 1 from invoices where id = 'D1') or exists (select 1 from line_items where invoice_id = 'D1') then
    failures := failures + 1; raise warning 'expired draft not purged';
  end if;
  if (select invoice_id from quotes where id = 'Q1') is not null then failures := failures + 1; raise warning 'quote link kept'; end if;
  if (select invoice_id from quotes where id = 'Q2') is distinct from 'M2' or not exists (select 1 from invoices where id = 'M2')
     or (select count(*) from line_items where invoice_id = 'M2') <> 2 or not exists (select 1 from invoices where id = 'D4') then
    failures := failures + 1; raise warning 'recent trash purged';
  end if;
  if (select status from invoices where id = 'F1') <> 'pending' or (select coalesce(max(last_number), 0) from invoice_number_series where org_id = a) <> series then
    failures := failures + 1; raise warning 'issued invoices or numbering touched';
  end if;
  -- Without a signed-in user, every organisation
  update invoices set deleted_at = now() - interval '20 days' where id = 'M2';
  perform set_config('request.jwt.claim.role', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  n := purge_trashed_invoice_drafts();
  if n <> 1 or exists (select 1 from invoices where id = 'M2') then failures := failures + 1; raise warning 'global purge: %', n; end if;
  if (select count(*) from journal_entries) <> entries then failures := failures + 1; raise warning 'journal changed by purge'; end if;

  if failures > 0 then raise exception '% check(s) failed', failures; end if;
  raise notice 'invoice draft trash: all checks pass';
end $$;
