-- PRO-193: the « Coffre », the organisation's document vault (receipts, supplier invoices,
-- bank statements, contracts, certificates…), with automatic reading of each document.
--
-- documents: one row per file. The file lives in the private Storage bucket « documents »,
-- under <org_id>/…. The values read on the document (kind, date, number, supplier, amounts)
-- are columns; « fields » says, per value, where it comes from:
--   {"source": "ocr"|"user", "confidence", "p_null", "by", "by_name", "at"}.
-- The automatic reading is written by the Worker with the service role only
-- (apply_document_reading), so a browser can never forge a confidence. A value the user
-- corrects becomes « source: user », stamped by the database, and is never overwritten by
-- a later reading. A document may be linked to a client, an invoice, a quote, a payment,
-- a supplier bill or a journal entry; with no link it is « non rattaché ».
--
-- Who can do what (enforced here, mirrored in the app):
--   * owners, admins, accountants and observers read every document of the organisation;
--   * a member reads the documents they uploaded, and those linked to their own invoice,
--     quote, client (sees_client) or to a payment of their own invoice (20261120 rule);
--   * owners, admins, accountants and members add documents, correct the values read and
--     change the links of the documents they see;
--   * owners and admins delete them;
--   * observers only read.
-- The database stamps who uploaded and who corrected, never the app. The file itself
-- (path, name, type, size) never changes once the row exists.
-- Uses the helpers of 20261115 / 20261116 / 20261120 (defined below only when missing, so
-- this file also runs on an older database). Safe to run more than once.

-- ── Helpers this file needs (created only when the database lacks them) ─────
do $$
begin
  if to_regprocedure('public.member_display_name(uuid)') is null then
    execute $f$
      create function public.member_display_name(p_user uuid)
      returns text language sql stable security definer set search_path = public as $b$
        select coalesce(
                 nullif(trim(concat_ws(' ', u.raw_user_meta_data ->> 'first_name', u.raw_user_meta_data ->> 'last_name')), ''),
                 nullif(trim(u.raw_user_meta_data ->> 'full_name'), ''),
                 split_part(u.email, '@', 1))
          from auth.users u where u.id = p_user;
      $b$;
      revoke all on function public.member_display_name(uuid) from public, anon, authenticated;
    $f$;
  end if;
  if to_regprocedure('public.sees_all_records(uuid)') is null then
    execute $f$
      create function public.sees_all_records(p_org uuid)
      returns boolean language sql stable security definer set search_path = public set row_security = off as $b$
        select exists (select 1 from public.org_members
                        where org_id = p_org and user_id = auth.uid() and role in ('owner', 'admin', 'accountant', 'observer'));
      $b$;
      revoke all on function public.sees_all_records(uuid) from public, anon;
      grant execute on function public.sees_all_records(uuid) to authenticated;
    $f$;
  end if;
  if to_regprocedure('public.owns_invoice(uuid, text)') is null then
    execute $f$
      create function public.owns_invoice(p_org uuid, p_invoice text)
      returns boolean language sql stable security definer set search_path = public set row_security = off as $b$
        select exists (select 1 from public.invoices where org_id = p_org and id = p_invoice and owner_id = auth.uid());
      $b$;
      revoke all on function public.owns_invoice(uuid, text) from public, anon;
      grant execute on function public.owns_invoice(uuid, text) to authenticated;
    $f$;
  end if;
  if to_regprocedure('public.owns_quote(uuid, text)') is null then
    execute $f$
      create function public.owns_quote(p_org uuid, p_quote text)
      returns boolean language sql stable security definer set search_path = public set row_security = off as $b$
        select exists (select 1 from public.quotes where org_id = p_org and id = p_quote and owner_id = auth.uid());
      $b$;
      revoke all on function public.owns_quote(uuid, text) from public, anon;
      grant execute on function public.owns_quote(uuid, text) to authenticated;
    $f$;
  end if;
  if to_regprocedure('public.sees_client(uuid, text, uuid)') is null then
    execute $f$
      create function public.sees_client(p_org uuid, p_code text, p_owner uuid)
      returns boolean language sql stable security definer set search_path = public set row_security = off as $b$
        select p_owner = auth.uid()
            or exists (select 1 from public.invoices where org_id = p_org and client_code = p_code and owner_id = auth.uid())
            or exists (select 1 from public.quotes   where org_id = p_org and client_code = p_code and owner_id = auth.uid());
      $b$;
      revoke all on function public.sees_client(uuid, text, uuid) from public, anon;
      grant execute on function public.sees_client(uuid, text, uuid) to authenticated;
    $f$;
  end if;
