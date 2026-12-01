-- More image models (2026-12-01): FLUX (Black Forest Labs) and OpenAI, each with the
-- workspace's own key (Connections), chosen per topic (config.image.provider). Gemini stays
-- the default and the only one Glimr provides on its offers.

alter table public.workspace_credentials
  drop constraint workspace_credentials_provider_check;
alter table public.workspace_credentials
  add constraint workspace_credentials_provider_check
    check (provider in ('anthropic', 'exa', 'google', 'bfl', 'openai', 'github', 'zernio',
      'mastodon', 'bluesky', 'w', 'discord', 'telegram', 'brevo', 'sendfox'));

-- Same as in the AI images migration, with BFL and OpenAI accepted.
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
  if p_provider not in ('anthropic', 'exa', 'google', 'bfl', 'openai', 'github', 'zernio',
    'mastodon', 'bluesky', 'w', 'discord', 'telegram', 'brevo', 'sendfox') then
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

-- The plan's monthly images: only those Glimr pays for (billed to the platform). An image
-- made with the workspace's own key costs Glimr nothing and does not use the allowance.
create or replace function private.workspace_month_images(p_workspace_id uuid)
returns bigint
language sql stable security definer set search_path = ''
as $$
  select count(*)
  from public.usage_log u
  where u.workspace_id = p_workspace_id
    and u.operation = 'image_generation'
    and u.billed_to = 'platform'
    and u.created_at >= date_trunc('month', now() at time zone 'utc') at time zone 'utc';
$$;

-- Same as in the AI images migration; the cap applies to Gemini only.
create or replace function public.request_composition_image(p_composition_id uuid)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_topic uuid;
  v_provider text;
  v_workspace uuid;
  v_cap integer;
begin
  select c.topic_id, t.workspace_id, coalesce(t.config -> 'image' ->> 'provider', 'gemini')
    into v_topic, v_workspace, v_provider
  from public.compositions c
  join public.topics t on t.id = c.topic_id
  where c.id = p_composition_id;
  if v_topic is null or not private.can_access_topic(v_topic) then
    raise exception 'Composition not found' using errcode = '42501';
  end if;
  if (select count(*) from public.composition_media m where m.composition_id = p_composition_id) >= 4 then
    return 'full';
  end if;
  -- The plan's cap counts the images Glimr pays for (Gemini on its key); FLUX and OpenAI
  -- always run on the workspace's own key.
  v_cap := private.workspace_monthly_images(v_workspace);
  if v_provider = 'gemini' and v_cap is not null
     and private.workspace_month_images(v_workspace) >= v_cap then
    return 'quota';
  end if;
  update public.compositions set image_status = 'pending', image_error = null
  where id = p_composition_id and image_status <> 'pending';
  return case when found then 'queued' else 'running' end;
end;
$$;
revoke execute on function public.request_composition_image from public, anon;
grant execute on function public.request_composition_image to authenticated;
