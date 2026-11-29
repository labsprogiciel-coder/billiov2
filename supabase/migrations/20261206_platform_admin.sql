-- Platform admin (PRO-250): Billio's own back office, on /admin.
--
--   - platform_admins: the users who run Billio. Rows are added in the SQL editor only; nobody can
--     read or change the table from the app.
--   - organizations.suspended_at / suspended_reason: a suspended organisation can read its data
--     and change nothing (see the two helpers at the end).
--   - organizations.modules: stock, accounting, assistant switched on or off for one organisation,
--     whatever its plan. A missing key means « as the plan and the build say ».
--   - subscription_payments: a payment received outside the app (cheque, mobile money, cash,
--     transfer) and the period it pays for.
--   - platform_admin_log: one row per admin action, with the values before and after. Rows are
--     never changed or removed.
--   - organizations.plan_renews_at is the date the subscription is paid until. Past that date
--     (or past trial_ends_at for a trial) the organisation counts as Solo: org_effective_plan().
--     Nothing is removed; a payment brings the plan back.
--   - Every change goes through an admin_* function, which checks the caller and writes the log in
--     the same transaction.
-- Safe to run more than once.

-- ── 1. Who is a platform admin ──────────────────────────────────────────────
create table if not exists public.platform_admins (
  user_id    uuid        primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.platform_admins enable row level security;
revoke all on public.platform_admins from anon, authenticated;

create or replace function public.is_platform_admin()
returns boolean
language sql stable security definer
set search_path = public
as $$
  select exists (select 1 from public.platform_admins a where a.user_id = auth.uid());
$$;
revoke all on function public.is_platform_admin() from public, anon;
grant execute on function public.is_platform_admin() to authenticated;

create or replace function public.require_platform_admin()
returns void
language plpgsql stable security definer
set search_path = public
as $$
begin
  if not public.is_platform_admin() then
    raise exception 'not_platform_admin' using errcode = '42501', hint = 'not_platform_admin';
  end if;
end;
$$;
revoke all on function public.require_platform_admin() from public, anon, authenticated;

-- ── 2. Organisation columns ─────────────────────────────────────────────────
alter table public.organizations add column if not exists suspended_at     timestamptz;
alter table public.organizations add column if not exists suspended_reason text;
alter table public.organizations add column if not exists modules          jsonb not null default '{}'::jsonb;

-- The plan, its dates, the suspension and the modules belong to Billio. A request made with a
-- user's token changes them only from inside an admin_* function (which sets billio.admin_action
-- for the transaction, after checking the caller).
create or replace function public.protect_org_plan()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if coalesce(auth.role(), '') in ('authenticated', 'anon') and (
       new.plan             is distinct from old.plan
    or new.plan_status      is distinct from old.plan_status
    or new.plan_renews_at   is distinct from old.plan_renews_at
    or new.trial_ends_at    is distinct from old.trial_ends_at
    or new.suspended_at     is distinct from old.suspended_at
    or new.suspended_reason is distinct from old.suspended_reason
    or new.modules          is distinct from old.modules
  ) and not (coalesce(current_setting('billio.admin_action', true), '') = 'on' and public.is_platform_admin()) then
    raise exception 'the plan can only be changed by Billio' using errcode = '42501';
  end if;
  return new;
end;
$$;

-- ── 3. The plan that applies today ──────────────────────────────────────────
create or replace function public.org_effective_plan(p_org uuid)
returns text
language sql stable security definer
set search_path = public
as $$
  select case
           when o.plan = 'solo' then 'solo'
           when o.plan_status = 'trialing' and o.trial_ends_at is not null and o.trial_ends_at < now() then 'solo'
           when o.plan_status <> 'trialing' and o.plan_renews_at is not null and o.plan_renews_at < now() then 'solo'
           else o.plan
         end
    from public.organizations o
   where o.id = p_org;
$$;
revoke all on function public.org_effective_plan(uuid) from public, anon, authenticated;

-- The Solo monthly limit (20261111) now follows the plan that applies today: an organisation
-- whose subscription has run out issues 5 invoices a month, like any Solo. Same function as
-- before, except the line that reads the plan.
create or replace function public.enforce_solo_invoice_limit()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  c_limit constant int := 5;
  v_plan  text;
  v_count int;
  v_month timestamptz := date_trunc('month', now() at time zone 'UTC') at time zone 'UTC';
