-- Vigie: AI/API spend per provider (project Glimr.cc), from public.usage_log.
--
-- Adds vigie.api_usage(): SECURITY DEFINER, returns per-provider totals only
-- (cost in USD and number of calls), never the logged content. Callable by vigie_reader only.
-- Requires the first Vigie migration (20261130_vigie_stats.sql). Safe to run twice.

create or replace function vigie.api_usage()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with
  -- Providers bill per calendar month in UTC.
  bounds as (select date_trunc('month', now() at time zone 'UTC') at time zone 'UTC' as month_start),
  recent as (
    select provider, coalesce(cost_usd, 0) as cost, created_at
    from public.usage_log
    where created_at >= least((select month_start from bounds), now() - interval '8 days')
  )
  select jsonb_build_object(
    'month_start', (select month_start from bounds),
    'providers', coalesce((
      select jsonb_agg(jsonb_build_object(
        'provider', p.provider,
        'month_usd', round((select coalesce(sum(cost), 0) from recent r where r.provider = p.provider and r.created_at >= (select month_start from bounds))::numeric, 4),
        'month_calls', (select count(*) from recent r where r.provider = p.provider and r.created_at >= (select month_start from bounds)),
        'last_24h_usd', round((select coalesce(sum(cost), 0) from recent r where r.provider = p.provider and r.created_at >= now() - interval '24 hours')::numeric, 4),
        -- Average per day over the 7 days before the last 24 hours, to spot unusual spikes.
        'prev_7d_daily_usd', round(((select coalesce(sum(cost), 0) from recent r where r.provider = p.provider and r.created_at >= now() - interval '8 days' and r.created_at < now() - interval '24 hours') / 7)::numeric, 4)
      ) order by p.provider)
      from (select distinct provider from recent) p
    ), '[]'::jsonb)
  )
$$;

revoke all on function vigie.api_usage() from public;
do $$
begin
  if exists (select from pg_roles where rolname = 'anon') then
    execute 'revoke all on function vigie.api_usage() from anon, authenticated';
  end if;
end
$$;
grant execute on function vigie.api_usage() to vigie_reader;
