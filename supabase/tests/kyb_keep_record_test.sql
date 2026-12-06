-- Checks 20261212_kyb_keep_record.sql: « Garder la fiche ». A writer stamps the record's value
-- kept on a value read (read_fields[key].kept, author and time stamped by the database); an
-- observer or another organisation cannot; nothing is written for a replaced file, a value read
-- corrected since, a key the piece does not have (or none), a value never read, or while the piece
-- is being read; the record's value is kept whole; a browser cannot forge the
-- stamp through a plain update; a correction or a new file drops it; and the other rules of
-- stamp_client_document still hold (run_kyb_keep_record.sh also runs kyb_reading_test.sql with
-- this migration applied).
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
  ('00000000-0000-0000-0000-0000000000e1', 'awa@example.invalid', '{"first_name": "Awa"}'),
  ('00000000-0000-0000-0000-0000000000f1', 'obs@example.invalid', '{}'),
  ('00000000-0000-0000-0000-0000000000b9', 'other@example.invalid', '{}');
create table public.organizations (id uuid primary key, name text);
create table public.org_members (org_id uuid, user_id uuid, role text);
insert into public.organizations values ('00000000-0000-0000-0000-00000000000a', 'A'), ('00000000-0000-0000-0000-00000000000b', 'B');
insert into public.org_members values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', 'admin'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000e1', 'member'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000f1', 'observer'),
  ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000b9', 'owner');
create function public.my_org_ids() returns setof uuid language sql stable security definer set search_path = public as
  $$ select org_id from org_members where user_id = auth.uid() $$;
create function public.my_writer_org_ids() returns setof uuid language sql stable security definer set search_path = public as
  $$ select org_id from org_members where user_id = auth.uid() and role in ('owner', 'admin', 'accountant', 'member') $$;
create function public.my_admin_org_ids() returns setof uuid language sql stable security definer set search_path = public as
  $$ select org_id from org_members where user_id = auth.uid() and role in ('owner', 'admin') $$;
-- The clients (20261120: a member may edit only those they are « Responsable » of)
create function public.sees_all_records(p_org uuid) returns boolean language sql stable security definer set search_path = public as
  $$ select exists (select 1 from org_members where org_id = p_org and user_id = auth.uid() and role in ('owner', 'admin', 'accountant', 'observer')) $$;
create table public.clients (org_id uuid, code text, owner_id uuid, primary key (org_id, code));
grant select on public.clients to authenticated;
insert into public.clients values
  ('00000000-0000-0000-0000-00000000000a', 'KB', '00000000-0000-0000-0000-0000000000e1'),
  ('00000000-0000-0000-0000-00000000000a', 'ZZ', '00000000-0000-0000-0000-0000000000a1'),
  ('00000000-0000-0000-0000-00000000000a', 'KC', '00000000-0000-0000-0000-0000000000e1');
create schema storage;
create table storage.buckets (id text primary key, name text, public boolean);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text);
create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
alter table storage.objects enable row level security;
grant usage on schema storage to authenticated;
grant select, insert, delete on storage.objects to authenticated;

\i ../migrations/20261118_client_documents.sql
\i ../migrations/20261211_kyb_reading.sql
\i ../migrations/20261212_kyb_keep_record.sql
-- Twice: safe to run again
\i ../migrations/20261212_kyb_keep_record.sql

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

-- ── Two pieces, read by the Worker ──────────────────────────────────────────
set role authenticated;
do $$
declare
  a constant uuid := '00000000-0000-0000-0000-00000000000a';
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000e1');
  insert into client_documents (id, org_id, client_code, doc_type, file_path, file_name)
  values ('00000000-0000-0000-0000-0000000000d1', a, 'KB', 'rccm', a || '/KB/rccm-1.pdf', 'rccm.pdf'),
         ('00000000-0000-0000-0000-0000000000d2', a, 'KB', 'ifu', a || '/KB/ifu-1.pdf', 'ifu.pdf'),
         ('00000000-0000-0000-0000-0000000000d3', a, 'KB', 'rib', a || '/KB/rib-1.pdf', 'rib.pdf'),
         ('00000000-0000-0000-0000-0000000000d4', a, 'ZZ', 'ifu', a || '/ZZ/ifu-1.pdf', 'ifu.pdf'),
         ('00000000-0000-0000-0000-0000000000d5', a, 'KC', 'ifu', a || '/KC/ifu-1.pdf', 'ifu.pdf');
