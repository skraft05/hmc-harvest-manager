alter table trial_signups
  add column if not exists skip_trial boolean not null default false;

alter table companies
  add column if not exists credentials_emailed_at timestamptz;
