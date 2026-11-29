-- Saving a draft in one transaction (PRO-183).
--
-- The editor used to save an invoice or a quote in separate requests: update the document, delete
-- its lines, insert the new ones. Between those requests two things could go wrong:
--   - two people saving the same draft could leave it with lines from both, and a total that
--     matched neither;
--   - the invoice could be issued (or the quote invoiced) in between, and its lines still change.
-- A failure half-way also left a document without its lines.
--
-- save_invoice_draft and save_quote_draft do it all in one transaction, holding the document's
-- row lock from the check to the last line:
--   - p_create true: the document and its lines are created together, or not at all;
--   - p_create false: refused unless the invoice is still a draft (a quote: still draft, sent or
--     accepted); then the fields and notes are updated and the lines replaced.
-- They run with the caller's rights (security invoker): the row level security of invoices,
-- quotes and line_items applies as before, and so do their triggers.
--
-- p_fields: subject, client_code, issued_at, due_at (invoice) or valid_until (quote), amount,
--           discount_pct, notes (or null), and on creation owner_id (optional).
-- p_lines:  [{description, unit, qty, price, product_id, tax_group, serials}], in order.
-- Returns the document row as stored.
-- Safe to run more than once.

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
  insert into line_items (org_id, invoice_id, quote_id, product_id, description, unit, qty, price, tax_group, serials)
  select p_org_id, p_invoice_id, p_quote_id,
         nullif(l ->> 'product_id', ''),
         coalesce(l ->> 'description', ''),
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
    insert into invoices (id, org_id, subject, client_code, issued_at, due_at, amount, status, discount_pct, notes, created_by, owner_id)
    values (p_id, p_org_id,
            coalesce(p_fields ->> 'subject', ''), p_fields ->> 'client_code',
            (p_fields ->> 'issued_at')::date, (p_fields ->> 'due_at')::date,
            coalesce((p_fields ->> 'amount')::numeric, 0), 'draft',
            coalesce((p_fields ->> 'discount_pct')::numeric, 0),
            nullif(p_fields -> 'notes', 'null'::jsonb),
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
           notes        = nullif(p_fields -> 'notes', 'null'::jsonb)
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
    insert into quotes (id, org_id, subject, client_code, issued_at, valid_until, amount, status, discount_pct, notes, created_by)
    values (p_id, p_org_id,
            coalesce(p_fields ->> 'subject', ''), p_fields ->> 'client_code',
            (p_fields ->> 'issued_at')::date, (p_fields ->> 'valid_until')::date,
            coalesce((p_fields ->> 'amount')::numeric, 0), 'draft',
            coalesce((p_fields ->> 'discount_pct')::numeric, 0),
            nullif(p_fields -> 'notes', 'null'::jsonb),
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
           notes        = nullif(p_fields -> 'notes', 'null'::jsonb)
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
