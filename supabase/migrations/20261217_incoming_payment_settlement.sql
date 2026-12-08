-- « Rapprocher » an online payment from the dashboard (« Ça vous attend »), and its « Annuler ».
--
-- A payment received online that Paygate could not settle on its own waits as « À vérifier »
-- (incoming_payments.status = 'to_check', 20261124_pispi_online_payments.sql): its invoice was already
-- settled or closed, the amount was above what was left to pay, or the invoice is unknown. A person now
-- settles it in place, on the invoice they choose (no automatic suggestion):
--
--   settle_incoming_payment(org, incoming, invoice)
--     records the payment through record_invoice_payment (20261028_invoice_settlement.sql), the path of every
--     payment typed in the app: same checks (invoice open, amount within what is left to pay), same PAI-<n>
--     numbering, same invoice status update. The payment is then marked as received online (source 'online',
--     as apply_paygate_event writes it) and the incoming row as matched, by whom and when.
--     The journal entry is written by the app afterwards (recordInvoicePaymentEntry), as for any payment.
--
--   undo_incoming_settlement(org, incoming)
--     « Annuler » right after: deletes that payment, opens the invoice again if it was paid and now has
--     something left to collect, and puts the incoming row back as it was (« À vérifier », its invoice and
--     its detail). Only the person who settled it, within 10 minutes, and not once the payment is matched
--     with the statement. A payment Paygate settled on its own (matched_by null) is never undone here.
--     The app then reverses the journal entry (reverseInvoicePaymentEntry).
--
-- incoming_payments stays read-only for app users (its only policy is SELECT): both functions are
-- SECURITY DEFINER and check membership, the writer role and who may see the invoice themselves, with the
-- conditions of the payments and invoices policies (20261103_role_permissions.sql, 20261120_members_own_records.sql).
-- A member (own records only) may not settle a row Paygate tied to a colleague's invoice onto another invoice:
-- the row is readable org-wide, but moving that money is for its owner or someone who sees every record.
-- Lock order, everywhere here: the incoming row, then the invoice, then the payment. apply_paygate_event only
-- inserts new incoming rows and undo_invoice_payment locks the invoice then the payment, so no cycle.

-- ── Who matched a payment by hand, and what it was before ───────────────────
alter table public.incoming_payments add column if not exists matched_by   uuid references auth.users (id) on delete set null;
alter table public.incoming_payments add column if not exists matched_at   timestamptz;
-- {invoice_id, detail} as they were before a person matched the row, so « Annuler » restores them exactly
alter table public.incoming_payments add column if not exists before_match jsonb;

-- « Ça vous attend » and « À vérifier » read the rows still to check
create index if not exists incoming_payments_to_check on public.incoming_payments (org_id, received_at desc) where status = 'to_check';

