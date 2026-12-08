-- Stock: the reference of each product's last movement (« Entrée · BL-0451 » on the Stock page).
--
--   - product_stock.last_reference: the reference typed with the last movement (the supplier's
--     delivery note of a receipt, most often), trimmed; null when that movement has none. It is
--     the reference of the SAME movement as last_kind, never an older one: a sale after a receipt
--     does not show the receipt's delivery note.
--
-- The view keeps its columns, in the same order, with the same expressions; the new column comes
-- last (CREATE OR REPLACE VIEW may only add columns at the end). It is still read with the
-- caller's rights (security_invoker), so the rules of stock_movements apply: a member reads only
-- the stock of their organisations.
-- Nothing is written: no table, trigger, function or policy changes.
-- Run after 20261202_stock.sql. Running 20261202_stock.sql again AFTER this file fails (« cannot
-- drop columns from view »); run this file again after it.
-- Safe to run more than once.

create or replace view public.product_stock
with (security_invoker = true) as
select m.org_id,
       m.product_id,
       sum(m.qty)                                             as qty,
       max(m.created_at)                                      as last_at,
       (array_agg(m.kind order by m.created_at desc, m.id))[1]           as last_kind,
       (array_agg(m.invoice_id order by m.created_at desc, m.id))[1]     as last_invoice_id,
       (array_agg(m.credit_note_id order by m.created_at desc, m.id))[1] as last_credit_note_id,
       (array_agg(nullif(btrim(m.reference), '') order by m.created_at desc, m.id))[1] as last_reference
  from public.stock_movements m
 group by m.org_id, m.product_id;

revoke all on public.product_stock from anon;
grant select on public.product_stock to authenticated;

comment on column public.product_stock.last_reference is
  'Référence du dernier mouvement (bon de livraison d''une entrée), sans espaces autour ; null si ce mouvement n''en a pas.';
