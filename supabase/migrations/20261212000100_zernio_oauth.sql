-- "Connect with Zernio" (OAuth 2.0 with PKCE, docs.zernio.com/oauth): a workspace owner
-- authorizes Glimr on Zernio instead of pasting an API key. Glimr's OAuth client (its
-- client id and secret, one key "client_id:client_secret") is set in the admin space.
-- The tokens are the workspace's Zernio credential, in Supabase Vault like any key:
-- the secret is then a JSON object (access and refresh tokens), and meta.oauth is true.

-- Glimr's OAuth client joins its other keys.
alter table public.platform_credentials
  drop constraint platform_credentials_provider_check,
  add constraint platform_credentials_provider_check
    check (provider in ('anthropic', 'zernio', 'zernio_oauth', 'resend', 'exa', 'google',
      'stripe', 'stripe_webhook', 'cloudflare'));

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
  if p_provider not in ('anthropic', 'zernio', 'zernio_oauth', 'resend', 'exa', 'google',
      'stripe', 'stripe_webhook', 'cloudflare') then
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

-- The client id is public (it is in every authorization address): members read it to
-- start a connection, and the board shows the button only when there is one.
create function public.zernio_oauth_client_id()
returns text
language sql stable security definer set search_path = ''
as $$
  select c.meta->>'client_id' from public.platform_credentials c
  where c.provider = 'zernio_oauth' and c.status <> 'invalid';
$$;
revoke execute on function public.zernio_oauth_client_id from public, anon;
grant execute on function public.zernio_oauth_client_id to authenticated;

