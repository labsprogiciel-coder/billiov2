-- Checks 20261215_move_entry_documents.sql: when « Corriger » replaces a draft entry, the Coffre's
-- documents linked to it follow it to the new draft (all of them, trashed ones included), for the
-- roles that post only, within one organisation, never from a posted entry.
-- Same stubs as document_trash_test.sql (auth, roles, Storage), as on Supabase.
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create or replace function auth.role() returns text language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.role', true), '') $$;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
create role anon; create role authenticated; create role service_role bypassrls;
grant usage on schema public, auth to authenticated, service_role;
grant execute on function auth.uid(), auth.role() to authenticated, service_role;
insert into auth.users values
  ('00000000-0000-0000-0000-0000000000a1', 'admin@example.invalid', '{"first_name": "Issa"}'),
  ('00000000-0000-0000-0000-0000000000c1', 'compta@example.invalid', '{"first_name": "Fatou"}'),
  ('00000000-0000-0000-0000-0000000000e1', 'awa@example.invalid', '{"first_name": "Awa"}'),
  ('00000000-0000-0000-0000-0000000000f1', 'obs@example.invalid', '{}'),
  ('00000000-0000-0000-0000-0000000000b9', 'other@example.invalid', '{}');
create table public.organizations (id uuid primary key, name text);
create table public.org_members (org_id uuid, user_id uuid, role text);
insert into public.organizations values ('00000000-0000-0000-0000-00000000000a', 'A'), ('00000000-0000-0000-0000-00000000000b', 'B');
insert into public.org_members values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', 'admin'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000c1', 'accountant'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000e1', 'member'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000f1', 'observer'),
  ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000b9', 'owner');
create function public.my_org_ids() returns setof uuid language sql stable security definer set search_path = public as
  $$ select org_id from org_members where user_id = auth.uid() $$;
create function public.my_writer_org_ids() returns setof uuid language sql stable security definer set search_path = public as
  $$ select org_id from org_members where user_id = auth.uid() and role in ('owner', 'admin', 'accountant', 'member') $$;
create function public.my_posting_org_ids() returns setof uuid language sql stable security definer set search_path = public as
  $$ select org_id from org_members where user_id = auth.uid() and role in ('owner', 'admin', 'accountant') $$;
create function public.my_admin_org_ids() returns setof uuid language sql stable security definer set search_path = public as
  $$ select org_id from org_members where user_id = auth.uid() and role in ('owner', 'admin') $$;
create table public.clients  (id uuid primary key default gen_random_uuid(), org_id uuid not null, code text not null, owner_id uuid, unique (org_id, code));
create table public.invoices (org_id uuid not null, id text not null, client_code text, owner_id uuid, primary key (org_id, id));
create table public.quotes   (org_id uuid not null, id text not null, client_code text, owner_id uuid, primary key (org_id, id));
create table public.payments (org_id uuid not null, id text not null, inv_id text, primary key (org_id, id));
create table public.supplier_bills  (id uuid primary key, org_id uuid not null);
create table public.journal_entries (id uuid primary key, org_id uuid not null, posted boolean not null default false);
create schema storage;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text,
  owner_id text default nullif(current_setting('request.jwt.claim.sub', true), ''), metadata jsonb);
create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
alter table storage.objects enable row level security;
grant usage on schema storage to authenticated;
grant select, insert, delete on storage.objects to authenticated;

\set a '''00000000-0000-0000-0000-00000000000a'''
\set b '''00000000-0000-0000-0000-00000000000b'''
insert into public.clients (org_id, code, owner_id) values (:a, 'C-AWA', '00000000-0000-0000-0000-0000000000e1');

\i ../migrations/20261209_document_vault.sql
\i ../migrations/20261210_document_link_visibility.sql
\i ../migrations/20261214_document_trash.sql
\i ../migrations/20261215_move_entry_documents.sql
-- Twice: safe to run again
\i ../migrations/20261215_move_entry_documents.sql

grant select, insert, update, delete on public.documents to authenticated, service_role;

