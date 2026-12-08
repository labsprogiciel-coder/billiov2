-- Coffre (20261209_document_vault.sql): the « Corbeille ». Deleting a document no longer removes it
-- at once: it goes to the trash for 15 days, from where it can be restored, then it is erased for
-- good, the row and its file (decided with the user, board « Coffre », lot 4).
--
-- documents.deleted_at / deleted_by: set when the document is put in the trash (null otherwise).
-- A document in the trash:
--   * is hidden everywhere a document is read: the « members read » policy, the Worker's reading
--     (it reads the row as the user, and can_request_document_reading refuses it), the files'
--     read policy (can_read_document_object), the counts and lists of the app (they read through RLS);
--   * cannot be changed nor linked (the « writers update » policy only reaches live documents);
--   * is listed, for the organisation's owners and admins only, by list_trashed_documents(org).
-- Who may put a document in the trash and take it back: the owners and admins of its organisation
-- (my_admin_org_ids, as « documents: admins delete » before), through trash_document(id) and
-- restore_document(id). Nobody sets deleted_at by a plain UPDATE: a signed-in caller's change of
-- deleted_at / deleted_by is put back by the trigger document_trash_guard.
-- Direct DELETE by signed-in users is gone: a document is only erased by purge_trashed_documents,
-- once it has spent 15 days in the trash.
--
-- Purge and files. Supabase refuses SQL deletes on storage.objects (storage.protect_delete: only
-- the Storage API removes a file, which also erases the stored bytes; deleting the row alone would
-- leave them behind for good). So purge_trashed_documents deletes the rows and queues their file
-- paths in document_file_removals; the app (an admin opening the Coffre) removes those files with
-- the Storage API (policy « documents: admins delete » on storage.objects), then calls
-- confirm_document_file_removals, which forgets the paths whose file is really gone. While a path
-- waits there, no new document row may use it (the uploader still owns the file: a new row would
-- bring the purged document back, then lose its file). Past its 15 days a document can no longer be
-- restored, even if no purge has run yet.
-- The project does not use pg_cron (no migration schedules anything), so nothing runs on a timer:
-- list_trashed_documents purges the caller's organisation first, each time an admin opens the
-- Coffre. If pg_cron is enabled one day, schedule `select public.purge_trashed_documents();`
-- (no organisation: every organisation, allowed only without a signed-in user) once a day; the
-- files then wait in document_file_removals until an admin opens the Coffre.
--
-- Uses my_org_ids / my_admin_org_ids (20261103) and sees_document (20261209). Safe to run more
-- than once.

-- ── Columns ─────────────────────────────────────────────────────────────────
alter table public.documents add column if not exists deleted_at timestamptz;
alter table public.documents add column if not exists deleted_by uuid;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'documents_deleted_by_fk'
                                               and conrelid = 'public.documents'::regclass) then
    alter table public.documents add constraint documents_deleted_by_fk
      foreign key (deleted_by) references auth.users(id) on delete set null;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'documents_deleted_by_with_at'
                                               and conrelid = 'public.documents'::regclass) then
    alter table public.documents add constraint documents_deleted_by_with_at
      check (deleted_at is not null or deleted_by is null);
  end if;
end $$;

-- The trash of an organisation, newest first; and the purge's search for expired documents
create index if not exists documents_org_trash on public.documents (org_id, deleted_at desc)
  where deleted_at is not null;

-- How long a document stays in the trash
create or replace function public.document_trash_days()
returns integer language sql immutable as $$ select 15 $$;
grant execute on function public.document_trash_days() to authenticated;

-- ── The queue of files to remove ────────────────────────────────────────────
-- Files of purged documents still to remove from Storage (see the top of this file). Read and
-- written only through the functions below.
create table if not exists public.document_file_removals (
  file_path text primary key,
  org_id    uuid not null references public.organizations(id) on delete cascade,
  queued_at timestamptz not null default now()
);
alter table public.document_file_removals enable row level security;
revoke all on public.document_file_removals from public, anon, authenticated;

-- A purged document's path, while its file waits to be removed, cannot be taken again: the
-- uploader still owns the Storage object, and a new row on it would bring the purged document back
-- (then lose its file when the queue is emptied). Security definer: the queue is out of reach of
-- signed-in users.
create or replace function public.document_file_queued(p_path text)
returns boolean
language sql stable security definer
set search_path = public
set row_security = off
as $$
  select exists (select 1 from public.document_file_removals r where r.file_path = p_path);
$$;
revoke all on function public.document_file_queued(text) from public, anon;
grant execute on function public.document_file_queued(text) to authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.document_file_queued(text) to service_role;
  end if;