end $$;

-- ── The table ───────────────────────────────────────────────────────────────
create table if not exists public.documents (
  id               uuid primary key default gen_random_uuid(),
  org_id           uuid not null references public.organizations(id) on delete cascade,
  kind             text not null default 'autre'
                   check (kind in ('recu', 'facture_fournisseur', 'releve', 'contrat', 'attestation', 'autre')),
  title            text not null default '',
  file_path        text not null,
  file_name        text not null,
  mime_type        text not null,
  size_bytes       bigint not null check (size_bytes > 0 and size_bytes <= 10485760),
  -- Values read on the document (or corrected by a user)
  doc_date         date,
  doc_number       text,
  supplier_name    text,
  supplier_ifu     text,
  amount_ht        numeric,
  amount_tva       numeric,
  amount_ttc       numeric,
  fields           jsonb not null default '{}'::jsonb check (jsonb_typeof(fields) = 'object'),
  read_status      text not null default 'pending'
                   check (read_status in ('pending', 'reading', 'read', 'to_check', 'unreadable', 'failed')),
  read_at          timestamptz,
  read_error       text,
  -- Links (all optional)
  client_code      text,
  invoice_id       text,
  quote_id         text,
  payment_id       text,
  supplier_bill_id uuid,
  journal_entry_id uuid,
  uploaded_by      uuid references auth.users(id) on delete set null,
  uploaded_by_name text,
  uploaded_at      timestamptz not null default now(),
  -- The file always sits in the organisation's own folder
  constraint documents_file_path_own check (split_part(file_path, '/', 1) = org_id::text)
);

-- One row per file: a second row on the same file would share its access and its deletion
create unique index if not exists documents_file_path_key on public.documents (file_path);
create index if not exists documents_org_uploaded on public.documents (org_id, uploaded_at desc);
create index if not exists documents_org_kind     on public.documents (org_id, kind);
create index if not exists documents_org_unlinked on public.documents (org_id)
  where client_code is null and invoice_id is null and quote_id is null and payment_id is null
    and supplier_bill_id is null and journal_entry_id is null;

-- ── Links: foreign keys where the target allows them ────────────────────────
-- invoices, quotes and payments are keyed by (org_id, id) since 20261027; clients are
-- referenced by (org_id, code) when that pair is unique. Deleting the target only clears the
-- link column (never org_id).
do $$
declare
  l record;
  v_has_key boolean;
begin
  for l in select * from (values
      ('invoices', 'invoice_id',  'id',   'documents_invoice_fk'),
      ('quotes',   'quote_id',    'id',   'documents_quote_fk'),
      ('payments', 'payment_id',  'id',   'documents_payment_fk'),
      ('clients',  'client_code', 'code', 'documents_client_fk')) as t(tbl, col, ref, fk)
  loop
    continue when to_regclass('public.' || l.tbl) is null;
    continue when exists (select 1 from pg_constraint
                           where conname = l.fk and conrelid = 'public.documents'::regclass);
    select exists (
      select 1 from pg_constraint c
       where c.conrelid = ('public.' || l.tbl)::regclass and c.contype in ('p', 'u')
         and (select array_agg(a.attname::text order by a.attname::text)
                from unnest(c.conkey) k join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k)
             = (select array_agg(x order by x) from unnest(array['org_id', l.ref]) x))
      into v_has_key;
    continue when not v_has_key;
    execute format(
      'alter table public.documents add constraint %I foreign key (org_id, %I) '
      || 'references public.%I (org_id, %I) on delete set null (%I)',
      l.fk, l.col, l.tbl, l.ref, l.col);
  end loop;

  -- supplier_bills and journal_entries (accounting schema, may be missing): plain keys,
  -- the organisation is checked by the trigger below
  if to_regclass('public.supplier_bills') is not null
     and not exists (select 1 from pg_constraint where conname = 'documents_supplier_bill_fk'
                                                   and conrelid = 'public.documents'::regclass) then
    alter table public.documents add constraint documents_supplier_bill_fk
      foreign key (supplier_bill_id) references public.supplier_bills (id) on delete set null;
  end if;
  if to_regclass('public.journal_entries') is not null
     and not exists (select 1 from pg_constraint where conname = 'documents_journal_entry_fk'
                                                   and conrelid = 'public.documents'::regclass) then
    alter table public.documents add constraint documents_journal_entry_fk
      foreign key (journal_entry_id) references public.journal_entries (id) on delete set null;
  end if;
