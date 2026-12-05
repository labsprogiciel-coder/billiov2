-- Checks 20261209_document_vault.sql (PRO-193, the « Coffre »): who sees, adds, corrects
-- and deletes documents (as the signed-in roles, with row level security), the stamps on
-- upload and on correction, the reading written by the service role only (never over a
-- user correction), and access to the files in the private bucket.
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create or replace function auth.role() returns text language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.role', true), '') $$;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
create role anon; create role authenticated; create role service_role bypassrls;  -- as on Supabase
grant usage on schema public, auth to authenticated, service_role;
grant execute on function auth.uid(), auth.role() to authenticated, service_role;
insert into auth.users values
  ('00000000-0000-0000-0000-0000000000a1', 'admin@example.invalid', '{"first_name": "Issa"}'),
  ('00000000-0000-0000-0000-0000000000c1', 'compta@example.invalid', '{"first_name": "Fatou"}'),
  ('00000000-0000-0000-0000-0000000000e1', 'awa@example.invalid', '{"first_name": "Awa"}'),
  ('00000000-0000-0000-0000-0000000000e2', 'paul@example.invalid', '{"first_name": "Paul"}'),
  ('00000000-0000-0000-0000-0000000000f1', 'obs@example.invalid', '{}'),
  ('00000000-0000-0000-0000-0000000000b9', 'other@example.invalid', '{}');
create table public.organizations (id uuid primary key, name text);
create table public.org_members (org_id uuid, user_id uuid, role text);
insert into public.organizations values ('00000000-0000-0000-0000-00000000000a', 'A'), ('00000000-0000-0000-0000-00000000000b', 'B');
insert into public.org_members values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', 'admin'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000c1', 'accountant'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000e1', 'member'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000e2', 'member'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000f1', 'observer'),
  ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000b9', 'owner');
-- The role helpers the live database has (20261103_role_permissions.sql and earlier).
-- sees_all_records / owns_* / sees_client / member_display_name are left to the migration,
-- which defines them when missing (as on an older database).
create function public.my_org_ids() returns setof uuid language sql stable security definer set search_path = public as
  $$ select org_id from org_members where user_id = auth.uid() $$;
create function public.my_writer_org_ids() returns setof uuid language sql stable security definer set search_path = public as
  $$ select org_id from org_members where user_id = auth.uid() and role in ('owner', 'admin', 'accountant', 'member') $$;
create function public.my_admin_org_ids() returns setof uuid language sql stable security definer set search_path = public as
  $$ select org_id from org_members where user_id = auth.uid() and role in ('owner', 'admin') $$;
-- The linked tables, as far as the migration needs them (keys of 20261027, owner_id of 20261115)
create table public.clients  (id uuid primary key default gen_random_uuid(), org_id uuid not null, code text not null, owner_id uuid, unique (org_id, code));
create table public.invoices (org_id uuid not null, id text not null, client_code text, owner_id uuid, primary key (org_id, id));
create table public.quotes   (org_id uuid not null, id text not null, client_code text, owner_id uuid, primary key (org_id, id));
create table public.payments (org_id uuid not null, id text not null, inv_id text, primary key (org_id, id));
create table public.supplier_bills  (id uuid primary key, org_id uuid not null);
create table public.journal_entries (id uuid primary key, org_id uuid not null);
-- Storage, as far as the policies need it
create schema storage;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
-- owner_id: the uploader, set by the Storage API from the session (here: from the claim)
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text,
  owner_id text default nullif(current_setting('request.jwt.claim.sub', true), ''), metadata jsonb);
create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
alter table storage.objects enable row level security;
grant usage on schema storage to authenticated;
grant select, insert, delete on storage.objects to authenticated;

\set a '''00000000-0000-0000-0000-00000000000a'''
\set b '''00000000-0000-0000-0000-00000000000b'''
insert into public.clients (org_id, code, owner_id) values
  (:a, 'C-AWA', '00000000-0000-0000-0000-0000000000e1'), (:a, 'C-PAUL', '00000000-0000-0000-0000-0000000000e2');
