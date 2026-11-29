-- Checks 20261204_save_drafts.sql: a draft and its lines are saved together or not at all, only
-- while the document can still be edited, and with the caller's own rights.
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create or replace function auth.role() returns text language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.role', true), '') $$;
create role anon; create role authenticated;
grant usage on schema auth to authenticated;
create table public.org_members (org_id uuid, user_id uuid, role text);
insert into org_members values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000aa', 'owner'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000bb', 'observer'),
  ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000cc', 'owner');
create function public.my_org_ids() returns setof uuid language sql stable security definer
  as $$ select org_id from org_members where user_id = auth.uid() $$;
create function public.my_writer_org_ids() returns setof uuid language sql stable security definer
  as $$ select org_id from org_members where user_id = auth.uid() and role <> 'observer' $$;
create table public.invoices (org_id uuid, id text, created_by uuid, subject text not null default '', client_code text not null,
  issued_at date not null, due_at date not null, amount numeric not null default 0, status text not null default 'draft',
  discount_pct numeric not null default 0, notes jsonb, owner_id uuid, primary key (org_id, id));
create table public.quotes (org_id uuid, id text, created_by uuid, subject text not null default '', client_code text not null,
  issued_at date not null, valid_until date not null, amount numeric not null default 0, status text not null default 'draft',
  discount_pct numeric not null default 0, notes jsonb, invoice_id text, primary key (org_id, id));
create table public.line_items (id uuid primary key default gen_random_uuid(), org_id uuid not null, invoice_id text, quote_id text,
  product_id text, description text not null, unit text not null default 'unité', qty numeric not null default 1,
  price numeric not null default 0 check (price >= 0), tax_group text, serials text[]);
