-- Checks 20261211_kyb_reading.sql: the automatic reading of the clients' KYB documents. The
-- reading is written by the service role only (never over a user correction, never for a
-- replaced file, only keys of the document's type), a browser cannot forge it, a user
-- correction is cleaned and stamped, a new file starts a new reading, only 4 digits of a bank
-- account are ever stored, and 20261118's rules still hold.
create extension if not exists pgcrypto;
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
-- The role helpers the live database has (20261103_role_permissions.sql and earlier)
create function public.my_org_ids() returns setof uuid language sql stable security definer set search_path = public as
  $$ select org_id from org_members where user_id = auth.uid() $$;
create function public.my_writer_org_ids() returns setof uuid language sql stable security definer set search_path = public as
  $$ select org_id from org_members where user_id = auth.uid() and role in ('owner', 'admin', 'accountant', 'member') $$;
create function public.my_admin_org_ids() returns setof uuid language sql stable security definer set search_path = public as
  $$ select org_id from org_members where user_id = auth.uid() and role in ('owner', 'admin') $$;
-- Storage, as far as the policies need it
create schema storage;
create table storage.buckets (id text primary key, name text, public boolean);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
alter table storage.objects enable row level security;
grant usage on schema storage to authenticated;
grant select, insert, delete on storage.objects to authenticated;

\i ../migrations/20261118_client_documents.sql
\i ../migrations/20261211_kyb_reading.sql
-- Twice: safe to run again
\i ../migrations/20261211_kyb_reading.sql
-- run_kyb_keep_record.sh runs these checks again with 20261212's trigger, which must keep them all
\if :{?with_keep_record}
\i ../migrations/20261212_kyb_keep_record.sql
\endif

grant select, insert, update, delete on public.client_documents to authenticated, service_role;

create function pg_temp.as_user(u text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', u, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
end $$;
create function pg_temp.as_service() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claim.role', 'service_role', true);
end $$;
-- A reading under way, whatever the state before (the service role may set it)
create function pg_temp.reading(p_id uuid) returns void language plpgsql as $$
begin
  update public.client_documents set read_status = 'reading', read_at = now() where id = p_id;
end $$;

-- ── Uploads: a browser cannot forge a reading ───────────────────────────────
set role authenticated;
do $$
declare
  a  constant uuid := '00000000-0000-0000-0000-00000000000a';
  failures int := 0;
  r record;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000e1');
  insert into client_documents (id, org_id, client_code, doc_type, file_path, file_name,
                                read_status, read_values, read_fields, read_at, read_error)
  values ('00000000-0000-0000-0000-0000000000d1', a, 'KB', 'rccm', a || '/KB/rccm-1.pdf', 'rccm.pdf',
          'read', '{"denomination": "Faux"}', '{"denomination": {"source": "ocr", "confidence": 1}}', now(), 'x');
  insert into client_documents (id, org_id, client_code, doc_type, file_path, file_name)
  values ('00000000-0000-0000-0000-0000000000d2', a, 'KB', 'rib', a || '/KB/rib-1.pdf', 'rib.pdf'),
         ('00000000-0000-0000-0000-0000000000d3', a, 'KB', 'asf', a || '/KB/asf-1.pdf', 'asf.pdf'),
         ('00000000-0000-0000-0000-0000000000d4', a, 'KB', 'cnib-gerant', a || '/KB/cnib-1.jpg', 'cnib.jpg');
  select * into r from client_documents where id = '00000000-0000-0000-0000-0000000000d1';
  if (r.read_status, r.read_values, r.read_fields, r.read_at, r.read_error, r.status, r.uploaded_by_name)
     is distinct from ('pending'::text, '{}'::jsonb, '{}'::jsonb, null::timestamptz, null::text, 'pending'::text, 'Awa'::text) then
    failures := failures + 1; raise warning 'insert forged a reading: %', r;
  end if;
  -- An update cannot set the reading state either
  update client_documents set read_status = 'read', read_fields = '{"denomination": {"source": "ocr", "confidence": 1}}',
                              read_at = now(), read_error = 'x'
   where id = '00000000-0000-0000-0000-0000000000d1';
  select * into r from client_documents where id = '00000000-0000-0000-0000-0000000000d1';
  if (r.read_status, r.read_fields, r.read_at, r.read_error)
     is distinct from ('pending'::text, '{}'::jsonb, null::timestamptz, null::text) then
    failures := failures + 1; raise warning 'update forged a reading: %', r;
  end if;
  -- …nor run the Worker's function
  begin
    perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d1', '{}', '{}', 'read', null);
    failures := failures + 1; raise warning 'authenticated ran apply_kyb_reading';
  exception when insufficient_privilege then null;
  end;
  -- Writers may ask for a reading
  if not public.can_request_kyb_reading('00000000-0000-0000-0000-0000000000d1') then
    failures := failures + 1; raise warning 'member may not request a reading';
  end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
  if public.can_request_kyb_reading('00000000-0000-0000-0000-0000000000d1') then
    failures := failures + 1; raise warning 'observer may request a reading';
  end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000b9');
  if public.can_request_kyb_reading('00000000-0000-0000-0000-0000000000d1') then
    failures := failures + 1; raise warning 'another organisation may request a reading';
  end if;
  if failures > 0 then raise exception '% check(s) failed', failures; end if;
end $$;
reset role;

-- ── The Worker writes the reading (service role) ────────────────────────────
set role service_role;
do $$
declare
  failures int := 0;
  r record;
  v text;
begin
  perform pg_temp.as_service();
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d1', '{}', '{}', 'reading', null,
                                   '00000000-0000-0000-0000-00000000000a/KB/rccm-1.pdf');
  -- two readings at once: the second is refused
  begin
    perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d1', '{}', '{}', 'reading', null);
    failures := failures + 1; raise warning 'two readings at once';
  exception when object_not_in_prerequisite_state then null;
  end;
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d1',
    '{"denomination": "KOSSI BTP", "forme_juridique": "SARL", "rccm_number": "BF-OUA-2019-B-1234",
      "registered_on": "2019-03-12", "siege": "Ouaga 2000", "capital": 1000000, "account_last4": "1234",
      "full_name": "Not a key of an RCCM"}',
    '{"denomination": {"confidence": 0.95, "p_null": 0.01}, "registered_on": {"confidence": 0.6, "p_null": 0.02, "source": "user"},
      "capital": {"confidence": 0.9}}',
    'to_check', null, '00000000-0000-0000-0000-00000000000a/KB/rccm-1.pdf');
  select * into r from client_documents where id = '00000000-0000-0000-0000-0000000000d1';
  if r.read_values is distinct from '{"denomination": "KOSSI BTP", "forme_juridique": "SARL", "rccm_number": "BF-OUA-2019-B-1234",
                                     "registered_on": "2019-03-12", "siege": "Ouaga 2000"}'::jsonb
     or r.read_status is distinct from 'to_check' or r.read_at is null then
    failures := failures + 1; raise warning 'reading values: %', r;
  end if;
  if r.read_fields -> 'denomination' ->> 'source' is distinct from 'ocr' or (r.read_fields -> 'denomination' ->> 'confidence')::numeric is distinct from 0.95
     or r.read_fields -> 'registered_on' ->> 'source' is distinct from 'ocr' or r.read_fields ? 'capital' then
    failures := failures + 1; raise warning 'reading fields: %', r.read_fields;
  end if;
  begin
    perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d1', '{}', '{}', 'pending', null);
    failures := failures + 1; raise warning 'invalid status accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d1', '{}', '{}', 'reading', null);
    failures := failures + 1; raise warning 'reading restarted on a document to check';
  exception when object_not_in_prerequisite_state then null;
  end;
  -- a stuck reading may start again
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d3', '{}', '{}', 'reading', null);
  update client_documents set read_at = now() - interval '4 minutes' where id = '00000000-0000-0000-0000-0000000000d3';
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d3', '{}', '{}', 'reading', null);

  -- A result is written only while the document is being read
  begin
    perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d2', '{"bank_name": "X"}', '{}', 'read', null);
    failures := failures + 1; raise warning 'result written without a reading under way';
  exception when object_not_in_prerequisite_state then null;
  end;
  -- RIB: never more than the last 4 digits of the account
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d2', '{}', '{}', 'reading', null);
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d2',
    '{"bank_name": "Coris Bank", "account_last4": "012345678901"}', '{"account_last4": {"confidence": 0.9}}', 'read', null);
  select * into r from client_documents where id = '00000000-0000-0000-0000-0000000000d2';
  if r.read_values is distinct from '{"bank_name": "Coris Bank", "account_last4": null}'::jsonb then
    failures := failures + 1; raise warning 'full account number stored: %', r.read_values;
  end if;
  begin
    update client_documents set read_values = '{"account_last4": "BF042010010123456789"}' where id = '00000000-0000-0000-0000-0000000000d2';
    failures := failures + 1; raise warning 'full account number written directly';
  exception when check_violation then null;
  end;
  perform pg_temp.reading('00000000-0000-0000-0000-0000000000d2');
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d2',
    '{"bank_name": "Coris Bank", "account_last4": "8901"}', '{"account_last4": {"confidence": 0.9}}', 'read', null);
  if (select read_values ->> 'account_last4' from client_documents where id = '00000000-0000-0000-0000-0000000000d2') is distinct from '8901' then
    failures := failures + 1; raise warning 'last 4 digits not stored';
  end if;
  -- nor an account number read in the bank's name (left empty)
  perform pg_temp.reading('00000000-0000-0000-0000-0000000000d2');
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d2',
    '{"bank_name": "Coris Bank 012345678901", "account_last4": "8901"}', '{"bank_name": {"confidence": 0.9}}', 'read', null);
  if (select read_values -> 'bank_name' from client_documents where id = '00000000-0000-0000-0000-0000000000d2') is distinct from 'null'::jsonb then
    failures := failures + 1; raise warning 'account number stored in the bank name';
  end if;
  -- nor any digit of the account other than the last 4 (« Coris Bank 0123 », « Coris Bank 01 »; the
  -- Worker cuts them out, the database refuses any digit whatever reaches it): left empty
  foreach v in array array['Coris Bank 01', 'Banque 12', 'Coris Bank 0123', 'Coris Bank 01 23', 'Coris Bank 01.2-3', 'BANK 123', 'Coris Bank 01/23/45/67', E'Coris Bank 01\u00a023', 'Coris Bank 01, 23'] loop
    perform pg_temp.reading('00000000-0000-0000-0000-0000000000d2');
    perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d2',
      jsonb_build_object('bank_name', v, 'account_last4', '8901'), '{"bank_name": {"confidence": 0.9}}', 'read', null);
    if (select read_values -> 'bank_name' from client_documents where id = '00000000-0000-0000-0000-0000000000d2') is distinct from 'null'::jsonb then
      failures := failures + 1; raise warning 'digit stored in the bank name: %', v;
    end if;
  end loop;
  perform pg_temp.reading('00000000-0000-0000-0000-0000000000d2');
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d2',
    '{"bank_name": "Coris Bank", "account_last4": "8901"}', '{"bank_name": {"confidence": 0.9}}', 'read', null);

  -- ASF: the document's dates are filled from a confident reading, only when empty
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d3',
    '{"issued_on": "2026-11-02", "valid_until": "2027-02-01"}',
    '{"issued_on": {"confidence": 0.95}, "valid_until": {"confidence": 0.95}}', 'read', null);
  select * into r from client_documents where id = '00000000-0000-0000-0000-0000000000d3';
  if (r.issued_on, r.expires_on) is distinct from ('2026-11-02'::date, '2027-02-01'::date) then
    failures := failures + 1; raise warning 'asf dates not filled: % %', r.issued_on, r.expires_on;
  end if;
  -- CNIB: a date read with low confidence does not fill the document's own
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d4', '{}', '{}', 'reading', null);
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d4',
    '{"full_name": "OUEDRAOGO Awa", "id_number": "B1234567", "expires_on": "2031-05-31"}',
    '{"full_name": {"confidence": 0.9}, "id_number": {"confidence": 0.9}, "expires_on": {"confidence": 0.5}}', 'to_check', null);
  if (select expires_on from client_documents where id = '00000000-0000-0000-0000-0000000000d4') is not null then
    failures := failures + 1; raise warning 'unsure date filled the document''s expiry';
  end if;
  -- A value the database cannot take is left empty
  perform pg_temp.reading('00000000-0000-0000-0000-0000000000d3');
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d3',
    '{"issued_on": "2026-02-30"}', '{"issued_on": {"confidence": 0.95}}', 'to_check', null);
  if (select read_values -> 'issued_on' from client_documents where id = '00000000-0000-0000-0000-0000000000d3') is distinct from 'null'::jsonb
     or (select issued_on from client_documents where id = '00000000-0000-0000-0000-0000000000d3') is distinct from '2026-11-02' then
    failures := failures + 1; raise warning 'impossible date';
  end if;

  -- Implausible dates are not copied into the document's own, however confident the reading
  insert into client_documents (id, org_id, client_code, doc_type, file_path, file_name) values
    ('00000000-0000-0000-0000-0000000000d5', '00000000-0000-0000-0000-00000000000a', 'KC', 'asf', 'x/KC/asf.pdf', 'asf.pdf'),
    ('00000000-0000-0000-0000-0000000000d6', '00000000-0000-0000-0000-00000000000a', 'KC', 'cnss', 'x/KC/cnss.pdf', 'cnss.pdf'),
    ('00000000-0000-0000-0000-0000000000d7', '00000000-0000-0000-0000-00000000000a', 'KC', 'cnib', 'x/KC/cnib.pdf', 'cnib.pdf');
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d5', '{}', '{}', 'reading', null);
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d5',
    '{"issued_on": "2026-11-02", "valid_until": "2072-02-01"}',
    '{"issued_on": {"confidence": 0.95}, "valid_until": {"confidence": 0.9}}', 'to_check', null);
  select * into r from client_documents where id = '00000000-0000-0000-0000-0000000000d5';
  if r.expires_on is not null or r.issued_on is distinct from '2026-11-02'::date then
    failures := failures + 1; raise warning 'validity decades away filled the document: % %', r.issued_on, r.expires_on;
  end if;
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d6', '{}', '{}', 'reading', null);
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d6',
    '{"issued_on": "2026-11-02", "valid_until": "2026-01-31"}',
    '{"issued_on": {"confidence": 0.95}, "valid_until": {"confidence": 0.95}}', 'to_check', null);
  select * into r from client_documents where id = '00000000-0000-0000-0000-0000000000d6';
  if r.expires_on is not null or r.issued_on is not null then
    failures := failures + 1; raise warning 'validity before issue filled the document: % %', r.issued_on, r.expires_on;
  end if;
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d7', '{}', '{}', 'reading', null);
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d7',
    '{"full_name": "A", "id_number": "B1", "expires_on": "2099-05-31"}',
    '{"full_name": {"confidence": 0.9}, "id_number": {"confidence": 0.9}, "expires_on": {"confidence": 0.95}}', 'to_check', null);
  if (select expires_on from client_documents where id = '00000000-0000-0000-0000-0000000000d7') is not null then
    failures := failures + 1; raise warning 'cnib expiry decades away filled the document';
  end if;
  -- The dates already on the document count: an expiry read before the issue date it has (or an
  -- issue date read after the expiry it has) is not filled
  insert into client_documents (id, org_id, client_code, doc_type, file_path, file_name, issued_on, expires_on) values
    ('00000000-0000-0000-0000-0000000000d8', '00000000-0000-0000-0000-00000000000a', 'KE', 'asf', 'x/KE/asf.pdf', 'asf.pdf', '2026-11-20', null),
    ('00000000-0000-0000-0000-0000000000d9', '00000000-0000-0000-0000-00000000000a', 'KF', 'asf', 'x/KF/asf.pdf', 'asf.pdf', null, '2026-11-15');
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d8', '{}', '{}', 'reading', null);
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d8',
    '{"issued_on": "2026-11-02", "valid_until": "2026-11-15"}',
    '{"issued_on": {"confidence": 0.95}, "valid_until": {"confidence": 0.95}}', 'read', null);
  select * into r from client_documents where id = '00000000-0000-0000-0000-0000000000d8';
  if (r.issued_on, r.expires_on) is distinct from ('2026-11-20'::date, null::date) then
    failures := failures + 1; raise warning 'expiry before the stored issue date filled: % %', r.issued_on, r.expires_on;
  end if;
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d9', '{}', '{}', 'reading', null);
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d9',
    '{"issued_on": "2026-11-20"}', '{"issued_on": {"confidence": 0.95}}', 'read', null);
  select * into r from client_documents where id = '00000000-0000-0000-0000-0000000000d9';
  if (r.issued_on, r.expires_on) is distinct from (null::date, '2026-11-15'::date) then
    failures := failures + 1; raise warning 'issue date after the stored expiry filled: % %', r.issued_on, r.expires_on;
  end if;
  -- A late result (or a 'failed' after a result whose answer was lost) changes nothing
  begin
    perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d7', '{}', '{}', 'failed', 'unexpected error');
    failures := failures + 1; raise warning 'late failure overwrote a result';
  exception when object_not_in_prerequisite_state then null;
  end;
  if (select read_status from client_documents where id = '00000000-0000-0000-0000-0000000000d7') is distinct from 'to_check' then
    failures := failures + 1; raise warning 'late failure changed the status';
  end if;
  if failures > 0 then raise exception '% check(s) failed', failures; end if;