insert into public.invoices values
  (:a, 'I-AWA', 'C-AWA', '00000000-0000-0000-0000-0000000000e1'), (:a, 'I-PAUL', 'C-PAUL', '00000000-0000-0000-0000-0000000000e2');
insert into public.quotes values (:a, 'Q-AWA', 'C-AWA', '00000000-0000-0000-0000-0000000000e1');
insert into public.payments values (:a, 'P-AWA', 'I-AWA'), (:a, 'P-PAUL', 'I-PAUL');
insert into public.supplier_bills values
  ('00000000-0000-0000-0000-0000000005a1', :a), ('00000000-0000-0000-0000-0000000005b1', :b);
insert into public.journal_entries values
  ('00000000-0000-0000-0000-0000000006a1', :a), ('00000000-0000-0000-0000-0000000006b1', :b);

\i ../migrations/20261209_document_vault.sql
-- Twice: safe to run again
\i ../migrations/20261209_document_vault.sql

grant select, insert, update, delete on public.documents to authenticated, service_role;

create function pg_temp.as_user(u text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', u, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
end $$;

-- ── Uploads, visibility, links ──────────────────────────────────────────────
set role authenticated;
do $$
declare
  a constant uuid := '00000000-0000-0000-0000-00000000000a';
  b constant uuid := '00000000-0000-0000-0000-00000000000b';
  d1 constant uuid := '00000000-0000-0000-0000-0000000000d1';  -- Paul, not linked
  d2 constant uuid := '00000000-0000-0000-0000-0000000000d2';  -- Paul, linked to Awa's invoice
  d3 constant uuid := '00000000-0000-0000-0000-0000000000d3';  -- Paul, linked to a payment of Awa's invoice
  d4 constant uuid := '00000000-0000-0000-0000-0000000000d4';  -- Paul, linked to Awa's client
  d5 constant uuid := '00000000-0000-0000-0000-0000000000d5';  -- Awa, not linked
  failures int := 0;
  n int;
  got text;
begin
  -- Paul, a member, uploads his files, then a document that sends values he should not
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000e2');
  insert into storage.objects (bucket_id, name, metadata) values
    ('documents', a || '/d1-recu.jpg', '{"mimetype": "image/jpeg", "size": 1000}'),
    ('documents', a || '/d2.pdf', null), ('documents', a || '/d3.pdf', null), ('documents', a || '/d4.pdf', null),
    ('documents', a || '/orphan.pdf', null);  -- a failed upload: a file with no row
  insert into documents (id, org_id, file_path, file_name, mime_type, size_bytes, amount_ttc, supplier_name,
                         read_status, fields, uploaded_by, uploaded_by_name, uploaded_at)
  values (d1, a, a || '/d1-recu.jpg', 'recu.jpg', 'image/jpeg', 1000, 999, 'Faux',
          'read', '{"amount_ttc": {"source": "ocr", "confidence": 1}}', '00000000-0000-0000-0000-0000000000a1', 'Issa', '2020-01-01');
  if (select (uploaded_by, uploaded_by_name, read_status, fields, amount_ttc, supplier_name)
        from documents where id = d1)
     is distinct from ('00000000-0000-0000-0000-0000000000e2'::uuid, 'Paul'::text, 'pending'::text, '{}'::jsonb, null::numeric, null::text)
     or (select uploaded_at from documents where id = d1) < now() - interval '1 minute' then
    failures := failures + 1; raise warning 'insert stamps';
  end if;
  insert into documents (id, org_id, file_path, file_name, mime_type, size_bytes, invoice_id)
  values (d2, a, a || '/d2.pdf', 'd2.pdf', 'application/pdf', 1000, 'I-AWA');
  insert into documents (id, org_id, file_path, file_name, mime_type, size_bytes, payment_id)
  values (d3, a, a || '/d3.pdf', 'd3.pdf', 'application/pdf', 1000, 'P-AWA');
  insert into documents (id, org_id, file_path, file_name, mime_type, size_bytes, client_code)
  values (d4, a, a || '/d4.pdf', 'd4.pdf', 'application/pdf', 1000, 'C-AWA');
  -- …not a second row on a file that already has one
  begin
    insert into documents (org_id, file_path, file_name, mime_type, size_bytes) values (a, a || '/d1-recu.jpg', 'x.jpg', 'image/jpeg', 1000);
    failures := failures + 1; raise warning 'two rows on one file';
  exception when unique_violation then null;
  end;
  -- …nor a row on a path with no file of his
  begin
    insert into documents (org_id, file_path, file_name, mime_type, size_bytes) values (a, a || '/nothing.pdf', 'n.pdf', 'application/pdf', 1);
    failures := failures + 1; raise warning 'row without an uploaded file';
  exception when insufficient_privilege then null;
  end;
  -- …not into another organisation, nor with a file outside his organisation's folder
  begin
    insert into documents (org_id, file_path, file_name, mime_type, size_bytes) values (b, b || '/x.pdf', 'x.pdf', 'application/pdf', 1);
    failures := failures + 1; raise warning 'member inserted into another organisation';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into documents (org_id, file_path, file_name, mime_type, size_bytes) values (a, b || '/x.pdf', 'x.pdf', 'application/pdf', 1);
    failures := failures + 1; raise warning 'file outside the organisation folder';
  exception when check_violation or insufficient_privilege then null;
  end;
  begin
    insert into storage.objects (bucket_id, name) values ('documents', b || '/hack.pdf');
    failures := failures + 1; raise warning 'member uploaded into another organisation';
  exception when insufficient_privilege then null;
  end;
  -- …nor link a supplier bill of another organisation
  begin
    update documents set supplier_bill_id = '00000000-0000-0000-0000-0000000005b1' where id = d1;
    failures := failures + 1; raise warning 'linked a supplier bill of another organisation';
  exception when insufficient_privilege or foreign_key_violation then null;
  end;
  -- …not even while « moving » the document to that organisation (the database keeps its own)
  begin
    update documents set org_id = b, supplier_bill_id = '00000000-0000-0000-0000-0000000005b1' where id = d1;
    failures := failures + 1; raise warning 'linked a supplier bill of another organisation with org_id';
  exception when insufficient_privilege or foreign_key_violation then null;
  end;
  begin
    update documents set org_id = b, journal_entry_id = '00000000-0000-0000-0000-0000000006b1' where id = d1;
    failures := failures + 1; raise warning 'linked a journal entry of another organisation with org_id';
  exception when insufficient_privilege or foreign_key_violation then null;
  end;
  update documents set supplier_bill_id = '00000000-0000-0000-0000-0000000005a1', journal_entry_id = '00000000-0000-0000-0000-0000000006a1' where id = d1;
  update documents set supplier_bill_id = null, journal_entry_id = null where id = d1;
  -- Paul sees the four he uploaded
  if (select count(*) from documents) <> 4 then failures := failures + 1; raise warning 'uploader sees own'; end if;

  -- Awa, a member: her own upload and the documents linked to her invoice, payment, client
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000e1');
  -- the type and the size are the stored file's, not what the app sends
  insert into storage.objects (bucket_id, name, metadata) values ('documents', a || '/d5.png', '{"mimetype": "image/png", "size": 2000}');
  insert into documents (id, org_id, file_path, file_name, mime_type, size_bytes)
  values (d5, a, a || '/d5.png', 'd5.png', 'application/pdf', 1000);
  if (select (mime_type, size_bytes) from documents where id = d5) is distinct from ('image/png'::text, 2000::bigint) then
    failures := failures + 1; raise warning 'type and size not taken from the file';
  end if;
  got := (select string_agg(right(id::text, 2), ',' order by id) from documents);
  if got <> 'd2,d3,d4,d5' then failures := failures + 1; raise warning 'member sees: %', got; end if;
  -- the files follow the documents
  got := (select string_agg(name, ',' order by name) from storage.objects where bucket_id = 'documents');
  if got is distinct from a || '/d2.pdf,' || a || '/d3.pdf,' || a || '/d4.pdf,' || a || '/d5.png' then
    failures := failures + 1; raise warning 'member files: %', got;
  end if;
  -- …and a path she knows does not open Paul's file: it is not her upload
  begin
    insert into documents (org_id, file_path, file_name, mime_type, size_bytes) values (a, a || '/d1-recu.jpg', 'recu.jpg', 'image/jpeg', 1000);
    failures := failures + 1; raise warning 'member took over another member''s file';
  exception when insufficient_privilege or unique_violation then null;
  end;
  begin
    insert into documents (org_id, file_path, file_name, mime_type, size_bytes) values (a, a || '/orphan.pdf', 'o.pdf', 'application/pdf', 1);
    failures := failures + 1; raise warning 'member took over another member''s file with no row';
  exception when insufficient_privilege then null;
  end;
  if exists (select 1 from storage.objects where name = a || '/d1-recu.jpg') then
    failures := failures + 1; raise warning 'member reads another member''s file';
  end if;
  -- she may have her documents read, not Paul's unlinked one
  if not public.can_request_document_reading(d5) or not public.can_request_document_reading(d2)
     or public.can_request_document_reading(d1) then
    failures := failures + 1; raise warning 'can_request_document_reading for a member';
  end if;
  -- …and can't change Paul's unlinked document, nor delete what she sees
  update documents set title = 'pris' where id = d1;
  get diagnostics n = row_count;
  if n <> 0 then failures := failures + 1; raise warning 'member updated another member''s document'; end if;
  delete from documents where id in (d2, d5);
  get diagnostics n = row_count;
  if n <> 0 then failures := failures + 1; raise warning 'member deleted documents'; end if;
  begin
    perform public.apply_document_reading(d5, '{"amount_ttc": 1}', '{}', 'read', null);
    failures := failures + 1; raise warning 'authenticated ran apply_document_reading';
  exception when insufficient_privilege then null;
  end;

  -- Paul no longer sees Awa's document
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000e2');
  if exists (select 1 from documents where id = d5) then failures := failures + 1; raise warning 'member sees another''s upload'; end if;

  -- The accountant, the admin and the observer see all of them, and all the files
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000c1');
  if (select count(*) from documents) <> 5 then failures := failures + 1; raise warning 'accountant sees less'; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  if (select count(*) from documents) <> 5 or (select count(*) from storage.objects) <> 6 then
    failures := failures + 1; raise warning 'admin sees less';
  end if;
  if not public.can_request_document_reading(d1) then failures := failures + 1; raise warning 'admin may not request a reading'; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
  if (select count(*) from documents) <> 5 or (select count(*) from storage.objects) <> 5 then
    -- every document's file; not the orphan file (admins only, through the folder)
    failures := failures + 1; raise warning 'observer sees less';
  end if;
  -- …and may not have a document read (the Worker writes with the service role)
  if public.can_request_document_reading(d1) then failures := failures + 1; raise warning 'observer may request a reading'; end if;
  -- …but the observer adds and changes nothing
  begin
    insert into documents (org_id, file_path, file_name, mime_type, size_bytes) values (a, a || '/o.pdf', 'o.pdf', 'application/pdf', 1);
    failures := failures + 1; raise warning 'observer inserted';
  exception when insufficient_privilege then null;
  end;
  update documents set title = 'obs' where id = d1;
  get diagnostics n = row_count;
  if n <> 0 then failures := failures + 1; raise warning 'observer updated'; end if;

  -- Another organisation sees nothing
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000b9');
  if (select count(*) from documents) <> 0 or (select count(*) from storage.objects) <> 0 then
    failures := failures + 1; raise warning 'other organisation sees documents';
  end if;

  if failures > 0 then raise exception '% check(s) failed', failures; end if;
end $$;
reset role;

-- ── The Worker writes the reading (service role) ────────────────────────────
set role service_role;
do $$ begin
  perform set_config('request.jwt.claim.sub', '', false);
  perform set_config('request.jwt.claim.role', 'service_role', false);
  perform public.apply_document_reading('00000000-0000-0000-0000-0000000000d1', '{}', '{}', 'reading', null);
  perform public.apply_document_reading('00000000-0000-0000-0000-0000000000d1',
  '{"kind": "recu", "doc_date": "2026-11-30", "supplier_name": "SONABEL", "supplier_ifu": "00012345A",
    "amount_ht": 100000, "amount_tva": 18000, "amount_ttc": 118000, "doc_number": "not-a-key-issue"}',
  '{"kind": {"confidence": 0.95, "p_null": 0.01}, "amount_ttc": {"confidence": 0.6, "p_null": 0.02},
    "amount_ht": {"confidence": 0.9, "p_null": 0.01, "source": "user"}}',
  'to_check', null);
