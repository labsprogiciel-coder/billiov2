-- Invoice editor (PRO-186): the order of the lines, a line of detail, terms per document.
--
--   - line_items.position: the place of the line in its document, set when the document is saved.
--     Lines saved before this have none: they keep the order they were read in.
--   - line_items.detail: a second line under the description, printed small.
--   - invoices and quotes: payment_terms and delivery_terms for this document; null means the
--     organisation's own (Paramètres). On an issued invoice they no longer change, like its other
--     fields.
-- save_invoice_draft, save_quote_draft and replace_document_lines (20261204_save_drafts.sql) are
-- redefined to write them; p_fields takes payment_terms and delivery_terms, a line takes detail.
-- Needs 20261201_lock_issued_invoices.sql and 20261204_save_drafts.sql. Safe to run more than once.

alter table public.line_items add column if not exists position int;
alter table public.line_items add column if not exists detail text;
alter table public.invoices add column if not exists payment_terms text;
alter table public.invoices add column if not exists delivery_terms text;
alter table public.quotes add column if not exists payment_terms text;
alter table public.quotes add column if not exists delivery_terms text;

-- As in 20261201_lock_issued_invoices.sql, with the two terms
create or replace function public.lock_issued_invoice()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') not in ('authenticated', 'anon') or old.status = 'draft' then
    return new;
  end if;
  if (new.client_code, new.subject, new.issued_at, new.discount_pct, new.amount, new.payment_terms, new.delivery_terms)
     is distinct from (old.client_code, old.subject, old.issued_at, old.discount_pct, old.amount, old.payment_terms, old.delivery_terms) then
    raise exception 'issued_invoice_locked'
      using errcode = 'BL002', detail = 'An issued invoice cannot be modified; correct it with a credit note.';
  end if;
  return new;
end;
$$;


-- The lines of a document, replaced by those given. Called with the document's row locked.
create or replace function public.replace_document_lines(p_org_id uuid, p_invoice_id text, p_quote_id text, p_lines jsonb)
returns void
language plpgsql
security invoker
set search_path = public
as $$
begin
  if p_invoice_id is not null then
    delete from line_items where org_id = p_org_id and invoice_id = p_invoice_id;
  else
    delete from line_items where org_id = p_org_id and quote_id = p_quote_id;
  end if;
  insert into line_items (org_id, invoice_id, quote_id, product_id, description, detail, position, unit, qty, price, tax_group, serials)
  select p_org_id, p_invoice_id, p_quote_id,
         nullif(l ->> 'product_id', ''),
         coalesce(l ->> 'description', ''),
         nullif(btrim(l ->> 'detail'), ''),
         ord::int,
         coalesce(nullif(l ->> 'unit', ''), 'unité'),
         coalesce((l ->> 'qty')::numeric, 1),
         coalesce((l ->> 'price')::numeric, 0),
         nullif(l ->> 'tax_group', ''),
         case when jsonb_typeof(l -> 'serials') = 'array' and jsonb_array_length(l -> 'serials') > 0
              then array(select jsonb_array_elements_text(l -> 'serials')) end
    from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) with ordinality as t(l, ord)
   order by ord;
end;
$$;