end $$;
reset role;

-- ── Corrections by a user ───────────────────────────────────────────────────
set role authenticated;
do $$
declare
  d1 constant uuid := '00000000-0000-0000-0000-0000000000d1';
  p1 constant text := '00000000-0000-0000-0000-00000000000a/KB/rccm-1.pdf';
  p2 constant text := '00000000-0000-0000-0000-00000000000a/KB/rib-1.pdf';
  failures int := 0;
  r record;
  v text;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000e1');
  -- Awa corrects the name (with spaces to clean) and confirms the RCCM number as read
  perform public.correct_kyb_value(d1, 'denomination', '"  KOSSI   BTP SARL "', p1);
  perform public.correct_kyb_value(d1, 'rccm_number', '"BF-OUA-2019-B-1234"', p1);
  select * into r from client_documents where id = d1;
  if r.read_values ->> 'denomination' is distinct from 'KOSSI BTP SARL' or r.read_values ->> 'rccm_number' is distinct from 'BF-OUA-2019-B-1234' then
    failures := failures + 1; raise warning 'correction lost: %', r.read_values;
  end if;
  if (r.read_fields -> 'denomination' ->> 'source', r.read_fields -> 'denomination' ->> 'by_name', r.read_fields -> 'denomination' ->> 'by')
     is distinct from ('user'::text, 'Awa'::text, '00000000-0000-0000-0000-0000000000e1'::text)
     or r.read_fields -> 'denomination' -> 'confidence' is distinct from 'null'::jsonb
     or r.read_fields -> 'rccm_number' ->> 'source' is distinct from 'user' then
    failures := failures + 1; raise warning 'correction stamp: %', r.read_fields;
  end if;
  if r.read_fields -> 'registered_on' ->> 'source' is distinct from 'ocr' or r.read_fields ? 'siege'
     or r.read_status is distinct from 'to_check' then
    failures := failures + 1; raise warning 'other values changed: %', r;
  end if;
  -- An update of read_values is a correction too, cleaned and stamped; other keys are ignored
  update client_documents set read_values = read_values || '{"siege": "Ouaga 2000, secteur 15", "gerant": "X"}' where id = d1;
  select * into r from client_documents where id = d1;
  if r.read_values ->> 'siege' is distinct from 'Ouaga 2000, secteur 15' or r.read_fields -> 'siege' ->> 'source' is distinct from 'user'
     or r.read_values ? 'gerant' or r.read_fields ? 'gerant' then
    failures := failures + 1; raise warning 'direct correction: %', r;
  end if;
  -- Bad values and keys are refused
  begin
    perform public.correct_kyb_value(d1, 'registered_on', '"12/03/2019"', p1);
    failures := failures + 1; raise warning 'bad date accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.correct_kyb_value(d1, 'capital', '"1000000"', p1);
    failures := failures + 1; raise warning 'key of another type accepted';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.correct_kyb_value('00000000-0000-0000-0000-0000000000d2', 'account_last4', '"0123456789"', p2);
    failures := failures + 1; raise warning 'full account number accepted from a user';
  exception when invalid_parameter_value then null;
  end;
  -- nor in the bank's name: not a single digit (« 0123 », « 01 23 », « 01 »)
  foreach v in array array['Coris Bank 01', 'Banque 2', 'Coris Bank 0123 4567 8901', 'Coris Bank 0123', 'Coris Bank 01 23', 'Coris 1-2-3', 'Coris Bank 01/23', E'Coris Bank 01\u00a023'] loop
    begin
      perform public.correct_kyb_value('00000000-0000-0000-0000-0000000000d2', 'bank_name', to_jsonb(v), p2);
      failures := failures + 1; raise warning 'digit accepted in the bank name: %', v;
    exception when invalid_parameter_value then null;
    end;
  end loop;
  if (select read_values ->> 'bank_name' from client_documents where id = '00000000-0000-0000-0000-0000000000d2') is distinct from 'Coris Bank' then
    failures := failures + 1; raise warning 'refused bank name changed the value';
  end if;
  perform public.correct_kyb_value('00000000-0000-0000-0000-0000000000d2', 'account_last4', '"4321"', p2);
  if (select read_values ->> 'account_last4' from client_documents where id = '00000000-0000-0000-0000-0000000000d2') is distinct from '4321' then
    failures := failures + 1; raise warning 'last 4 digits not corrected';
  end if;
  -- « to_check » -> « read » is the one state change a user may make
  update client_documents set read_status = 'read' where id = d1;
  if (select read_status from client_documents where id = d1) is distinct from 'read' then failures := failures + 1; raise warning 'mark as read'; end if;
  update client_documents set read_status = 'to_check' where id = d1;
  if (select read_status from client_documents where id = d1) is distinct from 'read' then failures := failures + 1; raise warning 'read -> to_check by a user'; end if;

  -- A value seen on a file that has been replaced since is not written on the new file
  begin
    perform public.correct_kyb_value(d1, 'siege', '"Bobo"', '00000000-0000-0000-0000-00000000000a/KB/rccm-0.pdf');
    failures := failures + 1; raise warning 'correction of a replaced file written';
  exception when object_not_in_prerequisite_state then
    if sqlerrm is distinct from 'kyb_file_changed' then failures := failures + 1; raise warning 'stale correction: %', sqlerrm; end if;
  end;
  if (select read_values ->> 'siege' from client_documents where id = d1) is distinct from 'Ouaga 2000, secteur 15' then
    failures := failures + 1; raise warning 'stale correction changed the value';
  end if;

  -- Observers and other organisations correct nothing
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
  begin
    perform public.correct_kyb_value(d1, 'siege', '"Bobo"', p1);
    failures := failures + 1; raise warning 'observer corrected';
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000b9');
  begin
    perform public.correct_kyb_value(d1, 'siege', '"Bobo"', p1);
    failures := failures + 1; raise warning 'other organisation corrected';
  exception when no_data_found then null;
  end;
  if failures > 0 then raise exception '% check(s) failed', failures; end if;
