-- « Supprimer » a draft invoice, with « Annuler » (boards « Commun » and « Facture »: the green
-- line replaces the « Êtes-vous sûr ? » window). Deleting a draft no longer erases it at once: it is
-- put in the trash, from where it can be taken back, then it is erased for good after 15 days, as
-- the Coffre's documents (20261214_document_trash.sql).
--
-- invoices.deleted_at / deleted_by: set when the draft is put in the trash (null otherwise).
--   * Only a draft without a legal number can be there (check invoices_trash_only_drafts): an
--     issued invoice is never deleted (DGI: it is cancelled with a credit note), and a draft in
--     the trash can never be issued, not even by the service role (the number trigger would give it
--     one, and the check then refuses the whole update, so no number is used up).
--   * A draft in the trash is out of sight (« invoices: members read »), cannot be changed nor
--     issued (« invoices: writers update », re-checked on the locked row: an issue that waited for
--     the trash updates nothing), and its lines are hidden and frozen with it (line_items policies,
--     invoice_in_trash).
--   * Its lines, payments links, documents and quote links stay as they are, so taking it back
--     restores it whole. A draft has no journal entry (VE- is written at issue, REG- at payment), no
--     payment (record_invoice_payment refuses drafts), no stock movement (written at issue) and no
--     number: trash_invoice_draft checks the first two again and refuses rather than touch the books.
--
-- Who may put a draft in the trash (trash_invoice_draft): the owners and admins of its organisation,
-- as « invoices: admin delete » before; and whoever created the draft, for 10 minutes (their own
-- « Annuler » after « Dupliquer », the undo of a quote conversion that failed half-way). Who may take
-- it back (restore_invoice_draft): the owners and admins for 15 days; whoever put it there, for 10
-- minutes (their « Annuler »). Nobody does either by a plain UPDATE: a signed-in caller's change of
-- deleted_at / deleted_by is put back by the trigger invoice_trash_guard, which also stamps
-- created_by and created_at on insert and keeps them afterwards (they give the creator's right).
--
-- Purge: purge_trashed_invoice_drafts erases the drafts past their 15 days, with their lines
-- (on delete cascade), and unlinks the quotes that still point to them. The project has no pg_cron:
-- it runs each time an owner or admin puts a draft in the trash. If pg_cron is enabled one day,
-- schedule `select public.purge_trashed_invoice_drafts();` (no organisation: every organisation,
-- allowed only without a signed-in user). Past its 15 days a draft can no longer be restored, even
-- if no purge has run yet.
--
-- Uses my_org_ids / my_writer_org_ids / my_admin_org_ids (20261103), sees_all_records / owns_invoice
-- / owns_quote (20261120, whose invoices and line_items policies are redefined here with the trash
-- added, nothing else changed). Safe to run more than once.

-- ── Columns ─────────────────────────────────────────────────────────────────
alter table public.invoices add column if not exists deleted_at timestamptz;
alter table public.invoices add column if not exists deleted_by uuid;
alter table public.invoices add column if not exists created_by uuid;
-- When the draft was created: the creator's 10 minutes. Invoices created before this have none (no
-- creator's right on them; owners and admins keep theirs).
alter table public.invoices add column if not exists created_at timestamptz;
alter table public.invoices alter column created_at set default now();
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'invoices_deleted_by_fk'
                                               and conrelid = 'public.invoices'::regclass) then
    alter table public.invoices add constraint invoices_deleted_by_fk
      foreign key (deleted_by) references auth.users(id) on delete set null;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'invoices_deleted_by_with_at'
                                               and conrelid = 'public.invoices'::regclass) then
    alter table public.invoices add constraint invoices_deleted_by_with_at
      check (deleted_at is not null or deleted_by is null);
  end if;
  -- Only an unnumbered draft is ever in the trash
  if not exists (select 1 from pg_constraint where conname = 'invoices_trash_only_drafts'
                                               and conrelid = 'public.invoices'::regclass) then
    alter table public.invoices add constraint invoices_trash_only_drafts
      check (deleted_at is null or (status = 'draft' and number is null));
  end if;
end $$;

create index if not exists invoices_org_trash on public.invoices (org_id, deleted_at desc)
  where deleted_at is not null;

-- How long a draft stays in the trash (as a document in the Coffre)
create or replace function public.invoice_draft_trash_days()
returns integer language sql immutable as $$ select 15 $$;
grant execute on function public.invoice_draft_trash_days() to authenticated;

