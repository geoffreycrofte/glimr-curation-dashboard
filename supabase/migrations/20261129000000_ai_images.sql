-- AI images in Création (2026-11-29). An image is generated from the post, the topic's own
-- image settings (style, reference image) and Gemini (Google), then joins the composition's
-- images like an uploaded one. Its cost is logged in usage_log like any AI call, and the
-- plans where Glimr provides the AI cap the images per month.

-- ---------------------------------------------------------------------------
-- The Google key: per workspace (Connections), and Glimr's own for the plans that provide
-- the AI (admin space), like Anthropic and Exa.
-- ---------------------------------------------------------------------------
alter table public.workspace_credentials
  drop constraint workspace_credentials_provider_check;
alter table public.workspace_credentials
  add constraint workspace_credentials_provider_check
    check (provider in ('anthropic', 'exa', 'google', 'github', 'zernio', 'mastodon', 'bluesky',
      'w', 'discord', 'telegram', 'brevo', 'sendfox'));

-- Same as in the W migration, with Google accepted.
create or replace function public.set_workspace_credential(
  p_workspace_id uuid,
  p_provider text,
  p_secret text,
  p_status text default 'unchecked',
  p_status_detail text default null,
  p_meta jsonb default '{}'::jsonb,
  p_account text default ''
)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_secret text := trim(p_secret);
  v_secret_id uuid;
  v_account text := coalesce(trim(p_account), '');
begin
  if not private.is_owner(p_workspace_id) then
    raise exception 'Only workspace owners can manage credentials' using errcode = '42501';
  end if;
  if p_provider not in ('anthropic', 'exa', 'google', 'github', 'zernio', 'mastodon', 'bluesky',
    'w', 'discord', 'telegram', 'brevo', 'sendfox') then
    raise exception 'Unknown provider' using errcode = '22023';
  end if;
  if length(v_secret) < 8 or length(v_secret) > 500 then
    raise exception 'Invalid key' using errcode = '22023';
  end if;
  if p_status not in ('unchecked', 'ok', 'invalid') then
    raise exception 'Invalid status' using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(p_meta, '{}'::jsonb)) <> 'object' then
    raise exception 'Invalid meta' using errcode = '22023';
  end if;

  -- Several accounts only for the networks published directly.
  if v_account <> '' and p_provider not in ('mastodon', 'bluesky', 'w', 'discord', 'telegram') then
    raise exception 'One key per service' using errcode = '22023';
  end if;
  if length(v_account) > 300 then
    raise exception 'Invalid account' using errcode = '22023';
  end if;

  select c.secret_id into v_secret_id
  from public.workspace_credentials c
  where c.workspace_id = p_workspace_id and c.provider = p_provider and c.account = v_account;

  if v_secret_id is null then
    v_secret_id := vault.create_secret(
      v_secret,
      'pann/' || p_workspace_id || '/' || p_provider
        || case when v_account <> '' then '/' || v_account else '' end,
      'Pann workspace credential'
    );
    insert into public.workspace_credentials
      (workspace_id, provider, account, secret_id, hint, status, status_detail, checked_at, updated_by, meta)
    values (
      p_workspace_id, p_provider, v_account, v_secret_id, right(v_secret, 4), p_status, p_status_detail,
      case when p_status <> 'unchecked' then now() end, auth.uid(), coalesce(p_meta, '{}'::jsonb)
    );
  else
    perform vault.update_secret(v_secret_id, v_secret);
    update public.workspace_credentials set
      hint = right(v_secret, 4),
      status = p_status,
      status_detail = p_status_detail,
      checked_at = case when p_status <> 'unchecked' then now() end,
      updated_at = now(),
      updated_by = auth.uid(),
      meta = coalesce(p_meta, '{}'::jsonb)
    where workspace_id = p_workspace_id and provider = p_provider and account = v_account;
  end if;
end;
$$;

revoke execute on function public.set_workspace_credential from public, anon;
grant execute on function public.set_workspace_credential to authenticated;

alter table public.platform_credentials
  drop constraint platform_credentials_provider_check,
  add constraint platform_credentials_provider_check
    check (provider in ('anthropic', 'zernio', 'resend', 'exa', 'google', 'stripe',
      'stripe_webhook'));

-- Same as in the billing migration, with Google accepted.
create or replace function public.set_platform_credential(
  p_provider text,
  p_secret text,
  p_status text default 'unchecked',
  p_status_detail text default null,
  p_meta jsonb default '{}'::jsonb
)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_secret text := trim(p_secret);
  v_secret_id uuid;