end $$;
reset role;

-- ── No correction while the document is being read ─────────────────────────
-- The Worker's result, computed without it, would be written after it. A reading stuck for 3
-- minutes is over: a correction goes through. A correction of an unreadable document keeps it so.
set role service_role;
do $$
begin
  perform pg_temp.as_service();
  perform pg_temp.reading('00000000-0000-0000-0000-0000000000d2');
  update client_documents set read_status = 'unreadable' where id = '00000000-0000-0000-0000-0000000000d4';
end $$;
reset role;
set role authenticated;
do $$
declare
  d2 constant uuid := '00000000-0000-0000-0000-0000000000d2';
  d4 constant uuid := '00000000-0000-0000-0000-0000000000d4';
  p2 constant text := '00000000-0000-0000-0000-00000000000a/KB/rib-1.pdf';
  failures int := 0;
  r record;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000e1');
  begin
    perform public.correct_kyb_value(d2, 'bank_name', '"Ecobank"', p2);
    failures := failures + 1; raise warning 'correction during a reading';
  exception when object_not_in_prerequisite_state then
    if sqlerrm is distinct from 'kyb_reading_in_progress' then failures := failures + 1; raise warning 'refused for another reason: %', sqlerrm; end if;
  end;
  -- nor by a direct update of the values
  begin
    update client_documents set read_values = read_values || '{"bank_name": "Ecobank"}' where id = d2;
    failures := failures + 1; raise warning 'direct correction during a reading';
  exception when object_not_in_prerequisite_state then null;
  end;
  select * into r from client_documents where id = d2;
  if r.read_values ->> 'bank_name' is distinct from 'Coris Bank' or r.read_fields -> 'bank_name' ->> 'source' is distinct from 'ocr'
     or r.read_status is distinct from 'reading' then
    failures := failures + 1; raise warning 'correction during a reading changed the row: %', r;
  end if;
  -- an unreadable document may be corrected; it stays unreadable, the value is the user's
  perform public.correct_kyb_value(d4, 'full_name', '"OUEDRAOGO Awa"', '00000000-0000-0000-0000-00000000000a/KB/cnib-1.jpg');
  select * into r from client_documents where id = d4;
  if r.read_status is distinct from 'unreadable' or r.read_values ->> 'full_name' is distinct from 'OUEDRAOGO Awa'
     or r.read_fields -> 'full_name' ->> 'source' is distinct from 'user' then
    failures := failures + 1; raise warning 'correction of an unreadable document: %', r;
  end if;
  if failures > 0 then raise exception '% check(s) failed', failures; end if;