-- ── Nobody trashes or restores by a plain UPDATE ────────────────────────────
-- Not SECURITY DEFINER on purpose: current_user is then the caller's role. The functions below run
-- as their owner and may; the service role keeps its hands free.
create or replace function public.guard_invoice_trash()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('authenticated', 'anon') then
    if tg_op = 'INSERT' then
      new.deleted_at := null;
      new.deleted_by := null;
      new.created_at := now();
      new.created_by := auth.uid();
    else
      new.deleted_at := old.deleted_at;
      new.deleted_by := old.deleted_by;
      new.created_at := old.created_at;
      new.created_by := old.created_by;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists invoice_trash_guard on public.invoices;
create trigger invoice_trash_guard
  before insert or update on public.invoices
  for each row execute function public.guard_invoice_trash();

-- ── Row level security: the trash is out of sight ───────────────────────────
-- As 20261120_members_own_records.sql, with « deleted_at is null »
drop policy if exists "invoices: members read"   on public.invoices;
drop policy if exists "invoices: writers update" on public.invoices;
create policy "invoices: members read" on public.invoices for select
  using (deleted_at is null
         and org_id in (select public.my_org_ids())
         and (public.sees_all_records(org_id) or owner_id = auth.uid()));
-- A draft in the trash can be neither saved nor issued
create policy "invoices: writers update" on public.invoices for update
  using (deleted_at is null
         and org_id in (select public.my_writer_org_ids())
         and (public.sees_all_records(org_id) or owner_id = auth.uid()))
  with check (deleted_at is null and org_id in (select public.my_writer_org_ids()));

-- Whether the invoice is in the trash (false for no invoice). Security definer: the trash is out of
-- the caller's sight. Only for an organisation the caller belongs to (false otherwise), so nobody
-- learns from it whether another organisation has a draft in its trash.
create or replace function public.invoice_in_trash(p_org uuid, p_invoice text)
returns boolean
language sql stable security definer
set search_path = public
set row_security = off
as $$
  select p_invoice is not null
     and p_org in (select public.my_org_ids())
     and exists (select 1 from public.invoices
                  where org_id = p_org and id = p_invoice and deleted_at is not null);
$$;
revoke all on function public.invoice_in_trash(uuid, text) from public, anon;
grant execute on function public.invoice_in_trash(uuid, text) to authenticated;

-- The lines of a draft in the trash go with it: hidden, and not changed
drop policy if exists "line_items: members read"    on public.line_items;
drop policy if exists "line_items: writers insert"  on public.line_items;
drop policy if exists "line_items: writers update"  on public.line_items;
drop policy if exists "line_items: writers delete"  on public.line_items;
create policy "line_items: members read" on public.line_items for select
  using (org_id in (select public.my_org_ids())
         and (public.sees_all_records(org_id) or public.owns_invoice(org_id, invoice_id) or public.owns_quote(org_id, quote_id))
         and not public.invoice_in_trash(org_id, invoice_id));
create policy "line_items: writers insert" on public.line_items for insert
  with check (org_id in (select public.my_writer_org_ids())
              and (public.sees_all_records(org_id) or public.owns_invoice(org_id, invoice_id) or public.owns_quote(org_id, quote_id))
              and not public.invoice_in_trash(org_id, invoice_id));
create policy "line_items: writers update" on public.line_items for update
  using (org_id in (select public.my_writer_org_ids())
         and (public.sees_all_records(org_id) or public.owns_invoice(org_id, invoice_id) or public.owns_quote(org_id, quote_id))
         and not public.invoice_in_trash(org_id, invoice_id))
  with check (org_id in (select public.my_writer_org_ids())
              and not public.invoice_in_trash(org_id, invoice_id));
create policy "line_items: writers delete" on public.line_items for delete
  using (org_id in (select public.my_writer_org_ids())
         and (public.sees_all_records(org_id) or public.owns_invoice(org_id, invoice_id) or public.owns_quote(org_id, quote_id))
         and not public.invoice_in_trash(org_id, invoice_id));

-- ── Purge: the drafts after 15 days ─────────────────────────────────────────
-- Erases the drafts in the trash for 15 days or more, of p_org (an owner or admin of it), or of
-- every organisation (p_org null: only without a signed-in user, e.g. a scheduled job), with their
-- lines. Quotes still pointing to one of them are unlinked (unless invoiced, which never happens
-- for a draft: the conversion undoes its link first). Never a numbered or issued invoice, nor one
-- with a credit note or a payment. Returns how many drafts were erased.
create or replace function public.purge_trashed_invoice_drafts(p_org uuid default null)
returns integer
language plpgsql
security definer
set search_path = public
set row_security = off
as $$
declare
  r record;
  n integer := 0;
