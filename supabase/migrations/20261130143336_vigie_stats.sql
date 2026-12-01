-- Vigie: read-only statistics for the monitoring dashboard (project Glimr.cc).
--
-- What this creates:
--   * schema "vigie" (not exposed by the Supabase API),
--   * vigie.mask_email(): "ab******@domain.fr", masking done in SQL, never in the client,
--   * vigie.stats(): SECURITY DEFINER, returns aggregates and masked addresses only,
--   * role "vigie_reader": can log in and execute vigie.stats(), nothing else (no table access).
--
-- After applying, set the role's password by hand in the SQL editor (never commit it):
--   alter role vigie_reader password '<generated password>';
--
-- Safe to run twice.

create schema if not exists vigie;
revoke all on schema vigie from public;

do $$
begin
  if not exists (select from pg_roles where rolname = 'vigie_reader') then
    create role vigie_reader login noinherit nocreatedb nocreaterole nobypassrls connection limit 3;
  end if;
end
$$;
alter role vigie_reader set statement_timeout = '10s';
grant usage on schema vigie to vigie_reader;

create or replace function vigie.mask_email(email text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case
    when email is null or position('@' in email) = 0 then null
    else left(split_part(email, '@', 1), 2) || '******@' || lower(split_part(email, '@', 2))
  end
$$;

create or replace function vigie.stats()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with
  today as (select (now() at time zone 'Europe/Luxembourg')::date as d),
  days as (
    select generate_series((select d from today) - 29, (select d from today), interval '1 day')::date as d
  ),
  requests as (
    select created_at, status, email, (created_at at time zone 'Europe/Luxembourg')::date as d
    from public.access_requests
  )
  select jsonb_build_object(
    'signups', jsonb_build_object(
      'label', 'Demandes d’accès',
      'singular', 'demande d’accès',
      'plural', 'demandes d’accès',
      'total', (select count(*) from requests),
      'last_7d', (select count(*) from requests where created_at >= now() - interval '7 days'),
      'last_30d', (select count(*) from requests where created_at >= now() - interval '30 days'),
      'daily', (
        select jsonb_agg(jsonb_build_object('day', days.d, 'count', (select count(*) from requests r where r.d = days.d)) order by days.d)
        from days
      ),
      'recent', (
        select coalesce(jsonb_agg(jsonb_build_object('email', vigie.mask_email(x.email), 'created_at', x.created_at, 'status', x.status) order by x.created_at desc), '[]'::jsonb)
        from (select email, created_at, status from requests order by created_at desc limit 15) x
      )
    ),
    'todo', jsonb_build_array(
      jsonb_build_object(
        'key', 'access_requests',
        'singular', 'demande d’accès à traiter',
        'plural', 'demandes d’accès à traiter',
        'count', (select count(*) from requests where status = 'new')
      )
    ),
    'metrics', '[]'::jsonb
  )
$$;

revoke all on function vigie.mask_email(text) from public;
revoke all on function vigie.stats() from public;
do $$
begin
  -- Supabase API roles: make sure they can never call these functions.
  if exists (select from pg_roles where rolname = 'anon') then
    execute 'revoke all on function vigie.stats() from anon, authenticated';
    execute 'revoke all on function vigie.mask_email(text) from anon, authenticated';
  end if;
end
$$;
grant execute on function vigie.stats() to vigie_reader;