begin
  if not private.is_platform_admin() then
    raise exception 'Platform admins only' using errcode = '42501';
  end if;
  if p_provider not in ('anthropic', 'zernio', 'resend', 'exa', 'google', 'stripe', 'stripe_webhook') then
    raise exception 'Unknown provider' using errcode = '22023';
  end if;
  if length(v_secret) < 8 or length(v_secret) > 500 then
    raise exception 'Invalid key' using errcode = '22023';
  end if;
  if p_status not in ('unchecked', 'ok', 'invalid') then
    raise exception 'Invalid status' using errcode = '22023';
  end if;

  select c.secret_id into v_secret_id from public.platform_credentials c
  where c.provider = p_provider;

  if v_secret_id is null then
    v_secret_id := vault.create_secret(v_secret, 'pann/platform/' || p_provider, 'Pann platform key');
    insert into public.platform_credentials
      (provider, secret_id, hint, status, status_detail, checked_at, meta, updated_by)
    values (
      p_provider, v_secret_id, right(v_secret, 4), p_status, p_status_detail,
      case when p_status <> 'unchecked' then now() end, coalesce(p_meta, '{}'::jsonb), auth.uid()
    );
  else
    perform vault.update_secret(v_secret_id, v_secret);
    update public.platform_credentials set
      hint = right(v_secret, 4),
      status = p_status,
      status_detail = p_status_detail,
      checked_at = case when p_status <> 'unchecked' then now() end,
      meta = coalesce(p_meta, '{}'::jsonb),
      updated_at = now(),
      updated_by = auth.uid()
    where provider = p_provider;
  end if;
end;
$$;

-- Google joins the services Glimr provides on the Essential and Pro plans.
create or replace function private.provided_services()
returns text[]
language sql immutable set search_path = ''
as $$ select array['anthropic', 'exa', 'google'] $$;

-- ---------------------------------------------------------------------------
-- Images per month. Null: no cap (own keys; custom is set per workspace in plan_limits).
-- ---------------------------------------------------------------------------
alter table public.plans add column monthly_images integer check (monthly_images >= 0);
update public.plans set monthly_images = case key
  when 'essential' then 60
  when 'pro' then 200
  else null
end;
grant update (monthly_images) on public.plans to authenticated;

create or replace function private.workspace_monthly_images(p_workspace_id uuid)
returns integer
language sql stable security definer set search_path = ''
as $$
  select case when w.plan = 'custom' then (w.plan_limits ->> 'monthly_images')::integer
    else p.monthly_images end
  from public.workspaces w
  join public.plans p on p.key = w.plan
  where w.id = p_workspace_id;
$$;

-- Images generated this calendar month (UTC), counted from the usage log: an image deleted
-- afterwards still counts.
create or replace function private.workspace_month_images(p_workspace_id uuid)
returns bigint
language sql stable security definer set search_path = ''
as $$
  select count(*)
  from public.usage_log u
  where u.workspace_id = p_workspace_id
    and u.operation = 'image_generation'
    and u.created_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc';
$$;

-- For the board: the images of the plan, next to the rest.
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
  subscribed boolean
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
      w.stripe_subscription_id is not null
    from private.workspace_limits(p_workspace_id) l
    cross join public.workspaces w
    where w.id = p_workspace_id;
end;
$$;
revoke execute on function public.workspace_plan from public, anon;
grant execute on function public.workspace_plan to authenticated;

-- ---------------------------------------------------------------------------
-- Generated images: where an image comes from, and one generation at a time per composition.
-- ---------------------------------------------------------------------------
alter table public.composition_media
  add column origin text not null default 'upload' check (origin in ('upload', 'generated'));

alter table public.compositions
  add column image_status text not null default 'idle'
    check (image_status in ('idle', 'pending', 'failed')),
  add column image_error text;

-- Asked from the board, after the RLS proved access. Returns 'queued' (the job can start),
-- 'running' (a generation is already on its way), 'full' (4 images already) or 'quota'
-- (the month's images are used up).
create or replace function public.request_composition_image(p_composition_id uuid)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_topic uuid;
  v_workspace uuid;
  v_cap integer;
begin
  select c.topic_id, t.workspace_id into v_topic, v_workspace
  from public.compositions c
  join public.topics t on t.id = c.topic_id
  where c.id = p_composition_id;
  if v_topic is null or not private.can_access_topic(v_topic) then
    raise exception 'Composition not found' using errcode = '42501';
  end if;
  if (select count(*) from public.composition_media m where m.composition_id = p_composition_id) >= 4 then
    return 'full';
  end if;
  v_cap := private.workspace_monthly_images(v_workspace);
  if v_cap is not null and private.workspace_month_images(v_workspace) >= v_cap then
    return 'quota';
  end if;
  update public.compositions set image_status = 'pending', image_error = null
  where id = p_composition_id and image_status <> 'pending';
  return case when found then 'queued' else 'running' end;
end;
$$;
revoke execute on function public.request_composition_image from public, anon;
grant execute on function public.request_composition_image to authenticated;