do $$
declare t text;
begin
  foreach t in array array['invoices', 'quotes', 'line_items'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy r on public.%I for select using (org_id in (select public.my_org_ids()))', t);
    execute format('create policy i on public.%I for insert with check (org_id in (select public.my_writer_org_ids()))', t);
    execute format('create policy u on public.%I for update using (org_id in (select public.my_writer_org_ids()))', t);
    execute format('create policy d on public.%I for delete using (org_id in (select public.my_writer_org_ids()))', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
  end loop;
end $$;

\i ../migrations/20261201_lock_issued_invoices.sql
\i ../migrations/20261204_save_drafts.sql
-- Twice: safe to run again
\i ../migrations/20261204_save_drafts.sql
-- The editor's later additions (PRO-186): everything below also holds with them
\i ../migrations/20261205_invoice_editor_lines.sql
\i ../migrations/20261205_invoice_editor_lines.sql

do $$
declare
  a    constant uuid := '00000000-0000-0000-0000-00000000000a';
  awa  constant uuid := '00000000-0000-0000-0000-0000000000aa';
  paul constant uuid := '00000000-0000-0000-0000-0000000000bb';
  eve  constant uuid := '00000000-0000-0000-0000-0000000000cc';
  f    constant jsonb := '{"subject":"Chantier","client_code":"TK","issued_at":"2026-11-01","due_at":"2026-11-15","amount":2360,"discount_pct":0,"notes":null}';
  qf   constant jsonb := '{"subject":"Devis","client_code":"TK","issued_at":"2026-11-01","valid_until":"2026-11-15","amount":1180,"discount_pct":5,"notes":{"type":"doc"}}';
  two  constant jsonb := '[{"description":"Ciment","unit":"sac","qty":2,"price":500,"product_id":"CIM","tax_group":"B"},{"description":"HP","qty":1,"price":1000,"serials":["5CD1"]}]';
  failures int := 0;
  r jsonb;
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  perform set_config('request.jwt.claim.sub', awa::text, true);

  -- Created with its lines, in order, by the caller
  r := save_invoice_draft(a, 'BR-1', true, f, two);
  if (r ->> 'status', r ->> 'created_by', r ->> 'amount') is distinct from ('draft', awa::text, '2360') then failures := failures + 1; raise warning 'created: %', r; end if;
  if (select array_agg(description || '/' || unit || '/' || qty || '/' || coalesce(product_id, '-') || '/' || coalesce(tax_group, '-') || '/' || coalesce(array_to_string(serials, ','), '-') order by description)
        from line_items where invoice_id = 'BR-1') is distinct from array['Ciment/sac/2/CIM/B/-', 'HP/unité/1/-/-/5CD1'] then
    failures := failures + 1; raise warning 'lines: %', (select array_agg(description) from line_items where invoice_id = 'BR-1');
  end if;
  -- A line the database refuses: nothing is created, not even the invoice
  begin perform save_invoice_draft(a, 'BR-2', true, f, '[{"description":"Bon","qty":1,"price":10},{"description":"Faux","qty":1,"price":-1}]');
    failures := failures + 1; raise warning 'bad line accepted';
  exception when check_violation then null; end;
  if exists (select 1 from invoices where id = 'BR-2') or exists (select 1 from line_items where invoice_id = 'BR-2') then failures := failures + 1; raise warning 'half-created draft'; end if;

  -- Updated: fields and lines replaced together
  r := save_invoice_draft(a, 'BR-1', false, f || '{"subject":"Chantier 2","amount":590,"notes":{"type":"doc"}}', '[{"description":"Sable","qty":1,"price":500}]');
  if (r ->> 'subject', r ->> 'amount', r -> 'notes' ->> 'type') is distinct from ('Chantier 2', '590', 'doc') then failures := failures + 1; raise warning 'updated: %', r; end if;
  if (select array_agg(description) from line_items where invoice_id = 'BR-1') is distinct from array['Sable'] then failures := failures + 1; raise warning 'lines not replaced'; end if;
  -- A bad line on update: the invoice keeps its fields and its lines
  begin perform save_invoice_draft(a, 'BR-1', false, f || '{"subject":"Cassé","amount":1}', '[{"description":"Faux","qty":1,"price":-1}]');
    failures := failures + 1; raise warning 'bad update accepted';
  exception when check_violation then null; end;
  if (select subject from invoices where id = 'BR-1') <> 'Chantier 2' or (select array_agg(description) from line_items where invoice_id = 'BR-1') is distinct from array['Sable'] then
    failures := failures + 1; raise warning 'half-applied update';
  end if;
  -- No lines at all is a valid draft
  perform save_invoice_draft(a, 'BR-1', false, f, '[]');
  if exists (select 1 from line_items where invoice_id = 'BR-1') then failures := failures + 1; raise warning 'lines left'; end if;
  perform save_invoice_draft(a, 'BR-1', false, f, two);

  -- Issued: refused, and nothing changes
  update invoices set status = 'pending' where id = 'BR-1';
  begin perform save_invoice_draft(a, 'BR-1', false, f || '{"subject":"Après","amount":1}', '[]');
    failures := failures + 1; raise warning 'issued invoice saved';
  exception when sqlstate 'BL005' then null; end;
  if (select subject from invoices where id = 'BR-1') <> 'Chantier' or (select count(*) from line_items where invoice_id = 'BR-1') <> 2 then failures := failures + 1; raise warning 'issued invoice changed'; end if;
  -- Unknown invoice
  begin perform save_invoice_draft(a, 'NOPE', false, f, '[]'); failures := failures + 1; raise warning 'unknown invoice saved';
  exception when sqlstate 'BL005' then null; end;

  -- Quotes: created, updated while editable, refused once invoiced
  r := save_quote_draft(a, 'QUO-1', true, qf, two);
  if (r ->> 'status', r ->> 'discount_pct', r -> 'notes' ->> 'type') is distinct from ('draft', '5', 'doc') then failures := failures + 1; raise warning 'quote created: %', r; end if;
  if (select count(*) from line_items where quote_id = 'QUO-1' and invoice_id is null) <> 2 then failures := failures + 1; raise warning 'quote lines'; end if;
  update quotes set status = 'sent' where id = 'QUO-1';
  r := save_quote_draft(a, 'QUO-1', false, qf || '{"amount":590}', '[{"description":"Sable","qty":1,"price":500}]');
  if (r ->> 'status', r ->> 'amount') is distinct from ('sent', '590') then failures := failures + 1; raise warning 'quote updated: %', r; end if;
  update quotes set status = 'invoiced' where id = 'QUO-1';
  begin perform save_quote_draft(a, 'QUO-1', false, qf || '{"amount":1}', '[]'); failures := failures + 1; raise warning 'invoiced quote saved';
  exception when sqlstate 'BL005' then null; end;
  if (select amount from quotes where id = 'QUO-1') <> 590 or (select count(*) from line_items where quote_id = 'QUO-1') <> 1 then failures := failures + 1; raise warning 'invoiced quote changed'; end if;
  -- The lines of a quote and of an invoice with the same id don't mix
  perform save_invoice_draft(a, 'QUO-1', true, f, two);
  if (select count(*) from line_items where quote_id = 'QUO-1') <> 1 or (select count(*) from line_items where invoice_id = 'QUO-1') <> 2 then failures := failures + 1; raise warning 'lines mixed'; end if;

  -- PRO-186: the order of the lines, their detail, and the document's own terms
  r := save_invoice_draft(a, 'BR-T', true, f || '{"payment_terms":" Comptant ","delivery_terms":""}',
    '[{"description":"B","qty":1,"price":1,"detail":" livré sur chantier "},{"description":"A","qty":1,"price":1},{"description":"C","qty":1,"price":1,"detail":" "}]');
  if (r ->> 'payment_terms', r ->> 'delivery_terms') is distinct from ('Comptant', null) then failures := failures + 1; raise warning 'terms: %', r; end if;
  if (select array_agg(description || ':' || coalesce(detail, '-') order by position) from line_items where invoice_id = 'BR-T') is distinct from array['B:livré sur chantier', 'A:-', 'C:-'] then
    failures := failures + 1; raise warning 'order or detail: %', (select array_agg(description || position order by position) from line_items where invoice_id = 'BR-T');
  end if;
  perform save_invoice_draft(a, 'BR-T', false, f || '{"payment_terms":"30 jours fin de mois"}', '[{"description":"C","qty":1,"price":1},{"description":"B","qty":1,"price":1}]');
  if (select array_agg(description order by position) from line_items where invoice_id = 'BR-T') is distinct from array['C', 'B'] then failures := failures + 1; raise warning 'reorder'; end if;
  r := save_quote_draft(a, 'QUO-T', true, qf || '{"payment_terms":"50 % à la commande","delivery_terms":"Sous 8 jours"}', two);
  if (r ->> 'payment_terms', r ->> 'delivery_terms') is distinct from ('50 % à la commande', 'Sous 8 jours') then failures := failures + 1; raise warning 'quote terms: %', r; end if;
  -- Once issued, the terms no longer change
  update invoices set status = 'pending' where id = 'BR-T';
  begin update invoices set payment_terms = 'Autre' where id = 'BR-T'; failures := failures + 1; raise warning 'terms changed after issue';
  exception when sqlstate 'BL002' then null; end;
  begin update invoices set delivery_terms = 'Autre' where id = 'BR-T'; failures := failures + 1; raise warning 'delivery changed after issue';
  exception when sqlstate 'BL002' then null; end;
  update invoices set status = 'paid' where id = 'BR-T';

  -- With the caller's rights: an observer and another organisation save nothing
  perform save_invoice_draft(a, 'BR-3', true, f, two);
  perform set_config('request.jwt.claim.sub', paul::text, true);
  begin perform save_invoice_draft(a, 'BR-4', true, f, two); failures := failures + 1; raise warning 'observer created';
  exception when insufficient_privilege then null; end;
  begin perform save_invoice_draft(a, 'BR-3', false, f || '{"subject":"Paul"}', '[]'); failures := failures + 1; raise warning 'observer saved';
  exception when sqlstate 'BL005' then null; end;
  perform set_config('request.jwt.claim.sub', eve::text, true);
  begin perform save_invoice_draft(a, 'BR-3', false, f || '{"subject":"Eve"}', '[]'); failures := failures + 1; raise warning 'saved across organisations';
  exception when sqlstate 'BL005' then null; end;
  begin perform save_quote_draft(a, 'QUO-9', true, qf, two); failures := failures + 1; raise warning 'quote created across organisations';
  exception when insufficient_privilege then null; end;
  reset role;
  if (select subject from invoices where id = 'BR-3') <> 'Chantier' or (select count(*) from line_items where invoice_id = 'BR-3') <> 2 then failures := failures + 1; raise warning 'draft changed without the right'; end if;
  if failures > 0 then raise exception '% check(s) failed', failures; end if;
end $$;