end $$;
reset role;
set role service_role;
do $$
begin
  perform pg_temp.as_service();
  update client_documents set read_at = now() - interval '4 minutes' where id = '00000000-0000-0000-0000-0000000000d2';
end $$;
reset role;
set role authenticated;
do $$
declare
  d2 constant uuid := '00000000-0000-0000-0000-0000000000d2';
  r record;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000e1');
  perform public.correct_kyb_value(d2, 'bank_name', '"Ecobank"', '00000000-0000-0000-0000-00000000000a/KB/rib-1.pdf');
  select * into r from client_documents where id = d2;
  if r.read_values ->> 'bank_name' is distinct from 'Ecobank' or r.read_fields -> 'bank_name' ->> 'source' is distinct from 'user' then
    raise exception 'correction after a stuck reading refused: %', r;
  end if;
  -- and it ends the stuck reading
  if r.read_status is distinct from 'failed' or r.read_error is distinct from 'superseded' then
    raise exception 'correction did not end the stuck reading: %', r;
  end if;
end $$;
reset role;
set role service_role;
do $$
declare
  d2 constant uuid := '00000000-0000-0000-0000-0000000000d2';
  before_ client_documents;
  after_ client_documents;
  claimed jsonb;
begin
  perform pg_temp.as_service();
  select * into before_ from client_documents where id = d2;
  -- the stuck reading's late result is refused, and changes nothing
  begin
    perform public.apply_kyb_reading(d2, '{"bank_name": "Coris Bank", "account_last4": "8901"}',
                                     '{"bank_name": {"confidence": 0.9}}', 'read', null);
    raise exception 'late result after a correction accepted';
  exception when object_not_in_prerequisite_state then
    if sqlerrm is distinct from 'kyb_not_reading' then raise exception 'refused for another reason: %', sqlerrm; end if;
  end;
  select * into after_ from client_documents where id = d2;
  if after_ is distinct from before_ then
    raise exception 'refused late result changed the row: % -> %', before_, after_;
  end if;
  -- a new reading may start; its claim answers the values as committed, the correction included
  claimed := public.apply_kyb_reading(d2, '{}', '{}', 'reading', null);
  select * into after_ from client_documents where id = d2;
  if claimed is distinct from jsonb_build_object('values', after_.read_values, 'fields', after_.read_fields, 'read_at', after_.read_at)
     or claimed -> 'values' ->> 'bank_name' is distinct from 'Ecobank'
     or claimed -> 'fields' -> 'bank_name' ->> 'source' is distinct from 'user'
     or after_.read_at is not distinct from before_.read_at then
    raise exception 'claim answered %', claimed;
  end if;
  -- the stuck Worker's late result, now that a new reading has started, is still refused (its
  -- claim's read_at is not the row's): its status was computed without the correction
  begin
    perform public.apply_kyb_reading(d2, '{"bank_name": "Coris Bank", "account_last4": "8901"}',
                                     '{"bank_name": {"confidence": 0.9}}', 'read', null, null, before_.read_at);
    raise exception 'late result accepted during a newer reading';
  exception when object_not_in_prerequisite_state then
    if sqlerrm is distinct from 'kyb_not_reading' then raise exception 'refused for another reason: %', sqlerrm; end if;
  end;
  if (select c from client_documents c where id = d2) is distinct from after_ then
    raise exception 'late result during a newer reading changed the row';
  end if;
  -- nor may it mark the newer reading failed
  begin
    perform public.apply_kyb_reading(d2, '{}', '{}', 'failed', 'unexpected error', null, before_.read_at);
    raise exception 'late failure accepted during a newer reading';
  exception when object_not_in_prerequisite_state then
    if sqlerrm is distinct from 'kyb_not_reading' then raise exception 'refused for another reason: %', sqlerrm; end if;
  end;
  -- the final write of the newer reading (its own read_at) answers the values as stored (the corrections kept: both were set by a user)
  claimed := public.apply_kyb_reading(d2, '{"bank_name": "Coris Bank", "account_last4": "8901"}',
                                      '{"bank_name": {"confidence": 0.9}, "account_last4": {"confidence": 0.9}}', 'read', null,
                                      '00000000-0000-0000-0000-00000000000a/KB/rib-1.pdf', (claimed ->> 'read_at')::timestamptz);
  select * into after_ from client_documents where id = d2;
  if claimed is distinct from jsonb_build_object('values', after_.read_values, 'fields', after_.read_fields, 'read_at', after_.read_at)
     or claimed -> 'values' ->> 'bank_name' is distinct from 'Ecobank' or claimed -> 'values' ->> 'account_last4' is distinct from '4321'
     or after_.read_status is distinct from 'read' then
    raise exception 'final write answered % (row %)', claimed, after_;
  end if;
