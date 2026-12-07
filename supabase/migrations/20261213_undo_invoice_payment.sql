-- « Annuler » right after recording a payment (UI lot 1).
--
-- Once a payment is recorded, the row turns into a green confirmation line with an « Annuler » link
-- for a few seconds. undo_invoice_payment() takes that payment back: it is the undo of a payment the
-- caller has just typed in, not a general way to cancel payments. It refuses unless the payment:
--   * belongs to the organisation and the caller, a writer, can see it (the checks of the payments policies);
--   * was recorded by hand (source 'manual': an online payment came from Paygate, it is not undone here);
--   * is completed;
--   * was recorded by the caller, less than 10 minutes ago (payments.created_at, added below);
--   * is not matched with the bank or Mobile Money statement (20261125_payment_reconciliation.sql).
-- In one transaction, it deletes the payment and opens the invoice again if it was paid and now has
-- something left to collect. The database stores 'pending' for an open invoice; the app shows it
-- overdue once its due date has passed (src/lib/invoice-status.ts), so 'pending' is restored here too.
-- The journal entry is reversed by the app afterwards (reverseInvoicePaymentEntry), as it was written
-- by the app after record_invoice_payment.

-- ── When a payment was recorded ──────────────────────────────────────────────
-- Added without a default first, so payments recorded before this migration keep no date and can
-- never be undone; new payments get now().
alter table public.payments add column if not exists created_at timestamptz;
alter table public.payments alter column created_at set default now();

-- Set here, never sent by the app: the undo window relies on it. A signed-in caller gets now() on insert
-- and can't change it afterwards; the service role and migrations keep what they send.
create or replace function public.stamp_payment_created_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') not in ('authenticated', 'anon') then return new; end if;
  if tg_op = 'INSERT' then
    new.created_at := now();
  else
    new.created_at := old.created_at;
  end if;
  return new;
end;
$$;

drop trigger if exists payment_created_at on public.payments;
create trigger payment_created_at
  before insert or update on public.payments
  for each row execute function public.stamp_payment_created_at();

-- ── Who may delete a payment ─────────────────────────────────────────────────
-- Still admins only (20261103_role_permissions.sql): the author's undo goes through
-- undo_invoice_payment below, so the invoice is opened again in the same transaction.
drop policy if exists "payments: author undo" on public.payments;

-- ── Undo ─────────────────────────────────────────────────────────────────────
-- SECURITY DEFINER, so the author may delete their payment here and only here; who may see and write
-- the payment is checked first, with the same conditions as the payments policies
-- (20261120_members_own_records.sql).
create or replace function public.undo_invoice_payment(p_org_id uuid, p_payment_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pay        payments%rowtype;
  v_status     text;
  v_balance    numeric;
  v_deleted    integer;
begin
  select * into v_pay from payments where org_id = p_org_id and id = p_payment_id;
  if not found
     or p_org_id not in (select public.my_org_ids())
     or not (public.sees_all_records(p_org_id) or public.owns_invoice(p_org_id, v_pay.inv_id)) then
    raise exception 'Payment % not found', p_payment_id using errcode = 'P0001', hint = 'payment_not_found';
  end if;
  if p_org_id not in (select public.my_writer_org_ids()) then
    raise exception 'Not allowed to undo payment %', p_payment_id using errcode = '42501', hint = 'not_allowed';
  end if;
  if v_pay.inv_id is null then
    raise exception 'Payment % is not tied to an invoice', p_payment_id using errcode = 'P0001', hint = 'not_undoable';
  end if;

  -- Lock the invoice first, in the same order as record_invoice_payment, then the payment
  select status into v_status
    from invoices
   where org_id = p_org_id and id = v_pay.inv_id
   for update;
  if not found then
    raise exception 'Invoice % not found', v_pay.inv_id using errcode = 'P0001', hint = 'payment_not_found';
  end if;

  select * into v_pay from payments where org_id = p_org_id and id = p_payment_id for update;
  if not found then
    -- undone meanwhile by a concurrent call
    raise exception 'Payment % not found', p_payment_id using errcode = 'P0001', hint = 'payment_not_found';
  end if;

  if v_pay.source is distinct from 'manual' or v_pay.status is distinct from 'completed' then
    raise exception 'Payment % cannot be undone (source %, status %)', p_payment_id, v_pay.source, v_pay.status
      using errcode = 'P0001', hint = 'not_undoable';
  end if;
  if v_pay.created_by is null or v_pay.created_by is distinct from auth.uid() then
    raise exception 'Payment % was recorded by someone else', p_payment_id using errcode = 'P0001', hint = 'not_author';
  end if;
  if v_pay.reconciled_at is not null then
    raise exception 'Payment % is matched with the statement', p_payment_id using errcode = 'P0001', hint = 'payment_reconciled';
  end if;
  if v_pay.created_at is null or v_pay.created_at <= now() - interval '10 minutes' then
    raise exception 'Payment % is too old to be undone', p_payment_id using errcode = 'P0001', hint = 'undo_expired';
  end if;

  delete from payments where org_id = p_org_id and id = p_payment_id;
  get diagnostics v_deleted = row_count;
  if v_deleted = 0 then
    raise exception 'Payment % could not be deleted', p_payment_id using errcode = '42501', hint = 'not_allowed';
  end if;

  v_balance := invoice_balance(p_org_id, v_pay.inv_id);
  if v_status = 'paid' and v_balance > 0 then
    update invoices set status = 'pending'
     where org_id = p_org_id and id = v_pay.inv_id
     returning status into v_status;
  end if;

  return jsonb_build_object(
    'invoice_id',     v_pay.inv_id,
    'invoice_status', v_status,
    'balance',        v_balance,
    'client_code',    v_pay.client_code,
    'amount',         v_pay.amount,
    'date',           v_pay.date,
    'method',         v_pay.method
  );
end;
$$;

revoke all on function public.undo_invoice_payment(uuid, text) from public, anon;
grant execute on function public.undo_invoice_payment(uuid, text) to authenticated;
