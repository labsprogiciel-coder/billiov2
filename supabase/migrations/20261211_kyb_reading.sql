-- Automatic reading of the clients' KYB documents (client_documents, 20261118), the same
-- way as the Coffre reads its documents (20261209_document_vault.sql).
--
-- Each document gives a few values, by type (worker/kyb-rules.ts, KYB_FIELDS):
--   rccm         denomination, forme_juridique, rccm_number, registered_on, siege
--   statuts      capital, gerant
--   ifu          ifu_number, regime, division_fiscale
--   asf, cnss    issued_on, valid_until
--   cnib, cnib-gerant  full_name, id_number, expires_on
--   rib          bank_name, account_last4
-- They are stored in read_values; read_fields says, per value, where it comes from:
--   {"source": "ocr"|"user", "confidence", "p_null", "by", "by_name", "at"}.
--
-- PRIVACY: of a bank account, only the LAST 4 DIGITS are ever stored (account_last4). The
-- Worker cuts the number it reads before writing; the database refuses anything but 4 digits,
-- from the Worker as from a user.
--
-- The reading is written by the Worker with the service role only (apply_kyb_reading), so a
-- browser can never forge a confidence or a reading state: for a signed-in user, the trigger
-- keeps the reading columns as they were, except the values the user corrects, which become
-- « source: user », stamped by the database, and are never overwritten by a later reading
-- (correct_kyb_value, or an update of read_values). A new file starts a new reading: its values
-- are cleared and the document is « pending » again.
--
-- Who can do what: the writers of the organisation (owner, admin, accountant, member) have a
-- document read (can_request_kyb_reading) and correct the values; observers only read.
-- Redefines stamp_client_document (20261118) with all its rules. Safe to run more than once.

-- ── Columns ─────────────────────────────────────────────────────────────────
alter table public.client_documents
  add column if not exists read_status text not null default 'pending'
    check (read_status in ('pending', 'reading', 'read', 'to_check', 'unreadable', 'failed')),
  add column if not exists read_at     timestamptz,
  add column if not exists read_error  text,
  add column if not exists read_values jsonb not null default '{}'::jsonb,
  add column if not exists read_fields jsonb not null default '{}'::jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'client_documents_read_objects'
                                                and conrelid = 'public.client_documents'::regclass) then
    alter table public.client_documents add constraint client_documents_read_objects
      check (jsonb_typeof(read_values) = 'object' and jsonb_typeof(read_fields) = 'object');
  end if;
  -- Never a full account number: 4 digits or nothing
  if not exists (select 1 from pg_constraint where conname = 'client_documents_account_last4_only'
                                                and conrelid = 'public.client_documents'::regclass) then
    alter table public.client_documents add constraint client_documents_account_last4_only
      check (coalesce(read_values ->> 'account_last4', '') ~ '^([0-9]{4})?$');
  end if;
end $$;

-- ── The values of each type, and how a value is cleaned ─────────────────────
create or replace function public.kyb_field_keys(p_doc_type text)
returns text[]
language sql immutable
set search_path = public
as $$
  select case p_doc_type
    when 'rccm'        then array['denomination', 'forme_juridique', 'rccm_number', 'registered_on', 'siege']
    when 'statuts'     then array['capital', 'gerant']
    when 'ifu'         then array['ifu_number', 'regime', 'division_fiscale']
    when 'asf'         then array['issued_on', 'valid_until']
    when 'cnss'        then array['issued_on', 'valid_until']
    when 'cnib'        then array['full_name', 'id_number', 'expires_on']
    when 'cnib-gerant' then array['full_name', 'id_number', 'expires_on']
    when 'rib'         then array['bank_name', 'account_last4']
    else array[]::text[]
  end;
$$;
grant execute on function public.kyb_field_keys(text) to authenticated;