begin
  -- first_issued_at belongs to the database: keep the stored value, never the client's
  if tg_op = 'UPDATE' then
    -- Moving an issued invoice to another organisation would move its slot too
    if new.org_id is distinct from old.org_id and old.first_issued_at is not null then
      raise exception 'an issued invoice cannot change organisation' using errcode = '42501';
    end if;
    new.first_issued_at := old.first_issued_at;
  else
    new.first_issued_at := null;
  end if;

  -- Drafts, and invoices that were already issued once, don't count (again)
  if new.status = 'draft' or new.first_issued_at is not null then
    return new;
  end if;

  new.first_issued_at := now();

  v_plan := public.org_effective_plan(new.org_id);
  if v_plan = 'solo' then
    -- Serialise concurrent issues for the same organisation
    perform pg_advisory_xact_lock(hashtext('solo_invoice_limit:' || new.org_id::text));
    select count(*) into v_count
      from public.invoice_issuances
     where org_id = new.org_id
       and issued_at >= v_month;
    if v_count >= c_limit then
      raise exception 'solo_invoice_limit'
        using errcode = 'BL001',  -- Billio: Solo limit (the app matches this code)
              detail  = format('The Solo plan allows %s issued invoices per month.', c_limit),
              hint    = 'Upgrade to Business for unlimited invoices.';
    end if;
  end if;

  -- Rolled back with the invoice if the insert or update fails
  insert into public.invoice_issuances (org_id, invoice_id, issued_at)
  values (new.org_id, new.id, new.first_issued_at);
  return new;
end;
$$;

-- ── 4. Payments received and the admin log ──────────────────────────────────
create table if not exists public.subscription_payments (
  id              uuid        primary key default gen_random_uuid(),
  org_id          uuid        not null references public.organizations(id) on delete cascade,
  method          text        not null,
  amount          numeric     not null,
  received_on     date        not null,
  reference       text,
  bank            text,
  note            text,
  plan            text        not null,
  period_from     date        not null,
  period_to       date        not null,
  created_by      uuid        references auth.users(id) on delete set null,
  created_by_name text,
  created_at      timestamptz not null default clock_timestamp(),
  constraint subscription_payments_method_check check (method in ('mobile_money', 'cheque', 'cash', 'transfer')),
  constraint subscription_payments_amount_check check (amount > 0),
  constraint subscription_payments_plan_check   check (plan in ('business', 'cabinet', 'enterprise')),
  constraint subscription_payments_period_check check (period_to >= period_from)
);
create index if not exists subscription_payments_org on public.subscription_payments (org_id, received_on desc, created_at desc);
alter table public.subscription_payments enable row level security;
revoke all on public.subscription_payments from anon, authenticated;

create table if not exists public.platform_admin_log (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default clock_timestamp(),
  admin_id   uuid        references auth.users(id) on delete set null,
  admin_name text,
  org_id     uuid        references public.organizations(id) on delete set null,
  org_name   text,
  action     text        not null,
  detail     jsonb       not null default '{}'::jsonb
);
create index if not exists platform_admin_log_org on public.platform_admin_log (org_id, at desc);
alter table public.platform_admin_log enable row level security;
revoke all on public.platform_admin_log from anon, authenticated;

create or replace function public.platform_admin_log_is_append_only()
returns trigger
language plpgsql
as $$
begin
  -- Deleting an organisation empties org_id (on delete set null); nothing else may change
  if tg_op = 'UPDATE' and new.org_id is null and old.org_id is not null
     and (to_jsonb(new) - 'org_id') = (to_jsonb(old) - 'org_id') then
    return new;
  end if;
  raise exception 'the admin log cannot be changed' using errcode = '42501';
end;
$$;
drop trigger if exists platform_admin_log_is_append_only on public.platform_admin_log;
create trigger platform_admin_log_is_append_only
  before update or delete on public.platform_admin_log
  for each row execute function public.platform_admin_log_is_append_only();
revoke all on function public.platform_admin_log_is_append_only() from public, anon, authenticated;

-- ── 5. Internal helpers ─────────────────────────────────────────────────────
-- What the log keeps of an organisation, before and after a change.
create or replace function public.admin_org_state(o public.organizations)
returns jsonb
language sql immutable
as $$
  select jsonb_build_object(
    'plan', o.plan, 'plan_status', o.plan_status,
    'paid_until', (o.plan_renews_at at time zone 'UTC')::date,
    'trial_until', (o.trial_ends_at at time zone 'UTC')::date,
    'suspended', o.suspended_at is not null,
    'modules', o.modules);