end $$;
do $$
declare
  failures int := 0;
  r record;
begin
  select * into r from documents where id = '00000000-0000-0000-0000-0000000000d1';
  if (r.kind, r.doc_date, r.supplier_name, r.amount_ht, r.amount_tva, r.amount_ttc, r.read_status)
     is distinct from ('recu'::text, '2026-11-30'::date, 'SONABEL'::text, 100000::numeric, 18000::numeric, 118000::numeric, 'to_check'::text)
     or r.read_at is null then
    failures := failures + 1; raise warning 'reading values: %', r;
  end if;
  if r.fields -> 'amount_ttc' ->> 'source' <> 'ocr' or (r.fields -> 'amount_ttc' ->> 'confidence')::numeric <> 0.6
     or r.fields -> 'amount_ht' ->> 'source' <> 'ocr' then
    failures := failures + 1; raise warning 'reading fields: %', r.fields;
  end if;
  begin
    perform public.apply_document_reading(r.id, '{}', '{}', 'pending', null);
    failures := failures + 1; raise warning 'invalid status accepted';
  exception when invalid_parameter_value then null;
  end;
  -- a reading starts only on a document not read yet, or stuck reading for 3 minutes
  begin
    perform public.apply_document_reading(r.id, '{}', '{}', 'reading', null);
    failures := failures + 1; raise warning 'reading restarted on a document to check';
  exception when object_not_in_prerequisite_state then null;
  end;
  perform public.apply_document_reading('00000000-0000-0000-0000-0000000000d5', '{}', '{}', 'reading', null);
  begin
    perform public.apply_document_reading('00000000-0000-0000-0000-0000000000d5', '{}', '{}', 'reading', null);
    failures := failures + 1; raise warning 'two readings at once';
  exception when object_not_in_prerequisite_state then null;
  end;
  update documents set read_at = now() - interval '4 minutes' where id = '00000000-0000-0000-0000-0000000000d5';
  perform public.apply_document_reading('00000000-0000-0000-0000-0000000000d5', '{}', '{}', 'reading', null);
  perform public.apply_document_reading('00000000-0000-0000-0000-0000000000d5', '{}', '{}', 'failed', 'x');
  if failures > 0 then raise exception '% check(s) failed', failures; end if;