end $$;
reset role;

-- ── A new reading never overwrites a user correction, nor a replaced file ───
set role service_role;
do $$
declare
  d1 constant uuid := '00000000-0000-0000-0000-0000000000d1';
  r record;
begin
  perform pg_temp.as_service();
  update client_documents set read_status = 'failed' where id = d1;
  perform public.apply_kyb_reading(d1, '{}', '{}', 'reading', null);
  perform public.apply_kyb_reading(d1, '{"denomination": "AUTRE", "siege": "Bobo", "forme_juridique": "SA"}',
                                   '{"denomination": {"confidence": 0.99}, "siege": {"confidence": 0.99}, "forme_juridique": {"confidence": 0.99}}',
                                   'read', null, '00000000-0000-0000-0000-00000000000a/KB/rccm-1.pdf');
  select * into r from client_documents where id = d1;
  if r.read_values ->> 'denomination' is distinct from 'KOSSI BTP SARL' or r.read_fields -> 'denomination' ->> 'by_name' is distinct from 'Awa'
     or r.read_values ->> 'siege' is distinct from 'Ouaga 2000, secteur 15' then
    raise exception 'user correction overwritten: %', r.read_values;
  end if;
  if r.read_values ->> 'forme_juridique' is distinct from 'SA' then
    raise exception 'ocr value not updated: %', r.read_values;
  end if;
  -- the Worker read the old file while the new one is being read: nothing is written, the new reading goes on
  perform pg_temp.reading(d1);
  begin
    perform public.apply_kyb_reading(d1, '{"forme_juridique": "SAS"}', '{}', 'read', null, '00000000-0000-0000-0000-00000000000a/KB/rccm-0.pdf');
    raise exception 'reading of a replaced file written';
  exception when object_not_in_prerequisite_state then
    if sqlerrm is distinct from 'kyb_file_changed' then raise exception 'stale file refused for another reason: %', sqlerrm; end if;
  end;
  select * into r from client_documents where id = d1;
  if r.read_status is distinct from 'reading' or r.read_values ->> 'forme_juridique' is distinct from 'SA' then
    raise exception 'reading of a replaced file changed the row: %', r;
  end if;
  update client_documents set read_status = 'read' where id = d1;
