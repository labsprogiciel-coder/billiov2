-- Journaux, lot 4: « Corriger » / « Modifier » a draft entry saves a new draft and deletes the old
-- one. documents.journal_entry_id has `on delete set null` (20261209_document_vault.sql), so the
-- Coffre's documents linked to the old draft would be unlinked without a word. The app moves them
-- to the new draft first, with move_entry_documents(from, to), and keeps the old draft if that fails.
--
-- Who: the roles that replace a draft (they delete it): owners, admins and accountants of the
-- entries' organisation (my_posting_org_ids). Both entries must be of that organisation, else
-- 'journal_entry_not_found' (nothing is told about another organisation's entries). A posted entry
-- keeps its documents ('journal_entry_posted'). Every linked document moves, those a member could
-- not see and those in the trash included (deleting the old draft would unlink them all alike).
-- Returns how many moved. Safe to run more than once.

create or replace function public.move_entry_documents(p_from uuid, p_to uuid)
returns integer
language plpgsql
security definer
set search_path = public
set row_security = off
as $$
declare
  v_from_org uuid;
  v_posted   boolean;
  v_to_org   uuid;
  n          integer;
begin
  select org_id, posted into v_from_org, v_posted from public.journal_entries where id = p_from;
  select org_id into v_to_org from public.journal_entries where id = p_to;
  if v_from_org is null or v_to_org is null or v_from_org <> v_to_org
     or v_from_org not in (select public.my_posting_org_ids()) then
    raise exception 'journal_entry_not_found' using errcode = 'P0002';
  end if;
  if v_posted then
    raise exception 'journal_entry_posted'
      using errcode = '42501', detail = 'A posted entry keeps its documents.';
  end if;
  update public.documents set journal_entry_id = p_to where journal_entry_id = p_from;
  get diagnostics n = row_count;
  return n;
end;
$$;
revoke all on function public.move_entry_documents(uuid, uuid) from public, anon;
grant execute on function public.move_entry_documents(uuid, uuid) to authenticated;