end $$;

-- A supplier bill or a journal entry must belong to the document's organisation. The trigger
-- is named to fire after document_stamps (BEFORE triggers fire in name order), so it checks the
-- organisation the row will really keep, not the one the caller sent.
create or replace function public.check_document_links()
returns trigger
language plpgsql
security definer
set search_path = public
set row_security = off
as $$
declare
  v_org uuid;
begin
  if new.supplier_bill_id is not null
     and (tg_op = 'INSERT' or new.supplier_bill_id is distinct from old.supplier_bill_id
          or new.org_id is distinct from old.org_id)
     and to_regclass('public.supplier_bills') is not null then
    execute 'select org_id from public.supplier_bills where id = $1' into v_org using new.supplier_bill_id;
    if v_org is distinct from new.org_id then
      raise exception 'document_link_other_org'
        using errcode = '42501', detail = 'The supplier bill belongs to another organisation.';
    end if;
  end if;
  if new.journal_entry_id is not null
     and (tg_op = 'INSERT' or new.journal_entry_id is distinct from old.journal_entry_id
          or new.org_id is distinct from old.org_id)
     and to_regclass('public.journal_entries') is not null then
    execute 'select org_id from public.journal_entries where id = $1' into v_org using new.journal_entry_id;
    if v_org is distinct from new.org_id then
      raise exception 'document_link_other_org'
        using errcode = '42501', detail = 'The journal entry belongs to another organisation.';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists document_links_same_org on public.documents;
drop trigger if exists document_zz_links_same_org on public.documents;
create trigger document_zz_links_same_org
  before insert or update of supplier_bill_id, journal_entry_id, org_id on public.documents
  for each row execute function public.check_document_links();

-- ── Stamps and the reading rules ────────────────────────────────────────────
-- Signed-in users (the app): on insert, the file must be one the user uploaded to the bucket
-- (its type and size are taken from the stored object), and the database stamps the uploader
-- and starts the document unread, whatever the app sent. On update, the file and the stamps never change;
-- each value the user changes becomes « source: user » in fields, stamped with who and when;
-- the reading state is the database's, except « to_check » -> « read » (the user checked it).
-- The service role (the Worker, no user) bypasses these rules.
create or replace function public.stamp_document()
returns trigger
language plpgsql
security definer
set search_path = public
set row_security = off
as $$
declare
  v_uid    uuid := auth.uid();
  v_name   text;
  v_fields jsonb;
  v_stamp  jsonb;
  v_mime   text;
  v_size   bigint;
