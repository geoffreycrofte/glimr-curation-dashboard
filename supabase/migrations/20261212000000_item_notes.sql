-- Note of the person who validated an item (optional, a topic setting): instructions for
-- the drafting ("leave out X") and their own view, which the summaries and posts end with.
alter table public.item_topics
  add column note text check (char_length(note) <= 2000);

-- Written from the board, like the status and the kind (row access stays under the RLS).
grant update (note) on public.item_topics to authenticated;