$$;
revoke all on function public.admin_org_state(public.organizations) from public, anon, authenticated;

-- Checks the caller, locks the organisation and opens the door of protect_org_plan for this
-- transaction. Every admin_* function that writes starts here.
create or replace function public.admin_begin(p_org uuid)
returns public.organizations
language plpgsql security definer
set search_path = public
as $$
declare
  o public.organizations;
begin
  perform public.require_platform_admin();
  select * into o from organizations where id = p_org for update;
  if not found then
    raise exception 'org_not_found' using errcode = 'BL006', hint = 'org_not_found';
  end if;
  perform set_config('billio.admin_action', 'on', true);
  return o;
end;
$$;
revoke all on function public.admin_begin(uuid) from public, anon, authenticated;

create or replace function public.admin_log(p_org uuid, p_action text, p_before jsonb, p_detail jsonb default '{}'::jsonb)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  o public.organizations;
begin
  select * into o from organizations where id = p_org;
  insert into platform_admin_log (admin_id, admin_name, org_id, org_name, action, detail)
  values (auth.uid(), public.member_display_name(auth.uid()), p_org, o.name, p_action,
          coalesce(p_detail, '{}'::jsonb) || jsonb_build_object('before', p_before, 'after', public.admin_org_state(o)));
end;
$$;
revoke all on function public.admin_log(uuid, text, jsonb, jsonb) from public, anon, authenticated;

