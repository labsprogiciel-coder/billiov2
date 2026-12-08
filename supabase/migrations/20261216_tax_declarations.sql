-- Fiscalité (lot 4): the « Marquer déclarée » marks, shared by the organisation's users and devices.
-- Until now they were kept in each browser (localStorage); the app moves the marks it finds there
-- into this table the first time a user who may post opens the organisation (src/lib/tax-declarations.ts).
--
-- One row per deadline marked declared: deadline_key is the stable id the calendar builds
-- (src/lib/tax-calendar.ts: « tva-2026-11 », « iuts-2026-T1 », « is-2026 »…), declared_on the day it
-- was marked, amount the amount shown then (F CFA), label the deadline's wording then.
-- « Remettre à déclarer » deletes the row; marking again inserts it. There is no update.
--
-- Who:
--   * every member of the organisation reads the marks (my_org_ids), observers included;
--   * the roles that post accounting mark and unmark (my_posting_org_ids: owner, admin, accountant,
--     not in a suspended organisation; 20261206_platform_admin.sql); members and observers cannot;
--   * declared_by is the signed-in caller, stamped by the trigger tax_declarations_stamp (whatever the
--     client sends), and created_at is now().
--
-- Uses my_org_ids (20261103) and my_posting_org_ids (20261206). Safe to run more than once.

create table if not exists public.tax_declarations (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references public.organizations(id) on delete cascade,
  deadline_key text not null,
  declared_on  date not null,
  amount       numeric,
  label        text,
  declared_by  uuid default auth.uid() references auth.users(id) on delete set null,
  created_at   timestamptz not null default now(),
  constraint tax_declarations_org_deadline unique (org_id, deadline_key),
  -- The calendar's keys: letters, digits and dashes (« iuts-2026-T1 » has a capital T)
  constraint tax_declarations_key_format check (deadline_key ~ '^[A-Za-z0-9-]{1,64}$'),
  constraint tax_declarations_label_length check (label is null or char_length(label) <= 200)
);

-- ── Who marked it, and when: not the client's to say ────────────────────────
-- Not SECURITY DEFINER: current_user is the caller's role. A signed-in user (role authenticated)
-- always gets their own id and now(); the service role (no signed-in user) keeps what it sends.
create or replace function public.stamp_tax_declaration()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user in ('authenticated', 'anon') then
    new.declared_by := auth.uid();
    new.created_at  := now();
  end if;
  return new;
end;
$$;
revoke all on function public.stamp_tax_declaration() from public, anon, authenticated;

drop trigger if exists tax_declarations_stamp on public.tax_declarations;
create trigger tax_declarations_stamp
  before insert on public.tax_declarations
  for each row execute function public.stamp_tax_declaration();

-- ── Row level security ──────────────────────────────────────────────────────
alter table public.tax_declarations enable row level security;

drop policy if exists "tax_declarations: members read"   on public.tax_declarations;
drop policy if exists "tax_declarations: posters insert" on public.tax_declarations;
drop policy if exists "tax_declarations: posters delete" on public.tax_declarations;
create policy "tax_declarations: members read" on public.tax_declarations for select
  using (org_id in (select public.my_org_ids()));
create policy "tax_declarations: posters insert" on public.tax_declarations for insert
  with check (org_id in (select public.my_posting_org_ids()));
create policy "tax_declarations: posters delete" on public.tax_declarations for delete
  using (org_id in (select public.my_posting_org_ids()));
-- (no update policy: unmark = delete, mark again = insert)

revoke all on public.tax_declarations from anon;
revoke update, truncate on public.tax_declarations from authenticated;
grant select, insert, delete on public.tax_declarations to authenticated;
