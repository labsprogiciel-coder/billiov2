-- Checks 20261206_platform_admin.sql: only a platform admin reads or changes anything; a payment
-- extends the subscription after what is already paid; past its date an organisation counts as
-- Solo; a suspended organisation writes nothing; modules; every action is logged, for good.
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create or replace function auth.role() returns text language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.role', true), '') $$;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb, last_sign_in_at timestamptz);
create role anon; create role authenticated;
grant usage on schema auth to authenticated;
insert into auth.users values
  ('00000000-0000-0000-0000-0000000000aa', 'serge@example.invalid', '{"first_name": "Serge"}', now()),
  ('00000000-0000-0000-0000-0000000000bb', 'awa@example.invalid',   '{"first_name": "Awa"}',   now() - interval '2 days'),
  ('00000000-0000-0000-0000-0000000000cc', 'paul@example.invalid',  '{"first_name": "Paul"}',  null);
create table public.organizations (
  id uuid primary key, name text, ifu text, email text, phone text, city text, country text default 'Burkina Faso', created_at timestamptz not null default now(),
  plan text not null default 'solo', plan_status text not null default 'free',
  plan_renews_at timestamptz, trial_ends_at timestamptz
);
create table public.org_members (org_id uuid, user_id uuid, role text);
create table public.invoices (
  id text not null, org_id uuid not null references public.organizations, status text not null default 'draft',
  created_at timestamptz not null default now(), primary key (org_id, id)
);
create table public.quotes (org_id uuid, id text, issued_at date not null default current_date);
create table public.clients (org_id uuid, code text);
create function public.member_display_name(p_user uuid) returns text language sql stable security definer
  as $$ select raw_user_meta_data ->> 'first_name' from auth.users where id = p_user $$;
insert into organizations (id, name, ifu, email, phone) values
  ('00000000-0000-0000-0000-00000000000a', 'Quincaillerie du Kadiogo', '00180457 Z', 'contact@kadiogo.example', '70 00 00 00'),
  ('00000000-0000-0000-0000-00000000000b', 'Garage Tampouy', '00156902 R', 'garage@tampouy.example', '76 11 22 33');
insert into org_members values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000bb', 'owner'),
  ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000cc', 'owner');
insert into quotes (org_id, id) values ('00000000-0000-0000-0000-00000000000a', 'D1');
insert into clients values ('00000000-0000-0000-0000-00000000000a', 'C1'), ('00000000-0000-0000-0000-00000000000a', 'C2');
grant select, insert, update on organizations, invoices to authenticated;

\i ../migrations/20261111_solo_limit_and_plan_protection.sql
\i ../migrations/20261206_platform_admin.sql
\i ../migrations/20261207_admin_payments.sql
-- Twice: safe to run again
\i ../migrations/20261206_platform_admin.sql

-- Serge runs Billio. Added here as in the SQL editor.
insert into platform_admins (user_id) values ('00000000-0000-0000-0000-0000000000aa');

do $$
declare
  a     constant uuid := '00000000-0000-0000-0000-00000000000a';
  b     constant uuid := '00000000-0000-0000-0000-00000000000b';
  serge constant uuid := '00000000-0000-0000-0000-0000000000aa';
  awa   constant uuid := '00000000-0000-0000-0000-0000000000bb';
  today constant date := (now() at time zone 'UTC')::date;
  failures int := 0;
  j jsonb; d date; n int; i int; call text;
