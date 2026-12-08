-- Checks 20261214_document_trash.sql (the Coffre's « Corbeille »): who puts a document in the trash
-- and takes it back, that the trash is out of sight (lists, files, reading, links, plain updates),
-- that nobody sets deleted_at by hand, and the purge after 15 days with its queue of files.
-- Same stubs as document_vault_test.sql (auth, roles, Storage), as on Supabase.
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
create function public.my_admin_org_ids() returns setof uuid language sql stable security definer set search_path = public as
  $$ select org_id from org_members where user_id = auth.uid() and role in ('owner', 'admin') $$;
create table public.clients  (id uuid primary key default gen_random_uuid(), org_id uuid not null, code text not null, owner_id uuid, unique (org_id, code));
create table public.invoices (org_id uuid not null, id text not null, client_code text, owner_id uuid, primary key (org_id, id));
create table public.quotes   (org_id uuid not null, id text not null, client_code text, owner_id uuid, primary key (org_id, id));
create table public.payments (org_id uuid not null, id text not null, inv_id text, primary key (org_id, id));
create table public.supplier_bills  (id uuid primary key, org_id uuid not null);
create table public.journal_entries (id uuid primary key, org_id uuid not null);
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
-- Twice: safe to run again
\i ../migrations/20261214_document_trash.sql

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

-- ── Trash and restore ───────────────────────────────────────────────────────
set role authenticated;
do $$
declare
  a constant uuid := '00000000-0000-0000-0000-00000000000a';
  b constant uuid := '00000000-0000-0000-0000-00000000000b';
  m1 constant uuid := '00000000-0000-0000-0000-0000000001e1';  -- Awa's own upload
  a1 constant uuid := '00000000-0000-0000-0000-0000000001a1';  -- the admin's
  b1 constant uuid := '00000000-0000-0000-0000-0000000001b1';  -- organisation B
  failures int := 0;
  got text;
  t timestamptz;
  d public.documents;
begin
  -- Awa uploads a document; she cannot start it in the trash
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000e1');
  insert into storage.objects (bucket_id, name) values ('documents', a || '/m1.pdf');
  insert into documents (id, org_id, file_path, file_name, mime_type, size_bytes, deleted_at, deleted_by)
  values (m1, a, a || '/m1.pdf', 'm1.pdf', 'application/pdf', 10, now(), '00000000-0000-0000-0000-0000000000e1');
  if (select (deleted_at, deleted_by) from documents where id = m1) is distinct from (null::timestamptz, null::uuid) then
    failures := failures + 1; raise warning 'insert with deleted_at';
  end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  insert into storage.objects (bucket_id, name) values ('documents', a || '/a1.pdf');
  insert into documents (id, org_id, file_path, file_name, mime_type, size_bytes) values (a1, a, a || '/a1.pdf', 'a1.pdf', 'application/pdf', 10);
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000b9');
  insert into storage.objects (bucket_id, name) values ('documents', b || '/b1.pdf');
  insert into documents (id, org_id, file_path, file_name, mime_type, size_bytes) values (b1, b, b || '/b1.pdf', 'b1.pdf', 'application/pdf', 10);

  -- Nobody trashes by a plain update, not even an admin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000e1');
  update documents set deleted_at = now(), deleted_by = '00000000-0000-0000-0000-0000000000e1' where id = m1;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  update documents set deleted_at = now() where id = a1;
  if (select count(*) from documents where deleted_at is not null) <> 0 then
    failures := failures + 1; raise warning 'deleted_at set by a plain update';
  end if;

  -- A member, an accountant, an observer: not theirs to trash (they see the document)
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000e1');
  got := pg_temp.try_(format('select public.trash_document(%L)', m1));
  if got <> '42501 document_trash_admins_only' then failures := failures + 1; raise warning 'member trash: %', got; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000c1');
  got := pg_temp.try_(format('select public.trash_document(%L)', m1));
  if got <> '42501 document_trash_admins_only' then failures := failures + 1; raise warning 'accountant trash: %', got; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
  got := pg_temp.try_(format('select public.trash_document(%L)', m1));
  if got <> '42501 document_trash_admins_only' then failures := failures + 1; raise warning 'observer trash: %', got; end if;
  -- A member who does not see the document is told nothing: Awa and the admin's document
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000e1');
  got := pg_temp.try_(format('select public.trash_document(%L)', a1));
  if got <> 'P0002 document_not_found' then failures := failures + 1; raise warning 'member trash of an unseen document: %', got; end if;
  -- Another organisation's owner: not found, either way
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000b9');
  got := pg_temp.try_(format('select public.trash_document(%L)', m1));
  if got <> 'P0002 document_not_found' then failures := failures + 1; raise warning 'other org trash: %', got; end if;
  got := pg_temp.try_(format('select public.trash_document(%L)', gen_random_uuid()));
  if got <> 'P0002 document_not_found' then failures := failures + 1; raise warning 'unknown document: %', got; end if;
  if (select count(*) from documents where deleted_at is not null) <> 0 then
    failures := failures + 1; raise warning 'a refused trash went through';
  end if;

  -- The admin puts Awa's document in the trash
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  d := public.trash_document(m1);
  if d.deleted_at is null or d.deleted_at < now() - interval '1 minute'
     or d.deleted_by is distinct from '00000000-0000-0000-0000-0000000000a1'::uuid then
    failures := failures + 1; raise warning 'trash stamps: % %', d.deleted_at, d.deleted_by;
  end if;
  t := d.deleted_at;
  -- Twice: the first date stands
  d := public.trash_document(m1);
  if d.deleted_at is distinct from t then failures := failures + 1; raise warning 'second trash moved the date'; end if;

  -- Out of sight: lists, updates, links, files, reading
  if exists (select 1 from documents where id = m1) then failures := failures + 1; raise warning 'admin still lists a trashed document'; end if;
  update documents set title = 'x', client_code = 'C-AWA' where id = m1;
  if public.can_request_document_reading(m1) then failures := failures + 1; raise warning 'reading of a trashed document'; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000e1');
  if exists (select 1 from documents where id = m1) then failures := failures + 1; raise warning 'member still lists her trashed document'; end if;
  if public.can_read_document_object(a || '/m1.pdf') then failures := failures + 1; raise warning 'file of a trashed document readable'; end if;
  if exists (select 1 from storage.objects where name = a || '/m1.pdf') then failures := failures + 1; raise warning 'member reads the file of a trashed document'; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000c1');
  if (select count(*) from documents where org_id = a) <> 1 then failures := failures + 1; raise warning 'accountant counts the trash'; end if;

  -- The trash is listed for owners and admins only
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  got := (select string_agg(right(id::text, 3), ',') from public.list_trashed_documents(a));
  if got is distinct from '1e1' then failures := failures + 1; raise warning 'admin trash list: %', got; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000e1');
  if exists (select 1 from public.list_trashed_documents(a)) then failures := failures + 1; raise warning 'member lists the trash'; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000c1');
  if exists (select 1 from public.list_trashed_documents(a)) then failures := failures + 1; raise warning 'accountant lists the trash'; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000b9');
  if exists (select 1 from public.list_trashed_documents(a)) then failures := failures + 1; raise warning 'other org lists the trash'; end if;

  -- Restore: owners and admins of the organisation only
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000e1');
  got := pg_temp.try_(format('select public.restore_document(%L)', m1));
  if got <> 'P0002 document_not_found' then failures := failures + 1; raise warning 'member restore: %', got; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000b9');
  got := pg_temp.try_(format('select public.restore_document(%L)', m1));
  if got <> 'P0002 document_not_found' then failures := failures + 1; raise warning 'other org restore: %', got; end if;
  -- The accountant and the observer see the organisation, not its trash
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000c1');
  got := pg_temp.try_(format('select public.restore_document(%L)', m1));
  if got <> 'P0002 document_not_found' then failures := failures + 1; raise warning 'accountant restore: %', got; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
  got := pg_temp.try_(format('select public.restore_document(%L)', m1));
  if got <> 'P0002 document_not_found' then failures := failures + 1; raise warning 'observer restore: %', got; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  d := public.restore_document(m1);
  if d.deleted_at is not null or d.deleted_by is not null then failures := failures + 1; raise warning 'restore'; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000e1');
  if not exists (select 1 from documents where id = m1) then failures := failures + 1; raise warning 'member does not see her restored document'; end if;
  -- …and it can be linked again (it could not while in the trash)
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  if (select client_code from documents where id = m1) is not null then failures := failures + 1; raise warning 'trashed document was linked'; end if;
  update documents set client_code = 'C-AWA' where id = m1;
  if (select client_code from documents where id = m1) is distinct from 'C-AWA' then failures := failures + 1; raise warning 'restored document not linkable'; end if;

  -- No direct delete any more, not even by an admin
  delete from documents where id = a1;
  if not exists (select 1 from documents where id = a1) then failures := failures + 1; raise warning 'admin deleted a document directly'; end if;

  if failures > 0 then raise exception '% check(s) failed', failures; end if;
end $$;
reset role;

-- Ten days and sixteen days in the trash (the dates are moved as the database owner)
\o /dev/null
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', false),
       set_config('request.jwt.claim.role', 'authenticated', false);
select public.trash_document('00000000-0000-0000-0000-0000000001e1');
select public.trash_document('00000000-0000-0000-0000-0000000001a1');
reset role;
update public.documents set deleted_at = now() - interval '16 days' where id = '00000000-0000-0000-0000-0000000001e1';
update public.documents set deleted_at = now() - interval '10 days' where id = '00000000-0000-0000-0000-0000000001a1';
select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.role', '', false);
-- Organisation B's document too, 20 days ago
update public.documents set deleted_at = now() - interval '20 days' where id = '00000000-0000-0000-0000-0000000001b1';
\o

-- ── Purge ───────────────────────────────────────────────────────────────────
set role authenticated;
do $$
declare
  a constant uuid := '00000000-0000-0000-0000-00000000000a';
  b constant uuid := '00000000-0000-0000-0000-00000000000b';
  failures int := 0;
  got text;
begin
  -- Not a member's, an accountant's nor another organisation's; never every organisation for a user
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000e1');
  got := pg_temp.try_(format('select public.purge_trashed_documents(%L)', a));
  if got <> '42501 document_purge_not_allowed' then failures := failures + 1; raise warning 'member purge: %', got; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000c1');
  got := pg_temp.try_(format('select public.purge_trashed_documents(%L)', a));
  if got <> '42501 document_purge_not_allowed' then failures := failures + 1; raise warning 'accountant purge: %', got; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000b9');
  got := pg_temp.try_(format('select public.purge_trashed_documents(%L)', a));
  if got <> '42501 document_purge_not_allowed' then failures := failures + 1; raise warning 'other org purge: %', got; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  got := pg_temp.try_('select public.purge_trashed_documents()');
  if got <> '42501 document_purge_not_allowed' then failures := failures + 1; raise warning 'user purge of every organisation: %', got; end if;

  -- Past its 15 days a document can't be restored, even before any purge ran
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  got := pg_temp.try_(format('select public.restore_document(%L)', '00000000-0000-0000-0000-0000000001e1'));
  if got <> 'P0002 document_not_found' then failures := failures + 1; raise warning 'restore after 15 days: %', got; end if;

  -- The admin's list purges what has spent 15 days in the trash, and only of her organisation
  got := (select string_agg(right(id::text, 3), ',') from public.list_trashed_documents(a));
  if got is distinct from '1a1' then failures := failures + 1; raise warning 'trash after purge: %', got; end if;
  -- the row is gone; the file waits in the queue (Storage removes files, not SQL)
  got := (select string_agg(p, ',') from public.purge_trashed_documents(a) p);
  if got is distinct from a || '/m1.pdf' then failures := failures + 1; raise warning 'files to remove: %', got; end if;
  if (select count(*) from storage.objects where name = a || '/m1.pdf') <> 1 then
    failures := failures + 1; raise warning 'the purge touched storage.objects';
  end if;
  -- Confirming while the file is still there forgets nothing
  if public.confirm_document_file_removals(array[a || '/m1.pdf']) <> 0 then
    failures := failures + 1; raise warning 'confirmed a file still in Storage';
  end if;
  -- The uploader still owns the file, but can't bring the purged document back on its path
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000e1');
  got := pg_temp.try_(format(
    'insert into documents (org_id, file_path, file_name, mime_type, size_bytes) values (%L, %L, ''m1.pdf'', ''application/pdf'', 10)',
    a, a || '/m1.pdf'));
  if got <> '42501 document_file_purged' then failures := failures + 1; raise warning 'purged path taken again: %', got; end if;
  -- The app removes the file (Storage API, admins' delete policy), then confirms
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  delete from storage.objects where bucket_id = 'documents' and name = a || '/m1.pdf';
  -- Only an owner or admin of the organisation clears its queue: not a member, an accountant, another organisation
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000e1');
  if public.confirm_document_file_removals(array[a || '/m1.pdf']) <> 0 then failures := failures + 1; raise warning 'member confirmed'; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000c1');
  if public.confirm_document_file_removals(array[a || '/m1.pdf']) <> 0 then failures := failures + 1; raise warning 'accountant confirmed'; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000b9');
  if public.confirm_document_file_removals(array[a || '/m1.pdf']) <> 0 then failures := failures + 1; raise warning 'other org confirmed'; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  got := (select string_agg(p, ',') from public.purge_trashed_documents(a) p);
  if got is distinct from a || '/m1.pdf' then failures := failures + 1; raise warning 'queue lost a path: %', got; end if;
  -- …not another organisation's queued file, nor one it never had
  if public.confirm_document_file_removals(array[a || '/m1.pdf', b || '/b1.pdf', 'x']) <> 1 then
    failures := failures + 1; raise warning 'confirm';
  end if;
  if exists (select 1 from public.purge_trashed_documents(a)) then failures := failures + 1; raise warning 'queue not emptied'; end if;
  -- Organisation B is untouched by A's purge
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000b9');
  got := (select string_agg(right(id::text, 3), ',') from public.list_trashed_documents(b));
  if got is not null then failures := failures + 1; raise warning 'B trash after its own purge: %', got; end if;
  got := (select string_agg(p, ',') from public.purge_trashed_documents(b) p);
  if got is distinct from b || '/b1.pdf' then failures := failures + 1; raise warning 'B files: %', got; end if;

  if failures > 0 then raise exception '% check(s) failed', failures; end if;
end $$;
reset role;

-- The queue is out of reach of signed-in users
set role authenticated;
do $$
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  if pg_temp.try_('select * from public.document_file_removals') not like '42501%' then
    raise exception 'queue readable';
  end if;
end $$;
reset role;

-- A scheduled job (no signed-in user) purges every organisation
\o /dev/null
select set_config('request.jwt.claim.sub', '', false), set_config('request.jwt.claim.role', 'service_role', false);
\o
set role service_role;
do $$
begin
  update public.documents set deleted_at = now() - interval '15 days 1 minute' where id = '00000000-0000-0000-0000-0000000001a1';
  if (select count(*) from public.purge_trashed_documents()) <> 2 then
    raise exception 'scheduled purge: %', (select string_agg(p, ',') from public.purge_trashed_documents() p);
  end if;
  if exists (select 1 from public.documents where deleted_at is not null) then
    raise exception 'scheduled purge left documents';
  end if;
end $$;
reset role;

-- Triggers: the guard fires with the stamps and the link check
do $$
begin
  if (select string_agg(tgname, ',' order by tgname) from pg_trigger
       where tgrelid = 'public.documents'::regclass and not tgisinternal)
     <> 'document_stamps,document_trash_guard,document_zz_links_same_org' then
    raise exception 'document triggers';
  end if;
end $$;

-- Nobody signed out runs the trash's functions (the revokes hold)
do $$
declare
  f text;
begin
  foreach f in array array[
    'public.trash_document(uuid)', 'public.restore_document(uuid)', 'public.purge_trashed_documents(uuid)',
    'public.confirm_document_file_removals(text[])', 'public.list_trashed_documents(uuid)',
    'public.document_file_queued(text)'
  ] loop
    if has_function_privilege('anon', f, 'execute') then raise exception 'anon may execute %', f; end if;
    if not has_function_privilege('authenticated', f, 'execute') then raise exception 'authenticated may not execute %', f; end if;
  end loop;
end $$;
