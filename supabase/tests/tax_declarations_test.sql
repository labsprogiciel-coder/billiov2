-- Checks 20261216_tax_declarations.sql (the Fiscalité's « Marquer déclarée » marks, shared): who marks
-- and unmarks, who only reads, that another organisation sees nothing, one mark per deadline, that
-- declared_by is the caller whatever the client sends, and the key format.
-- Same stubs as document_trash_test.sql (auth, roles), as on Supabase.
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create or replace function auth.role() returns text language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.role', true), '') $$;
create table auth.users (id uuid primary key, email text);
create role anon; create role authenticated; create role service_role bypassrls;
grant usage on schema public, auth to anon, authenticated, service_role;
grant execute on function auth.uid(), auth.role() to anon, authenticated, service_role;
-- As on Supabase: new tables are granted to the API roles by default (the migration takes back what it must)
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
insert into auth.users values
  ('00000000-0000-0000-0000-0000000000d1', 'owner@example.invalid'),
  ('00000000-0000-0000-0000-0000000000a1', 'admin@example.invalid'),
  ('00000000-0000-0000-0000-0000000000c1', 'compta@example.invalid'),
  ('00000000-0000-0000-0000-0000000000e1', 'member@example.invalid'),
  ('00000000-0000-0000-0000-0000000000f1', 'obs@example.invalid'),
  ('00000000-0000-0000-0000-0000000000b9', 'other@example.invalid');
create table public.organizations (id uuid primary key, name text, suspended_at timestamptz);
create table public.org_members (org_id uuid, user_id uuid, role text);
insert into public.organizations (id, name) values ('00000000-0000-0000-0000-00000000000a', 'A'), ('00000000-0000-0000-0000-00000000000b', 'B');
insert into public.org_members values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000d1', 'owner'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', 'admin'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000c1', 'accountant'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000e1', 'member'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000f1', 'observer'),
  ('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000b9', 'owner');
-- my_org_ids as in 20261103_role_permissions.sql; my_posting_org_ids as in 20261206_platform_admin.sql
-- (the live one: a suspended organisation changes nothing, reading still works)
create function public.my_org_ids() returns setof uuid language sql stable security definer set search_path = public as
  $$ select org_id from org_members where user_id = auth.uid() $$;
create function public.my_posting_org_ids() returns setof uuid language sql stable security definer set search_path = public
  set row_security = off as
  $$ select m.org_id from public.org_members m
      where m.user_id = auth.uid() and m.role in ('owner', 'admin', 'accountant')
        and not exists (select 1 from public.organizations o where o.id = m.org_id and o.suspended_at is not null) $$;
grant execute on function public.my_org_ids(), public.my_posting_org_ids() to authenticated;

\i ../migrations/20261216_tax_declarations.sql
-- Twice: safe to run again
\i ../migrations/20261216_tax_declarations.sql

create function pg_temp.as_user(u text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', u, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
end $$;
-- Runs a statement; returns 'ok', or the error's code and message
create function pg_temp.try_(q text) returns text language plpgsql as $$
begin
  execute q;
  return 'ok';
exception when others then
  return sqlstate || ' ' || sqlerrm;
end $$;
-- How many rows a statement touched (RLS hides rows rather than failing on update / delete)
create function pg_temp.rows_(q text) returns int language plpgsql as $$
declare n int;
begin
  execute q;
  get diagnostics n = row_count;
  return n;
end $$;

set role authenticated;
do $$
declare
  a constant uuid := '00000000-0000-0000-0000-00000000000a';
  b constant uuid := '00000000-0000-0000-0000-00000000000b';
  owner_ constant text := '00000000-0000-0000-0000-0000000000d1';
  admin_ constant text := '00000000-0000-0000-0000-0000000000a1';
  compta constant text := '00000000-0000-0000-0000-0000000000c1';
  member_ constant text := '00000000-0000-0000-0000-0000000000e1';
  obs constant text := '00000000-0000-0000-0000-0000000000f1';
  other_ constant text := '00000000-0000-0000-0000-0000000000b9';
  failures int := 0;
  got text;
  n int;
  r public.tax_declarations;
  ins constant text := 'insert into tax_declarations (org_id, deadline_key, declared_on, amount, label) values (%L, %L, %L, %s, %L)';
begin
  -- ── Owner, admin and accountant mark ──────────────────────────────────────
  perform pg_temp.as_user(owner_);
  got := pg_temp.try_(format(ins, a, 'tva-2026-10', '2026-11-14', 980000, 'TVA CA3 — octobre 2026'));
  if got <> 'ok' then failures := failures + 1; raise warning 'owner mark: %', got; end if;
  perform pg_temp.as_user(admin_);
  got := pg_temp.try_(format(ins, a, 'iuts-2026-T1', '2026-04-10', 0, 'IUTS + TPA — T1 2026'));
  if got <> 'ok' then failures := failures + 1; raise warning 'admin mark: %', got; end if;
  perform pg_temp.as_user(compta);
  got := pg_temp.try_(format(ins, a, 'tva-2026-11', '2026-12-07', 1245000, 'TVA CA3 — novembre 2026'));
  if got <> 'ok' then failures := failures + 1; raise warning 'accountant mark: %', got; end if;
  -- Without an amount nor a label (marks moved from a browser have no label)
  got := pg_temp.try_(format('insert into tax_declarations (org_id, deadline_key, declared_on) values (%L, %L, %L)', a, 'patente-2026', '2026-12-01'));
  if got <> 'ok' then failures := failures + 1; raise warning 'accountant mark, no amount: %', got; end if;

  -- ── One mark per deadline ─────────────────────────────────────────────────
  got := pg_temp.try_(format(ins, a, 'tva-2026-11', '2026-12-08', 1, 'again'));
  if got not like '23505 %' then failures := failures + 1; raise warning 'second mark of the same deadline: %', got; end if;
  -- The app's « mark » is an insert that leaves an existing mark as it is
  got := pg_temp.try_(format(ins || ' on conflict (org_id, deadline_key) do nothing', a, 'tva-2026-11', '2026-12-08', 1, 'again'));
  if got <> 'ok' then failures := failures + 1; raise warning 'insert on conflict do nothing: %', got; end if;
  if (select (declared_on, amount) from tax_declarations where org_id = a and deadline_key = 'tva-2026-11')
     is distinct from ('2026-12-07'::date, 1245000::numeric) then
    failures := failures + 1; raise warning 'the first mark was changed';
  end if;
  -- …the same key in another organisation is another mark
  perform pg_temp.as_user(other_);
  got := pg_temp.try_(format(ins, b, 'tva-2026-11', '2026-12-03', 5, 'B'));
  if got <> 'ok' then failures := failures + 1; raise warning 'same key, other organisation: %', got; end if;

  -- ── declared_by and created_at are the server's ───────────────────────────
  perform pg_temp.as_user(compta);
  got := pg_temp.try_(format(
    'insert into tax_declarations (org_id, deadline_key, declared_on, declared_by, created_at) values (%L, %L, %L, %L, %L)',
    a, 'is-2026', '2026-12-07', owner_, '2001-01-01'));
  if got <> 'ok' then failures := failures + 1; raise warning 'insert with declared_by: %', got; end if;
  select * into r from tax_declarations where org_id = a and deadline_key = 'is-2026';
  if r.declared_by is distinct from compta::uuid then failures := failures + 1; raise warning 'declared_by spoofed: %', r.declared_by; end if;
  if r.created_at < now() - interval '1 minute' then failures := failures + 1; raise warning 'created_at spoofed: %', r.created_at; end if;
  if (select declared_by from tax_declarations where org_id = a and deadline_key = 'tva-2026-10') is distinct from owner_::uuid then
    failures := failures + 1; raise warning 'declared_by not stamped for the owner';
  end if;
  -- …and cannot be changed afterwards: no update for anyone signed in
  got := pg_temp.try_(format('update tax_declarations set declared_by = %L where org_id = %L', owner_, a));
  if got not like '42501 %' then failures := failures + 1; raise warning 'update allowed: %', got; end if;

  -- ── Bad keys are refused ──────────────────────────────────────────────────
  got := pg_temp.try_(format(ins, a, 'tva 2026/11', '2026-12-07', 0, 'x'));
  if got not like '23514 %' then failures := failures + 1; raise warning 'key with a space and a slash: %', got; end if;
  got := pg_temp.try_(format(ins, a, '', '2026-12-07', 0, 'x'));
  if got not like '23514 %' then failures := failures + 1; raise warning 'empty key: %', got; end if;
  got := pg_temp.try_(format(ins, a, repeat('a', 65), '2026-12-07', 0, 'x'));
  if got not like '23514 %' then failures := failures + 1; raise warning 'key of 65 characters: %', got; end if;
  got := pg_temp.try_(format(ins, a, 'tva-2026-12'';--', '2026-12-07', 0, 'x'));
  if got not like '23514 %' then failures := failures + 1; raise warning 'key with a quote: %', got; end if;
  got := pg_temp.try_(format(ins, a, 'tva-2026-12', '2026-12-07', 0, repeat('x', 201)));
  if got not like '23514 %' then failures := failures + 1; raise warning 'label of 201 characters: %', got; end if;

  -- ── Member and observer read, but cannot mark nor unmark ──────────────────
  foreach got in array array[member_, obs] loop
    perform pg_temp.as_user(got);
    select count(*) into n from tax_declarations;
    if n <> 5 then failures := failures + 1; raise warning '% reads % marks, not 5', got, n; end if;
  end loop;
  perform pg_temp.as_user(member_);
  got := pg_temp.try_(format(ins, a, 'tva-2026-12', '2027-01-10', 0, 'x'));
  if got not like '42501 %' then failures := failures + 1; raise warning 'member mark: %', got; end if;
  n := pg_temp.rows_(format('delete from tax_declarations where org_id = %L', a));
  if n <> 0 then failures := failures + 1; raise warning 'member unmarked % marks', n; end if;
  perform pg_temp.as_user(obs);
  got := pg_temp.try_(format(ins, a, 'tva-2026-12', '2027-01-10', 0, 'x'));
  if got not like '42501 %' then failures := failures + 1; raise warning 'observer mark: %', got; end if;
  n := pg_temp.rows_(format('delete from tax_declarations where org_id = %L', a));
  if n <> 0 then failures := failures + 1; raise warning 'observer unmarked % marks', n; end if;

  -- ── Another organisation neither reads nor writes ─────────────────────────
  perform pg_temp.as_user(other_);
  select count(*) into n from tax_declarations;
  if n <> 1 then failures := failures + 1; raise warning 'organisation B reads % marks, not its 1', n; end if;
  if exists (select 1 from tax_declarations where org_id = a) then failures := failures + 1; raise warning 'organisation B reads A'; end if;
  got := pg_temp.try_(format(ins, a, 'tva-2026-12', '2027-01-10', 0, 'x'));
  if got not like '42501 %' then failures := failures + 1; raise warning 'organisation B marks for A: %', got; end if;
  n := pg_temp.rows_(format('delete from tax_declarations where org_id = %L', a));
  if n <> 0 then failures := failures + 1; raise warning 'organisation B unmarked % of A', n; end if;
  -- …and A's posters cannot write in B either
  perform pg_temp.as_user(admin_);
  got := pg_temp.try_(format(ins, b, 'tva-2026-12', '2027-01-10', 0, 'x'));
  if got not like '42501 %' then failures := failures + 1; raise warning 'A admin marks for B: %', got; end if;
  if exists (select 1 from tax_declarations where org_id = b) then failures := failures + 1; raise warning 'A admin reads B'; end if;

  -- ── Owner, admin and accountant unmark; marking again works ───────────────
  perform pg_temp.as_user(owner_);
  n := pg_temp.rows_(format('delete from tax_declarations where org_id = %L and deadline_key = %L', a, 'iuts-2026-T1'));
  if n <> 1 then failures := failures + 1; raise warning 'owner unmark: % rows', n; end if;
  perform pg_temp.as_user(admin_);
  n := pg_temp.rows_(format('delete from tax_declarations where org_id = %L and deadline_key = %L', a, 'patente-2026'));
  if n <> 1 then failures := failures + 1; raise warning 'admin unmark: % rows', n; end if;
  perform pg_temp.as_user(compta);
  n := pg_temp.rows_(format('delete from tax_declarations where org_id = %L and deadline_key = %L', a, 'tva-2026-11'));
  if n <> 1 then failures := failures + 1; raise warning 'accountant unmark: % rows', n; end if;
  got := pg_temp.try_(format(ins, a, 'tva-2026-11', '2026-12-09', 1245000, 'TVA CA3 — novembre 2026'));
  if got <> 'ok' then failures := failures + 1; raise warning 'mark again after unmark: %', got; end if;
  select count(*) into n from tax_declarations where org_id = a;
  if n <> 3 then failures := failures + 1; raise warning 'A has % marks, not 3', n; end if;

  if failures > 0 then raise exception '% check(s) failed', failures; end if;
end $$;

-- ── A suspended organisation: its posters neither mark nor unmark, its members still read ──
update public.organizations set suspended_at = now() where id = '00000000-0000-0000-0000-00000000000a';
set role authenticated;
do $$
declare
  a constant uuid := '00000000-0000-0000-0000-00000000000a';
  ins constant text := 'insert into tax_declarations (org_id, deadline_key, declared_on, amount, label) values (%L, %L, %L, %s, %L)';
  failures int := 0;
  u text;
  got text;
  n int;
begin
  foreach u in array array['00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1'] loop
    perform pg_temp.as_user(u);
    got := pg_temp.try_(format(ins, a, 'tva-2026-12', '2027-01-10', 0, 'x'));
    if got not like '42501 %' then failures := failures + 1; raise warning '% marks in a suspended organisation: %', u, got; end if;
    n := pg_temp.rows_(format('delete from tax_declarations where org_id = %L', a));
    if n <> 0 then failures := failures + 1; raise warning '% unmarked % marks in a suspended organisation', u, n; end if;
  end loop;
  foreach u in array array['00000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000f1'] loop
    perform pg_temp.as_user(u);
    select count(*) into n from tax_declarations where org_id = a;
    if n <> 3 then failures := failures + 1; raise warning '% reads % marks of the suspended organisation, not 3', u, n; end if;
  end loop;
  if failures > 0 then raise exception '% check(s) failed', failures; end if;
end $$;
reset role;
update public.organizations set suspended_at = null where id = '00000000-0000-0000-0000-00000000000a';

-- ── Not signed in: nothing ──────────────────────────────────────────────────
reset role;
set role anon;
do $$
declare got text;
begin
  got := pg_temp.try_('select count(*) from public.tax_declarations');
  if got not like '42501 %' then raise exception 'anon reads tax_declarations: %', got; end if;
  got := pg_temp.try_($q$insert into public.tax_declarations (org_id, deadline_key, declared_on) values ('00000000-0000-0000-0000-00000000000a', 'x', '2026-01-01')$q$);
  if got not like '42501 %' then raise exception 'anon inserts into tax_declarations: %', got; end if;
end $$;
reset role;

-- ── An organisation removed takes its marks with it ─────────────────────────
delete from public.organizations where id = '00000000-0000-0000-0000-00000000000b';
do $$
begin
  if exists (select 1 from public.tax_declarations where org_id = '00000000-0000-0000-0000-00000000000b') then
    raise exception 'marks of a removed organisation are kept';
  end if;
end $$;