create or replace function public.save_invoice_draft(p_org_id uuid, p_id text, p_create boolean, p_fields jsonb, p_lines jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_status text;
  v_row invoices;
begin
  if p_create then
    insert into invoices (id, org_id, subject, client_code, issued_at, due_at, amount, status, discount_pct, notes, payment_terms, delivery_terms, created_by, owner_id)
    values (p_id, p_org_id,
            coalesce(p_fields ->> 'subject', ''), p_fields ->> 'client_code',
            (p_fields ->> 'issued_at')::date, (p_fields ->> 'due_at')::date,
            coalesce((p_fields ->> 'amount')::numeric, 0), 'draft',
            coalesce((p_fields ->> 'discount_pct')::numeric, 0),
            nullif(p_fields -> 'notes', 'null'::jsonb),
            nullif(btrim(p_fields ->> 'payment_terms'), ''), nullif(btrim(p_fields ->> 'delivery_terms'), ''),
            auth.uid(), nullif(p_fields ->> 'owner_id', '')::uuid);
  else
    -- Locked until the last line is written: an issue started meanwhile waits for this save, and
    -- a save started during an issue waits, then sees the invoice issued and is refused
    select status into v_status from invoices where org_id = p_org_id and id = p_id for update;
    if not found then
      raise exception 'invoice_not_found'
        using errcode = 'BL005', hint = 'not_found', detail = 'The invoice does not exist or cannot be changed by this user.';
    end if;
    if v_status <> 'draft' then
      raise exception 'not_a_draft'
        using errcode = 'BL005', hint = 'not_a_draft', detail = 'The invoice is no longer a draft: nothing was saved.';
    end if;
    update invoices
       set subject      = coalesce(p_fields ->> 'subject', ''),
           client_code  = p_fields ->> 'client_code',
           issued_at    = (p_fields ->> 'issued_at')::date,
           due_at       = (p_fields ->> 'due_at')::date,
           amount       = coalesce((p_fields ->> 'amount')::numeric, 0),
           discount_pct = coalesce((p_fields ->> 'discount_pct')::numeric, 0),
           notes        = nullif(p_fields -> 'notes', 'null'::jsonb),
           payment_terms  = nullif(btrim(p_fields ->> 'payment_terms'), ''),
           delivery_terms = nullif(btrim(p_fields ->> 'delivery_terms'), '')
     where org_id = p_org_id and id = p_id;
    if not found then
      raise exception 'invoice_not_found'
        using errcode = 'BL005', hint = 'not_found', detail = 'The invoice does not exist or cannot be changed by this user.';
    end if;
  end if;
  perform public.replace_document_lines(p_org_id, p_id, null, p_lines);
  select * into v_row from invoices where org_id = p_org_id and id = p_id;
  return to_jsonb(v_row);
end;
$$;

create or replace function public.save_quote_draft(p_org_id uuid, p_id text, p_create boolean, p_fields jsonb, p_lines jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_status text;
  v_row quotes;
begin
  if p_create then
    insert into quotes (id, org_id, subject, client_code, issued_at, valid_until, amount, status, discount_pct, notes, payment_terms, delivery_terms, created_by)
    values (p_id, p_org_id,
            coalesce(p_fields ->> 'subject', ''), p_fields ->> 'client_code',
            (p_fields ->> 'issued_at')::date, (p_fields ->> 'valid_until')::date,
            coalesce((p_fields ->> 'amount')::numeric, 0), 'draft',
            coalesce((p_fields ->> 'discount_pct')::numeric, 0),
            nullif(p_fields -> 'notes', 'null'::jsonb),
            nullif(btrim(p_fields ->> 'payment_terms'), ''), nullif(btrim(p_fields ->> 'delivery_terms'), ''),
            auth.uid());
  else
    select status into v_status from quotes where org_id = p_org_id and id = p_id for update;
    if not found then
      raise exception 'quote_not_found'
        using errcode = 'BL005', hint = 'not_found', detail = 'The quote does not exist or cannot be changed by this user.';
    end if;
    -- Invoiced, declined or expired meanwhile: its lines stay as they are
    if v_status not in ('draft', 'sent', 'accepted') then
      raise exception 'quote_locked'
        using errcode = 'BL005', hint = 'quote_locked', detail = 'The quote can no longer be edited: nothing was saved.';
    end if;
    update quotes
       set subject      = coalesce(p_fields ->> 'subject', ''),
           client_code  = p_fields ->> 'client_code',
           issued_at    = (p_fields ->> 'issued_at')::date,
           valid_until  = (p_fields ->> 'valid_until')::date,
           amount       = coalesce((p_fields ->> 'amount')::numeric, 0),
           discount_pct = coalesce((p_fields ->> 'discount_pct')::numeric, 0),
           notes        = nullif(p_fields -> 'notes', 'null'::jsonb),
           payment_terms  = nullif(btrim(p_fields ->> 'payment_terms'), ''),
           delivery_terms = nullif(btrim(p_fields ->> 'delivery_terms'), '')
     where org_id = p_org_id and id = p_id;
    if not found then
      raise exception 'quote_not_found'
        using errcode = 'BL005', hint = 'not_found', detail = 'The quote does not exist or cannot be changed by this user.';
    end if;
  end if;
  perform public.replace_document_lines(p_org_id, null, p_id, p_lines);
  select * into v_row from quotes where org_id = p_org_id and id = p_id;
  return to_jsonb(v_row);
end;
$$;

revoke all on function public.replace_document_lines(uuid, text, text, jsonb) from public, anon;
revoke all on function public.save_invoice_draft(uuid, text, boolean, jsonb, jsonb) from public, anon;
revoke all on function public.save_quote_draft(uuid, text, boolean, jsonb, jsonb) from public, anon;
grant execute on function public.replace_document_lines(uuid, text, text, jsonb) to authenticated;
grant execute on function public.save_invoice_draft(uuid, text, boolean, jsonb, jsonb) to authenticated;
grant execute on function public.save_quote_draft(uuid, text, boolean, jsonb, jsonb) to authenticated;
