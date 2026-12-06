-- Custom domains of the newsletter pages (Pro and custom offers), through Cloudflare for
-- SaaS on Glimr's zone: the person points news.example.com at pages.glimr.cc (CNAME),
-- Glimr creates the custom hostname with its own Cloudflare key (admin space).

-- Glimr's Cloudflare key joins its other keys.
alter table public.platform_credentials
  drop constraint platform_credentials_provider_check,
  add constraint platform_credentials_provider_check
    check (provider in ('anthropic', 'zernio', 'resend', 'exa', 'google', 'stripe',
      'stripe_webhook', 'cloudflare'));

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
  if p_provider not in ('anthropic', 'zernio', 'resend', 'exa', 'google', 'stripe',
      'stripe_webhook', 'cloudflare') then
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

-- The offers that may use a custom domain (PLAN_FEATURES.custom_domain in the code).
create or replace function private.plan_has_custom_domain(p_plan text)
returns boolean
language sql immutable set search_path = ''
as $$ select p_plan in ('pro', 'custom') $$;

-- ---------------------------------------------------------------------------
-- One domain per topic. Written through the functions below (members, right offer) and
-- by the domain job (secret key); members read it.
-- status: pending (waiting for the DNS records and the certificate), active, failed,
-- removing (the job deletes it at Cloudflare, then the row).
-- ---------------------------------------------------------------------------
create table public.page_domains (
  topic_id      uuid primary key references public.topics (id) on delete cascade,
  hostname      text not null unique
    check (hostname ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.){2,}[a-z0-9-]*[a-z][a-z0-9-]*$'
      and length(hostname) <= 253),
  status        text not null default 'pending'
    check (status in ('pending', 'active', 'failed', 'removing')),
  -- Id of the custom hostname at Cloudflare, once created.
  cloudflare_id text,
  -- What the person adds at their DNS host: [{ type, name, value }].
  records       jsonb not null default '[]'::jsonb,
  error         text,
  checked_at    timestamptz,
  created_at    timestamptz not null default now(),
  created_by    uuid references auth.users (id) on delete set null
);
create index page_domains_created_by_idx on public.page_domains (created_by);
create index page_domains_status_idx on public.page_domains (status);

alter table public.page_domains enable row level security;
create policy "members read page domains" on public.page_domains
  for select to authenticated using ((select private.can_access_topic(topic_id)));
revoke insert, update, delete on public.page_domains from authenticated, anon;

-- A member sets the domain of a topic of a workspace on the right offer. Changing the
-- hostname deletes the old one first (the job removes it at Cloudflare): returns the
-- old Cloudflare id to delete, if any.
create function public.set_page_domain(p_topic_id uuid, p_hostname text)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_plan text;
  v_old record;
begin
  if not private.can_access_topic(p_topic_id) then
    raise exception 'Topic not found' using errcode = 'P0002';
  end if;
  select w.plan into v_plan from public.topics t
  join public.workspaces w on w.id = t.workspace_id where t.id = p_topic_id;
  if not private.plan_has_custom_domain(v_plan) then
    raise exception 'plan_custom_domain' using errcode = '42501';
  end if;
  select * into v_old from public.page_domains where topic_id = p_topic_id;
  if v_old.hostname = p_hostname then
    return null;
  end if;
  delete from public.page_domains where topic_id = p_topic_id;
  insert into public.page_domains (topic_id, hostname, created_by)
  values (p_topic_id, p_hostname, auth.uid());
  return v_old.cloudflare_id;
end;
$$;

create function public.remove_page_domain(p_topic_id uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not private.can_access_topic(p_topic_id) then
    raise exception 'Topic not found' using errcode = 'P0002';
  end if;
  update public.page_domains set status = 'removing' where topic_id = p_topic_id;
end;
$$;

revoke execute on function public.set_page_domain(uuid, text) from public, anon;
revoke execute on function public.remove_page_domain(uuid) from public, anon;
grant execute on function public.set_page_domain(uuid, text) to authenticated;
grant execute on function public.remove_page_domain(uuid) to authenticated;

-- Requests on a custom domain: which page it serves, if it is active and the offer allows.
create function public.page_slug_for_host(p_host text)
returns text
language sql stable security definer set search_path = ''
as $$
  select t.page_slug
  from public.page_domains d
  join public.topics t on t.id = d.topic_id
  join public.workspaces w on w.id = t.workspace_id
  where d.hostname = lower(p_host)
    and d.status = 'active'
    and private.plan_has_custom_domain(w.plan)
    and t.page_slug is not null;
$$;
revoke execute on function public.page_slug_for_host(text) from public;
grant execute on function public.page_slug_for_host(text) to anon, authenticated;