-- A value as stored (JSON null when empty); raises kyb_invalid_value (22023) when the value
-- cannot be right: a date that is not YYYY-MM-DD, a capital that is not a whole number, an
-- account that is not exactly 4 digits, a bank name with any digit in it (« Coris Bank 01 »: it may carry part of the account
-- number, of which only the last 4 digits are ever kept; no bank of Burkina Faso has one in
-- its name; worker/kyb-rules.ts, isValidBankName, applies the same rule, and the Worker cuts
-- such a run out of the name it reads before writing it).
create or replace function public.kyb_clean_value(p_key text, p_value jsonb)
returns jsonb
language plpgsql immutable
set search_path = public
as $$
declare
  v text;
begin
  if p_value is null or jsonb_typeof(p_value) = 'null' then
    return 'null'::jsonb;
  end if;
  if jsonb_typeof(p_value) not in ('string', 'number') then
    raise exception 'kyb_invalid_value' using errcode = '22023', detail = p_key;
  end if;
  v := btrim(regexp_replace(p_value #>> '{}', '\s+', ' ', 'g'));
  if v = '' then
    return 'null'::jsonb;
  end if;
  if p_key in ('registered_on', 'issued_on', 'valid_until', 'expires_on') then
    if v !~ '^\d{4}-\d{2}-\d{2}$' then
      raise exception 'kyb_invalid_value' using errcode = '22023', detail = p_key;
    end if;
    begin
      return to_jsonb(v::date::text);
    exception when invalid_datetime_format or datetime_field_overflow then
      raise exception 'kyb_invalid_value' using errcode = '22023', detail = p_key;
    end;
  elsif p_key = 'capital' then
    if v !~ '^\d{1,15}$' then
      raise exception 'kyb_invalid_value' using errcode = '22023', detail = p_key;
    end if;
    return to_jsonb(v::bigint);
  elsif p_key = 'account_last4' then
    if v !~ '^\d{4}$' then
      raise exception 'kyb_invalid_value' using errcode = '22023', detail = p_key;
    end if;
    return to_jsonb(v);
  elsif p_key = 'ifu_number' then
    return to_jsonb(upper(regexp_replace(v, '[^0-9A-Za-z]', '', 'g')));
  elsif p_key = 'bank_name' then
    if v ~ '[[:digit:]]' then
      raise exception 'kyb_invalid_value' using errcode = '22023', detail = p_key;
    end if;
  end if;
  return to_jsonb(left(v, 200));
end;
$$;
grant execute on function public.kyb_clean_value(text, jsonb) to authenticated;

-- ── Stamps, the checking rule and the reading rules ─────────────────────────
-- 20261118's rules, unchanged, plus the reading: a new file (insert, or another file_path)
-- clears it; for a signed-in user, the reading state is the database's (except « to_check »
-- -> « read », the user checked it) and each value the user changes in read_values is cleaned
-- and stamped « source: user ». The service role (the Worker, no user) writes the reading
-- through apply_kyb_reading.
create or replace function public.stamp_client_document()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_can_check boolean := v_uid is null
    or exists (select 1 from public.org_members m where m.org_id = new.org_id and m.user_id = v_uid and m.role in ('owner', 'admin', 'accountant'));
  v_service boolean := v_uid is null and coalesce(auth.role(), '') not in ('authenticated', 'anon');
  v_values  jsonb;
  v_fields  jsonb;
  v_stamp   jsonb;
  v_confirm text := nullif(current_setting('billio.kyb_correct_key', true), '');
  v_ended   boolean := false;
  k text;
begin
  if tg_op = 'INSERT' or new.file_path is distinct from old.file_path then
    -- A new file: to check again, uploaded by the caller, not read yet
    new.status := 'pending';
    new.verified_by := null; new.verified_by_name := null; new.verified_at := null;
    if v_uid is not null or tg_op = 'INSERT' then
      new.uploaded_by := coalesce(v_uid, new.uploaded_by);
    end if;
    new.uploaded_by_name := case when new.uploaded_by is null then null else public.member_display_name(new.uploaded_by) end;
    new.uploaded_at := now();
    new.read_status := 'pending';
    new.read_values := '{}'::jsonb;
    new.read_fields := '{}'::jsonb;
    new.read_at := null;
    new.read_error := null;
    return new;
  end if;

  -- Same file. Who uploaded never changes (but a deleted account clears it)
  if not (new.uploaded_by is null and old.uploaded_by is not null
          and not exists (select 1 from auth.users u where u.id = old.uploaded_by)) then
    new.uploaded_by := old.uploaded_by;
  end if;
  new.uploaded_by_name := old.uploaded_by_name;
  new.uploaded_at := old.uploaded_at;

  if new.status is distinct from old.status and v_can_check then
    -- Checked (or sent back) now, by the caller
    if new.status = 'pending' then
      new.verified_by := null; new.verified_by_name := null; new.verified_at := null;
    else
      new.verified_by := v_uid;
      new.verified_by_name := case when v_uid is null then null else public.member_display_name(v_uid) end;
      new.verified_at := now();
    end if;
  else
    -- Only those who check may change the status; the stamps are the database's
    new.status := old.status;
    if not (new.verified_by is null and old.verified_by is not null
            and not exists (select 1 from auth.users u where u.id = old.verified_by)) then
      new.verified_by := old.verified_by;
    end if;
    new.verified_by_name := old.verified_by_name;
    new.verified_at := old.verified_at;
  end if;

  if new.doc_type is distinct from old.doc_type or new.client_code is distinct from old.client_code
     or new.org_id is distinct from old.org_id then
    -- Another kind of document, client or organisation: the reading no longer describes it
    -- (nor may it be carried over to another client); read it again
    new.read_status := 'pending';
    new.read_values := '{}'::jsonb;
    new.read_fields := '{}'::jsonb;
    new.read_at := null;
    new.read_error := null;
  elsif not v_service then
    -- The reading is the database's: only the values the user corrects change, stamped here
    v_values := old.read_values;
    v_fields := old.read_fields;
    if jsonb_typeof(new.read_values) = 'object'
       and (new.read_values is distinct from old.read_values or v_confirm is not null) then
      -- Not while the Worker reads the document: its result, computed without the correction,
      -- would be written after it (the same 3 minutes as apply_kyb_reading: a reading stuck
      -- longer is over). The row is locked here, so a reading that starts now waits for this one.
      if old.read_status = 'reading' and (old.read_at is null or old.read_at > now() - interval '3 minutes') then
        raise exception 'kyb_reading_in_progress' using errcode = '55000';
      end if;
      v_stamp := jsonb_build_object('source', 'user', 'confidence', null, 'p_null', null, 'by', v_uid,
                                    'by_name', case when v_uid is null then null else public.member_display_name(v_uid) end,
                                    'at', now());
      foreach k in array coalesce(public.kyb_field_keys(new.doc_type), array[]::text[]) loop
        continue when (new.read_values -> k) is not distinct from (old.read_values -> k)
                      and k is distinct from v_confirm;
        v_values := v_values || jsonb_build_object(k, public.kyb_clean_value(k, new.read_values -> k));
        v_fields := v_fields || jsonb_build_object(k, v_stamp);
        -- A correction of a document whose reading is stuck (3 minutes, checked above) ends that
        -- reading: its late result is then refused (kyb_not_reading), since it was computed
        -- without the correction and its status could disagree with the values stored.
        v_ended := old.read_status = 'reading';
      end loop;
    end if;
    new.read_values := v_values;
    new.read_fields := v_fields;
    if v_ended then
      new.read_status := 'failed';
      new.read_error := 'superseded';
    else
      if not (old.read_status = 'to_check' and new.read_status = 'read') then
        new.read_status := old.read_status;
      end if;
      new.read_error := old.read_error;
    end if;
    new.read_at := old.read_at;
  end if;
  return new;
end;
$$;

drop trigger if exists client_document_stamps on public.client_documents;
create trigger client_document_stamps
  before insert or update on public.client_documents
  for each row execute function public.stamp_client_document();

-- ── A user corrects (or confirms) one value ─────────────────────────────────
-- As the caller (RLS applies: writers only). The trigger cleans the value and stamps it
-- « source: user », even when it is the value read (the user confirms it).
-- p_file_path: the file the user looked at; when the document's file has been replaced since,
-- nothing is written (kyb_file_changed): the value belongs to the old file. Nor while the
-- document is being read (kyb_reading_in_progress, until the reading is 3 minutes old): the
-- Worker's result would not count the correction. A correction of a reading stuck longer ends
-- it (the trigger, on the locked row: 'failed', read_error 'superseded'), so the stuck Worker's
-- late result is refused. Otherwise the reading state is kept as it is (a correction of an
-- 'unreadable' document leaves it so; the app shows the values a user set).
drop function if exists public.correct_kyb_value(uuid, text, jsonb);
create or replace function public.correct_kyb_value(p_id uuid, p_key text, p_value jsonb, p_file_path text)
returns public.client_documents
language plpgsql
security invoker
set search_path = public
as $$
declare
  d public.client_documents;
begin
  select * into d from public.client_documents where id = p_id;
  if not found then
    raise exception 'kyb_not_found' using errcode = 'P0002';
  end if;
  if d.file_path is distinct from p_file_path then
    raise exception 'kyb_file_changed' using errcode = '55000';
  end if;
  if not (p_key = any (public.kyb_field_keys(d.doc_type))) then
    raise exception 'kyb_invalid_key' using errcode = '22023', detail = coalesce(p_key, 'null');
  end if;
  -- Not while the document is being read (the trigger checks it again on the locked row)
  if d.read_status = 'reading' and (d.read_at is null or d.read_at > now() - interval '3 minutes') then
    raise exception 'kyb_reading_in_progress' using errcode = '55000';
  end if;
  perform set_config('billio.kyb_correct_key', p_key, true);
  update public.client_documents
     set read_values = read_values || jsonb_build_object(p_key, coalesce(p_value, 'null'::jsonb))
   where id = p_id and file_path = p_file_path
  returning * into d;
  if not found then
    -- the file was replaced just now, or RLS: the caller reads the document but may not change it (an observer)
    if exists (select 1 from public.client_documents where id = p_id and file_path is distinct from p_file_path) then
      raise exception 'kyb_file_changed' using errcode = '55000';
    end if;
    raise exception 'kyb_not_allowed' using errcode = '42501';
  end if;
  perform set_config('billio.kyb_correct_key', '', true);
  return d;
end;
$$;
revoke all on function public.correct_kyb_value(uuid, text, jsonb, text) from public, anon;
grant execute on function public.correct_kyb_value(uuid, text, jsonb, text) to authenticated;

-- ── The automatic reading, written by the Worker (service role only) ────────
-- p_values: the values read, by key; p_fields: {key: {confidence, p_null}}. Only the keys of
-- the document's type are taken; a value the database cannot take is left empty; a value the
-- user corrected (read_fields->key->>'source' = 'user') is never overwritten.
-- 'reading' starts a reading: only on a document not read yet (pending, failed, unreadable)
-- or whose reading has been stuck for 3 minutes; the row lock makes two requests start one.
-- A result (read, to_check, unreadable, failed) is written only while the document is
-- 'reading' (kyb_not_reading): a late result never undoes a user's check or a newer reading.
-- p_file_path: the file the Worker read; when the document's file has been replaced since,
-- nothing is written (kyb_file_changed). The dates of the document (issued_on, expires_on)
-- are filled from the reading only when they are empty, only with a date read with
-- confidence (0.8, CONFIDENCE_MIN) or confirmed by a user, and only when it is plausible
-- (the same rules as kybCrossChecks: issued between 2000 and today, valid until no earlier
-- than 2000 nor later than 15 years from today, and not before the issue date, whether that
-- date is the one read or the one the document already has).
-- p_reading_at: the read_at the Worker's claim answered; a result is then written only while
-- the document is still in that same reading (kyb_not_reading otherwise): a reading a user's
-- correction ended, then started again, belongs to the new claim, not to the stuck Worker.
-- Returns the row's values as stored, under the row lock: {"values": read_values, "fields":
-- read_fields, "read_at": read_at}. For the 'reading' claim, they carry every correction
-- committed before it (none can come during the reading), so the Worker computes the status of
-- its result with them.
drop function if exists public.apply_kyb_reading(uuid, jsonb, jsonb, text, text, text);
drop function if exists public.apply_kyb_reading(uuid, jsonb, jsonb, text, text, text, timestamptz);
create function public.apply_kyb_reading(
  p_id uuid, p_values jsonb, p_fields jsonb, p_status text, p_error text, p_file_path text default null,
  p_reading_at timestamptz default null)
