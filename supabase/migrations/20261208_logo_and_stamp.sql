-- PRO-252: the organisation's logo and company stamp (« cachet ») on its documents.
--
-- 1. organizations.logo_path / stamp_path: the current images, PNG files in the private bucket
--    « branding », under the organisation's folder. Only its administrators change them.
-- 2. invoices / credit_notes: « stamped » (asked when issuing) and stamp_path (the stamp the
--    database froze at issue). Replacing the stamp later leaves issued documents as they were:
--    stamp files are never overwritten, each upload gets a new name.
--    Drafts never carry a stamp. Quotes have none (no column).
-- 3. org_stamp_log: who added, replaced or removed the stamp, and when (append-only).
--
-- The stamp is not an electronic signature: it reproduces the paper stamp on the PDF.

-- ── 1. Current logo and stamp ───────────────────────────────────────────────
alter table public.organizations add column if not exists logo_path  text;
alter table public.organizations add column if not exists stamp_path text;

-- A path always points inside the organisation's own folder
alter table public.organizations drop constraint if exists organizations_logo_path_own;
alter table public.organizations add constraint organizations_logo_path_own
  check (logo_path is null or split_part(logo_path, '/', 1) = id::text);
alter table public.organizations drop constraint if exists organizations_stamp_path_own;
alter table public.organizations add constraint organizations_stamp_path_own
  check (stamp_path is null or split_part(stamp_path, '/', 1) = id::text);

-- Only administrators change the logo or the stamp (the other settings follow their own rules)
create or replace function public.protect_org_branding()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') not in ('authenticated', 'anon') then return new; end if;
  if (new.logo_path, new.stamp_path) is distinct from (old.logo_path, old.stamp_path)
     and new.id not in (select public.my_admin_org_ids()) then
    raise exception 'branding_admins_only'
      using errcode = '42501', detail = 'Only administrators change the logo or the stamp.';
  end if;
  return new;
end;
$$;

drop trigger if exists protect_org_branding on public.organizations;
create trigger protect_org_branding
  before update on public.organizations
  for each row execute function public.protect_org_branding();

-- ── 2. The stamp on issued documents, frozen by the database ────────────────
alter table public.invoices     add column if not exists stamped    boolean not null default false;
alter table public.invoices     add column if not exists stamp_path text;
alter table public.credit_notes add column if not exists stamped    boolean not null default false;
alter table public.credit_notes add column if not exists stamp_path text;

-- At issue: stamp_path := the organisation's current stamp when « stamped » was asked.
-- Before: none. After: neither column changes. The app never sets stamp_path itself.
create or replace function public.freeze_document_stamp()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' and old.status <> 'draft' then
    new.stamped    := old.stamped;
    new.stamp_path := old.stamp_path;
    return new;
  end if;
  if new.status = 'draft' then
    new.stamp_path := null;
    return new;
  end if;
  -- Being issued now
  new.stamp_path := case when new.stamped
                         then (select o.stamp_path from organizations o where o.id = new.org_id)
                    end;
  new.stamped := new.stamp_path is not null;
  return new;
end;
$$;

drop trigger if exists invoice_freeze_stamp on public.invoices;
create trigger invoice_freeze_stamp
  before insert or update on public.invoices
  for each row execute function public.freeze_document_stamp();

drop trigger if exists credit_note_freeze_stamp on public.credit_notes;
create trigger credit_note_freeze_stamp
  before insert or update on public.credit_notes
  for each row execute function public.freeze_document_stamp();

-- ── 3. Stamp history ────────────────────────────────────────────────────────
create table if not exists public.org_stamp_log (
  id          bigserial   primary key,
  org_id      uuid        not null references public.organizations(id) on delete cascade,
  action      text        not null check (action in ('added', 'replaced', 'removed')),
  stamp_path  text,
  actor       uuid,
  actor_name  text,
  at          timestamptz not null default now()
);
create index if not exists org_stamp_log_org on public.org_stamp_log (org_id, at desc);

alter table public.org_stamp_log enable row level security;
drop policy if exists "org_stamp_log: admins read" on public.org_stamp_log;
create policy "org_stamp_log: admins read" on public.org_stamp_log
  for select using (org_id in (select public.my_admin_org_ids()));
-- No insert, update or delete policy: only the trigger below writes it

create or replace function public.log_org_stamp()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.stamp_path is not distinct from old.stamp_path then return new; end if;
  insert into org_stamp_log (org_id, action, stamp_path, actor, actor_name)
  values (new.id,
          case when old.stamp_path is null then 'added' when new.stamp_path is null then 'removed' else 'replaced' end,
          coalesce(new.stamp_path, old.stamp_path),
          auth.uid(),
          case when auth.uid() is not null then public.member_display_name(auth.uid()) end);
  return new;
end;
$$;

drop trigger if exists log_org_stamp on public.organizations;
create trigger log_org_stamp
  after update of stamp_path on public.organizations
  for each row execute function public.log_org_stamp();

-- ── Files: private bucket « branding », one folder per organisation ─────────
-- PNG only: the app turns every upload into a PNG (and clears a stamp's white background) first.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('branding', 'branding', false, 2097152, array['image/png'])
on conflict (id) do update set public = false, file_size_limit = 2097152, allowed_mime_types = array['image/png'];

drop policy if exists "branding: members read"    on storage.objects;
drop policy if exists "branding: admins upload"   on storage.objects;
-- Members read them: their documents are drawn in the browser. No update or delete policy:
-- a file, once uploaded, stays as it is (issued documents point to it).
create policy "branding: members read" on storage.objects for select
  using (bucket_id = 'branding' and (storage.foldername(name))[1] in (select o::text from public.my_org_ids() o));
create policy "branding: admins upload" on storage.objects for insert
  with check (bucket_id = 'branding' and (storage.foldername(name))[1] in (select o::text from public.my_admin_org_ids() o));
