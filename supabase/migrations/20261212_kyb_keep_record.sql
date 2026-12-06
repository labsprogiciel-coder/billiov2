-- « Garder la fiche » on a client record: when a value read on a KYB piece differs from the
-- client's record (IFU, RCCM, name, regime, tax office), a writer may decide the record is right.
-- The decision is shared by the team: it is stamped on the piece, in read_fields[key].kept =
--   {"value": the record's value kept, "by", "by_name", "at"}
-- on the value read the writer looked at (a value corrected meanwhile in another tab is refused:
-- kyb_value_changed), and the app hides the difference while the record still holds that value. A new file clears
-- read_fields (20261211), so the decision never outlives the file it was taken on; a user
-- correction of the value read (correct_kyb_value) or a new reading of it replaces the value's
-- metadata, kept included: the decision was about the value read before.
--
-- kyb_keep_record runs as the caller (RLS applies: writers only, as correct_kyb_value). It goes
-- through stamp_client_document, redefined here with all of 20261211's rules (a browser cannot
-- forge a reading or a confidence; a user correction is cleaned and stamped by the database;
-- nothing is written while the piece is being read; a new file starts a new reading) plus one:
-- the « kept » stamp, whose author and time are the database's, never the browser's.
-- Safe to run more than once.

-- The values read a record may be kept against: those the client record holds (name, RCCM, IFU, regime, tax
-- office). Never the RIB's (bank_name, account_last4): a « kept » value is free text, and of an account only the
-- last 4 digits may ever be stored.
create or replace function public.kyb_keepable_keys()
returns text[]
language sql immutable
set search_path = public
as $$
  select array['denomination', 'rccm_number', 'ifu_number', 'regime', 'division_fiscale'];
$$;
grant execute on function public.kyb_keepable_keys() to authenticated;

-- ── Stamps, the checking rule, the reading rules and the « kept » stamp ─────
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
  v_keep    text := nullif(current_setting('billio.kyb_keep_key', true), '');
  v_kept    text := nullif(btrim(regexp_replace(coalesce(current_setting('billio.kyb_keep_value', true), ''), '\s+', ' ', 'g')), '');
  v_kept_on text := nullif(current_setting('billio.kyb_keep_read', true), '');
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
    if (jsonb_typeof(new.read_values) = 'object'
        and (new.read_values is distinct from old.read_values or v_confirm is not null))
       or v_keep is not null then
      -- Not while the Worker reads the document: its result, computed without the correction,
      -- would be written after it (the same 3 minutes as apply_kyb_reading: a reading stuck
      -- longer is over). The row is locked here, so a reading that starts now waits for this one.
      if old.read_status = 'reading' and (old.read_at is null or old.read_at > now() - interval '3 minutes') then
        raise exception 'kyb_reading_in_progress' using errcode = '55000';
      end if;
    end if;
    if jsonb_typeof(new.read_values) = 'object'
       and (new.read_values is distinct from old.read_values or v_confirm is not null) then
      v_stamp := jsonb_build_object('source', 'user', 'confidence', null, 'p_null', null, 'by', v_uid,
                                    'by_name', case when v_uid is null then null else public.member_display_name(v_uid) end,
                                    'at', now());
      foreach k in array coalesce(public.kyb_field_keys(new.doc_type), array[]::text[]) loop
        continue when (new.read_values -> k) is not distinct from (old.read_values -> k)
                      and k is distinct from v_confirm;
        v_values := v_values || jsonb_build_object(k, public.kyb_clean_value(k, new.read_values -> k));
        -- the whole metadata of the value is replaced: a « kept » decision was about the value before
        v_fields := v_fields || jsonb_build_object(k, v_stamp);
        -- A correction of a document whose reading is stuck (3 minutes, checked above) ends that
        -- reading: its late result is then refused (kyb_not_reading), since it was computed
        -- without the correction and its status could disagree with the values stored.
        v_ended := old.read_status = 'reading';
      end loop;
    end if;
    if v_keep is not null then
      -- « Garder la fiche » (kyb_keep_record): only on a value of this kind of document that was
      -- read, with the record's value; who and when are the database's
      if not (v_keep = any (coalesce(public.kyb_field_keys(new.doc_type), array[]::text[])))
         or not (v_keep = any (public.kyb_keepable_keys()))
         or jsonb_typeof(v_fields -> v_keep) is distinct from 'object'
         or coalesce(jsonb_typeof(v_values -> v_keep), 'null') = 'null' then
        raise exception 'kyb_invalid_key' using errcode = '22023', detail = v_keep;
      end if;
      -- The value read the writer looked at, checked on the locked row: a value corrected since
      -- (another tab) was never reviewed against the record
      if (v_values ->> v_keep) is distinct from v_kept_on then
        raise exception 'kyb_value_changed' using errcode = '55000', detail = v_keep;
      end if;
      -- Kept whole (the app compares it with the whole record value); a bound, never a cut
      if v_kept is null or char_length(v_kept) > 1000 then
        raise exception 'kyb_invalid_value' using errcode = '22023', detail = v_keep;
      end if;
      v_fields := jsonb_set(v_fields, array[v_keep, 'kept'], jsonb_build_object(
        'value', v_kept, 'by', v_uid,
        'by_name', case when v_uid is null then null else public.member_display_name(v_uid) end,
        'at', now()));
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