end $$;
reset role;

-- ── A new file starts a new reading, and 20261118's rules still hold ────────
set role authenticated;
do $$
declare
  a  constant uuid := '00000000-0000-0000-0000-00000000000a';
  d1 constant uuid := '00000000-0000-0000-0000-0000000000d1';
  failures int := 0;
  r record;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000c1');
  update client_documents set status = 'verified' where id = d1;
  if (select (status, verified_by_name) from client_documents where id = d1) is distinct from ('verified'::text, 'Fatou'::text) then
    failures := failures + 1; raise warning 'accountant check';
  end if;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000e1');
  update client_documents set status = 'rejected' where id = d1;
  if (select status from client_documents where id = d1) is distinct from 'verified' then
    failures := failures + 1; raise warning 'member checked a document';
  end if;
  update client_documents set file_path = a || '/KB/rccm-2.pdf', file_name = 'rccm2.pdf' where id = d1;
  select * into r from client_documents where id = d1;
  if (r.status, r.verified_by_name, r.read_status, r.read_values, r.read_fields, r.read_at, r.read_error, r.uploaded_by_name)
     is distinct from ('pending'::text, null::text, 'pending'::text, '{}'::jsonb, '{}'::jsonb, null::timestamptz, null::text, 'Awa'::text) then
    failures := failures + 1; raise warning 'new file kept the old reading: %', r;
  end if;
  if failures > 0 then raise exception '% check(s) failed', failures; end if;
