-- Checks 20261208_logo_and_stamp.sql: only administrators change the logo and the stamp; the stamp
-- is frozen on an invoice or a credit note when it is issued and never changes after; drafts carry
-- none; every stamp change is logged.
create schema if not exists auth;
create schema if not exists storage;
create or replace function auth.role() returns text language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.role', true), '') $$;
create or replace function auth.uid() returns uuid language sql stable
  as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (bucket_id text, name text);
create or replace function storage.foldername(name text) returns text[] language sql immutable
  as $$ select string_to_array(name, '/') $$;
create table public.organizations (id uuid primary key, name text);
create table public.org_members (org_id uuid, user_id uuid, role text);
create or replace function public.my_org_ids() returns setof uuid language sql stable
  as $$ select org_id from org_members where user_id = auth.uid() $$;
create or replace function public.my_admin_org_ids() returns setof uuid language sql stable
  as $$ select org_id from org_members where user_id = auth.uid() and role in ('owner', 'admin') $$;
create or replace function public.member_display_name(p_user uuid) returns text language sql stable
  as $$ select 'Awa Ouédraogo' $$;
create table public.invoices (org_id uuid, id text, status text, amount numeric, primary key (org_id, id));
create table public.credit_notes (id text primary key, org_id uuid, status text);

insert into organizations values ('00000000-0000-0000-0000-00000000000a', 'Quincaillerie'), ('00000000-0000-0000-0000-00000000000b', 'Autre');
insert into org_members values
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a1', 'owner'),
  ('00000000-0000-0000-0000-00000000000a', '00000000-0000-0000-0000-0000000000a2', 'member');
insert into invoices values
  ('00000000-0000-0000-0000-00000000000a', 'OLD', 'pending', 100),
  ('00000000-0000-0000-0000-00000000000a', 'D1', 'draft', 100),
  ('00000000-0000-0000-0000-00000000000a', 'D2', 'draft', 100),
  ('00000000-0000-0000-0000-00000000000a', 'D3', 'draft', 100);
insert into credit_notes values ('AV-1', '00000000-0000-0000-0000-00000000000a', 'draft');

\i ../migrations/20261208_logo_and_stamp.sql
-- Twice: safe to run again
\i ../migrations/20261208_logo_and_stamp.sql

do $$
declare
  failures int := 0;
  o constant uuid := '00000000-0000-0000-0000-00000000000a';
  p1 constant text := '00000000-0000-0000-0000-00000000000a/stamp-1.png';
  p2 constant text := '00000000-0000-0000-0000-00000000000a/stamp-2.png';
  r record;
begin
  -- Existing documents: not stamped
  if (select stamped or stamp_path is not null from invoices where id = 'OLD') then failures := failures + 1; raise warning 'old invoice stamped'; end if;

  perform set_config('request.jwt.claim.role', 'authenticated', true);
  -- A member can't change the logo or the stamp
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', true);
  begin update organizations set stamp_path = p1 where id = o; failures := failures + 1; raise warning 'member set the stamp';
  exception when sqlstate '42501' then null; end;
  begin update organizations set logo_path = o::text || '/logo-1.png' where id = o; failures := failures + 1; raise warning 'member set the logo';
  exception when sqlstate '42501' then null; end;
  -- ...but still the other settings
  update organizations set name = 'Quincaillerie du Kadiogo' where id = o;

  -- The owner can; a path outside the organisation's folder is refused
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a1', true);
  begin update organizations set stamp_path = '00000000-0000-0000-0000-00000000000b/stamp.png' where id = o; failures := failures + 1; raise warning 'foreign path accepted';
  exception when check_violation then null; end;
  update organizations set logo_path = o::text || '/logo-1.png', stamp_path = p1 where id = o;

  -- A draft never carries a stamp, even when the app sends one
  update invoices set stamped = true, stamp_path = p2 where id = 'D1';
  if (select stamp_path from invoices where id = 'D1') is not null then failures := failures + 1; raise warning 'draft carries a stamp'; end if;

  -- Issued with the stamp: the database writes the current one, whatever the app sent
  update invoices set status = 'pending', stamped = true, stamp_path = p2 where id = 'D1';
  select stamped, stamp_path into r from invoices where id = 'D1';
  if not (r.stamped and r.stamp_path = p1) then failures := failures + 1; raise warning 'stamp not frozen at issue: %', r; end if;
  -- Issued without: none
  update invoices set status = 'pending' where id = 'D2';
  select stamped, stamp_path into r from invoices where id = 'D2';
  if r.stamped or r.stamp_path is not null then failures := failures + 1; raise warning 'unstamped invoice got a stamp: %', r; end if;
  -- After issue, neither column moves
  update invoices set stamped = true, stamp_path = p2 where id = 'D2';
  update invoices set stamped = false, stamp_path = null, status = 'paid' where id = 'D1';
  if (select stamp_path from invoices where id = 'D1') is distinct from p1 or (select stamp_path from invoices where id = 'D2') is not null then
    failures := failures + 1; raise warning 'stamp changed after issue';
  end if;

  -- Replacing the stamp leaves issued invoices as they were
  update organizations set stamp_path = p2 where id = o;
  if (select stamp_path from invoices where id = 'D1') is distinct from p1 then failures := failures + 1; raise warning 'issued invoice followed the new stamp'; end if;
  -- A credit note, issued now, takes the new one; inserted issued too
  update credit_notes set status = 'issued', stamped = true where id = 'AV-1';
  if (select stamp_path from credit_notes where id = 'AV-1') is distinct from p2 then failures := failures + 1; raise warning 'credit note not stamped'; end if;
  insert into credit_notes (id, org_id, status, stamped) values ('AV-2', o, 'issued', true);
  if (select stamp_path from credit_notes where id = 'AV-2') is distinct from p2 then failures := failures + 1; raise warning 'credit note issued at once not stamped'; end if;

  -- Stamp removed: asking for it at issue gives nothing
  update organizations set stamp_path = null where id = o;
  update invoices set status = 'pending', stamped = true where id = 'D3';
  select stamped, stamp_path into r from invoices where id = 'D3';
  if r.stamped or r.stamp_path is not null then failures := failures + 1; raise warning 'stamped without a stamp: %', r; end if;

  -- History: added, replaced, removed, with who
  if (select string_agg(action || ':' || coalesce(actor_name, '?'), ',' order by id) from org_stamp_log)
     is distinct from 'added:Awa Ouédraogo,replaced:Awa Ouédraogo,removed:Awa Ouédraogo' then
    failures := failures + 1; raise warning 'log: %', (select string_agg(action, ',' order by id) from org_stamp_log);
  end if;

  -- Server code (service role) is not held by the admin rule
  perform set_config('request.jwt.claim.role', 'service_role', true);
  perform set_config('request.jwt.claim.sub', '', true);
  update organizations set logo_path = null where id = o;

  if failures > 0 then raise exception '% check(s) failed', failures; end if;
end $$;

-- The bucket is private, PNG only
do $$ begin
  if not exists (select 1 from storage.buckets where id = 'branding' and not public and allowed_mime_types = array['image/png']) then
    raise exception 'branding bucket not private PNG';
  end if;
end $$;
