-- Add-ons (2026-12-13): on top of an offer, a subscribed workspace buys more of what it
-- needs, billed per unit on the same Stripe subscription:
-- - extra_topic: one more topic, with one more LinkedIn or Facebook account, and the AI,
--   search and images to run it;
-- - extra_member: one more person in the workspace.
-- The add-ons and their prices live here (tuned in the admin space, like the offers); a
-- workspace's quantities come from its Stripe subscription only (webhook).

create table public.addons (
  key                 text primary key check (key in ('extra_topic', 'extra_member')),
  -- What one unit adds to the offer's limits.
  topics              integer not null default 0 check (topics >= 0),
  social_accounts     integer not null default 0 check (social_accounts >= 0),
  members             integer not null default 0 check (members >= 0),
  monthly_tokens      bigint not null default 0 check (monthly_tokens >= 0),
  monthly_images      integer not null default 0 check (monthly_images >= 0),
  monthly_searches    integer not null default 0 check (monthly_searches >= 0),
  -- Units one workspace may buy; beyond, it is a custom offer.
  max_quantity        integer not null default 10 check (max_quantity > 0),
  -- Euros per unit, excluding VAT; null: not sold that way.
  price_month_eur     numeric(10, 2) check (price_month_eur >= 0),
  price_year_eur      numeric(10, 2) check (price_year_eur >= 0),
  stripe_price_month  text,
  stripe_price_year   text,
  updated_at          timestamptz not null default now(),
  updated_by          uuid references auth.users (id) on delete set null
);
create index addons_updated_by_idx on public.addons (updated_by);

-- Prices and contents decided 2026-12-13 (docs/DECISIONS.md): a topic costs about what a
-- topic of Pro costs (49 € for 4), with about what Pro gives per topic; a person costs Glimr
-- nothing but is what a company pays for.
insert into public.addons
  (key, topics, social_accounts, members, monthly_tokens, monthly_images, monthly_searches,
   price_month_eur, price_year_eur)
values
  ('extra_topic', 1, 1, 0, 1500000, 20, 100, 12, 120),
  ('extra_member', 0, 0, 1, 0, 0, 0, 15, 144);

alter table public.addons enable row level security;
-- Public, like the offers (pricing page); admins tune them.
create policy "anyone reads addons" on public.addons for select to anon, authenticated using (true);
create policy "platform admins update addons" on public.addons
  for update to authenticated
  using ((select private.is_platform_admin()))
  with check ((select private.is_platform_admin()));
revoke insert, delete, update on public.addons from authenticated, anon;
grant select on public.addons to anon, authenticated;
grant update (topics, social_accounts, members, monthly_tokens, monthly_images, monthly_searches,
  max_quantity,
  price_month_eur, price_year_eur, stripe_price_month, stripe_price_year, updated_at, updated_by)
  on public.addons to authenticated;

-- Which offers may buy add-ons: Pro by default (teams and companies); the others upgrade.
alter table public.plans add column addons_allowed boolean not null default false;
update public.plans set addons_allowed = true where key = 'pro';
grant update (addons_allowed) on public.plans to authenticated;

-- Web searches (Exa) Glimr provides each month, counted apart from the tokens so a button
-- pressed again and again cannot empty the month's AI. Null: no cap (own keys).
alter table public.plans add column monthly_searches integer check (monthly_searches > 0);
grant update (monthly_searches) on public.plans to authenticated;

-- The offers, tightened (2026-12-13): fewer topics, as many LinkedIn or Facebook accounts as
-- topics, and quotas a fully used month still pays for (Zernio, AI, images, search).
update public.plans set max_topics = 1 where key = 'own_keys';
-- Essential at 24 € a month, 228 € a year: its margin holds when a month is fully used, and
-- a topic costs the same on every offer (about 10 to 12 €). Its Stripe prices change with it
-- (admin space); subscriptions at the old price keep it.
update public.plans set max_topics = 2, max_social_accounts = 2, monthly_tokens = 3000000,
  monthly_images = 60, monthly_searches = 200, price_month_eur = 24, price_year_eur = 228
  where key = 'essential';
update public.plans set max_topics = 4, max_social_accounts = 4, monthly_tokens = 8000000,
  monthly_images = 120, monthly_searches = 600
  where key = 'pro';

-- Units bought, by add-on key ({"extra_topic": 2}). Set by the Stripe webhook only.
alter table public.workspaces add column addons jsonb not null default '{}'::jsonb
  check (jsonb_typeof(addons) = 'object');

-- What the workspace's add-ons add to one limit (0 without add-ons).
create or replace function private.workspace_addon_total(p_workspace_id uuid, p_field text)
returns bigint
language sql stable security definer set search_path = ''
as $$
  select coalesce(sum(
    greatest(coalesce((w.addons ->> a.key)::integer, 0), 0) *
    case p_field
      when 'topics' then a.topics
      when 'social_accounts' then a.social_accounts
      when 'members' then a.members
      when 'monthly_tokens' then a.monthly_tokens
      when 'monthly_images' then a.monthly_images
      when 'monthly_searches' then a.monthly_searches
    end
  ), 0)::bigint
  from public.workspaces w
  cross join public.addons a
  where w.id = p_workspace_id;
$$;

-- Limits of a workspace: its offer's (or its negotiated ones), plus its add-ons. A null limit
-- (none) stays null.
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
        then least(p.monthly_tokens, coalesce(p.trial_tokens, p.monthly_tokens))
      else p.monthly_tokens
    end + private.workspace_addon_total(w.id, 'monthly_tokens')
  from public.workspaces w
  join public.plans p on p.key = w.plan
  where w.id = p_workspace_id;