begin
  if coalesce(auth.role(), '') not in ('authenticated', 'anon') and v_uid is null then
    return new;
  end if;
  v_name := case when v_uid is null then null else public.member_display_name(v_uid) end;

  if tg_op = 'INSERT' then
    -- The file must be the caller's own upload: a known path never opens someone else's file
    if v_uid is not null then
      select o.metadata ->> 'mimetype', (o.metadata ->> 'size')::bigint
        into v_mime, v_size
        from storage.objects o
       where o.bucket_id = 'documents' and o.name = new.file_path and o.owner_id = v_uid::text;
      if not found then
        raise exception 'document_file_not_yours'
          using errcode = '42501', detail = 'The file was not uploaded by this user.';
      end if;
      new.mime_type  := coalesce(v_mime, new.mime_type);
      new.size_bytes := coalesce(v_size, new.size_bytes);
    end if;
    new.uploaded_by      := v_uid;
    new.uploaded_by_name := v_name;
    new.uploaded_at      := now();
    new.read_status      := 'pending';
    new.fields           := '{}'::jsonb;
    new.read_at          := null;
    new.read_error       := null;
    new.doc_date := null; new.doc_number := null; new.supplier_name := null; new.supplier_ifu := null;
    new.amount_ht := null; new.amount_tva := null; new.amount_ttc := null;
    return new;
  end if;

  -- The file and who uploaded it never change (a deleted account clears uploaded_by)
  new.id         := old.id;
  new.org_id     := old.org_id;
  new.file_path  := old.file_path;
  new.file_name  := old.file_name;
  new.mime_type  := old.mime_type;
  new.size_bytes := old.size_bytes;
  if not (new.uploaded_by is null and old.uploaded_by is not null
          and not exists (select 1 from auth.users u where u.id = old.uploaded_by)) then
    new.uploaded_by := old.uploaded_by;
  end if;
  new.uploaded_by_name := old.uploaded_by_name;
  new.uploaded_at      := old.uploaded_at;

  -- Each value changed by the user is a correction, stamped here
  v_fields := old.fields;
  v_stamp  := jsonb_build_object('source', 'user', 'confidence', null, 'p_null', null,
                                 'by', v_uid, 'by_name', v_name, 'at', now());
  if new.kind          is distinct from old.kind          then v_fields := v_fields || jsonb_build_object('kind', v_stamp); end if;
  if new.doc_date      is distinct from old.doc_date      then v_fields := v_fields || jsonb_build_object('doc_date', v_stamp); end if;
  if new.doc_number    is distinct from old.doc_number    then v_fields := v_fields || jsonb_build_object('doc_number', v_stamp); end if;
  if new.supplier_name is distinct from old.supplier_name then v_fields := v_fields || jsonb_build_object('supplier_name', v_stamp); end if;
  if new.supplier_ifu  is distinct from old.supplier_ifu  then v_fields := v_fields || jsonb_build_object('supplier_ifu', v_stamp); end if;
  if new.amount_ht     is distinct from old.amount_ht     then v_fields := v_fields || jsonb_build_object('amount_ht', v_stamp); end if;
  if new.amount_tva    is distinct from old.amount_tva    then v_fields := v_fields || jsonb_build_object('amount_tva', v_stamp); end if;
  if new.amount_ttc    is distinct from old.amount_ttc    then v_fields := v_fields || jsonb_build_object('amount_ttc', v_stamp); end if;
  new.fields := v_fields;

  -- The reading state is the database's; a user may only mark a document to check as read
  if not (old.read_status = 'to_check' and new.read_status = 'read') then
    new.read_status := old.read_status;
  end if;
  new.read_at    := old.read_at;
  new.read_error := old.read_error;
  return new;
end;
$$;

drop trigger if exists document_stamps on public.documents;
create trigger document_stamps
  before insert or update on public.documents
  for each row execute function public.stamp_document();

-- ── The automatic reading, written by the Worker (service role only) ────────
-- p_values: the values read, by field key; p_fields: {key: {confidence, p_null}}.
-- A value the user corrected (fields->key->>'source' = 'user') is never overwritten.
-- 'reading' starts a reading: only on a document not read yet (pending, failed, unreadable)
-- or whose reading has been stuck for 3 minutes; the row lock makes two requests start one.
create or replace function public.apply_document_reading(
  p_id uuid, p_values jsonb, p_fields jsonb, p_status text, p_error text)
returns void
language plpgsql
security definer
set search_path = public
set row_security = off
as $$
declare
  d        public.documents%rowtype;
  k        text;
  v_values jsonb := coalesce(p_values, '{}'::jsonb);
  v_new    jsonb := coalesce(p_fields, '{}'::jsonb);
  v_fields jsonb;
