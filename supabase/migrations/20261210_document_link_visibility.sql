-- Coffre (20261209_document_vault.sql): a document may only be linked to a record the user sees.
--
-- Before this file, a member (a writer who does not see every record, 20261120) could insert or
-- update a document linked to a client, an invoice, a quote or a payment of the organisation that
-- they cannot see; and a client, invoice, quote or payment link was only checked by a foreign key
-- when 20261209 could create one. Now, when a link is set or changed:
--   * the target must exist in the document's organisation (every caller, service role included);
--   * a signed-in user (auth.uid() is not null) must see it, by the rules of sees_document:
--       sees_all_records(org), or
--       client      -> sees_client(org, code, owner_id),
--       invoice     -> owns_invoice(org, id),
--       quote       -> owns_quote(org, id),
--       payment     -> owns_invoice(org, the payment's invoice);
--   * supplier bills and journal entries are read by every member of their organisation
--     (20261103_role_permissions.sql, untouched by 20261120): the rule stays « the target belongs
--     to the document's organisation », and the user must be a member of that organisation.
-- Otherwise: errcode 42501, 'document_link_not_visible' (or 'document_link_other_org' when the
-- target is missing or belongs to another organisation, for a caller who sees every record of the
-- organisation: the service role, an owner, admin or accountant; a member gets
-- 'document_link_not_visible' either way, so the two codes never tell her whether a record she
-- does not see exists).
-- A signed-in user who is not a writer of the document's organisation gets no link check at all:
-- this trigger runs before the RLS WITH CHECK of « documents: writers insert / update », and the
-- row is left to that policy, which refuses it with its usual error. Otherwise the two codes
-- would tell anyone which clients, invoices, quotes or payments another organisation has.
-- A link left as it was on an update is not checked again (an admin who reassigns a client must
-- not make a member's other edits fail); clearing a link (null) is always allowed; a change of
-- org_id re-checks every link. The Worker (service role, apply_document_reading) never touches
-- the links and is unaffected.
-- Does not edit 20261209 (already applied). Safe to run more than once.

create or replace function public.check_document_links()
returns trigger
language plpgsql
security definer
set search_path = public
set row_security = off
as $$
declare
  v_uid   uuid := auth.uid();
  v_all   boolean;
  v_org   uuid;
  v_owner uuid;
  v_inv   text;
  v_found boolean;
  v_moved boolean := tg_op = 'UPDATE' and new.org_id is distinct from old.org_id;
  v_missing text;
begin
  -- Not a writer of this organisation: say nothing about its records, RLS refuses the row.
  if v_uid is not null
     and (new.org_id is null or new.org_id not in (select public.my_writer_org_ids())) then
    return new;
  end if;

  -- NULL-safe throughout: a NULL from a helper (e.g. a client whose owner account was deleted,
  -- owner_id NULL) must refuse, never let the link through.
  v_all := v_uid is null or coalesce(public.sees_all_records(new.org_id), false);
  -- A missing target, for a caller who does not see every record, reads like a hidden one.
  v_missing := case when v_all then 'document_link_other_org' else 'document_link_not_visible' end;

  -- Client
  if new.client_code is not null
     and (tg_op = 'INSERT' or v_moved or new.client_code is distinct from old.client_code) then
    select true, c.owner_id into v_found, v_owner
      from public.clients c where c.org_id = new.org_id and c.code = new.client_code;
    if v_found is null then
      raise exception '%', v_missing
        using errcode = '42501',
              detail = case when v_all then 'The client is not one of the document''s organisation.'
                            else 'The client is not one this user sees.' end;
    end if;
    if not v_all and public.sees_client(new.org_id, new.client_code, v_owner) is not true then
      raise exception 'document_link_not_visible'
        using errcode = '42501', detail = 'The client is not one this user sees.';
    end if;
  end if;

  -- Invoice
  if new.invoice_id is not null
     and (tg_op = 'INSERT' or v_moved or new.invoice_id is distinct from old.invoice_id) then
    if not exists (select 1 from public.invoices i where i.org_id = new.org_id and i.id = new.invoice_id) then
      raise exception '%', v_missing
        using errcode = '42501',
              detail = case when v_all then 'The invoice is not one of the document''s organisation.'
                            else 'The invoice is not one this user sees.' end;
    end if;
    if not v_all and public.owns_invoice(new.org_id, new.invoice_id) is not true then
      raise exception 'document_link_not_visible'
        using errcode = '42501', detail = 'The invoice is not one this user sees.';
    end if;
  end if;

  -- Quote
  if new.quote_id is not null
     and (tg_op = 'INSERT' or v_moved or new.quote_id is distinct from old.quote_id) then
    if not exists (select 1 from public.quotes q where q.org_id = new.org_id and q.id = new.quote_id) then
      raise exception '%', v_missing
        using errcode = '42501',
              detail = case when v_all then 'The quote is not one of the document''s organisation.'
                            else 'The quote is not one this user sees.' end;
    end if;
    if not v_all and public.owns_quote(new.org_id, new.quote_id) is not true then
      raise exception 'document_link_not_visible'
        using errcode = '42501', detail = 'The quote is not one this user sees.';
    end if;
  end if;

  -- Payment (seen through its invoice)
  if new.payment_id is not null
     and (tg_op = 'INSERT' or v_moved or new.payment_id is distinct from old.payment_id) then
    v_found := null;
    select true, p.inv_id into v_found, v_inv
      from public.payments p where p.org_id = new.org_id and p.id = new.payment_id;
    if v_found is null then
      raise exception '%', v_missing
        using errcode = '42501',
              detail = case when v_all then 'The payment is not one of the document''s organisation.'
                            else 'The payment is not one this user sees.' end;
    end if;
    if not v_all and (v_inv is null or public.owns_invoice(new.org_id, v_inv) is not true) then
      raise exception 'document_link_not_visible'
        using errcode = '42501', detail = 'The payment is not one this user sees.';
    end if;
  end if;

  -- Supplier bill and journal entry (accounting schema, may be missing): read by every member of
  -- their organisation, so they must belong to the document's organisation, of which a signed-in
  -- user must be a member.
  if new.supplier_bill_id is not null
     and (tg_op = 'INSERT' or v_moved or new.supplier_bill_id is distinct from old.supplier_bill_id)
     and to_regclass('public.supplier_bills') is not null then
    v_org := null;
    execute 'select org_id from public.supplier_bills where id = $1' into v_org using new.supplier_bill_id;
    if v_org is distinct from new.org_id then
      raise exception 'document_link_other_org'
        using errcode = '42501', detail = 'The supplier bill belongs to another organisation.';
    end if;
    if v_uid is not null and not exists (select 1 from public.org_members m
                                          where m.org_id = new.org_id and m.user_id = v_uid) then
      raise exception 'document_link_not_visible'
        using errcode = '42501', detail = 'The supplier bill is not one this user sees.';
    end if;
  end if;
  if new.journal_entry_id is not null
     and (tg_op = 'INSERT' or v_moved or new.journal_entry_id is distinct from old.journal_entry_id)
     and to_regclass('public.journal_entries') is not null then
    v_org := null;
    execute 'select org_id from public.journal_entries where id = $1' into v_org using new.journal_entry_id;
    if v_org is distinct from new.org_id then
      raise exception 'document_link_other_org'
        using errcode = '42501', detail = 'The journal entry belongs to another organisation.';
    end if;
    if v_uid is not null and not exists (select 1 from public.org_members m
                                          where m.org_id = new.org_id and m.user_id = v_uid) then
      raise exception 'document_link_not_visible'
        using errcode = '42501', detail = 'The journal entry is not one this user sees.';
    end if;
  end if;
  return new;
end;
$$;

-- Same name as 20261209 (fires after document_stamps: BEFORE triggers fire in name order, so the
-- organisation checked is the one the row really keeps), now on every link column.
drop trigger if exists document_links_same_org on public.documents;
drop trigger if exists document_zz_links_same_org on public.documents;
create trigger document_zz_links_same_org
  before insert or update of client_code, invoice_id, quote_id, payment_id,
                             supplier_bill_id, journal_entry_id, org_id on public.documents
  for each row execute function public.check_document_links();