begin
  if p_org is null then
    if auth.uid() is not null then
      raise exception 'invoice_purge_not_allowed'
        using errcode = '42501', detail = 'Name the organisation to purge.';
    end if;
  elsif auth.uid() is not null and (p_org not in (select public.my_admin_org_ids())
                                    -- A suspended organisation changes nothing (20261206)
                                    or p_org not in (select public.my_writer_org_ids())) then
    raise exception 'invoice_purge_not_allowed'
      using errcode = '42501', detail = 'Only owners and admins of an active organisation purge its trash.';
  end if;

  for r in
    select i.org_id, i.id from public.invoices i
     where i.deleted_at is not null
       and i.deleted_at <= now() - make_interval(days => public.invoice_draft_trash_days())
       and i.status = 'draft' and i.number is null
       and (p_org is null or i.org_id = p_org)
       and not exists (select 1 from public.credit_notes c where c.org_id = i.org_id and c.invoice_id = i.id)
       and not exists (select 1 from public.payments p where p.org_id = i.org_id and p.inv_id = i.id)
     order by i.org_id, i.id
     for update skip locked
  loop
    update public.quotes set invoice_id = null
     where org_id = r.org_id and invoice_id = r.id and status <> 'invoiced';
    delete from public.invoices where org_id = r.org_id and id = r.id;
    n := n + 1;
  end loop;
  return n;
end;
$$;
revoke all on function public.purge_trashed_invoice_drafts(uuid) from public, anon;
grant execute on function public.purge_trashed_invoice_drafts(uuid) to authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.purge_trashed_invoice_drafts(uuid) to service_role;
  end if;
end $$;

-- ── Put in the trash, take back ─────────────────────────────────────────────
-- The caller must see the draft (else 'invoice_not_found', so the answer never tells whether a
-- hidden invoice exists), be a writer of its organisation, and be an owner or admin of it or the
-- draft's creator within 10 minutes (else 'invoice_trash_not_allowed'; 'invoice_trash_read_only'
-- for an observer or a suspended organisation). An issued invoice is
-- refused ('issued_invoice_locked', BL002, as any change to it); so is a draft with a payment or a
-- journal entry ('invoice_has_entries', BL002): the books are never touched here. Both return the
-- row as it now is.
create or replace function public.trash_invoice_draft(p_org_id uuid, p_invoice_id text)
returns public.invoices
language plpgsql
security definer
set search_path = public
set row_security = off
as $$
declare
  v public.invoices;
  v_admin boolean := p_org_id in (select public.my_admin_org_ids());
  v_entries boolean := false;
begin
  -- Locked: an issue or a save of this draft waits for the trash, then finds it gone
  select * into v from public.invoices where org_id = p_org_id and id = p_invoice_id for update;
  if not found
     or p_org_id not in (select public.my_org_ids())
     or not coalesce(public.sees_all_records(p_org_id) or v.owner_id = auth.uid() or v.created_by = auth.uid(), false)
     or (v.deleted_at is not null and not v_admin and v.deleted_by is distinct from auth.uid()) then
    raise exception 'invoice_not_found' using errcode = 'P0002';
  end if;
  -- An observer, or a suspended organisation (20261206): read only. Not 'invoice_trash_not_allowed',
  -- which says that only owners and admins may.
  if p_org_id not in (select public.my_writer_org_ids()) then
    raise exception 'invoice_trash_read_only'
      using errcode = '42501', detail = 'Read-only access (observer, or suspended organisation): nothing is deleted.';
  end if;
  if v.status <> 'draft' or v.number is not null then
    raise exception 'issued_invoice_locked'
      using errcode = 'BL002', detail = 'An issued invoice cannot be deleted; cancel it with a credit note.';
  end if;
  if not v_admin
     and not coalesce(v.created_by = auth.uid() and v.created_at > now() - interval '10 minutes', false) then
    raise exception 'invoice_trash_not_allowed'
      using errcode = '42501', detail = 'Only owners and admins delete drafts, apart from one just created.';
  end if;
  if v.deleted_at is not null then
    return v;  -- already there: the date of the first deletion stands
  end if;

  -- A draft has no payment and no entry. Should one have any, it is not deleted.
  if exists (select 1 from public.payments p where p.org_id = p_org_id and p.inv_id = p_invoice_id) then
    v_entries := true;
  elsif to_regclass('public.journal_entries') is not null then
    execute 'select exists (select 1 from public.journal_entries where org_id = $1 and piece in ($2, $3))'
       into v_entries using p_org_id, 'VE-' || p_invoice_id, 'REG-' || p_invoice_id;
  end if;
  if v_entries then
    raise exception 'invoice_has_entries'
      using errcode = 'BL002', detail = 'This invoice has payments or journal entries; it cannot be deleted.';
  end if;

  update public.invoices set deleted_at = now(), deleted_by = auth.uid()
   where org_id = p_org_id and id = p_invoice_id
  returning * into v;

  -- No pg_cron: the trash of the organisation is emptied of its expired drafts now and then
  if v_admin then
    perform public.purge_trashed_invoice_drafts(p_org_id);
  end if;
  return v;