create function pg_temp.as_user(u text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', u, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
end $$;
-- Runs a statement; returns 'ok', or the error's code and message
create function pg_temp.try_(q text) returns text language plpgsql as $$
begin
  execute q;
  return 'ok';
exception when others then
  return sqlstate || ' ' || sqlerrm;
end $$;

-- Entries (A: an old draft, its replacement, a posted one; B: a draft) and documents linked to them
insert into public.journal_entries values
  ('00000000-0000-0000-0000-00000000e001', :a, false),
  ('00000000-0000-0000-0000-00000000e002', :a, false),
  ('00000000-0000-0000-0000-00000000e003', :a, true),
  ('00000000-0000-0000-0000-00000000e0b1', :b, false);
\o /dev/null
select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.role', 'service_role', false);
\o
set role service_role;
insert into public.documents (id, org_id, file_path, file_name, mime_type, size_bytes, journal_entry_id, uploaded_by) values
  ('00000000-0000-0000-0000-0000000001d1', :a, :a || '/d1.pdf', 'd1.pdf', 'application/pdf', 10, '00000000-0000-0000-0000-00000000e001', '00000000-0000-0000-0000-0000000000a1'),
  -- uploaded by the admin, not linked to anything Awa sees: hidden from her, moves all the same
  ('00000000-0000-0000-0000-0000000001d2', :a, :a || '/d2.pdf', 'd2.pdf', 'application/pdf', 10, '00000000-0000-0000-0000-00000000e001', '00000000-0000-0000-0000-0000000000a1'),
  ('00000000-0000-0000-0000-0000000001d3', :a, :a || '/d3.pdf', 'd3.pdf', 'application/pdf', 10, '00000000-0000-0000-0000-00000000e003', '00000000-0000-0000-0000-0000000000a1');
-- d2 is in the trash
update public.documents set deleted_at = now() - interval '2 days' where id = '00000000-0000-0000-0000-0000000001d2';
reset role;

set role authenticated;
do $$
declare
  e1 constant uuid := '00000000-0000-0000-0000-00000000e001';
  e2 constant uuid := '00000000-0000-0000-0000-00000000e002';
  e3 constant uuid := '00000000-0000-0000-0000-00000000e003';
  eb constant uuid := '00000000-0000-0000-0000-00000000e0b1';
  failures int := 0;
  got text;
  n int;
begin
  -- A member and an observer don't replace drafts; another organisation's owner sees nothing
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000e1');
  got := pg_temp.try_(format('select public.move_entry_documents(%L, %L)', e1, e2));
  if got <> 'P0002 journal_entry_not_found' then failures := failures + 1; raise warning 'member: %', got; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
  got := pg_temp.try_(format('select public.move_entry_documents(%L, %L)', e1, e2));
  if got <> 'P0002 journal_entry_not_found' then failures := failures + 1; raise warning 'observer: %', got; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000b9');
  got := pg_temp.try_(format('select public.move_entry_documents(%L, %L)', e1, eb));
  if got <> 'P0002 journal_entry_not_found' then failures := failures + 1; raise warning 'other org: %', got; end if;
  -- Not across organisations, not to an unknown entry, not from a posted one
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000c1');
  got := pg_temp.try_(format('select public.move_entry_documents(%L, %L)', e1, eb));
  if got <> 'P0002 journal_entry_not_found' then failures := failures + 1; raise warning 'across orgs: %', got; end if;
  got := pg_temp.try_(format('select public.move_entry_documents(%L, %L)', e1, gen_random_uuid()));
  if got <> 'P0002 journal_entry_not_found' then failures := failures + 1; raise warning 'unknown target: %', got; end if;
  got := pg_temp.try_(format('select public.move_entry_documents(%L, %L)', e3, e2));
  if got <> '42501 journal_entry_posted' then failures := failures + 1; raise warning 'from a posted entry: %', got; end if;

  -- The accountant moves both documents of the old draft, the trashed one included
  n := public.move_entry_documents(e1, e2);
  if n <> 2 then failures := failures + 1; raise warning 'moved %', n; end if;
  if failures > 0 then raise exception '% check(s) failed', failures; end if;
end $$;
reset role;

do $$
begin
  if (select string_agg(right(id::text, 2) || '>' || right(journal_entry_id::text, 2), ',' order by id) from public.documents)
     <> 'd1>02,d2>02,d3>03' then
    raise exception 'links after the move: %',
      (select string_agg(right(id::text, 2) || '>' || right(journal_entry_id::text, 2), ',' order by id) from public.documents);
  end if;
  -- …and the trashed one is still in the trash
  if (select deleted_at from public.documents where id = '00000000-0000-0000-0000-0000000001d2') is null then
    raise exception 'the move took a document out of the trash';
  end if;
  if has_function_privilege('anon', 'public.move_entry_documents(uuid, uuid)', 'execute') then
    raise exception 'anon may move documents';
  end if;
end $$;
