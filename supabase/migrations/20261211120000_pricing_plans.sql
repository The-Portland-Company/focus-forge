-- Public sales-pricing catalog for Focus: Forge (ADDITIVE).
--
-- Backs GET /api/public/sales-pricing and the MCP tool get_sales_pricing so an
-- external marketing site (focusfactoryapp.com) can read Forge's subscription
-- pricing live from one source of truth.
--
-- The canonical billing catalog lives in TPC Auth (billing_plans/billing_prices)
-- and Stripe. This table mirrors only the PUBLIC, display-facing sale price so
-- the public endpoint never needs a Stripe/TPC-Auth credential at request time.
-- Seed values reflect the real Stripe prices as of 2026-12-11:
--   Forge Pro  = $10.00 / month  (stripe price_1UflbJDKuoeVnvXgKTRKTHRB, usd, recurring monthly)
--   Free       = $0     / month  (base tier; marketing offer price 0)
-- When the Stripe price changes, update this table (and the TPC Auth catalog).
--
-- RLS is enabled with NO anon/authenticated policy: the public endpoint and the
-- MCP tool read this table through the Supabase service-role client (which
-- bypasses RLS), so this change widens access to nothing.
--
-- Rollback: drop table public.pricing_plans;

begin;

create table if not exists public.pricing_plans (
  id            text primary key,                 -- plan key, e.g. 'free', 'pro'
  name          text        not null,             -- display name
  monthly_cents integer     not null,             -- monthly price in integer cents (USD)
  currency      text        not null default 'usd',
  interval      text        not null default 'month',
  is_paid       boolean     not null default true, -- false for the free tier
  sort_order    integer     not null default 0,
  active        boolean     not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint pricing_plans_monthly_cents_nonneg check (monthly_cents >= 0)
);

comment on table public.pricing_plans is
  'Public, display-facing Focus: Forge sales pricing. Mirrors Stripe/TPC-Auth catalog. Read by GET /api/public/sales-pricing and MCP get_sales_pricing via service role.';

alter table public.pricing_plans enable row level security;

insert into public.pricing_plans (id, name, monthly_cents, currency, interval, is_paid, sort_order, active)
values
  ('free', 'Free',             0,    'usd', 'month', false, 0, true),
  ('pro',  'Focus Forge Pro',  1000, 'usd', 'month', true,  1, true)
on conflict (id) do update set
  name          = excluded.name,
  monthly_cents = excluded.monthly_cents,
  currency      = excluded.currency,
  interval      = excluded.interval,
  is_paid       = excluded.is_paid,
  sort_order    = excluded.sort_order,
  active        = excluded.active,
  updated_at    = now();

commit;