begin
  if p_status is null or p_status not in ('reading', 'read', 'to_check', 'unreadable', 'failed') then
    raise exception 'invalid_read_status' using errcode = '22023', detail = coalesce(p_status, 'null');
  end if;
  select * into d from public.documents where id = p_id for update;
  if not found then
    raise exception 'document_not_found' using errcode = 'P0002';
  end if;
  if p_status = 'reading'
     and (d.read_status in ('read', 'to_check')
          or (d.read_status = 'reading' and (d.read_at is null or d.read_at > now() - interval '3 minutes'))) then
    raise exception 'document_not_rereadable' using errcode = '55000', detail = d.read_status;
  end if;
  v_fields := d.fields;

  foreach k in array array['kind', 'doc_date', 'doc_number', 'supplier_name', 'supplier_ifu',
                           'amount_ht', 'amount_tva', 'amount_ttc'] loop
    continue when coalesce(v_fields -> k ->> 'source', '') = 'user';
    if v_values ? k then
      begin
        case k
          when 'kind' then
            if v_values ->> k in ('recu', 'facture_fournisseur', 'releve', 'contrat', 'attestation', 'autre') then
              d.kind := v_values ->> k;
            end if;
          when 'doc_date'      then d.doc_date      := (v_values ->> k)::date;
          when 'doc_number'    then d.doc_number    := v_values ->> k;
          when 'supplier_name' then d.supplier_name := v_values ->> k;
          when 'supplier_ifu'  then d.supplier_ifu  := v_values ->> k;
          when 'amount_ht'     then d.amount_ht     := (v_values ->> k)::numeric;
          when 'amount_tva'    then d.amount_tva    := (v_values ->> k)::numeric;
          when 'amount_ttc'    then d.amount_ttc    := (v_values ->> k)::numeric;
        end case;
      exception when invalid_datetime_format or datetime_field_overflow or invalid_text_representation then
        -- A value the database cannot take is left empty
        case k
          when 'doc_date'   then d.doc_date   := null;
          when 'amount_ht'  then d.amount_ht  := null;
          when 'amount_tva' then d.amount_tva := null;
          when 'amount_ttc' then d.amount_ttc := null;
          else null;
        end case;
      end;
    end if;
    if jsonb_typeof(v_new -> k) = 'object' then
      v_fields := v_fields || jsonb_build_object(k, jsonb_build_object(
        'source', 'ocr', 'confidence', v_new -> k -> 'confidence', 'p_null', v_new -> k -> 'p_null',
        'by', null, 'by_name', null, 'at', now()));
    end if;
  end loop;

  update public.documents
     set kind = d.kind, doc_date = d.doc_date, doc_number = d.doc_number,
         supplier_name = d.supplier_name, supplier_ifu = d.supplier_ifu,
         amount_ht = d.amount_ht, amount_tva = d.amount_tva, amount_ttc = d.amount_ttc,
         fields = v_fields, read_status = p_status, read_at = now(), read_error = p_error
   where id = p_id;
end;
$$;

revoke all on function public.apply_document_reading(uuid, jsonb, jsonb, text, text) from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.apply_document_reading(uuid, jsonb, jsonb, text, text) to service_role;
  end if;
end $$;

-- ── Who sees a document ─────────────────────────────────────────────────────
-- Everyone but members; else the uploader, or the owner of the linked invoice, quote,
-- payment (through its invoice) or client (sees_client, 20261120).
create or replace function public.sees_document(
  p_org uuid, p_uploaded_by uuid, p_invoice text, p_quote text, p_payment text, p_client text)
returns boolean
language sql stable security definer
set search_path = public
set row_security = off
as $$
  select public.sees_all_records(p_org)
      or p_uploaded_by = auth.uid()
      or (p_invoice is not null and public.owns_invoice(p_org, p_invoice))
      or (p_quote is not null and public.owns_quote(p_org, p_quote))
      or (p_payment is not null and exists (
            select 1 from public.payments p
             where p.org_id = p_org and p.id = p_payment and public.owns_invoice(p.org_id, p.inv_id)))
      or (p_client is not null and exists (
            select 1 from public.clients c
             where c.org_id = p_org and c.code = p_client and public.sees_client(c.org_id, c.code, c.owner_id)));