$$;

create or replace function private.workspace_max_members(p_workspace_id uuid)
returns integer
language sql stable security definer set search_path = ''
as $$
  select (case when w.plan = 'custom' then (w.plan_limits ->> 'max_members')::integer
    else p.max_members end + private.workspace_addon_total(w.id, 'members'))::integer
  from public.workspaces w
  join public.plans p on p.key = w.plan
  where w.id = p_workspace_id;
$$;

create or replace function private.workspace_monthly_images(p_workspace_id uuid)
returns integer
language sql stable security definer set search_path = ''
as $$
  select (case when w.plan = 'custom' then (w.plan_limits ->> 'monthly_images')::integer
    else p.monthly_images end + private.workspace_addon_total(w.id, 'monthly_images'))::integer
  from public.workspaces w
  join public.plans p on p.key = w.plan
  where w.id = p_workspace_id;
$$;

create or replace function private.workspace_monthly_searches(p_workspace_id uuid)
returns integer
language sql stable security definer set search_path = ''
as $$
  select (case when w.plan = 'custom' then (w.plan_limits ->> 'monthly_searches')::integer
    else p.monthly_searches end + private.workspace_addon_total(w.id, 'monthly_searches'))::integer
  from public.workspaces w
  join public.plans p on p.key = w.plan
  where w.id = p_workspace_id;
$$;

-- Searches made with Glimr's key this calendar month (collection and composition).
create or replace function private.workspace_month_searches(p_workspace_id uuid)
returns bigint
language sql stable security definer set search_path = ''
as $$
  select count(*)
  from public.usage_log u
  where u.workspace_id = p_workspace_id
    and u.provider = 'exa'
    and u.billed_to = 'platform'
    and u.created_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc';
$$;

-- Jobs: whether Glimr provides the AI and the search, whether its keys may still be used, and
-- whether searches are left this month.
drop function public.workspace_provided_status_for_jobs(uuid);
create function public.workspace_provided_status_for_jobs(p_workspace_id uuid)
returns table (provided boolean, available boolean, searches_available boolean)
language sql stable security definer set search_path = ''
as $$
  with s as (
    select
      l.monthly_tokens is not null as provided,
      l.monthly_tokens is not null
        and private.workspace_active(p_workspace_id)
        and private.workspace_month_tokens(p_workspace_id) < l.monthly_tokens
        and (
          select coalesce(sum(u.cost_usd), 0) from public.usage_log u
          where u.billed_to = 'platform'
            and u.created_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc'
        ) < (select st.monthly_cap_usd from public.platform_settings st) as available
    from private.workspace_limits(p_workspace_id) l
  )
  select s.provided, s.available,
    s.available and (
      private.workspace_monthly_searches(p_workspace_id) is null
      or private.workspace_month_searches(p_workspace_id)
        < private.workspace_monthly_searches(p_workspace_id)
    )
  from s;
$$;
revoke execute on function public.workspace_provided_status_for_jobs from public, anon, authenticated;
grant execute on function public.workspace_provided_status_for_jobs to service_role;

-- Glimr's search key stops with the month's searches, its AI keys with the tokens.
create or replace function public.workspace_credentials_for_jobs(p_workspace_id uuid)
returns table (provider text, account text, secret text)
language sql stable security definer set search_path = ''
as $$
  with status as (
    select * from public.workspace_provided_status_for_jobs(p_workspace_id)
  )
  select c.provider, c.account, s.decrypted_secret
  from public.workspace_credentials c
  join vault.decrypted_secrets s on s.id = c.secret_id
  where c.workspace_id = p_workspace_id
    and not (
      c.provider = any (private.provided_services())
      and coalesce((select st.provided from status st), false)
    )
  union all
  select pc.provider, '', s.decrypted_secret
  from public.platform_credentials pc
  join vault.decrypted_secrets s on s.id = pc.secret_id
  where pc.provider = any (private.provided_services())
    and coalesce((select st.available from status st), false)
    and (pc.provider <> 'exa' or coalesce((select st.searches_available from status st), false));
$$;

-- The plan, as the board reads it, now says the add-ons bought and whether the offer sells them.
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
  pending_invitations bigint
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
      (select count(*) from public.workspace_invitations i where i.workspace_id = p_workspace_id)
    from private.workspace_limits(p_workspace_id) l
    cross join public.workspaces w
    join public.plans p on p.key = w.plan
    where w.id = p_workspace_id;
end;
$$;
revoke execute on function public.workspace_plan from public, anon;
grant execute on function public.workspace_plan to authenticated;

-- The webhook sets the units bought, from the subscription's items.
create or replace function public.set_workspace_addons_for_jobs(p_workspace_id uuid, p_addons jsonb)
returns void
language sql security definer set search_path = ''
as $$
  update public.workspaces set addons = coalesce(p_addons, '{}'::jsonb) where id = p_workspace_id;
$$;
revoke execute on function public.set_workspace_addons_for_jobs from public, anon, authenticated;
grant execute on function public.set_workspace_addons_for_jobs to service_role;

-- Payment requests: "addons" changes the units on the current subscription.
alter table public.billing_requests
  drop constraint billing_requests_kind_check,
  drop constraint billing_requests_check,
  add column addons jsonb check (addons is null or jsonb_typeof(addons) = 'object');
alter table public.billing_requests
  add constraint billing_requests_kind_check check (kind in ('checkout', 'portal', 'addons')),
  add constraint billing_requests_check check (
    kind = 'portal'
    or (kind = 'addons' and addons is not null)
    or (kind = 'checkout' and plan in ('own_keys', 'essential', 'pro') and billing_interval is not null)
  );