begin
  set local role authenticated;
  perform set_config('request.jwt.claim.role', 'authenticated', true);

  -- ── 1. Someone who is not a platform admin gets nothing ──
  perform set_config('request.jwt.claim.sub', awa::text, true);
  if is_platform_admin() then failures := failures + 1; raise warning 'Awa is a platform admin'; end if;
  foreach call in array array[
    'select admin_overview()',
    'select admin_list_orgs()',
    format('select admin_get_org(%L)', a),
    format('select admin_set_plan(%L, ''business'')', a),
    format('select admin_grant_trial(%L, ''business'', 14)', a),
    format('select admin_extend(%L, current_date + 30)', a),
    format('select admin_record_payment(%L, ''business'', ''cheque'', 25000, current_date, 1)', a),
    format('select admin_set_suspended(%L, true, ''x'')', b),
    format('select admin_set_module(%L, ''stock'', true)', a),
    'select admin_list_payments()'
  ] loop
    begin
      execute call;
      failures := failures + 1; raise warning 'not an admin, yet allowed: %', call;
    exception when insufficient_privilege then null; end;
  end loop;
  -- The tables and the internal helpers are closed to the app
  foreach call in array array[
    'select * from platform_admins', 'select * from subscription_payments', 'select * from platform_admin_log',
    format('insert into platform_admins values (%L)', awa),
    'select * from admin_org_rows()', format('select admin_begin(%L)', a), format('select org_effective_plan(%L)', a)
  ] loop
    begin
      execute call;
      failures := failures + 1; raise warning 'the app reached: %', call;
    exception when insufficient_privilege then null; end;
  end loop;
  -- An organisation's owner can't give herself a plan, modules, or lift a suspension
  foreach call in array array[
    'plan = ''cabinet''', 'modules = ''{"stock": true}''', 'suspended_at = null, suspended_reason = ''x''', 'suspended_at = now()'
  ] loop
    begin
      execute format('update organizations set %s where id = %L', call, a);
      failures := failures + 1; raise warning 'the owner set: %', call;
    exception when insufficient_privilege then null; end;
  end loop;
  -- …nor by opening the door herself
  begin
    perform set_config('billio.admin_action', 'on', true);
    update organizations set plan = 'cabinet' where id = a;
    failures := failures + 1; raise warning 'the owner changed her plan with billio.admin_action';
  exception when insufficient_privilege then null; end;
  perform set_config('billio.admin_action', '', true);
  update organizations set name = 'Quincaillerie du Kadiogo SARL' where id = a;

  -- ── 2. The admin reads ──
  perform set_config('request.jwt.claim.sub', serge::text, true);
  if not is_platform_admin() then failures := failures + 1; raise warning 'Serge is not a platform admin'; end if;
  j := admin_list_orgs();
  if jsonb_array_length(j) <> 2 then failures := failures + 1; raise warning 'list: % organisations', jsonb_array_length(j); end if;
  if jsonb_array_length(admin_list_orgs('00180457')) <> 1 or jsonb_array_length(admin_list_orgs('TAMPOUY')) <> 1
     or jsonb_array_length(admin_list_orgs('awa@example')) <> 1 or jsonb_array_length(admin_list_orgs('70000000')) <> 1
     or jsonb_array_length(admin_list_orgs('%')) <> 0 then
    failures := failures + 1; raise warning 'search is wrong';
  end if;
  j := admin_get_org(a);
  if j #>> '{org,state}' <> 'free' or (j #>> '{usage,clients}')::int <> 2 or (j #>> '{usage,quotes_month}')::int <> 1
     or j #>> '{org,country}' <> 'Burkina Faso' or j #>> '{team,0,name}' <> 'Awa' or j #>> '{team,0,role}' <> 'owner' then
    failures := failures + 1; raise warning 'record is wrong: %', j;
  end if;

  -- ── 3. A trial, then payments ──
  perform admin_grant_trial(a, 'business', 14);
  j := admin_get_org(a) -> 'org';
  if j ->> 'state' <> 'trial' or (j ->> 'trial_until')::date <> today + 14 or j ->> 'effective_plan' <> 'business' then
    failures := failures + 1; raise warning 'trial is wrong: %', j;
  end if;
  -- A first payment of 1 month starts after the trial
  d := admin_record_payment(a, 'business', 'mobile_money', 25000, today, 1, null, ' PP241124 ', null, null);
  if d <> (today + 15 + interval '1 month')::date - 1 then failures := failures + 1; raise warning 'first payment pays until %', d; end if;
  -- A second one, of 3 months, follows the first
  d := admin_record_payment(a, 'business', 'cheque', 75000, today, 3, null, '0045893', 'Coris Bank', null);
  if d <> (((today + 15 + interval '1 month')::date) + interval '3 months')::date - 1 then
    failures := failures + 1; raise warning 'second payment pays until %', d;
  end if;
  j := admin_get_org(a);
  if j #>> '{org,state}' <> 'paid' or (j #>> '{org,paid_until}')::date <> d or j #>> '{org,plan_status}' <> 'active'
     or jsonb_array_length(j -> 'payments') <> 2 or j #>> '{payments,0,reference}' <> '0045893' or j #>> '{payments,1,reference}' <> 'PP241124'
     or j #>> '{payments,0,created_by_name}' <> 'Serge' then
    failures := failures + 1; raise warning 'after two payments: %', j;
  end if;
  -- Up to a date
  d := admin_record_payment(b, 'cabinet', 'cash', 10000, today, null, today + 9);
  if d <> today + 9 or admin_get_org(b) #>> '{org,state}' <> 'due' then failures := failures + 1; raise warning 'payment up to a date: %', d; end if;
  -- Refused: no period or both, a date before the start, a future receipt, a bad amount, method or plan
  foreach call in array array[
    format('select admin_record_payment(%L, ''business'', ''cheque'', 1, current_date)', a),
    format('select admin_record_payment(%L, ''business'', ''cheque'', 1, current_date, 1, current_date + 400)', a),
    format('select admin_record_payment(%L, ''business'', ''cheque'', 1, current_date, null, current_date)', a),
    format('select admin_record_payment(%L, ''business'', ''cheque'', 1, current_date + 1, 1)', a),
    format('select admin_record_payment(%L, ''business'', ''cheque'', 0, current_date, 1)', a),
    format('select admin_record_payment(%L, ''business'', ''bitcoin'', 1, current_date, 1)', a),
    format('select admin_record_payment(%L, ''solo'', ''cheque'', 1, current_date, 1)', a),
    format('select admin_record_payment(%L, ''business'', ''cheque'', 1, current_date, 0)', a),
    'select admin_record_payment(''00000000-0000-0000-0000-0000000000ff'', ''business'', ''cheque'', 1, current_date, 1)',
    format('select admin_set_plan(%L, ''gold'')', a), format('select admin_grant_trial(%L, ''business'', 0)', a),
    format('select admin_extend(%L, current_date - 1)', a), format('select admin_set_module(%L, ''crm'', true)', a),
    format('select admin_set_suspended(%L, true, ''  '')', a)
  ] loop
    begin
      execute call;
      failures := failures + 1; raise warning 'accepted: %', call;
    exception when sqlstate 'BL006' then null; end;
  end loop;
  if jsonb_array_length(admin_get_org(a) -> 'payments') + jsonb_array_length(admin_get_org(b) -> 'payments') <> 3 then failures := failures + 1; raise warning 'a refused payment was kept'; end if;

  -- Every payment, newest first, with its organisation
  j := admin_list_payments();
  if jsonb_array_length(j) <> 3 or j #>> '{0,org_name}' is null or j #>> '{0,org_ifu}' is null
     or (j #>> '{0,received_on}')::date < (j #>> '{2,received_on}')::date then
    failures := failures + 1; raise warning 'payments list: %', j;
  end if;

  -- ── 4. Past its date, an organisation counts as Solo ──
  reset role;
  perform set_config('request.jwt.claim.role', '', true);
  update organizations set plan_renews_at = now() - interval '1 day' where id = b;
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  set local role authenticated;
  j := admin_get_org(b) -> 'org';
  if j ->> 'state' <> 'expired' or j ->> 'effective_plan' <> 'solo' or j ->> 'plan' <> 'cabinet' then
    failures := failures + 1; raise warning 'expired organisation: %', j;
  end if;
  for i in 1..5 loop insert into invoices (id, org_id, status) values ('E-' || i, b, 'pending'); end loop;
  begin
    insert into invoices (id, org_id, status) values ('E-6', b, 'pending');
    failures := failures + 1; raise warning 'an expired organisation issued a 6th invoice';
  exception when sqlstate 'BL001' then null; end;
  -- A paid one has no limit; and a payment brings the expired one back, from today
  for i in 1..7 loop insert into invoices (id, org_id, status) values ('P-' || i, a, 'pending'); end loop;
  d := admin_record_payment(b, 'cabinet', 'transfer', 40000, today, 1);
  if d <> (today + interval '1 month')::date - 1 then failures := failures + 1; raise warning 'payment after expiry pays until %', d; end if;
  insert into invoices (id, org_id, status) values ('E-6', b, 'pending');
  -- Extended without a payment
  perform admin_extend(b, today + 90, 'geste commercial');
  if (admin_get_org(b) #>> '{org,paid_until}')::date <> today + 90 then failures := failures + 1; raise warning 'extend is wrong'; end if;
  -- A plan set by hand to Solo loses its dates; back to a paid plan it has no end date
  perform admin_set_plan(b, 'solo', 'fin de contrat');
  j := admin_get_org(b) -> 'org';
  if j ->> 'state' <> 'free' or j ->> 'paid_until' is not null then failures := failures + 1; raise warning 'set to solo: %', j; end if;
  begin
    perform admin_extend(b, today + 30);
    failures := failures + 1; raise warning 'extended a Solo organisation';
  exception when sqlstate 'BL006' then null; end;
  perform admin_set_plan(b, 'enterprise');
  j := admin_get_org(b) -> 'org';
  if j ->> 'state' <> 'paid' or j ->> 'paid_until' is not null or j ->> 'effective_plan' <> 'enterprise' then
    failures := failures + 1; raise warning 'set to enterprise: %', j;
  end if;

  -- ── 5. Overview ──
  j := admin_overview();
  if (j ->> 'orgs')::int <> 2 or (j ->> 'active')::int <> 2 or (j ->> 'invoices_month')::int <> 13 or (j ->> 'paid')::int <> 2 then
    failures := failures + 1; raise warning 'overview: %', j;
  end if;
  if jsonb_array_length(admin_list_orgs('', 'paying')) <> 2 or jsonb_array_length(admin_list_orgs('', 'expired')) <> 0 then
    failures := failures + 1; raise warning 'filters are wrong';
  end if;

  -- ── 6. Suspension: reads go on, writes stop ──
  perform admin_set_suspended(a, true, 'Chèque impayé');
  perform admin_set_suspended(a, true, 'Chèque impayé');  -- twice changes nothing
  j := admin_get_org(a) -> 'org';
  if j ->> 'state' <> 'suspended' or j ->> 'suspended_reason' <> 'Chèque impayé' then failures := failures + 1; raise warning 'suspended: %', j; end if;
  perform set_config('request.jwt.claim.sub', awa::text, true);
  if exists (select 1 from my_writer_org_ids()) or exists (select 1 from my_posting_org_ids()) then
    failures := failures + 1; raise warning 'a suspended organisation can still write';
  end if;
  perform set_config('request.jwt.claim.sub', serge::text, true);
  perform admin_set_suspended(a, false);
  perform set_config('request.jwt.claim.sub', awa::text, true);
  if not exists (select 1 from my_writer_org_ids()) or not exists (select 1 from my_posting_org_ids()) then
    failures := failures + 1; raise warning 'a resumed organisation cannot write';
  end if;
  perform set_config('request.jwt.claim.sub', serge::text, true);

  -- ── 7. Modules ──
  perform admin_set_module(a, 'stock', true);
  perform admin_set_module(a, 'assistant', false);
  if (admin_get_org(a) #> '{org,modules}') <> '{"stock": true, "assistant": false}'::jsonb then
    failures := failures + 1; raise warning 'modules: %', admin_get_org(a) #> '{org,modules}';
  end if;
  perform admin_set_module(a, 'assistant', null);
  if (admin_get_org(a) #> '{org,modules}') <> '{"stock": true}'::jsonb then failures := failures + 1; raise warning 'module not reset'; end if;

  -- ── 8. The log ──
  j := admin_get_org(a) -> 'log';
  -- trial, 2 payments, suspend, resume, 3 modules
  if jsonb_array_length(j) <> 8 then failures := failures + 1; raise warning 'log of A has % rows', jsonb_array_length(j); end if;
  if j #>> '{0,action}' <> 'module' or j #>> '{0,admin_name}' <> 'Serge' or j #>> '{7,action}' <> 'trial'
     or j #>> '{7,detail,before,plan}' <> 'solo' or j #>> '{7,detail,after,plan}' <> 'business'
     or j #>> '{4,action}' <> 'suspend' or j #>> '{4,detail,reason}' <> 'Chèque impayé' or j #>> '{4,detail,after,suspended}' <> 'true' then
    failures := failures + 1; raise warning 'log is wrong: %', j;
  end if;
  reset role;
  begin
    update platform_admin_log set action = 'x' where org_id = a;
    failures := failures + 1; raise warning 'the log was changed';
  exception when insufficient_privilege then null; end;
  begin
    delete from platform_admin_log where org_id = a;
    failures := failures + 1; raise warning 'the log was emptied';
  exception when insufficient_privilege then null; end;
  -- Deleting an organisation keeps its log, without the link
  perform set_config('request.jwt.claim.role', '', true);
  delete from invoices where org_id = b;
  delete from invoice_issuances where org_id = b;
  delete from organizations where id = b;
  select count(*) into n from platform_admin_log where org_id is null and org_name = 'Garage Tampouy';
  if n = 0 then failures := failures + 1; raise warning 'the log of a deleted organisation is gone'; end if;

  if failures > 0 then raise exception '% check(s) failed', failures; end if;
end $$;