end $$;
reset role;

-- ── Corrections by a user ───────────────────────────────────────────────────
set role authenticated;
do $$
declare
  d1 constant uuid := '00000000-0000-0000-0000-0000000000d1';
  failures int := 0;
  r record;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000e2');
  -- Paul corrects the total, and tries to forge the rest
  update documents
     set amount_ttc = 120000, title = 'Reçu SONABEL',
         fields = '{"amount_ht": {"source": "user"}}', read_status = 'failed', read_error = 'x',
         file_path = '00000000-0000-0000-0000-00000000000a/autre.pdf', size_bytes = 5, mime_type = 'image/png',
         uploaded_by_name = 'Issa'
   where id = d1;
  select * into r from documents where id = d1;
  if r.amount_ttc <> 120000 or r.title <> 'Reçu SONABEL' then failures := failures + 1; raise warning 'correction lost'; end if;
  if (r.fields -> 'amount_ttc' ->> 'source', r.fields -> 'amount_ttc' ->> 'by_name', r.fields -> 'amount_ttc' ->> 'by')
     is distinct from ('user'::text, 'Paul'::text, '00000000-0000-0000-0000-0000000000e2'::text)
     or r.fields -> 'amount_ttc' -> 'confidence' <> 'null'::jsonb then
    failures := failures + 1; raise warning 'correction stamp: %', r.fields -> 'amount_ttc';
  end if;
  if r.fields -> 'amount_ht' ->> 'source' <> 'ocr' or r.fields -> 'kind' ->> 'source' <> 'ocr' then
    failures := failures + 1; raise warning 'fields forged: %', r.fields;
  end if;
  if (r.read_status, r.read_error, r.file_path, r.size_bytes, r.mime_type, r.uploaded_by_name)
     is distinct from ('to_check'::text, null::text, '00000000-0000-0000-0000-00000000000a/d1-recu.jpg'::text, 1000::bigint, 'image/jpeg'::text, 'Paul'::text) then
    failures := failures + 1; raise warning 'immutable columns changed: %', r;
  end if;
  -- Checked: « to_check » -> « read » is the one state change a user may make
  update documents set read_status = 'read' where id = d1;
  if (select read_status from documents where id = d1) <> 'read' then failures := failures + 1; raise warning 'mark as read'; end if;
  update documents set read_status = 'to_check' where id = d1;
  if (select read_status from documents where id = d1) <> 'read' then failures := failures + 1; raise warning 'read -> to_check by a user'; end if;
  if failures > 0 then raise exception '% check(s) failed', failures; end if;