returns jsonb
language plpgsql
security definer
set search_path = public
set row_security = off
as $$
declare
  d         public.client_documents%rowtype;
  k         text;
  v_values  jsonb := coalesce(p_values, '{}'::jsonb);
  v_new     jsonb := coalesce(p_fields, '{}'::jsonb);
  v_read    jsonb;
  v_fields  jsonb;
  v_val     jsonb;
  v_issued  date;
  v_expires date;
  v_until   date;
  v_at      timestamptz;
  v_from    date;
  v_to      date;
begin
  if p_status is null or p_status not in ('reading', 'read', 'to_check', 'unreadable', 'failed') then
    raise exception 'invalid_read_status' using errcode = '22023', detail = coalesce(p_status, 'null');
  end if;
  if jsonb_typeof(v_values) <> 'object' or jsonb_typeof(v_new) <> 'object' then
    raise exception 'invalid_reading' using errcode = '22023';
  end if;
  select * into d from public.client_documents where id = p_id for update;
  if not found then
    raise exception 'kyb_not_found' using errcode = 'P0002';
  end if;
  if p_file_path is not null and p_file_path is distinct from d.file_path then
    raise exception 'kyb_file_changed' using errcode = '55000';
  end if;
  if p_status = 'reading'
     and (d.read_status in ('read', 'to_check')
          or (d.read_status = 'reading' and (d.read_at is null or d.read_at > now() - interval '3 minutes'))) then
    raise exception 'kyb_not_rereadable' using errcode = '55000', detail = d.read_status;
  end if;
  if p_status <> 'reading' and (d.read_status <> 'reading'
                                 or (p_reading_at is not null and d.read_at is distinct from p_reading_at)) then
    raise exception 'kyb_not_reading' using errcode = '55000', detail = d.read_status;
  end if;
  v_read   := d.read_values;
  v_fields := d.read_fields;

  foreach k in array public.kyb_field_keys(d.doc_type) loop
    continue when coalesce(v_fields -> k ->> 'source', '') = 'user';
    if v_values ? k then
      begin
        v_val := public.kyb_clean_value(k, v_values -> k);
      exception when invalid_parameter_value then
        -- A value the database cannot take is left empty
        v_val := 'null'::jsonb;
      end;
      v_read := v_read || jsonb_build_object(k, v_val);
    end if;
    if jsonb_typeof(v_new -> k) = 'object' then
      v_fields := v_fields || jsonb_build_object(k, jsonb_build_object(
        'source', 'ocr',
        'confidence', case when jsonb_typeof(v_new -> k -> 'confidence') = 'number' then v_new -> k -> 'confidence' else 'null'::jsonb end,
        'p_null', case when jsonb_typeof(v_new -> k -> 'p_null') = 'number' then v_new -> k -> 'p_null' else 'null'::jsonb end,
        'by', null, 'by_name', null, 'at', now()));
    end if;
  end loop;

  -- The document's own dates, when nobody entered them
  if p_status in ('read', 'to_check') then
    if d.doc_type in ('asf', 'cnss') then
      if public.kyb_trusted_date(v_read, v_fields, 'issued_on') then
        v_issued := (v_read ->> 'issued_on')::date;
        if v_issued < date '2000-01-01' or v_issued > current_date then
          v_issued := null;
        end if;
      end if;
      if public.kyb_trusted_date(v_read, v_fields, 'valid_until') then
        v_until := (v_read ->> 'valid_until')::date;
        if v_until < coalesce(v_issued, d.issued_on) then
          -- before the issue date: one of the two is misread, neither is taken
          v_issued := null;
        elsif v_until >= date '2000-01-01' and v_until <= current_date + interval '15 years' then
          v_expires := v_until;
        end if;
      end if;
    elsif d.doc_type in ('cnib', 'cnib-gerant') then
      if public.kyb_trusted_date(v_read, v_fields, 'expires_on') then
        v_expires := (v_read ->> 'expires_on')::date;
        if v_expires < date '2000-01-01' or v_expires > current_date + interval '15 years' then
          v_expires := null;
        end if;
      end if;
    end if;
    -- the dates as they will be stored (those already there win): an expiry before the issue
    -- date means one of them is wrong, so neither empty one is filled
    v_from := coalesce(d.issued_on, v_issued);
    v_to   := coalesce(d.expires_on, v_expires);
    if v_from is not null and v_to is not null and v_to < v_from then
      v_issued := null;
      v_expires := null;
    end if;
  end if;

  update public.client_documents
     set read_values = v_read, read_fields = v_fields,
         read_status = p_status, read_at = now(), read_error = p_error,
         issued_on = coalesce(d.issued_on, v_issued), expires_on = coalesce(d.expires_on, v_expires)
   where id = p_id
  returning read_values, read_fields, read_at into v_read, v_fields, v_at;
  return jsonb_build_object('values', v_read, 'fields', v_fields, 'read_at', v_at);