end $$;
reset role;

-- ── Another type, client or organisation starts a new reading ──────────────
set role authenticated;
do $$
declare
  d7 constant uuid := '00000000-0000-0000-0000-0000000000d7';
  r record;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000e1');
  update client_documents set doc_type = 'cnib-gerant' where id = d7;
  select * into r from client_documents where id = d7;
  if (r.read_status, r.read_values, r.read_fields, r.read_at) is distinct from ('pending'::text, '{}'::jsonb, '{}'::jsonb, null::timestamptz) then
    raise exception 'doc_type change kept the reading: %', r;
  end if;
end $$;
reset role;
set role service_role;
do $$
begin
  perform pg_temp.as_service();
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d7', '{}', '{}', 'reading', null);
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d7', '{"full_name": "A"}', '{"full_name": {"confidence": 0.9}}', 'to_check', null);
end $$;
reset role;
set role authenticated;
do $$
declare
  d7 constant uuid := '00000000-0000-0000-0000-0000000000d7';
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000e1');
  if (select read_status from client_documents where id = d7) is distinct from 'to_check' then
    raise exception 'reading of the new type not written';
  end if;
  update client_documents set client_code = 'KD' where id = d7;
  if (select (read_status, read_values) from client_documents where id = d7) is distinct from ('pending'::text, '{}'::jsonb) then
    raise exception 'client_code change kept the reading';
  end if;
end $$;
reset role;

-- ── Grants ──────────────────────────────────────────────────────────────────
do $$
begin
  if has_function_privilege('authenticated', 'public.apply_kyb_reading(uuid, jsonb, jsonb, text, text, text, timestamptz)', 'execute')
     or has_function_privilege('anon', 'public.apply_kyb_reading(uuid, jsonb, jsonb, text, text, text, timestamptz)', 'execute')
     or not has_function_privilege('service_role', 'public.apply_kyb_reading(uuid, jsonb, jsonb, text, text, text, timestamptz)', 'execute') then
    raise exception 'apply_kyb_reading grants';
  end if;
  if has_function_privilege('anon', 'public.can_request_kyb_reading(uuid)', 'execute')
     or not has_function_privilege('authenticated', 'public.can_request_kyb_reading(uuid)', 'execute') then
    raise exception 'can_request_kyb_reading grants';
  end if;
  if has_function_privilege('anon', 'public.correct_kyb_value(uuid, text, jsonb, text)', 'execute')
     or not has_function_privilege('authenticated', 'public.correct_kyb_value(uuid, text, jsonb, text)', 'execute') then
    raise exception 'correct_kyb_value grants';
  end if;
end $$;
select 'kyb reading' as check, 'ok' as result;