end $$;

-- ── Nobody trashes or restores by a plain UPDATE ────────────────────────────
-- Not SECURITY DEFINER on purpose: current_user is then the caller's role. A signed-in user (the
-- app, role authenticated) cannot set or clear deleted_at / deleted_by; the functions below run as
-- their owner and may. The service role keeps its hands free, as for the other rules of the table.
create or replace function public.guard_document_trash()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- Anyone, the service role included: a path queued for removal is not a document's any more
  if tg_op = 'INSERT' and public.document_file_queued(new.file_path) then
    raise exception 'document_file_purged'
      using errcode = '42501', detail = 'This file belonged to a purged document and is being removed.';
  end if;
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      new.deleted_at := null;
      new.deleted_by := null;
    else
      new.deleted_at := old.deleted_at;
      new.deleted_by := old.deleted_by;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists document_trash_guard on public.documents;
create trigger document_trash_guard
  before insert or update on public.documents
  for each row execute function public.guard_document_trash();

-- ── Row level security: the trash is out of sight ───────────────────────────
drop policy if exists "documents: members read"   on public.documents;
drop policy if exists "documents: writers update" on public.documents;
drop policy if exists "documents: admins delete"  on public.documents;
create policy "documents: members read" on public.documents for select
  using (deleted_at is null
         and org_id in (select public.my_org_ids())
         and public.sees_document(org_id, uploaded_by, invoice_id, quote_id, payment_id, client_code));
-- A document in the trash can be neither corrected nor linked
create policy "documents: writers update" on public.documents for update
  using (deleted_at is null
         and org_id in (select public.my_writer_org_ids())
         and public.sees_document(org_id, uploaded_by, invoice_id, quote_id, payment_id, client_code))
  with check (deleted_at is null and org_id in (select public.my_writer_org_ids()));
-- (no delete policy: only purge_trashed_documents erases a document)

-- A document's file follows the document: not readable through it while in the trash (admins still
-- reach their organisation's folder, which is how they remove the files of purged documents)
create or replace function public.can_read_document_object(p_name text)
returns boolean
language sql stable security definer
set search_path = public
set row_security = off
as $$
  select exists (
    select 1 from public.documents d
     where d.file_path = p_name
       and d.deleted_at is null
       and d.org_id in (select public.my_org_ids())
       and public.sees_document(d.org_id, d.uploaded_by, d.invoice_id, d.quote_id, d.payment_id, d.client_code));
$$;
revoke all on function public.can_read_document_object(text) from public, anon;
grant execute on function public.can_read_document_object(text) to authenticated;

-- A document in the trash is not read again
create or replace function public.can_request_document_reading(p_id uuid)
returns boolean
language sql stable security definer
set search_path = public
set row_security = off
as $$
  select exists (
    select 1 from public.documents d
     where d.id = p_id
       and d.deleted_at is null
       and d.org_id in (select public.my_writer_org_ids())
       and public.sees_document(d.org_id, d.uploaded_by, d.invoice_id, d.quote_id, d.payment_id, d.client_code));
$$;
revoke all on function public.can_request_document_reading(uuid) from public, anon;
grant execute on function public.can_request_document_reading(uuid) to authenticated;

-- ── Put in the trash, take back ─────────────────────────────────────────────
-- The caller must see the document (my_org_ids + sees_document, else 'document_not_found', so the
-- answer never tells whether a hidden document exists) and be an owner or admin of its
-- organisation (else 'document_trash_admins_only'). Both return the row as it now is.
create or replace function public.trash_document(p_id uuid)
returns public.documents
language plpgsql
security definer
set search_path = public
set row_security = off
as $$
declare
  d public.documents;
begin
  select * into d from public.documents where id = p_id for update;
  if not found
     or d.org_id not in (select public.my_org_ids())
     or public.sees_document(d.org_id, d.uploaded_by, d.invoice_id, d.quote_id, d.payment_id, d.client_code) is not true
     or (d.deleted_at is not null and d.org_id not in (select public.my_admin_org_ids())) then
    raise exception 'document_not_found' using errcode = 'P0002';
  end if;
  if d.org_id not in (select public.my_admin_org_ids()) then
    raise exception 'document_trash_admins_only'
      using errcode = '42501', detail = 'Only owners and admins put documents in the trash.';
  end if;
  if d.deleted_at is not null then
    return d;  -- already there: the date of the first deletion stands
  end if;
  update public.documents set deleted_at = now(), deleted_by = auth.uid()
   where id = p_id
  returning * into d;
  return d;
