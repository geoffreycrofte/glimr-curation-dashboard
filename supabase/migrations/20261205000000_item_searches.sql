-- Search of the news watch (2026-12-05). The keyword search runs in the board; the AI
-- search is asked here: the person writes what they remember, a job reads the items of the
-- scope and stores the matching ones, the board polls the row.

create table public.item_searches (
  id          uuid primary key default gen_random_uuid(),
  topic_id    uuid not null references public.topics (id) on delete cascade,
  created_by  uuid references auth.users (id) on delete set null default auth.uid(),
  query       text not null check (char_length(query) between 3 and 500),
  -- Which items: published, kept (validated and published) or all.
  scope       text not null default 'published' check (scope in ('published', 'kept', 'all')),
  -- Language of the reasons shown with each result (interface language of the person).
  ui_lang     text not null default 'fr' check (ui_lang in ('fr', 'en')),
  -- { items: [{ item_id, reason }], searched, truncated }
  result      jsonb,
  status      text not null default 'pending' check (status in ('pending', 'done', 'failed')),
  error       text,
  created_at  timestamptz not null default now()
);
create index item_searches_topic_idx on public.item_searches (topic_id, created_at desc);
create index item_searches_created_by_idx on public.item_searches (created_by);

alter table public.item_searches enable row level security;
-- Each person sees their own searches: a search says what they were looking for.
create policy "members read their searches" on public.item_searches
  for select to authenticated
  using (created_by = (select auth.uid()) and (select private.can_access_topic(topic_id)));
create policy "members ask searches" on public.item_searches
  for insert to authenticated
  with check (created_by = (select auth.uid()) and (select private.can_access_topic(topic_id)));
-- The job (secret key) writes the result; the person only asks.
revoke insert, update, delete on public.item_searches from authenticated, anon;
grant insert (topic_id, query, scope, ui_lang) on public.item_searches to authenticated;
