-- Public pages of the newsletters (2026-12-06): glimr.cc/n/<page_slug>/<lang>, with a
-- sign-up form and the past issues. Read without sign-in through two functions that
-- return only what the page shows; sign-ups go through a queue that a job empties with
-- the topic's newsletter service (the visitor's request never holds a key).

-- Readable address of the page, unique across Glimr. Checked again in the API (reserved words).
alter table public.topics
  add column page_slug text unique
    check (page_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(page_slug) between 3 and 60);

-- A page shows when: its topic has the news watch on and the page turned on, the
-- workspace runs (trial or subscription) and billing did not pause the topic. A topic the
-- person paused keeps its page: the archive stays readable.
create or replace function private.public_page_topic(p_slug text)
returns uuid
language sql stable security definer set search_path = ''
as $$
  select t.id
  from public.topics t
  where t.page_slug = p_slug
    and not t.paused_by_billing
    and private.workspace_active(t.workspace_id)
    and coalesce((t.config -> 'modules' ->> 'curation')::boolean, true)
    and coalesce((t.config -> 'page' ->> 'enabled')::boolean, false);
$$;

-- What the home page of a newsletter needs: names, the settings it shows, the offer (for
-- the branding and the Glimr line), whether the service can take sign-ups, the issues sent.
create function public.newsletter_page(p_slug text)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'name_fr', t.name_fr,
    'name_en', t.name_en,
    'plan', w.plan,
    'config', jsonb_build_object(
      'newsletter', coalesce(t.config -> 'newsletter', '{}'::jsonb) - 'sender_id',
      'page', coalesce(t.config -> 'page', '{}'::jsonb),
      'output_langs', coalesce(t.config -> 'output_langs', '["fr","en"]'::jsonb),
      'schedule', coalesce(t.config -> 'schedule', '{}'::jsonb)
    ),
    'has_key', exists (
      select 1 from public.workspace_credentials c
      where c.workspace_id = t.workspace_id
        and c.provider = coalesce(t.config -> 'newsletter' ->> 'provider', 'brevo')
        and c.status <> 'invalid'
    ),
    'issues', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', d.id, 'lang', d.lang, 'sent_at', d.sent_at, 'item_count', d.item_count
      ) order by d.sent_at desc)
      from (
        select d.* from public.digests d
        where d.topic_id = t.id and d.status = 'sent' and d.sent_at is not null
          and d.item_count > 0
        order by d.sent_at desc
        limit 300
      ) d
    ), '[]'::jsonb)
  )
  from public.topics t
  join public.workspaces w on w.id = t.workspace_id
  where t.id = private.public_page_topic(p_slug);
$$;

-- One past issue: its links with their summary in the issue's language.
create function public.newsletter_page_issue(p_slug text, p_issue_id uuid)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'issue', jsonb_build_object(
      'id', d.id, 'lang', d.lang, 'sent_at', d.sent_at, 'item_count', d.item_count
    ),
    'items', coalesce((
      select jsonb_agg(jsonb_build_object(
        'title', i.title, 'url', i.canonical_url, 'summary', s.summary,
        'source_lang', i.source_lang, 'kind', it.kind
      ) order by it.publish_at nulls last, i.title)
      from public.digest_items di
      join public.items i on i.id = di.item_id
      join public.summaries s
        on s.item_id = di.item_id and s.workspace_id = t.workspace_id and s.lang = d.lang
      left join public.item_topics it on it.item_id = di.item_id and it.topic_id = t.id
      where di.digest_id = d.id
    ), '[]'::jsonb)
  )
  from public.digests d
  join public.topics t on t.id = d.topic_id
  where d.id = p_issue_id
    and d.status = 'sent'
    and t.id = private.public_page_topic(p_slug);
$$;

revoke execute on function public.newsletter_page(text) from public;
revoke execute on function public.newsletter_page_issue(text, uuid) from public;
grant execute on function public.newsletter_page(text) to anon, authenticated;
grant execute on function public.newsletter_page_issue(text, uuid) to anon, authenticated;
revoke execute on function private.public_page_topic(text) from public;

-- ---------------------------------------------------------------------------
-- Sign-ups: the visitor's request leaves a row, a job adds the address to the list of
-- that language with the topic's service. A done row stays a day (the same address is not
-- sent twice), a failed one 30 days (members see it); the hourly job deletes them after.
-- ---------------------------------------------------------------------------
create table public.page_signups (
  id         uuid primary key default gen_random_uuid(),
  topic_id   uuid not null references public.topics (id) on delete cascade,
  lang       text not null check (private.is_lang_tag(lang)),
  email      text not null check (length(email) <= 254),
  status     text not null default 'pending' check (status in ('pending', 'processing', 'done', 'failed')),
  error      text,
  created_at timestamptz not null default now()
);
create index page_signups_topic_idx on public.page_signups (topic_id, created_at desc);
create index page_signups_email_idx on public.page_signups (topic_id, email);
create index page_signups_created_idx on public.page_signups (created_at);

alter table public.page_signups enable row level security;
create policy "members read page signups" on public.page_signups
  for select to authenticated using ((select private.can_access_topic(topic_id)));
revoke insert, update, delete on public.page_signups from authenticated, anon;

-- Sign-ups a page takes in an hour, and all pages together: beyond, robots are at work.
create function public.request_page_signup(p_slug text, p_lang text, p_email text)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_topic uuid := private.public_page_topic(p_slug);
  v_email text := lower(trim(p_email));
  v_id uuid;
begin
  if v_topic is null then
    raise exception 'page_not_found' using errcode = 'P0002';
  end if;
  if not exists (
    select 1 from public.topics t
    where t.id = v_topic
      and coalesce(t.config -> 'output_langs', '["fr","en"]'::jsonb) ? p_lang
      and jsonb_typeof(t.config -> 'newsletter' -> 'lists' -> p_lang) = 'number'
  ) then
    raise exception 'page_not_found' using errcode = 'P0002';
  end if;
  if length(v_email) > 254 or v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then
    raise exception 'invalid_email' using errcode = '22023';
  end if;
  -- The same address twice in a day: the first request stands, nothing more is sent.
  select s.id into v_id from public.page_signups s
  where s.topic_id = v_topic and s.email = v_email and s.created_at > now() - interval '1 day'
  limit 1;
  if v_id is not null then
    return v_id;
  end if;
  if (select count(*) from public.page_signups s
      where s.topic_id = v_topic and s.created_at > now() - interval '1 hour') >= 60
     or (select count(*) from public.page_signups s
      where s.created_at > now() - interval '1 hour') >= 1000 then
    raise exception 'rate_limited' using errcode = 'P0001';
  end if;
  insert into public.page_signups (topic_id, lang, email)
  values (v_topic, p_lang, v_email)
  returning id into v_id;
  return v_id;
end;
$$;
revoke execute on function public.request_page_signup(text, text, text) from public;
grant execute on function public.request_page_signup(text, text, text) to anon, authenticated;
