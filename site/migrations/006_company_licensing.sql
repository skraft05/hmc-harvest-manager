create table if not exists companies (
  id text primary key,
  name text not null,
  owner_email text not null,
  license_key_hash text not null unique,
  owner_token_hash text unique,
  stripe_customer_id text unique,
  base_subscription_id text,
  addon_subscription_id text,
  max_seats integer not null default 1,
  billing_status text not null default 'trialing',
  current_period_end timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint companies_max_seats_check check (max_seats >= 1 and max_seats <= 4),
  constraint companies_billing_status_check check (billing_status in ('trialing', 'active', 'past_due', 'canceled'))
);

create index if not exists companies_stripe_customer_idx
  on companies (stripe_customer_id)
  where stripe_customer_id is not null;

create index if not exists companies_base_sub_idx
  on companies (base_subscription_id)
  where base_subscription_id is not null;

create index if not exists companies_addon_sub_idx
  on companies (addon_subscription_id)
  where addon_subscription_id is not null;

create table if not exists company_seats (
  id text primary key,
  company_id text not null references companies(id) on delete cascade,
  machine_fingerprint_hash text not null,
  machine_code text not null,
  station_label text not null default '',
  status text not null default 'active',
  seat_token_hash text not null unique,
  activated_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  lease_expires_at timestamptz not null,
  revoked_at timestamptz,
  constraint company_seats_status_check check (status in ('active', 'revoked'))
);

create unique index if not exists company_seats_active_machine_idx
  on company_seats (company_id, machine_fingerprint_hash)
  where status = 'active';

create index if not exists company_seats_company_status_idx
  on company_seats (company_id, status);
