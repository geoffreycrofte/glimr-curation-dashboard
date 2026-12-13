-- Admin: tries a Stripe price as a customer would, on a Checkout page opened with Glimr's key
-- and never paid. Platform admins ask; a job (secret key) opens the page.
create table public.price_checks (
  id         uuid primary key default gen_random_uuid(),
  price      text not null check (price ~ '^price_[A-Za-z0-9]+$'),
  -- Where Stripe sends the admin back (the board's address).
  return_url text not null check (return_url ~ '^https?://'),
  status     text not null default 'pending' check (status in ('pending', 'ready', 'failed')),
  url        text,
  error      text,
  created_by uuid references auth.users (id) on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);
create index price_checks_created_by_idx on public.price_checks (created_by);

alter table public.price_checks enable row level security;
create policy "platform admins create price checks" on public.price_checks
  for insert to authenticated with check ((select private.is_platform_admin()));
create policy "platform admins read price checks" on public.price_checks
  for select to authenticated using ((select private.is_platform_admin()));
revoke update, delete on public.price_checks from authenticated, anon;
revoke all on public.price_checks from anon;
