-- Vigie: platform safeguards of Glimr.cc (platform AI credit, API keys, Zernio publications).
--
-- Adds vigie.platform(): SECURITY DEFINER, returns totals, states and masked names only:
--   * platform credit: spend billed to the platform this month vs platform_settings.monthly_cap_usd
--     (above it, Glimr switches to no-AI mode), per provider, and the top consuming workspaces
--     (name masked, plan, amount);
--   * API keys: state of each platform key (never the key, its hint or its secret id), and the
--     number of workspace keys in error per provider;
--   * publications: failures over 7 days and overdue scheduled posts, split by Zernio key source
--     (platform key vs the workspace's own key), last successful post per network.
-- Callable by vigie_reader only. Requires 20261130_vigie_stats.sql. Safe to run twice.

create or replace function vigie.mask_name(name text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when name is null or name = '' then null else left(name, 2) || '******' end
$$;

create or replace function vigie.platform()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with
  bounds as (select date_trunc('month', now() at time zone 'UTC') at time zone 'UTC' as month_start),
  platform_spend as (
    select provider, workspace_id, coalesce(cost_usd, 0) as cost
    from public.usage_log
    where billed_to = 'platform' and created_at >= (select month_start from bounds)
  ),
  -- A workspace publishes with the platform Zernio key when its platform link is enabled.
  key_source as (
    select w.id as workspace_id,
      case when exists (
        select 1 from public.zernio_platform_links z
        where z.workspace_id = w.id and z.enabled and not coalesce(z.off_by_admin, false)
      ) then 'platform' else 'workspace' end as source
    from public.workspaces w
  ),
  post_rows as (
    select p.status::text as status, p.channel::text as channel, p.scheduled_at, p.sent_at, p.updated_at, p.created_at,
      coalesce(k.source, 'workspace') as source
    from public.posts p
    left join public.topics t on t.id = p.topic_id
    left join key_source k on k.workspace_id = t.workspace_id
    where p.created_at >= now() - interval '60 days' or p.status::text in ('scheduled', 'failed')
  )
  select jsonb_build_object(
    'month_start', (select month_start from bounds),
    'credit', jsonb_build_object(
      'cap_usd', (select monthly_cap_usd from public.platform_settings limit 1),
      'month_usd', round((select coalesce(sum(cost), 0) from platform_spend)::numeric, 4),
      'by_provider', coalesce((
        select jsonb_agg(jsonb_build_object('provider', provider, 'usd', round(s::numeric, 4)) order by s desc)
        from (select provider, sum(cost) as s from platform_spend group by provider) x
      ), '[]'::jsonb),
      'top_workspaces', coalesce((
        select jsonb_agg(jsonb_build_object('name', vigie.mask_name(w.name), 'plan', w.plan, 'usd', round(x.s::numeric, 4)) order by x.s desc)
        from (select workspace_id, sum(cost) as s from platform_spend where workspace_id is not null group by workspace_id order by 2 desc limit 3) x
        join public.workspaces w on w.id = x.workspace_id
      ), '[]'::jsonb)
    ),
    'keys', jsonb_build_object(
      'platform', coalesce((
        select jsonb_agg(jsonb_build_object('provider', provider, 'status', status, 'checked_at', checked_at) order by provider)
        from public.platform_credentials
      ), '[]'::jsonb),
      'workspace_errors', coalesce((
        select jsonb_agg(jsonb_build_object('provider', provider, 'count', n) order by provider)
        from (select provider, count(*) as n from public.workspace_credentials where status not in ('ok', 'unchecked') group by provider) x
      ), '[]'::jsonb)
    ),
    'publications', jsonb_build_object(
      'failed_7d', (select jsonb_build_object(
        'platform', count(*) filter (where source = 'platform'),
        'workspace', count(*) filter (where source = 'workspace'))
        from post_rows where status = 'failed' and coalesce(updated_at, created_at) >= now() - interval '7 days'),
      'overdue', (select jsonb_build_object(
        'platform', count(*) filter (where source = 'platform'),
        'workspace', count(*) filter (where source = 'workspace'))
        from post_rows where status = 'scheduled' and sent_at is null and scheduled_at < now() - interval '15 minutes'),
      'last_sent', coalesce((
        select jsonb_agg(jsonb_build_object('channel', channel, 'at', at) order by channel)
        from (select channel, max(sent_at) as at from post_rows where status = 'sent' group by channel) x
      ), '[]'::jsonb)
    )
  )
$$;

revoke all on function vigie.mask_name(text) from public;
revoke all on function vigie.platform() from public;
do $$
begin
  if exists (select from pg_roles where rolname = 'anon') then
    execute 'revoke all on function vigie.platform() from anon, authenticated';
    execute 'revoke all on function vigie.mask_name(text) from anon, authenticated';
  end if;
end
$$;
grant execute on function vigie.platform() to vigie_reader;