-- ── Settle ───────────────────────────────────────────────────────────────────
create or replace function public.settle_incoming_payment(p_org_id uuid, p_incoming_id uuid, p_invoice_id text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_in  incoming_payments%rowtype;
  v_res jsonb;
  v_pid text;
  v_ref text;
  v_date date;
begin
  if p_org_id is null or p_org_id not in (select public.my_org_ids()) then
    raise exception 'Incoming payment % not found', p_incoming_id using errcode = 'P0001', hint = 'incoming_not_found';
  end if;
  if p_org_id not in (select public.my_writer_org_ids()) then
    raise exception 'Not allowed to settle an online payment' using errcode = '42501', hint = 'not_allowed';
  end if;

  -- Lock the incoming row first: of two people settling it at once, one wins, the other gets already_matched
  select * into v_in from incoming_payments where org_id = p_org_id and id = p_incoming_id for update;
  if not found then
    raise exception 'Incoming payment % not found', p_incoming_id using errcode = 'P0001', hint = 'incoming_not_found';
  end if;
  if v_in.status <> 'to_check' then
    raise exception 'Incoming payment % is already matched', p_incoming_id using errcode = 'P0001', hint = 'already_matched';
  end if;
  -- A mismatch (Paygate settled nothing: net 0, no payout) or a statement line is checked on the Paiements page
  if v_in.source <> 'paygate' or v_in.external_ref like '%:mismatch' or v_in.payout_status = 'none' or v_in.amount <= 0 then
    raise exception 'Incoming payment % cannot be settled here', p_incoming_id using errcode = 'P0001', hint = 'not_settleable';
  end if;

  -- A member sees only their own invoices: a payment Paygate tied to a colleague's invoice is that colleague's
  -- to settle (else it could be moved onto the member's own client). Those who see every record may move it.
  if v_in.invoice_id is not null and v_in.invoice_id is distinct from p_invoice_id
     and not (public.sees_all_records(p_org_id) or public.owns_invoice(p_org_id, v_in.invoice_id)) then
    raise exception 'Incoming payment % belongs to another member''s invoice', p_incoming_id using errcode = 'P0001', hint = 'other_owner';
  end if;

  -- RLS does not apply inside this function: the invoice must be one the caller can see
  if p_invoice_id is null
     or not exists (select 1 from invoices where org_id = p_org_id and id = p_invoice_id)
     or not (public.sees_all_records(p_org_id) or public.owns_invoice(p_org_id, p_invoice_id)) then
    raise exception 'Invoice % not found', p_invoice_id using errcode = 'P0001', hint = 'invoice_not_found';
  end if;

  -- The path of every payment: locks the invoice, checks it is open and the amount fits, numbers the payment,
  -- records it as the caller (created_by, created_at: the payments triggers) and settles the invoice
  v_date := (v_in.received_at at time zone 'UTC')::date;
  v_ref := 'Paygate ' || v_in.external_ref;
  v_res := public.record_invoice_payment(p_org_id, p_invoice_id, v_date, 'pispi', v_ref, v_in.amount);
  v_pid := v_res ->> 'payment_id';

  -- Received online, as apply_paygate_event records it
  update payments set source = 'online' where org_id = p_org_id and id = v_pid;

  update incoming_payments
     set before_match = jsonb_build_object('invoice_id', v_in.invoice_id, 'detail', v_in.detail),
         invoice_id   = p_invoice_id,
         status       = 'matched',
         payment_id   = v_pid,
         detail       = null,
         matched_by   = auth.uid(),
         matched_at   = now()
   where id = v_in.id;

  return v_res || jsonb_build_object(
    'invoice_id', p_invoice_id,
    'amount',     v_in.amount,
    'date',       v_date,
    'method',     'pispi',
    'ref',        v_ref
  );
end;
$$;

-- ── Undo ─────────────────────────────────────────────────────────────────────
create or replace function public.undo_incoming_settlement(p_org_id uuid, p_incoming_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_in      incoming_payments%rowtype;
  v_pay     payments%rowtype;
  v_status  text;
  v_balance numeric;
begin
  if p_org_id is null or p_org_id not in (select public.my_org_ids()) then
    raise exception 'Incoming payment % not found', p_incoming_id using errcode = 'P0001', hint = 'payment_not_found';
  end if;
  if p_org_id not in (select public.my_writer_org_ids()) then
    raise exception 'Not allowed to undo this payment' using errcode = '42501', hint = 'not_allowed';
  end if;

  select * into v_in from incoming_payments where org_id = p_org_id and id = p_incoming_id for update;
  if not found or v_in.status <> 'matched' or v_in.payment_id is null then
    raise exception 'Incoming payment % is not settled', p_incoming_id using errcode = 'P0001', hint = 'payment_not_found';
  end if;
  -- Paygate's own matches (matched_by null) and other people's are not undone here
  if v_in.matched_by is null or v_in.matched_by is distinct from auth.uid() then
    raise exception 'Incoming payment % was settled by someone else', p_incoming_id using errcode = 'P0001', hint = 'not_author';
  end if;
  if v_in.matched_at is null or v_in.matched_at <= now() - interval '10 minutes' then
    raise exception 'Incoming payment % is too old to be undone', p_incoming_id using errcode = 'P0001', hint = 'undo_expired';
  end if;

  select status into v_status from invoices where org_id = p_org_id and id = v_in.invoice_id for update;
  if not found then
    raise exception 'Invoice % not found', v_in.invoice_id using errcode = 'P0001', hint = 'payment_not_found';
  end if;
  select * into v_pay from payments where org_id = p_org_id and id = v_in.payment_id for update;
  if not found then
    raise exception 'Payment % not found', v_in.payment_id using errcode = 'P0001', hint = 'payment_not_found';
  end if;
  if v_pay.source is distinct from 'online' or v_pay.status is distinct from 'completed' or v_pay.inv_id is distinct from v_in.invoice_id then
    raise exception 'Payment % cannot be undone here', v_pay.id using errcode = 'P0001', hint = 'not_undoable';
  end if;
  if v_pay.reconciled_at is not null then
    raise exception 'Payment % is matched with the statement', v_pay.id using errcode = 'P0001', hint = 'payment_reconciled';
  end if;

  -- As undo_invoice_payment (20261213_undo_invoice_payment.sql), kept separate so that function still refuses
  -- every online payment: delete it, then open the invoice again if it was paid and has something left to collect
  delete from payments where org_id = p_org_id and id = v_pay.id;
  v_balance := invoice_balance(p_org_id, v_in.invoice_id);
  if v_status = 'paid' and v_balance > 0 then
    update invoices set status = 'pending'
     where org_id = p_org_id and id = v_in.invoice_id
     returning status into v_status;
  end if;

  update incoming_payments
     set invoice_id   = case when before_match is null then invoice_id else before_match ->> 'invoice_id' end,
         detail       = before_match ->> 'detail',
         status       = 'to_check',
         payment_id   = null,
         matched_by   = null,
         matched_at   = null,
         before_match = null
   where id = v_in.id;

  return jsonb_build_object(
    'invoice_id',     v_in.invoice_id,
    'invoice_status', v_status,
    'balance',        v_balance,
    'client_code',    v_pay.client_code,
    'amount',         v_pay.amount,
    'date',           v_pay.date,
    'payment_id',     v_pay.id
  );
end;
$$;

revoke all on function public.settle_incoming_payment(uuid, uuid, text) from public;
revoke all on function public.undo_incoming_settlement(uuid, uuid) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on function public.settle_incoming_payment(uuid, uuid, text) from anon;
    revoke all on function public.undo_incoming_settlement(uuid, uuid) from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    grant execute on function public.settle_incoming_payment(uuid, uuid, text) to authenticated;
    grant execute on function public.undo_incoming_settlement(uuid, uuid) to authenticated;
  end if;
end;
$$;