end $$;
reset role;
set role service_role;
do $$
begin
  perform pg_temp.as_service();
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d1', '{}', '{}', 'reading', null);
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d1',
    '{"denomination": "KOSSI BTP", "rccm_number": "BF-OUA-2019-B-1234"}',
    '{"denomination": {"confidence": 0.95}, "rccm_number": {"confidence": 0.95}}', 'read', null);
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d2', '{}', '{}', 'reading', null);
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d2',
    '{"ifu_number": "00012345B", "regime": "RSI"}', '{"ifu_number": {"confidence": 0.95}, "regime": {"confidence": 0.95}}', 'read', null);
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d3', '{}', '{}', 'reading', null);
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d3',
    '{"bank_name": "Coris Bank", "account_last4": "9012"}', '{"bank_name": {"confidence": 0.95}, "account_last4": {"confidence": 0.95}}', 'read', null);
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d4', '{}', '{}', 'reading', null);
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d4',
    '{"ifu_number": "00099999Z"}', '{"ifu_number": {"confidence": 0.95}}', 'read', null);
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d5', '{}', '{}', 'reading', null);
  perform public.apply_kyb_reading('00000000-0000-0000-0000-0000000000d5',
    '{"ifu_number": "00055555E"}', '{"ifu_number": {"confidence": 0.95}}', 'read', null);
end $$;
reset role;