$$;
revoke all on function public.sees_document(uuid, uuid, text, text, text, text) from public, anon;
grant execute on function public.sees_document(uuid, uuid, text, text, text, text) to authenticated;

-- Whether the signed-in user may have a document read (the Worker asks, with the user's token):
-- a writer of the organisation (observers only read) who sees the document.
create or replace function public.can_request_document_reading(p_id uuid)
returns boolean
language sql stable security definer
set search_path = public
set row_security = off
as $$
  select exists (
    select 1 from public.documents d
     where d.id = p_id
       and d.org_id in (select public.my_writer_org_ids())
       and public.sees_document(d.org_id, d.uploaded_by, d.invoice_id, d.quote_id, d.payment_id, d.client_code));
$$;
revoke all on function public.can_request_document_reading(uuid) from public, anon;
grant execute on function public.can_request_document_reading(uuid) to authenticated;

-- ── Row level security ──────────────────────────────────────────────────────
alter table public.documents enable row level security;

drop policy if exists "documents: members read"   on public.documents;
drop policy if exists "documents: writers insert" on public.documents;
drop policy if exists "documents: writers update" on public.documents;
drop policy if exists "documents: admins delete"  on public.documents;
create policy "documents: members read" on public.documents for select
  using (org_id in (select public.my_org_ids())
         and public.sees_document(org_id, uploaded_by, invoice_id, quote_id, payment_id, client_code));
create policy "documents: writers insert" on public.documents for insert
  with check (org_id in (select public.my_writer_org_ids()));
create policy "documents: writers update" on public.documents for update
  using (org_id in (select public.my_writer_org_ids())
         and public.sees_document(org_id, uploaded_by, invoice_id, quote_id, payment_id, client_code))
  with check (org_id in (select public.my_writer_org_ids()));
create policy "documents: admins delete" on public.documents for delete
  using (org_id in (select public.my_admin_org_ids()));

-- Live updates in the app (the reading finishes in the background)
do $$
begin
  alter publication supabase_realtime add table public.documents;
exception when others then null;
end $$;

-- ── Files: private bucket « documents », one folder per organisation ────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('documents', 'documents', false, 10485760,
        array['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = 10485760,
  allowed_mime_types = array['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];

-- A file is readable by whoever sees its document (same rule as the table)
create or replace function public.can_read_document_object(p_name text)
returns boolean
language sql stable security definer
set search_path = public
set row_security = off
as $$
  select exists (
    select 1 from public.documents d
     where d.file_path = p_name
       and d.org_id in (select public.my_org_ids())
       and public.sees_document(d.org_id, d.uploaded_by, d.invoice_id, d.quote_id, d.payment_id, d.client_code));
$$;
revoke all on function public.can_read_document_object(text) from public, anon;
grant execute on function public.can_read_document_object(text) to authenticated;

drop policy if exists "documents: readers read"    on storage.objects;
drop policy if exists "documents: writers upload"  on storage.objects;
drop policy if exists "documents: admins delete"   on storage.objects;
-- No update policy: a file, once uploaded, stays as it is. Admins also read every file of their
-- organisation's folder (they see every document anyway): a delete only reaches visible rows, and
-- the app removes the row first, then its file, which then has no document any more.
create policy "documents: readers read" on storage.objects for select
  using (bucket_id = 'documents'
         and (public.can_read_document_object(name)
              or (storage.foldername(name))[1] in (select o::text from public.my_admin_org_ids() o)));
create policy "documents: writers upload" on storage.objects for insert
  with check (bucket_id = 'documents' and (storage.foldername(name))[1] in (select o::text from public.my_writer_org_ids() o));
create policy "documents: admins delete" on storage.objects for delete
  using (bucket_id = 'documents' and (storage.foldername(name))[1] in (select o::text from public.my_admin_org_ids() o));
