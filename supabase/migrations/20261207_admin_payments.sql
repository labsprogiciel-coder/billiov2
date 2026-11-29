-- Platform admin (PRO-250): every subscription payment received, across organisations, for the
-- page /admin/paiements. Read-only; platform admins only. Safe to run more than once.

create or replace function public.admin_list_payments()
returns jsonb
language plpgsql stable security definer
set search_path = public
as $$
begin
  perform public.require_platform_admin();
  return coalesce((
    select jsonb_agg(to_jsonb(p) || jsonb_build_object('org_name', o.name, 'org_ifu', to_jsonb(o) ->> 'ifu')
                     order by p.received_on desc, p.created_at desc)
      from subscription_payments p
      join organizations o on o.id = p.org_id), '[]'::jsonb);
end;
$$;
revoke all on function public.admin_list_payments() from public, anon;
grant execute on function public.admin_list_payments() to authenticated;
