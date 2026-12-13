-- Yearly prices (2026-12-14): ten months for a year, two months free, on every offer and
-- option sold both ways (the Stripe prices were created at these amounts).
update public.plans set price_year_eur = 240 where key = 'essential';
update public.plans set price_year_eur = 490 where key = 'pro';
update public.addons set price_year_eur = 120 where key = 'extra_topic';
update public.addons set price_year_eur = 150 where key = 'extra_member';