-- ---------------------------------------------------------------------------
-- Authorizations in progress: one per click on the button, kept a day at most.
-- status: started (the owner is at Zernio), exchanging (back with a code, the job
-- exchanges it), done, failed (error: a code of packages/shared/src/providers.ts).
-- Members read the status; the PKCE verifier and the code stay with the jobs.
-- ---------------------------------------------------------------------------
create table public.zernio_oauth_requests (
  state         text primary key check (char_length(state) between 32 and 128),
  workspace_id  uuid not null references public.workspaces (id) on delete cascade,
  created_by    uuid not null references auth.users (id) on delete cascade,
  code_verifier text not null,
  redirect_uri  text not null check (char_length(redirect_uri) <= 500),
  code          text check (char_length(code) <= 500),
  status        text not null default 'started'
    check (status in ('started', 'exchanging', 'done', 'failed')),
  error         text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index zernio_oauth_requests_workspace_idx on public.zernio_oauth_requests (workspace_id);
create index zernio_oauth_requests_created_by_idx on public.zernio_oauth_requests (created_by);

alter table public.zernio_oauth_requests enable row level security;
create policy "members read their Zernio authorizations" on public.zernio_oauth_requests
  for select to authenticated using (private.is_member(workspace_id));
revoke all on public.zernio_oauth_requests from authenticated, anon;
grant select (state, workspace_id, status, error, created_at) on public.zernio_oauth_requests
  to authenticated;

-- An owner starts an authorization; the request brings the state and the PKCE verifier
-- it made. Returns the client id, null when Glimr has no OAuth client.
create function public.start_zernio_oauth(
  p_workspace_id uuid,
  p_state text,
  p_code_verifier text,
  p_redirect_uri text
)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_client_id text := public.zernio_oauth_client_id();
begin
  if not private.is_owner(p_workspace_id) then
    raise exception 'Only workspace owners can manage credentials' using errcode = '42501';
  end if;
  if v_client_id is null then
    return null;
  end if;
  if char_length(p_code_verifier) not between 43 and 128 then
    raise exception 'Invalid verifier' using errcode = '22023';
  end if;
  delete from public.zernio_oauth_requests where created_at < now() - interval '1 day';
  insert into public.zernio_oauth_requests (state, workspace_id, created_by, code_verifier, redirect_uri)
  values (p_state, p_workspace_id, auth.uid(), p_code_verifier, p_redirect_uri);
  return v_client_id;
end;
$$;
revoke execute on function public.start_zernio_oauth from public, anon;
grant execute on function public.start_zernio_oauth to authenticated;

-- Back from Zernio with a code: only the owner who started it, within the code's
-- 10 minutes (with a margin). True when the job may exchange it.
create function public.finish_zernio_oauth(p_workspace_id uuid, p_state text, p_code text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  if not private.is_owner(p_workspace_id) then
    raise exception 'Only workspace owners can manage credentials' using errcode = '42501';
  end if;
  update public.zernio_oauth_requests set
    code = p_code,
    status = 'exchanging',
    updated_at = now()
  where state = p_state
    and workspace_id = p_workspace_id
    and created_by = auth.uid()
    and status = 'started'
    and created_at > now() - interval '30 minutes';
  return found;
end;
$$;
revoke execute on function public.finish_zernio_oauth from public, anon;
grant execute on function public.finish_zernio_oauth to authenticated;

-- ---------------------------------------------------------------------------
-- Authorizations to revoke at Zernio: the tokens of a disconnected or replaced
-- connection, kept in the Vault until the job has revoked them.
-- ---------------------------------------------------------------------------
create table private.zernio_revocations (
  secret_id  uuid primary key,
  attempts   int not null default 0,
  created_at timestamptz not null default now()
);
revoke all on private.zernio_revocations from public, anon, authenticated;

-- Removing a key: a Zernio connection made with the button is revoked by the job first.
create or replace function public.delete_workspace_credential(
  p_workspace_id uuid,
  p_provider text,
  p_account text default ''
)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_secret_id uuid;
  v_meta jsonb;
begin
  if not private.is_owner(p_workspace_id) then
    raise exception 'Only workspace owners can manage credentials' using errcode = '42501';
  end if;
  delete from public.workspace_credentials
  where workspace_id = p_workspace_id and provider = p_provider
    and account = coalesce(p_account, '')
  returning secret_id, meta into v_secret_id, v_meta;
  if v_secret_id is not null then
    if p_provider = 'zernio' and (v_meta->>'oauth') = 'true' then
      insert into private.zernio_revocations (secret_id) values (v_secret_id)
      on conflict do nothing;
    else
      delete from vault.secrets where id = v_secret_id;
    end if;
  end if;
end;
$$;

-- Jobs: stores the Zernio tokens of a workspace. p_previous: the secret they replace
-- (a refresh); the write is skipped, and false returned, when another run changed it
-- meanwhile. Without it (a new authorization), the connection it replaces is revoked.
-- p_status null keeps the status and meta.
create function public.set_zernio_oauth_for_jobs(
  p_workspace_id uuid,
  p_secret text,
  p_previous text default null,
  p_status text default null,
  p_status_detail text default null,
  p_meta jsonb default null,
  p_user_id uuid default null
)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  v_secret_id uuid;
  v_current text;
  v_meta jsonb;
begin
  if p_status is not null and p_status not in ('unchecked', 'ok', 'invalid') then
    raise exception 'Invalid status' using errcode = '22023';
  end if;
  if length(p_secret) < 8 or length(p_secret) > 8000 then
    raise exception 'Invalid key' using errcode = '22023';
  end if;

  select c.secret_id, c.meta into v_secret_id, v_meta
  from public.workspace_credentials c
  where c.workspace_id = p_workspace_id and c.provider = 'zernio' and c.account = ''
  for update;
  if v_secret_id is not null then
    select s.decrypted_secret into v_current from vault.decrypted_secrets s where s.id = v_secret_id;
  end if;

  if p_previous is not null and v_current is distinct from p_previous then
    return false;
  end if;

  if v_secret_id is null then
    v_secret_id := vault.create_secret(
      p_secret, 'pann/' || p_workspace_id || '/zernio', 'Pann workspace credential'
    );
    insert into public.workspace_credentials
      (workspace_id, provider, account, secret_id, hint, status, status_detail, checked_at, updated_by, meta)
    values (
      p_workspace_id, 'zernio', '', v_secret_id, '', coalesce(p_status, 'unchecked'), p_status_detail,
      case when coalesce(p_status, 'unchecked') <> 'unchecked' then now() end, p_user_id,
      coalesce(p_meta, '{"oauth": true}'::jsonb)
    );
    return true;
  end if;

  if p_previous is null and (v_meta->>'oauth') = 'true' and v_current is not null
      and v_current <> p_secret then
    insert into private.zernio_revocations (secret_id)
    values (vault.create_secret(v_current, null, 'Zernio authorization to revoke'));
  end if;

  perform vault.update_secret(v_secret_id, p_secret);
  update public.workspace_credentials set
    hint = '',
    status = coalesce(p_status, status),
    status_detail = case when p_status is null then status_detail else p_status_detail end,
    checked_at = case when p_status is null then checked_at
      when p_status <> 'unchecked' then now() end,
    meta = coalesce(p_meta, meta),
    updated_at = now(),
    updated_by = coalesce(p_user_id, updated_by)
  where workspace_id = p_workspace_id and provider = 'zernio' and account = '';
  return true;
end;
$$;
revoke execute on function public.set_zernio_oauth_for_jobs from public, anon, authenticated;
grant execute on function public.set_zernio_oauth_for_jobs to service_role;

-- Jobs: the authorizations waiting to be revoked.
create function public.zernio_revocations_for_jobs()
returns table (secret_id uuid, secret text)
language sql stable security definer set search_path = ''
as $$
  select r.secret_id, s.decrypted_secret
  from private.zernio_revocations r
  join vault.decrypted_secrets s on s.id = r.secret_id
  order by r.created_at
  limit 20;
$$;
revoke execute on function public.zernio_revocations_for_jobs from public, anon, authenticated;
grant execute on function public.zernio_revocations_for_jobs to service_role;

-- Jobs: revoked (or given up after 5 attempts: the tokens expire on their own within
-- 30 days), the tokens leave the Vault; else one more attempt is counted.
create function public.end_zernio_revocation_for_jobs(p_secret_id uuid, p_done boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if p_done or exists (
    select 1 from private.zernio_revocations where secret_id = p_secret_id and attempts >= 4
  ) then
    delete from private.zernio_revocations where secret_id = p_secret_id;
    delete from vault.secrets where id = p_secret_id;
  else
    update private.zernio_revocations set attempts = attempts + 1 where secret_id = p_secret_id;
  end if;
end;
$$;
revoke execute on function public.end_zernio_revocation_for_jobs from public, anon, authenticated;
grant execute on function public.end_zernio_revocation_for_jobs to service_role;