-- ── A writer keeps the record's value against the piece's ───────────────────
-- As the caller (RLS applies: writers only; an observer gets kyb_not_allowed). p_key: the value
-- read (kyb_field_keys of the piece, e.g. 'rccm_number'); p_record_value: the record's value
-- kept; p_read_value: the value read the user looked at (kyb_value_changed when it has been
-- corrected since); p_file_path: the file the user looked at (kyb_file_changed when it has been
-- replaced since). Nothing is written while the piece is being read (kyb_reading_in_progress).
-- (An earlier draft of this function had no p_read_value.)
drop function if exists public.kyb_keep_record(uuid, text, text, text);
create or replace function public.kyb_keep_record(p_id uuid, p_key text, p_record_value text, p_read_value text, p_file_path text)
returns public.client_documents
language plpgsql
security invoker
set search_path = public
as $$
declare
  d public.client_documents;
begin
  if auth.uid() is null then
    raise exception 'kyb_not_allowed' using errcode = '42501';
  end if;
  select * into d from public.client_documents where id = p_id;
  if not found then
    raise exception 'kyb_not_found' using errcode = 'P0002';
  end if;
  if d.file_path is distinct from p_file_path then
    raise exception 'kyb_file_changed' using errcode = '55000';
  end if;
  if p_key is null or not (p_key = any (public.kyb_field_keys(d.doc_type))) or not (p_key = any (public.kyb_keepable_keys())) then
    raise exception 'kyb_invalid_key' using errcode = '22023', detail = coalesce(p_key, 'null');
  end if;
  if nullif(btrim(coalesce(p_record_value, '')), '') is null or p_read_value is null then
    raise exception 'kyb_invalid_value' using errcode = '22023', detail = p_key;
  end if;
  -- Only who may edit the client's record (the rule of « clients: writers update », 20261120): a member keeps
  -- only on the clients they are « Responsable » of
  if not exists (select 1 from public.clients c
                  where c.org_id = d.org_id and c.code = d.client_code
                    and c.org_id in (select public.my_writer_org_ids())
                    and (public.sees_all_records(c.org_id) or c.owner_id = auth.uid())) then
    raise exception 'kyb_not_allowed' using errcode = '42501';
  end if;
  -- Not while the document is being read (the trigger checks it again on the locked row)
  if d.read_status = 'reading' and (d.read_at is null or d.read_at > now() - interval '3 minutes') then
    raise exception 'kyb_reading_in_progress' using errcode = '55000';
  end if;
  perform set_config('billio.kyb_keep_key', p_key, true);
  perform set_config('billio.kyb_keep_value', p_record_value, true);
  perform set_config('billio.kyb_keep_read', p_read_value, true);
  update public.client_documents
     set read_fields = read_fields
   where id = p_id and file_path = p_file_path
  returning * into d;
  -- (PERFORM sets FOUND: an update that matched no row left d all null)
  perform set_config('billio.kyb_keep_key', '', true);
  perform set_config('billio.kyb_keep_value', '', true);
  perform set_config('billio.kyb_keep_read', '', true);
  if d.id is null then
    -- the file was replaced just now, or RLS: the caller reads the document but may not change it (an observer)
    if exists (select 1 from public.client_documents where id = p_id and file_path is distinct from p_file_path) then
      raise exception 'kyb_file_changed' using errcode = '55000';
    end if;
    raise exception 'kyb_not_allowed' using errcode = '42501';
  end if;
  return d;
end;
$$;
revoke all on function public.kyb_keep_record(uuid, text, text, text, text) from public, anon;
grant execute on function public.kyb_keep_record(uuid, text, text, text, text) to authenticated;
