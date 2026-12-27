-- Offers given by Glimr (2026-12-27): a platform admin gives a workspace an offer, until a
-- date or with no end. While the gift lasts, the workspace runs whatever its billing says,
-- gets the offer's features and monthly quota (not the trial's), and Stripe events change
-- the offer it goes back to. Once the date has passed, the hourly job gives back that offer.

alter table public.workspaces
  add column plan_gifted boolean not null default false,
  -- Null with plan_gifted: no end.
  add column plan_gift_until timestamptz,
  -- The offer the workspace goes back to when the gift ends.
  add column plan_before_gift text references public.plans (key);

create or replace function private.plan_gift_active(p_workspace_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(
    (select w.plan_gifted and (w.plan_gift_until is null or w.plan_gift_until > now())
     from public.workspaces w where w.id = p_workspace_id),
    false);
$$;
revoke execute on function private.plan_gift_active from public, anon, authenticated;

-- A gifted workspace runs, whatever its billing says.
create or replace function private.workspace_active(p_workspace_id uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select private.plan_gift_active(p_workspace_id) or case w.billing_status
    when 'legacy' then true
    when 'active' then true
    -- Stripe retries a failed payment for a while: keep the workspace running meanwhile.
    when 'past_due' then true
    when 'trialing' then coalesce(w.trial_ends_at > now(), false)
    -- Canceled: runs until the end of the paid period.
    when 'canceled' then coalesce(w.current_period_end > now(), false)
    else false
  end
  from public.workspaces w where w.id = p_workspace_id;
$$;

-- A gifted workspace in trial gets the offer's monthly quota, not the trial's.
create or replace function private.workspace_limits(p_workspace_id uuid)
returns table (plan text, max_topics integer, max_social_accounts integer, monthly_tokens bigint)
language sql stable security definer set search_path = ''
as $$
  select w.plan,
    (case when w.plan = 'custom' then (w.plan_limits ->> 'max_topics')::integer else p.max_topics end
      + private.workspace_addon_total(w.id, 'topics'))::integer,
    (case when w.plan = 'custom' then (w.plan_limits ->> 'max_social_accounts')::integer
      else p.max_social_accounts end
      + private.workspace_addon_total(w.id, 'social_accounts'))::integer,
    case
      when w.plan = 'custom' then (w.plan_limits ->> 'monthly_tokens')::bigint
      when w.billing_status = 'trialing' and p.monthly_tokens is not null
        and not private.plan_gift_active(w.id)
        then least(p.monthly_tokens, coalesce(p.trial_tokens, p.monthly_tokens))
      else p.monthly_tokens
    end + private.workspace_addon_total(w.id, 'monthly_tokens')
  from public.workspaces w
  join public.plans p on p.key = w.plan
  where w.id = p_workspace_id;
$$;

-- Stripe events: during a gift, the offer paid for is the one the workspace goes back to.
create or replace function public.apply_billing_for_jobs(
  p_workspace_id uuid,
  p_status text,
  p_plan text,
  p_interval text,
  p_customer text,
  p_subscription text,
  p_period_end timestamptz,
  p_trial_end timestamptz default null
)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_gift boolean := private.plan_gift_active(p_workspace_id);
begin
  update public.workspaces set
    billing_status = p_status,
    plan = case when v_gift then plan else coalesce(p_plan, plan) end,
    plan_before_gift = case when v_gift then coalesce(p_plan, plan_before_gift)
      else plan_before_gift end,
    plan_chosen_at = coalesce(plan_chosen_at, now()),
    billing_interval = coalesce(p_interval, billing_interval),
    stripe_customer_id = coalesce(p_customer, stripe_customer_id),
    stripe_subscription_id = case when p_status = 'expired' then null
      else coalesce(p_subscription, stripe_subscription_id) end,
    current_period_end = coalesce(p_period_end, current_period_end),
    trial_ends_at = case when p_status in ('active', 'past_due', 'canceled') then p_trial_end
      else trial_ends_at end
  where id = p_workspace_id;
  perform private.sync_zernio_platform(p_workspace_id);
  perform public.sync_billing_pauses_for_jobs();
end;
$$;
revoke execute on function public.apply_billing_for_jobs from public, anon, authenticated;
grant execute on function public.apply_billing_for_jobs to service_role;

-- Ends a gift: the workspace goes back to its offer.
create or replace function private.end_plan_gift(p_workspace_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  update public.workspaces set
    plan = coalesce(plan_before_gift, plan),
    plan_gifted = false,
    plan_gift_until = null,
    plan_before_gift = null
  where id = p_workspace_id and plan_gifted;
  perform private.sync_zernio_platform(p_workspace_id);
end;
$$;
revoke execute on function private.end_plan_gift from public, anon, authenticated;

-- Hourly, and after every Stripe event: gifts past their date end first, then the topics of
-- workspaces that no longer run pause and those that run again resume.
create or replace function public.sync_billing_pauses_for_jobs()
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_id uuid;
begin
  for v_id in
    select id from public.workspaces
    where plan_gifted and plan_gift_until is not null and plan_gift_until <= now()
  loop
    perform private.end_plan_gift(v_id);
  end loop;

  update public.workspaces set billing_status = 'expired'
  where billing_status in ('trialing', 'canceled') and not private.workspace_active(id);

  update public.topics t set active = false, paused_by_billing = true
  where t.active and not private.workspace_active(t.workspace_id);

  update public.topics t set active = true, paused_by_billing = false
  where t.paused_by_billing and private.workspace_active(t.workspace_id);
end;
$$;
revoke execute on function public.sync_billing_pauses_for_jobs from public, anon, authenticated;
grant execute on function public.sync_billing_pauses_for_jobs to service_role;

-- Admin: gives an offer, until a date (null: no end). Giving again replaces the gift and
-- keeps the offer to go back to.
create or replace function public.admin_gift_plan(
  p_workspace_id uuid,
  p_plan text,
  p_until timestamptz default null
)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not private.is_platform_admin() then
    raise exception 'Platform admins only' using errcode = '42501';
  end if;
  if p_plan not in ('essential', 'pro') then
    raise exception 'Only Essential or Pro can be given' using errcode = '22023';
  end if;
  if p_until is not null and p_until <= now() then
    raise exception 'The end of the gift must be in the future' using errcode = '22023';
  end if;
  update public.workspaces set
    plan_before_gift = case when plan_gifted then plan_before_gift else plan end,
    plan = p_plan,
    plan_gifted = true,
    plan_gift_until = p_until
  where id = p_workspace_id;
  if not found then
    raise exception 'Workspace not found' using errcode = 'P0002';
  end if;
  perform private.sync_zernio_platform(p_workspace_id);
  perform public.sync_billing_pauses_for_jobs();
end;
$$;
revoke execute on function public.admin_gift_plan from public, anon;
grant execute on function public.admin_gift_plan to authenticated;

create or replace function public.admin_end_plan_gift(p_workspace_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not private.is_platform_admin() then
    raise exception 'Platform admins only' using errcode = '42501';
  end if;
  perform private.end_plan_gift(p_workspace_id);
  perform public.sync_billing_pauses_for_jobs();
end;
$$;
revoke execute on function public.admin_end_plan_gift from public, anon;
grant execute on function public.admin_end_plan_gift to authenticated;

-- Setting the offer by hand replaces a gift.
create or replace function public.set_workspace_plan(
  p_workspace_id uuid,
  p_plan text,
  p_limits jsonb default '{}'::jsonb
)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not private.is_platform_admin() then
    raise exception 'Platform admins only' using errcode = '42501';
  end if;
  update public.workspaces
  set plan = p_plan, plan_limits = case when p_plan = 'custom' then p_limits else '{}'::jsonb end,
    plan_gifted = false, plan_gift_until = null, plan_before_gift = null
  where id = p_workspace_id;
  if not found then
    raise exception 'Workspace not found' using errcode = 'P0002';
  end if;
end;
$$;
revoke execute on function public.set_workspace_plan from public, anon;
grant execute on function public.set_workspace_plan to authenticated;

-- Admin space: the list of workspaces says the gifts.
drop function if exists public.admin_workspaces();

create function public.admin_workspaces()
returns table (
  id uuid,
  name text,
  created_at timestamptz,
  zernio_platform boolean,
  zernio_off_by_admin boolean,
  accounts integer,
  owner_email text,
  plan text,
  plan_limits jsonb,
  billing_status text,
  billing_interval text,
  trial_ends_at timestamptz,
  current_period_end timestamptz,
  plan_gifted boolean,
  plan_gift_until timestamptz,
  plan_before_gift text
)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.is_platform_admin() then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  return query
    select w.id, w.name, w.created_at, coalesce(l.enabled, false), coalesce(l.off_by_admin, false),
           coalesce(jsonb_array_length(l.accounts), 0),
           (select u.email::text
              from public.workspace_members m
              join auth.users u on u.id = m.user_id
             where m.workspace_id = w.id and m.role = 'owner'
             order by m.created_at
             limit 1),
           w.plan, w.plan_limits, w.billing_status, w.billing_interval,
           w.trial_ends_at, w.current_period_end,
           w.plan_gifted, w.plan_gift_until, w.plan_before_gift
    from public.workspaces w
    left join public.zernio_platform_links l on l.workspace_id = w.id
    order by w.created_at desc;
end;
$$;
revoke execute on function public.admin_workspaces from public, anon;
grant execute on function public.admin_workspaces to authenticated;

-- The plan, as the board reads it, says whether the offer is a gift and until when.
drop function public.workspace_plan(uuid);
create function public.workspace_plan(p_workspace_id uuid)
returns table (
  plan text,
  max_topics integer,
  max_social_accounts integer,
  monthly_tokens bigint,
  max_members integer,
  monthly_images integer,
  topics bigint,
  members bigint,
  month_tokens bigint,
  month_images bigint,
  billing_status text,
  trial_ends_at timestamptz,
  plan_chosen_at timestamptz,
  billing_interval text,
  current_period_end timestamptz,
  active boolean,
  subscribed boolean,
  monthly_searches integer,
  month_searches bigint,
  addons jsonb,
  addons_allowed boolean,
  pending_invitations bigint,
  gifted boolean,
  gift_until timestamptz
)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not private.is_member(p_workspace_id) then
    raise exception 'Not a member' using errcode = '42501';
  end if;
  return query
    select l.plan, l.max_topics, l.max_social_accounts, l.monthly_tokens,
      private.workspace_max_members(p_workspace_id),
      private.workspace_monthly_images(p_workspace_id),
      (select count(*) from public.topics t where t.workspace_id = p_workspace_id),
      (select count(*) from public.workspace_members m where m.workspace_id = p_workspace_id),
      private.workspace_month_tokens(p_workspace_id),
      private.workspace_month_images(p_workspace_id),
      w.billing_status, w.trial_ends_at, w.plan_chosen_at, w.billing_interval,
      w.current_period_end,
      private.workspace_active(p_workspace_id),
      w.stripe_subscription_id is not null,
      private.workspace_monthly_searches(p_workspace_id),
      private.workspace_month_searches(p_workspace_id),
      w.addons,
      p.addons_allowed,
      (select count(*) from public.workspace_invitations i where i.workspace_id = p_workspace_id),
      private.plan_gift_active(p_workspace_id),
      case when private.plan_gift_active(p_workspace_id) then w.plan_gift_until end
    from private.workspace_limits(p_workspace_id) l
    cross join public.workspaces w
    join public.plans p on p.key = w.plan
    where w.id = p_workspace_id;
end;
$$;
revoke execute on function public.workspace_plan from public, anon;
grant execute on function public.workspace_plan to authenticated;