end;
$$;
revoke all on function public.trash_document(uuid) from public, anon;
grant execute on function public.trash_document(uuid) to authenticated;

create or replace function public.restore_document(p_id uuid)
returns public.documents
language plpgsql
security definer
set search_path = public
set row_security = off
as $$
declare
  d public.documents;
begin
  select * into d from public.documents where id = p_id for update;
  -- Only owners and admins see the trash: anyone else is told nothing about it. Past its 15 days
  -- (the date the Coffre shows as final), a document is gone even if no purge ran yet.
  if not found or d.org_id not in (select public.my_admin_org_ids())
     or d.deleted_at <= now() - make_interval(days => public.document_trash_days()) then
    raise exception 'document_not_found' using errcode = 'P0002';
  end if;
  if d.deleted_at is null then
    return d;
  end if;
  update public.documents set deleted_at = null, deleted_by = null
   where id = p_id
  returning * into d;
  return d;
end;
$$;
revoke all on function public.restore_document(uuid) from public, anon;
grant execute on function public.restore_document(uuid) to authenticated;

-- ── Purge: the rows after 15 days, then their files ─────────────────────────
-- Erases the documents in the trash for 15 days or more, of p_org (an owner or admin of it), or of
-- every organisation (p_org null: only without a signed-in user, e.g. a scheduled job). Returns the
-- files to remove from Storage for that organisation (or all of them): those of this purge and
-- those an earlier purge left; never a path a document row still uses (belt and braces: the guard
-- above refuses a new row on a queued path).
create or replace function public.purge_trashed_documents(p_org uuid default null)
returns setof text
language plpgsql
security definer
set search_path = public
set row_security = off
as $$
begin
  if p_org is null then
    if auth.uid() is not null then
      raise exception 'document_purge_not_allowed'
        using errcode = '42501', detail = 'Name the organisation to purge.';
    end if;
  elsif auth.uid() is not null and p_org not in (select public.my_admin_org_ids()) then
    raise exception 'document_purge_not_allowed'
      using errcode = '42501', detail = 'Only owners and admins purge their organisation''s trash.';
  end if;

  with gone as (
    delete from public.documents
     where deleted_at is not null
       and deleted_at <= now() - make_interval(days => public.document_trash_days())
       and (p_org is null or org_id = p_org)
    returning org_id, file_path
  )
  insert into public.document_file_removals (file_path, org_id)
  select file_path, org_id from gone
  on conflict (file_path) do nothing;

  return query
    select r.file_path from public.document_file_removals r
     where (p_org is null or r.org_id = p_org)
       and not exists (select 1 from public.documents d where d.file_path = r.file_path)
     order by r.queued_at, r.file_path;
end;
$$;
revoke all on function public.purge_trashed_documents(uuid) from public, anon;
grant execute on function public.purge_trashed_documents(uuid) to authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.purge_trashed_documents(uuid) to service_role;
  end if;
end $$;

-- Forgets the queued files that are really gone from Storage (the app calls it after removing
-- them). A path whose file is still there, or of another organisation, stays queued. Returns how
-- many were forgotten.
create or replace function public.confirm_document_file_removals(p_paths text[])
returns integer
language plpgsql
security definer
set search_path = public
set row_security = off
as $$
declare
  n integer;
begin
  delete from public.document_file_removals r
   where r.file_path = any (coalesce(p_paths, '{}'))
     and (auth.uid() is null or r.org_id in (select public.my_admin_org_ids()))
     and not exists (select 1 from public.documents d where d.file_path = r.file_path)
     and not exists (select 1 from storage.objects o
                      where o.bucket_id = 'documents' and o.name = r.file_path);
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke all on function public.confirm_document_file_removals(text[]) from public, anon;
grant execute on function public.confirm_document_file_removals(text[]) to authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.confirm_document_file_removals(text[]) to service_role;
  end if;
end $$;

-- The trash of an organisation, newest first, for its owners and admins (empty for anyone else).
-- Purges what has spent 15 days there first, so it never lists a document past its date.
create or replace function public.list_trashed_documents(p_org uuid)
returns setof public.documents
language plpgsql
security definer
set search_path = public
set row_security = off
as $$
begin
  if p_org is null or p_org not in (select public.my_admin_org_ids()) then
    return;
  end if;
  perform public.purge_trashed_documents(p_org);
  return query
    select * from public.documents d
     where d.org_id = p_org and d.deleted_at is not null
     order by d.deleted_at desc, d.id;
end;
$$;
revoke all on function public.list_trashed_documents(uuid) from public, anon;
grant execute on function public.list_trashed_documents(uuid) to authenticated;