end $$;
reset role;

-- ── A new reading never overwrites a user correction ────────────────────────
set role service_role;
do $$ begin perform public.apply_document_reading('00000000-0000-0000-0000-0000000000d1',
  '{"amount_ht": 2, "amount_ttc": 1}', '{"amount_ht": {"confidence": 0.99}, "amount_ttc": {"confidence": 0.99}}', 'read', null); end $$;
do $$
declare
  r record;
begin
  select * into r from documents where id = '00000000-0000-0000-0000-0000000000d1';
  if r.amount_ttc <> 120000 or r.fields -> 'amount_ttc' ->> 'source' <> 'user' or r.fields -> 'amount_ttc' ->> 'by_name' <> 'Paul' then
    raise exception 'user correction overwritten: % %', r.amount_ttc, r.fields -> 'amount_ttc';
  end if;
  if r.amount_ht <> 2 or (r.fields -> 'amount_ht' ->> 'confidence')::numeric <> 0.99 then
    raise exception 'ocr value not updated: % %', r.amount_ht, r.fields -> 'amount_ht';
  end if;
end $$;
reset role;

-- ── Deleting: admins only ───────────────────────────────────────────────────
set role authenticated;
do $$
declare
  a constant uuid := '00000000-0000-0000-0000-00000000000a';
  failures int := 0;
  n int;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000c1');
  delete from documents;
  get diagnostics n = row_count;
  if n <> 0 then failures := failures + 1; raise warning 'accountant deleted'; end if;
  delete from storage.objects where bucket_id = 'documents';
  get diagnostics n = row_count;
  if n <> 0 then failures := failures + 1; raise warning 'accountant deleted files'; end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  delete from documents where id = '00000000-0000-0000-0000-0000000000d2';
  get diagnostics n = row_count;
  if n <> 1 then failures := failures + 1; raise warning 'admin delete'; end if;
  delete from storage.objects where name = a || '/d2.pdf';
  get diagnostics n = row_count;
  if n <> 1 then failures := failures + 1; raise warning 'admin file delete'; end if;
  if failures > 0 then raise exception '% check(s) failed', failures; end if;
end $$;
reset role;

-- ── Bucket and grants ───────────────────────────────────────────────────────
do $$
begin
  if not exists (select 1 from storage.buckets where id = 'documents' and not public and file_size_limit = 10485760
                  and allowed_mime_types = array['application/pdf', 'image/jpeg', 'image/png', 'image/webp']) then
    raise exception 'bucket settings';
  end if;
  if has_function_privilege('authenticated', 'public.apply_document_reading(uuid, jsonb, jsonb, text, text)', 'execute')
     or has_function_privilege('anon', 'public.apply_document_reading(uuid, jsonb, jsonb, text, text)', 'execute')
     or not has_function_privilege('service_role', 'public.apply_document_reading(uuid, jsonb, jsonb, text, text)', 'execute') then
    raise exception 'apply_document_reading grants';
  end if;
  if has_function_privilege('anon', 'public.can_request_document_reading(uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.can_request_document_reading(uuid)', 'execute') then
    raise exception 'can_request_document_reading grants';
  end if;
end $$;