-- The last second of a day, in UTC (Burkina Faso's time): « paid until the 31st » includes the 31st.
create or replace function public.admin_end_of_day(p_day date)
returns timestamptz
language sql immutable
as $$ select ((p_day + 1)::timestamp - interval '1 second') at time zone 'UTC'; $$;
revoke all on function public.admin_end_of_day(date) from public, anon, authenticated;

-- ── 6. Reading ──────────────────────────────────────────────────────────────
-- One row per organisation, with what the list and the record show.
--   state: suspended | trial | expired | due (paid, 15 days or less left) | paid | free
-- Dropped first: a later version may add columns, which « create or replace » refuses
drop function if exists public.admin_org_rows();
create or replace function public.admin_org_rows()
returns table (
  id uuid, name text, ifu text, rccm text, city text, country text, email text, phone text, created_at timestamptz,
  plan text, plan_status text, effective_plan text, paid_until date, trial_until date,
  suspended_at timestamptz, suspended_reason text, modules jsonb, state text,
  invoices_month bigint, invoices_total bigint, members bigint, last_activity timestamptz
)
language sql stable security definer
set search_path = public
as $$
  with month as (select date_trunc('month', now() at time zone 'UTC') at time zone 'UTC' as start)
  select o.id, o.name,
         to_jsonb(o) ->> 'ifu', to_jsonb(o) ->> 'rccm', to_jsonb(o) ->> 'city', to_jsonb(o) ->> 'country', to_jsonb(o) ->> 'email', to_jsonb(o) ->> 'phone',
         (to_jsonb(o) ->> 'created_at')::timestamptz,
         o.plan, o.plan_status, public.org_effective_plan(o.id),
         (o.plan_renews_at at time zone 'UTC')::date, (o.trial_ends_at at time zone 'UTC')::date,
         o.suspended_at, o.suspended_reason, o.modules,
         case
           when o.suspended_at is not null then 'suspended'
           when o.plan = 'solo' then 'free'
           when o.plan_status = 'trialing' then case when o.trial_ends_at is not null and o.trial_ends_at < now() then 'expired' else 'trial' end
           when o.plan_renews_at is not null and o.plan_renews_at < now() then 'expired'
           when o.plan_renews_at is not null and o.plan_renews_at < now() + interval '15 days' then 'due'
           else 'paid'
         end,
         (select count(*) from invoice_issuances x, month where x.org_id = o.id and x.issued_at >= month.start),
         (select count(*) from invoice_issuances x where x.org_id = o.id),
         (select count(*) from org_members m where m.org_id = o.id),
         greatest(
           (select max(x.issued_at) from invoice_issuances x where x.org_id = o.id),
           (select max(u.last_sign_in_at) from org_members m join auth.users u on u.id = m.user_id where m.org_id = o.id))
    from organizations o;
$$;
revoke all on function public.admin_org_rows() from public, anon, authenticated;

create or replace function public.admin_overview()
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_month timestamptz := date_trunc('month', now() at time zone 'UTC') at time zone 'UTC';
begin
  perform public.require_platform_admin();
  return (
    select jsonb_build_object(
      'orgs',            count(*),
      'orgs_new',        count(*) filter (where r.created_at >= v_month),
      'active',          count(*) filter (where r.invoices_month > 0),
      'invoices_month',  coalesce(sum(r.invoices_month), 0),
      'due',             count(*) filter (where r.state = 'due'),
      'expired',         count(*) filter (where r.state = 'expired'),
      'paid',            count(*) filter (where r.state in ('paid', 'due')),
      'trial',           count(*) filter (where r.state = 'trial'),
      'suspended',       count(*) filter (where r.state = 'suspended'))
      from public.admin_org_rows() r);
end;
$$;

-- p_filter: all | paying | trial | due | expired | suspended. p_search: name, IFU, e-mail or phone
-- of the organisation, or the e-mail of one of its members.
create or replace function public.admin_list_orgs(p_search text default '', p_filter text default 'all')
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_q text := '%' || replace(replace(replace(lower(trim(coalesce(p_search, ''))), '\', '\\'), '%', '\%'), '_', '\_') || '%';
begin
  perform public.require_platform_admin();
  return coalesce((
    select jsonb_agg(to_jsonb(r) order by r.created_at desc nulls last, r.name)
      from (
        select * from public.admin_org_rows() r
         where (case coalesce(p_filter, 'all')
                  when 'paying'    then r.state in ('paid', 'due')
                  when 'trial'     then r.state = 'trial'
                  when 'due'       then r.state = 'due'
                  when 'expired'   then r.state = 'expired'
                  when 'suspended' then r.state = 'suspended'
                  else true
                end)
           and (v_q = '%%'
                or lower(coalesce(r.name, '')) like v_q or lower(coalesce(r.ifu, '')) like v_q
                or lower(coalesce(r.email, '')) like v_q
                or replace(coalesce(r.phone, ''), ' ', '') like replace(v_q, ' ', '')
                or exists (select 1 from org_members m join auth.users u on u.id = m.user_id
                            where m.org_id = r.id and lower(u.email) like v_q))
         order by r.created_at desc nulls last, r.name
         limit 200
      ) r), '[]'::jsonb);
end;
$$;

create or replace function public.admin_get_org(p_org uuid)
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_month timestamptz := date_trunc('month', now() at time zone 'UTC') at time zone 'UTC';
  v_org   jsonb;
begin
  perform public.require_platform_admin();
  select to_jsonb(r) into v_org from public.admin_org_rows() r where r.id = p_org;
  if v_org is null then
    raise exception 'org_not_found' using errcode = 'BL006', hint = 'org_not_found';
  end if;
  return jsonb_build_object(
    'org', v_org,
    'usage', jsonb_build_object(
      'quotes_month', (select count(*) from quotes q where q.org_id = p_org and q.issued_at >= v_month::date),
      'clients',      (select count(*) from clients c where c.org_id = p_org)),
    'team', coalesce((
      select jsonb_agg(jsonb_build_object(
               'user_id', m.user_id, 'name', public.member_display_name(m.user_id), 'email', u.email,
               'role', m.role, 'last_sign_in_at', u.last_sign_in_at)
             order by case m.role when 'owner' then 0 when 'admin' then 1 else 2 end, u.email)
        from org_members m join auth.users u on u.id = m.user_id
       where m.org_id = p_org), '[]'::jsonb),
    'payments', coalesce((
      select jsonb_agg(to_jsonb(p) order by p.received_on desc, p.created_at desc)
        from subscription_payments p where p.org_id = p_org), '[]'::jsonb),
    'log', coalesce((
      select jsonb_agg(to_jsonb(l) order by l.at desc, l.id desc)
        from (select * from platform_admin_log l where l.org_id = p_org order by l.at desc, l.id desc limit 50) l), '[]'::jsonb));
end;
$$;

-- ── 7. Writing ──────────────────────────────────────────────────────────────
create or replace function public.admin_set_plan(p_org uuid, p_plan text, p_reason text default null)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  o public.organizations := public.admin_begin(p_org);
begin
  if p_plan is null or p_plan not in ('solo', 'business', 'cabinet', 'enterprise') then
    raise exception 'invalid_plan' using errcode = 'BL006', hint = 'invalid_plan';
  end if;
  -- Solo has no end date; a paid plan keeps the date it is paid until
  update organizations
     set plan = p_plan,
         plan_status = case when p_plan = 'solo' then 'free' when plan_status = 'trialing' and plan <> 'solo' then 'trialing' else 'active' end,
         plan_renews_at = case when p_plan = 'solo' then null else plan_renews_at end,
         trial_ends_at  = case when p_plan = 'solo' then null else trial_ends_at end
   where id = p_org;
  perform public.admin_log(p_org, 'plan', public.admin_org_state(o), jsonb_build_object('reason', nullif(trim(p_reason), '')));
end;
$$;

create or replace function public.admin_grant_trial(p_org uuid, p_plan text, p_days int)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  o public.organizations := public.admin_begin(p_org);
begin
  if p_plan is null or p_plan not in ('business', 'cabinet', 'enterprise') then
    raise exception 'invalid_plan' using errcode = 'BL006', hint = 'invalid_plan';
  end if;
  if p_days is null or p_days < 1 or p_days > 365 then
    raise exception 'invalid_days' using errcode = 'BL006', hint = 'invalid_days';
  end if;
  update organizations
     set plan = p_plan, plan_status = 'trialing', plan_renews_at = null,
         trial_ends_at = public.admin_end_of_day(((now() at time zone 'UTC')::date + p_days))
   where id = p_org;
  perform public.admin_log(p_org, 'trial', public.admin_org_state(o), jsonb_build_object('days', p_days));
end;
$$;

-- Extends without a payment: the organisation keeps its plan until p_until.
create or replace function public.admin_extend(p_org uuid, p_until date, p_reason text default null)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  o public.organizations := public.admin_begin(p_org);
begin
  if o.plan = 'solo' then
    raise exception 'solo_has_no_end' using errcode = 'BL006', hint = 'solo_has_no_end';
  end if;
  if p_until is null or p_until < (now() at time zone 'UTC')::date then
    raise exception 'invalid_date' using errcode = 'BL006', hint = 'invalid_date';
  end if;
  if o.plan_status = 'trialing' then
    update organizations set trial_ends_at = public.admin_end_of_day(p_until) where id = p_org;
  else
    update organizations set plan_status = 'active', plan_renews_at = public.admin_end_of_day(p_until) where id = p_org;
  end if;
  perform public.admin_log(p_org, 'extend', public.admin_org_state(o), jsonb_build_object('reason', nullif(trim(p_reason), '')));
end;
$$;

-- A payment received: it pays for p_months, or up to p_until, after what is already paid. An
-- organisation whose subscription has run out (or never started) is paid from today.
-- Returns the date the subscription is now paid until.
create or replace function public.admin_record_payment(
  p_org uuid, p_plan text, p_method text, p_amount numeric, p_received_on date,
  p_months int default null, p_until date default null,
  p_reference text default null, p_bank text default null, p_note text default null)
returns date
language plpgsql security definer
set search_path = public
as $$
declare
  o       public.organizations := public.admin_begin(p_org);
  v_today date := (now() at time zone 'UTC')::date;
  v_paid  date;
  v_from  date;
  v_to    date;
begin
  if p_plan is null or p_plan not in ('business', 'cabinet', 'enterprise') then
    raise exception 'invalid_plan' using errcode = 'BL006', hint = 'invalid_plan';
  end if;
  if p_method is null or p_method not in ('mobile_money', 'cheque', 'cash', 'transfer') then
    raise exception 'invalid_method' using errcode = 'BL006', hint = 'invalid_method';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'invalid_amount' using errcode = 'BL006', hint = 'invalid_amount';
  end if;
  if p_received_on is null or p_received_on > v_today then
    raise exception 'invalid_date' using errcode = 'BL006', hint = 'invalid_date';
  end if;
  if (p_months is null) = (p_until is null) then
    raise exception 'invalid_period' using errcode = 'BL006', hint = 'invalid_period';
  end if;

  -- What is already paid (or on trial) and still running
  v_paid := case
              when o.plan = 'solo' then null
              when o.plan_status = 'trialing' then (o.trial_ends_at at time zone 'UTC')::date
              else (o.plan_renews_at at time zone 'UTC')::date
            end;
  if v_paid is null or v_paid < v_today then
    v_from := v_today;
  else
    v_from := v_paid + 1;
  end if;

  if p_months is not null then
    if p_months < 1 or p_months > 36 then
      raise exception 'invalid_period' using errcode = 'BL006', hint = 'invalid_period';
    end if;
    v_to := (v_from + make_interval(months => p_months))::date - 1;
  else
    v_to := p_until;
  end if;
  if v_to < v_from then
    raise exception 'invalid_period' using errcode = 'BL006', hint = 'invalid_period';
  end if;

  insert into subscription_payments (org_id, method, amount, received_on, reference, bank, note, plan, period_from, period_to, created_by, created_by_name)
  values (p_org, p_method, p_amount, p_received_on, nullif(trim(p_reference), ''), nullif(trim(p_bank), ''), nullif(trim(p_note), ''),
          p_plan, v_from, v_to, auth.uid(), public.member_display_name(auth.uid()));
  update organizations
     set plan = p_plan, plan_status = 'active', plan_renews_at = public.admin_end_of_day(v_to)
   where id = p_org;
  perform public.admin_log(p_org, 'payment', public.admin_org_state(o),
    jsonb_build_object('method', p_method, 'amount', p_amount, 'received_on', p_received_on, 'period_from', v_from, 'period_to', v_to));
  return v_to;
end;
$$;

create or replace function public.admin_set_suspended(p_org uuid, p_suspended boolean, p_reason text default null)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  o public.organizations := public.admin_begin(p_org);
begin
  if p_suspended is null then
    raise exception 'invalid_value' using errcode = 'BL006', hint = 'invalid_value';
  end if;
  if p_suspended and nullif(trim(coalesce(p_reason, '')), '') is null then
    raise exception 'reason_required' using errcode = 'BL006', hint = 'reason_required';
  end if;
  if p_suspended = (o.suspended_at is not null) then
    return;
  end if;
  update organizations
     set suspended_at = case when p_suspended then now() end,
         suspended_reason = case when p_suspended then trim(p_reason) end
   where id = p_org;
  perform public.admin_log(p_org, case when p_suspended then 'suspend' else 'resume' end, public.admin_org_state(o),
    jsonb_build_object('reason', nullif(trim(p_reason), '')));
end;
$$;

-- p_on: true or false forces the module for this organisation; null goes back to the plan's rule.
create or replace function public.admin_set_module(p_org uuid, p_module text, p_on boolean)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  o public.organizations := public.admin_begin(p_org);
begin
  if p_module is null or p_module not in ('stock', 'accounting', 'assistant') then
    raise exception 'invalid_module' using errcode = 'BL006', hint = 'invalid_module';
  end if;
  update organizations
     set modules = case when p_on is null then modules - p_module else modules || jsonb_build_object(p_module, p_on) end
   where id = p_org;
  perform public.admin_log(p_org, 'module', public.admin_org_state(o), jsonb_build_object('module', p_module, 'on', p_on));
end;
$$;

do $$
declare
  f text;
begin
  foreach f in array array[
    'admin_overview()', 'admin_list_orgs(text, text)', 'admin_get_org(uuid)',
    'admin_set_plan(uuid, text, text)', 'admin_grant_trial(uuid, text, int)', 'admin_extend(uuid, date, text)',
    'admin_record_payment(uuid, text, text, numeric, date, int, date, text, text, text)',
    'admin_set_suspended(uuid, boolean, text)', 'admin_set_module(uuid, text, boolean)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $$;

-- ── 8. A suspended organisation changes nothing ─────────────────────────────
-- The two helpers every insert and update policy goes through (20261103_role_permissions.sql)
-- leave out suspended organisations. Reading still works, so the app can say why.
create or replace function public.my_writer_org_ids()
returns setof uuid
language sql stable security definer
set search_path = public
set row_security = off
as $$
  select m.org_id from public.org_members m
   where m.user_id = auth.uid() and m.role in ('owner', 'admin', 'accountant', 'member')
     and not exists (select 1 from public.organizations o where o.id = m.org_id and o.suspended_at is not null);
$$;

create or replace function public.my_posting_org_ids()
returns setof uuid
language sql stable security definer
set search_path = public
set row_security = off
as $$
  select m.org_id from public.org_members m
   where m.user_id = auth.uid() and m.role in ('owner', 'admin', 'accountant')
     and not exists (select 1 from public.organizations o where o.id = m.org_id and o.suspended_at is not null);
$$;