-- ── A writer keeps the record ───────────────────────────────────────────────
set role authenticated;
do $$
declare
  d1 constant uuid := '00000000-0000-0000-0000-0000000000d1';
  d2 constant uuid := '00000000-0000-0000-0000-0000000000d2';
  p1 constant text := '00000000-0000-0000-0000-00000000000a/KB/rccm-1.pdf';
  p2 constant text := '00000000-0000-0000-0000-00000000000a/KB/ifu-1.pdf';
  failures int := 0;
  r record;
  before jsonb;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000e1');
  select * into r from public.kyb_keep_record(d1, 'rccm_number', '  BF-OUA-2015-B-1201 ', 'BF-OUA-2019-B-1234', p1);
  if r.read_fields -> 'rccm_number' -> 'kept' ->> 'value' is distinct from 'BF-OUA-2015-B-1201'
     or (r.read_fields -> 'rccm_number' -> 'kept' ->> 'by')::uuid is distinct from '00000000-0000-0000-0000-0000000000e1'
     or r.read_fields -> 'rccm_number' -> 'kept' ->> 'by_name' is distinct from 'Awa'
     or r.read_fields -> 'rccm_number' -> 'kept' ->> 'at' is null then
    failures := failures + 1; raise warning 'kept not stamped: %', r.read_fields;
  end if;
  -- the reading is untouched: values, confidence, status
  if r.read_values ->> 'rccm_number' is distinct from 'BF-OUA-2019-B-1234'
     or r.read_fields -> 'rccm_number' ->> 'source' is distinct from 'ocr'
     or (r.read_fields -> 'rccm_number' ->> 'confidence')::numeric is distinct from 0.95
     or r.read_status is distinct from 'read' then
    failures := failures + 1; raise warning 'keeping changed the reading: %', r;
  end if;
  -- the settings it used are cleared: a later update of the same transaction stamps nothing
  if coalesce(current_setting('billio.kyb_keep_key', true), '') <> '' then
    failures := failures + 1; raise warning 'billio.kyb_keep_key left set';
  end if;
  update client_documents set file_name = 'rccm.pdf' where id = d2;
  if (select read_fields -> 'ifu_number' ? 'kept' from client_documents where id = d2) then
    failures := failures + 1; raise warning 'a later update stamped kept';
  end if;

  -- Kept again: the latest decision wins
  perform public.kyb_keep_record(d1, 'rccm_number', 'BF-OUA-2015-B-1202', 'BF-OUA-2019-B-1234', p1);
  if (select read_fields -> 'rccm_number' -> 'kept' ->> 'value' from client_documents where id = d1) is distinct from 'BF-OUA-2015-B-1202' then
    failures := failures + 1; raise warning 'kept not replaced';
  end if;

  -- A long record value is kept whole (the app compares the whole of it); one past the bound is refused, not cut
  perform public.kyb_keep_record(d1, 'rccm_number', repeat('A', 250), 'BF-OUA-2019-B-1234', p1);
  if (select read_fields -> 'rccm_number' -> 'kept' ->> 'value' from client_documents where id = d1) is distinct from repeat('A', 250) then
    failures := failures + 1; raise warning 'long kept value cut';
  end if;
  begin
    perform public.kyb_keep_record(d1, 'rccm_number', repeat('A', 1001), 'BF-OUA-2019-B-1234', p1);
    failures := failures + 1; raise warning 'kept a value past the bound';
  exception when invalid_parameter_value then null;
  end;
  if (select read_fields -> 'rccm_number' -> 'kept' ->> 'value' from client_documents where id = d1) is distinct from repeat('A', 250) then
    failures := failures + 1; raise warning 'a refused keep changed the decision';
  end if;

  -- Bound to the value read the writer looked at: one corrected since (another tab) is refused
  begin
    perform public.kyb_keep_record(d1, 'rccm_number', 'BF-OUA-2015-B-1203', 'BF-OUA-2019-B-9999', p1);
    failures := failures + 1; raise warning 'kept against a value read that changed';
  exception when object_not_in_prerequisite_state then
    if sqlerrm <> 'kyb_value_changed' then failures := failures + 1; raise warning 'value changed: %', sqlerrm; end if;
  end;
  begin
    perform public.kyb_keep_record(d1, 'rccm_number', 'BF-OUA-2015-B-1203', null, p1);
    failures := failures + 1; raise warning 'kept without the value read';
  exception when invalid_parameter_value then null;
  end;
  if (select read_fields -> 'rccm_number' -> 'kept' ->> 'value' from client_documents where id = d1) is distinct from repeat('A', 250) then
    failures := failures + 1; raise warning 'kept on a value read not reviewed';
  end if;

  -- A replaced file, a key of another piece, a value never read, an empty record value
  begin
    perform public.kyb_keep_record(d1, 'rccm_number', 'X', 'BF-OUA-2019-B-1234', 'other.pdf');
    failures := failures + 1; raise warning 'kept on a replaced file';
  exception when object_not_in_prerequisite_state then
    if sqlerrm <> 'kyb_file_changed' then failures := failures + 1; raise warning 'file changed: %', sqlerrm; end if;
  end;
  begin
    perform public.kyb_keep_record(d1, 'ifu_number', 'X', '00012345B', p1);
    failures := failures + 1; raise warning 'kept a key of another piece';
  exception when invalid_parameter_value then null;
  end;
  -- No key: refused, not a success that stores nothing
  begin
    perform public.kyb_keep_record(d1, null, 'X', 'BF-OUA-2019-B-1234', p1);
    failures := failures + 1; raise warning 'kept with no key';
  exception when invalid_parameter_value then null;
  end;
  -- A keepable value whose reading a correction cleared: its metadata is there, its value is not
  perform public.correct_kyb_value('00000000-0000-0000-0000-0000000000d5', 'ifu_number', 'null',
                                   '00000000-0000-0000-0000-00000000000a/KC/ifu-1.pdf');
  select * into r from client_documents where id = '00000000-0000-0000-0000-0000000000d5';
  if jsonb_typeof(r.read_fields -> 'ifu_number') is distinct from 'object' or jsonb_typeof(r.read_values -> 'ifu_number') is distinct from 'null' then
    failures := failures + 1; raise warning 'cleared value fixture: %', r;
  end if;
  begin
    perform public.kyb_keep_record('00000000-0000-0000-0000-0000000000d5', 'ifu_number', '00012345B', '00055555E',
                                   '00000000-0000-0000-0000-00000000000a/KC/ifu-1.pdf');
    failures := failures + 1; raise warning 'kept a value never read';
  exception when invalid_parameter_value then null;
  end;
  if (select read_fields -> 'ifu_number' ? 'kept' from client_documents where id = '00000000-0000-0000-0000-0000000000d5') then
    failures := failures + 1; raise warning 'kept stamped on a value never read';
  end if;
  begin
    perform public.kyb_keep_record(d2, 'ifu_number', '   ', '00012345B', p2);
    failures := failures + 1; raise warning 'kept an empty record value';
  exception when invalid_parameter_value then null;
  end;

  -- Never on a RIB: a kept value is free text, and of an account only the last 4 digits may be stored
  begin
    perform public.kyb_keep_record('00000000-0000-0000-0000-0000000000d3', 'account_last4', 'BF12 3456 7890 1234 5678 9012', '9012',
                                   '00000000-0000-0000-0000-00000000000a/KB/rib-1.pdf');
    failures := failures + 1; raise warning 'kept a full account number';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.kyb_keep_record('00000000-0000-0000-0000-0000000000d3', 'bank_name', 'Coris Bank 0123 4567 8901', 'Coris Bank',
                                   '00000000-0000-0000-0000-00000000000a/KB/rib-1.pdf');
    failures := failures + 1; raise warning 'kept on the bank name';
  exception when invalid_parameter_value then null;
  end;
  -- …nor through the trigger's settings
  begin
    perform set_config('billio.kyb_keep_key', 'account_last4', true);
    perform set_config('billio.kyb_keep_value', 'BF12 3456 7890 1234 5678 9012', true);
    update client_documents set read_fields = read_fields where id = '00000000-0000-0000-0000-0000000000d3';
    failures := failures + 1; raise warning 'trigger kept a full account number';
  exception when invalid_parameter_value then null;
  end;
  perform set_config('billio.kyb_keep_key', '', true);
  perform set_config('billio.kyb_keep_value', '', true);
  if exists (select 1 from client_documents where id = '00000000-0000-0000-0000-0000000000d3'
              and (read_fields -> 'account_last4' ? 'kept' or read_fields -> 'bank_name' ? 'kept')) then
    failures := failures + 1; raise warning 'RIB kept';
  end if;

  -- A member may not keep on a client they are not « Responsable » of (they may not edit its record)
  begin
    perform public.kyb_keep_record('00000000-0000-0000-0000-0000000000d4', 'ifu_number', '00011111A', '00099999Z',
                                   '00000000-0000-0000-0000-00000000000a/ZZ/ifu-1.pdf');
    failures := failures + 1; raise warning 'member kept on a client of someone else';
  exception when insufficient_privilege then
    if sqlerrm <> 'kyb_not_allowed' then failures := failures + 1; raise warning 'not owner: %', sqlerrm; end if;
  end;
  if (select read_fields -> 'ifu_number' ? 'kept' from client_documents where id = '00000000-0000-0000-0000-0000000000d4') then
    failures := failures + 1; raise warning 'kept on a client of someone else';
  end if;

  -- A browser cannot forge the stamp: read_fields is the database's
  before := (select read_fields from client_documents where id = d2);
  update client_documents
     set read_fields = jsonb_set(read_fields, '{ifu_number,kept}', '{"value": "X", "by_name": "Forged", "at": "2000-01-01"}')
   where id = d2;
  if (select read_fields from client_documents where id = d2) is distinct from before then
    failures := failures + 1; raise warning 'kept forged by an update';
  end if;
  -- …nor its author through the settings: they only carry the value, the trigger stamps who and when
  perform set_config('billio.kyb_keep_key', 'ifu_number', true);
  perform set_config('billio.kyb_keep_value', '00012345A', true);
  perform set_config('billio.kyb_keep_read', '00012345B', true);
  update client_documents
     set read_fields = jsonb_set(read_fields, '{ifu_number,kept}', '{"value": "Y", "by_name": "Forged"}')
   where id = d2;
  perform set_config('billio.kyb_keep_key', '', true);
  perform set_config('billio.kyb_keep_value', '', true);
  perform set_config('billio.kyb_keep_read', '', true);
  select * into r from client_documents where id = d2;
  if r.read_fields -> 'ifu_number' -> 'kept' ->> 'by_name' is distinct from 'Awa'
     or r.read_fields -> 'ifu_number' -> 'kept' ->> 'value' is distinct from '00012345A' then
    failures := failures + 1; raise warning 'kept author forged: %', r.read_fields;
  end if;

  -- Not while the piece is being read
  execute 'set local role service_role';
  perform pg_temp.as_service();
  update client_documents set read_status = 'reading', read_at = now() where id = d2;
  execute 'set local role authenticated';
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000e1');
  begin
    perform public.kyb_keep_record(d2, 'regime', 'RNI', 'RSI', p2);
    failures := failures + 1; raise warning 'kept during a reading';
  exception when object_not_in_prerequisite_state then
    if sqlerrm <> 'kyb_reading_in_progress' then failures := failures + 1; raise warning 'reading: %', sqlerrm; end if;
  end;
  if (select read_status from client_documents where id = d2) is distinct from 'reading' then
    failures := failures + 1; raise warning 'reading state changed';
  end if;
  execute 'set local role service_role';
  perform pg_temp.as_service();
  update client_documents set read_status = 'read' where id = d2;
  execute 'set local role authenticated';
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000e1');

  -- A user correction of the value read drops the decision taken on the value before
  perform public.kyb_keep_record(d2, 'regime', 'RNI', 'RSI', p2);
  perform public.correct_kyb_value(d2, 'regime', '"RNI"', p2);
  select * into r from client_documents where id = d2;
  if r.read_fields -> 'regime' ? 'kept' or r.read_fields -> 'regime' ->> 'source' is distinct from 'user'
     or r.read_fields -> 'ifu_number' -> 'kept' ->> 'value' is distinct from '00012345A' then
    failures := failures + 1; raise warning 'correction and kept: %', r.read_fields;
  end if;

  -- An observer may not keep; nor another organisation (RLS hides the piece)
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000f1');
  begin
    perform public.kyb_keep_record(d1, 'denomination', 'Kossi', 'KOSSI BTP', p1);
    failures := failures + 1; raise warning 'observer kept the record';
  exception when insufficient_privilege then null;
  end;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000b9');
  begin
    perform public.kyb_keep_record(d1, 'denomination', 'Kossi', 'KOSSI BTP', p1);
    failures := failures + 1; raise warning 'another organisation kept the record';
  exception when no_data_found then null;
  end;
  if (select read_fields -> 'denomination' ? 'kept' from client_documents where id = d1) then
    failures := failures + 1; raise warning 'denomination kept by someone not allowed';
  end if;

  -- An admin may; a new file clears every decision with the reading
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  perform public.kyb_keep_record(d1, 'denomination', 'Kossi', 'KOSSI BTP', p1);
  if (select read_fields -> 'denomination' -> 'kept' ->> 'by_name' from client_documents where id = d1) is distinct from 'Issa' then
    failures := failures + 1; raise warning 'admin could not keep';
  end if;
  -- …on any client of the organisation
  perform public.kyb_keep_record('00000000-0000-0000-0000-0000000000d4', 'ifu_number', '00011111A', '00099999Z',
                                 '00000000-0000-0000-0000-00000000000a/ZZ/ifu-1.pdf');
  if (select read_fields -> 'ifu_number' -> 'kept' ->> 'value' from client_documents where id = '00000000-0000-0000-0000-0000000000d4') is distinct from '00011111A' then
    failures := failures + 1; raise warning 'admin could not keep on another member''s client';
  end if;
  update client_documents set file_path = '00000000-0000-0000-0000-00000000000a/KB/rccm-2.pdf' where id = d1;
  select * into r from client_documents where id = d1;
  if (r.read_fields, r.read_values, r.read_status) is distinct from ('{}'::jsonb, '{}'::jsonb, 'pending'::text) then
    failures := failures + 1; raise warning 'new file kept the decisions: %', r;
  end if;
  if failures > 0 then raise exception '% check(s) failed', failures; end if;
end $$;
reset role;

-- ── The Worker's path and anonymous callers ─────────────────────────────────
-- The service role writes no stamp through the trigger (it has no user); kyb_keep_record needs one
set role service_role;
do $$
begin
  perform pg_temp.as_service();
  begin
    perform public.kyb_keep_record('00000000-0000-0000-0000-0000000000d2', 'regime', 'RNI', 'RSI',
                                   '00000000-0000-0000-0000-00000000000a/KB/ifu-1.pdf');
    raise exception 'service role kept a record without a user';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- ── Grants ──────────────────────────────────────────────────────────────────
do $$
begin
  if has_function_privilege('anon', 'public.kyb_keep_record(uuid, text, text, text, text)', 'execute')
     or not has_function_privilege('authenticated', 'public.kyb_keep_record(uuid, text, text, text, text)', 'execute') then
    raise exception 'kyb_keep_record grants';
  end if;
end $$;
select 'kyb keep record' as check, 'ok' as result;