end;
$$;
revoke all on function public.trash_invoice_draft(uuid, text) from public, anon;
grant execute on function public.trash_invoice_draft(uuid, text) to authenticated;

create or replace function public.restore_invoice_draft(p_org_id uuid, p_invoice_id text)
returns public.invoices
language plpgsql
security definer
set search_path = public
set row_security = off
as $$
declare
  v public.invoices;
begin
  select * into v from public.invoices where org_id = p_org_id and id = p_invoice_id for update;
  if found and v.deleted_at is null
     and p_org_id in (select public.my_org_ids())
     and coalesce(public.sees_all_records(p_org_id) or v.owner_id = auth.uid(), false) then
    return v;  -- not in the trash (taken back already)
  end if;
  -- Anyone else is told nothing about the trash. Past its 15 days, a draft is gone even if no purge
  -- ran yet; past 10 minutes, only an owner or admin takes it back.
  if not found or v.deleted_at is null
     or p_org_id not in (select public.my_writer_org_ids())
     or not coalesce(
       (p_org_id in (select public.my_admin_org_ids())
          and v.deleted_at > now() - make_interval(days => public.invoice_draft_trash_days()))
       or (v.deleted_by = auth.uid() and v.deleted_at > now() - interval '10 minutes'), false) then
    raise exception 'invoice_not_found' using errcode = 'P0002';
  end if;
  update public.invoices set deleted_at = null, deleted_by = null
   where org_id = p_org_id and id = p_invoice_id
  returning * into v;
  return v;
end;
$$;
revoke all on function public.restore_invoice_draft(uuid, text) from public, anon;
grant execute on function public.restore_invoice_draft(uuid, text) to authenticated;

-- ── Every open list hears of the trash ──────────────────────────────────────
-- The app follows invoices through Realtime « postgres_changes », which sends an UPDATE only to
-- those who may still read the new row: a draft put in the trash is out of sight, so nobody hears
-- of it and its row stays in every open list (a DELETE, as before, was sent to all). The trash and
-- its undo are therefore also sent on a private Realtime broadcast, which RLS on the invoices does
-- not filter: { id, deleted_at } (no amount, no client), on 'invoices:<org>' for the members who see
-- every record of the organisation, and on 'invoices:<org>:<owner>' for the draft's owner
-- (20261120: a member sees only their own). Who may listen is in the policy on realtime.messages.
-- Without Supabase Realtime (a bare Postgres), nothing is sent; a failure to send never stops the
-- trash nor its undo.
create or replace function public.broadcast_invoice_trash()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  payload jsonb := jsonb_build_object('id', new.id, 'deleted_at', new.deleted_at);
begin
  if to_regprocedure('realtime.send(jsonb, text, text, boolean)') is null then
    return null;
  end if;
  begin
    execute 'select realtime.send($1, $2, $3, true)' using payload, 'invoice_trash', 'invoices:' || new.org_id::text;
    if new.owner_id is not null then
      execute 'select realtime.send($1, $2, $3, true)'
        using payload, 'invoice_trash', 'invoices:' || new.org_id::text || ':' || new.owner_id::text;
    end if;
  exception when others then
    raise warning 'broadcast_invoice_trash: %', sqlerrm;
  end;
  return null;
end;
$$;
revoke all on function public.broadcast_invoice_trash() from public, anon, authenticated;

drop trigger if exists invoice_trash_broadcast on public.invoices;
create trigger invoice_trash_broadcast
  after update of deleted_at on public.invoices
  for each row when (old.deleted_at is distinct from new.deleted_at)
  execute function public.broadcast_invoice_trash();

do $$
begin
  if to_regclass('realtime.messages') is not null and to_regprocedure('realtime.topic()') is not null then
    execute 'drop policy if exists "invoice trash: members listen" on realtime.messages';
    execute $p$
      create policy "invoice trash: members listen" on realtime.messages for select to authenticated
        using (realtime.messages.extension = 'broadcast'
               and (realtime.topic() in (select 'invoices:' || o::text from public.my_org_ids() o
                                          where public.sees_all_records(o))
                    or realtime.topic() in (select 'invoices:' || o::text || ':' || auth.uid()::text
                                              from public.my_org_ids() o)))
    $p$;
  end if;
exception when insufficient_privilege then
  -- Without this policy nobody joins the private topics: the lists only miss the trash, as before
  raise warning 'invoice trash broadcast: policy on realtime.messages not created (%)', sqlerrm;
end $$;