end;
$$;

-- A date of the reading good enough to fill the document's own: read with a confidence of
-- at least 0.8 (CONFIDENCE_MIN), or set by a user.
create or replace function public.kyb_trusted_date(p_values jsonb, p_fields jsonb, p_key text)
returns boolean
language sql immutable
set search_path = public
as $$
  select jsonb_typeof(p_values -> p_key) = 'string'
     and (p_values ->> p_key) ~ '^\d{4}-\d{2}-\d{2}$'
     and (p_fields -> p_key ->> 'source' = 'user'
          or (jsonb_typeof(p_fields -> p_key -> 'confidence') = 'number'
              and (p_fields -> p_key ->> 'confidence')::numeric >= 0.8));
$$;
revoke all on function public.kyb_trusted_date(jsonb, jsonb, text) from public, anon, authenticated;

revoke all on function public.apply_kyb_reading(uuid, jsonb, jsonb, text, text, text, timestamptz) from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.apply_kyb_reading(uuid, jsonb, jsonb, text, text, text, timestamptz) to service_role;
  end if;
end $$;

-- Whether the signed-in user may have a document read (the Worker asks, with the user's token):
-- a writer of the organisation (observers only read).
create or replace function public.can_request_kyb_reading(p_id uuid)
returns boolean
language sql stable security definer
set search_path = public
set row_security = off
as $$
  select exists (
    select 1 from public.client_documents d
     where d.id = p_id
       and d.org_id in (select public.my_writer_org_ids()));
$$;
revoke all on function public.can_request_kyb_reading(uuid) from public, anon;
grant execute on function public.can_request_kyb_reading(uuid) to authenticated;

-- The « kyb » bucket takes what the app sends (kybFileError): PDF, JPEG or PNG of 10 MB at most,
-- so the Worker never has a larger file to download (worker/kyb.ts also stops at 10 MB)
do $$
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'storage' and table_name = 'buckets' and column_name = 'file_size_limit')
     and exists (select 1 from information_schema.columns
              where table_schema = 'storage' and table_name = 'buckets' and column_name = 'allowed_mime_types') then
    update storage.buckets
       set file_size_limit = 10485760, allowed_mime_types = array['application/pdf', 'image/jpeg', 'image/png']
     where id = 'kyb';
  end if;
end $$;

-- Live updates in the app (the reading finishes in the background)
do $$
begin
  alter publication supabase_realtime add table public.client_documents;
exception when others then null;
end $$;
