create table if not exists trial_signups (
  id text primary key,
  full_name text not null,
  company_name text not null,
  address text not null,
  email text not null,
  phone text not null,
  platform text not null,
  plan text not null,
  status text not null default 'pending',
  stripe_session_id text unique,
  stripe_customer_id text,
  stripe_subscription_id text,
  stripe_schedule_id text,
  download_token text unique,
  owner_notified_at timestamptz,
  verified_at timestamptz,
  download_count integer not null default 0,
  last_downloaded_at timestamptz,
  created_at timestamptz not null default now(),
  constraint trial_signups_platform_check check (platform in ('mac', 'windows')),
  constraint trial_signups_plan_check check (plan in ('onetime', 'monthly')),
  constraint trial_signups_status_check check (status in ('pending', 'verified', 'canceled'))
);

create index if not exists trial_signups_created_idx
  on trial_signups (created_at desc);

create index if not exists trial_signups_session_idx
  on trial_signups (stripe_session_id)
  where stripe_session_id is not null;

create index if not exists trial_signups_token_idx
  on trial_signups (download_token)
  where download_token is not null;
